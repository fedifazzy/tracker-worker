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

export type IniValues = Record<string, Record<string, string>>

/**
 * Sets keys in a QSettings INI file and leaves everything else as qBittorrent
 * wrote it. Rewriting the whole file would throw away every setting it keeps
 * there itself. Keys are written the way QSettings writes them: `WebUI\Port`
 * under `[Preferences]`.
 */
export function setIniValues(ini: string, values: IniValues): string {
  const lines = ini === '' ? [] : ini.split(/\r?\n/)
  const pending = new Map(Object.entries(values).map(([section, keys]) => [section, new Map(Object.entries(keys))]))

  let section = ''
  const out: string[] = []

  const flush = (name: string) => {
    const keys = pending.get(name)
    if (!keys) return
    // Keep the section's blank separator line after the new keys.
    let insertAt = out.length
    while (insertAt > 0 && out[insertAt - 1].trim() === '') insertAt--
    out.splice(insertAt, 0, ...[...keys].map(([key, value]) => `${key}=${value}`))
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
      out.push(`${key}=${keys.get(key)}`)
      keys.delete(key)
      continue
    }
    out.push(line)
  }
  flush(section)

  // Sections the file did not have yet.
  for (const [name, keys] of pending) {
    if (out.length && out[out.length - 1].trim() !== '') out.push('')
    out.push(`[${name}]`, ...[...keys].map(([key, value]) => `${key}=${value}`))
  }

  return out.join('\n').replace(/\n*$/, '\n')
}

/**
 * Everything the app decides for qBittorrent. The rest of the file is
 * qBittorrent's own. The web interface answers on localhost only, on a port
 * chosen at every start, and wants a password: on a Mac any program may talk
 * to localhost, so none of the checks the Docker image switches off are off
 * here.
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
    Preferences: {
      'WebUI\\Address': '127.0.0.1',
      'WebUI\\Port': String(port),
      'WebUI\\Username': 'feditracker',
      'WebUI\\Password_PBKDF2': `"${hash}"`,
      'WebUI\\LocalHostAuth': 'true',
      'WebUI\\CSRFProtection': 'true',
      'WebUI\\HostHeaderValidation': 'true',
      'WebUI\\UseUPnP': 'false',
    },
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
