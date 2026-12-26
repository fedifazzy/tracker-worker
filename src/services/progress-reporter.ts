import {torrentClient} from './torrent-client'
import {createTrackerClient} from './tracker-client'
import {workerIdentity} from './worker-identity'

export class ProgressReporter {
  private readonly reportInterval = 15000
  private readonly httpClient = createTrackerClient()
  private intervalId: ReturnType<typeof setInterval> | null = null

  start() {
    this.intervalId = setInterval(() => {
      this.report()
    }, this.reportInterval)
  }

  stop() {
    if (this.intervalId) {
      clearInterval(this.intervalId)
      this.intervalId = null
    }
  }

  private async report() {
    if (!workerIdentity.canCall()) return
    try {
      const torrents = await torrentClient.getDownloadingTorrents()
      if (torrents.length === 0) return

      await this.httpClient.post('/progress', {torrents})
    } catch (error: any) {
      console.log("Can't report progress", error?.message)
    }
  }
}

export const progressReporter = new ProgressReporter()
