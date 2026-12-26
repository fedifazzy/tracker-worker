import {qbittorrent} from './qbittorrent-service'
import {addingHashes} from './task-processor'
import {createTrackerClient} from './tracker-client'
import {workerIdentity} from './worker-identity'

/** Put on a torrent once the server has been told it finished. */
export const REPORTED_TAG = 'feditracker-reported'

const CHECK_MS = 30_000

/**
 * What done.js does in Docker, where qBittorrent runs it for every finished
 * torrent. The app has no node to run a script with, so it asks qBittorrent
 * every half minute what has finished and was not reported yet. What it
 * reported gets a tag, which lives in qBittorrent's own state: it survives a
 * restart and needs no file of ours.
 */
export class CompletionWatcher {
  private readonly httpClient = createTrackerClient()
  private checking = false

  start() {
    setInterval(() => void this.check(), CHECK_MS)
  }

  async check(): Promise<void> {
    if (this.checking || !workerIdentity.canCall()) return
    this.checking = true
    try {
      for (const torrent of await qbittorrent.finished()) {
        // Reported already, or added by a task whose report is still on its
        // way: the server has to learn who asked for it first.
        if (torrent.tags.indexOf(REPORTED_TAG) >= 0 || addingHashes.has(torrent.hash)) continue

        await this.httpClient.post('/downloaded', {hash: torrent.hash, torrentName: torrent.name})
        await qbittorrent.addTag(torrent.hash, REPORTED_TAG)
      }
    } catch (error: any) {
      console.log("Can't report finished downloads", error?.message)
    } finally {
      this.checking = false
    }
  }
}

export const completionWatcher = new CompletionWatcher()
