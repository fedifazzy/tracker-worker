import {execFile, spawn} from 'child_process'
import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import {Readable} from 'stream'
import {pipeline} from 'stream/promises'
import {promisify} from 'util'

/**
 * The app updates itself the way app/install.sh installs it: the release's
 * zip from GitHub, unpacked next to the app and put in its place. Electron's
 * own updater cannot do it, because Squirrel.Mac wants an app signed by an
 * Apple developer, and this one has the free ad-hoc signature.
 *
 * Trust is GitHub's, as it is for the line in Terminal: what is published as
 * the latest release of the repository gets installed. What is checked is
 * that the file arrived whole (GitHub's SHA-256 of it), that it is this app,
 * newer, for this macOS, and that its signature still matches its contents.
 */

const REPO = 'fedifazzy/tracker-worker'
const LATEST = `https://api.github.com/repos/${REPO}/releases/latest`
const ASSET = 'feditracker-arm64.zip'
const DOWNLOADS = `https://github.com/${REPO}/releases/download/`
const BUNDLE_ID = 'download.fedifazzy.feditracker'
const APP_NAME = 'feditracker.app'
/** How long the new version has to start before the old one is put back. */
const START_TIMEOUT_S = 120

export type Release = {version: string; url: string; size: number; sha256: string | null}

/** Something about the release itself, which trying again would not change. */
class UnusableRelease extends Error {}

export type UpdateState =
  | {status: 'idle'}
  | {status: 'downloading'; version: string}
  | {status: 'ready'; version: string}
  /** Could not be done by the app: the menu offers the line for Terminal instead. */
  | {status: 'manual'; version: string; reason: string}
  | {status: 'installing'; version: string}

type Exec = (file: string, args: string[]) => Promise<{stdout: string}>

type Options = {
  currentVersion: string
  /** The running app, such as ~/Applications/feditracker.app. */
  bundlePath: string
  /** Where downloads are unpacked and the new version leaves word that it started. */
  workDir: string
  /** The macOS version, to skip a release that asks for a newer one. */
  systemVersion: string
  log: (line: string) => void
  onState: (state: UpdateState) => void
  fetch?: typeof fetch
  exec?: Exec
  /** Starts the script that waits for the app to quit and opens the new version. */
  spawnDetached?: (script: string, args: string[]) => void
  /** `open`, which macOS starts an app with. A test runs a stand-in. */
  openCommand?: string
}

const parts = (version: string): number[] | null => {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version.trim())
  return match ? match.slice(1).map(Number) : null
}

/** 0.10.0 is newer than 0.9.3; anything that is not three numbers is never newer. */
export function isNewer(candidate: string, current: string): boolean {
  const a = parts(candidate)
  const b = parts(current)
  if (!a || !b) return false
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i]
  return false
}

/** 14.4 is at least 14.4.0 and less than 14.10; a missing part is a zero. */
export function atLeast(version: string, minimum: string): boolean {
  const a = version.split('.').map((n) => Number(n) || 0)
  const b = minimum.split('.').map((n) => Number(n) || 0)
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? 0
    const y = b[i] ?? 0
    if (x !== y) return x > y
  }
  return true
}

/** The app's zip in GitHub's answer about the latest release, if it has one. */
export function readRelease(json: unknown): Release | null {
  const release = json as {tag_name?: unknown; draft?: unknown; assets?: unknown}
  if (typeof release?.tag_name !== 'string' || release.draft === true || !Array.isArray(release.assets)) return null
  const version = /^app-v(.+)$/.exec(release.tag_name)?.[1]
  if (!version || !parts(version)) return null

  const asset = (release.assets as {name?: unknown; browser_download_url?: unknown; size?: unknown; digest?: unknown}[])
    .find((item) => item?.name === ASSET)
  const url = asset?.browser_download_url
  if (typeof url !== 'string' || !url.startsWith(`${DOWNLOADS}${release.tag_name}/`)) return null
  if (typeof asset?.size !== 'number') return null

  const digest = typeof asset.digest === 'string' ? /^sha256:([0-9a-f]{64})$/.exec(asset.digest)?.[1] : undefined
  return {version, url, size: asset.size, sha256: digest ?? null}
}

const defaultExec: Exec = async (file, args) => {
  const {stdout} = await promisify(execFile)(file, args, {maxBuffer: 1024 * 1024})
  return {stdout}
}

const defaultSpawn = (script: string, args: string[]) => {
  spawn('/bin/sh', ['-c', script, 'feditracker-update', ...args], {detached: true, stdio: 'ignore'}).unref()
}

/**
 * Waits for the old app to quit, opens the new one and gives it
 * START_TIMEOUT_S to say it started. A new version that never does is
 * stopped and moved aside, the old one comes back, and the version is
 * written down so that it is not installed again.
 *
 * $1 the old app's pid, $2 the app, $3 the old version moved aside, $4 the
 * file the new version writes once it is up, $5 `open`, $6 the timeout,
 * $7 the file that says the version did not start.
 */
export const HELPER_SCRIPT = `
while kill -0 "$1" 2>/dev/null; do sleep 0.2; done
"$5" "$2"
i=0
while [ "$i" -lt "$6" ]; do
  [ -f "$4" ] && exit 0
  sleep 1
  i=$((i + 1))
done
: > "$7"
rm -rf "$2.failed"
mv "$2" "$2.failed" || exit 1
pkill -f "$2.failed/Contents/MacOS/" 2>/dev/null
sleep 2
mv "$3" "$2" && "$5" "$2"
`

export class Updater {
  private state: UpdateState = {status: 'idle'}
  private readonly exec: Exec
  private readonly fetch: typeof fetch
  private checking = false

  constructor(private readonly options: Options) {
    this.exec = options.exec ?? defaultExec
    this.fetch = options.fetch ?? fetch
  }

  get current(): UpdateState {
    return this.state
  }

  private set(state: UpdateState): void {
    this.state = state
    this.options.onState(state)
  }

  /** The version the new app writes once it has started, for the helper to see. */
  private startedFile(version: string): string {
    return path.join(this.options.workDir, `started-${version}`)
  }

  /** A version that did not start here, or cannot work here: it is not tried again. */
  private unusableFile(version: string): string {
    return path.join(this.options.workDir, `unusable-${version}`)
  }

  /**
   * Asks GitHub for the latest release and, if it is newer, downloads and
   * checks it, so that it is ready to be put in place. Anything that goes
   * wrong leaves the line for Terminal to install it with.
   */
  async check(): Promise<void> {
    if (this.checking || this.state.status === 'ready' || this.state.status === 'installing') return
    this.checking = true
    let release: Release | null = null
    try {
      // GitHub refuses an API request that does not say who is asking.
      const response = await this.fetch(LATEST, {
        headers: {Accept: 'application/vnd.github+json', 'User-Agent': `feditracker/${this.options.currentVersion}`},
      })
      if (!response.ok) throw new Error(`GitHub answered ${response.status}`)
      release = readRelease(await response.json())
      if (!release || !isNewer(release.version, this.options.currentVersion)) return
      if (fs.existsSync(this.unusableFile(release.version))) {
        throw new UnusableRelease(`version ${release.version} did not start or cannot work on this Mac`)
      }

      this.set({status: 'downloading', version: release.version})
      const zip = await this.download(release)
      await this.prepare(zip, release.version)
      this.set({status: 'ready', version: release.version})
    } catch (error) {
      this.options.log(`update: ${(error as Error).message}`)
      if (error instanceof UnusableRelease && release) {
        fs.mkdirSync(this.options.workDir, {recursive: true})
        fs.writeFileSync(this.unusableFile(release.version), (error as Error).message)
      }
      if (release && isNewer(release.version, this.options.currentVersion)) {
        this.set({status: 'manual', version: release.version, reason: (error as Error).message})
      }
    } finally {
      this.checking = false
    }
  }

  private async download(release: Release): Promise<string> {
    fs.mkdirSync(this.options.workDir, {recursive: true})
    const zip = path.join(this.options.workDir, ASSET)

    const response = await this.fetch(release.url)
    if (!response.ok || !response.body) throw new Error(`the download answered ${response.status}`)
    await pipeline(Readable.fromWeb(response.body as never), fs.createWriteStream(zip))

    const size = fs.statSync(zip).size
    if (size !== release.size) throw new Error(`the download is ${size} bytes instead of ${release.size}`)
    if (release.sha256) {
      const hash = crypto.createHash('sha256')
      for await (const chunk of fs.createReadStream(zip)) hash.update(chunk)
      if (hash.digest('hex') !== release.sha256) throw new Error('the download does not match its checksum')
    }
    this.options.log(`update: downloaded ${release.version}, ${size} bytes`)
    return zip
  }

  /**
   * Unpacks the zip next to it and makes sure it is this app, of that
   * version, for this macOS, and signed as it was built. Returns the new app.
   */
  async prepare(zip: string, version: string): Promise<string> {
    const unpacked = path.join(this.options.workDir, 'new')
    fs.rmSync(unpacked, {recursive: true, force: true})
    await this.exec('/usr/bin/ditto', ['-x', '-k', zip, unpacked])
    const app = path.join(unpacked, APP_NAME)
    const plist = path.join(app, 'Contents', 'Info.plist')
    if (!fs.existsSync(plist)) throw new UnusableRelease(`there is no ${APP_NAME} in the download`)

    const read = async (key: string) =>
      (await this.exec('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', plist])).stdout.trim()
    if ((await read('CFBundleIdentifier')) !== BUNDLE_ID) throw new UnusableRelease('the download is some other app')
    const found = await read('CFBundleShortVersionString')
    if (found !== version) throw new UnusableRelease(`the download is version ${found}, not ${version}`)
    const minimum = await read('LSMinimumSystemVersion')
    if (!atLeast(this.options.systemVersion, minimum)) {
      throw new UnusableRelease(`version ${version} needs macOS ${minimum}`)
    }

    await this.exec('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]).catch((error) => {
      throw new UnusableRelease(`the signature of the download does not hold: ${(error as Error).message}`)
    })
    // Not downloaded through a browser, so there should be nothing to take off.
    await this.exec('/usr/bin/xattr', ['-dr', 'com.apple.quarantine', app]).catch(() => undefined)
    fs.rmSync(zip, {force: true})
    return app
  }

  /**
   * Puts the new version where the app is and quits; the helper opens it once
   * this one is gone. The app moves its own bundle, which macOS allows an app
   * with an ad-hoc signature to do. `quit` is the app's own way of quitting,
   * which stops qBittorrent first.
   */
  install(quit: () => void, pid = process.pid): void {
    if (this.state.status !== 'ready') return
    const {version} = this.state
    const {bundlePath} = this.options
    const fresh = path.join(this.options.workDir, 'new', APP_NAME)
    const old = `${bundlePath}.old`

    try {
      if (!bundlePath.endsWith('.app') || bundlePath.includes('/AppTranslocation/')) {
        throw new Error(`the app runs from ${bundlePath}, which it cannot replace`)
      }
      fs.rmSync(old, {recursive: true, force: true})
      fs.rmSync(this.startedFile(version), {force: true})
      fs.renameSync(bundlePath, old)
      try {
        fs.renameSync(fresh, bundlePath)
      } catch (error) {
        fs.renameSync(old, bundlePath)
        throw error
      }
    } catch (error) {
      this.options.log(`update: could not put ${version} in place: ${(error as Error).message}`)
      this.set({status: 'manual', version, reason: (error as Error).message})
      return
    }

    this.set({status: 'installing', version})
    this.options.log(`update: ${version} is in place, restarting`)
    ;(this.options.spawnDetached ?? defaultSpawn)(HELPER_SCRIPT, [
      String(pid),
      bundlePath,
      old,
      this.startedFile(version),
      this.options.openCommand ?? '/usr/bin/open',
      String(START_TIMEOUT_S),
      this.unusableFile(version),
    ])
    quit()
  }

  /** For the test on a Mac in CI: the given zip, as if GitHub had it as the latest release. */
  async useZip(zip: string, version: string): Promise<void> {
    fs.mkdirSync(this.options.workDir, {recursive: true})
    const copy = path.join(this.options.workDir, ASSET)
    fs.copyFileSync(zip, copy)
    await this.prepare(copy, version)
    this.set({status: 'ready', version})
  }

  /**
   * Called by every start: says to the helper that this version is up, and
   * clears what an update left behind, the old version included. What is
   * known about versions that could not be used stays.
   */
  started(): void {
    const {workDir, bundlePath, currentVersion} = this.options
    try {
      fs.mkdirSync(workDir, {recursive: true})
      const started = path.basename(this.startedFile(currentVersion))
      fs.writeFileSync(this.startedFile(currentVersion), new Date().toISOString())
      for (const name of fs.readdirSync(workDir)) {
        if (name !== started && !name.startsWith('unusable-')) {
          fs.rmSync(path.join(workDir, name), {recursive: true, force: true})
        }
      }
      fs.rmSync(`${bundlePath}.old`, {recursive: true, force: true})
      fs.rmSync(`${bundlePath}.failed`, {recursive: true, force: true})
    } catch (error) {
      this.options.log(`update: could not clear up: ${(error as Error).message}`)
    }
  }
}
