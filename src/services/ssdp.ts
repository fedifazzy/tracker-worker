import dgram from 'dgram'
import {createHttpClient} from '../http'
import {findControlUrl} from './dlna-renderer'

const MULTICAST = '239.255.255.250'
const PORT = 1900
const MEDIA_RENDERER = 'urn:schemas-upnp-org:device:MediaRenderer:1'
const AVTRANSPORT = 'urn:schemas-upnp-org:service:AVTransport:1'

/** A television or other player that can be told to play a URL. */
export type Renderer = {
  name: string
  /** Its description, which is what DlnaRenderer is given. The port may change when it restarts. */
  location: string
  /** Stays the same across restarts, so a renderer that moved can be found again. */
  udn: string
}

/** The LOCATION header of an SSDP answer. */
export function locationOf(answer: string): string | null {
  const match = /^location:\s*(\S+)\s*$/im.exec(answer)
  return match ? match[1] : null
}

/** Name and identity from a device description, if it can play what it is sent. */
export function describe(xml: string, location: string): Renderer | null {
  if (!findControlUrl(xml, AVTRANSPORT)) return null
  const name = /<friendlyName>([^<]*)<\/friendlyName>/.exec(xml)?.[1]?.trim() || new URL(location).hostname
  const udn = /<UDN>([^<]*)<\/UDN>/.exec(xml)?.[1]?.trim() || location
  return {name: decodeXml(name), location, udn}
}

/**
 * Asks the local network who can play video, and waits a few seconds for the
 * answers. UDP gets lost, so the question goes out twice. On macOS the first
 * search after installing may also be refused while the system asks the user
 * for the Local Network privilege, which is why the app offers to search again.
 */
export async function findRenderers(waitMs = 3000): Promise<Renderer[]> {
  const socket = dgram.createSocket({type: 'udp4', reuseAddr: true})
  const locations = new Set<string>()
  socket.on('message', (message) => {
    const location = locationOf(message.toString())
    if (location) locations.add(location)
  })

  try {
    await new Promise<void>((resolve, reject) => {
      socket.once('error', reject)
      socket.bind(0, () => resolve())
    })
    const search = Buffer.from(
      ['M-SEARCH * HTTP/1.1', `HOST: ${MULTICAST}:${PORT}`, 'MAN: "ssdp:discover"', 'MX: 2', `ST: ${MEDIA_RENDERER}`, '', ''].join(
        '\r\n'
      )
    )
    for (let attempt = 0; attempt < 2; attempt++) {
      socket.send(search, PORT, MULTICAST)
      await new Promise((resolve) => setTimeout(resolve, waitMs / 2))
    }
  } finally {
    socket.close()
  }

  const client = createHttpClient('')
  const renderers = await Promise.all(
    [...locations].map(async (location) => {
      try {
        const {data} = await client.get<string>(location, {responseType: 'text', timeout: 3000})
        return describe(String(data), location)
      } catch {
        return null
      }
    })
  )

  // One device may answer from several addresses; keep one of each.
  const byUdn = new Map<string, Renderer>()
  for (const renderer of renderers) if (renderer && !byUdn.has(renderer.udn)) byUdn.set(renderer.udn, renderer)
  return [...byUdn.values()]
}

function decodeXml(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}
