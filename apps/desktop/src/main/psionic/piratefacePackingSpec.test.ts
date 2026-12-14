import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { beforeAll, describe, expect, it } from "vitest"

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(THIS_DIR, "../../../../..")

const BLOCK = 16384
const ZERO32 = Buffer.alloc(32)

// ---- Reference PACKING_SPEC.md v1 (hybrid.py @ e1c7dcc) implementation ----

type BVal = number | Buffer | BVal[] | Map<Buffer, BVal>

function benc(x: BVal): Buffer {
  if (typeof x === "number") {
    return Buffer.from(`i${x}e`, "ascii")
  }
  if (Buffer.isBuffer(x)) {
    return Buffer.concat([Buffer.from(`${x.length}:`, "ascii"), x])
  }
  if (Array.isArray(x)) {
    return Buffer.concat([Buffer.from("l", "ascii"), ...x.map(benc), Buffer.from("e", "ascii")])
  }
  const entries = [...x.entries()].sort((a, b) => Buffer.compare(a[0], b[0]))
  const parts: Buffer[] = [Buffer.from("d", "ascii")]
  for (const [k, v] of entries) {
    parts.push(benc(k), benc(v))
  }
  parts.push(Buffer.from("e", "ascii"))
  return Buffer.concat(parts)
}

function bdec(buf: Buffer, i = 0): [BVal, number] {
  const ch = buf[i]
  if (ch === 0x69) {
    const j = buf.indexOf(0x65, i + 1)
    return [Number(buf.subarray(i + 1, j).toString("ascii")), j + 1]
  }
  if (ch === 0x6c) {
    const out: BVal[] = []
    let pos = i + 1
    while (buf[pos] !== 0x65) {
      const [v, next] = bdec(buf, pos)
      out.push(v)
      pos = next
    }
    return [out, pos + 1]
  }
  if (ch === 0x64) {
    const out = new Map<Buffer, BVal>()
    let pos = i + 1
    while (buf[pos] !== 0x65) {
      const [k, p1] = bdec(buf, pos)
      const [v, p2] = bdec(buf, p1)
      out.set(k as Buffer, v)
      pos = p2
    }
    return [out, pos + 1]
  }
  const colon = buf.indexOf(0x3a, i)
  const len = Number(buf.subarray(i, colon).toString("ascii"))
  const start = colon + 1
  return [buf.subarray(start, start + len), start + len]
}

function mapGet(m: Map<Buffer, BVal>, key: string): BVal | undefined {
  const kb = Buffer.from(key, "utf8")
  for (const [k, v] of m.entries()) {
    if (k.equals(kb)) return v
  }
  return undefined
}

function refPieceLength(totalSize: number): number {
  let exp = 18
  while (exp < 26 && totalSize / 2 ** exp > 2000) exp += 1
  while (totalSize / 2 ** exp > 57_000 && exp < 28) exp += 1
  return 2 ** exp
}

function sha256(b: Buffer): Buffer {
  return createHash("sha256").update(b).digest()
}

function sha1(b: Buffer): Buffer {
  return createHash("sha1").update(b).digest()
}

function refMerkle(nodes: Buffer[], pad: Buffer): Buffer {
  let width = 1
  while (width < nodes.length) width <<= 1
  let level = [...nodes]
  while (level.length < width) level.push(pad)
  while (level.length > 1) {
    const next: Buffer[] = []
    for (let i = 0; i < level.length; i += 2) {
      next.push(sha256(Buffer.concat([level[i]!, level[i + 1]!])))
    }
    level = next
  }
  return level[0]!
}

function refBuildHybridInfo(
  name: string,
  entries: ReadonlyArray<{ readonly relPath: string; readonly data: Buffer }>,
  padStyle: "indexed" | "bare" = "indexed"
): {
  readonly infoBytes: Buffer
  readonly btih: string
  readonly btmh: string
  readonly pieceLength: number
  readonly pieceLayers: Map<Buffer, Buffer>
} {
  const sorted = [...entries].sort((a, b) => {
    const pa = a.relPath.split("/").map((s) => Buffer.from(s, "utf8"))
    const pb = b.relPath.split("/").map((s) => Buffer.from(s, "utf8"))
    const n = Math.min(pa.length, pb.length)
    for (let i = 0; i < n; i++) {
      const cmp = Buffer.compare(pa[i]!, pb[i]!)
      if (cmp !== 0) return cmp
    }
    return pa.length - pb.length
  })

  const totalSize = sorted.reduce((acc, e) => acc + e.data.length, 0)
  const plen = refPieceLength(totalSize)
  const perPiece = plen / BLOCK
  const piecePad = refMerkle(Array.from({ length: perPiece }, () => ZERO32), ZERO32)

  const fileTree = new Map<Buffer, BVal>()
  const filesList: BVal[] = []
  const v1StreamParts: Buffer[] = []
  const pieceLayers = new Map<Buffer, Buffer>()
  const padded = sorted.length > 1
  let padIdx = 0

  for (const e of sorted) {
    const parts = e.relPath.split("/")
    const size = e.data.length
    let piecesRoot: Buffer | null = null

    if (size > 0) {
      const leaves: Buffer[] = []
      for (let off = 0; off < size; off += BLOCK) {
        leaves.push(sha256(e.data.subarray(off, Math.min(size, off + BLOCK))))
      }
      if (size <= plen) {
        piecesRoot = refMerkle(leaves, ZERO32)
      } else {
        const pieceRoots: Buffer[] = []
        for (let off = 0; off < leaves.length; off += perPiece) {
          const chunk = leaves.slice(off, off + perPiece)
          while (chunk.length < perPiece) chunk.push(ZERO32)
          pieceRoots.push(refMerkle(chunk, ZERO32))
        }
        piecesRoot = refMerkle(pieceRoots, piecePad)
        let dup = false
        for (const k of pieceLayers.keys()) {
          if (k.equals(piecesRoot)) {
            dup = true
            break
          }
        }
        if (!dup) {
          pieceLayers.set(piecesRoot, Buffer.concat(pieceRoots))
        }
      }
    }

    // Insert into file tree
    let cur = fileTree
    for (let i = 0; i < parts.length; i++) {
      const kb = Buffer.from(parts[i]!, "utf8")
      let child = mapGet(cur, parts[i]!) as Map<Buffer, BVal> | undefined
      if (!child) {
        child = new Map<Buffer, BVal>()
        cur.set(kb, child)
      }
      cur = child
    }
    const leaf = new Map<Buffer, BVal>()
    leaf.set(Buffer.from("length", "utf8"), size)
    if (piecesRoot) {
      leaf.set(Buffer.from("pieces root", "utf8"), piecesRoot)
    }
    cur.set(Buffer.from("", "utf8"), leaf)

    // Insert into files + v1 stream
    const fDict = new Map<Buffer, BVal>()
    fDict.set(Buffer.from("length", "utf8"), size)
    fDict.set(
      Buffer.from("path", "utf8"),
      parts.map((p) => Buffer.from(p, "utf8"))
    )
    filesList.push(fDict)
    v1StreamParts.push(e.data)

    const pad = (plen - (size % plen)) % plen
    if (padded && pad > 0) {
      padIdx += 1
      v1StreamParts.push(Buffer.alloc(pad))
      const pDict = new Map<Buffer, BVal>()
      pDict.set(Buffer.from("attr", "utf8"), Buffer.from("p", "utf8"))
      pDict.set(Buffer.from("length", "utf8"), pad)
      pDict.set(Buffer.from("path", "utf8"), [
        Buffer.from(".pad", "utf8"),
        Buffer.from(padStyle === "bare" ? `${pad}` : `${padIdx}-${pad}`, "utf8")
      ])
      filesList.push(pDict)
    }
  }

  const v1All = Buffer.concat(v1StreamParts)
  const v1Hashes: Buffer[] = []
  for (let off = 0; off < v1All.length; off += plen) {
    v1Hashes.push(sha1(v1All.subarray(off, Math.min(v1All.length, off + plen))))
  }

  const info = new Map<Buffer, BVal>()
  info.set(Buffer.from("file tree", "utf8"), fileTree)
  info.set(Buffer.from("files", "utf8"), filesList)
  info.set(Buffer.from("meta version", "utf8"), 2)
  info.set(Buffer.from("name", "utf8"), Buffer.from(name, "utf8"))
  info.set(Buffer.from("piece length", "utf8"), plen)
  info.set(Buffer.from("pieces", "utf8"), Buffer.concat(v1Hashes))

  const infoBytes = benc(info)
  return {
    infoBytes,
    btih: sha1(infoBytes).toString("hex"),
    btmh: sha256(infoBytes).toString("hex"),
    pieceLength: plen,
    pieceLayers
  }
}

describe("PirateFace Canonical Packing Standard v1 (PACKING_SPEC.md / #14689)", () => {
  let swarmBin = ""

  beforeAll(() => {
    const localBuild = path.join(REPO_ROOT, "runtime/local/build/openagents-swarm")
    if (!fs.existsSync(localBuild)) {
      execFileSync("bash", [path.join(REPO_ROOT, "runtime/local/swarm-build.sh"), path.dirname(localBuild)], {
        cwd: REPO_ROOT,
        stdio: "pipe",
        timeout: 120_000
      })
    }
    swarmBin = localBuild
  }, 120_000)

  it("packs >64-file staged repo (0-byte files, symlinks, empty dirs, component sort, duplicate roots, §3 exclusions) byte-identically to PACKING_SPEC.md", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-pack-spec-staged-"))
    const repoDir = path.join(tmp, "repo")
    fs.mkdirSync(repoDir, { recursive: true })

    // Included files (>64 total to verify breaking the old 16-file cap):
    const expected: Array<{ relPath: string; data: Buffer }> = []
    const addFile = (relPath: string, data: Buffer, include = true) => {
      const full = path.join(repoDir, relPath)
      fs.mkdirSync(path.dirname(full), { recursive: true })
      fs.writeFileSync(full, data)
      if (include) expected.push({ relPath, data })
    }

    // Component-wise sort trap: `a/b` MUST sort before `a.txt` (`'.'` 0x2E < `'/'` 0x2F)
    addFile("a.txt", Buffer.from("dot comes before slash in raw string order"))
    addFile("a/b", Buffer.from("nested under a"))
    // 0-byte marker file
    addFile("empty_marker.txt", Buffer.alloc(0))
    // Legitimate repo files that must NOT be over-excluded
    addFile("manifest.json", Buffer.from('{"version":1}\n'))
    addFile("source.json", Buffer.from('{"origin":"hf"}\n'))
    // Duplicate multi-piece (>256 KiB) files to verify `piece layers` key deduplication
    const multiPiece = Buffer.alloc(270_000)
    for (let i = 0; i < multiPiece.length; i += 4) {
      multiPiece.writeUInt32LE((i * 2654435761) >>> 0, i)
    }
    addFile("dup_a.bin", multiPiece)
    addFile("dup_b.bin", multiPiece)
    // Symlink dereferenced as regular file
    const externalTarget = path.join(tmp, "external_weights.bin")
    const symlinkData = Buffer.from("dereferenced symlink payload")
    fs.writeFileSync(externalTarget, symlinkData)
    fs.symlinkSync(externalTarget, path.join(repoDir, "linked.bin"))
    expected.push({ relPath: "linked.bin", data: symlinkData })
    // Empty directory (must be omitted)
    fs.mkdirSync(path.join(repoDir, "empty_subdir"), { recursive: true })
    // 60 extra shards so total included files = 68 (> 64!)
    for (let i = 0; i < 60; i++) {
      const name = `shards/shard-${String(i).padStart(3, "0")}.bin`
      addFile(name, Buffer.from(`shard-payload-${i}`))
    }

    // Excluded files under staged regex (^|/)(\.|__pycache__/|id_rsa)|\.(pem|key|incomplete|lock|part)$
    addFile(".gitattributes", Buffer.from("*.gguf filter=lfs\n"), false)
    addFile(".git/config", Buffer.from("[core]\n"), false)
    addFile(".pad/1-4096", Buffer.alloc(16), false)
    addFile("__pycache__/helper.cpython-312.pyc", Buffer.from("pyc"), false)
    addFile("keys/id_rsa", Buffer.from("secret"), false)
    addFile("keys/id_rsa.pub", Buffer.from("pubkey"), false)
    addFile("certs/server.pem", Buffer.from("pem"), false)
    addFile("certs/server.key", Buffer.from("key"), false)
    addFile("model.gguf.incomplete", Buffer.from("inc"), false)
    addFile("repo.lock", Buffer.from("lock"), false)
    addFile("model.gguf.part", Buffer.from("part"), false)

    const outTorrent = path.join(tmp, "staged.torrent")
    const stdout = execFileSync(
      swarmBin,
      [
        "submit",
        "--repo",
        "OpenAgentsInc/PackingSpecModel",
        repoDir,
        "--dry-run",
        "--json",
        "--out",
        outTorrent
      ],
      { encoding: "utf8", timeout: 30_000 }
    )

    const parsedJson = JSON.parse(stdout.trim())
    expect(parsedJson.ok).toBe(true)
    expect(parsedJson.files).toHaveLength(68)

    const raw = fs.readFileSync(outTorrent)
    const [torVal, end] = bdec(raw)
    expect(end).toBe(raw.length)
    const tor = torVal as Map<Buffer, BVal>
    const infoBytes = benc(mapGet(tor, "info")!)
    const ref = refBuildHybridInfo("PackingSpecModel", expected, "indexed")

    expect(infoBytes.equals(ref.infoBytes)).toBe(true)
    expect(parsedJson.btih).toBe(ref.btih)
    expect(parsedJson.btmh).toBe(ref.btmh)
    expect(parsedJson.pieceLength).toBe(ref.pieceLength)

    // Verify `inspect-torrent` parses the 68-file torrent cleanly
    const inspected = JSON.parse(
      execFileSync(swarmBin, ["inspect-torrent", outTorrent, "--json"], {
        encoding: "utf8",
        timeout: 15_000
      }).trim()
    )
    expect(inspected.ok).toBe(true)
    expect(inspected.edition).toBe("hybrid")
    expect(inspected.btih).toBe(ref.btih)
    expect(inspected.btmh).toBe(ref.btmh)
    expect(inspected.files).toHaveLength(68)

    fs.rmSync(tmp, { recursive: true, force: true })
  })

  it("supports --unstaged, --file-list (work lease), --pad-style bare, and single-file hybrid packing byte-identically", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-pack-spec-modes-"))
    const repoDir = path.join(tmp, "repo")
    fs.mkdirSync(repoDir, { recursive: true })

    const fGitAttr = Buffer.from("*.bin filter=lfs\n")
    const fWeights = Buffer.from("weights-content-12345")
    const fExtra = Buffer.from("extra-file")
    fs.writeFileSync(path.join(repoDir, ".gitattributes"), fGitAttr)
    fs.writeFileSync(path.join(repoDir, "weights.bin"), fWeights)
    fs.writeFileSync(path.join(repoDir, "extra.txt"), fExtra)
    fs.mkdirSync(path.join(repoDir, ".pad"), { recursive: true })
    fs.writeFileSync(path.join(repoDir, ".pad", "999"), Buffer.alloc(16))

    // 1. Unstaged + bare `.pad/<len>` (reproduces libtorrent/BEP-47 bare convention like DeepNarra/Paham):
    const outUnstagedBare = path.join(tmp, "unstaged-bare.torrent")
    const resBare = JSON.parse(
      execFileSync(
        swarmBin,
        [
          "submit",
          "--repo",
          "DeepNarra/Paham",
          repoDir,
          "--unstaged",
          "--pad-style",
          "bare",
          "--dry-run",
          "--json",
          "--out",
          outUnstagedBare
        ],
        { encoding: "utf8", timeout: 15_000 }
      ).trim()
    )
    const refBare = refBuildHybridInfo(
      "Paham",
      [
        { relPath: ".gitattributes", data: fGitAttr },
        { relPath: "weights.bin", data: fWeights },
        { relPath: "extra.txt", data: fExtra }
      ],
      "bare"
    )
    const [torBare] = bdec(fs.readFileSync(outUnstagedBare))
    expect(benc(mapGet(torBare as Map<Buffer, BVal>, "info")!).equals(refBare.infoBytes)).toBe(true)
    expect(resBare.btih).toBe(refBare.btih)
    expect(resBare.btmh).toBe(refBare.btmh)

    // 2. Work lease (`--file-list`): includes only explicitly listed files (including `.gitattributes`):
    const leasePath = path.join(tmp, "lease.txt")
    fs.writeFileSync(leasePath, ".gitattributes\nweights.bin\n")
    const outLease = path.join(tmp, "lease.torrent")
    const resLease = JSON.parse(
      execFileSync(
        swarmBin,
        [
          "submit",
          "--repo",
          "org/LeaseModel",
          repoDir,
          "--file-list",
          leasePath,
          "--dry-run",
          "--json",
          "--out",
          outLease
        ],
        { encoding: "utf8", timeout: 15_000 }
      ).trim()
    )
    const refLease = refBuildHybridInfo(
      "LeaseModel",
      [
        { relPath: ".gitattributes", data: fGitAttr },
        { relPath: "weights.bin", data: fWeights }
      ],
      "indexed"
    )
    const [torLease] = bdec(fs.readFileSync(outLease))
    expect(benc(mapGet(torLease as Map<Buffer, BVal>, "info")!).equals(refLease.infoBytes)).toBe(true)
    expect(resLease.btih).toBe(refLease.btih)
    expect(resLease.btmh).toBe(refLease.btmh)

    // 3. Single-file hybrid (always multi-file `files` + `file tree`, NO `.pad` entry):
    const outSingle = path.join(tmp, "single.torrent")
    const resSingle = JSON.parse(
      execFileSync(
        swarmBin,
        [
          "submit",
          "--repo",
          "org/SingleModel",
          path.join(repoDir, "weights.bin"),
          "--dry-run",
          "--json",
          "--out",
          outSingle
        ],
        { encoding: "utf8", timeout: 15_000 }
      ).trim()
    )
    const refSingle = refBuildHybridInfo("SingleModel", [{ relPath: "weights.bin", data: fWeights }], "indexed")
    const [torSingle] = bdec(fs.readFileSync(outSingle))
    expect(benc(mapGet(torSingle as Map<Buffer, BVal>, "info")!).equals(refSingle.infoBytes)).toBe(true)
    expect(resSingle.btih).toBe(refSingle.btih)
    expect(resSingle.btmh).toBe(refSingle.btmh)

    fs.rmSync(tmp, { recursive: true, force: true })
  })
})
