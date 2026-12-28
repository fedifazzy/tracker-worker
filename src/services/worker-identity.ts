import crypto from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import axios from 'axios'
import {appConfig} from '../config'

/**
 * Who this worker is to the server.
 *
 * - `key`: paired. Every request carries the key, and nothing else is needed.
 * - `legacy`: a worker from before keys that has not been paired yet. It goes
 *   on naming itself, which the server allows only until it is paired.
 * - `unpaired`: nobody has pressed Start yet, and the worker can do nothing
 *   but show its link.
 */
export type Identity =
  | {mode: 'key'; key: string; workerId: string; ownerName: string | null}
  | {mode: 'legacy'; workerId: string}
  | {mode: 'unpaired'}

/** What GET /worker/me says. Injected so the tests do not need a server. */
export type MeAnswer =
  | {paired: true; workerId: string; owner: {firstName: string | null; username: string | null}}
  | {paired: false; bot: string | null}

const DEFAULT_BOT = 'feditracker_bot'

/** Telegram allows 64 characters after start=: d_ + 22 for the hash + 40 for 30 bytes of name. */
const MAX_NAME_BYTES = 30

const KEY_FILE = 'worker-key'

/** The Docker image keeps its state on this volume; anywhere else it is the home directory. */
function defaultStateDir(): string {
  const volume = '/var/lib/transmission-daemon'
  return fs.existsSync(volume) ? volume : path.join(os.homedir(), '.feditracker')
}

/**
 * Whether a directory is on a mount of its own rather than on the container's
 * root, which an update of the image replaces. Linux only: elsewhere there is
 * no image to replace, and the answer is yes.
 */
export function survivesUpdate(dir: string, mountinfo = readMountinfo()): boolean {
  if (mountinfo === null) return true
  const mountPoints = mountinfo
    .split('\n')
    .map((line) => line.split(' ')[4])
    .filter((point) => point && point !== '/')
  return mountPoints.some((point) => dir === point || dir.startsWith(`${point}/`))
}

function readMountinfo(): string | null {
  try {
    return fs.readFileSync('/proc/self/mountinfo', 'utf8')
  } catch {
    return null
  }
}

/** The stored key; null when there is none yet, '' when the file is empty. */
function readKey(file: string): string | null {
  try {
    return fs.readFileSync(file, 'utf8').trim()
  } catch (error: any) {
    if (error?.code === 'ENOENT') return null
    throw error
  }
}

/** The same hash the server keeps: the first 16 bytes of SHA-256, base64url. */
export const keyHash = (key: string): string =>
  crypto.createHash('sha256').update(key).digest().subarray(0, 16).toString('base64url')

/** The name cut to whole letters within the bytes the link has room for. */
export function encodeName(name: string): string {
  let bytes = 0
  let kept = ''
  for (const letter of name.trim()) {
    bytes += Buffer.byteLength(letter)
    if (bytes > MAX_NAME_BYTES) break
    kept += letter
  }
  return Buffer.from(kept, 'utf8').toString('base64url')
}

export function pairingLink(bot: string, key: string, name: string): string {
  return `https://t.me/${bot}?start=d_${keyHash(key)}${encodeName(name)}`
}

export async function askServer(key: string): Promise<MeAnswer> {
  try {
    const {data} = await axios.get(`${appConfig.TRACKER_API_URL}/me`, {
      headers: {Authorization: `Bearer ${key}`},
      timeout: 30000,
    })
    return {paired: true, workerId: data.workerId, owner: data.owner ?? {firstName: null, username: null}}
  } catch (error: any) {
    if (error?.response?.status === 401) return {paired: false, bot: error.response.data?.bot ?? null}
    // A server from before keys has no /worker/me. The worker then works by
    // name, which is all that server knows, whichever of the two is updated first.
    if (error?.response?.status === 404) return {paired: false, bot: null}
    throw error
  }
}

export class WorkerIdentity {
  private current: Identity = {mode: 'unpaired'}
  private loadedKey: string | null = null
  private lastLinkShown = 0
  /** The server said no to the name, which it does for good once the worker has been paired. */
  private nameRefused = false
  /** The bot the server names when it refuses; the link leads there. */
  private bot = DEFAULT_BOT
  private listener: ((identity: Identity) => void) | null = null

  constructor(
    private readonly ask: (key: string) => Promise<MeAnswer> = askServer,
    private readonly stateDir: () => string = () => appConfig.STATE_DIR || defaultStateDir()
  ) {}

  get(): Identity {
    return this.current
  }

  /**
   * The server refused a request. If it was by name, the name is closed for
   * good: the worker was paired, perhaps with a key that is now lost. Asking by
   * name again every five seconds would change nothing.
   */
  refused(): void {
    if (this.current.mode === 'legacy') this.nameRefused = true
  }

  /** Told after every refresh, so the app can show where the worker stands. */
  onChange(listener: (identity: Identity) => void): void {
    this.listener = listener
  }

  /** Where to press Start; null once there is nothing to pair. */
  link(): string | null {
    return this.current.mode === 'key' ? null : pairingLink(this.bot, this.key(), this.name())
  }

  /**
   * "Disconnect this Mac" in the app: the server forgets the key and tells
   * the owner, and the worker goes back to showing its link.
   */
  async disconnect(): Promise<void> {
    await axios.delete(`${appConfig.TRACKER_API_URL}/me`, {
      headers: {Authorization: `Bearer ${this.key()}`},
      timeout: 30000,
    })
    await this.refresh()
  }

  /** Whether requests can go out at all. */
  canCall(): boolean {
    return this.current.mode !== 'unpaired'
  }

  /**
   * The key, made at the first start and kept next to the worker's other
   * state. Only the owner may read it: anyone who has it is this worker.
   */
  key(): string {
    if (this.loadedKey) return this.loadedKey

    const file = path.join(this.stateDir(), KEY_FILE)
    const stored = readKey(file)
    if (stored) {
      this.loadedKey = stored
      return stored
    }

    fs.mkdirSync(path.dirname(file), {recursive: true})
    const fresh = crypto.randomBytes(32).toString('base64url')
    try {
      // 'wx' so that two processes starting at once do not each make a key:
      // the completion script can run while the worker is starting.
      fs.writeFileSync(file, fresh, {mode: 0o600, flag: stored === '' ? 'w' : 'wx'})
      this.loadedKey = fresh
    } catch (error: any) {
      if (error?.code !== 'EEXIST') throw error
      this.loadedKey = readKey(file) || fresh
    }
    return this.loadedKey
  }

  /**
   * A key that is lost with the next update leaves the worker unpaired, and
   * someone has to press Start again. Said once at startup, loudly.
   */
  warnIfStateIsLost(): void {
    const dir = this.stateDir()
    if (survivesUpdate(dir)) return
    console.warn(
      `\nWARNING: ${dir} is not on a volume. The worker's key and qBittorrent's list of torrents ` +
        'are kept there and will be lost with the next update. Mount a volume there, or set STATE_DIR ' +
        'to a directory that is on one.\n'
    )
  }

  /** The name the computer pairs under. A worker from before keys keeps its own. */
  name(): string {
    return appConfig.WORKER_NAME || appConfig.WORKER_ID || os.hostname()
  }

  /**
   * Asks the server whose this computer is. Called at the start, every few
   * seconds while nobody has pressed Start, and whenever the server refuses
   * the worker. A network failure leaves things as they were.
   */
  async refresh(): Promise<Identity> {
    const key = this.key()
    let answer: MeAnswer
    try {
      answer = await this.ask(key)
    } catch (error: any) {
      console.log("Can't reach the server to check pairing:", error?.message)
      return this.current
    }

    // Compared rather than tested for truth: without strict mode TypeScript
    // does not narrow the union on a bare boolean.
    if (answer.paired === false) {
      this.current =
        appConfig.WORKER_ID && !this.nameRefused ? {mode: 'legacy', workerId: appConfig.WORKER_ID} : {mode: 'unpaired'}
      this.bot = answer.bot ?? this.bot
      this.showLink(this.bot, key)
    } else {
      const ownerName = answer.owner.username ? `@${answer.owner.username}` : answer.owner.firstName
      if (this.current.mode !== 'key') {
        console.log(`Paired as ${answer.workerId}${ownerName ? `, owned by ${ownerName}` : ''}`)
      }
      this.current = {mode: 'key', key, workerId: answer.workerId, ownerName}
    }
    this.listener?.(this.current)
    return this.current
  }

  /** In the log, where `docker logs` finds it; repeated now and then so it does not scroll away. */
  private showLink(bot: string, key: string) {
    if (Date.now() - this.lastLinkShown < 10 * 60_000) return
    this.lastLinkShown = Date.now()

    const link = pairingLink(bot, key, this.name())
    const lead =
      this.current.mode === 'legacy'
        ? `${this.name()} works the old way for now. To connect it with a key, open this link and press Start:`
        : 'This computer is not connected yet. Open this link and press Start in Telegram:'
    console.log(`\n${lead}\n${link}\n`)
  }
}

export const workerIdentity = new WorkerIdentity()
