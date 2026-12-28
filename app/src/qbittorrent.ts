import {ChildProcess, execFileSync, spawn} from 'child_process'
import crypto from 'crypto'
import fs from 'fs'
import net from 'net'
import path from 'path'
import {announcedPort, appSettings, passwordHash, sessionCookie, setIniValues} from './qbt-config'

export type QbtState =
  | {status: 'starting'}
  | {status: 'running'; version: string}
  | {status: 'failed'; reason: string}

type Options = {
  /** qbittorrent-nox inside the app. */
  binary: string
  /** Where qBittorrent keeps its settings and its list of torrents. */
  profile: string
  /** Asked at every start: the folder can be changed from the menu. */
  downloads: () => string
  /** The app's own state: the web interface password and the process id. */
  stateDir: string
  log: (line: string) => void
  onState: (state: QbtState) => void
}

/** How long qBittorrent gets to come up, and to go away. */
const START_TIMEOUT_MS = 60_000
const STOP_TIMEOUT_MS = 15_000

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** A port nobody listens on right now. Chosen at every start, so a busy 8080 is never a problem. */
export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const {port} = server.address() as net.AddressInfo
      server.close(() => resolve(port))
    })
  })
}

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/**
 * The torrent client. It is a process of its own and outlives the app if the
 * app crashes, so a start first gets rid of whatever is left from last time:
 * a second qBittorrent with the same profile would not start, and the old one
 * would write its settings over ours on the way out.
 */
export class QBittorrent {
  private child: ChildProcess | null = null
  private stopping = false
  private cookie = ''
  port = 0
  /** The port the settings gave this start; `port` is where qBittorrent actually is. */
  configuredPort = 0
  password = ''

  constructor(private readonly options: Options) {}

  get url(): string {
    return `http://127.0.0.1:${this.port}`
  }

  async start(): Promise<string> {
    const {binary, profile, log, onState} = this.options
    const downloads = this.options.downloads()
    onState({status: 'starting'})
    this.stopping = false

    await this.stopLeftover()
    this.port = await freePort()
    this.configuredPort = this.port
    this.password = this.loadPassword()
    fs.mkdirSync(downloads, {recursive: true})
    this.writeSettings()

    const child = spawn(binary, [`--profile=${profile}`], {
      stdio: ['ignore', 'pipe', 'pipe'],
      // Qt reads file names through the locale; without one, names in
      // Cyrillic are mangled on the way to the disk.
      env: {...process.env, LANG: 'en_US.UTF-8'},
    })
    this.child = child
    fs.writeFileSync(this.pidFile, String(child.pid))

    child.stdout?.on('data', (chunk: Buffer) => {
      const output = chunk.toString()
      log(`qbittorrent: ${output.trimEnd()}`)
      // What it says is where it is. Up to 0.4.1 the port in the settings
      // counted only once, and the app looked for qBittorrent on another.
      const port = announcedPort(output)
      if (port && port !== this.port) {
        log(`qBittorrent's web interface is on ${port}, not on ${this.port} as set; using ${port}`)
        this.port = port
      }
    })
    child.stderr?.on('data', (chunk: Buffer) => log(`qbittorrent: ${chunk.toString().trimEnd()}`))
    child.on('exit', (code, signal) => {
      log(`qbittorrent exited: code ${code}, signal ${signal}`)
      // One that was stopped for a restart may say so after the next one started.
      if (this.child !== child) return
      this.child = null
      fs.rmSync(this.pidFile, {force: true})
      if (!this.stopping) onState({status: 'failed', reason: `it stopped (${signal ?? `code ${code}`})`})
    })

    const version = await this.waitForApi()
    onState({status: 'running', version})
    return version
  }

  async stop(): Promise<void> {
    this.stopping = true
    const child = this.child
    if (!child?.pid) return
    child.kill('SIGTERM')
    await this.waitForExit(child.pid)
  }

  /** A request to the web interface, logging in first if needed. */
  async api(endpoint: string, init: RequestInit = {}): Promise<Response> {
    const send = () =>
      fetch(`${this.url}/api/v2${endpoint}`, {...init, headers: {...init.headers, Cookie: this.cookie}})
    let response = await send()
    if (response.status === 403) {
      await this.login()
      response = await send()
    }
    return response
  }

  /** Changes settings through the web interface, which takes effect at once. */
  async setPreferences(preferences: Record<string, unknown>): Promise<void> {
    const response = await this.api('/app/setPreferences', {
      method: 'POST',
      body: new URLSearchParams({json: JSON.stringify(preferences)}),
    })
    if (!response.ok) throw new Error(`setPreferences refused: ${response.status}`)
  }

  private get pidFile(): string {
    return path.join(this.options.stateDir, 'qbittorrent.pid')
  }

  private async stopLeftover(): Promise<void> {
    let pid: number
    try {
      pid = Number(fs.readFileSync(this.pidFile, 'utf8'))
    } catch {
      return
    }
    // The id may since have gone to some other process.
    if (!pid || !isAlive(pid) || !this.isQBittorrent(pid)) {
      fs.rmSync(this.pidFile, {force: true})
      return
    }
    this.options.log(`stopping the qBittorrent left from last time (${pid})`)
    process.kill(pid, 'SIGTERM')
    await this.waitForExit(pid)
    fs.rmSync(this.pidFile, {force: true})
  }

  private isQBittorrent(pid: number): boolean {
    try {
      return execFileSync('/bin/ps', ['-p', String(pid), '-o', 'comm='], {encoding: 'utf8'}).includes('qbittorrent')
    } catch {
      return false
    }
  }

  private async waitForExit(pid: number): Promise<void> {
    const deadline = Date.now() + STOP_TIMEOUT_MS
    while (isAlive(pid) && Date.now() < deadline) await sleep(200)
    if (isAlive(pid)) {
      this.options.log(`qBittorrent ${pid} did not stop, killing it`)
      process.kill(pid, 'SIGKILL')
    }
  }

  /** Made once and kept: qBittorrent keeps only its hash. Readable by the user alone. */
  private loadPassword(): string {
    const file = path.join(this.options.stateDir, 'qbittorrent-password')
    try {
      const stored = fs.readFileSync(file, 'utf8').trim()
      if (stored) return stored
    } catch {
      // first start
    }
    const fresh = crypto.randomBytes(24).toString('base64url')
    fs.mkdirSync(this.options.stateDir, {recursive: true})
    fs.writeFileSync(file, fresh, {mode: 0o600})
    return fresh
  }

  /** qBittorrent.ini on macOS and .conf elsewhere (src/base/profile_p.cpp). */
  private writeSettings(): void {
    const name = process.platform === 'darwin' || process.platform === 'win32' ? 'qBittorrent.ini' : 'qBittorrent.conf'
    const file = path.join(this.options.profile, 'qBittorrent', 'config', name)
    fs.mkdirSync(path.dirname(file), {recursive: true})
    const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
    const settings = appSettings({
      port: this.port,
      passwordHash: passwordHash(this.password),
      downloads: this.options.downloads(),
    })
    fs.writeFileSync(file, setIniValues(current, settings), {mode: 0o600})
  }

  private async login(): Promise<void> {
    const response = await fetch(`${this.url}/api/v2/auth/login`, {
      method: 'POST',
      headers: {'Content-Type': 'application/x-www-form-urlencoded'},
      body: new URLSearchParams({username: 'feditracker', password: this.password}),
    })
    // 200 with "Ok." up to 4.6, 204 from 5.0 on; either way the cookie is what counts.
    const cookie = sessionCookie(response.headers.getSetCookie())
    if (!response.ok || !cookie) throw new Error(`login refused: ${response.status}`)
    this.cookie = cookie
  }

  private async waitForApi(): Promise<string> {
    const deadline = Date.now() + START_TIMEOUT_MS
    let lastError = ''
    while (Date.now() < deadline) {
      if (!this.child) throw new Error('qBittorrent exited while starting')
      try {
        const response = await this.api('/app/version')
        if (response.ok) return (await response.text()).trim()
        lastError = `HTTP ${response.status}`
      } catch (error) {
        // fetch says only "fetch failed"; the reason is in its cause.
        const cause = (error as Error & {cause?: {code?: string; message?: string}}).cause
        lastError = cause?.code ?? cause?.message ?? (error as Error).message
      }
      await sleep(500)
    }
    throw new Error(`qBittorrent did not answer on port ${this.port} in ${START_TIMEOUT_MS / 1000}s: ${lastError}`)
  }
}
