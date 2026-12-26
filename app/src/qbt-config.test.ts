import crypto from 'crypto'
import {describe, expect, it} from 'vitest'
import {appSettings, passwordHash, setIniValues} from './qbt-config'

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

describe('appSettings', () => {
  // On a Mac any program can reach localhost; none of the checks the Docker
  // image turns off may be off here.
  it('keeps the web interface on localhost and behind its checks', () => {
    const {Preferences} = appSettings({port: 5000, passwordHash: '@ByteArray(a:b)', downloads: '/d'})
    expect(Preferences['WebUI\\Address']).toBe('127.0.0.1')
    expect(Preferences['WebUI\\LocalHostAuth']).toBe('true')
    expect(Preferences['WebUI\\CSRFProtection']).toBe('true')
    expect(Preferences['WebUI\\HostHeaderValidation']).toBe('true')
    expect(Preferences['WebUI\\Password_PBKDF2']).toBe('"@ByteArray(a:b)"')
  })
})
