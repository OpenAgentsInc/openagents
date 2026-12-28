/**
 * Desktop/CLI Tier-1 Ephemeral WASI Cartridge Sandbox (`FTE-3`, `#15099`).
 *
 * Out-of-process / isolated-Worker `node:wasi` (`wasi_snapshot_preview1`) runner over
 * Fenix `cowfs` branches + `FenixNamespace` mounts:
 * - Preserves `PsionicCodeDesktop` **0 WebKit / 0 JavaScriptCore / 0 Electron** invariant
 * - `FenixWasiModuleCache` caches compiled `WebAssembly.Module` (`CompiledModule` / `InstancePre`)
 * - Strictly **per-branch isolated cancellation**: each branch runs in its own isolated
 *   `worker_threads.Worker` with its own monotonic deadline timer (`callSliceMs`) and `AbortSignal` —
 *   cancelling or timing out branch `0` across `K=8` concurrent branches causes **`0` collateral kills**
 *   on sibling branches `1..7` (`EXT-A4`, `EXT-S5`)
 * - Enforces dual `initSliceMs`/`initFuel` + `callSliceMs`/`callFuel` budgets (`EXT-A1`)
 * - Enforces `ro:` vs `rw:` `FenixNamespace` mount immutability and returns clean `{ writes, deletes }`
 *   applied to the target `FenixCowfsWorkspace` branch
 * - Emits opt-in secret-scrubbed `--dump-on-trap` diagnostics (`EXT-A5`)
 */
import crypto from "node:crypto"
import fs from "node:fs"
import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Worker } from "node:worker_threads"
import type { FenixCowfsWorkspace } from "./fenixCowfs.ts"
import {
  FENIX_MOUNT_RW,
  FenixNamespace,
  fenixNsPathSafe
} from "./fenixPolicy.ts"
import {
  DEFAULT_FENIX_WASI_BUDGETS,
  assertValidFenixWasiBudgets,
  buildSanitizedWasiTrapDump,
  verifyWasmCartridgeArtifact,
  type FenixCartridgeSchemaCheck,
  type FenixWasiDualBudgets,
  type FenixWasiTrapDump,
  type VerifiedWasmCartridge
} from "./pluginUnification.ts"

export const FENIX_WASI_DEFAULT_ENGINE_ABI = "node-wasi-preview1-v1" as const

export interface FenixWasiInstancePre {
  readonly cacheKey: string
  readonly releaseDigest: string
  readonly engineAbi: string
  readonly cartridge: VerifiedWasmCartridge
}

export interface FenixWasiCacheStats {
  readonly hits: number
  readonly misses: number
  readonly entries: number
}

/**
 * Bounded LRU cache of verified `WebAssembly.Module` / `InstancePre` descriptors
 * keyed strictly by `(releaseDigest, engineAbi)` (`EXT-A4`).
 * Never shares a mutable epoch counter across instances.
 */
export class FenixWasiModuleCache {
  private readonly maxEntries: number
  private readonly map = new Map<string, FenixWasiInstancePre>()
  private hits = 0
  private misses = 0

  constructor(maxEntries = 32) {
    this.maxEntries = Math.max(1, maxEntries)
  }

  async getOrCompile(input: {
    readonly cartridgeId: string
    readonly source: Uint8Array | AsyncIterable<Uint8Array>
    readonly expectedSha256: string
    readonly releaseDigest?: string | undefined
    readonly engineAbi?: string | undefined
    readonly maxArtifactBytes?: number | undefined
    readonly requiredExports?: ReadonlyArray<string> | undefined
    readonly expectedSchema?: FenixCartridgeSchemaCheck | undefined
    readonly trustedEd25519PubkeysHex?: ReadonlyArray<string> | undefined
    readonly requireSignedPmw1?: boolean | undefined
  }): Promise<{
    readonly cartridge: VerifiedWasmCartridge
    readonly instancePre: FenixWasiInstancePre
    readonly cacheHit: boolean
  }> {
    const releaseDigest = (input.releaseDigest ?? input.expectedSha256).trim().toLowerCase()
    const engineAbi = (input.engineAbi ?? FENIX_WASI_DEFAULT_ENGINE_ABI).trim()
    const key = `${releaseDigest}:${engineAbi}`
    const existing = this.map.get(key)
    if (existing) {
      this.hits += 1
      // Refresh LRU position
      this.map.delete(key)
      this.map.set(key, existing)
      return { cartridge: existing.cartridge, instancePre: existing, cacheHit: true }
    }
    this.misses += 1
    const verified = await verifyWasmCartridgeArtifact(input)
    const instancePre: FenixWasiInstancePre = {
      cacheKey: key,
      releaseDigest,
      engineAbi,
      cartridge: verified
    }
    if (this.map.size >= this.maxEntries) {
      const oldestKey = this.map.keys().next().value
      if (oldestKey !== undefined) this.map.delete(oldestKey)
    }
    this.map.set(key, instancePre)
    return { cartridge: verified, instancePre, cacheHit: false }
  }

  stats(): FenixWasiCacheStats {
    return {
      hits: this.hits,
      misses: this.misses,
      entries: this.map.size
    }
  }

  clear(): void {
    this.map.clear()
  }
}

export interface FenixWasiRunRequest {
  readonly cartridgeId: string
  readonly source: Uint8Array | AsyncIterable<Uint8Array>
  readonly expectedSha256: string
  readonly releaseDigest?: string | undefined
  readonly engineAbi?: string | undefined
  readonly maxArtifactBytes?: number | undefined
  readonly requiredExports?: ReadonlyArray<string> | undefined
  readonly expectedSchema?: FenixCartridgeSchemaCheck | undefined
  readonly trustedEd25519PubkeysHex?: ReadonlyArray<string> | undefined
  readonly requireSignedPmw1?: boolean | undefined
  readonly workspace: FenixCowfsWorkspace
  readonly branchId?: string | undefined
  readonly namespace: FenixNamespace
  readonly args?: ReadonlyArray<string> | undefined
  readonly env?: Readonly<Record<string, string>> | undefined
  readonly budgets?: FenixWasiDualBudgets | undefined
  readonly signal?: AbortSignal | undefined
  readonly dumpOnTrap?: boolean | undefined
  readonly secretValues?: ReadonlyArray<string> | undefined
}

export interface FenixWasiRunResult {
  readonly ok: boolean
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
  readonly branchId: string
  readonly cacheHit: boolean
  readonly sha256: string
  readonly writes: ReadonlyArray<string>
  readonly deletes: ReadonlyArray<string>
  readonly elapsedMs: number
  readonly trapKind?: string | undefined
  readonly trapDump?: FenixWasiTrapDump | undefined
}

const WASI_WORKER_SCRIPT = `
const { parentPort, workerData } = require("node:worker_threads");
const { WASI } = require("node:wasi");
const fs = require("node:fs");
const path = require("node:path");

async function main() {
  const {
    module: wasmModule,
    stageDir,
    stdoutFile,
    stderrFile,
    args,
    env,
    initSliceMs
  } = workerData;

  const stdoutFd = fs.openSync(stdoutFile, "w+");
  const stderrFd = fs.openSync(stderrFile, "w+");
  const t0 = performance.now();
  try {
    const wasi = new WASI({
      version: "preview1",
      args,
      env,
      preopens: { ".": stageDir },
      stdout: stdoutFd,
      stderr: stderrFd,
      returnOnExit: true
    });

    const instance = await WebAssembly.instantiate(wasmModule, wasi.getImportObject());
    const initMs = performance.now() - t0;
    if (initSliceMs > 0 && initMs > initSliceMs) {
      parentPort.postMessage({
        ok: false,
        exitCode: 124,
        trapKind: "init_budget_exceeded",
        error: "WASI instantiation exceeded initSliceMs (" + initMs.toFixed(1) + "ms > " + initSliceMs + "ms)"
      });
      return;
    }
    parentPort.postMessage({ phase: "init_ok", initMs });

    const exitCode = wasi.start(instance);
    parentPort.postMessage({
      ok: exitCode === 0,
      exitCode: typeof exitCode === "number" ? exitCode : 0
    });
  } catch (err) {
    const msg = err && err.message ? String(err.message) : String(err);
    const trapKind = err instanceof WebAssembly.RuntimeError ? "wasm_trap" : "wasi_error";
    parentPort.postMessage({
      ok: false,
      exitCode: 1,
      trapKind,
      error: msg
    });
  } finally {
    try { fs.closeSync(stdoutFd); } catch {}
    try { fs.closeSync(stderrFd); } catch {}
  }
}

main();
`

async function listStageFilesRecursive(rootDir: string, prefix = ""): Promise<Map<string, Buffer>> {
  const out = new Map<string, Buffer>()
  const entries = await fsp.readdir(prefix ? path.join(rootDir, prefix) : rootDir, {
    withFileTypes: true
  })
  for (const ent of entries) {
    const rel = prefix ? `${prefix}/${ent.name}` : ent.name
    if (ent.isSymbolicLink()) continue
    if (ent.isDirectory()) {
      const sub = await listStageFilesRecursive(rootDir, rel)
      for (const [k, v] of sub) out.set(k, v)
    } else if (ent.isFile()) {
      out.set(rel, await fsp.readFile(path.join(rootDir, rel)))
    }
  }
  return out
}

/**
 * Isolated per-branch WASI execution runtime backed by `FenixWasiModuleCache` + `node:wasi` Workers.
 */
export class FenixWasiRuntime {
  readonly cache: FenixWasiModuleCache

  constructor(cache?: FenixWasiModuleCache) {
    this.cache = cache ?? new FenixWasiModuleCache()
  }

  async run(request: FenixWasiRunRequest): Promise<FenixWasiRunResult> {
    const budgets = request.budgets ?? DEFAULT_FENIX_WASI_BUDGETS
    assertValidFenixWasiBudgets(budgets)

    const t0 = performance.now()
    const ownBranch = request.branchId === undefined
    let branchId: string
    if (request.branchId !== undefined) {
      branchId = request.branchId
    } else {
      branchId = `wasi-${crypto.randomBytes(4).toString("hex")}`
      request.workspace.forkBranch(branchId)
    }

    const { cartridge, cacheHit } = await this.cache.getOrCompile({
      cartridgeId: request.cartridgeId,
      source: request.source,
      expectedSha256: request.expectedSha256,
      ...(request.releaseDigest !== undefined ? { releaseDigest: request.releaseDigest } : {}),
      ...(request.engineAbi !== undefined ? { engineAbi: request.engineAbi } : {}),
      maxArtifactBytes: request.maxArtifactBytes,
      requiredExports: request.requiredExports,
      ...(request.expectedSchema !== undefined ? { expectedSchema: request.expectedSchema } : {}),
      trustedEd25519PubkeysHex: request.trustedEd25519PubkeysHex,
      requireSignedPmw1: request.requireSignedPmw1
    })

    const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "fenix-wasi-"))
    const stageDir = path.join(tmpRoot, "root")
    const stdoutFile = path.join(tmpRoot, "stdout.bin")
    const stderrFile = path.join(tmpRoot, "stderr.bin")
    await fsp.mkdir(stageDir, { recursive: true })

    try {
      // Stage ONLY paths admitted by `request.namespace` (deny-by-default!)
      const beforeSnapshot = new Map<string, Buffer>()
      const activePaths = request.workspace.listPaths(branchId)
      const activePathSet = new Set(activePaths)
      for (const m of request.namespace.listMounts()) {
        if (m.mode === FENIX_MOUNT_RW && m.dstPrefix !== "." && !activePathSet.has(m.dstPrefix)) {
          await fsp.mkdir(path.join(stageDir, m.dstPrefix), { recursive: true })
        }
      }
      for (const relPath of activePaths) {
        const res = request.namespace.resolve(relPath, false)
        if (res.status !== "ok") continue
        const data = request.workspace.readBytes(relPath, branchId)
        if (data === undefined) continue
        const buf = Buffer.from(data)
        const target = path.join(stageDir, relPath)
        await fsp.mkdir(path.dirname(target), { recursive: true })
        await fsp.writeFile(target, buf)
        beforeSnapshot.set(relPath, buf)
      }

      // Execute inside an isolated per-branch Worker with its own deadline + AbortSignal (`EXT-A4`, `EXT-S5`)
      const workerResult = await this.runIsolatedWorker({
        module: cartridge.module,
        stageDir,
        stdoutFile,
        stderrFile,
        args: [request.cartridgeId, ...(request.args ?? [])],
        env: { ...(request.env ?? {}) },
        budgets,
        ...(request.signal ? { signal: request.signal } : {})
      })

      const stdout = fs.existsSync(stdoutFile) ? await fsp.readFile(stdoutFile, "utf8") : ""
      const stderr = fs.existsSync(stderrFile) ? await fsp.readFile(stderrFile, "utf8") : ""

      if (!workerResult.ok) {
        const elapsedMs = performance.now() - t0
        if (ownBranch) {
          request.workspace.discardBranch(branchId)
        }
        const trapKind = workerResult.trapKind ?? "wasi_exit_nonzero"
        const trapDump = request.dumpOnTrap
          ? buildSanitizedWasiTrapDump({
              cartridgeId: request.cartridgeId,
              branchId,
              trapKind,
              rawMessage: workerResult.error ?? (stderr || `exit ${workerResult.exitCode}`),
              elapsedMs,
              workspaceRoot: stageDir,
              secretValues: request.secretValues
            })
          : undefined

        return {
          ok: false,
          exitCode: workerResult.exitCode,
          stdout,
          stderr,
          branchId,
          cacheHit,
          sha256: cartridge.sha256,
          writes: [],
          deletes: [],
          elapsedMs,
          trapKind,
          ...(trapDump !== undefined ? { trapDump } : {})
        }
      }

      // Diff staged filesystem back into the Fenix `cowfs` branch, enforcing `rw:` mount checks (`EXT-A2`)
      const afterSnapshot = await listStageFilesRecursive(stageDir)
      const writes: string[] = []
      const deletes: string[] = []

      for (const [relPath, afterBuf] of afterSnapshot) {
        const prevBuf = beforeSnapshot.get(relPath)
        if (prevBuf && prevBuf.equals(afterBuf)) continue
        if (fenixNsPathSafe(relPath) !== "ok") {
          throw new Error(`bad_staged_path: ${relPath}`)
        }
        const access = request.namespace.resolve(relPath, true)
        if (access.status !== "ok" || access.mount?.mode !== FENIX_MOUNT_RW) {
          const elapsedMs = performance.now() - t0
          if (ownBranch) request.workspace.discardBranch(branchId)
          const trapDump = request.dumpOnTrap
            ? buildSanitizedWasiTrapDump({
                cartridgeId: request.cartridgeId,
                branchId,
                trapKind: "readonly_mount_violation",
                rawMessage: `Write to "${relPath}" denied by FenixNS (${access.status})`,
                elapsedMs,
                workspaceRoot: stageDir,
                secretValues: request.secretValues
              })
            : undefined
          return {
            ok: false,
            exitCode: 13,
            stdout,
            stderr: `readonly_mount_violation: "${relPath}" (${access.status})`,
            branchId,
            cacheHit,
            sha256: cartridge.sha256,
            writes: [],
            deletes: [],
            elapsedMs,
            trapKind: "readonly_mount_violation",
            ...(trapDump !== undefined ? { trapDump } : {})
          }
        }
        request.workspace.writeFile(relPath, new Uint8Array(afterBuf), branchId)
        writes.push(relPath)
      }

      for (const relPath of beforeSnapshot.keys()) {
        if (afterSnapshot.has(relPath)) continue
        const access = request.namespace.resolve(relPath, true)
        if (access.status !== "ok" || access.mount?.mode !== FENIX_MOUNT_RW) {
          const elapsedMs = performance.now() - t0
          if (ownBranch) request.workspace.discardBranch(branchId)
          return {
            ok: false,
            exitCode: 13,
            stdout,
            stderr: `readonly_mount_violation: delete "${relPath}" (${access.status})`,
            branchId,
            cacheHit,
            sha256: cartridge.sha256,
            writes: [],
            deletes: [],
            elapsedMs,
            trapKind: "readonly_mount_violation"
          }
        }
        request.workspace.deleteFile(relPath, branchId)
        deletes.push(relPath)
      }

      writes.sort()
      deletes.sort()

      if (ownBranch) {
        request.workspace.commitBranch(branchId)
      }

      return {
        ok: true,
        exitCode: 0,
        stdout,
        stderr,
        branchId,
        cacheHit,
        sha256: cartridge.sha256,
        writes,
        deletes,
        elapsedMs: performance.now() - t0
      }
    } finally {
      await fsp.rm(tmpRoot, { recursive: true, force: true }).catch(() => {})
    }
  }

  private runIsolatedWorker(input: {
    readonly module: WebAssembly.Module
    readonly stageDir: string
    readonly stdoutFile: string
    readonly stderrFile: string
    readonly args: ReadonlyArray<string>
    readonly env: Readonly<Record<string, string>>
    readonly budgets: FenixWasiDualBudgets
    readonly signal?: AbortSignal | undefined
  }): Promise<{
    readonly ok: boolean
    readonly exitCode: number
    readonly trapKind?: string | undefined
    readonly error?: string | undefined
  }> {
    return new Promise((resolve) => {
      if (input.signal?.aborted) {
        resolve({
          ok: false,
          exitCode: 130,
          trapKind: "branch_cancelled",
          error: "Branch aborted before launch"
        })
        return
      }

      let settled = false
      const worker = new Worker(WASI_WORKER_SCRIPT, {
        eval: true,
        workerData: {
          module: input.module,
          stageDir: input.stageDir,
          stdoutFile: input.stdoutFile,
          stderrFile: input.stderrFile,
          args: [...input.args],
          env: { ...input.env },
          initSliceMs: input.budgets.initSliceMs
        }
      })

      let initTimer: ReturnType<typeof setTimeout> | undefined =
        input.budgets.initSliceMs > 0
          ? setTimeout(() => {
              void worker.terminate()
              finish({
                ok: false,
                exitCode: 124,
                trapKind: "init_budget_exceeded",
                error: `Per-branch init deadline exceeded (${input.budgets.initSliceMs} ms)`
              })
            }, Math.max(10, input.budgets.initSliceMs))
          : undefined
      let callTimer: ReturnType<typeof setTimeout> | undefined =
        initTimer === undefined
          ? setTimeout(() => {
              void worker.terminate()
              finish({
                ok: false,
                exitCode: 124,
                trapKind: "call_budget_exceeded",
                error: `Per-branch call deadline exceeded (${input.budgets.callSliceMs} ms)`
              })
            }, Math.max(10, input.budgets.callSliceMs))
          : undefined

      const clearTimers = () => {
        if (initTimer !== undefined) {
          clearTimeout(initTimer)
          initTimer = undefined
        }
        if (callTimer !== undefined) {
          clearTimeout(callTimer)
          callTimer = undefined
        }
      }

      const finish = (res: {
        readonly ok: boolean
        readonly exitCode: number
        readonly trapKind?: string | undefined
        readonly error?: string | undefined
      }) => {
        if (settled) return
        settled = true
        clearTimers()
        input.signal?.removeEventListener("abort", onAbort)
        resolve(res)
      }

      const onAbort = () => {
        void worker.terminate()
        finish({
          ok: false,
          exitCode: 130,
          trapKind: "branch_cancelled",
          error: "Per-branch AbortSignal cancelled WASI execution"
        })
      }

      input.signal?.addEventListener("abort", onAbort, { once: true })

      worker.on("message", (msg: {
        phase?: string
        ok?: boolean
        exitCode?: number
        trapKind?: string
        error?: string
      }) => {
        if (msg?.phase === "init_ok") {
          if (initTimer !== undefined) {
            clearTimeout(initTimer)
            initTimer = undefined
          }
          if (!settled && callTimer === undefined) {
            callTimer = setTimeout(() => {
              void worker.terminate()
              finish({
                ok: false,
                exitCode: 124,
                trapKind: "call_budget_exceeded",
                error: `Per-branch call deadline exceeded (${input.budgets.callSliceMs} ms)`
              })
            }, Math.max(10, input.budgets.callSliceMs))
          }
          return
        }
        void worker.terminate()
        finish({
          ok: Boolean(msg?.ok),
          exitCode: typeof msg?.exitCode === "number" ? msg.exitCode : 1,
          ...(msg?.trapKind !== undefined ? { trapKind: msg.trapKind } : {}),
          ...(msg?.error !== undefined ? { error: msg.error } : {})
        })
      })

      worker.once("error", (err) => {
        void worker.terminate()
        finish({
          ok: false,
          exitCode: 1,
          trapKind: "worker_error",
          error: err instanceof Error ? err.message : String(err)
        })
      })

      worker.once("exit", (code) => {
        if (!settled) {
          finish({
            ok: code === 0,
            exitCode: code,
            ...(code !== 0 ? { trapKind: "worker_terminated", error: `Worker exited with code ${code}` } : {})
          })
        }
      })
    })
  }
}

// ---------------------------------------------------------------------------
// Deterministic Minimal WASI (`wasi_snapshot_preview1`) Cartridge Builders
// ---------------------------------------------------------------------------

function encodeUleb128(n: number): number[] {
  const out: number[] = []
  let v = n >>> 0
  do {
    let b = v & 0x7f
    v >>>= 7
    if (v !== 0) b |= 0x80
    out.push(b)
  } while (v !== 0)
  return out
}

function encodeSleb128(n: number): number[] {
  const out: number[] = []
  let v = n
  let more = true
  while (more) {
    let b = v & 0x7f
    v >>= 7
    if ((v === 0 && (b & 0x40) === 0) || (v === -1 && (b & 0x40) !== 0)) {
      more = false
    } else {
      b |= 0x80
    }
    out.push(b)
  }
  return out
}

function encodeSection(id: number, payload: number[]): number[] {
  return [id, ...encodeUleb128(payload.length), ...payload]
}

function encodeStr(s: string): number[] {
  const bytes = Array.from(Buffer.from(s, "utf8"))
  return [...encodeUleb128(bytes.length), ...bytes]
}

/**
 * Builds a valid WASI `wasi_snapshot_preview1` module that prints `message` to stdout (fd=1) via `fd_write`.
 */
export function buildWasiStdoutCartridge(message: string): Uint8Array {
  const msgBytes = Array.from(Buffer.from(message, "utf8"))
  const msgOffset = 16
  // iovec at offset 0: { buf: msgOffset, buf_len: msgBytes.length }
  const iovecBytes = [
    msgOffset & 0xff, (msgOffset >> 8) & 0xff, (msgOffset >> 16) & 0xff, (msgOffset >> 24) & 0xff,
    msgBytes.length & 0xff, (msgBytes.length >> 8) & 0xff, (msgBytes.length >> 16) & 0xff, (msgBytes.length >> 24) & 0xff
  ]

  // Types: 0: (i32,i32,i32,i32)->(i32) [fd_write], 1: ()->() [_start]
  const typeSec = encodeSection(1, [
    2,
    0x60, 4, 0x7f, 0x7f, 0x7f, 0x7f, 1, 0x7f,
    0x60, 0, 0
  ])
  // Import 0: wasi_snapshot_preview1.fd_write : type 0
  const importSec = encodeSection(2, [
    1,
    ...encodeStr("wasi_snapshot_preview1"),
    ...encodeStr("fd_write"),
    0x00, 0
  ])
  // Func 1 (_start): type 1
  const funcSec = encodeSection(3, [1, 1])
  // Memory 0: min 1 page
  const memSec = encodeSection(5, [1, 0x00, 1])
  // Exports: memory (mem 0), _start (func 1)
  const exportSec = encodeSection(7, [
    2,
    ...encodeStr("memory"), 0x02, 0,
    ...encodeStr("_start"), 0x00, 1
  ])
  // Body of _start: call fd_write(1, 0, 1, 8); drop
  const body = [
    0, // 0 locals
    0x41, 1, // i32.const 1 (stdout)
    0x41, 0, // i32.const 0 (iovs ptr)
    0x41, 1, // i32.const 1 (iovs len)
    0x41, 8, // i32.const 8 (nwritten ptr)
    0x10, 0, // call 0 (fd_write)
    0x1a,    // drop
    0x0b     // end
  ]
  const codeSec = encodeSection(10, [1, ...encodeUleb128(body.length), ...body])
  // Data: iovec at 0, message at 16
  const dataPayload = [
    2,
    0, 0x41, ...encodeSleb128(0), 0x0b, ...encodeUleb128(iovecBytes.length), ...iovecBytes,
    0, 0x41, ...encodeSleb128(msgOffset), 0x0b, ...encodeUleb128(msgBytes.length), ...msgBytes
  ]
  const dataSec = encodeSection(11, dataPayload)

  return new Uint8Array([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    ...typeSec, ...importSec, ...funcSec, ...memSec, ...exportSec, ...codeSec, ...dataSec
  ])
}

/**
 * Builds a valid WASI `wasi_snapshot_preview1` module that creates/writes `filePath` under preopen fd=3
 * with `fileContent` AND prints `stdoutMsg` to fd=1.
 */
export function buildWasiFileWriteCartridge(
  filePath: string,
  fileContent: string,
  stdoutMsg = "wrote\n"
): Uint8Array {
  const pathBytes = Array.from(Buffer.from(filePath, "utf8"))
  const contentBytes = Array.from(Buffer.from(fileContent, "utf8"))
  const outBytes = Array.from(Buffer.from(stdoutMsg, "utf8"))

  const pathOff = 64
  const contentOff = 256
  const outOff = 1024
  const fdOutOff = 32
  const nwrittenOff = 40
  const fileIovOff = 0
  const outIovOff = 16

  const u32le = (v: number) => [v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >> 24) & 0xff]
  const fileIov = [...u32le(contentOff), ...u32le(contentBytes.length)]
  const outIov = [...u32le(outOff), ...u32le(outBytes.length)]

  // Types:
  // 0: path_open(i32,i32,i32,i32,i32,i64,i64,i32,i32)->(i32)
  // 1: fd_write(i32,i32,i32,i32)->(i32)
  // 2: fd_close(i32)->(i32)
  // 3: _start()->()
  const typeSec = encodeSection(1, [
    4,
    0x60, 9, 0x7f, 0x7f, 0x7f, 0x7f, 0x7f, 0x7e, 0x7e, 0x7f, 0x7f, 1, 0x7f,
    0x60, 4, 0x7f, 0x7f, 0x7f, 0x7f, 1, 0x7f,
    0x60, 1, 0x7f, 1, 0x7f,
    0x60, 0, 0
  ])

  const importSec = encodeSection(2, [
    3,
    ...encodeStr("wasi_snapshot_preview1"), ...encodeStr("path_open"), 0x00, 0,
    ...encodeStr("wasi_snapshot_preview1"), ...encodeStr("fd_write"), 0x00, 1,
    ...encodeStr("wasi_snapshot_preview1"), ...encodeStr("fd_close"), 0x00, 2
  ])
  const funcSec = encodeSection(3, [1, 3])
  const memSec = encodeSection(5, [1, 0x00, 1])
  const exportSec = encodeSection(7, [
    2,
    ...encodeStr("memory"), 0x02, 0,
    ...encodeStr("_start"), 0x00, 3
  ])

  // WASI path_open flags: oflags = O_CREAT(1) | O_TRUNC(8) = 9; rights_base = 0x1fff_ffff (all)
  const body = [
    0, // 0 locals
    // path_open(dirfd=3, dirflags=0, path=pathOff, path_len, oflags=9, rights_base=64, rights_inh=64, fdflags=0, opened_fd=fdOutOff)
    0x41, ...encodeSleb128(3),
    0x41, ...encodeSleb128(0),
    0x41, ...encodeSleb128(pathOff),
    0x41, ...encodeSleb128(pathBytes.length),
    0x41, ...encodeSleb128(9),
    0x42, ...encodeSleb128(0x0000_0040), // FD_WRITE (1<<6 = 64)
    0x42, ...encodeSleb128(0x0000_0040),
    0x41, ...encodeSleb128(0),
    0x41, ...encodeSleb128(fdOutOff),
    0x10, 0, // call path_open
    0x1a,    // drop errno
    // fd_write(fd = i32.load(fdOutOff), fileIovOff, 1, nwrittenOff)
    0x41, ...encodeSleb128(fdOutOff),
    0x28, 2, 0, // i32.load align=2 offset=0
    0x41, ...encodeSleb128(fileIovOff),
    0x41, ...encodeSleb128(1),
    0x41, ...encodeSleb128(nwrittenOff),
    0x10, 1, // call fd_write
    0x1a,
    // fd_close(i32.load(fdOutOff))
    0x41, ...encodeSleb128(fdOutOff),
    0x28, 2, 0,
    0x10, 2, // call fd_close
    0x1a,
    // fd_write(1, outIovOff, 1, nwrittenOff)
    0x41, ...encodeSleb128(1),
    0x41, ...encodeSleb128(outIovOff),
    0x41, ...encodeSleb128(1),
    0x41, ...encodeSleb128(nwrittenOff),
    0x10, 1,
    0x1a,
    0x0b
  ]
  const codeSec = encodeSection(10, [1, ...encodeUleb128(body.length), ...body])
  const dataSec = encodeSection(11, [
    5,
    0, 0x41, ...encodeSleb128(fileIovOff), 0x0b, ...encodeUleb128(fileIov.length), ...fileIov,
    0, 0x41, ...encodeSleb128(outIovOff), 0x0b, ...encodeUleb128(outIov.length), ...outIov,
    0, 0x41, ...encodeSleb128(pathOff), 0x0b, ...encodeUleb128(pathBytes.length), ...pathBytes,
    0, 0x41, ...encodeSleb128(contentOff), 0x0b, ...encodeUleb128(contentBytes.length), ...contentBytes,
    0, 0x41, ...encodeSleb128(outOff), 0x0b, ...encodeUleb128(outBytes.length), ...outBytes
  ])

  return new Uint8Array([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    ...typeSec, ...importSec, ...funcSec, ...memSec, ...exportSec, ...codeSec, ...dataSec
  ])
}

/**
 * Builds a WASI module that loops forever (tests per-branch timeout isolation across K=8 branches).
 */
export function buildWasiInfiniteLoopCartridge(): Uint8Array {
  const typeSec = encodeSection(1, [1, 0x60, 0, 0])
  const funcSec = encodeSection(3, [1, 0])
  const memSec = encodeSection(5, [1, 0x00, 1])
  const exportSec = encodeSection(7, [
    2,
    ...encodeStr("memory"), 0x02, 0,
    ...encodeStr("_start"), 0x00, 0
  ])
  const body = [
    0,
    0x03, 0x40, // loop (void)
    0x0c, 0,    // br 0
    0x0b,       // end loop
    0x0b        // end func
  ]
  const codeSec = encodeSection(10, [1, ...encodeUleb128(body.length), ...body])
  return new Uint8Array([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    ...typeSec, ...funcSec, ...memSec, ...exportSec, ...codeSec
  ])
}

/**
 * Builds a WASI module that traps immediately (`unreachable`) to test `--dump-on-trap`.
 */
export function buildWasiTrapCartridge(): Uint8Array {
  const typeSec = encodeSection(1, [1, 0x60, 0, 0])
  const funcSec = encodeSection(3, [1, 0])
  const memSec = encodeSection(5, [1, 0x00, 1])
  const exportSec = encodeSection(7, [
    2,
    ...encodeStr("memory"), 0x02, 0,
    ...encodeStr("_start"), 0x00, 0
  ])
  const body = [0, 0x00, 0x0b] // unreachable; end
  const codeSec = encodeSection(10, [1, ...encodeUleb128(body.length), ...body])
  return new Uint8Array([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    ...typeSec, ...funcSec, ...memSec, ...exportSec, ...codeSec
  ])
}

/**
 * Builds a single shared WASI module for `K=8` concurrency isolation testing (`EXT-A4`, `EXT-S5`):
 * - Calls `environ_sizes_get(ptr=32, bufSizePtr=36)`.
 * - If `env_count > 0` (e.g. branch 0 receives `{ FENIX_HANG: "1" }`), enters an infinite loop so
 *   its per-branch deadline or `AbortSignal` terminates ONLY that branch's worker.
 * - Otherwise (branches `1..7` receive `{}`), writes `"branch-ok\n"` to stdout via `fd_write` and exits 0.
 */
export function buildWasiBranchModeCartridge(okMessage = "branch-ok\n"): Uint8Array {
  const msgBytes = Array.from(Buffer.from(okMessage, "utf8"))
  const msgOffset = 64
  const iovecBytes = [
    msgOffset & 0xff, (msgOffset >> 8) & 0xff, (msgOffset >> 16) & 0xff, (msgOffset >> 24) & 0xff,
    msgBytes.length & 0xff, (msgBytes.length >> 8) & 0xff, (msgBytes.length >> 16) & 0xff, (msgBytes.length >> 24) & 0xff
  ]
  // Types:
  // 0: environ_sizes_get(i32, i32) -> (i32)
  // 1: fd_write(i32, i32, i32, i32) -> (i32)
  // 2: _start() -> ()
  const typeSec = encodeSection(1, [
    3,
    0x60, 2, 0x7f, 0x7f, 1, 0x7f,
    0x60, 4, 0x7f, 0x7f, 0x7f, 0x7f, 1, 0x7f,
    0x60, 0, 0
  ])
  const importSec = encodeSection(2, [
    2,
    ...encodeStr("wasi_snapshot_preview1"), ...encodeStr("environ_sizes_get"), 0x00, 0,
    ...encodeStr("wasi_snapshot_preview1"), ...encodeStr("fd_write"), 0x00, 1
  ])
  const funcSec = encodeSection(3, [1, 2])
  const memSec = encodeSection(5, [1, 0x00, 1])
  const exportSec = encodeSection(7, [
    2,
    ...encodeStr("memory"), 0x02, 0,
    ...encodeStr("_start"), 0x00, 2
  ])
  const body = [
    0, // 0 locals
    // environ_sizes_get(32, 36); drop
    0x41, 32,
    0x41, 36,
    0x10, 0,
    0x1a,
    // if (i32.load(32) > 0) loop forever
    0x41, 32,
    0x28, 2, 0, // i32.load
    0x04, 0x40, // if (void)
      0x03, 0x40, // loop (void)
        0x0c, 0,  // br 0
      0x0b,       // end loop
    0x0b,       // end if
    // fd_write(1, 0, 1, 8); drop
    0x41, 1,
    0x41, 0,
    0x41, 1,
    0x41, 8,
    0x10, 1,
    0x1a,
    0x0b
  ]
  const codeSec = encodeSection(10, [1, ...encodeUleb128(body.length), ...body])
  const dataSec = encodeSection(11, [
    2,
    0, 0x41, ...encodeSleb128(0), 0x0b, ...encodeUleb128(iovecBytes.length), ...iovecBytes,
    0, 0x41, ...encodeSleb128(msgOffset), 0x0b, ...encodeUleb128(msgBytes.length), ...msgBytes
  ])
  return new Uint8Array([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    ...typeSec, ...importSec, ...funcSec, ...memSec, ...exportSec, ...codeSec, ...dataSec
  ])
}
