import crypto from "node:crypto"
import os from "node:os"
import path from "node:path"
import fsp from "node:fs/promises"
import { Effect } from "effect"
import { describe, expect, it } from "vitest"
import { makeDefaultZeroSpendGrant } from "@openagentsinc/shared/plugin-vnext.ts"
import {
  FenixCowfsWorkspace,
  FenixNamespace,
  FenixWasiModuleCache,
  FenixWasiRuntime,
  FENIX_MOUNT_RO,
  FENIX_MOUNT_RW,
  assertValidFenixWasiBudgets,
  buildFenixNamespaceFromPluginGrant,
  buildFenixPluginHttpEgressPolicy,
  buildWasiBranchModeCartridge,
  buildWasiFileWriteCartridge,
  buildWasiStdoutCartridge,
  buildWasiTrapCartridge,
  encodeSignedPmw1Cartridge,
  verifyWasmCartridgeArtifact,
  withFenixPluginCallContext
} from "./index.ts"
import type { LastHopCredentialProxyHandle } from "../sandbox/lastHopCredentialProxy.ts"

function sha256Hex(bytes: Uint8Array): string {
  return crypto.createHash("sha256").update(bytes).digest("hex")
}

function makeEd25519Keypair(): { privateKey: crypto.KeyObject; rawPublicKey32: Uint8Array; pubkeyHex: string } {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519")
  const spki = publicKey.export({ format: "der", type: "spki" }) as Buffer
  const rawPublicKey32 = new Uint8Array(spki.subarray(spki.length - 32))
  return {
    privateKey,
    rawPublicKey32,
    pubkeyHex: Buffer.from(rawPublicKey32).toString("hex")
  }
}

describe("FTE-3 FenixNS Plugin-System Unification & Tier-1 WASI Sandbox (#15099)", () => {
  it("EXT-A2 + EXT-A6 + EXT-S4: aligns PluginGrantRecord -> ro:-default FenixNS, OpaqueHandleTable revocation, and LastHopCredentialProxy egress", async () => {
    const grant = makeDefaultZeroSpendGrant({
      pluginId: "openagents/demo-wasi",
      releaseDigest: "a".repeat(64),
      grantedAtMs: 1_798_350_000_000,
      grantedScopes: [
        "fs:docs", // bare defaults strictly to ro:
        "fs:ro:src/lib->src/lib",
        "fs:rw:out->out",
        "fs:rw:../escape->bad", // traversal must fail closed
        "fs:rw:/etc/passwd->bad2" // absolute host path must fail closed
      ],
      allowedHosts: ["api.github.com"]
    })

    const proj = buildFenixNamespaceFromPluginGrant(grant)
    expect(proj.mounts).toHaveLength(3)
    expect(proj.rejectedScopes).toHaveLength(2)

    expect(proj.namespace.resolve("docs/README.md", false).status).toBe("ok")
    expect(proj.namespace.resolve("docs/README.md", true).status).toBe("readonly")
    expect(proj.namespace.resolve("src/lib/a.ts", false).mount?.mode).toBe(FENIX_MOUNT_RO)
    expect(proj.namespace.resolve("out/result.txt", true).mount?.mode).toBe(FENIX_MOUNT_RW)
    expect(proj.namespace.resolve("secrets/key.pem", false).status).toBe("denied")

    // EXT-S4: allowedHosts without LastHopCredentialProxy MUST fail closed
    expect(() => buildFenixPluginHttpEgressPolicy(grant, null)).toThrow(/egress_requires_last_hop_proxy/)

    const fakeProxy = { baseUrl: "http://127.0.0.1:49999" } as unknown as LastHopCredentialProxyHandle
    const egress = buildFenixPluginHttpEgressPolicy(grant, fakeProxy)
    expect(egress.enabled).toBe(true)
    expect(egress.proxyBaseUrl).toBe("http://127.0.0.1:49999")
    expect(egress.maxCallMsat).toBe(0)
    expect(egress.maxTurnUsdMicros).toBe(0)

    // EXT-A6: OpaqueHandleTable minted inside per-call context is ALWAYS revoked in `finally`
    const tmpWs = await fsp.mkdtemp(path.join(os.tmpdir(), "fenix-plugin-ctx-"))
    try {
      await fsp.mkdir(path.join(tmpWs, "docs"), { recursive: true })
      await fsp.writeFile(path.join(tmpWs, "docs/hello.txt"), "hi")
      let leakedHandleId = ""
      let tableRef: Awaited<ReturnType<typeof withFenixPluginCallContext>> | null = null
      await expect(
        withFenixPluginCallContext(
          { workspaceRoot: tmpWs, grant, proxyHandle: fakeProxy },
          async (ctx) => {
            const minted = await Effect.runPromise(
              ctx.handles.mintFsHandle({ relativePath: "docs/hello.txt", permissions: ["read"], pluginId: grant.pluginId })
            )
            leakedHandleId = minted.handleId
            tableRef = ctx as never
            throw new Error("simulated_guest_trap")
          }
        )
      ).rejects.toThrow("simulated_guest_trap")

      expect(leakedHandleId).toMatch(/^fs:handle:[0-9a-f]{32}$/)
      expect(tableRef).not.toBeNull()
      // Subsequent use of the handle MUST fail with RevokedHandleError (scope_closed)
      const afterExit = await Effect.runPromiseExit(
        (tableRef as unknown as { handles: { readFsText: (h: string, p?: string) => Effect.Effect<string, unknown> } })
          .handles.readFsText(leakedHandleId, grant.pluginId)
      )
      expect(afterExit._tag).toBe("Failure")
    } finally {
      await fsp.rm(tmpWs, { recursive: true, force: true })
    }
  })

  it("EXT-A3 + EXT-A7 + EXT-S1..S3: enforces PMW1 Ed25519 signature, SHA-256, streaming maxArtifactBytes, export check, and forbids Extism/DataPtrLength imports", async () => {
    const wasm = buildWasiStdoutCartridge("hello-pmw1\n")
    const expectedSha = sha256Hex(wasm)
    const kp = makeEd25519Keypair()
    const signed = encodeSignedPmw1Cartridge({
      metadata: {
        id: "psionic-rc.wasm",
        version: "1.0.0",
        requiredExports: ["memory", "_start"],
        abi: "wasi_snapshot_preview1"
      },
      wasmBytes: wasm,
      privateKey: kp.privateKey,
      rawPublicKey32: kp.rawPublicKey32
    })

    // Valid signed PMW1 passes
    const ok = await verifyWasmCartridgeArtifact({
      cartridgeId: "psionic-rc.wasm",
      source: signed,
      expectedSha256: expectedSha,
      trustedEd25519PubkeysHex: [kp.pubkeyHex],
      requireSignedPmw1: true
    })
    expect(ok.signedPmw1).toBe(true)
    expect(ok.sha256).toBe(expectedSha)
    expect(ok.exports).toContain("_start")

    // 1-byte tamper rejected before compilation
    const tampered = new Uint8Array(signed)
    tampered[tampered.length - 1] ^= 0xff
    await expect(
      verifyWasmCartridgeArtifact({
        cartridgeId: "psionic-rc.wasm",
        source: tampered,
        expectedSha256: expectedSha,
        trustedEd25519PubkeysHex: [kp.pubkeyHex],
        requireSignedPmw1: true
      })
    ).rejects.toThrow(/invalid_pmw1_signature/)

    // Streaming maxArtifactBytes stops early before buffering oversized streams
    async function* hugeStream() {
      yield new Uint8Array(1024)
      yield new Uint8Array(1024)
    }
    await expect(
      verifyWasmCartridgeArtifact({
        cartridgeId: "oversized.wasm",
        source: hugeStream(),
        expectedSha256: expectedSha,
        maxArtifactBytes: 1500
      })
    ).rejects.toThrow(/artifact_too_large/)

    // Missing required export fails at load time
    await expect(
      verifyWasmCartridgeArtifact({
        cartridgeId: "psionic-rc.wasm",
        source: wasm,
        expectedSha256: expectedSha,
        requiredExports: ["memory", "_start", "nonexistent_fn"]
      })
    ).rejects.toThrow(/missing_required_export/)

    // Forbidden extism:host/env import rejected (`EXT-S1..S3`)
    const extismWasm = new Uint8Array([
      0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
      // Type 0: ()->()
      1, 4, 1, 0x60, 0, 0,
      // Import: extism:host/env . input_load_u8
      2, 33, 1, 15, ...Buffer.from("extism:host/env"), 13, ...Buffer.from("input_load_u8"), 0x00, 0,
      // Func 1: type 0
      3, 2, 1, 0,
      // Mem 0
      5, 3, 1, 0, 1,
      // Export memory + _start
      7, 19, 2, 6, ...Buffer.from("memory"), 2, 0, 6, ...Buffer.from("_start"), 0, 1,
      // Code: nop
      10, 4, 1, 2, 0, 0x0b
    ])
    await expect(
      verifyWasmCartridgeArtifact({
        cartridgeId: "bad-extism.wasm",
        source: extismWasm,
        expectedSha256: sha256Hex(extismWasm)
      })
    ).rejects.toThrow(/forbidden_abi_import/)
  })

  it("EXT-A1 + EXT-A4 + EXT-S5: runs K=8 concurrent branches sharing 1 CompiledModule where cancelling/timing-out branch 0 leaves branches 1..7 completing with 0 collateral kills", async () => {
    // Verify dual init/call budget validation (`EXT-A1`)
    expect(() =>
      assertValidFenixWasiBudgets({ initSliceMs: 1000, initFuel: 1000, callSliceMs: 0, callFuel: 100 })
    ).toThrow(/Invalid Fenix WASI dual budgets/)

    const sharedWasm = buildWasiBranchModeCartridge("branch-ok\n")
    const sharedSha = sha256Hex(sharedWasm)

    const cache = new FenixWasiModuleCache(8)
    const runtime = new FenixWasiRuntime(cache)
    const ws = new FenixCowfsWorkspace({ "README.md": "hello\n" })
    const ns = new FenixNamespace()
    ns.mount("ro:README.md", "README.md")

    // Warm the CompiledModule once so all K=8 concurrent branches share the cached module
    await cache.getOrCompile({
      cartridgeId: "shared-branch.wasm",
      source: sharedWasm,
      expectedSha256: sharedSha
    })
    expect(cache.stats().misses).toBe(1)

    const branches = Array.from({ length: 8 }, (_, idx) => {
      const id = `spec-${idx}`
      ws.forkBranch(id)
      return id
    })
    const branch0Abort = new AbortController()
    // Cancel branch 0 after 120ms while it is spinning inside its infinite loop
    const cancelTimer = setTimeout(() => branch0Abort.abort(), 120)

    try {
      const results = await Promise.all(
        branches.map((branchId, idx) =>
          runtime.run({
            cartridgeId: "shared-branch.wasm",
            source: sharedWasm,
            expectedSha256: sharedSha,
            workspace: ws,
            branchId,
            namespace: ns,
            env: idx === 0 ? { FENIX_HANG: "1" } : {},
            budgets: {
              initSliceMs: 1_500,
              initFuel: 16_384,
              callSliceMs: 4_000,
              callFuel: 16_384
            },
            ...(idx === 0 ? { signal: branch0Abort.signal } : {})
          })
        )
      )

      // Branch 0 was cancelled cleanly
      expect(results[0]!.ok).toBe(false)
      expect(results[0]!.trapKind).toBe("branch_cancelled")
      expect(results[0]!.cacheHit).toBe(true)

      // ALL 7 sibling branches (1..7) succeeded with ZERO collateral kills!
      for (let i = 1; i < 8; i++) {
        expect(results[i]!.ok).toBe(true)
        expect(results[i]!.exitCode).toBe(0)
        expect(results[i]!.stdout).toBe("branch-ok\n")
        expect(results[i]!.cacheHit).toBe(true)
      }

      // CompiledModule was compiled once and hit across all 8 concurrent branches
      expect(cache.stats().misses).toBe(1)
      expect(cache.stats().hits).toBe(8)
    } finally {
      clearTimeout(cancelTimer)
    }
  })

  it("executes real WASI cowfs writes under rw: mounts, blocks ro: writes, and scrubs secrets/host-paths in --dump-on-trap", async () => {
    const runtime = new FenixWasiRuntime()
    const ws = new FenixCowfsWorkspace({
      "docs/note.txt": "original\n",
      "out/seed.txt": "seed\n"
    })
    const ns = new FenixNamespace()
    ns.mount("ro:docs", "docs")
    ns.mount("rw:out", "out")

    // 1. Write inside rw: mount -> succeeds and updates cowfs branch cleanly
    const rwWasm = buildWasiFileWriteCartridge("out/report.txt", "sqlite-rows:42\n", "ok:42\n")
    const rwRes = await runtime.run({
      cartridgeId: "sqlite3.wasm",
      source: rwWasm,
      expectedSha256: sha256Hex(rwWasm),
      workspace: ws,
      namespace: ns
    })
    expect(rwRes.ok).toBe(true)
    expect(rwRes.stdout).toBe("ok:42\n")
    expect(rwRes.writes).toEqual(["out/report.txt"])
    expect(Buffer.from(ws.readFile("out/report.txt") ?? []).toString("utf8")).toBe("sqlite-rows:42\n")

    // 2. Write targeting ro: mount -> fails closed with readonly_mount_violation & leaves cowfs untouched
    const roWasm = buildWasiFileWriteCartridge("docs/pwn.txt", "bad\n", "nope\n")
    const roRes = await runtime.run({
      cartridgeId: "ro-violator.wasm",
      source: roWasm,
      expectedSha256: sha256Hex(roWasm),
      workspace: ws,
      namespace: ns,
      dumpOnTrap: true
    })
    expect(roRes.ok).toBe(false)
    expect(roRes.trapKind).toBe("readonly_mount_violation")
    expect(ws.readFile("docs/pwn.txt")).toBeUndefined()
    expect(roRes.trapDump?.scrubbed).toBe(true)

    // 3. Wasm `unreachable` trap with `--dump-on-trap` emits scrubbed diagnostics (`EXT-A5`)
    const trapWasm = buildWasiTrapCartridge()
    const trapRes = await runtime.run({
      cartridgeId: "trap-test.wasm",
      source: trapWasm,
      expectedSha256: sha256Hex(trapWasm),
      workspace: ws,
      namespace: ns,
      dumpOnTrap: true,
      secretValues: ["super-secret-api-token-9999"]
    })
    expect(trapRes.ok).toBe(false)
    expect(trapRes.trapKind).toBe("wasm_trap")
    expect(trapRes.trapDump?.enabled).toBe(true)
    expect(trapRes.trapDump?.scrubbed).toBe(true)
    expect(trapRes.trapDump?.message).not.toContain("/Users/")
    expect(trapRes.trapDump?.message).not.toContain("super-secret-api-token-9999")
  })

  it("executes the real compiled wasm32-wasi jq.wasm PMW1 cartridge against real JSON over ro:/rw: Fenix cowfs mounts", async () => {
    const jqWasmPath = path.resolve(import.meta.dirname, "../../../../runtime/local/fenix/cartridges/jq.wasm")
    const jqWasmBytes = new Uint8Array(await fsp.readFile(jqWasmPath))
    expect(jqWasmBytes.byteLength).toBeGreaterThan(8_192)
    const jqSha = sha256Hex(jqWasmBytes)

    const kp = makeEd25519Keypair()
    const signedPmw1 = encodeSignedPmw1Cartridge({
      metadata: {
        id: "jq.wasm",
        version: "1.0.0",
        requiredExports: ["memory", "_start"],
        abi: "wasi_snapshot_preview1"
      },
      wasmBytes: jqWasmBytes,
      privateKey: kp.privateKey,
      rawPublicKey32: kp.rawPublicKey32
    })

    const realPkgJson = await fsp.readFile(path.resolve(import.meta.dirname, "../../package.json"), "utf8")
    const parsedPkg = JSON.parse(realPkgJson) as { name: string }

    const ws = new FenixCowfsWorkspace({
      "data/package.json": realPkgJson,
      "data/nested.json": JSON.stringify({
        fleet: [
          { name: "tassadar", exact: 100 },
          { name: "compact", exact: 99 }
        ]
      })
    })
    const ns = new FenixNamespace()
    ns.mount("ro:data", "data")
    ns.mount("rw:out", "out")

    const runtime = new FenixWasiRuntime()

    // 1. Read real package.json `.name` via signed PMW1 jq.wasm (`ro:data` mount)
    const queryRes = await runtime.run({
      cartridgeId: "jq.wasm",
      source: signedPmw1,
      expectedSha256: jqSha,
      trustedEd25519PubkeysHex: [kp.pubkeyHex],
      requireSignedPmw1: true,
      workspace: ws,
      namespace: ns,
      args: ["-r", "data/package.json", ".name"]
    })
    expect(queryRes.stderr).toBe("")
    expect(queryRes.ok).toBe(true)
    expect(queryRes.exitCode).toBe(0)
    expect(queryRes.stdout.trim()).toBe(parsedPkg.name)

    // 2. Query nested array element and write result into `rw:out` cowfs branch
    ws.forkBranch("jq-write")
    const writeRes = await runtime.run({
      cartridgeId: "jq.wasm",
      source: signedPmw1,
      expectedSha256: jqSha,
      trustedEd25519PubkeysHex: [kp.pubkeyHex],
      requireSignedPmw1: true,
      workspace: ws,
      branchId: "jq-write",
      namespace: ns,
      args: ["-r", "-o", "out/model.txt", "data/nested.json", ".fleet[0].name"]
    })
    expect(writeRes.ok).toBe(true)
    expect(writeRes.writes).toEqual(["out/model.txt"])
    expect(Buffer.from(ws.readFile("out/model.txt", "jq-write") ?? []).toString("utf8").trim()).toBe("tassadar")
    // Base branch unaffected until commitBranch()
    expect(ws.readFile("out/model.txt")).toBeUndefined()

    // 3. Attempt to write into `ro:data` fails closed (`readonly_mount_violation`)
    const roRes = await runtime.run({
      cartridgeId: "jq.wasm",
      source: signedPmw1,
      expectedSha256: jqSha,
      trustedEd25519PubkeysHex: [kp.pubkeyHex],
      requireSignedPmw1: true,
      workspace: ws,
      branchId: "jq-write",
      namespace: ns,
      args: ["-r", "-o", "data/blocked.txt", "data/nested.json", ".fleet[1].name"]
    })
    expect(roRes.ok).toBe(false)
    expect(roRes.trapKind).toBe("readonly_mount_violation")
    expect(ws.readFile("data/blocked.txt", "jq-write")).toBeUndefined()
  })

  it("executes the real compiled wasm32-wasi rg.wasm PMW1 cartridge for regex search over ro:/rw: Fenix cowfs mounts (#15112)", async () => {
    const rgWasmPath = path.resolve(import.meta.dirname, "../../../../runtime/local/fenix/cartridges/rg.wasm")
    const rgWasmBytes = new Uint8Array(await fsp.readFile(rgWasmPath))
    expect(rgWasmBytes.byteLength).toBeGreaterThan(20_000)
    const rgSha = sha256Hex(rgWasmBytes)

    const kp = makeEd25519Keypair()
    const signedPmw1 = encodeSignedPmw1Cartridge({
      metadata: {
        id: "rg.wasm",
        version: "1.0.0",
        requiredExports: ["memory", "_start"],
        abi: "wasi_snapshot_preview1"
      },
      wasmBytes: rgWasmBytes,
      privateKey: kp.privateKey,
      rawPublicKey32: kp.rawPublicKey32
    })

    const ws = new FenixCowfsWorkspace({
      "src/policy.ts": "export const FENIX_MOUNT_RO = 1\nexport const FENIX_MOUNT_RW = 2\n",
      "src/sub/driver.ts": "// Tassadar Tier-0A bridge\nexport function runTassadar() { return 508 }\n"
    })
    const ns = new FenixNamespace()
    ns.mount("ro:src", "src")
    ns.mount("rw:out", "out")

    const runtime = new FenixWasiRuntime()

    // 1. Extended regex search across recursive ro:src tree
    const searchRes = await runtime.run({
      cartridgeId: "rg.wasm",
      source: signedPmw1,
      expectedSha256: rgSha,
      trustedEd25519PubkeysHex: [kp.pubkeyHex],
      requireSignedPmw1: true,
      workspace: ws,
      namespace: ns,
      args: ["-n", "FENIX_MOUNT_(RO|RW)|runTassadar", "src"]
    })
    expect(searchRes.ok).toBe(true)
    expect(searchRes.exitCode).toBe(0)
    expect(searchRes.stdout).toContain("src/policy.ts:1:export const FENIX_MOUNT_RO = 1")
    expect(searchRes.stdout).toContain("src/policy.ts:2:export const FENIX_MOUNT_RW = 2")
    expect(searchRes.stdout).toContain("src/sub/driver.ts:2:export function runTassadar() { return 508 }")

    // 2. Write match count summary into isolated cowfs branch under rw:out
    ws.forkBranch("rg-report")
    const outRes = await runtime.run({
      cartridgeId: "rg.wasm",
      source: signedPmw1,
      expectedSha256: rgSha,
      trustedEd25519PubkeysHex: [kp.pubkeyHex],
      requireSignedPmw1: true,
      workspace: ws,
      branchId: "rg-report",
      namespace: ns,
      args: ["-c", "-i", "-o", "out/counts.txt", "tassadar", "src"]
    })
    expect(outRes.ok).toBe(true)
    expect(outRes.writes).toEqual(["out/counts.txt"])
    expect(Buffer.from(ws.readFile("out/counts.txt", "rg-report") ?? []).toString("utf8").trim()).toBe(
      "src/sub/driver.ts:2"
    )
    expect(ws.readFile("out/counts.txt")).toBeUndefined()

    // 3. Attempting to write -o inside ro:src fails closed
    const roDeny = await runtime.run({
      cartridgeId: "rg.wasm",
      source: signedPmw1,
      expectedSha256: rgSha,
      trustedEd25519PubkeysHex: [kp.pubkeyHex],
      requireSignedPmw1: true,
      workspace: ws,
      branchId: "rg-report",
      namespace: ns,
      args: ["-l", "-o", "src/escape.txt", "FENIX_MOUNT", "src"]
    })
    expect(roDeny.ok).toBe(false)
    expect(roDeny.trapKind).toBe("readonly_mount_violation")
    expect(ws.readFile("src/escape.txt", "rg-report")).toBeUndefined()
  })

  it("executes the real compiled SQLite3 3.49.1 wasm32-wasi sqlite3.wasm PMW1 cartridge over ro:/rw: Fenix cowfs mounts (#15112)", async () => {
    const sqlWasmPath = path.resolve(
      import.meta.dirname,
      "../../../../runtime/local/fenix/cartridges/sqlite3.wasm"
    )
    const sqlWasmBytes = new Uint8Array(await fsp.readFile(sqlWasmPath))
    expect(sqlWasmBytes.byteLength).toBeGreaterThan(200_000)
    const sqlSha = sha256Hex(sqlWasmBytes)

    const kp = makeEd25519Keypair()
    const signedPmw1 = encodeSignedPmw1Cartridge({
      metadata: {
        id: "sqlite3.wasm",
        version: "3.49.1",
        requiredExports: ["memory", "_start"],
        abi: "wasi_snapshot_preview1"
      },
      wasmBytes: sqlWasmBytes,
      privateKey: kp.privateKey,
      rawPublicKey32: kp.rawPublicKey32
    })

    const ws = new FenixCowfsWorkspace({ "rodata/note.txt": "sealed\n" })
    const rwNs = new FenixNamespace()
    rwNs.mount("rw:db", "db")
    rwNs.mount("ro:rodata", "rodata")

    const runtime = new FenixWasiRuntime()

    // 1. Create a real SQLite3 database file inside an isolated cowfs branch (`rw:db`)
    ws.forkBranch("sql-branch")
    const createRes = await runtime.run({
      cartridgeId: "sqlite3.wasm",
      source: signedPmw1,
      expectedSha256: sqlSha,
      trustedEd25519PubkeysHex: [kp.pubkeyHex],
      requireSignedPmw1: true,
      workspace: ws,
      branchId: "sql-branch",
      namespace: rwNs,
      args: [
        "-json",
        "db/metrics.sqlite",
        "CREATE TABLE runs(domain TEXT, exact INT); INSERT INTO runs VALUES('bind_bytes',20),('bind_ast',20),('bind_struct',20); SELECT COUNT(*) AS n, SUM(exact) AS total FROM runs;"
      ]
    })
    expect(createRes.ok).toBe(true)
    expect(createRes.exitCode).toBe(0)
    expect(JSON.parse(createRes.stdout.trim())).toEqual([{ n: "3", total: "60" }])
    expect(createRes.writes).toContain("db/metrics.sqlite")
    // Base branch unaffected
    expect(ws.readFile("db/metrics.sqlite")).toBeUndefined()

    // 2. Query the persisted cowfs SQLite3 DB strictly under a read-only mount (`ro:db`)
    const roNs = new FenixNamespace()
    roNs.mount("ro:db", "db")
    const queryRes = await runtime.run({
      cartridgeId: "sqlite3.wasm",
      source: signedPmw1,
      expectedSha256: sqlSha,
      trustedEd25519PubkeysHex: [kp.pubkeyHex],
      requireSignedPmw1: true,
      workspace: ws,
      branchId: "sql-branch",
      namespace: roNs,
      args: [
        "-readonly",
        "-header",
        "db/metrics.sqlite",
        "SELECT domain, exact FROM runs ORDER BY domain ASC;"
      ]
    })
    expect(queryRes.stderr).toBe("")
    expect(queryRes.ok).toBe(true)
    expect(queryRes.stdout.trim()).toBe(
      "domain|exact\nbind_ast|20\nbind_bytes|20\nbind_struct|20"
    )

    // 3. Attempting to mutate the DB under `ro:db` fails closed (`readonly_mount_violation`)
    const mutateDeny = await runtime.run({
      cartridgeId: "sqlite3.wasm",
      source: signedPmw1,
      expectedSha256: sqlSha,
      trustedEd25519PubkeysHex: [kp.pubkeyHex],
      requireSignedPmw1: true,
      workspace: ws,
      branchId: "sql-branch",
      namespace: roNs,
      args: ["db/metrics.sqlite", "INSERT INTO runs VALUES('bad', 0);"]
    })
    expect(mutateDeny.ok).toBe(false)
    expect(mutateDeny.trapKind).toBe("readonly_mount_violation")
  })
})
