import http from "node:http"
import net, { type AddressInfo } from "node:net"
import { Effect } from "effect"
import { HttpEffect, HttpServerRequest, HttpServerResponse } from "effect/http"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { FenixCowfsWorkspace, FenixNamespace } from "../../fenix/index.ts"
import { getMobileCorsHeaders } from "../mobilePairingRoutes.ts"
import {
  FENIX_HTTPFS_BOUNDARY,
  FENIX_HTTPFS_CSHM_MIME,
  FENIX_HTTPFS_MAX_TAR_BYTES,
  createDefaultFenixServerMount,
  createFenixHttpfsHandler,
  decodeHttpfsCshmFrame,
  encodeFenixTarPatch,
  encodeHttpfsCshmFrame,
  handleAuthenticatedFenixHttpfsRoutesEffect,
  hasUnsafeRawUrlTraversal,
  parseHttpfsMultipartTree,
  verifyFenixHttpfsAuth,
  type FenixTarPatchResponse
} from "../mobileWorkspaceFsRoutes.ts"
import { startPairedNetworkGateway } from "../pairedGateway.ts"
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

    // 2. Monotonic CSHM generation: prior PATCH in this suite bumped activeGen from 1 -> 2,
    // so ?gen=1 is stale (409) while ?gen=2 succeeds (200)
    const slotStale1 = await fetch(`${baseUrl}/api/fenix/fs/shm/tree?gen=1`, {
      headers: { Authorization: `Bearer ${validToken}` }
    })
    expect(slotStale1.status).toBe(409)
    expect(slotStale1.headers.get("x-coalesce-shm-active-gen")).toBe("2")

    const slotOk = await fetch(`${baseUrl}/api/fenix/fs/shm/tree?gen=2`, {
      headers: { Authorization: `Bearer ${validToken}` }
    })
    expect(slotOk.status).toBe(200)
    const slotStale = await fetch(`${baseUrl}/api/fenix/fs/shm/tree?gen=99`, {
      headers: { Authorization: `Bearer ${validToken}` }
    })
    expect(slotStale.status).toBe(409)
    expect(slotStale.headers.get("x-coalesce-shm-active-gen")).toBe("2")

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
    expect(goodPatch.headers.get("x-coalesce-shm-active-gen")).toBe("3")
    expect(countingConn.httpRequests).toBe(1)
    expect(workspace.readFile("docs/cshm-synced.md")).toBe("# CSHM Binary Slot\n")

    // Verify generation advanced monotonically to 3 after goodPatch committed
    const slotGen2NowStale = await fetch(`${baseUrl}/api/fenix/fs/shm/tree?gen=2`, {
      headers: { Authorization: `Bearer ${validToken}` }
    })
    expect(slotGen2NowStale.status).toBe(409)
    expect(slotGen2NowStale.headers.get("x-coalesce-shm-active-gen")).toBe("3")
    const slotGen3Ok = await fetch(`${baseUrl}/api/fenix/fs/shm/tree?gen=3`, {
      headers: { Authorization: `Bearer ${validToken}` }
    })
    expect(slotGen3Ok.status).toBe(200)
  })

  it("enforces raw .. / %2e%2e / %252e%252e traversal 403, CRLF multipart smuggling 403, psionic://app CORS, and 32 MiB tar cap end-to-end through PairedNetworkGateway + ServerFetch", async () => {
    expect(hasUnsafeRawUrlTraversal("/api/fenix/fs/dir/src/../readonly")).toBe(true)
    expect(hasUnsafeRawUrlTraversal("/api/fenix/fs/dir/src/%2e%2e/readonly")).toBe(true)
    expect(hasUnsafeRawUrlTraversal("/api/fenix/fs/dir/src/%252e%252e/readonly")).toBe(true)
    expect(hasUnsafeRawUrlTraversal("/api/fenix/fs/dir/src/mod_00")).toBe(false)

    const gwSecret = "fenix-httpfs-paired-gateway-master-secret"
    const pssToken = issuePairedSessionToken({
      deviceId: "ios-coalesce-mobile",
      masterSecret: gwSecret
    }).token

    const { workspace: gwWorkspace, namespace: gwNamespace } = createDefaultFenixServerMount()
    gwWorkspace.writeFile("readonly/pinned.txt", "IMMUTABLE_PIN\n")
    gwWorkspace.writeFile("workspace/hello.txt", "hello-gateway\n")

    const serverFetchHandler = HttpEffect.toWebHandler(
      Effect.gen(function* () {
        const req = yield* HttpServerRequest.HttpServerRequest
        const origin =
          typeof req.headers["origin"] === "string" ? req.headers["origin"] : undefined
        const cors = getMobileCorsHeaders(origin)
        if (req.method === "OPTIONS") {
          return HttpServerResponse.empty({ status: 204, headers: cors })
        }
        if (req.url.includes("/api/health") && !req.url.includes("/api/fenix/fs")) {
          return HttpServerResponse.jsonUnsafe({ ok: true }, { status: 200, headers: cors })
        }
        const auth = verifyFenixHttpfsAuth({
          authHeader:
            typeof req.headers["authorization"] === "string"
              ? req.headers["authorization"]
              : undefined,
          masterSecret: gwSecret
        })
        if (!auth.ok) {
          return HttpServerResponse.jsonUnsafe(
            { ok: false, error: `Unauthorized (${auth.reason})` },
            { status: 401, headers: { "cache-control": "no-store", ...cors } }
          )
        }
        const fenixRes = yield* handleAuthenticatedFenixHttpfsRoutesEffect({
          corsHeaders: cors,
          workspace: gwWorkspace,
          namespace: gwNamespace
        })
        if (fenixRes !== null) return fenixRes
        return HttpServerResponse.jsonUnsafe({ ok: false, error: "Not found" }, { status: 404, headers: cors })
      })
    )

    let gateway: Awaited<ReturnType<typeof startPairedNetworkGateway>> | undefined
    try {
      const serverFetch = {
        handler: serverFetchHandler,
        fenixWorkspace: gwWorkspace
      }

      gateway = await startPairedNetworkGateway({
        handler: serverFetch.handler,
        masterSecret: gwSecret,
        bindHost: "127.0.0.1",
        port: 0,
        mdns: false
      })
      const gwUrl = `http://127.0.0.1:${gateway.port}`

      const sendRawHttpGet = (rawPath: string): Promise<string> =>
        new Promise((resolve, reject) => {
          const sock = net.createConnection({ host: "127.0.0.1", port: gateway!.port }, () => {
            sock.write(
              `GET ${rawPath} HTTP/1.1\r\n` +
                `Host: 127.0.0.1:${gateway!.port}\r\n` +
                `Authorization: Bearer ${pssToken}\r\n` +
                `Connection: close\r\n\r\n`
            )
          })
          const chunks: Buffer[] = []
          sock.on("data", (c) => chunks.push(Buffer.from(c)))
          sock.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")))
          sock.on("error", reject)
        })

      // 1. Raw `..`, `%2e%2e`, `%252e%252e`, and `../../../../api/health` escape MUST all return 403 on PairedNetworkGateway
      for (const badPath of [
        "/api/fenix/fs/dir/workspace/../readonly",
        "/api/fenix/fs/dir/workspace/%2e%2e/readonly",
        "/api/fenix/fs/dir/workspace/%252e%252e/readonly",
        "/api/fenix/fs/dir/../../../../api/health"
      ]) {
        const rawHttp = await sendRawHttpGet(badPath)
        expect(rawHttp.startsWith("HTTP/1.1 403"), `Expected 403 for ${badPath}, got: ${rawHttp.slice(0, 80)}`).toBe(true)
      }

      // Direct ServerFetch handler also rejects `%252e%252e` (which WHATWG Request decodes once to `%2e%2e`) & `%5c` with 403
      const directDoubleDot = await serverFetch.handler(
        new Request("http://127.0.0.1/api/fenix/fs/dir/workspace/%252e%252e/readonly", {
          headers: { Authorization: `Bearer ${pssToken}` }
        })
      )
      expect(directDoubleDot.status).toBe(403)
      const directBackslash = await serverFetch.handler(
        new Request("http://127.0.0.1/api/fenix/fs/dir/workspace%5creadonly", {
          headers: { Authorization: `Bearer ${pssToken}` }
        })
      )
      expect(directBackslash.status).toBe(403)

      // 2. Origin: psionic://app succeeds with CORS & exposed CSHM/overlay headers; evil origin -> 403
      const psionicRes = await fetch(`${gwUrl}/api/fenix/fs/shm/tree?gen=1`, {
        headers: {
          Authorization: `Bearer ${pssToken}`,
          Origin: "psionic://app"
        }
      })
      expect(psionicRes.status).toBe(200)
      expect(psionicRes.headers.get("access-control-allow-origin")).toBe("psionic://app")
      const exposed = (psionicRes.headers.get("access-control-expose-headers") ?? "").toLowerCase()
      expect(exposed).toContain("x-fenix-overlay-sha256")
      expect(exposed).toContain("x-coalesce-shm-gen")

      const evilRes = await fetch(`${gwUrl}/api/fenix/fs/dir/workspace`, {
        headers: {
          Authorization: `Bearer ${pssToken}`,
          Origin: "https://evil.example"
        }
      })
      expect(evilRes.status).toBe(403)

      // 3. CRLF multipart smuggling payload (< 99 B ustar name) rejected with 403 & zero smuggled parts
      const crlfPath =
        "workspace/a\r\nContent-Length: 4\r\n\r\nFAKE\r\n--fenix-httpfs-v1\r\nX-Fenix-Path: readonly/pinned.txt"
      const crlfTar = encodeFenixTarPatch([
        { kind: "write", path: crlfPath, data: Buffer.from("SMUGGLED_BODY", "utf8") }
      ])
      const crlfRes = await fetch(`${gwUrl}/api/fenix/fs/tar`, {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${pssToken}`,
          Origin: "psionic://app",
          "Content-Type": "application/x-tar"
        },
        body: Buffer.from(crlfTar)
      })
      expect(crlfRes.status).toBe(403)

      const cleanDirRes = await fetch(`${gwUrl}/api/fenix/fs/dir/workspace`, {
        headers: { Authorization: `Bearer ${pssToken}` }
      })
      expect(cleanDirRes.status).toBe(200)
      const cleanParsed = parseHttpfsMultipartTree(
        new Uint8Array(await cleanDirRes.arrayBuffer()),
        FENIX_HTTPFS_BOUNDARY
      )
      expect(cleanParsed.files.map((f) => f.path)).toEqual(["workspace/hello.txt"])

      // 4. >16 MiB (18 MiB <= 32 MiB) tar PATCH succeeds through PairedNetworkGateway + ServerFetch, bumping CSHM gen 1 -> 2
      const eighteenMibPayload = new Uint8Array(18 * 1024 * 1024)
      eighteenMibPayload.fill(0x61)
      const bigValidTar = encodeFenixTarPatch([
        { kind: "write", path: "workspace/big-18m.bin", data: eighteenMibPayload }
      ])
      expect(bigValidTar.byteLength).toBeGreaterThan(16 * 1024 * 1024)
      expect(bigValidTar.byteLength).toBeLessThanOrEqual(FENIX_HTTPFS_MAX_TAR_BYTES)

      const bigOkRes = await fetch(`${gwUrl}/api/fenix/fs/tar`, {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${pssToken}`,
          "Content-Type": "application/x-tar"
        },
        body: Buffer.from(bigValidTar)
      })
      expect(bigOkRes.status).toBe(200)
      expect(bigOkRes.headers.get("x-coalesce-shm-active-gen")).toBe("2")
      expect(serverFetch.fenixWorkspace.readBytes("workspace/big-18m.bin")?.byteLength).toBe(
        18 * 1024 * 1024
      )

      // Exceeding FENIX_HTTPFS_MAX_TAR_BYTES (33 MiB) fails closed with 413 on direct ServerFetch stream
      const oversizeBody = new Uint8Array(FENIX_HTTPFS_MAX_TAR_BYTES + 1024 * 1024)
      const oversizeRes = await serverFetch.handler(
        new Request("http://127.0.0.1/api/fenix/fs/tar", {
          method: "PATCH",
          headers: {
            Authorization: `Bearer ${pssToken}`,
            "Content-Type": "application/x-tar"
          },
          body: oversizeBody
        })
      )
      expect(oversizeRes.status).toBe(413)
    } finally {
      if (gateway) await gateway.close()
    }
  }, 60_000)
})
