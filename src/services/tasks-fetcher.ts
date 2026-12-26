import {Task, TaskCompletePayload, TaskType} from '../models'
import {taskProcessor} from './task-processor'
import {progressReporter} from './progress-reporter'
import {createTrackerClient} from './tracker-client'
import {workerIdentity} from './worker-identity'

/** How often a worker nobody has paired yet asks whether someone pressed Start. */
const PAIRING_CHECK_MS = 10_000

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

      for (const task of response.data) {
        let result: TaskCompletePayload = undefined
        try {
          result = await taskProcessor.process(task)
        } catch (error: any) {
          console.error(`Failed to process task ${task.id} (${task.type}):`, error?.message)
        }
        await this.taskDone(task.id, task.type, result)
      }
    } catch (error: any) {
      // Refused: the key was disconnected, or the old way was closed by pairing
      // from somewhere else. Ask the server where this worker stands now.
      if (error?.response?.status === 401) {
        workerIdentity.refused()
        await workerIdentity.refresh()
      }
      else console.log("Can't fetch tasks", error?.message)
    }
  }

  private async taskDone(id: number, type: TaskType, payload: TaskCompletePayload) {
    console.log('Task complete:', JSON.stringify({id, type, payload}))
    try {
      await this.httpClient.post('/task-done', {id, type, payload})
    } catch (error: any) {
      console.error(`Failed to report task ${id} completion:`, error?.message)
    }
  }
}

export const tasksFetcher = new TasksFetcher()
