#!/usr/bin/node
import {uploadFiles, removeFiles, addPlaylist, hasFiles} from './utils'
import {appConfig} from './config'
import {createTrackerClient} from './services/tracker-client'
import {workerIdentity} from './services/worker-identity'

const main = async () => {
  // Transmission sets these in the environment; qBittorrent has no equivalent
  // and passes "%N" "%I" as arguments instead.
  const torrentName = process.env.TR_TORRENT_NAME || process.argv[2]
  const hash = process.env.TR_TORRENT_HASH || process.argv[3]

  if (!hasFiles(torrentName)) return

  if (appConfig.S3_BUCKET) {
    const files = await uploadFiles(torrentName)
    if (files.length === 0) return

    removeFiles(torrentName)
    await addPlaylist(files, torrentName)
  }

  // A process of its own, started by the torrent client, so it finds out
  // afresh whether the worker is paired.
  await workerIdentity.refresh()
  if (!workerIdentity.canCall()) return

  try {
    await createTrackerClient().post('/downloaded', {hash, torrentName: `${torrentName}`})
  } catch (e) {
    console.error('Failed to report download:', e?.message)
  }
}

main()
