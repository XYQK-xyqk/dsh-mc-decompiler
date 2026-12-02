/**
 * Minimal ZIP reader.
 *
 * A Minecraft mod jar is a plain ZIP file; we only need to list entries and
 * read small text files out of it (metadata, mixin configs, refmaps). Pulling
 * in a ZIP dependency for that would add install weight and supply-chain
 * surface to every user, so the central-directory parser is written here.
 *
 * Supported: stored (0) and deflate (8) entries, ZIP64 headers, UTF-8 names.
 * Entries are read on demand by offset — a 300 MB modpack jar is never loaded
 * into memory.
 */

import { open as openFile, type FileHandle } from 'node:fs/promises'
import { inflateRawSync } from 'node:zlib'

import { DecompileError } from './errors.js'

const EOCD_SIGNATURE = 0x06_05_4b_50
const EOCD64_SIGNATURE = 0x06_06_4b_50
const EOCD64_LOCATOR_SIGNATURE = 0x07_06_4b_50
const CENTRAL_SIGNATURE = 0x02_01_4b_50
const LOCAL_SIGNATURE = 0x04_03_4b_50

const EOCD_SIZE = 22
const MAX_COMMENT = 0xffff
const MAX_CENTRAL_DIRECTORY_BYTES = 64 * 1024 * 1024
/** Refuse to inflate a single entry larger than this unless told otherwise. */
const DEFAULT_ENTRY_LIMIT = 16 * 1024 * 1024

/**
 * How much larger than the inflated cap a *compressed* size may be.
 *
 * Deflate on incompressible input can grow the data by a few hundredths of a
 * percent; 64 KiB covers that a thousand times over. The point is not precision
 * — it is that `read()` allocates the compressed size up front, so without a
 * bound a corrupt central directory could ask for a multi-gigabyte allocation
 * before `inflateRawSync`'s own cap ever runs.
 */
const COMPRESSED_SLACK = 64 * 1024

/** Fixed part of a local file header (signature, version, flags, sizes, name/extra lengths). */
const LOCAL_HEADER_SIZE = 30

export interface ZipEntry {
  name: string
  compressionMethod: number
  compressedSize: number
  uncompressedSize: number
  crc32: number
  externalAttributes: number
  localHeaderOffset: number
  isDirectory: boolean
}

export interface ZipOpenOptions {
  /** Cap on a single inflated entry, in bytes. Defaults to 16 MiB. */
  maxEntryBytes?: number
}

function isUnicodePath(flags: number): boolean {
  return (flags & 0x0800) !== 0
}

export class ZipArchive {
  private constructor(
    private readonly handle: FileHandle,
    private readonly entryList: ZipEntry[],
    private readonly maxEntryBytes: number,
    private readonly fileSize: number,
  ) {}

  static async open(filePath: string, options: ZipOpenOptions = {}): Promise<ZipArchive> {
    let handle: FileHandle
    try {
      handle = await openFile(filePath, 'r')
    } catch (error) {
      throw new DecompileError('E_JAR_INVALID', `Cannot open jar file: ${filePath}`, { cause: error })
    }

    try {
      const stat = await handle.stat()
      const entries = await readCentralDirectory(handle, filePath, stat.size)
      return new ZipArchive(handle, entries, options.maxEntryBytes ?? DEFAULT_ENTRY_LIMIT, stat.size)
    } catch (error) {
      await handle.close().catch(() => undefined)
      throw error
    }
  }

  get entries(): readonly ZipEntry[] {
    return this.entryList
  }

  get size(): number {
    return this.entryList.length
  }

  has(name: string): boolean {
    return this.find(name) !== undefined
  }

  find(name: string): ZipEntry | undefined {
    const normalized = normalizeEntryName(name)
    return this.entryList.find((entry) => entry.name === normalized)
  }

  /** All entries whose name matches a case-sensitive substring test. */
  filter(predicate: (entry: ZipEntry) => boolean): ZipEntry[] {
    return this.entryList.filter(predicate)
  }

  /** Read an entry verbatim as a Buffer. */
  async read(entryOrName: ZipEntry | string): Promise<Buffer> {
    const entry = typeof entryOrName === 'string' ? this.find(entryOrName) : entryOrName
    if (entry === undefined) {
      throw new DecompileError('E_JAR_INVALID', `Entry not found in jar: ${String(entryOrName)}`)
    }
    if (entry.uncompressedSize > this.maxEntryBytes) {
      throw new DecompileError(
        'E_JAR_INVALID',
        `Entry ${entry.name} is too large to read (${entry.uncompressedSize} bytes > ${this.maxEntryBytes}).`,
      )
    }

    if (entry.compressedSize > this.maxEntryBytes + COMPRESSED_SLACK) {
      throw new DecompileError(
        'E_JAR_INVALID',
        `Entry ${entry.name} claims an implausible compressed size (${entry.compressedSize} bytes; the inflated cap is ${this.maxEntryBytes}).`,
        { hint: 'The central directory is inconsistent with the entry limit. A damaged or hand-crafted jar is the usual cause.' },
      )
    }
    if (entry.localHeaderOffset + LOCAL_HEADER_SIZE > this.fileSize) {
      throw new DecompileError(
        'E_JAR_INVALID',
        `Entry ${entry.name} points outside the file (header at ${entry.localHeaderOffset}, file is ${this.fileSize} bytes).`,
      )
    }

    const header = await readAt(this.handle, entry.localHeaderOffset, LOCAL_HEADER_SIZE)
    if (header.length < LOCAL_HEADER_SIZE || header.readUInt32LE(0) !== LOCAL_SIGNATURE) {
      throw new DecompileError(
        'E_JAR_INVALID',
        `Corrupt local file header for entry ${entry.name} (jar may be damaged or use an unsupported layout).`,
      )
    }

    const nameLength = header.readUInt16LE(26)
    const extraLength = header.readUInt16LE(28)
    const dataOffset = entry.localHeaderOffset + LOCAL_HEADER_SIZE + nameLength + extraLength
    if (dataOffset + entry.compressedSize > this.fileSize) {
      throw new DecompileError(
        'E_JAR_INVALID',
        `Entry ${entry.name} runs past the end of the file (needs ${entry.compressedSize} bytes at ${dataOffset}, file is ${this.fileSize} bytes).`,
      )
    }
    const compressed = await readAt(this.handle, dataOffset, entry.compressedSize)

    switch (entry.compressionMethod) {
      case 0:
        return compressed
      case 8: {
        try {
          return inflateRawSync(compressed, { maxOutputLength: this.maxEntryBytes })
        } catch (error) {
          throw new DecompileError(
            'E_JAR_INVALID',
            `Cannot inflate entry ${entry.name}: ${(error as Error).message}`,
            { cause: error },
          )
        }
      }
      default:
        throw new DecompileError(
          'E_JAR_INVALID',
          `Entry ${entry.name} uses unsupported compression method ${entry.compressionMethod}.`,
        )
    }
  }

  /** Read an entry as UTF-8 text, stripping a BOM. Returns undefined when absent. */
  async readText(name: string, options: { maxBytes?: number } = {}): Promise<string | undefined> {
    const entry = this.find(name)
    if (entry === undefined) return undefined
    const limit = options.maxBytes ?? Math.min(this.maxEntryBytes, 4 * 1024 * 1024)
    if (entry.uncompressedSize > limit) {
      throw new DecompileError(
        'E_JAR_INVALID',
        `Entry ${name} is too large to parse as text (${entry.uncompressedSize} bytes > ${limit}).`,
      )
    }
    const buffer = await this.read(entry)
    return buffer.toString('utf8').replace(/^\uFEFF/, '')
  }

  /** Names of entries that look like text we can parse as metadata. */
  textCandidates(): ZipEntry[] {
    return this.entryList.filter(
      (entry) =>
        !entry.isDirectory &&
        /\.(json|json5|toml|cfg|properties|txt|yml|yaml|mf)$/i.test(entry.name),
    )
  }

  async close(): Promise<void> {
    await this.handle.close().catch(() => undefined)
  }
}

/**
 * One archive per jar for the length of a single tool call.
 *
 * Opening a jar is not cheap and it is not incremental: `open()` re-finds the
 * end-of-central-directory record and parses the whole central directory (one
 * `readAt` of up to 64 MiB). A call that runs inspect and then a read-only mode
 * opened the same file twice for identical data; a `decompile` call did it three
 * times (inspect, encryption scan, then nothing — the branches each opened their
 * own). The pool keeps the first parse and hands the same archive to every later
 * borrower.
 *
 * Ownership: a borrower must not close what it borrows. `executeDecompileTool`
 * creates one pool per call and closes it in a `finally`, so an exception on any
 * path still releases every handle. The key is the path plus the entry cap,
 * because two different caps are two genuinely different guards.
 */
export class ZipArchivePool {
  private readonly archives = new Map<string, Promise<ZipArchive>>()
  private closed = false

  /**
   * The open archive for this path and cap, opening it on first use.
   *
   * A failed open is not cached: the entry is dropped so the next borrow reports
   * the real reason for that attempt instead of replaying an old rejection.
   */
  async borrow(filePath: string, options: ZipOpenOptions = {}): Promise<ZipArchive> {
    if (this.closed) {
      throw new DecompileError('E_JAR_INVALID', `Archive pool is already closed: ${filePath}`, {
        hint: 'Internal error: the tool call released its archives before it finished with this jar. Report it — the pool is closed exactly once, at the end of a call.',
      })
    }
    const key = `${filePath}\u0000${options.maxEntryBytes ?? DEFAULT_ENTRY_LIMIT}`
    const existing = this.archives.get(key)
    if (existing !== undefined) return existing
    const pending = ZipArchive.open(filePath, options)
    this.archives.set(key, pending)
    pending.catch(() => {
      if (this.archives.get(key) === pending) this.archives.delete(key)
    })
    return pending
  }

  /** Close every archive this pool opened. Safe to call twice. */
  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    const pending = [...this.archives.values()]
    this.archives.clear()
    for (const archive of pending) {
      // A failed open has nothing to close; the borrow that triggered it already
      // saw the rejection.
      await archive.then(
        (open) => open.close(),
        () => undefined,
      )
    }
  }
}

/* -------------------------------------------------------------------------- */
/* central directory parsing                                                  */
/* -------------------------------------------------------------------------- */

function normalizeEntryName(name: string): string {
  return name.replace(/\\/g, '/').replace(/^\.\//, '')
}

async function readAt(handle: FileHandle, position: number, length: number): Promise<Buffer> {
  if (length <= 0) return Buffer.alloc(0)
  const buffer = Buffer.alloc(length)
  let offset = 0
  while (offset < length) {
    const { bytesRead } = await handle.read(buffer, offset, length - offset, position + offset)
    if (bytesRead === 0) break
    offset += bytesRead
  }
  return offset === length ? buffer : buffer.subarray(0, offset)
}

async function readCentralDirectory(handle: FileHandle, filePath: string, fileSize: number): Promise<ZipEntry[]> {
  if (fileSize < EOCD_SIZE) {
    throw new DecompileError('E_JAR_INVALID', `Not a zip archive (file is only ${fileSize} bytes): ${filePath}`, {
      hint: 'A mod jar is a ZIP file. A 0-byte or tiny file is usually a failed download — fetch it again before decompiling.',
    })
  }

  const tailLength = Math.min(fileSize, EOCD_SIZE + MAX_COMMENT)
  const tailStart = fileSize - tailLength
  const tail = await readAt(handle, tailStart, tailLength)

  let eocdOffset = -1
  for (let i = tail.length - EOCD_SIZE; i >= 0; i -= 1) {
    if (tail.readUInt32LE(i) === EOCD_SIGNATURE) {
      const commentLength = tail.readUInt16LE(i + 20)
      if (i + EOCD_SIZE + commentLength <= tail.length) {
        eocdOffset = i
        break
      }
    }
  }

  if (eocdOffset < 0) {
    throw new DecompileError(
      'E_JAR_INVALID',
      `Not a zip archive (no end-of-central-directory record found): ${filePath}`,
      {
        hint: 'The file is truncated or is not a jar. Re-download the jar, or check that jarPath does not point at an extracted folder or a .part file.',
      },
    )
  }

  const eocd = tail.subarray(eocdOffset)
  let entryCount = eocd.readUInt16LE(10)
  let centralSize = eocd.readUInt32LE(12)
  let centralOffset = eocd.readUInt32LE(16)

  const needsZip64 = entryCount === 0xffff || centralSize === 0xffff_ffff || centralOffset === 0xffff_ffff
  if (needsZip64) {
    const zip64 = await readZip64Eocd(handle, tailStart + eocdOffset)
    if (zip64 !== undefined) {
      entryCount = zip64.entryCount
      centralSize = zip64.centralSize
      centralOffset = zip64.centralOffset
    }
  }

  if (centralSize > MAX_CENTRAL_DIRECTORY_BYTES) {
    throw new DecompileError(
      'E_JAR_INVALID',
      `Central directory is implausibly large (${centralSize} bytes); refusing to parse ${filePath}.`,
    )
  }

  // Some archives carry a prefix (e.g. re-signed jars); tolerate a constant
  // shift between the recorded offset and the real one.
  let shift = 0
  const probe = await readAt(handle, centralOffset, 4)
  if (probe.length < 4 || probe.readUInt32LE(0) !== CENTRAL_SIGNATURE) {
    const candidate = tailStart + eocdOffset - centralSize - centralOffset
    if (candidate > 0) {
      const shifted = await readAt(handle, centralOffset + candidate, 4)
      if (shifted.length === 4 && shifted.readUInt32LE(0) === CENTRAL_SIGNATURE) shift = candidate
    }
  }

  const directory = await readAt(handle, centralOffset + shift, centralSize)
  if (directory.length < centralSize) {
    throw new DecompileError('E_JAR_INVALID', `Truncated central directory in ${filePath}.`)
  }

  const entries: ZipEntry[] = []
  let cursor = 0
  while (cursor + 46 <= directory.length && entries.length < entryCount + 1) {
    if (directory.readUInt32LE(cursor) !== CENTRAL_SIGNATURE) break

    const flags = directory.readUInt16LE(cursor + 8)
    const compressionMethod = directory.readUInt16LE(cursor + 10)
    const crc32 = directory.readUInt32LE(cursor + 16)
    let compressedSize = directory.readUInt32LE(cursor + 20)
    let uncompressedSize = directory.readUInt32LE(cursor + 24)
    const nameLength = directory.readUInt16LE(cursor + 28)
    const extraLength = directory.readUInt16LE(cursor + 30)
    const commentLength = directory.readUInt16LE(cursor + 32)
    const externalAttributes = directory.readUInt32LE(cursor + 38)
    let localHeaderOffset = directory.readUInt32LE(cursor + 42)

    const nameStart = cursor + 46
    const extraStart = nameStart + nameLength
    const next = extraStart + extraLength + commentLength
    if (next > directory.length) break

    const name = directory
      .subarray(nameStart, extraStart)
      .toString(isUnicodePath(flags) ? 'utf8' : 'latin1')
      .replace(/\\/g, '/')

    if (uncompressedSize === 0xffff_ffff || compressedSize === 0xffff_ffff || localHeaderOffset === 0xffff_ffff) {
      const zip64Values = parseZip64Extra(directory.subarray(extraStart, extraStart + extraLength), {
        needsUncompressedSize: uncompressedSize === 0xffff_ffff,
        needsCompressedSize: compressedSize === 0xffff_ffff,
        needsLocalHeaderOffset: localHeaderOffset === 0xffff_ffff,
      })
      if (zip64Values.uncompressedSize !== undefined) uncompressedSize = zip64Values.uncompressedSize
      if (zip64Values.compressedSize !== undefined) compressedSize = zip64Values.compressedSize
      if (zip64Values.localHeaderOffset !== undefined) localHeaderOffset = zip64Values.localHeaderOffset
    }

    entries.push({
      name,
      compressionMethod,
      compressedSize,
      uncompressedSize,
      crc32,
      externalAttributes,
      localHeaderOffset: localHeaderOffset + shift,
      isDirectory: name.endsWith('/'),
    })

    cursor = next
  }

  if (entries.length === 0) {
    throw new DecompileError('E_JAR_INVALID', `Zip archive contains no readable entries: ${filePath}`)
  }

  return entries
}

interface Zip64Eocd {
  entryCount: number
  centralSize: number
  centralOffset: number
}

async function readZip64Eocd(handle: FileHandle, eocdPosition: number): Promise<Zip64Eocd | undefined> {
  if (eocdPosition < 20) return undefined
  const locator = await readAt(handle, eocdPosition - 20, 20)
  if (locator.length < 20 || locator.readUInt32LE(0) !== EOCD64_LOCATOR_SIGNATURE) return undefined

  const recordOffset = Number(locator.readBigUInt64LE(8))
  const record = await readAt(handle, recordOffset, 56)
  if (record.length < 56 || record.readUInt32LE(0) !== EOCD64_SIGNATURE) return undefined

  return {
    entryCount: Number(record.readBigUInt64LE(32)),
    centralSize: Number(record.readBigUInt64LE(40)),
    centralOffset: Number(record.readBigUInt64LE(48)),
  }
}

function parseZip64Extra(
  extra: Buffer,
  needs: { needsUncompressedSize: boolean; needsCompressedSize: boolean; needsLocalHeaderOffset: boolean },
): { uncompressedSize?: number; compressedSize?: number; localHeaderOffset?: number } {
  let cursor = 0
  while (cursor + 4 <= extra.length) {
    const headerId = extra.readUInt16LE(cursor)
    const size = extra.readUInt16LE(cursor + 2)
    const bodyStart = cursor + 4
    if (bodyStart + size > extra.length) break
    if (headerId === 0x0001) {
      let at = bodyStart
      const out: { uncompressedSize?: number; compressedSize?: number; localHeaderOffset?: number } = {}
      const take = (): number | undefined => {
        if (at + 8 > bodyStart + size) return undefined
        const value = Number(extra.readBigUInt64LE(at))
        at += 8
        return value
      }
      if (needs.needsUncompressedSize) out.uncompressedSize = take()
      if (needs.needsCompressedSize) out.compressedSize = take()
      if (needs.needsLocalHeaderOffset) out.localHeaderOffset = take()
      return out
    }
    cursor = bodyStart + size
  }
  return {}
}
