import {execFileSync, spawnSync} from 'child_process'
import crypto from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import {afterEach, describe, expect, it, vi} from 'vitest'
import {HELPER_SCRIPT, Updater, UpdateState, atLeast, isNewer, readRelease} from './updater'

const ZIP = Buffer.from('not really a zip, but the bytes that were published')
const SHA = crypto.createHash('sha256').update(ZIP).digest('hex')
const URL = 'https://github.com/fedifazzy/tracker-worker/releases/download/app-v0.4.1/feditracker-arm64.zip'

const latest = (overrides: Record<string, unknown> = {}) => ({
  tag_name: 'app-v0.4.1',
  draft: false,
  assets: [
    {name: 'qBittorrent-5.3.2-source.tar.gz', browser_download_url: 'x', size: 1},
    {name: 'feditracker-arm64.zip', browser_download_url: URL, size: ZIP.length, digest: `sha256:${SHA}`},
  ],
  ...overrides,
})

const dirs: string[] = []
const tempDir = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'updater-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, {recursive: true, force: true})
})

/** GitHub: its API, and then the file. */
function fakeGitHub(release: unknown, body: Buffer = ZIP) {
  return vi.fn(async (url: string | URL | Request) =>
    String(url).startsWith('https://api.github.com/')
      ? new Response(JSON.stringify(release), {status: 200})
      : new Response(new Uint8Array(body), {status: 200})
  ) as unknown as typeof fetch
}

/** The tools of macOS: ditto makes the app it would unpack, plutil reads it back. */
function fakeMac(plist: Record<string, string> = {}) {
  const values: Record<string, string> = {
    CFBundleIdentifier: 'download.fedifazzy.feditracker',
    CFBundleShortVersionString: '0.4.1',
    LSMinimumSystemVersion: '14.4',
    ...plist,
  }
  return vi.fn(async (file: string, args: string[]) => {
    if (file === '/usr/bin/ditto') {
      const app = path.join(args[3], 'feditracker.app', 'Contents')
      fs.mkdirSync(app, {recursive: true})
      fs.writeFileSync(path.join(app, 'Info.plist'), '<plist/>')
      fs.writeFileSync(path.join(app, 'version'), '0.4.1')
    }
    if (file === '/usr/bin/plutil') return {stdout: `${values[args[1]] ?? ''}\n`}
    return {stdout: ''}
  })
}

function setUp(options: {fetch?: typeof fetch; exec?: ReturnType<typeof fakeMac>; systemVersion?: string} = {}) {
  const root = tempDir()
  const bundlePath = path.join(root, 'Applications', 'feditracker.app')
  fs.mkdirSync(path.join(bundlePath, 'Contents'), {recursive: true})
  fs.writeFileSync(path.join(bundlePath, 'Contents', 'version'), '0.4.0')
  const workDir = path.join(root, 'support', 'updates')
  const states: UpdateState[] = []
  const spawnDetached = vi.fn()
  const updater = new Updater({
    currentVersion: '0.4.0',
    bundlePath,
    workDir,
    systemVersion: options.systemVersion ?? '15.2',
    log: () => undefined,
    onState: (state) => states.push(state),
    fetch: options.fetch ?? fakeGitHub(latest()),
    exec: options.exec ?? fakeMac(),
    spawnDetached,
  })
  return {updater, bundlePath, workDir, states, spawnDetached}
}

describe('versions', () => {
  it('knows which of two versions is newer', () => {
    expect(isNewer('0.4.1', '0.4.0')).toBe(true)
    expect(isNewer('0.10.0', '0.9.3')).toBe(true)
    expect(isNewer('0.4.0', '0.4.0')).toBe(false)
    expect(isNewer('0.3.9', '0.4.0')).toBe(false)
    expect(isNewer('0.5.0-beta', '0.4.0')).toBe(false)
  })

  it('compares macOS versions however many parts they have', () => {
    expect(atLeast('15.2', '14.4')).toBe(true)
    expect(atLeast('14.4', '14.4')).toBe(true)
    expect(atLeast('14.10', '14.4')).toBe(true)
    expect(atLeast('14.3.1', '14.4')).toBe(false)
  })
})

describe('readRelease', () => {
  it('finds the app and its checksum in the latest release', () => {
    expect(readRelease(latest())).toEqual({version: '0.4.1', url: URL, size: ZIP.length, sha256: SHA})
  })

  it('takes nothing that is not this release of the app from this repository', () => {
    expect(readRelease(latest({tag_name: 'v1.2.3'}))).toBeNull()
    expect(readRelease(latest({draft: true}))).toBeNull()
    expect(
      readRelease(latest({assets: [{name: 'feditracker-arm64.zip', browser_download_url: 'https://evil.example/x.zip', size: 1}]}))
    ).toBeNull()
    expect(readRelease({message: 'API rate limit exceeded'})).toBeNull()
  })
})

describe('Updater.check', () => {
  it('downloads a newer version and has it ready', async () => {
    const fetch = fakeGitHub(latest())
    const {updater, states} = setUp({fetch})

    await updater.check()

    const [, init] = vi.mocked(fetch).mock.calls[0]
    expect((init?.headers as Record<string, string>)['User-Agent']).toBe('feditracker/0.4.0')

    expect(states).toEqual([
      {status: 'downloading', version: '0.4.1'},
      {status: 'ready', version: '0.4.1'},
    ])
  })

  it('leaves the current version alone', async () => {
    const {updater, states} = setUp({fetch: fakeGitHub(latest({tag_name: 'app-v0.4.0'}))})

    await updater.check()

    expect(states).toEqual([])
  })

  // A broken download is tried again next time.
  it('refuses a download that does not match its checksum, and tries it again later', async () => {
    const fetch = fakeGitHub(latest(), Buffer.alloc(ZIP.length, 'x'))
    const {updater, states} = setUp({fetch})

    await updater.check()
    await updater.check()

    expect(states.at(-1)).toMatchObject({status: 'manual', version: '0.4.1'})
    expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url) === URL)).toHaveLength(2)
  })

  // A release that cannot work here is not downloaded every six hours.
  it('does not try again a version that needs a newer macOS', async () => {
    const fetch = fakeGitHub(latest())
    const {updater, states} = setUp({fetch, systemVersion: '14.3'})

    await updater.check()
    await updater.check()

    expect(states).toContainEqual({status: 'manual', version: '0.4.1', reason: 'version 0.4.1 needs macOS 14.4'})
    expect(states.at(-1)).toMatchObject({status: 'manual', version: '0.4.1'})
    expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url) === URL)).toHaveLength(1)
  })

  it('refuses some other app', async () => {
    const {updater, states} = setUp({exec: fakeMac({CFBundleIdentifier: 'com.example.other'})})

    await updater.check()

    expect(states.at(-1)).toMatchObject({status: 'manual', reason: 'the download is some other app'})
  })
})

describe('Updater.install', () => {
  it('puts the new version in place, starts the helper and quits', async () => {
    const {updater, bundlePath, workDir, spawnDetached} = setUp()
    await updater.check()
    const quit = vi.fn()

    updater.install(quit, 4242)

    expect(fs.readFileSync(path.join(bundlePath, 'Contents', 'version'), 'utf8')).toBe('0.4.1')
    expect(fs.readFileSync(path.join(`${bundlePath}.old`, 'Contents', 'version'), 'utf8')).toBe('0.4.0')
    expect(spawnDetached).toHaveBeenCalledWith(HELPER_SCRIPT, [
      '4242',
      bundlePath,
      `${bundlePath}.old`,
      path.join(workDir, 'started-0.4.1'),
      '/usr/bin/open',
      '120',
      path.join(workDir, 'unusable-0.4.1'),
    ])
    expect(quit).toHaveBeenCalled()
    expect(updater.current).toEqual({status: 'installing', version: '0.4.1'})
  })

  it('keeps the app it has when the new one cannot be put in place', async () => {
    const {updater, bundlePath, workDir, spawnDetached} = setUp()
    await updater.check()
    fs.rmSync(path.join(workDir, 'new'), {recursive: true})
    const quit = vi.fn()

    updater.install(quit)

    expect(fs.readFileSync(path.join(bundlePath, 'Contents', 'version'), 'utf8')).toBe('0.4.0')
    expect(spawnDetached).not.toHaveBeenCalled()
    expect(quit).not.toHaveBeenCalled()
    expect(updater.current).toMatchObject({status: 'manual'})
  })
})

describe('Updater.started', () => {
  it('says it started and clears what the update left, but not what is known about bad versions', () => {
    const {updater, bundlePath, workDir} = setUp()
    fs.mkdirSync(path.join(workDir, 'new'), {recursive: true})
    fs.writeFileSync(path.join(workDir, 'unusable-0.3.9'), '')
    fs.mkdirSync(`${bundlePath}.old`)
    fs.mkdirSync(`${bundlePath}.failed`)

    updater.started()

    expect(fs.readdirSync(workDir).sort()).toEqual(['started-0.4.0', 'unusable-0.3.9'])
    expect(fs.existsSync(`${bundlePath}.old`)).toBe(false)
    expect(fs.existsSync(`${bundlePath}.failed`)).toBe(false)
  })
})

/**
 * The script itself, in sh: an `open` that starts the new version, which
 * writes that it started, or one whose new version never does.
 */
describe('the helper script', () => {
  function run(opensWell: boolean) {
    const root = tempDir()
    const app = path.join(root, 'feditracker.app')
    const old = `${app}.old`
    fs.mkdirSync(app)
    fs.writeFileSync(path.join(app, 'version'), 'new')
    fs.mkdirSync(old)
    fs.writeFileSync(path.join(old, 'version'), 'old')
    const started = path.join(root, 'started-0.4.1')
    const unusable = path.join(root, 'unusable-0.4.1')
    const opened = path.join(root, 'opened')
    const open = path.join(root, 'open')
    fs.writeFileSync(
      open,
      `#!/bin/sh\necho "$(cat "$1/version")" >> "${opened}"\n${opensWell ? `[ "$(cat "$1/version")" = new ] && : > "${started}"\n` : ''}`,
      {mode: 0o755}
    )
    // A process that is gone already: the old app has quit.
    const gone = spawnSync('/bin/sh', ['-c', 'echo $$']).stdout.toString().trim()

    execFileSync('/bin/sh', ['-c', HELPER_SCRIPT, 'test', gone, app, old, started, open, '1', unusable], {timeout: 20_000})
    return {app, old, opened, unusable}
  }

  it('opens the new version and leaves it there once it has started', () => {
    const {app, opened, unusable} = run(true)

    expect(fs.readFileSync(path.join(app, 'version'), 'utf8')).toBe('new')
    expect(fs.readFileSync(opened, 'utf8')).toBe('new\n')
    expect(fs.existsSync(unusable)).toBe(false)
  })

  it('puts the old version back when the new one never starts, and remembers that', () => {
    const {app, opened, unusable} = run(false)

    expect(fs.readFileSync(path.join(app, 'version'), 'utf8')).toBe('old')
    expect(fs.readFileSync(path.join(`${app}.failed`, 'version'), 'utf8')).toBe('new')
    expect(fs.readFileSync(opened, 'utf8')).toBe('new\nold\n')
    expect(fs.existsSync(unusable)).toBe(true)
  })
})
