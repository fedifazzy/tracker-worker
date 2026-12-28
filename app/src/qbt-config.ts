import crypto from 'crypto'

/**
 * qBittorrent's hash of the web interface password, as it stores it: PBKDF2
 * with HMAC-SHA512, 100 000 rounds, a 16-byte salt and a 64-byte key, written
 * as base64 salt and hash joined by a colon (src/base/utils/password.cpp).
 */
export function passwordHash(password: string, salt = crypto.randomBytes(16)): string {
  const hash = crypto.pbkdf2Sync(password, salt, 100_000, 64, 'sha512')
  return `@ByteArray(${salt.toString('base64')}:${hash.toString('base64')})`
}

/** A value to write, or null for a key to take out. */
export type IniValues = Record<string, Record<string, string | null>>

/**
 * Sets keys in a QSettings INI file and leaves everything else as qBittorrent
 * wrote it. Rewriting the whole file would throw away every setting it keeps
 * there itself. Keys are written the way QSettings writes them: `Port` under
 * `[WebUI]`, `Session\DefaultSavePath` under `[BitTorrent]`.
 */
export function setIniValues(ini: string, values: IniValues): string {
  const lines = ini === '' ? [] : ini.split(/\r?\n/)
  const pending = new Map(Object.entries(values).map(([section, keys]) => [section, new Map(Object.entries(keys))]))

  let section = ''
  const out: string[] = []

  const written = (keys: Map<string, string | null>) =>
    [...keys].flatMap(([key, value]) => (value === null ? [] : [`${key}=${value}`]))

  const flush = (name: string) => {
    const keys = pending.get(name)
    if (!keys) return
    // Keep the section's blank separator line after the new keys.
    let insertAt = out.length
    while (insertAt > 0 && out[insertAt - 1].trim() === '') insertAt--
    out.splice(insertAt, 0, ...written(keys))
    pending.delete(name)
  }

  for (const line of lines) {
    const header = /^\s*\[(.+)\]\s*$/.exec(line)
    if (header) {
      flush(section)
      section = header[1]
      out.push(line)
      continue
    }

    const keys = pending.get(section)
    const key = /^([^=]+)=/.exec(line)?.[1]?.trim()
    if (keys && key !== undefined && keys.has(key)) {
      const value = keys.get(key)
      if (value !== null) out.push(`${key}=${value}`)
      keys.delete(key)
      continue
    }
    out.push(line)
  }
  flush(section)

  // Sections the file did not have yet.
  for (const [name, keys] of pending) {
    const lines = written(keys)
    if (lines.length === 0) continue
    if (out.length && out[out.length - 1].trim() !== '') out.push('')
    out.push(`[${name}]`, ...lines)
  }

  return out.join('\n').replace(/\n*$/, '\n')
}

/** The web interface's settings, which qBittorrent 5 keeps under `[WebUI]`. */
const WEBUI_KEYS = [
  'Address',
  'Port',
  'Username',
  'Password_PBKDF2',
  'LocalHostAuth',
  'CSRFProtection',
  'HostHeaderValidation',
  'UseUPnP',
]

/**
 * Everything the app decides for qBittorrent. The rest of the file is
 * qBittorrent's own. The web interface answers on localhost only, on a port
 * chosen at every start, and wants a password: on a Mac any program may talk
 * to localhost, so none of the checks the Docker image switches off are off
 * here.
 *
 * qBittorrent 5 reads the web interface's settings from `[WebUI]`. It moves
 * them there from `[Preferences]`, where 4.x had them, once, the first time it
 * opens a profile (src/app/upgrade.cpp, migration 12). Up to 0.4.1 the app
 * wrote them under `[Preferences]`, so they counted only at the first start:
 * after that qBittorrent kept the port of that start, while the app looked for
 * it on a new one. Those old keys are taken out.
 */
export function appSettings({port, passwordHash: hash, downloads}: {port: number; passwordHash: string; downloads: string}): IniValues {
  return {
    // The notice qBittorrent shows once. A process without a terminal cannot
    // answer it; the --confirm-legal-notice flag would do the same, but 4.5.2
    // does not know it and exits.
    LegalNotice: {Accepted: 'true'},
    BitTorrent: {
      'Session\\DefaultSavePath': downloads,
      'Session\\Preallocation': 'true',
      // Once a download has finished it is not seeded on: a laptop is not a seedbox.
      'Session\\GlobalMaxRatio': '0',
      'Session\\QueueingSystemEnabled': 'false',
    },
    WebUI: {
      Address: '127.0.0.1',
      Port: String(port),
      Username: 'feditracker',
      Password_PBKDF2: `"${hash}"`,
      LocalHostAuth: 'true',
      CSRFProtection: 'true',
      HostHeaderValidation: 'true',
      UseUPnP: 'false',
    },
    Preferences: Object.fromEntries(WEBUI_KEYS.map((key) => [`WebUI\\${key}`, null])),
  }
}

/**
 * The session cookie from a login's Set-Cookie headers: SID up to 4.6, and
 * QBT_SID_<port> from 5.0 on, so that two instances on one host do not log
 * each other out (src/webui/webapplication.cpp).
 */
export function sessionCookie(setCookies: string[]): string | null {
  for (const header of setCookies) {
    const pair = header.split(';')[0].trim()
    const name = pair.split('=')[0]
    if (name === 'SID' || name.startsWith('QBT_SID_')) return pair
  }
  return null
}

/**
 * The port of the web interface as qBittorrent announces it on its output:
 * "To control qBittorrent, access the WebUI at: http://127.0.0.1:61166".
 */
export function announcedPort(output: string): number | null {
  const port = /access the WebUI at: https?:\/\/[^\s/]+:(\d+)/.exec(output)?.[1]
  return port ? Number(port) : null
}
