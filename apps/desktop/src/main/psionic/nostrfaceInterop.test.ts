import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { Effect } from "effect"
import { beforeAll, describe, expect, it } from "vitest"
import {
  computeNip01EventId,
  parseNostrFaceHealthEvent,
  parseNostrFaceModelEvent,
  queryNostrFaceRelays
} from "../../../../../apps/web/src/server/lib/nostrfaceDiscovery.ts"
import type { NostrWebSocketLike, NostrWebSocketMessageEventLike } from "../../../../../apps/web/src/server/lib/nostrRelayPublisher.ts"

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(THIS_DIR, "../../../../..")

type BVal = number | Buffer | BVal[] | Map<Buffer, BVal>

function benc(x: BVal): Buffer {
  if (typeof x === "number") return Buffer.from(`i${x}e`, "ascii")
  if (Buffer.isBuffer(x)) return Buffer.concat([Buffer.from(`${x.length}:`, "ascii"), x])
  if (Array.isArray(x)) return Buffer.concat([Buffer.from("l", "ascii"), ...x.map(benc), Buffer.from("e", "ascii")])
  const entries = [...x.entries()].sort((a, b) => Buffer.compare(a[0], b[0]))
  const parts: Buffer[] = [Buffer.from("d", "ascii")]
  for (const [k, v] of entries) parts.push(benc(k), benc(v))
  parts.push(Buffer.from("e", "ascii"))
  return Buffer.concat(parts)
}

function sha1(b: Buffer): Buffer {
  return createHash("sha1").update(b).digest()
}

function sha256(b: Buffer): Buffer {
  return createHash("sha256").update(b).digest()
}

function makeFakeRelayWsFactory(events: ReadonlyArray<unknown>) {
  return (_url: string): NostrWebSocketLike => {
    let onOpen: (() => void) | null = null
    let onMsg: ((ev: NostrWebSocketMessageEventLike) => void) | null = null
    const ws: NostrWebSocketLike = {
      addEventListener(type: string, listener: (ev: NostrWebSocketMessageEventLike) => void) {
        if (type === "open") onOpen = () => listener({ data: undefined })
        if (type === "message") onMsg = listener
      },
      send(data: string) {
        const frame = JSON.parse(data) as unknown
        if (Array.isArray(frame) && frame[0] === "REQ" && typeof frame[1] === "string") {
          const subId = frame[1]
          queueMicrotask(() => {
            for (const ev of events) {
              onMsg?.({ data: JSON.stringify(["EVENT", subId, ev]) })
            }
            onMsg?.({ data: JSON.stringify(["EOSE", subId]) })
          })
        }
      },
      close() {}
    }
    queueMicrotask(() => onOpen?.())
    return ws
  }
}

describe("Simultaneous PirateFace + NostrFace NIP-35 Interop (#14704)", () => {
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

  it("dual-publishes identical btih/btmh under PACKING_SPEC v1 and signs a verified NostrFace kind:2003 event, then cross-seeds from an Ollama/HF blob cache with 0-byte symlinks", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-nostrface-interop-"))
    const repoDir = path.join(tmp, "repo")
    fs.mkdirSync(path.join(repoDir, "weights"), { recursive: true })

    const ggufData = Buffer.alloc(65_536)
    for (let i = 0; i < ggufData.length; i += 4) ggufData.writeUInt32LE((i * 1103515245) >>> 0, i)
    const cfgData = Buffer.from('{"arch":"qwen4","quant":"Q4_K_M"}\n')
    fs.writeFileSync(path.join(repoDir, "weights", "model.gguf"), ggufData)
    fs.writeFileSync(path.join(repoDir, "config.json"), cfgData)
    fs.writeFileSync(path.join(repoDir, "empty.marker"), Buffer.alloc(0))

    // 1. Pack PirateFace-only first (baseline btih/btmh)
    const pfOut = path.join(tmp, "pf.torrent")
    const pfJson = JSON.parse(
      execFileSync(
        swarmBin,
        ["submit", "--repo", "OpenAgentsInc/DualSwarmTest", repoDir, "--dry-run", "--json", "--out", pfOut],
        { encoding: "utf8", timeout: 20_000 }
      ).trim()
    )

    // 2. Pack with --publish-nostrface (combined 6 trackers + signed NIP-35 kind:2003 event)
    const dualOut = path.join(tmp, "dual.torrent")
    const evOut = path.join(tmp, "kind2003.json")
    const privkeyHex = "0000000000000000000000000000000000000000000000000000000000000007"
    const dualJson = JSON.parse(
      execFileSync(
        swarmBin,
        [
          "submit",
          "--repo",
          "OpenAgentsInc/DualSwarmTest",
          repoDir,
          "--license",
          "apache-2.0",
          "--revision",
          "deadbeef",
          "--publish-nostrface",
          "--nostr-privkey",
          privkeyHex,
          "--nostr-event-out",
          evOut,
          "--flat-webseed",
          "https://huggingface.co/OpenAgentsInc/DualSwarmTest/resolve/deadbeef/",
          "--dry-run",
          "--json",
          "--out",
          dualOut
        ],
        { encoding: "utf8", timeout: 20_000 }
      ).trim()
    )

    // Identical infohashes despite combined PirateFace + NostrFace trackers:
    expect(dualJson.ok).toBe(true)
    expect(dualJson.btih).toBe(pfJson.btih)
    expect(dualJson.btmh).toBe(pfJson.btmh)
    expect(dualJson.nostrEventId).toMatch(/^[0-9a-f]{64}$/)
    expect(dualJson.nostrEventPath).toBe(evOut)

    // 3. Verify signed kind:2003 event via Coax #authority BIP-340 verifier (`nostr-inspect`):
    const inspected = JSON.parse(
      execFileSync(swarmBin, ["nostr-inspect", evOut, "--json"], {
        encoding: "utf8",
        timeout: 15_000
      }).trim()
    )
    expect(inspected.ok).toBe(true)
    expect(inspected.kind).toBe(2003)
    expect(inspected.sigVerified).toBe(true)
    expect(inspected.repo).toBe("OpenAgentsInc/DualSwarmTest")
    expect(inspected.btih).toBe(pfJson.btih)
    expect(inspected.btmh).toBe(pfJson.btmh)
    expect(inspected.trackers).toHaveLength(6)
    expect(inspected.files).toHaveLength(3)

    // 4. Verify the exact same JSON parses via TypeScript `parseNostrFaceModelEvent`,
    //    stamps real Unix wall-clock epoch seconds (not monotonic uptime),
    //    and carries `["category", "pirateface"]` for NostrFace's `isPirateFace` fast path:
    const rawEvent = JSON.parse(fs.readFileSync(evOut, "utf8")) as {
      created_at: number
      tags: string[][]
    }
    expect(rawEvent.created_at).toBeGreaterThan(1_700_000_000)
    expect(rawEvent.tags).toContainEqual(["category", "pirateface"])
    const tsParsed = parseNostrFaceModelEvent(rawEvent)
    expect(tsParsed).not.toBeNull()
    expect(tsParsed?.btih).toBe(pfJson.btih)
    expect(tsParsed?.btmh).toBe(pfJson.btmh)
    expect(tsParsed?.files).toHaveLength(3)

    // 5. Simulate multi-store `--auto` discovery split across `~/.openagents/models`
    //    and `~/.ollama/models/blobs` (matching `nf cross-seed --auto`):
    const fakeHome = path.join(tmp, "fake-home")
    const oaModels = path.join(fakeHome, ".openagents", "models", "qwen4")
    const ollamaBlobs = path.join(fakeHome, ".ollama", "models", "blobs")
    fs.mkdirSync(oaModels, { recursive: true })
    fs.mkdirSync(ollamaBlobs, { recursive: true })
    fs.writeFileSync(path.join(ollamaBlobs, `sha256-${sha256(ggufData).toString("hex")}`), ggufData)
    fs.writeFileSync(path.join(oaModels, "blob-config-opaque"), cfgData)
    fs.writeFileSync(path.join(oaModels, "blob-empty-opaque"), Buffer.alloc(0))
    fs.writeFileSync(path.join(ollamaBlobs, "decoy-unrelated.bin"), Buffer.from("unrelated"))

    const stageRoot = path.join(tmp, "cross-seed-stage")
    const crossRes = JSON.parse(
      execFileSync(
        swarmBin,
        [
          "cross-seed",
          "--event",
          evOut,
          "--auto",
          "--staging-dir",
          stageRoot,
          "--json"
        ],
        { encoding: "utf8", timeout: 15_000, env: { ...process.env, HOME: fakeHome } }
      ).trim()
    )
    expect(crossRes.ok).toBe(true)
    expect(crossRes.matched).toBe(true)
    expect(crossRes.matchedFiles).toBe(3)
    expect(crossRes.totalFiles).toBe(3)
    expect(fs.lstatSync(path.join(crossRes.stagingDir, "weights", "model.gguf")).isSymbolicLink()).toBe(true)

    // Re-packing the zero-copy symlink staging tree reproduces the EXACT same btih + btmh:
    const repackOut = path.join(tmp, "repack.torrent")
    const repackJson = JSON.parse(
      execFileSync(
        swarmBin,
        [
          "submit",
          "--repo",
          "OpenAgentsInc/DualSwarmTest",
          crossRes.stagingDir,
          "--dry-run",
          "--json",
          "--out",
          repackOut
        ],
        { encoding: "utf8", timeout: 15_000 }
      ).trim()
    )
    expect(repackJson.btih).toBe(pfJson.btih)
    expect(repackJson.btmh).toBe(pfJson.btmh)

    fs.rmSync(tmp, { recursive: true, force: true })
  })

  it("natively parses NostrFace libtorrent-style single-file `info.length` hybrid torrents", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-nf-single-"))
    const data = Buffer.from("nostrface-libtorrent-single-file-payload")
    const root32 = sha256(data)
    const leaf = new Map<Buffer, BVal>([
      [Buffer.from("length"), data.length],
      [Buffer.from("pieces root"), root32]
    ])
    const fileTree = new Map<Buffer, BVal>([
      [Buffer.from("model.gguf"), new Map<Buffer, BVal>([[Buffer.from(""), leaf]])]
    ])
    const info = new Map<Buffer, BVal>([
      [Buffer.from("file tree"), fileTree],
      [Buffer.from("length"), data.length],
      [Buffer.from("meta version"), 2],
      [Buffer.from("name"), Buffer.from("model.gguf")],
      [Buffer.from("piece length"), 16384],
      [Buffer.from("pieces"), sha1(data)]
    ])
    const infoBytes = benc(info)
    const tor = benc(
      new Map<Buffer, BVal>([
        [Buffer.from("info"), info],
        [Buffer.from("piece layers"), new Map<Buffer, BVal>()]
      ])
    )
    const torPath = path.join(tmp, "nf-single.torrent")
    fs.writeFileSync(torPath, tor)

    const inspected = JSON.parse(
      execFileSync(swarmBin, ["inspect-torrent", torPath, "--json"], {
        encoding: "utf8",
        timeout: 15_000
      }).trim()
    )
    expect(inspected.ok).toBe(true)
    expect(inspected.edition).toBe("hybrid")
    expect(inspected.btih).toBe(sha1(infoBytes).toString("hex"))
    expect(inspected.btmh).toBe(sha256(infoBytes).toString("hex"))

    fs.rmSync(tmp, { recursive: true, force: true })
  })

  it("queries NostrFace relays for kind:2003 + kind:2005 and enforces Web-of-Trust health selection", async () => {
    const btih = "235f158a6f230d3447e7b7563e952997c712fccb"
    const btmh = "9c770b7552f2467ec226a9ed9322bb1ef2cd80ca50268a5377634e11ef8bd4b9"
    const trustedPk = "a".repeat(64)
    const untrustedPk = "b".repeat(64)
    const fakeSig = "1".repeat(128)

    const mkEvent = (pubkey: string, created_at: number, kind: number, tags: string[][]) => ({
      id: computeNip01EventId({ pubkey, created_at, kind, tags, content: "" }),
      pubkey,
      created_at,
      kind,
      tags,
      content: "",
      sig: fakeSig
    })

    const modelEv = mkEvent(trustedPk, 1765650000, 2003, [
      ["title", "Qwen4 35B"],
      ["d", "OpenAgentsInc/Qwen4-35B"],
      ["x", btih],
      ["i", `btmh:1220${btmh}`],
      ["size", "4096"],
      ["file", "model.gguf", "4096", "c".repeat(64)],
      ["sha256", "model.gguf", "d".repeat(64)]
    ])
    const trustedHealth = mkEvent(trustedPk, 1765650100, 2005, [
      ["x", btih],
      ["source", "tracker-scrape"],
      ["seeders", "7"],
      ["leechers", "1"],
      ["completed", "20"]
    ])
    const untrustedSpamHealth = mkEvent(untrustedPk, 1765659999, 2005, [
      ["x", btih],
      ["source", "tracker-scrape"],
      ["seeders", "999"],
      ["leechers", "0"],
      ["completed", "0"]
    ])

    expect(parseNostrFaceHealthEvent(trustedHealth)?.health).toBe("vulnerable")

    const snap = await Effect.runPromise(
      queryNostrFaceRelays({
        relays: ["wss://relay.nostrface.co"],
        trustedPubkeys: new Set([trustedPk]),
        webSocketFactory: makeFakeRelayWsFactory([modelEv, untrustedSpamHealth, trustedHealth])
      })
    )
    expect(snap.respondedRelays).toBe(1)
    expect(snap.listings).toHaveLength(1)
    expect(snap.listings[0]?.repoId).toBe("OpenAgentsInc/Qwen4-35B")
    const resolved = snap.healthByBtih.get(btih)
    expect(resolved?.trusted).toBe(true)
    expect(resolved?.report.seeders).toBe(7)
    expect(resolved?.report.health).toBe("vulnerable")
  })
})
