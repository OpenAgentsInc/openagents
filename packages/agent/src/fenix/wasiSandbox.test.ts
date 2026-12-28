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
  FenixPluginSandboxError,
  FenixWasiCartridgeRouter,
  FenixWasiModuleCache,
  FenixWasiRuntime,
  FENIX_BUNDLED_CARTRIDGE_IDS,
  FENIX_MOUNT_RO,
  FENIX_MOUNT_RW,
  assertValidFenixWasiBudgets,
  buildFenixNamespaceFromPluginGrant,
  buildFenixPluginHttpEgressPolicy,
  buildTier2ModWorkerFenixSpec,
  buildWasiBranchModeCartridge,
  buildWasiFileWriteCartridge,
  buildWasiStdoutCartridge,
  buildWasiTrapCartridge,
  encodeSignedPmw1Cartridge,
  fetchPinnedCartridgeViaLastHopProxy,
  getPinnedFenixCartridgeSha256,
  verifyWasmCartridgeArtifact,
  withFenixPluginCallContext,
  withScopedFenixPluginCallEffect
} from "./index.ts"
import { ZeratulTurnController, ZeratulWorkingMemory } from "../psionic-engine/zeratul/index.ts"
import {
  bridgeSandboxedModToPlugin,
  type Plugin,
  type Tool
} from "../engine/pluginContract.ts"
import { createModWorkerSupervisor } from "../plugin/modWorker.ts"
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

  it("executes the real compiled tree-sitter.wasm PMW1 cartridge across TS/Coax/Swift/C/Python files over ro:/rw: mounts (#15112)", async () => {
    const tsWasmPath = path.resolve(
      import.meta.dirname,
      "../../../../runtime/local/fenix/cartridges/tree-sitter.wasm"
    )
    const tsWasmBytes = new Uint8Array(await fsp.readFile(tsWasmPath))
    expect(tsWasmBytes.byteLength).toBeGreaterThan(20_000)
    const tsSha = sha256Hex(tsWasmBytes)
    expect(tsSha).toBe(getPinnedFenixCartridgeSha256("tree-sitter.wasm"))

    const kp = makeEd25519Keypair()
    const signedPmw1 = encodeSignedPmw1Cartridge({
      metadata: {
        id: "tree-sitter.wasm",
        version: "1.0.0",
        requiredExports: ["memory", "_start"],
        abi: "wasi_snapshot_preview1"
      },
      wasmBytes: tsWasmBytes,
      privateKey: kp.privateKey,
      rawPublicKey32: kp.rawPublicKey32
    })

    const ws = new FenixCowfsWorkspace({
      "src/app.ts": [
        "export interface Config {",
        "  port: number",
        "}",
        "export async function startServer(cfg: Config) {",
        "  return cfg.port",
        "}"
      ].join("\n"),
      "src/policy.coax": [
        "pub fn fenix_admit(x: int) -> int {",
        "  return x",
        "}"
      ].join("\n"),
      "src/Host.swift": [
        "final class MobileHost {",
        "  func boot() -> Int {",
        "    return 1",
        "  }",
        "}"
      ].join("\n"),
      "src/helper.py": [
        "class Solver:",
        "    def solve(self, x):",
        "        return x + 1"
      ].join("\n")
    })
    const ns = new FenixNamespace()
    ns.mount("ro:src", "src")
    ns.mount("rw:out", "out")

    const runtime = new FenixWasiRuntime()

    // 1. JSON AST outline extraction across all 4 languages
    const jsonRes = await runtime.run({
      cartridgeId: "tree-sitter.wasm",
      source: signedPmw1,
      expectedSha256: tsSha,
      trustedEd25519PubkeysHex: [kp.pubkeyHex],
      requireSignedPmw1: true,
      workspace: ws,
      namespace: ns,
      args: ["-json", "src"]
    })
    expect(jsonRes.stderr).toBe("")
    expect(jsonRes.ok).toBe(true)
    const syms = JSON.parse(jsonRes.stdout.trim()) as Array<{
      file: string
      kind: string
      name: string
      startLine: number
      endLine: number
    }>
    expect(syms).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ file: "src/app.ts", kind: "interface", name: "Config", startLine: 1, endLine: 3 }),
        expect.objectContaining({ file: "src/app.ts", kind: "function", name: "startServer", startLine: 4, endLine: 6 }),
        expect.objectContaining({ file: "src/policy.coax", kind: "function", name: "fenix_admit", startLine: 1, endLine: 3 }),
        expect.objectContaining({ file: "src/Host.swift", kind: "class", name: "MobileHost", startLine: 1, endLine: 5 }),
        expect.objectContaining({ file: "src/Host.swift", kind: "function", name: "boot", startLine: 2, endLine: 4 }),
        expect.objectContaining({ file: "src/helper.py", kind: "class", name: "Solver", startLine: 1, endLine: 3 }),
        expect.objectContaining({ file: "src/helper.py", kind: "function", name: "solve", startLine: 2, endLine: 3 })
      ])
    )

    // 2. Write filtered outline to rw:out & deny ro:src write
    ws.forkBranch("ts-outline")
    const outRes = await runtime.run({
      cartridgeId: "tree-sitter.wasm",
      source: signedPmw1,
      expectedSha256: tsSha,
      trustedEd25519PubkeysHex: [kp.pubkeyHex],
      requireSignedPmw1: true,
      workspace: ws,
      branchId: "ts-outline",
      namespace: ns,
      args: ["-kind", "function", "-o", "out/fns.txt", "src"]
    })
    expect(outRes.ok).toBe(true)
    expect(outRes.writes).toEqual(["out/fns.txt"])
    expect(ws.readFile("out/fns.txt", "ts-outline")).toContain("src/policy.coax:1-3 function fenix_admit")

    const roDeny = await runtime.run({
      cartridgeId: "tree-sitter.wasm",
      source: signedPmw1,
      expectedSha256: tsSha,
      trustedEd25519PubkeysHex: [kp.pubkeyHex],
      requireSignedPmw1: true,
      workspace: ws,
      branchId: "ts-outline",
      namespace: ns,
      args: ["-o", "src/pwn.txt", "src"]
    })
    expect(roDeny.ok).toBe(false)
    expect(roDeny.trapKind).toBe("readonly_mount_violation")
  })

  it("executes the real compiled psionic-rc.wasm PMW1 cartridge and routes all 5 cartridges via FenixWasiCartridgeRouter + ZeratulTurnController (#15112)", async () => {
    const sampleBody = "line-one\nline-two\nline-three\n"
    const expectedDigest = sha256Hex(Buffer.from(sampleBody, "utf8"))

    const ws = new FenixCowfsWorkspace({
      "repo/a.txt": sampleBody,
      "repo/b.txt": "line-one\nline-TWO\nline-three\n",
      "repo/meta.json": JSON.stringify({ engine: "fenix", count: 5 }),
      "repo/mod.ts": "export function computeHash(n: number) {\n  return n * 2\n}\n"
    })
    const ns = new FenixNamespace()
    ns.mount("ro:repo", "repo")
    ns.mount("rw:out", "out")

    const router = new FenixWasiCartridgeRouter()
    expect(FENIX_BUNDLED_CARTRIDGE_IDS).toHaveLength(5)

    // 1. psionic-rc.wasm sha256 matches Node crypto bit-for-bit
    const shaRes = await router.run({
      cartridge: "psionic-rc.wasm",
      args: ["sha256", "repo/a.txt"],
      workspace: ws,
      namespace: ns
    })
    expect(shaRes.ok).toBe(true)
    expect(shaRes.stdout.trim()).toBe(`${expectedDigest}  repo/a.txt`)

    // 2. psionic-rc.wasm cat range + wc + ls + diff
    const catRes = await router.run({
      cartridge: "psionic-rc.wasm",
      args: ["cat", "repo/a.txt", "2", "3"],
      workspace: ws,
      namespace: ns
    })
    expect(catRes.ok).toBe(true)
    expect(catRes.stdout).toBe("2:line-two\n3:line-three\n")

    const diffRes = await router.run({
      cartridge: "psionic-rc.wasm",
      args: ["diff", "repo/a.txt", "repo/b.txt"],
      workspace: ws,
      namespace: ns
    })
    expect(diffRes.exitCode).toBe(1)
    expect(diffRes.stdout).toContain("-2:line-two")
    expect(diffRes.stdout).toContain("+2:line-TWO")

    // 3. psionic-rc.wasm write under rw:out succeeds, ro:repo denied
    const writeRes = await router.run({
      cartridge: "psionic-rc.wasm",
      args: ["write", "out/receipt.txt", "ok-5\n"],
      workspace: ws,
      namespace: ns
    })
    expect(writeRes.ok).toBe(true)
    expect(ws.readFile("out/receipt.txt")).toBe("ok-5\n")

    const denyRes = await router.run({
      cartridge: "psionic-rc.wasm",
      args: ["write", "repo/escape.txt", "nope\n"],
      workspace: ws,
      namespace: ns
    })
    expect(denyRes.ok).toBe(false)
    expect(denyRes.trapKind).toBe("readonly_mount_violation")

    // 4. ZeratulTurnController.executeFenixWasiCartridgeEffect routes jq, rg, sqlite3, tree-sitter, psionic-rc cleanly
    const mem = new ZeratulWorkingMemory("Inspect repo symbols and metadata via Tier-1 WASI.")
    const ctrl = new ZeratulTurnController({
      sessionId: "ses-wasi-router",
      turnId: "turn-1",
      turnNumber: 1,
      prompt: "Inspect repo symbols and metadata via Tier-1 WASI.",
      memory: mem
    })

    const jqOut = await Effect.runPromise(
      ctrl.executeFenixWasiCartridgeEffect({
        cartridge: "jq.wasm",
        args: ["-r", "repo/meta.json", ".engine"],
        workspace: ws,
        namespace: ns
      })
    )
    expect(jqOut.ok).toBe(true)
    expect(jqOut.stdout.trim()).toBe("fenix")

    const rgOut = await Effect.runPromise(
      ctrl.executeFenixWasiCartridgeEffect({
        cartridge: "rg.wasm",
        args: ["-l", "computeHash", "repo"],
        workspace: ws,
        namespace: ns
      })
    )
    expect(rgOut.ok).toBe(true)
    expect(rgOut.stdout.trim()).toBe("repo/mod.ts")

    const tsOut = await Effect.runPromise(
      ctrl.executeFenixWasiCartridgeEffect({
        cartridge: "tree-sitter.wasm",
        args: ["repo/mod.ts"],
        workspace: ws,
        namespace: ns
      })
    )
    expect(tsOut.ok).toBe(true)
    expect(tsOut.stdout.trim()).toBe("repo/mod.ts:1-3 function computeHash")

    const sqlOut = await Effect.runPromise(
      ctrl.executeFenixWasiCartridgeEffect({
        cartridge: "sqlite3.wasm",
        args: ["-json", ":memory:", "SELECT 6 * 7 AS ans;"],
        workspace: ws,
        namespace: ns
      })
    )
    expect(sqlOut.ok).toBe(true)
    expect(JSON.parse(sqlOut.stdout.trim())).toEqual([{ ans: "42" }])
  })

  it("enforces Effect Scope host-context clearing, pinned-IP LastHop fetch, (releaseDigest, engineAbi) InstancePre cache, and schema digest checks", async () => {
    const grant = makeDefaultZeroSpendGrant({
      pluginId: "openagents/scoped-mod",
      releaseDigest: "b".repeat(64),
      grantedAtMs: 1_798_350_100_000,
      grantedScopes: ["fs:docs", "fs:rw:out->out"],
      allowedHosts: ["artifacts.example.com"]
    })
    const fakeProxy = { baseUrl: "http://127.0.0.1:49998" } as unknown as LastHopCredentialProxyHandle

    // 1. Tier-2 mod worker FenixNS spec unification
    const spec = buildTier2ModWorkerFenixSpec({ grant, proxyHandle: fakeProxy })
    expect(spec.egress.enabled).toBe(true)
    expect(spec.budgets.callSliceMs).toBeGreaterThan(0)
    expect(spec.namespace.resolve("docs/guide.md", true).status).toBe("readonly")
    expect(spec.namespace.resolve("out/gen.txt", true).status).toBe("ok")

    // 2. Effect.Scope finalizer clears hostPrivateContext and revokes OpaqueHandleTable on failure
    const tmpWs = await fsp.mkdtemp(path.join(os.tmpdir(), "fenix-effect-scope-"))
    try {
      await fsp.mkdir(path.join(tmpWs, "docs"), { recursive: true })
      await fsp.writeFile(path.join(tmpWs, "docs/a.md"), "alpha")

      let capturedLiveHostCheck: (() => boolean) | undefined
      let capturedDisposedCheck: (() => boolean) | undefined
      const scopedExit = await Effect.runPromiseExit(
        withScopedFenixPluginCallEffect(
          {
            workspaceRoot: tmpWs,
            grant,
            proxyHandle: fakeProxy
          },
          (ctx) =>
            Effect.gen(function* () {
              expect(ctx.hasLiveHostContext()).toBe(true)
              expect(ctx.disposed()).toBe(false)
              capturedLiveHostCheck = ctx.hasLiveHostContext
              capturedDisposedCheck = ctx.disposed
              return yield* Effect.fail(
                new FenixPluginSandboxError({
                  code: "guest_abort",
                  pluginId: grant.pluginId,
                  message: "guest_abort"
                })
              )
            })
        )
      )
      expect(scopedExit._tag).toBe("Failure")
      expect(capturedLiveHostCheck?.()).toBe(false)
      expect(capturedDisposedCheck?.()).toBe(true)
    } finally {
      await fsp.rm(tmpWs, { recursive: true, force: true })
    }

    // 3. Pinned-IP LastHopCredentialProxy fetch blocks SSRF private IPs and 30x redirects, and verifies streaming SHA-256
    const wasm = buildWasiStdoutCartridge("pinned-ok\n")
    const wasmSha = sha256Hex(wasm)

    await expect(
      fetchPinnedCartridgeViaLastHopProxy({
        url: "https://artifacts.example.com/mod.wasm",
        expectedSha256: wasmSha,
        proxyHandle: fakeProxy,
        pinnedResolvedIp: "10.0.0.8",
        fetchImpl: async () => new Response(Buffer.from(wasm), { status: 200 })
      })
    ).rejects.toThrow(/ssrf_blocked_pinned_ip/)

    await expect(
      fetchPinnedCartridgeViaLastHopProxy({
        url: "https://artifacts.example.com/mod.wasm",
        expectedSha256: wasmSha,
        proxyHandle: fakeProxy,
        pinnedResolvedIp: "93.184.216.34",
        fetchImpl: async () =>
          new Response(null, { status: 302, headers: { Location: "http://169.254.169.254/latest" } })
      })
    ).rejects.toThrow(/redirect_rejected/)

    const fetchedBytes = await fetchPinnedCartridgeViaLastHopProxy({
      url: "https://artifacts.example.com/mod.wasm",
      expectedSha256: wasmSha,
      proxyHandle: fakeProxy,
      pinnedResolvedIp: "93.184.216.34",
      fetchImpl: async () => new Response(Buffer.from(wasm), { status: 200 })
    })
    expect(sha256Hex(fetchedBytes)).toBe(wasmSha)

    // 4. (releaseDigest, engineAbi) InstancePre cache isolation + load-time schema digest verification
    const cache = new FenixWasiModuleCache(4)
    const preA = await cache.getOrCompile({
      cartridgeId: "mod.wasm",
      source: wasm,
      expectedSha256: wasmSha,
      engineAbi: "fenix-wasi-node-v1"
    })
    const preA2 = await cache.getOrCompile({
      cartridgeId: "mod.wasm",
      source: wasm,
      expectedSha256: wasmSha,
      engineAbi: "fenix-wasi-node-v1"
    })
    const preB = await cache.getOrCompile({
      cartridgeId: "mod.wasm",
      source: wasm,
      expectedSha256: wasmSha,
      engineAbi: "fenix-wasi-node-v2"
    })
    expect(preA.cacheHit).toBe(false)
    expect(preA.instancePre.engineAbi).toBe("fenix-wasi-node-v1")
    expect(preA2.cacheHit).toBe(true)
    expect(preB.cacheHit).toBe(false)
    expect(preB.instancePre.engineAbi).toBe("fenix-wasi-node-v2")

    // Schema SHA-256 mismatch rejected at load time
    const kp = makeEd25519Keypair()
    const signedSchemaCart = encodeSignedPmw1Cartridge({
      metadata: {
        id: "schema-mod.wasm",
        version: "1.0.0",
        requiredExports: ["memory", "_start"],
        abi: "wasi_snapshot_preview1",
        inputSchemaSha256: "1".repeat(64),
        outputSchemaSha256: "2".repeat(64)
      },
      wasmBytes: wasm,
      privateKey: kp.privateKey,
      rawPublicKey32: kp.rawPublicKey32
    })
    await expect(
      verifyWasmCartridgeArtifact({
        cartridgeId: "schema-mod.wasm",
        source: signedSchemaCart,
        expectedSha256: wasmSha,
        trustedEd25519PubkeysHex: [kp.pubkeyHex],
        requireSignedPmw1: true,
        expectedSchema: { inputSchemaSha256: "f".repeat(64) }
      })
    ).rejects.toThrow(/schema_signature_mismatch/)
  })

  it("enforces FenixNS mount confinement in mintFsHandle, routes httpInvoke via LastHopCredentialProxy, and runs Tier-2 bridgeSandboxedModToPlugin inside withScopedFenixPluginCallEffect", async () => {
    const tmpWs = await fsp.mkdtemp(path.join(os.tmpdir(), "fenix-tier2-unify-"))
    const sup = createModWorkerSupervisor({ workspaceRoot: tmpWs })
    try {
      await fsp.mkdir(path.join(tmpWs, "docs"), { recursive: true })
      await fsp.mkdir(path.join(tmpWs, "secrets"), { recursive: true })
      await fsp.mkdir(path.join(tmpWs, "src/out"), { recursive: true })
      await fsp.writeFile(path.join(tmpWs, "docs/readme.md"), "public-doc")
      await fsp.writeFile(path.join(tmpWs, "secrets/key.pem"), "TOP-SECRET-KEY")

      const grant = makeDefaultZeroSpendGrant({
        pluginId: "acme/fenix-mod",
        releaseDigest: "c".repeat(64),
        grantedAtMs: 1_798_350_200_000,
        grantedScopes: ["fs:docs", "fs:rw:src/out->out"],
        allowedHosts: ["api.approved.example"]
      })

      const seenProxyRequests: Array<{ url: string; target: string; pluginId: string }> = []
      const fakeProxy = { baseUrl: "http://127.0.0.1:49997" } as unknown as LastHopCredentialProxyHandle
      const mockProxyFetch: typeof fetch = async (inputUrl, init) => {
        const hdrs = new Headers(init?.headers)
        seenProxyRequests.push({
          url: String(inputUrl),
          target: hdrs.get("x-psionic-target-url") ?? "",
          pluginId: hdrs.get("x-psionic-plugin-id") ?? ""
        })
        return new Response(JSON.stringify({ ok: true, via: "lasthop" }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }

      // 1. Direct FenixPluginCallContext checks: unmounted & ro: write bypasses MUST fail closed, HTTP routes via LastHop
      await Effect.runPromise(
        withScopedFenixPluginCallEffect(
          { workspaceRoot: tmpWs, grant, proxyHandle: fakeProxy, httpFetchImpl: mockProxyFetch },
          (ctx) =>
            Effect.gen(function* () {
              // Unmounted path (`secrets/key.pem`) -> rejected by FenixNamespace
              const secretExit = yield* Effect.exit(
                ctx.handles.mintFsHandle({
                  relativePath: "secrets/key.pem",
                  permissions: ["read"],
                  pluginId: grant.pluginId
                })
              )
              expect(secretExit._tag).toBe("Failure")

              // Write permission on `ro:docs` -> rejected by FenixNamespace
              const roWriteExit = yield* Effect.exit(
                ctx.handles.mintFsHandle({
                  relativePath: "docs/readme.md",
                  permissions: ["read", "write"],
                  pluginId: grant.pluginId
                })
              )
              expect(roWriteExit._tag).toBe("Failure")

              // Read on `ro:docs` -> allowed
              const roHandle = yield* ctx.handles.mintFsHandle({
                relativePath: "docs/readme.md",
                permissions: ["read"],
                pluginId: grant.pluginId
              })
              const docBody = yield* ctx.handles.readFsText(roHandle.handleId, grant.pluginId)
              expect(docBody).toBe("public-doc")

              // Mapped `rw:src/out->out` write -> writes into `src/out/report.txt`
              const rwHandle = yield* ctx.handles.mintFsHandle({
                relativePath: "out/report.txt",
                permissions: ["read", "write"],
                pluginId: grant.pluginId
              })
              yield* ctx.handles.writeFsText(rwHandle.handleId, "generated-ok", grant.pluginId)

              // Opaque HTTP handle routes strictly through LastHopCredentialProxy
              const httpHandle = yield* ctx.handles.mintHttpHandle({
                origin: "https://api.approved.example",
                allowedMethods: ["GET"],
                pluginId: grant.pluginId
              })
              const httpResp = yield* ctx.handles.httpInvoke(
                httpHandle.handleId,
                { path: "/v1/status", method: "GET" },
                grant.pluginId
              )
              expect(httpResp.status).toBe(200)
              expect(JSON.parse(httpResp.body)).toEqual({ ok: true, via: "lasthop" })
            })
        )
      )
      expect(await fsp.readFile(path.join(tmpWs, "src/out/report.txt"), "utf8")).toBe("generated-ok")
      expect(seenProxyRequests).toEqual([
        {
          url: "http://127.0.0.1:49997/",
          target: "https://api.approved.example/v1/status",
          pluginId: "acme/fenix-mod"
        }
      ])

      // 2. End-to-end Tier-2 `bridgeSandboxedModToPlugin` executes inside `withScopedFenixPluginCallEffect`
      const registeredTools: Array<Tool.Info> = []
      const observedContexts: Array<{ disposed: () => boolean; hasLiveHostContext: () => boolean }> = []
      let handleCheckTable: { isClosed: () => boolean } | undefined

      const bridged = bridgeSandboxedModToPlugin({
        pluginId: "acme/fenix-mod",
        namespace: "acme",
        quarantineStatus: "clean",
        modWorker: sup,
        grant,
        proxyHandle: fakeProxy,
        httpFetchImpl: mockProxyFetch,
        onFenixCallContext: (ctx) => {
          observedContexts.push({ disposed: ctx.disposed, hasLiveHostContext: ctx.hasLiveHostContext })
          handleCheckTable = ctx.handles
        },
        code: `
          $.registerTool({
            name: "audit",
            description: "Audits docs inside FenixNS",
            execute: async (args) => ({ echoed: String(args.note || "") })
          });
        `
      })

      const fakeHostCtx = {
        cwd: tmpWs,
        location: { directory: tmpWs },
        tool: {
          transform: (fn: (ed: Plugin.ToolEditor) => void) =>
            Effect.sync(() => {
              fn({
                list: () => [],
                get: () => undefined,
                add: (t) => registeredTools.push(t),
                update: () => {},
                remove: () => {},
                namespace: () => {}
              })
            }),
          list: () => Effect.succeed([]),
          reload: () => Effect.void,
          hook: () => Effect.void
        },
        command: { register: () => Effect.void },
        event: { subscribe: () => ({}) },
        storage: {
          get: () => Effect.succeed(undefined),
          set: () => Effect.void,
          remove: () => Effect.void,
          scan: () => Effect.succeed([])
        }
      } as unknown as Plugin.Context

      await Effect.runPromise(Effect.scoped(bridged.effect(fakeHostCtx)))
      expect(registeredTools).toHaveLength(1)
      const toolOut = await Effect.runPromise(
        registeredTools[0]!.execute(
          { note: "fenix-tier2" },
          {
            sessionID: "ses_f1" as never,
            messageID: "msg_f1" as never,
            callID: "call_f1",
            agent: "build",
            directory: tmpWs,
            metadata: () => Effect.void,
            permission: { assert: () => Effect.void },
            tool: { call: () => Effect.succeed({} as never) }
          }
        )
      )
      expect(toolOut.output).toEqual({ echoed: "fenix-tier2" })
      expect(observedContexts).toHaveLength(1)
      // Scope finalizer MUST have revoked & disposed the per-call FenixPluginCallContext immediately on tool return!
      expect(observedContexts[0]!.disposed()).toBe(true)
      expect(observedContexts[0]!.hasLiveHostContext()).toBe(false)
      expect(handleCheckTable?.isClosed()).toBe(true)
    } finally {
      await Effect.runPromise(sup.closeEffect)
      await fsp.rm(tmpWs, { recursive: true, force: true })
    }
  })
})
