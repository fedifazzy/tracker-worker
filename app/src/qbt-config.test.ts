import crypto from 'crypto'
import {describe, expect, it} from 'vitest'
import {announcedPort, appSettings, passwordHash, sessionCookie, setIniValues} from './qbt-config'

describe('passwordHash', () => {
  // qBittorrent checks a login against this, so it has to be its own format.
  it('is PBKDF2-SHA512 of the password with the salt in front', () => {
    const salt = Buffer.alloc(16, 7)
    const value = passwordHash('secret', salt)

    const [, saltB64, hashB64] = /^@ByteArray\(([^:]+):([^)]+)\)$/.exec(value) ?? []
    expect(Buffer.from(saltB64, 'base64')).toEqual(salt)
    expect(Buffer.from(hashB64, 'base64')).toEqual(crypto.pbkdf2Sync('secret', salt, 100_000, 64, 'sha512'))
  })
})

describe('setIniValues', () => {
  const written = [
    '[BitTorrent]',
    'Session\\Port=51413',
    'Session\\DefaultSavePath=/old',
    '',
    '[Preferences]',
    'General\\Locale=en',
    'WebUI\\Port=8080',
    '',
  ].join('\n')

  it('changes the keys it is given and keeps the rest of qBittorrent’s file', () => {
    const result = setIniValues(written, {
      BitTorrent: {'Session\\DefaultSavePath': '/Users/fedi/feditracker'},
      Preferences: {'WebUI\\Port': '53311', 'WebUI\\Address': '127.0.0.1'},
    })

    expect(result).toBe(
      [
        '[BitTorrent]',
        'Session\\Port=51413',
        'Session\\DefaultSavePath=/Users/fedi/feditracker',
        '',
        '[Preferences]',
        'General\\Locale=en',
        'WebUI\\Port=53311',
        'WebUI\\Address=127.0.0.1',
        '',
      ].join('\n')
    )
  })

  it('starts a file from nothing', () => {
    expect(setIniValues('', {Preferences: {'WebUI\\Port': '1'}})).toBe('[Preferences]\nWebUI\\Port=1\n')
  })

  it('adds a section the file did not have', () => {
    expect(setIniValues('[Meta]\nMigrationVersion=8\n', {Preferences: {'WebUI\\Port': '1'}})).toBe(
      '[Meta]\nMigrationVersion=8\n\n[Preferences]\nWebUI\\Port=1\n'
    )
  })

  it('gives the same file when run twice', () => {
    const settings = appSettings({port: 5000, passwordHash: '@ByteArray(a:b)', downloads: '/d'})
    const once = setIniValues(written, settings)
    expect(setIniValues(once, settings)).toBe(once)
  })
})

describe('setIniValues taking keys out', () => {
  it('drops a key given as null and leaves an emptied section alone', () => {
    expect(setIniValues('[Preferences]\nGeneral\\Locale=en\nWebUI\\Port=8080\n', {Preferences: {'WebUI\\Port': null}})).toBe(
      '[Preferences]\nGeneral\\Locale=en\n'
    )
    expect(setIniValues('[Meta]\nMigrationVersion=12\n', {Preferences: {'WebUI\\Port': null}})).toBe(
      '[Meta]\nMigrationVersion=12\n'
    )
  })
})

describe('appSettings', () => {
  // On a Mac any program can reach localhost; none of the checks the Docker
  // image turns off may be off here.
  it('keeps the web interface on localhost and behind its checks', () => {
    const {WebUI} = appSettings({port: 5000, passwordHash: '@ByteArray(a:b)', downloads: '/d'})
    expect(WebUI.Address).toBe('127.0.0.1')
    expect(WebUI.LocalHostAuth).toBe('true')
    expect(WebUI.CSRFProtection).toBe('true')
    expect(WebUI.HostHeaderValidation).toBe('true')
    expect(WebUI.Password_PBKDF2).toBe('"@ByteArray(a:b)"')
  })

  // A profile qBittorrent 5 has opened once: it moved the web interface to
  // [WebUI] then and reads it from nowhere else, while the old keys the app
  // went on writing to [Preferences] sat there unread. The port of the first
  // start stayed, and the app looked for qBittorrent on a new one.
  it('sets the port where qBittorrent 5 reads it, on a profile it has opened before', () => {
    const opened = [
      '[Meta]',
      'MigrationVersion=12',
      '',
      '[Preferences]',
      'General\\Locale=en',
      'WebUI\\Port=54920',
      'WebUI\\Address=127.0.0.1',
      '',
      '[WebUI]',
      'Address=127.0.0.1',
      'Port=61166',
      'Username=feditracker',
      '',
    ].join('\n')

    const result = setIniValues(opened, appSettings({port: 50123, passwordHash: '@ByteArray(a:b)', downloads: '/d'}))

    expect(result).toContain('[WebUI]\nAddress=127.0.0.1\nPort=50123\n')
    expect(result).not.toContain('61166')
    expect(result).not.toMatch(/WebUI\\(Port|Address)=/)
    expect(result).toContain('General\\Locale=en')
  })
})

describe('announcedPort', () => {
  it('reads the port qBittorrent says its web interface is on', () => {
    expect(announcedPort('******** Information ********\nTo control qBittorrent, access the WebUI at: http://127.0.0.1:61166\n')).toBe(61166)
    expect(announcedPort('WebUI will be started shortly after internal preparations. Please wait...')).toBeNull()
  })
})

describe('sessionCookie', () => {
  // 5.0 renamed the cookie, and a login that looked for SID= failed on the Mac.
  it('finds the cookie of either version', () => {
    expect(sessionCookie(['SID=abc; HttpOnly; path=/'])).toBe('SID=abc')
    expect(sessionCookie(['QBT_SID_49192=xyz; HttpOnly; SameSite=Strict; path=/'])).toBe('QBT_SID_49192=xyz')
  })

  it('ignores other cookies and an answer without one', () => {
    expect(sessionCookie(['other=1', 'QBT_SID_8080=s'])).toBe('QBT_SID_8080=s')
    expect(sessionCookie([])).toBeNull()
  })
})
