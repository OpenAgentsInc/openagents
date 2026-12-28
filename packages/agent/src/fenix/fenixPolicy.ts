/**
 * 1:1 TypeScript mirror of `#authority runtime/local/fenix/fenix-ns-policy.coax` (`FTE-v1.1`, #15097).
 *
 * Enforces:
 * - Deny-by-default & `ro:`-by-default Plan 9 capability mount table (`EXT-A2`)
 * - Strict relative path confinement (no `..`, `.`, leading/trailing `/`, `//`, `\`, NUL, >512 B)
 * - Cycle-guarded `cowfs` rename hop limit (`maxHops = 1000`, `WNX-09`)
 * - Overflow-safe `/bind` slice validation (`64`-cell `exec-vm-v1` vs `256`-cell `wasm-exec-v1`, `EXT-09`/`EXT-10`)
 * - Dual init/call compute budgets (`EXT-A1`)
 */

export const FENIX_MOUNT_DENY = 0 as const
export const FENIX_MOUNT_RO = 1 as const
export const FENIX_MOUNT_RW = 2 as const
export type FenixMountMode = typeof FENIX_MOUNT_DENY | typeof FENIX_MOUNT_RO | typeof FENIX_MOUNT_RW

export const FENIX_CORE_EXEC_VM_V1 = 0 as const
export const FENIX_CORE_WASM_EXEC_V1 = 1 as const
export type FenixTargetCore = typeof FENIX_CORE_EXEC_VM_V1 | typeof FENIX_CORE_WASM_EXEC_V1

export const FENIX_BIND_BYTES = 0 as const
export const FENIX_BIND_BYTES_PACK3 = 1 as const
export const FENIX_BIND_DIFF_HUNKS = 2 as const
export const FENIX_BIND_INTS = 3 as const
export const FENIX_BIND_AST_TOKENS = 4 as const
export const FENIX_BIND_STRUCT = 5 as const
export type FenixBindKind =
  | typeof FENIX_BIND_BYTES
  | typeof FENIX_BIND_BYTES_PACK3
  | typeof FENIX_BIND_DIFF_HUNKS
  | typeof FENIX_BIND_INTS
  | typeof FENIX_BIND_AST_TOKENS
  | typeof FENIX_BIND_STRUCT

export const FENIX_MAX_PATH_BYTES = 512
export const FENIX_MAX_RENAME_HOPS = 1000
export const FENIX_EXEC_VM_VAL_MAX = 67_108_864 // 2^26 (PSEC_EV_VALUE_MAX)
export const FENIX_WASM_I32_MIN = -2_147_483_648
export const FENIX_WASM_I32_MAX = 2_147_483_647

export const FENIX_MAX_CALL_MS = 30_000
export const FENIX_MAX_INIT_MS = 60_000
export const FENIX_MAX_CALL_FUEL = 65_536
export const FENIX_MAX_INIT_FUEL = 262_144

export type FenixNsStatus =
  | "ok"
  | "denied"
  | "readonly"
  | "bad_path"
  | "cycle"
  | "overflow"
  | "cell_limit"
  | "value_range"
  | "budget_invalid"
  | "target_mismatch"

export function fenixNsPathSafe(path: string): FenixNsStatus {
  const bytes = Buffer.from(path, "utf8")
  const n = bytes.length
  if (n <= 0 || n > FENIX_MAX_PATH_BYTES) return "bad_path"
  if (bytes[0] === 0x2f || bytes[n - 1] === 0x2f) return "bad_path"
  let segStart = 0
  for (let i = 0; i < n; i++) {
    const c = bytes[i]!
    if (c < 0x20 || c === 0x7f || c === 0x5c) return "bad_path"
    if (c === 0x2f) {
      const segLen = i - segStart
      if (segLen === 0) return "bad_path"
      if (segLen === 1 && bytes[segStart] === 0x2e) return "bad_path"
      if (segLen === 2 && bytes[segStart] === 0x2e && bytes[segStart + 1] === 0x2e) return "bad_path"
      segStart = i + 1
    }
  }
  const tailLen = n - segStart
  if (tailLen === 1 && bytes[segStart] === 0x2e) return "bad_path"
  if (tailLen === 2 && bytes[segStart] === 0x2e && bytes[segStart + 1] === 0x2e) return "bad_path"
  return "ok"
}

export function fenixNsParseMountMode(spec: string): FenixMountMode {
  if (spec.length >= 3 && spec[2] === ":") {
    const prefix = spec.slice(0, 2)
    const rest = spec.slice(3)
    if (prefix === "ro") {
      return fenixNsPathSafe(rest) === "ok" ? FENIX_MOUNT_RO : FENIX_MOUNT_DENY
    }
    if (prefix === "rw") {
      return fenixNsPathSafe(rest) === "ok" ? FENIX_MOUNT_RW : FENIX_MOUNT_DENY
    }
    return FENIX_MOUNT_DENY
  }
  return fenixNsPathSafe(spec) === "ok" ? FENIX_MOUNT_RO : FENIX_MOUNT_DENY
}

export function fenixNsStripMountPrefix(spec: string): string {
  if (spec.length >= 3 && spec[2] === ":" && (spec.startsWith("ro:") || spec.startsWith("rw:"))) {
    return spec.slice(3)
  }
  return spec
}

export function fenixNsCheckMountAccess(
  mode: number,
  wantWrite: boolean,
  path: string
): FenixNsStatus {
  if (fenixNsPathSafe(path) !== "ok") return "bad_path"
  if (mode === FENIX_MOUNT_RO) {
    return wantWrite ? "readonly" : "ok"
  }
  if (mode === FENIX_MOUNT_RW) {
    return "ok"
  }
  return "denied"
}

export function fenixNsCheckRenameHops(hops: number): FenixNsStatus {
  if (!Number.isInteger(hops) || hops < 0) return "bad_path"
  if (hops > FENIX_MAX_RENAME_HOPS) return "cycle"
  return "ok"
}

export function fenixNsValidateBindSlice(
  targetCore: number,
  bindKind: number,
  off: number,
  sliceLen: number,
  fileLen: number
): FenixNsStatus {
  if (
    !Number.isSafeInteger(fileLen) ||
    !Number.isSafeInteger(off) ||
    !Number.isSafeInteger(sliceLen) ||
    fileLen < 0 ||
    off < 0 ||
    sliceLen < 0
  ) {
    return "overflow"
  }
  if (off > fileLen || sliceLen > fileLen - off) {
    return "overflow"
  }
  if (targetCore === FENIX_CORE_EXEC_VM_V1) {
    switch (bindKind) {
      case FENIX_BIND_BYTES:
        return sliceLen > 60 ? "cell_limit" : "ok"
      case FENIX_BIND_BYTES_PACK3:
        return sliceLen > 180 ? "cell_limit" : "ok"
      case FENIX_BIND_DIFF_HUNKS:
        return sliceLen > 15 ? "cell_limit" : "ok"
      case FENIX_BIND_INTS:
        return sliceLen > 60 ? "cell_limit" : "ok"
      case FENIX_BIND_AST_TOKENS:
        return sliceLen > 60 ? "cell_limit" : "ok"
      case FENIX_BIND_STRUCT:
        return sliceLen > 30 ? "cell_limit" : "ok"
      default:
        return "target_mismatch"
    }
  }
  if (targetCore === FENIX_CORE_WASM_EXEC_V1) {
    switch (bindKind) {
      case FENIX_BIND_BYTES:
        return sliceLen > 240 ? "cell_limit" : "ok"
      case FENIX_BIND_BYTES_PACK3:
        return "target_mismatch"
      case FENIX_BIND_DIFF_HUNKS:
        return sliceLen > 63 ? "cell_limit" : "ok"
      case FENIX_BIND_INTS:
        return sliceLen > 250 ? "cell_limit" : "ok"
      case FENIX_BIND_AST_TOKENS:
        return sliceLen > 240 ? "cell_limit" : "ok"
      case FENIX_BIND_STRUCT:
        return sliceLen > 120 ? "cell_limit" : "ok"
      default:
        return "target_mismatch"
    }
  }
  return "target_mismatch"
}

export function fenixNsValidateBindInt(targetCore: number, v: number): FenixNsStatus {
  if (!Number.isSafeInteger(v)) return "value_range"
  if (targetCore === FENIX_CORE_EXEC_VM_V1) {
    return v < -FENIX_EXEC_VM_VAL_MAX || v > FENIX_EXEC_VM_VAL_MAX ? "value_range" : "ok"
  }
  if (targetCore === FENIX_CORE_WASM_EXEC_V1) {
    return v < FENIX_WASM_I32_MIN || v > FENIX_WASM_I32_MAX ? "value_range" : "ok"
  }
  return "target_mismatch"
}

export function fenixNsValidateBudgets(
  initMs: number,
  callMs: number,
  initFuel: number,
  callFuel: number
): FenixNsStatus {
  if (!Number.isInteger(callMs) || callMs <= 0 || callMs > FENIX_MAX_CALL_MS) {
    return "budget_invalid"
  }
  if (!Number.isInteger(callFuel) || callFuel <= 0 || callFuel > FENIX_MAX_CALL_FUEL) {
    return "budget_invalid"
  }
  if (!Number.isInteger(initMs) || initMs < 0 || initMs > FENIX_MAX_INIT_MS) {
    return "budget_invalid"
  }
  if (!Number.isInteger(initFuel) || initFuel < 0 || initFuel > FENIX_MAX_INIT_FUEL) {
    return "budget_invalid"
  }
  return "ok"
}

export function fenixNsValidateDiffHunkStep(
  oldStart: number,
  oldCount: number,
  newStart: number,
  newCount: number,
  minNextOldStart: number,
  runningDelta: number
): FenixNsStatus {
  if (
    !Number.isSafeInteger(oldStart) ||
    !Number.isSafeInteger(oldCount) ||
    !Number.isSafeInteger(newStart) ||
    !Number.isSafeInteger(newCount) ||
    !Number.isSafeInteger(minNextOldStart) ||
    !Number.isSafeInteger(runningDelta)
  ) {
    return "overflow"
  }
  if (minNextOldStart < 1) {
    return "bad_path"
  }
  if (oldStart < minNextOldStart || oldCount < 0 || newCount < 0) {
    return "overflow"
  }
  if (newStart !== oldStart + runningDelta) {
    return "value_range"
  }
  return "ok"
}

/**
 * Overflow-safe checked half-open slice guard (`EXT-A7`):
 * enforces `off >= 0 && len >= 0 && off <= cap && len <= cap - off` without `off + len` wraparound.
 */
export function fenixNsCheckHalfOpenSlice(off: number, len: number, cap: number): FenixNsStatus {
  if (
    !Number.isSafeInteger(off) ||
    !Number.isSafeInteger(len) ||
    !Number.isSafeInteger(cap) ||
    off < 0 ||
    len < 0 ||
    cap < 0 ||
    off > cap ||
    len > cap - off
  ) {
    return "overflow"
  }
  return "ok"
}

export interface FenixMountEntry {
  readonly dstPrefix: string
  readonly srcSpec: string
  readonly mode: FenixMountMode
}

/**
 * Deny-by-default Plan 9 capability bind table (`FenixNS`).
 * Unmounted paths return `"denied"`; bare mounts default to `ro:` (`EXT-A2`).
 */
export class FenixNamespace {
  private readonly mounts: FenixMountEntry[] = []

  mount(srcSpec: string, dstPrefix: string): FenixNsStatus {
    const mode = fenixNsParseMountMode(srcSpec)
    if (mode === FENIX_MOUNT_DENY) return "denied"
    if (fenixNsPathSafe(dstPrefix) !== "ok") return "bad_path"
    const idx = this.mounts.findIndex((m) => m.dstPrefix === dstPrefix)
    const entry: FenixMountEntry = {
      dstPrefix,
      srcSpec: fenixNsStripMountPrefix(srcSpec),
      mode
    }
    if (idx >= 0) {
      this.mounts[idx] = entry
    } else {
      this.mounts.push(entry)
    }
    return "ok"
  }

  unmount(dstPrefix: string): boolean {
    const idx = this.mounts.findIndex((m) => m.dstPrefix === dstPrefix)
    if (idx < 0) return false
    this.mounts.splice(idx, 1)
    return true
  }

  resolve(path: string, wantWrite: boolean): { status: FenixNsStatus; mount?: FenixMountEntry } {
    const ps = fenixNsPathSafe(path)
    if (ps !== "ok") return { status: ps }
    // Longest matching mount prefix wins (Plan 9 bind precedence)
    let best: FenixMountEntry | undefined
    for (const m of this.mounts) {
      if (path === m.dstPrefix || path.startsWith(`${m.dstPrefix}/`)) {
        if (!best || m.dstPrefix.length > best.dstPrefix.length) {
          best = m
        }
      }
    }
    if (!best) return { status: "denied" }
    const st = fenixNsCheckMountAccess(best.mode, wantWrite, path)
    return st === "ok" ? { status: "ok", mount: best } : { status: st }
  }

  clone(): FenixNamespace {
    const copy = new FenixNamespace()
    for (const m of this.mounts) {
      copy.mounts.push({ ...m })
    }
    return copy
  }

  listMounts(): ReadonlyArray<FenixMountEntry> {
    return this.mounts.map((m) => ({ ...m }))
  }
}
