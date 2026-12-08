/**
 * Zero-dependency standard PKZIP (STORE + IEEE CRC-32) encoder & decoder for
 * portable `.e3dworld.zip` backups and offline drag-and-drop imports.
 */

import { type WorldSnapshot } from "./schema.ts"
import {
  migrateWorldSnapshot,
  reassembleLegacyZipSnapshot,
  type MigratedWorldSnapshot
} from "./migrations.ts"

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    table[n] = c >>> 0
  }
  return table
})()

export const crc32 = (bytes: Uint8Array): number => {
  let c = 0xffffffff
  for (let i = 0; i < bytes.byteLength; i++) {
    c = CRC_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

export interface ZipEntryInput {
  readonly name: string
  readonly data: Uint8Array
}

export const createZipArchive = (entries: ReadonlyArray<ZipEntryInput>): Uint8Array => {
  const enc = new TextEncoder()
  const localChunks: Array<Uint8Array> = []
  const centralChunks: Array<Uint8Array> = []
  let offset = 0

  for (const entry of entries) {
    const nameBytes = enc.encode(entry.name)
    const crc = crc32(entry.data)
    const size = entry.data.byteLength

    const local = new Uint8Array(30 + nameBytes.byteLength)
    const ldv = new DataView(local.buffer)
    ldv.setUint32(0, 0x04034b50, true)
    ldv.setUint16(4, 20, true)
    ldv.setUint16(6, 0x0800, true)
    ldv.setUint16(8, 0, true)
    ldv.setUint16(10, 0, true)
    ldv.setUint16(12, 0x5983, true)
    ldv.setUint32(14, crc, true)
    ldv.setUint32(18, size, true)
    ldv.setUint32(22, size, true)
    ldv.setUint16(26, nameBytes.byteLength, true)
    ldv.setUint16(28, 0, true)
    local.set(nameBytes, 30)

    localChunks.push(local, entry.data)

    const central = new Uint8Array(46 + nameBytes.byteLength)
    const cdv = new DataView(central.buffer)
    cdv.setUint32(0, 0x02014b50, true)
    cdv.setUint16(4, 20, true)
    cdv.setUint16(6, 20, true)
    cdv.setUint16(8, 0x0800, true)
    cdv.setUint16(10, 0, true)
    cdv.setUint16(12, 0, true)
    cdv.setUint16(14, 0x5983, true)
    cdv.setUint32(16, crc, true)
    cdv.setUint32(20, size, true)
    cdv.setUint32(24, size, true)
    cdv.setUint16(28, nameBytes.byteLength, true)
    cdv.setUint16(30, 0, true)
    cdv.setUint16(32, 0, true)
    cdv.setUint16(34, 0, true)
    cdv.setUint16(36, 0, true)
    cdv.setUint32(38, 0, true)
    cdv.setUint32(42, offset, true)
    central.set(nameBytes, 46)
    centralChunks.push(central)

    offset += local.byteLength + size
  }

  const centralStart = offset
  let centralSize = 0
  for (const c of centralChunks) centralSize += c.byteLength

  const eocd = new Uint8Array(22)
  const edv = new DataView(eocd.buffer)
  edv.setUint32(0, 0x06054b50, true)
  edv.setUint16(4, 0, true)
  edv.setUint16(6, 0, true)
  edv.setUint16(8, entries.length, true)
  edv.setUint16(10, entries.length, true)
  edv.setUint32(12, centralSize, true)
  edv.setUint32(16, centralStart, true)
  edv.setUint16(20, 0, true)

  const totalSize = centralStart + centralSize + eocd.byteLength
  const out = new Uint8Array(totalSize)
  let pos = 0
  for (const chunk of localChunks) {
    out.set(chunk, pos)
    pos += chunk.byteLength
  }
  for (const chunk of centralChunks) {
    out.set(chunk, pos)
    pos += chunk.byteLength
  }
  out.set(eocd, pos)
  return out
}

export const readZipArchive = (bytes: Uint8Array): ReadonlyMap<string, Uint8Array> => {
  const dec = new TextDecoder()
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const files = new Map<string, Uint8Array>()

  let eocdPos = -1
  for (let i = bytes.byteLength - 22; i >= Math.max(0, bytes.byteLength - 65558); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) {
      eocdPos = i
      break
    }
  }
  if (eocdPos < 0) {
    throw new Error("Invalid .e3dworld.zip archive: missing End-of-Central-Directory record")
  }

  const entryCount = dv.getUint16(eocdPos + 10, true)
  const centralOffset = dv.getUint32(eocdPos + 16, true)

  let cursor = centralOffset
  for (let i = 0; i < entryCount; i++) {
    if (dv.getUint32(cursor, true) !== 0x02014b50) {
      throw new Error("Corrupt central directory entry in .e3dworld.zip")
    }
    const method = dv.getUint16(cursor + 10, true)
    const expectedCrc = dv.getUint32(cursor + 16, true)
    const compSize = dv.getUint32(cursor + 20, true)
    const nameLen = dv.getUint16(cursor + 28, true)
    const extraLen = dv.getUint16(cursor + 30, true)
    const commentLen = dv.getUint16(cursor + 32, true)
    const localOffset = dv.getUint32(cursor + 42, true)
    const name = dec.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLen))
    cursor += 46 + nameLen + extraLen + commentLen

    if (method !== 0) {
      throw new Error(`Unsupported zip compression method ${method} for ${name}`)
    }
    if (dv.getUint32(localOffset, true) !== 0x04034b50) {
      throw new Error(`Invalid local header for ${name}`)
    }
    const lNameLen = dv.getUint16(localOffset + 26, true)
    const lExtraLen = dv.getUint16(localOffset + 28, true)
    const dataStart = localOffset + 30 + lNameLen + lExtraLen
    const slice = bytes.slice(dataStart, dataStart + compSize)
    if (crc32(slice) !== expectedCrc) {
      throw new Error(`CRC-32 mismatch for ${name}`)
    }
    files.set(name, slice)
  }

  return files
}

export const encodeE3dWorldZip = (snapshot: WorldSnapshot): Uint8Array => {
  const validated = migrateWorldSnapshot(snapshot).snapshot
  const enc = new TextEncoder()
  const json = (obj: unknown) => enc.encode(JSON.stringify(obj, null, 2) + "\n")

  return createZipArchive([
    { name: "manifest.json", data: json(validated.manifest) },
    { name: "snapshot.json", data: json(validated) },
    { name: "chunks.json", data: json({ seed: validated.manifest.seed, pieces: validated.pieces }) },
    { name: "chests.json", data: json(validated.chests) },
    { name: "claims.json", data: json(validated.claims) },
    { name: "members.json", data: json({ members: validated.members, bans: validated.bans }) },
    { name: "audit.json", data: json(validated.auditLog) },
    {
      name: "README.txt",
      data: enc.encode(
        `OpenAgents GameBuilder Portable World Backup (effect3d.world.v${validated.manifest.schemaVersion})\nWorld: ${validated.manifest.name}\nSeed: ${validated.manifest.seed}\nSchema: v${validated.manifest.schemaVersion}\nGenerator: v${validated.manifest.generatorVersion}\nPieces: ${validated.pieces.length}\nAudit Entries: ${validated.auditLog.length}\nDrop this .e3dworld.zip into any Effect-3D GameBuilder client to play offline immediately.\n`
      )
    }
  ])
}

/**
 * Decodes a `.e3dworld.zip` archive and runs the ordered snapshot migration chain
 * automatically, returning both the upcasted snapshot and migration report.
 */
export const importWorldZip = (bytes: Uint8Array): MigratedWorldSnapshot => {
  const files = readZipArchive(bytes)
  const raw = files.get("snapshot.json")
  const parsed: unknown = raw
    ? (JSON.parse(new TextDecoder().decode(raw)) as unknown)
    : reassembleLegacyZipSnapshot(files)
  return migrateWorldSnapshot(parsed)
}

export const decodeE3dWorldZip = (bytes: Uint8Array): WorldSnapshot =>
  importWorldZip(bytes).snapshot
