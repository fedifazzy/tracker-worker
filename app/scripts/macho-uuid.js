// Gives a Mach-O executable a UUID of its own. Every Electron app ships the
// same Electron binary, so they all share its UUID, and macOS's Local Network
// privacy, which tells apps apart partly by that UUID, then mixes them up
// (Apple's TN3179). The UUID is derived from a seed, so every build of the app
// gets the same one and the permission survives updates.
const crypto = require('crypto')
const fs = require('fs')

const MH_MAGIC_64 = 0xfeedfacf
const FAT_MAGIC = 0xcafebabe
const LC_UUID = 0x1b

/** A version-5-style UUID from the seed. */
function uuidFor(seed) {
  const bytes = crypto.createHash('sha256').update(seed).digest().subarray(0, 16)
  bytes[6] = (bytes[6] & 0x0f) | 0x50
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  return Buffer.from(bytes)
}

/** Offsets of the 64-bit Mach-O images in the file: one, or one per slice of a universal binary. */
function images(buffer) {
  if (buffer.readUInt32LE(0) === MH_MAGIC_64) return [0]
  if (buffer.readUInt32BE(0) === FAT_MAGIC) {
    const count = buffer.readUInt32BE(4)
    const offsets = []
    // fat_arch: cputype, cpusubtype, offset, size, align — 4 bytes each.
    for (let i = 0; i < count; i++) offsets.push(buffer.readUInt32BE(8 + i * 20 + 8))
    return offsets.filter((offset) => buffer.readUInt32LE(offset) === MH_MAGIC_64)
  }
  return []
}

/** Rewrites the LC_UUID of every image in the file; returns the new UUIDs. */
function setUuid(file, seed) {
  const buffer = fs.readFileSync(file)
  const written = []
  images(buffer).forEach((base, slice) => {
    const commands = buffer.readUInt32LE(base + 16)
    let at = base + 32
    for (let i = 0; i < commands; i++) {
      const command = buffer.readUInt32LE(at)
      const size = buffer.readUInt32LE(at + 4)
      if (command === LC_UUID) {
        const uuid = uuidFor(`${seed}#${slice}`)
        uuid.copy(buffer, at + 8)
        written.push(uuid.toString('hex'))
      }
      at += size
    }
  })
  if (written.length === 0) throw new Error(`${file} has no LC_UUID to rewrite`)
  fs.writeFileSync(file, buffer)
  return written
}

module.exports = {setUuid, uuidFor}
