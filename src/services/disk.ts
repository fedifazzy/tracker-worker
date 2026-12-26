import {execFile} from 'child_process'
import fs from 'fs'
import {TaskError} from '../models'

const run = (file: string, args: string[]): Promise<string> =>
  new Promise((resolve, reject) =>
    execFile(file, args, {timeout: 15000}, (error, stdout) => (error ? reject(error) : resolve(stdout)))
  )

/** The largest file FAT32 can hold. */
export const FAT32_MAX_FILE = 4 * 1024 ** 3 - 1

/** The download folder is there and can be written to: a disk that was unplugged is not. */
export async function checkFolder(dir: string): Promise<void> {
  try {
    await fs.promises.access(dir, fs.constants.W_OK)
  } catch (error: any) {
    throw new TaskError('no_folder', `${dir}: ${error?.code ?? error}`)
  }
}

/**
 * Bytes a download may use. On macOS that includes what the system would
 * clear to make room, local Time Machine snapshots and caches, which statfs
 * does not count and which can be most of a disk: the same number Finder
 * shows as available. erase-install asks for it the same way.
 */
export async function freeBytes(dir: string): Promise<number> {
  if (process.platform === 'darwin') {
    const script =
      "ObjC.import('Foundation');" +
      `var values = $.NSURL.fileURLWithPath(${JSON.stringify(dir)})` +
      ".resourceValuesForKeysError(['NSURLVolumeAvailableCapacityForImportantUsageKey'], Ref());" +
      "values.js['NSURLVolumeAvailableCapacityForImportantUsageKey'].js"
    try {
      const bytes = Number((await run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script])).trim())
      if (bytes > 0) return bytes
    } catch {
      // fall back to statfs below
    }
  }
  const stats = await fs.promises.statfs(dir)
  return stats.bavail * stats.bsize
}

/** The file system the folder is on, as mount(8) names it: apfs, msdos, exfat… */
export async function filesystemType(dir: string): Promise<string | null> {
  try {
    const df = (await run('/bin/df', ['-P', dir])).trim().split('\n')
    const mountPoint = df[df.length - 1].split(/\s+/).slice(5).join(' ')
    for (const line of (await run('/sbin/mount', [])).split('\n')) {
      // "/dev/disk4s1 on /Volumes/USB (msdos, local, nodev, nosuid, noowners)"
      const match = / on (.+) \(([^,)]+)/.exec(line)
      if (match && match[1] === mountPoint) return match[2]
    }
  } catch {
    // unknown is not a reason to refuse a download
  }
  return null
}
