/**
 * Minimal ZIP writer.
 *
 * The plugin already reads ZIP archives by hand (see zip.ts); exporting a
 * package needs the other half. Only what the layout requires is implemented:
 * deflate (or stored) entries, UTF-8 names, no zip64, no encryption.
 */

import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { deflateRawSync } from 'node:zlib'

export interface ZipInput {
  /** Archive path, always with forward slashes. */
  name: string
  data: Buffer | string
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let index = 0; index < 256; index += 1) {
    let value = index
    for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
    table[index] = value >>> 0
  }
  return table
})()

export function crc32(buffer: Buffer): number {
  let crc = 0xffffffff
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

function dosDateTime(date: Date): { time: number; date: number } {
  const time = ((date.getHours() & 0x1f) << 11) | ((date.getMinutes() & 0x3f) << 5) | Math.floor(date.getSeconds() / 2)
  const day = ((date.getFullYear() - 1980) & 0x7f) << 9 | ((date.getMonth() + 1) & 0x0f) << 5 | (date.getDate() & 0x1f)
  return { time, date: day }
}

export interface WriteZipResult {
  bytes: number
  entries: number
  compressedBytes: number
}

/** Write a zip archive; returns what it wrote so the caller can report it. */
export async function writeZip(outputPath: string, entries: ZipInput[]): Promise<WriteZipResult> {
  const chunks: Buffer[] = []
  const central: Buffer[] = []
  const { time, date } = dosDateTime(new Date())
  let offset = 0
  let compressedBytes = 0

  for (const entry of entries) {
    const nameBuffer = Buffer.from(entry.name.replace(/\\/g, '/'), 'utf8')
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8')
    const crc = crc32(data)
    let method = 8
    let body = deflateRawSync(data, { level: 9 })
    if (body.length >= data.length) {
      method = 0
      body = data
    }
    compressedBytes += body.length

    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6)
    local.writeUInt16LE(method, 8)
    local.writeUInt16LE(time, 10)
    local.writeUInt16LE(date, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(body.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBuffer.length, 26)
    local.writeUInt16LE(0, 28)

    chunks.push(local, nameBuffer, body)

    const centralEntry = Buffer.alloc(46)
    centralEntry.writeUInt32LE(0x02014b50, 0)
    centralEntry.writeUInt16LE(20, 4)
    centralEntry.writeUInt16LE(20, 6)
    centralEntry.writeUInt16LE(0x0800, 8)
    centralEntry.writeUInt16LE(method, 10)
    centralEntry.writeUInt16LE(time, 12)
    centralEntry.writeUInt16LE(date, 14)
    centralEntry.writeUInt32LE(crc, 16)
    centralEntry.writeUInt32LE(body.length, 20)
    centralEntry.writeUInt32LE(data.length, 24)
    centralEntry.writeUInt16LE(nameBuffer.length, 28)
    centralEntry.writeUInt16LE(0, 30)
    centralEntry.writeUInt16LE(0, 32)
    centralEntry.writeUInt16LE(0, 34)
    centralEntry.writeUInt16LE(0, 36)
    centralEntry.writeUInt32LE(0, 38)
    centralEntry.writeUInt32LE(offset, 42)
    central.push(centralEntry, nameBuffer)

    offset += local.length + nameBuffer.length + body.length
  }

  const centralBuffer = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(0, 4)
  end.writeUInt16LE(0, 6)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(centralBuffer.length, 12)
  end.writeUInt32LE(offset, 16)
  end.writeUInt16LE(0, 20)

  const archive = Buffer.concat([...chunks, centralBuffer, end])
  await mkdir(path.dirname(outputPath), { recursive: true })
  await writeFile(outputPath, archive)
  return { bytes: archive.length, entries: entries.length, compressedBytes }
}
