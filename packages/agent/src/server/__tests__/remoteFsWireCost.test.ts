import http from "node:http"
import net, { type AddressInfo } from "node:net"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { FenixCowfsWorkspace, FenixNamespace } from "../../fenix/index.ts"
import {
  FENIX_HTTPFS_BOUNDARY,
  FENIX_HTTPFS_CSHM_MIME,
  createFenixHttpfsHandler,
  decodeHttpfsCshmFrame,
  encodeFenixTarPatch,
  encodeHttpfsCshmFrame,
  parseHttpfsMultipartTree,
  type FenixTarPatchResponse
} from "../mobileWorkspaceFsRoutes.ts"
import { issuePairedSessionToken } from "../pairingAuth.ts"

/**
 * `p9kit`-style wire-cost frame counter regression tests (`WNX-A6`) + security negative
 * verification for authenticated `HTTPFS` multipart tree streaming (`GET /api/fenix/fs/dir`)
 * and atomic `application/x-tar` `PATCH` delta sync (`PATCH /api/fenix/fs/tar`, #15098).
 */
describe("Fenix HTTPFS multipart tree & atomic tar PATCH wire-cost and security (#15098)", () => {
  const masterSecret = "test-master-secret-fenix-httpfs-2026-hmac-key"
  let workspace: FenixCowfsWorkspace
  let namespace: FenixNamespace
  let server: http.Server
  let port = 0
  let baseUrl = ""
  let validToken = ""
  const countingConn = {
    tcpConnections: 0,
    httpRequests: 0,
    reset() {
      this.tcpConnections = 0
      this.httpRequests = 0
    }
  }

  beforeAll(async () => {
    const baseFiles: Record<string, string> = {
      "readonly/locked.txt": "do-not-modify\n"
    }
    // Seed 2,048 files to prove 2,000+-file manifest sync runs in strictly 1 HTTP round-trip!
    for (let i = 0; i < 2048; i++) {
      const bucket = String(i % 32).padStart(2, "0")
      baseFiles[`src/mod_${bucket}/file_${i}.ts`] = `export const v${i} = ${i};\n`
    }
    workspace = new FenixCowfsWorkspace(baseFiles)
    namespace = new FenixNamespace()
    namespace.mount("ro:readonly", "readonly")
    namespace.mount("rw:src", "src")
    namespace.mount("rw:docs", "docs")

    validToken = issuePairedSessionToken({
      deviceId: "ios-iphone-17-pro",
      masterSecret
    }).token

    server = http.createServer(
      createFenixHttpfsHandler({
        workspace,
        namespace,
        masterSecret
      })
    )
    server.on("connection", () => {
      countingConn.tcpConnections += 1
    })
    server.on("request", () => {
      countingConn.httpRequests += 1
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    const addr = server.address() as AddressInfo
    port = addr.port
    baseUrl = `http://127.0.0.1:${addr.port}`
  })

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })

  it("syncs a 2,049-file workspace tree in strictly 1 HTTP request (countingConn p9kit wire-cost budget)", async () => {
    countingConn.reset()
    let requestCount = 0
    const countingFetch = async (url: string, init?: RequestInit) => {
      requestCount += 1
      return fetch(url, init)
    }

    const res = await countingFetch(`${baseUrl}/api/fenix/fs/dir`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${validToken}`,
        Accept: "multipart/mixed"
      }
    })
    expect(res.status).toBe(200)
    expect(requestCount).toBe(1) // Hard wire-cost ceiling: strictly 1 HTTP call!
    expect(countingConn.httpRequests).toBe(1)
    expect(countingConn.tcpConnections).toBeLessThanOrEqual(1)
    const bytes = new Uint8Array(await res.arrayBuffer())
    const parsed = parseHttpfsMultipartTree(bytes, FENIX_HTTPFS_BOUNDARY)
    expect(parsed.manifest.fileCount).toBe(2049)
    expect(parsed.files.length).toBe(2049)
    expect(parsed.manifest.overlaySha256).toBe(workspace.overlaySha256("main"))
  })

  it("applies multi-file writes + renames + PAX delete tombstones in strictly 1 atomic PATCH with identical overlaySha256", async () => {
    let requestCount = 0
    const countingFetch = async (url: string, init?: RequestInit) => {
      requestCount += 1
      return fetch(url, init)
    }

    // Build an identical peer client mirror to verify bit-exact overlaySha256 parity
    const peerBase: Record<string, string> = { "readonly/locked.txt": "do-not-modify\n" }
    for (let i = 0; i < 2048; i++) {
      const bucket = String(i % 32).padStart(2, "0")
      peerBase[`src/mod_${bucket}/file_${i}.ts`] = `export const v${i} = ${i};\n`
    }
    const peerWs = new FenixCowfsWorkspace(peerBase)
    const patchEntries = [
      { kind: "write" as const, path: "docs/mobile-note.md", data: Buffer.from("# Synced from iPhone\n", "utf8") },
      { kind: "write" as const, path: "src/mod_00/file_0.ts", data: Buffer.from("export const v0 = 999;\n", "utf8") },
      { kind: "rename" as const, path: "src/mod_01/renamed_1.ts", renameFrom: "src/mod_01/file_1.ts" },
      { kind: "delete" as const, path: "src/mod_02/file_2.ts" }
    ]
    peerWs.writeFile("docs/mobile-note.md", "# Synced from iPhone\n")
    peerWs.writeFile("src/mod_00/file_0.ts", "export const v0 = 999;\n")
    peerWs.renameFile("src/mod_01/file_1.ts", "src/mod_01/renamed_1.ts")
    peerWs.deleteFile("src/mod_02/file_2.ts")

    const tarBytes = encodeFenixTarPatch(patchEntries)
    const res = await countingFetch(`${baseUrl}/api/fenix/fs/tar`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${validToken}`,
        "Content-Type": "application/x-tar"
      },
      body: Buffer.from(tarBytes)
    })

    expect(res.status).toBe(200)
    expect(requestCount).toBe(1) // Hard wire-cost ceiling: strictly 1 HTTP call!
    const body = (await res.json()) as FenixTarPatchResponse
    expect(body.ok).toBe(true)
    expect(body.appliedWrites).toBe(2)
    expect(body.appliedRenames).toBe(1)
    expect(body.appliedDeletes).toBe(1)
    expect(body.overlaySha256).toBe(peerWs.overlaySha256("main"))
    expect(workspace.readFile("docs/mobile-note.md")).toBe("# Synced from iPhone\n")
    expect(workspace.readFile("src/mod_00/file_0.ts")).toBe("export const v0 = 999;\n")
    expect(workspace.readFile("src/mod_01/renamed_1.ts")).toBe("export const v1 = 1;\n")
    expect(workspace.readFile("src/mod_01/file_1.ts")).toBeUndefined()
    expect(workspace.readFile("src/mod_02/file_2.ts")).toBeUndefined()
  })

  it("fails closed on missing/forged pss1 auth, cross-origin Origin, ro: writes, tar-slip .., and symlinks with zero partial writes", async () => {
    const shaBefore = workspace.overlaySha256("main")

    // 1. Missing token -> 401
    const rNoAuth = await fetch(`${baseUrl}/api/fenix/fs/dir`)
    expect(rNoAuth.status).toBe(401)

    // 2. Forged pss1 HMAC -> 401
    const rBadAuth = await fetch(`${baseUrl}/api/fenix/fs/dir`, {
      headers: { Authorization: "Bearer pss1.9999999999.evil.deadbeef" }
    })
    expect(rBadAuth.status).toBe(401)

    // 3. Cross-origin request -> 403 (never CheckOrigin: true)
    const rEvilOrigin = await fetch(`${baseUrl}/api/fenix/fs/dir`, {
      headers: {
        Authorization: `Bearer ${validToken}`,
        Origin: "https://attacker.example"
      }
    })
    expect(rEvilOrigin.status).toBe(403)

    // 4. Tar-slip `../escape.txt` mixed AFTER a valid write -> 403 AND zero partial writes!
    const slipTar = encodeFenixTarPatch([
      { kind: "write", path: "docs/should-rollback.md", data: Buffer.from("never-committed\n", "utf8") },
      { kind: "write", path: "../escape.txt", data: Buffer.from("pwned\n", "utf8") }
    ])
    const rSlip = await fetch(`${baseUrl}/api/fenix/fs/tar`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${validToken}`, "Content-Type": "application/x-tar" },
      body: Buffer.from(slipTar)
    })
    expect(rSlip.status).toBe(403)
    expect(workspace.readFile("docs/should-rollback.md")).toBeUndefined()
    expect(workspace.overlaySha256("main")).toBe(shaBefore)

    // 5. Write to `ro:` mount -> 403 AND zero partial writes!
    const roTar = encodeFenixTarPatch([
      { kind: "write", path: "docs/also-rollback.md", data: Buffer.from("nope\n", "utf8") },
      { kind: "write", path: "readonly/locked.txt", data: Buffer.from("mutated\n", "utf8") }
    ])
    const rRo = await fetch(`${baseUrl}/api/fenix/fs/tar`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${validToken}`, "Content-Type": "application/x-tar" },
      body: Buffer.from(roTar)
    })
    expect(rRo.status).toBe(403)
    expect(workspace.readFile("docs/also-rollback.md")).toBeUndefined()
    expect(workspace.readFile("readonly/locked.txt")).toBe("do-not-modify\n")
    expect(workspace.overlaySha256("main")).toBe(shaBefore)

    // 6. Symlink entry (`typeflag = '2'`) inside raw tar -> 403
    const symHdr = Buffer.alloc(1536, 0)
    symHdr.write("src/evil-link", 0, "utf8")
    symHdr.write("0000777\0", 100, "ascii")
    symHdr.write("00000000000\0", 124, "ascii")
    symHdr.write("2", 156, "ascii")
    symHdr.write("/etc/passwd", 157, "utf8")
    symHdr.write("ustar\0", 257, "ascii")
    const rSym = await fetch(`${baseUrl}/api/fenix/fs/tar`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${validToken}`, "Content-Type": "application/x-tar" },
      body: symHdr
    })
    expect(rSym.status).toBe(403)
    expect(workspace.overlaySha256("main")).toBe(shaBefore)

    // 7. Raw TCP path traversal `/api/fenix/fs/dir/src/../../readonly` BEFORE URL normalization -> 403
    const rawResp = await new Promise<string>((resolve, reject) => {
      const sock = net.createConnection({ host: "127.0.0.1", port }, () => {
        sock.write(
          `GET /api/fenix/fs/dir/src/../../readonly HTTP/1.1\r\n` +
            `Host: 127.0.0.1:${port}\r\n` +
            `Authorization: Bearer ${validToken}\r\n` +
            `Connection: close\r\n\r\n`
        )
      })
      const bufs: Buffer[] = []
      sock.on("data", (c) => bufs.push(Buffer.from(c)))
      sock.on("end", () => resolve(Buffer.concat(bufs).toString("utf8")))
      sock.on("error", reject)
    })
    expect(rawResp.startsWith("HTTP/1.1 403")).toBe(true)
  })

  it("streams and patches over CoalesceBinaryPort CSHM v1 binary slot framing with FNV-1a tamper & stale-gen protection", async () => {
    // 1. GET /api/fenix/fs/dir?framed=cshm&gen=3 in 1 HTTP round-trip
    countingConn.reset()
    const cshmGet = await fetch(`${baseUrl}/api/fenix/fs/dir?framed=cshm&gen=3`, {
      headers: {
        Authorization: `Bearer ${validToken}`,
        Accept: FENIX_HTTPFS_CSHM_MIME
      }
    })
    expect(cshmGet.status).toBe(200)
    expect(countingConn.httpRequests).toBe(1)
    expect(cshmGet.headers.get("content-type")).toBe(FENIX_HTTPFS_CSHM_MIME)
    expect(cshmGet.headers.get("x-coalesce-shm-version")).toBe("1")
    expect(cshmGet.headers.get("x-coalesce-shm-gen")).toBe("3")
    const cshmBytes = new Uint8Array(await cshmGet.arrayBuffer())
    const decoded = decodeHttpfsCshmFrame(cshmBytes)
    expect(decoded).not.toBeNull()
    expect(decoded!.header.generation).toBe(3n)
    const tree = parseHttpfsMultipartTree(decoded!.payload, FENIX_HTTPFS_BOUNDARY)
    expect(tree.manifest.fileCount).toBeGreaterThanOrEqual(2048)

    // 2. GET /api/fenix/fs/shm/tree?gen=1 -> 200, stale ?gen=99 -> 409
    const slotOk = await fetch(`${baseUrl}/api/fenix/fs/shm/tree?gen=1`, {
      headers: { Authorization: `Bearer ${validToken}` }
    })
    expect(slotOk.status).toBe(200)
    const slotStale = await fetch(`${baseUrl}/api/fenix/fs/shm/tree?gen=99`, {
      headers: { Authorization: `Bearer ${validToken}` }
    })
    expect(slotStale.status).toBe(409)
    expect(slotStale.headers.get("x-coalesce-shm-active-gen")).toBe("1")

    // 3. PATCH /api/fenix/fs/tar with CSHM-framed tar succeeds in 1 round-trip; 1-byte FNV-1a tamper -> 400
    const validTar = encodeFenixTarPatch([
      { kind: "write", path: "docs/cshm-synced.md", data: Buffer.from("# CSHM Binary Slot\n", "utf8") }
    ])
    const framedTar = encodeHttpfsCshmFrame(validTar, 5n)
    const tamperedFrame = new Uint8Array(framedTar)
    tamperedFrame[tamperedFrame.byteLength - 1] ^= 0xff

    const badPatch = await fetch(`${baseUrl}/api/fenix/fs/tar`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${validToken}`,
        "Content-Type": FENIX_HTTPFS_CSHM_MIME
      },
      body: Buffer.from(tamperedFrame)
    })
    expect(badPatch.status).toBe(400)
    expect(workspace.readFile("docs/cshm-synced.md")).toBeUndefined()

    countingConn.reset()
    const goodPatch = await fetch(`${baseUrl}/api/fenix/fs/tar`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${validToken}`,
        "Content-Type": FENIX_HTTPFS_CSHM_MIME
      },
      body: Buffer.from(framedTar)
    })
    expect(goodPatch.status).toBe(200)
    expect(countingConn.httpRequests).toBe(1)
    expect(workspace.readFile("docs/cshm-synced.md")).toBe("# CSHM Binary Slot\n")
  })
})
