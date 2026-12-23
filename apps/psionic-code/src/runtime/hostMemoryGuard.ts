/**
 * Apple Silicon Unified-Memory Pressure & Descendant Physical Footprint Guard (`#15044`).
 *
 * Samples:
 *   - **macOS (`darwin`):** `kern.memorystatus_vm_pressure_level` (`1=NORMAL`, `2=WARN`, `4=CRITICAL`)
 *     + real kernel `proc_pid_rusage(pid, RUSAGE_INFO_V4, &ri)` `ri_phys_footprint` across `process.pid`,
 *     all descendant PIDs (`proc_listpids(PROC_PPID_ONLY)`), and active local Psionic Metal sidecars
 *     (via zero-subprocess `libSystem.B.dylib` Bun FFI, cached C `libproc` probe binary under Node.js,
 *     or `/usr/bin/footprint` fallback — **never** substituting `ps` RSS on macOS).
 *   - **Linux (`linux`):** `/proc/meminfo` (`MemTotal`, `MemAvailable`), cgroup v2 (`memory.current`,
 *     `memory.max`), and `/proc/<pid>/statm` across descendant PIDs.
 *
 * State machine (`0.4` hysteresis, `2 s` unreffed/scoped poll):
 *   - `NORMAL`: full warm worker retention, parallel background worker cap = `4`, background subagents admitted.
 *   - `WARN`: evicts idle warm `AcpWarmProcessPool` workers + registered idle MCP/LSP helpers (never killing
 *     active foreground turns!) and caps parallel background test/build workers to `2`.
 *   - `CRITICAL`: pauses new background subagent admissions, caps parallel workers to `1`, and gracefully
 *     unloads idle non-pinned local Psionic sidecars (`8093`, `8095`, `8096`).
 *
 * Pure thin-core module — `0` `Effect.run*` or `ManagedRuntime.make` calls, `0` extra runtime dependencies.
 */
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import { createRequire } from "node:module"
import os from "node:os"
import path from "node:path"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Scope from "effect/Scope"
import {
  listActiveLocalPsionicPids,
  unloadIdleUnpinnedLocalPsionicSidecars,
  type UnloadIdleLocalSidecarsResult
} from "./localPsionicProcessControl.ts"
import { setGlobalTaskParallelWorkerCapResolver } from "./taskRuntime.ts"

export const DEFAULT_HOST_MEMORY_POLL_MS = 2_000
export const DEFAULT_HOST_MEMORY_HYSTERESIS = 0.4
export const DEFAULT_WARN_USAGE_RATIO = 0.7
export const DEFAULT_CRITICAL_USAGE_RATIO = 0.85

export type HostMemoryPressureLevel = "NORMAL" | "WARN" | "CRITICAL"

export type HostMemoryProbeSource =
  | "darwin_libproc_ffi"
  | "darwin_libproc_helper"
  | "darwin_footprint_cli"
  | "linux_proc_cgroup"
  | "synthetic"
  | "fallback"

export interface ProcessFootprintEntry {
  readonly pid: number
  readonly physFootprintBytes: number
  /** Optional kernel start-time token captured for PID-reuse verification (`#15068`). */
  readonly startTimeToken?: string | undefined
}

export interface RawHostMemorySample {
  /** Darwin `kern.memorystatus_vm_pressure_level` (`1=NORMAL`, `2=WARN`, `4=CRITICAL`). */
  readonly rawKernelLevel: 1 | 2 | 4
  readonly totalMemoryBytes: number
  readonly availableMemoryBytes?: number | undefined
  readonly cgroupCurrentBytes?: number | undefined
  readonly cgroupMaxBytes?: number | undefined
  /** Optional Linux `/proc/pressure/memory` `some avg10` percentage (`#15068`). */
  readonly psiMemoryAvg10?: number | undefined
  /** Optional Linux `/proc/pressure/memory` `full avg10` percentage (`#15068`). */
  readonly psiMemoryFullAvg10?: number | undefined
  readonly totalFootprintBytes: number
  readonly processes: ReadonlyArray<ProcessFootprintEntry>
  readonly source: HostMemoryProbeSource
  readonly sampledAtMs: number
}

export interface HysteresisTransitionConfig {
  /** Hysteresis width in `(0, 0.9]` (default: `0.4`). */
  readonly hysteresis?: number | undefined
  /** Footprint / memory usage ratio entering `WARN` (default: `0.70`). */
  readonly warnUsageRatio?: number | undefined
  /** Footprint / memory usage ratio entering `CRITICAL` (default: `0.85`). */
  readonly criticalUsageRatio?: number | undefined
}

export interface HysteresisState {
  readonly level: HostMemoryPressureLevel
  readonly smoothedScore: number
  readonly rawScore: number
  readonly usageRatio: number
}

export interface HostMemoryMitigationCounters {
  readonly warnTransitions: number
  readonly criticalTransitions: number
  readonly normalRecoveries: number
  readonly evictedWarmWorkers: number
  readonly evictedIdleHelperSessions: number
  readonly unloadedSidecarPorts: ReadonlyArray<number>
}

export interface HostMemoryGuardSnapshot {
  readonly level: HostMemoryPressureLevel
  readonly smoothedScore: number
  readonly rawScore: number
  readonly usageRatio: number
  readonly rawKernelLevel: 1 | 2 | 4
  readonly totalMemoryBytes: number
  readonly availableMemoryBytes?: number | undefined
  readonly psiMemoryAvg10?: number | undefined
  readonly psiMemoryFullAvg10?: number | undefined
  readonly totalFootprintBytes: number
  readonly processCount: number
  readonly processes: ReadonlyArray<ProcessFootprintEntry>
  readonly parallelWorkerCap: number
  readonly backgroundSubagentAdmissionsPaused: boolean
  readonly source: HostMemoryProbeSource
  readonly sampledAtMs: number
  readonly mitigations: HostMemoryMitigationCounters
}

export interface WarmPoolEvictionTarget {
  readonly evictIdle: () => Effect.Effect<number>
  readonly getIdleCount: () => number
}

const warmPoolTargets = new Set<WeakRef<WarmPoolEvictionTarget>>()
let globalWarmWorkerRetentionPolicy: (() => boolean) | undefined

export function registerWarmPoolEvictionTarget(target: WarmPoolEvictionTarget): () => void {
  let keepAlive: WarmPoolEvictionTarget | undefined = target
  const ref = new WeakRef(target)
  warmPoolTargets.add(ref)
  return () => {
    if (keepAlive !== undefined) {
      keepAlive = undefined
    }
    warmPoolTargets.delete(ref)
  }
}

export function setGlobalWarmWorkerRetentionPolicy(policy: (() => boolean) | undefined): void {
  globalWarmWorkerRetentionPolicy = policy
}

export function shouldRetainIdleWarmWorkers(): boolean {
  return globalWarmWorkerRetentionPolicy ? globalWarmWorkerRetentionPolicy() : true
}

export function getRegisteredWarmIdleCount(): number {
  let count = 0
  for (const ref of warmPoolTargets) {
    const target = ref.deref()
    if (!target) {
      warmPoolTargets.delete(ref)
      continue
    }
    try {
      count += Math.max(0, target.getIdleCount())
    } catch {
      // ignore
    }
  }
  return count
}

export function evictRegisteredWarmPoolsEffect(): Effect.Effect<number> {
  const active: Array<WarmPoolEvictionTarget> = []
  for (const ref of warmPoolTargets) {
    const target = ref.deref()
    if (!target) {
      warmPoolTargets.delete(ref)
      continue
    }
    active.push(target)
  }
  if (active.length === 0) return Effect.succeed(0)
  return Effect.forEach(active, (pool) => pool.evictIdle(), {
    concurrency: "unbounded"
  }).pipe(Effect.map((counts) => counts.reduce((acc, n) => acc + n, 0)))
}

export interface IdleHelperEvictionTarget {
  readonly id: string
  /** Returns `true` when this session/host currently has an active foreground turn and MUST NOT be touched. */
  readonly isActiveForegroundTurn?: (() => boolean) | undefined
  /** Releases idle MCP/LSP helper processes; returns count of helpers evicted. */
  readonly evictIdleHelpers: () => number
}

const idleHelperTargets = new Set<WeakRef<IdleHelperEvictionTarget>>()

export function registerIdleHelperEvictionTarget(target: IdleHelperEvictionTarget): () => void {
  let keepAlive: IdleHelperEvictionTarget | undefined = target
  const ref = new WeakRef(target)
  idleHelperTargets.add(ref)
  return () => {
    if (keepAlive !== undefined) {
      keepAlive = undefined
    }
    idleHelperTargets.delete(ref)
  }
}

export function evictRegisteredIdleHelpers(): number {
  let evicted = 0
  for (const ref of idleHelperTargets) {
    const target = ref.deref()
    if (!target) {
      idleHelperTargets.delete(ref)
      continue
    }
    try {
      if (target.isActiveForegroundTurn?.() === true) {
        continue
      }
      evicted += Math.max(0, target.evictIdleHelpers())
    } catch {
      // Best-effort helper eviction
    }
  }
  return evicted
}

export function computeParallelWorkerCapForLevel(level: HostMemoryPressureLevel): number {
  switch (level) {
    case "CRITICAL":
      return 1
    case "WARN":
      return 2
    case "NORMAL":
      return 4
  }
}

/**
 * Pure deterministic pressure score & `0.4`-hysteresis state transition evaluator (`#15044`).
 *
 * Guarantees:
 *   1. Immediate upward escalation: `sampleScore >= 1.0` enters `WARN` on tick 1;
 *      `sampleScore >= 2.0` enters `CRITICAL` on tick 1.
 *   2. `0.4` Schmitt-trigger + exponential decay on downward recovery:
 *      - `CRITICAL` (`2.0`) holds until `smoothedScore < 2.0 - hysteresis` (`1.6`), stepping through `WARN`
 *        before returning to `NORMAL` when `smoothedScore < 1.0 - hysteresis` (`0.6`).
 *      - Noisy samples oscillating in `[1.0 - h, 1.0)` or `[2.0 - h, 2.0)` never flap states.
 */
export function evaluateMemoryPressureTransition(
  prev: Pick<HysteresisState, "level" | "smoothedScore">,
  sample: Pick<
    RawHostMemorySample,
    | "rawKernelLevel"
    | "totalMemoryBytes"
    | "availableMemoryBytes"
    | "cgroupCurrentBytes"
    | "cgroupMaxBytes"
    | "totalFootprintBytes"
  >,
  config: HysteresisTransitionConfig = {}
): HysteresisState {
  const h = Math.min(0.9, Math.max(0.05, config.hysteresis ?? DEFAULT_HOST_MEMORY_HYSTERESIS))
  const warnRatio = Math.min(0.95, Math.max(0.1, config.warnUsageRatio ?? DEFAULT_WARN_USAGE_RATIO))
  const criticalRatio = Math.min(
    0.99,
    Math.max(warnRatio + 0.05, config.criticalUsageRatio ?? DEFAULT_CRITICAL_USAGE_RATIO)
  )

  const footprintRatio =
    sample.totalMemoryBytes > 0
      ? Math.max(0, sample.totalFootprintBytes / sample.totalMemoryBytes)
      : 0
  const hostUsedRatio =
    sample.availableMemoryBytes !== undefined && sample.totalMemoryBytes > 0
      ? Math.max(0, (sample.totalMemoryBytes - sample.availableMemoryBytes) / sample.totalMemoryBytes)
      : 0
  const cgroupRatio =
    sample.cgroupCurrentBytes !== undefined &&
    sample.cgroupMaxBytes !== undefined &&
    sample.cgroupMaxBytes > 0
      ? Math.max(0, sample.cgroupCurrentBytes / sample.cgroupMaxBytes)
      : 0

  const usageRatio = Number(Math.max(footprintRatio, hostUsedRatio, cgroupRatio).toFixed(6))

  const kernelScore =
    sample.rawKernelLevel >= 4 ? 2.0 : sample.rawKernelLevel >= 2 ? 1.0 : 0.0

  let ratioScore = 0
  if (usageRatio >= criticalRatio) {
    ratioScore = 2.0
  } else if (usageRatio >= warnRatio) {
    ratioScore = 1.0 + (usageRatio - warnRatio) / (criticalRatio - warnRatio)
  } else if (usageRatio > 0) {
    ratioScore = usageRatio / warnRatio
  }

  const rawScore = Number(Math.min(2.0, Math.max(kernelScore, ratioScore)).toFixed(6))
  const smoothedScore = Number(
    (rawScore >= prev.smoothedScore
      ? rawScore
      : prev.smoothedScore * h + rawScore * (1 - h)
    ).toFixed(6)
  )

  const warnEnter = Number((1.0).toFixed(6))
  const warnExit = Number((1.0 - h).toFixed(6))
  const criticalEnter = Number((2.0).toFixed(6))
  const criticalExit = Number((2.0 - h).toFixed(6))

  let nextLevel: HostMemoryPressureLevel = prev.level
  if (prev.level === "NORMAL") {
    if (smoothedScore >= criticalEnter) {
      nextLevel = "CRITICAL"
    } else if (smoothedScore >= warnEnter) {
      nextLevel = "WARN"
    }
  } else if (prev.level === "WARN") {
    if (smoothedScore >= criticalEnter) {
      nextLevel = "CRITICAL"
    } else if (smoothedScore < warnExit) {
      nextLevel = "NORMAL"
    }
  } else {
    // prev.level === "CRITICAL"
    if (smoothedScore < warnExit) {
      nextLevel = "NORMAL"
    } else if (smoothedScore < criticalExit) {
      nextLevel = "WARN"
    }
  }

  return {
    level: nextLevel,
    smoothedScore,
    rawScore,
    usageRatio
  }
}

// ---------------------------------------------------------------------------
// Real Darwin `libproc` (`proc_pid_rusage` `ri_phys_footprint`) & Linux Probes
// ---------------------------------------------------------------------------

const RUSAGE_INFO_V4 = 4
const RUSAGE_INFO_V4_BYTES = 296
const RI_PHYS_FOOTPRINT_OFFSET = 72
const PROC_PPID_ONLY = 6

interface DarwinLibprocFfi {
  readonly sample: (rootPids: ReadonlyArray<number>, nowMs: number) => RawHostMemorySample | null
}

let cachedDarwinMemFfi: DarwinLibprocFfi | null | undefined

function getDarwinLibprocFfi(): DarwinLibprocFfi | null {
  if (cachedDarwinMemFfi !== undefined) return cachedDarwinMemFfi
  if (process.platform !== "darwin" || typeof (globalThis as { Bun?: unknown }).Bun === "undefined") {
    cachedDarwinMemFfi = null
    return null
  }
  try {
    const req = createRequire(import.meta.url)
    const ffi = req("bun:ffi") as {
      dlopen: (
        libPath: string,
        symbols: Record<string, { args: ReadonlyArray<string>; returns: string }>
      ) => {
        symbols: {
          sysctlbyname: (
            name: number,
            oldp: number,
            oldlenp: number,
            newp: number,
            newlen: number
          ) => number
          proc_listpids: (
            type: number,
            typeinfo: number,
            buffer: number,
            buffersize: number
          ) => number
          proc_pid_rusage: (pid: number, flavor: number, buffer: number) => number
        }
      }
      ptr: (view: Uint8Array) => number
    }
    const lib = ffi.dlopen("/usr/lib/libSystem.B.dylib", {
      sysctlbyname: {
        args: ["ptr", "ptr", "ptr", "ptr", "usize"],
        returns: "i32"
      },
      proc_listpids: {
        args: ["u32", "u32", "ptr", "i32"],
        returns: "i32"
      },
      proc_pid_rusage: {
        args: ["i32", "i32", "ptr"],
        returns: "i32"
      }
    })

    const enc = new TextEncoder()
    const pressureName = enc.encode("kern.memorystatus_vm_pressure_level\0")
    const memsizeName = enc.encode("hw.memsize\0")
    const valBuf = new Uint8Array(8)
    const valView = new DataView(valBuf.buffer)
    const lenBuf = new Uint8Array(8)
    const lenView = new DataView(lenBuf.buffer)
    const childBuf = new Uint8Array(512 * 4)
    const childView = new DataView(childBuf.buffer)
    const rusageBuf = new Uint8Array(RUSAGE_INFO_V4_BYTES)
    const rusageView = new DataView(rusageBuf.buffer)

    let cachedMemsize = 0
    lenBuf.fill(0)
    valBuf.fill(0)
    lenView.setBigUint64(0, 8n, true)
    if (
      lib.symbols.sysctlbyname(ffi.ptr(memsizeName), ffi.ptr(valBuf), ffi.ptr(lenBuf), 0, 0) === 0
    ) {
      cachedMemsize = Number(valView.getBigUint64(0, true))
    }
    if (cachedMemsize <= 0) cachedMemsize = os.totalmem()

    cachedDarwinMemFfi = {
      sample: (rootPids, nowMs) => {
        let rawLevel: 1 | 2 | 4 = 1
        valBuf.fill(0)
        lenBuf.fill(0)
        lenView.setBigUint64(0, 4n, true)
        if (
          lib.symbols.sysctlbyname(
            ffi.ptr(pressureName),
            ffi.ptr(valBuf),
            ffi.ptr(lenBuf),
            0,
            0
          ) === 0
        ) {
          const lv = valView.getInt32(0, true)
          rawLevel = lv >= 4 ? 4 : lv >= 2 ? 2 : 1
        }

        const visited = new Set<number>()
        const queue: Array<number> = []
        for (const p of rootPids) {
          if (Number.isInteger(p) && p > 1 && !visited.has(p)) {
            visited.add(p)
            queue.push(p)
          }
        }

        let head = 0
        while (head < queue.length && visited.size < 256) {
          const cur = queue[head]!
          head += 1
          childBuf.fill(0)
          const nbytes = lib.symbols.proc_listpids(
            PROC_PPID_ONLY,
            cur >>> 0,
            ffi.ptr(childBuf),
            childBuf.byteLength
          )
          if (nbytes > 0) {
            const count = Math.min(512, Math.floor(nbytes / 4))
            for (let i = 0; i < count; i += 1) {
              const childPid = childView.getInt32(i * 4, true)
              if (childPid > 1 && !visited.has(childPid) && visited.size < 256) {
                visited.add(childPid)
                queue.push(childPid)
              }
            }
          }
        }

        const processes: Array<ProcessFootprintEntry> = []
        let totalFootprintBytes = 0
        for (const pid of visited) {
          rusageBuf.fill(0)
          const rc = lib.symbols.proc_pid_rusage(pid, RUSAGE_INFO_V4, ffi.ptr(rusageBuf))
          if (rc === 0) {
            const fp = Number(rusageView.getBigUint64(RI_PHYS_FOOTPRINT_OFFSET, true))
            if (Number.isFinite(fp) && fp >= 0) {
              processes.push({ pid, physFootprintBytes: fp })
              totalFootprintBytes += fp
            }
          }
        }

        return {
          rawKernelLevel: rawLevel,
          totalMemoryBytes: cachedMemsize,
          totalFootprintBytes,
          processes,
          source: "darwin_libproc_ffi",
          sampledAtMs: nowMs
        }
      }
    }
    return cachedDarwinMemFfi
  } catch {
    cachedDarwinMemFfi = null
    return null
  }
}

const DARWIN_RUSAGE_HELPER_C_SOURCE = `
#include <stdio.h>
#include <stdlib.h>
#include <stdint.h>
#include <libproc.h>
#include <sys/sysctl.h>
#include <sys/resource.h>

int main(int argc, char **argv) {
  int level = 1;
  size_t llen = sizeof(level);
  sysctlbyname("kern.memorystatus_vm_pressure_level", &level, &llen, NULL, 0);
  uint64_t memsize = 0;
  size_t mlen = sizeof(memsize);
  sysctlbyname("hw.memsize", &memsize, &mlen, NULL, 0);
  printf("META %d %llu\\n", level, (unsigned long long)memsize);

  int visited[256];
  int vcount = 0;
  for (int a = 1; a < argc && vcount < 256; a++) {
    int p = atoi(argv[a]);
    if (p <= 1) continue;
    int dup = 0;
    for (int i = 0; i < vcount; i++) if (visited[i] == p) { dup = 1; break; }
    if (!dup) visited[vcount++] = p;
  }

  pid_t children[256];
  for (int q = 0; q < vcount && vcount < 256; q++) {
    int cur = visited[q];
    int nb = proc_listpids(PROC_PPID_ONLY, (uint32_t)cur, children, sizeof(children));
    if (nb > 0) {
      int n = nb / (int)sizeof(pid_t);
      for (int i = 0; i < n && vcount < 256; i++) {
        int cp = (int)children[i];
        if (cp <= 1) continue;
        int dup = 0;
        for (int j = 0; j < vcount; j++) if (visited[j] == cp) { dup = 1; break; }
        if (!dup) visited[vcount++] = cp;
      }
    }
  }

  for (int i = 0; i < vcount; i++) {
    struct rusage_info_v4 ri;
    if (proc_pid_rusage(visited[i], RUSAGE_INFO_V4, (rusage_info_t *)&ri) == 0) {
      printf("PID %d %llu\\n", visited[i], (unsigned long long)ri.ri_phys_footprint);
    }
  }
  return 0;
}
`

let cachedDarwinHelperBin: string | null | undefined

function ensureDarwinLibprocHelperBinary(): string | null {
  if (cachedDarwinHelperBin !== undefined) {
    if (cachedDarwinHelperBin && fs.existsSync(cachedDarwinHelperBin)) {
      return cachedDarwinHelperBin
    }
  }
  if (process.platform !== "darwin" || !fs.existsSync("/usr/bin/cc")) {
    cachedDarwinHelperBin = null
    return null
  }
  const uidTag = typeof process.getuid === "function" ? String(process.getuid()) : "u"
  const binPath = path.join(os.tmpdir(), `oa-darwin-rusage-probe-${uidTag}-v1`)
  try {
    const st = fs.statSync(binPath)
    if (st.isFile() && st.size > 0) {
      cachedDarwinHelperBin = binPath
      return binPath
    }
  } catch {
    // compile below
  }

  const nonce = `${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`
  const srcPath = `${binPath}.${nonce}.c`
  const tmpBinPath = `${binPath}.${nonce}.tmp`
  try {
    fs.writeFileSync(srcPath, DARWIN_RUSAGE_HELPER_C_SOURCE, { encoding: "utf8", mode: 0o600 })
    execFileSync("/usr/bin/cc", ["-O2", srcPath, "-o", tmpBinPath], {
      stdio: "ignore",
      timeout: 8_000
    })
    fs.chmodSync(tmpBinPath, 0o700)
    fs.renameSync(tmpBinPath, binPath)
    cachedDarwinHelperBin = binPath
    return binPath
  } catch {
    cachedDarwinHelperBin = null
    return null
  } finally {
    try {
      fs.rmSync(srcPath, { force: true })
    } catch {
      // ignore
    }
    try {
      fs.rmSync(tmpBinPath, { force: true })
    } catch {
      // ignore
    }
  }
}

export function parseFootprintCliOutput(rawOutput: string): ReadonlyArray<ProcessFootprintEntry> {
  const entries: Array<ProcessFootprintEntry> = []
  const seen = new Set<number>()
  // Matches `/usr/bin/footprint -p <pid>` header: `<name> [<pid>]: 64-bit    Footprint: 1712 KB`
  const headerRe = /\[(\d+)\]:[^\r\n]*?\bFootprint:\s*([0-9]+(?:\.[0-9]+)?)\s*(B|KB|MB|GB|TB)\b/gi
  let m: RegExpExecArray | null
  while ((m = headerRe.exec(rawOutput)) !== null) {
    const pid = Number.parseInt(m[1] ?? "", 10)
    const num = Number.parseFloat(m[2] ?? "")
    const unit = (m[3] ?? "B").toUpperCase()
    if (!Number.isInteger(pid) || pid <= 1 || !Number.isFinite(num) || seen.has(pid)) continue
    const mult =
      unit === "TB"
        ? 1024 ** 4
        : unit === "GB"
          ? 1024 ** 3
          : unit === "MB"
            ? 1024 ** 2
            : unit === "KB"
              ? 1024
              : 1
    seen.add(pid)
    entries.push({ pid, physFootprintBytes: Math.round(num * mult) })
  }
  return entries
}

function sampleDarwinViaHelperOrFootprintCli(
  rootPids: ReadonlyArray<number>,
  nowMs: number
): RawHostMemorySample {
  const helperBin = ensureDarwinLibprocHelperBinary()
  if (helperBin) {
    try {
      const out = execFileSync(
        helperBin,
        rootPids.map((p) => String(p)),
        {
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
          timeout: 1_500
        }
      )
      let rawLevel: 1 | 2 | 4 = 1
      let totalMemoryBytes = os.totalmem()
      const processes: Array<ProcessFootprintEntry> = []
      let totalFootprintBytes = 0
      for (const line of out.split(/\r?\n/)) {
        const parts = line.trim().split(/\s+/)
        if (parts[0] === "META") {
          const lv = Number.parseInt(parts[1] ?? "1", 10)
          rawLevel = lv >= 4 ? 4 : lv >= 2 ? 2 : 1
          const mem = Number.parseInt(parts[2] ?? "0", 10)
          if (Number.isFinite(mem) && mem > 0) totalMemoryBytes = mem
        } else if (parts[0] === "PID") {
          const pid = Number.parseInt(parts[1] ?? "0", 10)
          const fp = Number.parseInt(parts[2] ?? "0", 10)
          if (pid > 1 && Number.isFinite(fp) && fp >= 0) {
            processes.push({ pid, physFootprintBytes: fp })
            totalFootprintBytes += fp
          }
        }
      }
      return {
        rawKernelLevel: rawLevel,
        totalMemoryBytes,
        totalFootprintBytes,
        processes,
        source: "darwin_libproc_helper",
        sampledAtMs: nowMs
      }
    } catch {
      // fall through to /usr/bin/footprint
    }
  }

  let rawLevel: 1 | 2 | 4 = 1
  let totalMemoryBytes = os.totalmem()
  try {
    const sysctlBin = fs.existsSync("/usr/sbin/sysctl") ? "/usr/sbin/sysctl" : "sysctl"
    const sysOut = execFileSync(
      sysctlBin,
      ["-n", "kern.memorystatus_vm_pressure_level", "hw.memsize"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 1_000 }
    )
    const lines = sysOut.trim().split(/\r?\n/)
    const lv = Number.parseInt(lines[0] ?? "1", 10)
    rawLevel = lv >= 4 ? 4 : lv >= 2 ? 2 : 1
    const mem = Number.parseInt(lines[1] ?? "0", 10)
    if (Number.isFinite(mem) && mem > 0) totalMemoryBytes = mem
  } catch {
    // keep defaults
  }

  const allPids = new Set<number>()
  const queue: Array<number> = []
  for (const p of rootPids) {
    if (Number.isInteger(p) && p > 1 && !allPids.has(p)) {
      allPids.add(p)
      queue.push(p)
    }
  }
  while (queue.length > 0 && allPids.size < 128) {
    const cur = queue.shift()!
    try {
      const pgOut = execFileSync("/usr/bin/pgrep", ["-P", String(cur)], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 600
      })
      for (const line of pgOut.split(/\r?\n/)) {
        const cp = Number.parseInt(line.trim(), 10)
        if (cp > 1 && !allPids.has(cp) && allPids.size < 128) {
          allPids.add(cp)
          queue.push(cp)
        }
      }
    } catch {
      // no children
    }
  }

  let processes: ReadonlyArray<ProcessFootprintEntry> = []
  if (allPids.size > 0 && fs.existsSync("/usr/bin/footprint")) {
    try {
      const fpArgs: Array<string> = []
      for (const pid of allPids) {
        fpArgs.push("-p", String(pid))
      }
      const fpOut = execFileSync("/usr/bin/footprint", fpArgs, {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 2_000
      })
      processes = parseFootprintCliOutput(fpOut)
    } catch {
      processes = []
    }
  }
  const totalFootprintBytes = processes.reduce((acc, p) => acc + p.physFootprintBytes, 0)
  return {
    rawKernelLevel: rawLevel,
    totalMemoryBytes,
    totalFootprintBytes,
    processes,
    source: "darwin_footprint_cli",
    sampledAtMs: nowMs
  }
}

export function parseLinuxMeminfo(rawMeminfo: string): {
  readonly totalBytes: number
  readonly availableBytes?: number | undefined
} {
  let totalKb = 0
  let availKb: number | undefined
  for (const line of rawMeminfo.split(/\r?\n/)) {
    const m = /^([A-Za-z_()]+):\s+(\d+)\s*kB/i.exec(line.trim())
    if (!m) continue
    const key = m[1]
    const val = Number.parseInt(m[2] ?? "0", 10)
    if (key === "MemTotal") totalKb = val
    else if (key === "MemAvailable") availKb = val
  }
  return {
    totalBytes: totalKb > 0 ? totalKb * 1024 : os.totalmem(),
    ...(availKb !== undefined ? { availableBytes: availKb * 1024 } : {})
  }
}

function sampleLinuxProcAndCgroup(
  rootPids: ReadonlyArray<number>,
  nowMs: number
): RawHostMemorySample {
  let totalMemoryBytes = os.totalmem()
  let availableMemoryBytes: number | undefined
  try {
    const parsed = parseLinuxMeminfo(fs.readFileSync("/proc/meminfo", "utf8"))
    totalMemoryBytes = parsed.totalBytes
    availableMemoryBytes = parsed.availableBytes
  } catch {
    // fallback to os.totalmem()
  }

  let cgroupCurrentBytes: number | undefined
  let cgroupMaxBytes: number | undefined
  try {
    const cgRaw = fs.readFileSync("/proc/self/cgroup", "utf8")
    const v2Line = cgRaw.split(/\r?\n/).find((l) => l.startsWith("0::"))
    const relPath = v2Line ? v2Line.slice(3).trim() : ""
    const cgDir = path.join("/sys/fs/cgroup", relPath)
    const curText = fs.readFileSync(path.join(cgDir, "memory.current"), "utf8").trim()
    const curVal = Number.parseInt(curText, 10)
    if (Number.isFinite(curVal) && curVal >= 0) cgroupCurrentBytes = curVal
    const maxText = fs.readFileSync(path.join(cgDir, "memory.max"), "utf8").trim()
    if (maxText !== "max") {
      const maxVal = Number.parseInt(maxText, 10)
      if (Number.isFinite(maxVal) && maxVal > 0) cgroupMaxBytes = maxVal
    }
  } catch {
    // cgroup v2 unavailable or unrestricted
  }

  const visited = new Set<number>()
  const queue: Array<number> = []
  for (const p of rootPids) {
    if (Number.isInteger(p) && p > 1 && !visited.has(p)) {
      visited.add(p)
      queue.push(p)
    }
  }
  while (queue.length > 0 && visited.size < 256) {
    const cur = queue.shift()!
    try {
      const taskDirs = fs.readdirSync(`/proc/${cur}/task`)
      for (const tid of taskDirs) {
        try {
          const childrenRaw = fs.readFileSync(`/proc/${cur}/task/${tid}/children`, "utf8")
          for (const tok of childrenRaw.trim().split(/\s+/)) {
            const cp = Number.parseInt(tok, 10)
            if (cp > 1 && !visited.has(cp) && visited.size < 256) {
              visited.add(cp)
              queue.push(cp)
            }
          }
        } catch {
          // ignore exited thread
        }
      }
    } catch {
      // ignore exited process
    }
  }

  const pageSize = 4096
  const processes: Array<ProcessFootprintEntry> = []
  let totalFootprintBytes = 0
  for (const pid of visited) {
    try {
      const statm = fs.readFileSync(`/proc/${pid}/statm`, "utf8").trim().split(/\s+/)
      const residentPages = Number.parseInt(statm[1] ?? "0", 10)
      if (Number.isFinite(residentPages) && residentPages >= 0) {
        const bytes = residentPages * pageSize
        processes.push({ pid, physFootprintBytes: bytes })
        totalFootprintBytes += bytes
      }
    } catch {
      // ignore exited pid
    }
  }

  return {
    rawKernelLevel: 1,
    totalMemoryBytes,
    ...(availableMemoryBytes !== undefined ? { availableMemoryBytes } : {}),
    ...(cgroupCurrentBytes !== undefined ? { cgroupCurrentBytes } : {}),
    ...(cgroupMaxBytes !== undefined ? { cgroupMaxBytes } : {}),
    totalFootprintBytes,
    processes,
    source: "linux_proc_cgroup",
    sampledAtMs: nowMs
  }
}

/**
 * Sample live host unified-memory pressure + descendant physical footprint synchronously.
 */
export function probeHostMemorySampleSync(options: {
  readonly rootPid?: number | undefined
  readonly extraPids?: ReadonlyArray<number> | undefined
  readonly homeDir?: string | undefined
  readonly nowMs?: number | undefined
  readonly platform?: NodeJS.Platform | undefined
} = {}): RawHostMemorySample {
  const nowMs = options.nowMs ?? Date.now()
  const platform = options.platform ?? process.platform
  const rootPid = options.rootPid ?? process.pid
  const sidecarPids = options.extraPids ?? listActiveLocalPsionicPids(options.homeDir)
  const rootPids = [rootPid, ...sidecarPids]

  if (platform === "darwin") {
    const ffi = getDarwinLibprocFfi()
    if (ffi) {
      const sampled = ffi.sample(rootPids, nowMs)
      if (sampled) return sampled
    }
    return sampleDarwinViaHelperOrFootprintCli(rootPids, nowMs)
  }

  if (platform === "linux") {
    return sampleLinuxProcAndCgroup(rootPids, nowMs)
  }

  return {
    rawKernelLevel: 1,
    totalMemoryBytes: os.totalmem(),
    availableMemoryBytes: os.freemem(),
    totalFootprintBytes: process.memoryUsage().rss,
    processes: [{ pid: rootPid, physFootprintBytes: process.memoryUsage().rss }],
    source: "fallback",
    sampledAtMs: nowMs
  }
}

// ---------------------------------------------------------------------------
// `HostMemoryGuard` Service & Global Coordinator Hooks
// ---------------------------------------------------------------------------

export interface HostMemoryGuardOptions extends HysteresisTransitionConfig {
  readonly pollIntervalMs?: number | undefined
  readonly rootPid?: number | undefined
  readonly homeDir?: string | undefined
  readonly getExtraPids?: (() => ReadonlyArray<number>) | undefined
  readonly sampleFn?: (() => RawHostMemorySample | Promise<RawHostMemorySample>) | undefined
  readonly evictIdleWarmPoolsEffect?: (() => Effect.Effect<number>) | undefined
  readonly evictIdleHelpersFn?: (() => number) | undefined
  readonly unloadIdleSidecarsFn?: (() => Promise<UnloadIdleLocalSidecarsResult>) | undefined
  readonly onTransition?:
    | ((prev: HostMemoryPressureLevel, next: HostMemoryPressureLevel, snap: HostMemoryGuardSnapshot) => void)
    | undefined
  readonly bindGlobalPolicies?: boolean | undefined
  readonly autoStart?: boolean | undefined
}

export class HostMemoryGuard {
  private readonly pollIntervalMs: number
  private readonly config: HysteresisTransitionConfig
  private readonly rootPid: number
  private readonly homeDir: string | undefined
  private readonly getExtraPids: (() => ReadonlyArray<number>) | undefined
  private readonly sampleFn: () => RawHostMemorySample | Promise<RawHostMemorySample>
  private readonly evictIdleWarmPoolsEff: () => Effect.Effect<number>
  private readonly evictIdleHelpersFn: () => number
  private readonly unloadIdleSidecarsFn: () => Promise<UnloadIdleLocalSidecarsResult>
  private readonly onTransition:
    | ((prev: HostMemoryPressureLevel, next: HostMemoryPressureLevel, snap: HostMemoryGuardSnapshot) => void)
    | undefined
  private readonly bindGlobalPolicies: boolean

  private state: HysteresisState = {
    level: "NORMAL",
    smoothedScore: 0,
    rawScore: 0,
    usageRatio: 0
  }
  private lastSample: RawHostMemorySample = {
    rawKernelLevel: 1,
    totalMemoryBytes: os.totalmem(),
    totalFootprintBytes: 0,
    processes: [],
    source: "synthetic",
    sampledAtMs: 0
  }
  private warnTransitions = 0
  private criticalTransitions = 0
  private normalRecoveries = 0
  private evictedWarmWorkers = 0
  private evictedIdleHelperSessions = 0
  private unloadedSidecarPorts: Array<number> = []
  private timer: ReturnType<typeof setInterval> | undefined
  private pollInFlight = false
  private stopped = false

  constructor(options: HostMemoryGuardOptions = {}) {
    this.pollIntervalMs = Math.max(100, options.pollIntervalMs ?? DEFAULT_HOST_MEMORY_POLL_MS)
    this.config = {
      hysteresis: options.hysteresis ?? DEFAULT_HOST_MEMORY_HYSTERESIS,
      warnUsageRatio: options.warnUsageRatio ?? DEFAULT_WARN_USAGE_RATIO,
      criticalUsageRatio: options.criticalUsageRatio ?? DEFAULT_CRITICAL_USAGE_RATIO
    }
    this.rootPid = options.rootPid ?? process.pid
    this.homeDir = options.homeDir
    this.getExtraPids = options.getExtraPids
    this.sampleFn =
      options.sampleFn ??
      (() =>
        probeHostMemorySampleSync({
          rootPid: this.rootPid,
          ...(this.getExtraPids ? { extraPids: this.getExtraPids() } : {}),
          homeDir: this.homeDir
        }))
    this.evictIdleWarmPoolsEff =
      options.evictIdleWarmPoolsEffect ?? (() => evictRegisteredWarmPoolsEffect())
    this.evictIdleHelpersFn = options.evictIdleHelpersFn ?? (() => evictRegisteredIdleHelpers())
    this.unloadIdleSidecarsFn =
      options.unloadIdleSidecarsFn ??
      (() => unloadIdleUnpinnedLocalPsionicSidecars({ homeDir: this.homeDir }))
    this.onTransition = options.onTransition
    this.bindGlobalPolicies = options.bindGlobalPolicies === true

    if (this.bindGlobalPolicies) {
      setGlobalWarmWorkerRetentionPolicy(() => this.state.level === "NORMAL")
      setGlobalTaskParallelWorkerCapResolver(() =>
        computeParallelWorkerCapForLevel(this.state.level)
      )
    }
  }

  getPollIntervalMs(): number {
    return this.pollIntervalMs
  }

  getLevel(): HostMemoryPressureLevel {
    return this.state.level
  }

  getParallelWorkerCap(): number {
    return computeParallelWorkerCapForLevel(this.state.level)
  }

  isBackgroundSubagentAdmissionPaused(): boolean {
    return this.state.level === "CRITICAL"
  }

  getSnapshot(): HostMemoryGuardSnapshot {
    return {
      level: this.state.level,
      smoothedScore: this.state.smoothedScore,
      rawScore: this.state.rawScore,
      usageRatio: this.state.usageRatio,
      rawKernelLevel: this.lastSample.rawKernelLevel,
      totalMemoryBytes: this.lastSample.totalMemoryBytes,
      ...(this.lastSample.availableMemoryBytes !== undefined
        ? { availableMemoryBytes: this.lastSample.availableMemoryBytes }
        : {}),
      ...(this.lastSample.psiMemoryAvg10 !== undefined
        ? { psiMemoryAvg10: this.lastSample.psiMemoryAvg10 }
        : {}),
      ...(this.lastSample.psiMemoryFullAvg10 !== undefined
        ? { psiMemoryFullAvg10: this.lastSample.psiMemoryFullAvg10 }
        : {}),
      totalFootprintBytes: this.lastSample.totalFootprintBytes,
      processCount: this.lastSample.processes.length,
      processes: this.lastSample.processes,
      parallelWorkerCap: computeParallelWorkerCapForLevel(this.state.level),
      backgroundSubagentAdmissionsPaused: this.state.level === "CRITICAL",
      source: this.lastSample.source,
      sampledAtMs: this.lastSample.sampledAtMs,
      mitigations: {
        warnTransitions: this.warnTransitions,
        criticalTransitions: this.criticalTransitions,
        normalRecoveries: this.normalRecoveries,
        evictedWarmWorkers: this.evictedWarmWorkers,
        evictedIdleHelperSessions: this.evictedIdleHelperSessions,
        unloadedSidecarPorts: [...this.unloadedSidecarPorts]
      }
    }
  }

  pollOnceEffect(): Effect.Effect<HostMemoryGuardSnapshot> {
    const self = this
    return Effect.gen(function* () {
      if (self.stopped || self.pollInFlight) {
        return self.getSnapshot()
      }
      self.pollInFlight = true
      return yield* Effect.gen(function* () {
        const rawOrPromise = self.sampleFn()
        const sample =
          rawOrPromise instanceof Promise
            ? yield* Effect.promise(() => rawOrPromise)
            : rawOrPromise
        const prevLevel = self.state.level
        const nextState = evaluateMemoryPressureTransition(self.state, sample, self.config)
        self.lastSample = sample
        self.state = nextState

        if (nextState.level !== prevLevel) {
          if (nextState.level === "WARN") {
            self.warnTransitions += 1
          } else if (nextState.level === "CRITICAL") {
            self.criticalTransitions += 1
          } else if (nextState.level === "NORMAL") {
            self.normalRecoveries += 1
          }
        }

        if (nextState.level === "WARN" || nextState.level === "CRITICAL") {
          const evictedWarm = yield* self.evictIdleWarmPoolsEff()
          self.evictedWarmWorkers += evictedWarm
          const evictedHelpers = self.evictIdleHelpersFn()
          self.evictedIdleHelperSessions += evictedHelpers
        }

        if (nextState.level === "CRITICAL") {
          const unloadRes = yield* Effect.promise(() =>
            self.unloadIdleSidecarsFn().catch(
              (): UnloadIdleLocalSidecarsResult => ({
                unloadedPorts: [],
                skippedPinnedPorts: [],
                skippedBusyPorts: []
              })
            )
          )
          for (const port of unloadRes.unloadedPorts) {
            if (!self.unloadedSidecarPorts.includes(port)) {
              self.unloadedSidecarPorts.push(port)
            }
          }
        }

        const snap = self.getSnapshot()
        if (nextState.level !== prevLevel) {
          try {
            self.onTransition?.(prevLevel, nextState.level, snap)
          } catch {
            // Never fail memory guard on observer error
          }
        }
        return snap
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            self.pollInFlight = false
          })
        )
      )
    })
  }

  stop(): void {
    this.stopped = true
    if (this.timer !== undefined) {
      clearInterval(this.timer)
      this.timer = undefined
    }
    if (sharedHostMemoryGuard === this) {
      sharedHostMemoryGuard = undefined
      setGlobalWarmWorkerRetentionPolicy(undefined)
      setGlobalTaskParallelWorkerCapResolver(undefined)
    }
  }
}

let sharedHostMemoryGuard: HostMemoryGuard | undefined

export function getSharedHostMemoryGuard(): HostMemoryGuard | undefined {
  return sharedHostMemoryGuard
}

export function setSharedHostMemoryGuard(guard: HostMemoryGuard | undefined): void {
  sharedHostMemoryGuard = guard
}

export function isBackgroundSubagentAdmissionPaused(): boolean {
  return sharedHostMemoryGuard?.isBackgroundSubagentAdmissionPaused() === true
}

/**
 * Create an Effect-scoped `HostMemoryGuard` running a lightweight `2 s` fiber poll
 * that cleans up automatically on `Scope.close` (`0` leaked timers).
 */
export const makeHostMemoryGuardScoped = (
  options: HostMemoryGuardOptions = {}
): Effect.Effect<HostMemoryGuard, never, Scope.Scope> =>
  Effect.gen(function* () {
    const scope = yield* Scope.Scope
    const guard = new HostMemoryGuard(options)
    if (options.bindGlobalPolicies === true) {
      sharedHostMemoryGuard = guard
    }
    yield* Scope.addFinalizer(
      scope,
      Effect.sync(() => {
        guard.stop()
      })
    )
    if (options.autoStart !== false) {
      yield* guard.pollOnceEffect()
      const pollMs = guard.getPollIntervalMs()
      yield* Effect.forever(
        Effect.sleep(Duration.millis(pollMs)).pipe(Effect.andThen(guard.pollOnceEffect()))
      ).pipe(Effect.forkScoped)
    }
    return guard
  })

/**
 * Starts a standalone in-process `HostMemoryGuard` inside an owned Effect `Scope` when no
 * daemon/shared guard is active, returning the pure `Effect` finalizer that closes the scope.
 */
export const acquireStandaloneHostMemoryGuardEffect = (
  options: HostMemoryGuardOptions = {}
): Effect.Effect<Effect.Effect<void>> =>
  Effect.gen(function* () {
    if (sharedHostMemoryGuard !== undefined) {
      return Effect.void
    }
    const scope = yield* Scope.make()
    yield* makeHostMemoryGuardScoped({
      ...options,
      bindGlobalPolicies: options.bindGlobalPolicies ?? true
    }).pipe(Scope.provide(scope))
    return Scope.close(scope, Exit.void)
  })

function formatMemoryBytesCompact(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B"
  const gib = bytes / 1024 ** 3
  if (gib >= 1) return `${gib.toFixed(1)} GiB`
  const mib = bytes / 1024 ** 2
  if (mib >= 0.1) return `${mib.toFixed(1)} MiB`
  const kib = bytes / 1024
  return `${kib.toFixed(0)} KiB`
}

/**
 * Inspect either the active `HostMemoryGuard` or perform an on-demand synchronous host probe
 * for `/status` and `psi doctor` reporting.
 */
export function inspectHostMemoryStatusSnapshot(options?: {
  readonly homeDir?: string | undefined
}): HostMemoryGuardSnapshot {
  if (sharedHostMemoryGuard && sharedHostMemoryGuard.getSnapshot().sampledAtMs > 0) {
    return sharedHostMemoryGuard.getSnapshot()
  }
  const sample = probeHostMemorySampleSync({ homeDir: options?.homeDir })
  const state = evaluateMemoryPressureTransition(
    { level: "NORMAL", smoothedScore: 0 },
    sample
  )
  return {
    level: state.level,
    smoothedScore: state.smoothedScore,
    rawScore: state.rawScore,
    usageRatio: state.usageRatio,
    rawKernelLevel: sample.rawKernelLevel,
    totalMemoryBytes: sample.totalMemoryBytes,
    ...(sample.availableMemoryBytes !== undefined
      ? { availableMemoryBytes: sample.availableMemoryBytes }
      : {}),
    ...(sample.psiMemoryAvg10 !== undefined ? { psiMemoryAvg10: sample.psiMemoryAvg10 } : {}),
    ...(sample.psiMemoryFullAvg10 !== undefined
      ? { psiMemoryFullAvg10: sample.psiMemoryFullAvg10 }
      : {}),
    totalFootprintBytes: sample.totalFootprintBytes,
    processCount: sample.processes.length,
    processes: sample.processes,
    parallelWorkerCap: computeParallelWorkerCapForLevel(state.level),
    backgroundSubagentAdmissionsPaused: state.level === "CRITICAL",
    source: sample.source,
    sampledAtMs: sample.sampledAtMs,
    mitigations: {
      warnTransitions: 0,
      criticalTransitions: 0,
      normalRecoveries: 0,
      evictedWarmWorkers: 0,
      evictedIdleHelperSessions: 0,
      unloadedSidecarPorts: []
    }
  }
}

/**
 * Format a single concise status line for `/status` and `psi doctor`.
 */
export function formatHostMemoryStatusLine(snap: HostMemoryGuardSnapshot): string {
  const fpLabel = formatMemoryBytesCompact(snap.totalFootprintBytes)
  const totalLabel = formatMemoryBytesCompact(snap.totalMemoryBytes)
  const warmIdleCount = getRegisteredWarmIdleCount()
  const parts: Array<string> = [
    `footprint ${fpLabel} / ${totalLabel} (${snap.processCount} proc${snap.processCount === 1 ? "" : "s"})`,
    `worker cap ${snap.parallelWorkerCap}`
  ]
  if (warmIdleCount > 0) {
    parts.push(`warm idle ${warmIdleCount}`)
  }
  if (snap.backgroundSubagentAdmissionsPaused) {
    parts.push("bg subagents paused")
  }
  return `${snap.level} (${parts.join(" · ")})`
}
