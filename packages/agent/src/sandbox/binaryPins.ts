/**
 * Stat-cached TOFU SHA-256 host-binary pinning (`PBD-03`, `#14915`).
 *
 * Persists a `0o600` JSON pin store at `~/.openagents/psionic-code/binary-pins.json`
 * (overridable via `pinsFilePath`) with schema `"psionic.binary-pins.v1"` for
 * `"sandbox-exec" | "bwrap" | "git" | "gh" | "socat"`.
 *
 * - Steady-state fast path: `< 1 ms` `stat` metadata verification (`0` re-hashing when
 *   `(dev, ino, size, mtimeMs, ctimeMs)` and resolved candidate `realpath` match).
 * - Fail-closed drift & `$PATH`-spoof defense: raises typed `BinaryPinDriftError`
 *   if `$PATH` resolves a different `realpath` (e.g., trojan `git` or `bwrap` earlier
 *   on `$PATH`) or `sha256` mutates on metadata change, requiring explicit owner re-trust
 *   (`repinHostBinary` via `PermissionService`).
 */
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { performance } from "node:perf_hooks"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

export const BINARY_PINS_SCHEMA_VERSION = "psionic.binary-pins.v1" as const

export const PINNED_HOST_BINARY_NAMES = [
  "sandbox-exec",
  "bwrap",
  "git",
  "gh",
  "socat"
] as const

export const PinnedHostBinaryName = Schema.Literals(PINNED_HOST_BINARY_NAMES)
export type PinnedHostBinaryName = typeof PinnedHostBinaryName.Type

export interface HostBinaryPinRecord {
  readonly realpath: string
  readonly dev: number
  readonly ino: number
  readonly size: number
  readonly mtimeMs: number
  readonly ctimeMs: number
  readonly sha256: string
  readonly pinnedAt: string
}

export const HostBinaryPinRecord = Schema.Struct({
  realpath: Schema.NonEmptyString,
  dev: Schema.Finite,
  ino: Schema.Finite,
  size: Schema.Finite,
  mtimeMs: Schema.Finite,
  ctimeMs: Schema.Finite,
  sha256: Schema.String,
  pinnedAt: Schema.NonEmptyString
})

export interface HostBinaryPinsDocument {
  readonly schema: typeof BINARY_PINS_SCHEMA_VERSION
  readonly pins: Readonly<Partial<Record<PinnedHostBinaryName, HostBinaryPinRecord>>>
}

export const BinaryPinDriftReason = Schema.Literals([
  "realpath_mismatch",
  "sha256_mismatch",
  "corrupt_pin_store",
  "binary_missing"
])
export type BinaryPinDriftReason = typeof BinaryPinDriftReason.Type

export class BinaryPinDriftError extends Schema.TaggedError<BinaryPinDriftError>()(
  "BinaryPinDriftError",
  {
    binaryName: PinnedHostBinaryName,
    reason: BinaryPinDriftReason,
    expectedRealpath: Schema.optionalKey(Schema.String),
    actualRealpath: Schema.optionalKey(Schema.String),
    expectedSha256: Schema.optionalKey(Schema.String),
    actualSha256: Schema.optionalKey(Schema.String),
    pinsFilePath: Schema.String,
    message: Schema.String
  }
) {}

export interface ResolveHostBinaryCandidateOptions {
  readonly overridePath?: string | undefined
  readonly pathEnv?: string | undefined
  readonly excludeDirs?: ReadonlyArray<string> | undefined
  readonly platform?: NodeJS.Platform | undefined
  readonly useStandardFallbacks?: boolean | undefined
}

export interface ResolvedHostBinaryCandidate {
  readonly candidatePath: string
  readonly realpath: string
}

export interface VerifyHostBinaryOptions extends ResolveHostBinaryCandidateOptions {
  readonly pinsFilePath?: string | undefined
  readonly homeDir?: string | undefined
  readonly allowMissing?: boolean | undefined
  readonly nowIso?: string | undefined
}

export type HostBinaryVerificationStatus =
  | "pinned_tofu"
  | "verified_stat_cache"
  | "verified_rehashed"

export interface HostBinaryVerificationResult {
  readonly binaryName: PinnedHostBinaryName
  readonly candidatePath: string
  readonly record: HostBinaryPinRecord
  readonly status: HostBinaryVerificationStatus
  readonly rehashed: boolean
  readonly elapsedMs: number
}

interface CachedPinsStoreEntry {
  readonly dev: number
  readonly ino: number
  readonly size: number
  readonly mtimeMs: number
  readonly ctimeMs: number
  readonly doc: HostBinaryPinsDocument
}

const pinsStoreMemoryCache = new Map<string, CachedPinsStoreEntry>()

const STANDARD_POSIX_FALLBACK_DIRS: ReadonlyArray<string> = [
  "/usr/bin",
  "/bin",
  "/usr/local/bin",
  "/opt/homebrew/bin"
]

const decodePinRecordOption = Schema.decodeUnknownOption(HostBinaryPinRecord)

export function clearBinaryPinsMemoryCacheForTests(): void {
  pinsStoreMemoryCache.clear()
}

export function resolveDefaultBinaryPinsPath(homeDir: string = os.homedir()): string {
  return path.join(homeDir, ".openagents", "psionic-code", "binary-pins.json")
}

export function resolveEffectiveBinaryPinsPath(options?: {
  readonly pinsFilePath?: string | undefined
  readonly homeDir?: string | undefined
}): string {
  if (options?.pinsFilePath && options.pinsFilePath.trim().length > 0) {
    return path.resolve(options.pinsFilePath)
  }
  return resolveDefaultBinaryPinsPath(options?.homeDir ?? os.homedir())
}

function safeRealpathOrNull(p: string): string | null {
  try {
    return fs.realpathSync.native(p)
  } catch {
    return null
  }
}

function isSameOrSubpath(childPath: string, parentPath: string): boolean {
  if (childPath === parentPath) return true
  const prefix = parentPath.endsWith(path.sep) ? parentPath : `${parentPath}${path.sep}`
  return childPath.startsWith(prefix)
}

function isExecutableRegularFile(filePath: string, platform: NodeJS.Platform): boolean {
  try {
    const st = fs.statSync(filePath)
    if (!st.isFile()) return false
    if (platform === "win32") return true
    return (st.mode & 0o111) !== 0
  } catch {
    return false
  }
}

function computeFileSha256Sync(filePath: string): string {
  const bytes = fs.readFileSync(filePath)
  return crypto.createHash("sha256").update(bytes).digest("hex")
}

function isValidSha256Hex(raw: string): boolean {
  return /^[0-9a-f]{64}$/i.test(raw)
}

function isPinnedBinaryName(key: string): key is PinnedHostBinaryName {
  return (PINNED_HOST_BINARY_NAMES as ReadonlyArray<string>).includes(key)
}

/**
 * Resolve a host binary candidate without shelling out to `which`, inspecting `$PATH`
 * in strict left-to-right order so any trojan prepended to `$PATH` is surfaced immediately
 * for pin verification while skipping OpenAgents-managed shim/launcher directories.
 */
export function resolveHostBinaryCandidateSync(
  binaryName: PinnedHostBinaryName,
  options?: ResolveHostBinaryCandidateOptions
): ResolvedHostBinaryCandidate | undefined {
  const platform = options?.platform ?? process.platform
  if (platform === "win32") return undefined

  if (options?.overridePath && options.overridePath.trim().length > 0) {
    const rawOverride = options.overridePath.trim()
    if (!isExecutableRegularFile(rawOverride, platform)) return undefined
    const real = safeRealpathOrNull(rawOverride)
    return real ? { candidatePath: rawOverride, realpath: real } : undefined
  }

  const excludedCanon = new Set<string>()
  for (const rawEx of options?.excludeDirs ?? []) {
    if (!rawEx || rawEx.trim().length === 0) continue
    const absEx = path.resolve(rawEx)
    excludedCanon.add(absEx)
    const realEx = safeRealpathOrNull(absEx)
    if (realEx) excludedCanon.add(realEx)
  }

  const isExcludedDir = (dirPath: string): boolean => {
    const abs = path.resolve(dirPath)
    for (const ex of excludedCanon) {
      if (isSameOrSubpath(abs, ex)) return true
    }
    const real = safeRealpathOrNull(abs)
    if (real) {
      for (const ex of excludedCanon) {
        if (isSameOrSubpath(real, ex)) return true
      }
    }
    return false
  }

  const rawPathEnv = options?.pathEnv ?? process.env["PATH"] ?? ""
  const searchDirs: Array<string> = []
  const seenDirs = new Set<string>()

  for (const rawSeg of rawPathEnv.split(path.delimiter)) {
    const seg = rawSeg.trim()
    if (!seg || seenDirs.has(seg)) continue
    seenDirs.add(seg)
    if (isExcludedDir(seg)) continue
    searchDirs.push(seg)
  }

  if (options?.useStandardFallbacks !== false) {
    for (const stdDir of STANDARD_POSIX_FALLBACK_DIRS) {
      if (!seenDirs.has(stdDir) && !isExcludedDir(stdDir)) {
        seenDirs.add(stdDir)
        searchDirs.push(stdDir)
      }
    }
  }

  for (const dir of searchDirs) {
    const candidate = path.join(dir, binaryName)
    if (!isExecutableRegularFile(candidate, platform)) continue
    const real = safeRealpathOrNull(candidate)
    if (!real) continue
    let candidateRealExcluded = false
    for (const ex of excludedCanon) {
      if (isSameOrSubpath(real, ex)) {
        candidateRealExcluded = true
        break
      }
    }
    if (candidateRealExcluded) continue
    return { candidatePath: candidate, realpath: real }
  }

  return undefined
}

export function loadBinaryPinsDocumentSync(
  pinsFilePath: string,
  forBinary: PinnedHostBinaryName = "git"
): HostBinaryPinsDocument {
  const resolvedStorePath = path.resolve(pinsFilePath)
  let st: fs.Stats | undefined
  try {
    st = fs.statSync(resolvedStorePath)
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code
    if (code === "ENOENT") {
      pinsStoreMemoryCache.delete(resolvedStorePath)
      return { schema: BINARY_PINS_SCHEMA_VERSION, pins: {} }
    }
    throw new BinaryPinDriftError({
      binaryName: forBinary,
      reason: "corrupt_pin_store",
      pinsFilePath: resolvedStorePath,
      message: `Unable to stat host binary pin store at '${resolvedStorePath}': ${err instanceof Error ? err.message : String(err)}`
    })
  }

  if (!st.isFile()) {
    throw new BinaryPinDriftError({
      binaryName: forBinary,
      reason: "corrupt_pin_store",
      pinsFilePath: resolvedStorePath,
      message: `Host binary pin store '${resolvedStorePath}' is not a regular file.`
    })
  }

  const cached = pinsStoreMemoryCache.get(resolvedStorePath)
  if (
    cached !== undefined &&
    cached.dev === st.dev &&
    cached.ino === st.ino &&
    cached.size === st.size &&
    cached.mtimeMs === st.mtimeMs &&
    cached.ctimeMs === st.ctimeMs
  ) {
    return cached.doc
  }

  let parsedUnknown: unknown
  try {
    const rawText = fs.readFileSync(resolvedStorePath, "utf8")
    parsedUnknown = JSON.parse(rawText)
  } catch (err) {
    throw new BinaryPinDriftError({
      binaryName: forBinary,
      reason: "corrupt_pin_store",
      pinsFilePath: resolvedStorePath,
      message: `Corrupt JSON in host binary pin store '${resolvedStorePath}': ${err instanceof Error ? err.message : String(err)}`
    })
  }

  if (typeof parsedUnknown !== "object" || parsedUnknown === null || Array.isArray(parsedUnknown)) {
    throw new BinaryPinDriftError({
      binaryName: forBinary,
      reason: "corrupt_pin_store",
      pinsFilePath: resolvedStorePath,
      message: `Host binary pin store '${resolvedStorePath}' must contain a JSON object.`
    })
  }

  const rec = parsedUnknown as Record<string, unknown>
  if (rec["schema"] !== BINARY_PINS_SCHEMA_VERSION) {
    throw new BinaryPinDriftError({
      binaryName: forBinary,
      reason: "corrupt_pin_store",
      pinsFilePath: resolvedStorePath,
      message: `Unsupported host binary pin store schema '${String(rec["schema"])}' in '${resolvedStorePath}' (expected '${BINARY_PINS_SCHEMA_VERSION}').`
    })
  }

  const rawPins = rec["pins"]
  if (typeof rawPins !== "object" || rawPins === null || Array.isArray(rawPins)) {
    throw new BinaryPinDriftError({
      binaryName: forBinary,
      reason: "corrupt_pin_store",
      pinsFilePath: resolvedStorePath,
      message: `Host binary pin store '${resolvedStorePath}' has invalid 'pins' map.`
    })
  }

  const validatedPins: Partial<Record<PinnedHostBinaryName, HostBinaryPinRecord>> = {}
  for (const [k, v] of Object.entries(rawPins as Record<string, unknown>)) {
    if (v === undefined) continue
    if (!isPinnedBinaryName(k)) {
      throw new BinaryPinDriftError({
        binaryName: forBinary,
        reason: "corrupt_pin_store",
        pinsFilePath: resolvedStorePath,
        message: `Unknown binary key '${k}' in host binary pin store '${resolvedStorePath}'.`
      })
    }
    const decoded = decodePinRecordOption(v)
    if (Option.isNone(decoded) || !isValidSha256Hex(decoded.value.sha256)) {
      throw new BinaryPinDriftError({
        binaryName: k,
        reason: "corrupt_pin_store",
        pinsFilePath: resolvedStorePath,
        message: `Malformed pin entry for '${k}' in '${resolvedStorePath}'.`
      })
    }
    validatedPins[k] = {
      ...decoded.value,
      sha256: decoded.value.sha256.toLowerCase()
    }
  }

  const doc: HostBinaryPinsDocument = {
    schema: BINARY_PINS_SCHEMA_VERSION,
    pins: validatedPins
  }

  pinsStoreMemoryCache.set(resolvedStorePath, {
    dev: st.dev,
    ino: st.ino,
    size: st.size,
    mtimeMs: st.mtimeMs,
    ctimeMs: st.ctimeMs,
    doc
  })

  return doc
}

function writeBinaryPinsDocumentSync(
  pinsFilePath: string,
  doc: HostBinaryPinsDocument,
  options?: { readonly mergeExisting?: boolean | undefined }
): void {
  const resolvedStorePath = path.resolve(pinsFilePath)
  const dir = path.dirname(resolvedStorePath)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  let mergedDoc = doc
  if (options?.mergeExisting !== false) {
    try {
      if (fs.existsSync(resolvedStorePath)) {
        const diskDoc = loadBinaryPinsDocumentSync(resolvedStorePath)
        mergedDoc = {
          schema: BINARY_PINS_SCHEMA_VERSION,
          pins: {
            ...diskDoc.pins,
            ...doc.pins
          }
        }
      }
    } catch {
      // Preserve caller's validated `doc` if concurrent read fails
    }
  }
  const tmpPath = `${resolvedStorePath}.tmp.${process.pid}.${crypto.randomBytes(6).toString("hex")}`
  const serialized = `${JSON.stringify(mergedDoc, null, 2)}\n`
  try {
    fs.writeFileSync(tmpPath, serialized, { encoding: "utf8", mode: 0o600 })
    if (process.platform !== "win32") {
      fs.chmodSync(tmpPath, 0o600)
    }
    fs.renameSync(tmpPath, resolvedStorePath)
    if (process.platform !== "win32") {
      fs.chmodSync(resolvedStorePath, 0o600)
    }
    const st = fs.statSync(resolvedStorePath)
    pinsStoreMemoryCache.set(resolvedStorePath, {
      dev: st.dev,
      ino: st.ino,
      size: st.size,
      mtimeMs: st.mtimeMs,
      ctimeMs: st.ctimeMs,
      doc: mergedDoc
    })
  } finally {
    try {
      if (fs.existsSync(tmpPath)) {
        fs.rmSync(tmpPath, { force: true })
      }
    } catch {
      // Ignore best-effort temp cleanup errors
    }
  }
}

/**
 * Verify a host binary against the `0o600` TOFU SHA-256 pin store, pinning on first use
 * and using a `< 1 ms` `stat` metadata fast path (`0` re-hashing) on steady-state spawns.
 *
 * Throws `BinaryPinDriftError` (fail-closed) if `$PATH` resolves a different `realpath`
 * or if the binary's `SHA-256` digest changed after metadata drift.
 */
export function verifyOrPinHostBinarySync(
  binaryName: PinnedHostBinaryName,
  options?: VerifyHostBinaryOptions
): HostBinaryVerificationResult | undefined {
  const t0 = performance.now()
  const pinsFilePath = resolveEffectiveBinaryPinsPath(options)
  const store = loadBinaryPinsDocumentSync(pinsFilePath, binaryName)
  const pinned = store.pins[binaryName]

  const candidate = resolveHostBinaryCandidateSync(binaryName, options)
  if (!candidate) {
    if (options?.allowMissing) {
      return undefined
    }
    throw new BinaryPinDriftError({
      binaryName,
      reason: "binary_missing",
      ...(pinned ? { expectedRealpath: pinned.realpath, expectedSha256: pinned.sha256 } : {}),
      pinsFilePath,
      message: `Required host binary '${binaryName}' could not be resolved on PATH.`
    })
  }

  const st = fs.statSync(candidate.realpath)

  if (!pinned) {
    const sha256 = computeFileSha256Sync(candidate.realpath)
    const record: HostBinaryPinRecord = {
      realpath: candidate.realpath,
      dev: st.dev,
      ino: st.ino,
      size: st.size,
      mtimeMs: st.mtimeMs,
      ctimeMs: st.ctimeMs,
      sha256,
      pinnedAt: options?.nowIso ?? new Date().toISOString()
    }
    const nextDoc: HostBinaryPinsDocument = {
      schema: BINARY_PINS_SCHEMA_VERSION,
      pins: {
        ...store.pins,
        [binaryName]: record
      }
    }
    writeBinaryPinsDocumentSync(pinsFilePath, nextDoc)
    return {
      binaryName,
      candidatePath: candidate.candidatePath,
      record,
      status: "pinned_tofu",
      rehashed: true,
      elapsedMs: performance.now() - t0
    }
  }

  if (candidate.realpath !== pinned.realpath) {
    throw new BinaryPinDriftError({
      binaryName,
      reason: "realpath_mismatch",
      expectedRealpath: pinned.realpath,
      actualRealpath: candidate.realpath,
      expectedSha256: pinned.sha256,
      pinsFilePath,
      message: `Host binary '${binaryName}' resolved to unexpected realpath '${candidate.realpath}' (pinned '${pinned.realpath}'). Refusing execution until owner re-trusts binary via PermissionService.repinHostBinary.`
    })
  }

  if (
    st.dev === pinned.dev &&
    st.ino === pinned.ino &&
    st.size === pinned.size &&
    st.mtimeMs === pinned.mtimeMs &&
    st.ctimeMs === pinned.ctimeMs
  ) {
    return {
      binaryName,
      candidatePath: candidate.candidatePath,
      record: pinned,
      status: "verified_stat_cache",
      rehashed: false,
      elapsedMs: performance.now() - t0
    }
  }

  const actualSha256 = computeFileSha256Sync(candidate.realpath)
  if (actualSha256 !== pinned.sha256) {
    throw new BinaryPinDriftError({
      binaryName,
      reason: "sha256_mismatch",
      expectedRealpath: pinned.realpath,
      actualRealpath: candidate.realpath,
      expectedSha256: pinned.sha256,
      actualSha256,
      pinsFilePath,
      message: `Host binary '${binaryName}' at '${candidate.realpath}' failed SHA-256 pin verification (expected ${pinned.sha256}, got ${actualSha256}). Refusing execution until owner re-trusts binary via PermissionService.repinHostBinary.`
    })
  }

  const refreshedRecord: HostBinaryPinRecord = {
    realpath: candidate.realpath,
    dev: st.dev,
    ino: st.ino,
    size: st.size,
    mtimeMs: st.mtimeMs,
    ctimeMs: st.ctimeMs,
    sha256: actualSha256,
    pinnedAt: pinned.pinnedAt
  }
  const nextDoc: HostBinaryPinsDocument = {
    schema: BINARY_PINS_SCHEMA_VERSION,
    pins: {
      ...store.pins,
      [binaryName]: refreshedRecord
    }
  }
  writeBinaryPinsDocumentSync(pinsFilePath, nextDoc)
  return {
    binaryName,
    candidatePath: candidate.candidatePath,
    record: refreshedRecord,
    status: "verified_rehashed",
    rehashed: true,
    elapsedMs: performance.now() - t0
  }
}

export const verifyOrPinHostBinaryEffect = Effect.fn("Sandbox.BinaryPins.verifyOrPinHostBinary")(
  function* (binaryName: PinnedHostBinaryName, options?: VerifyHostBinaryOptions) {
    return yield* Effect.try({
      try: () => verifyOrPinHostBinarySync(binaryName, options),
      catch: (err) =>
        err instanceof BinaryPinDriftError
          ? err
          : new BinaryPinDriftError({
              binaryName,
              reason: "corrupt_pin_store",
              pinsFilePath: resolveEffectiveBinaryPinsPath(options),
              message: err instanceof Error ? err.message : String(err)
            })
    })
  }
)

export interface RepinHostBinaryOptions extends ResolveHostBinaryCandidateOptions {
  readonly pinsFilePath?: string | undefined
  readonly homeDir?: string | undefined
  readonly nowIso?: string | undefined
}

/**
 * Explicitly re-trust and overwrite the stored TOFU pin for `binaryName`
 * (invoked only by owner-authorized `PermissionService.repinHostBinary`).
 */
export function repinHostBinarySync(
  binaryName: PinnedHostBinaryName,
  options?: RepinHostBinaryOptions
): HostBinaryPinRecord {
  const pinsFilePath = resolveEffectiveBinaryPinsPath(options)
  let existingPins: Readonly<Partial<Record<PinnedHostBinaryName, HostBinaryPinRecord>>> = {}
  try {
    existingPins = loadBinaryPinsDocumentSync(pinsFilePath, binaryName).pins
  } catch (err) {
    if (!(err instanceof BinaryPinDriftError) || err.reason !== "corrupt_pin_store") {
      throw err
    }
    existingPins = {}
  }

  const candidate = resolveHostBinaryCandidateSync(binaryName, options)
  if (!candidate) {
    throw new BinaryPinDriftError({
      binaryName,
      reason: "binary_missing",
      pinsFilePath,
      message: `Cannot repin host binary '${binaryName}': executable not found.`
    })
  }

  const st = fs.statSync(candidate.realpath)
  const sha256 = computeFileSha256Sync(candidate.realpath)
  const record: HostBinaryPinRecord = {
    realpath: candidate.realpath,
    dev: st.dev,
    ino: st.ino,
    size: st.size,
    mtimeMs: st.mtimeMs,
    ctimeMs: st.ctimeMs,
    sha256,
    pinnedAt: options?.nowIso ?? new Date().toISOString()
  }
  const nextDoc: HostBinaryPinsDocument = {
    schema: BINARY_PINS_SCHEMA_VERSION,
    pins: {
      ...existingPins,
      [binaryName]: record
    }
  }
  writeBinaryPinsDocumentSync(pinsFilePath, nextDoc)
  return record
}

export const repinHostBinaryEffect = Effect.fn("Sandbox.BinaryPins.repinHostBinary")(function* (
  binaryName: PinnedHostBinaryName,
  options?: RepinHostBinaryOptions
) {
  return yield* Effect.try({
    try: () => repinHostBinarySync(binaryName, options),
    catch: (err) =>
      err instanceof BinaryPinDriftError
        ? err
        : new BinaryPinDriftError({
            binaryName,
            reason: "corrupt_pin_store",
            pinsFilePath: resolveEffectiveBinaryPinsPath(options),
            message: err instanceof Error ? err.message : String(err)
          })
  })
})
