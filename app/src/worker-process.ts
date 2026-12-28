import {utilityProcess, UtilityProcess} from 'electron'

/** Where the worker stands, as it reports it. */
export type WorkerIdentity = {
  mode: 'starting' | 'key' | 'legacy' | 'unpaired'
  workerId: string | null
  ownerName: string | null
  link: string | null
}

type Options = {
  script: string
  /** Asked at every start, so a new download folder or port reaches the worker. */
  env: () => Record<string, string>
  log: (line: string) => void
  onIdentity: (identity: WorkerIdentity) => void
  onActivity: (downloading: number, playing: boolean) => void
}

/** Waits before starting a worker that died again, so a crash does not become a loop. */
const RESTART_DELAYS_MS = [2_000, 5_000, 15_000, 60_000]

/**
 * The worker, the same code as in Docker, in a process of its own: a crash in
 * it does not take the menu bar icon with it, and it is started again.
 */
export class WorkerProcess {
  private child: UtilityProcess | null = null
  private stopping = false
  private failures = 0
  private restartTimer: NodeJS.Timeout | null = null

  constructor(private readonly options: Options) {}

  start(): void {
    this.stopping = false
    const {script, env, log, onIdentity, onActivity} = this.options
    const child = utilityProcess.fork(script, [], {env: env(), stdio: 'pipe', serviceName: 'feditracker worker'})
    this.child = child
    const startedAt = Date.now()

    child.stdout?.on('data', (chunk: Buffer) => log(`worker: ${chunk.toString().trimEnd()}`))
    child.stderr?.on('data', (chunk: Buffer) => log(`worker: ${chunk.toString().trimEnd()}`))
    child.on('message', (message: {type?: string} & Record<string, unknown>) => {
      if (message?.type === 'identity') onIdentity(message as unknown as WorkerIdentity)
      if (message?.type === 'activity') onActivity(Number(message.downloading) || 0, message.playing === true)
    })
    child.on('exit', (code) => {
      this.child = null
      if (this.stopping) return
      // A worker that lived a while had a reason of its own to die.
      this.failures = Date.now() - startedAt > 60_000 ? 0 : this.failures + 1
      const delay = RESTART_DELAYS_MS[Math.min(this.failures, RESTART_DELAYS_MS.length - 1)]
      log(`worker exited with code ${code}, starting it again in ${delay / 1000}s`)
      this.restartTimer = setTimeout(() => this.start(), delay)
    })
  }

  stop(): void {
    this.stopping = true
    if (this.restartTimer) clearTimeout(this.restartTimer)
    this.child?.kill()
    this.child = null
  }

  restart(): void {
    this.stop()
    this.start()
  }

  send(message: {type: 'poll-now'} | {type: 'disconnect'}): void {
    this.child?.postMessage(message)
  }
}
