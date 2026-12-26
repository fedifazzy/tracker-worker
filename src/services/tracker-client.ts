import {AxiosInstance} from 'axios'
import {appConfig} from '../config'
import {createHttpClient} from '../http'
import {workerIdentity} from './worker-identity'

/**
 * The client for the bot's server, and only for it: createHttpClient also talks
 * to the television and to the torrent client, and the key must never go there.
 *
 * A paired worker sends its key. A worker from before keys names itself the
 * old way until it is paired, because the server refuses a key it does not
 * know even when a known name comes with it.
 */
export function createTrackerClient(): AxiosInstance {
  const client = createHttpClient(appConfig.TRACKER_API_URL)

  client.interceptors.request.use((config) => {
    const identity = workerIdentity.get()

    if (identity.mode === 'key') {
      config.headers.set('Authorization', `Bearer ${identity.key}`)
    } else if (identity.mode === 'legacy') {
      if ((config.method ?? 'get').toLowerCase() === 'get') {
        config.params = {...config.params, workerId: identity.workerId}
      } else if (config.data && typeof config.data === 'object') {
        // A retried request arrives here again with its body already a string,
        // and with the name already in it.
        config.data = {...config.data, workerId: identity.workerId}
      }
    }
    return config
  })

  return client
}
