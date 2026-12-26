process.on('uncaughtException', (err) => {
  console.error(err?.message || err)
})

process.on('unhandledRejection', (rejection: any) => {
  console.error(rejection?.message || rejection)
})

import {appConfig, isApp, shareConfigWithDoneScript} from './config'
import {tasksFetcher} from './services/tasks-fetcher'
import {appBridge} from './services/app-bridge'
import {completionWatcher} from './services/completion-watcher'
import {workerIdentity} from './services/worker-identity'
import {streamServer} from './services/stream-server'
import {initTorrentClient} from './services/torrent-client'

shareConfigWithDoneScript()
initTorrentClient().catch((error) => console.error(error?.message || error))

// The app shows where the worker stands and asks for things in its menu; in
// Docker none of this goes anywhere.
workerIdentity.onChange((identity) =>
  appBridge.send({
    type: 'identity',
    mode: identity.mode,
    workerId: identity.mode === 'unpaired' ? null : identity.workerId,
    ownerName: identity.mode === 'key' ? identity.ownerName : null,
    link: workerIdentity.link(),
  })
)
appBridge.on('poll-now', () => void tasksFetcher.getTasks())
appBridge.on('disconnect', () =>
  workerIdentity.disconnect().catch((error) => console.error("Can't disconnect:", error?.message))
)

tasksFetcher.start()
if (isApp) completionWatcher.start()

// Off unless a port is configured: the stream server has no authentication and
// belongs on the LAN only, so turning it on has to be a deliberate act.
const streamPort = Number(appConfig.STREAM_PORT)
if (streamPort) streamServer.listen(streamPort)
