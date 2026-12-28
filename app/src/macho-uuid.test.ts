import fs from 'fs'
import os from 'os'
import path from 'path'
import {describe, expect, it} from 'vitest'
// eslint-disable-next-line @typescript-eslint/no-require-imports
const {setUuid, uuidFor} = require('../scripts/macho-uuid.js')

/** A 64-bit Mach-O header with a segment command and an LC_UUID, nothing more. */
function machO(uuid: Buffer): Buffer {
  const header = Buffer.alloc(32)
  header.writeUInt32LE(0xfeedfacf, 0)
  header.writeUInt32LE(2, 16) // two load commands
  const segment = Buffer.alloc(72)
  segment.writeUInt32LE(0x19, 0) // LC_SEGMENT_64
  segment.writeUInt32LE(72, 4)
  const uuidCommand = Buffer.alloc(24)
  uuidCommand.writeUInt32LE(0x1b, 0)
  uuidCommand.writeUInt32LE(24, 4)
  uuid.copy(uuidCommand, 8)
  return Buffer.concat([header, segment, uuidCommand])
}

describe('setUuid', () => {
  it('replaces the UUID shared by every Electron app with one of the app’s own', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'macho-')), 'feditracker')
    fs.writeFileSync(file, machO(Buffer.alloc(16, 0xab)))

    const [written] = setUuid(file, 'download.fedifazzy.feditracker/Contents/MacOS/feditracker')

    const bytes = fs.readFileSync(file)
    expect(bytes.subarray(32 + 72 + 8, 32 + 72 + 24).toString('hex')).toBe(written)
    expect(written).not.toBe('ab'.repeat(16))
    // The same for every build, so the permission given once survives updates.
    expect(written).toBe(uuidFor('download.fedifazzy.feditracker/Contents/MacOS/feditracker#0').toString('hex'))
  })

  it('refuses a file that is not an executable it understands', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'macho-')), 'not-macho')
    fs.writeFileSync(file, Buffer.from('#!/bin/sh\n'))
    expect(() => setUuid(file, 'seed')).toThrow(/no LC_UUID/)
  })
})
