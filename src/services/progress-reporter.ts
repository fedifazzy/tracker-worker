import {torrentClient} from './torrent-client'
import {createTrackerClient} from './tracker-client'
import {workerIdentity} from './worker-identity'
import {appBridge} from './app-bridge'
import {streamServer} from './stream-server'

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
    try {
      const torrents = await torrentClient.getDownloadingTorrents()
      // The app keeps the Mac awake while something is coming in, paired or not,
      // and does not restart to update while that or a film is going on.
      appBridge.send({
        type: 'activity',
        downloading: torrents.filter((torrent) => torrent.percentDone < 1).length,
        playing: streamServer.isPlaying(),
      })
      if (torrents.length === 0 || !workerIdentity.canCall()) return

      await this.httpClient.post('/progress', {torrents})
    } catch (error: any) {
      console.log("Can't report progress", error?.message)
    }
  }
}

export const progressReporter = new ProgressReporter()
