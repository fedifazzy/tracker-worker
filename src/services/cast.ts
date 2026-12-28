import os from 'os'
import path from 'path'
import {appConfig} from '../config'
import {CastResult, CastTaskPayload, TaskError, TorrentFile} from '../models'
import {DlnaRenderer, Playable} from './dlna-renderer'
import {findRenderers} from './ssdp'
import {contentTypeFor, streamServer} from './stream-server'
import {torrentClient} from './torrent-client'

const VIDEO_EXTENSIONS = ['.mkv', '.mp4', '.avi', '.m4v', '.mov', '.ts', '.webm', '.mpg', '.mpeg']

/** How long the television gets to start reading after it said it would play. */
const FIRST_REQUEST_TIMEOUT_MS = 20_000

/**
 * The largest video file in the torrent. Releases routinely ship a `sample.mkv`
 * beside the feature, along with subtitles and artwork, and size separates them
 * reliably where names do not.
 */
export function pickPlayableFile(files: TorrentFile[]): TorrentFile | null {
  if (files.length === 0) return null

  const videos = files.filter((file) => VIDEO_EXTENSIONS.indexOf(path.extname(file.name).toLowerCase()) >= 0)
  const candidates = videos.length > 0 ? videos : files

  return candidates.reduce((best, file) => (file.size > best.size ? file : best))
}

const ipv4ToInt = (address: string): number | null => {
  const parts = address.split('.').map(Number)
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return null
  return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0
}

/**
 * The address of this computer that the renderer can reach: the one on the
 * renderer's own network. A Mac often has several, Wi-Fi and a VPN, say, and
 * the first one is not necessarily it.
 */
export function localAddressFor(rendererHost: string, interfaces = os.networkInterfaces()): string | null {
  const target = ipv4ToInt(rendererHost)
  const candidates: {address: string; netmask: string}[] = []
  for (const list of Object.values(interfaces)) {
    for (const entry of list ?? []) {
      if (entry.family === 'IPv4' && !entry.internal) candidates.push(entry)
    }
  }
  for (const {address, netmask} of candidates) {
    const local = ipv4ToInt(address)
    const mask = ipv4ToInt(netmask)
    if (target !== null && local !== null && mask !== null && ((local & mask) >>> 0) === ((target & mask) >>> 0)) {
      return address
    }
  }
  return candidates[0]?.address ?? null
}

export class CastService {
  private readonly renderers = new Map<string, DlnaRenderer>()

  /**
   * Hands the renderer a URL on this worker's stream server and tells it to
   * play. The torrent does not have to be finished — the stream server blocks
   * on pieces that have not landed instead of serving the holes as zeros, which
   * is the whole reason casting does not just point at the file on disk.
   *
   * It counts as played once the renderer asks for the file: a renderer may
   * accept Play and then do nothing at all.
   */
  async cast({hash, fileIndex}: CastTaskPayload): Promise<CastResult> {
    if (!appConfig.DLNA_RENDERER_URL) throw new TaskError('no_tv', 'No television has been chosen')
    const port = Number(appConfig.STREAM_PORT)
    if (!port) throw new TaskError('failed', 'STREAM_PORT is not set, so the stream server is not running')

    const files = await torrentClient.files(hash)
    const file = fileIndex === undefined ? pickPlayableFile(files) : files[fileIndex]
    if (!file) throw new TaskError('failed', `Torrent ${hash} holds nothing playable`)

    let location = appConfig.DLNA_RENDERER_URL
    // Configured where the worker cannot see the right address itself, inside
    // a bridged container; worked out from the renderer's network otherwise.
    const host =
      appConfig.STREAM_HOST && appConfig.STREAM_HOST !== 'auto'
        ? appConfig.STREAM_HOST
        : localAddressFor(new URL(location).hostname)
    if (!host) throw new TaskError('failed', 'This computer has no address on any network')

    const name = path.basename(file.name)
    const url = `http://${host}:${port}${streamServer.pathFor(hash, file.index, name)}`
    const item: Playable = {url, title: name, mime: contentTypeFor(name), size: file.size}

    // Before Play: a quick renderer asks for the file before Play has answered.
    const requested = streamServer.waitForRequest(hash, file.index, FIRST_REQUEST_TIMEOUT_MS)
    try {
      await this.renderer(location).play(item)
    } catch (error: any) {
      // Restarted, it may answer on another port: find it again by its identity.
      const moved = await this.findAgain()
      if (!moved || moved === location) throw new TaskError('tv_unreachable', error?.message)
      location = moved
      try {
        await this.renderer(location).play(item)
      } catch (again: any) {
        throw new TaskError('tv_unreachable', again?.message)
      }
    }

    if (!(await requested)) {
      throw new TaskError('tv_no_request', `The renderer accepted ${url} but did not ask for it`)
    }
    return {title: name, url}
  }

  private renderer(location: string): DlnaRenderer {
    let renderer = this.renderers.get(location)
    if (!renderer) {
      renderer = new DlnaRenderer(location)
      this.renderers.set(location, renderer)
    }
    return renderer
  }

  /** The chosen renderer's current address, if it can still be found on the network. */
  private async findAgain(): Promise<string | null> {
    const udn = appConfig.DLNA_RENDERER_UDN
    if (!udn) return null
    try {
      return (await findRenderers()).find((renderer) => renderer.udn === udn)?.location ?? null
    } catch {
      return null
    }
  }
}

export const castService = new CastService()
