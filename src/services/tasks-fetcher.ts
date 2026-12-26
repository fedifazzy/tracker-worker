import {Task, TaskCompletePayload, TaskError, TaskType} from '../models'
import {addingHashes, taskProcessor} from './task-processor'
import {progressReporter} from './progress-reporter'
import {createTrackerClient} from './tracker-client'
import {workerIdentity} from './worker-identity'

/** How often a worker nobody has paired yet asks whether someone pressed Start. */
const PAIRING_CHECK_MS = 10_000

/**
 * How long a report is retried before it is given up: a laptop that loses its
 * network halfway through a task gets the report through when it is back.
 */
const REPORT_DELAYS_MS = [5_000, 15_000, 30_000, 60_000, 120_000, 300_000, 600_000, 900_000]

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

export class TasksFetcher {
  private readonly fetchInterval = 5000
  private readonly httpClient = createTrackerClient()
  private startedReported = false
  private lastPairingCheck = 0

  async start() {
    workerIdentity.warnIfStateIsLost()
    await workerIdentity.refresh()
    this.startFetch()
    progressReporter.start()
  }

  /**
   * Sent once the server will listen: a worker that starts before anyone
   * pressed Start reports it after pairing instead.
   */
  private async reportStarted() {
    const version = process.env.BUILD_SHA
    if (!version || this.startedReported) return

    try {
      await this.httpClient.post('/started', {version})
      this.startedReported = true
    } catch (error) {
      console.log("Can't report worker started", error?.message)
    }
  }

  private startFetch() {
    setInterval(() => {
      tasksFetcher.getTasks()
    }, this.fetchInterval)
  }

  async getTasks() {
    if (!workerIdentity.canCall()) {
      if (Date.now() - this.lastPairingCheck < PAIRING_CHECK_MS) return
      this.lastPairingCheck = Date.now()
      await workerIdentity.refresh()
      if (!workerIdentity.canCall()) return
    }

    await this.reportStarted()

    try {
      const response = await this.httpClient.get<Task[]>('/get-tasks')
      // Each task on its own: an added torrent can wait minutes for its list
      // of files, and a refresh of the list must not wait behind it.
      for (const task of response.data) void this.handle(task)
    } catch (error: any) {
      // Refused: the key was disconnected, or the old way was closed by pairing
      // from somewhere else. Ask the server where this worker stands now.
      if (error?.response?.status === 401) {
        workerIdentity.refused()
        await workerIdentity.refresh()
      } else {
        console.log("Can't fetch tasks", error?.message)
      }
    }
  }

  async handle(task: Task) {
    let result: TaskCompletePayload = undefined
    let error: string | undefined
    try {
      result = await taskProcessor.process(task)
    } catch (failure: any) {
      // The code goes to the server, which has a phrase for each; the message
      // stays here.
      error = failure instanceof TaskError ? failure.code : 'failed'
      console.error(`Failed to process task ${task.id} (${task.type}):`, failure?.message)
    }
    await this.taskDone(task.id, task.type, result, error)

    const hash = task.type === TaskType.ADD_TORRENT && result && 'hash' in result ? result.hash : null
    if (hash) addingHashes.delete(hash)
  }

  /**
   * Retried until the server has it: it answers once the task is closed, and a
   * report that is lost leaves the user without the message about it. A report
   * the server refuses is not retried.
   */
  private async taskDone(id: number, type: TaskType, payload: TaskCompletePayload, error?: string) {
    console.log('Task complete:', JSON.stringify({id, type, payload, error}))
    for (let attempt = 0; ; attempt++) {
      try {
        await this.httpClient.post('/task-done', {id, type, payload, error})
        return
      } catch (failure: any) {
        const status = failure?.response?.status
        if ((status && status < 500 && status !== 408 && status !== 429) || attempt >= REPORT_DELAYS_MS.length) {
          console.error(`Gave up reporting task ${id}:`, failure?.message)
          return
        }
        console.log(`Report of task ${id} failed (${failure?.message}), trying again`)
        await sleep(REPORT_DELAYS_MS[attempt])
      }
    }
  }
}

export const tasksFetcher = new TasksFetcher()
