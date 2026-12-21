/**
 * `coax.trust.v1` OS-kernel sidecar confinement extraction, strict-mode audit, and
 * residency/status formatting (`#14957`, `TC-04` / `PBD-08` / `coax#32`).
 *
 * Parses `/server_info` (`sandbox` from `vendor/psionic/psionic/platform/psionic-serve-security.h`
 * plus top-level `coax.trust.v1` fields) for `psionic-code doctor`, `doctorModal.ts`, and `/status`.
 *
 * Pure local leaf module — zero cloud literals and zero circular imports with `localPsionic.ts`.
 */

export const SIDECAR_CONFINEMENT_CONTRACT = "sandbox-trust-v1" as const

const SHA256_HEX_RE = /^[0-9a-fA-F]{64}$/
const ALL_ZERO_SHA256_RE = /^0{64}$/

export interface PsionicServerSandboxInfo {
  readonly confined: boolean
  readonly mechanism: string
  readonly trustManifestSha256: string | null
}

export interface PsionicResidencyInfoLike {
  readonly gpu_resident_bytes?: number | undefined
  readonly host_anon_bytes?: number | undefined
  readonly peak_footprint_bytes?: number | undefined
  readonly in_flight_requests?: number | undefined
  readonly draining?: boolean | undefined
  readonly kernel_cache_hit?: boolean | undefined
  readonly compile_ms?: number | undefined
  readonly kernel_cache_timeout_fallbacks?: number | undefined
  readonly sandbox?:
    | {
        readonly confined: boolean
        readonly mechanism?: string | null | undefined
        readonly trust_manifest_sha256?: string | null | undefined
      }
    | null
    | undefined
  readonly confined?: boolean | undefined
  readonly mechanism?: string | null | undefined
  readonly trust_manifest_sha256?: string | null | undefined
  readonly psionic_wire_versions?: ReadonlyArray<number> | null | undefined
  readonly capabilities?:
    | {
        readonly psionic_wire_v2?: boolean | undefined
      }
    | null
    | undefined
}

export type SidecarConfinementVerdict =
  | "confined_verified"
  | "confined_unpinned_manifest"
  | "unconfined"
  | "unreported"

export interface SidecarConfinementAuditOptions {
  readonly port?: number | undefined
  readonly providerName?: string | undefined
  readonly expectedBinaryName?: string | undefined
  readonly strictConfinement?: boolean | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly settingsStrictConfinement?: boolean | undefined
}

export interface SidecarConfinementAuditResult {
  readonly contract: typeof SIDECAR_CONFINEMENT_CONTRACT
  readonly status: "pass" | "warn"
  readonly verdict: SidecarConfinementVerdict
  readonly strictMode: boolean
  readonly confined: boolean | null
  readonly mechanism: string
  readonly trustManifestSha256: string | null
  readonly validTrustManifest: boolean
  readonly badge: string
  readonly detailLine?: string | undefined
  readonly warningReason?: string | undefined
  readonly remediation?: string | undefined
}

function asPlainObject(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined
  return value as Record<string, unknown>
}

export function isValidTrustManifestSha256(
  digest: string | null | undefined
): digest is string {
  if (typeof digest !== "string") return false
  const trimmed = digest.trim()
  return SHA256_HEX_RE.test(trimmed) && !ALL_ZERO_SHA256_RE.test(trimmed)
}

export function isStrictSidecarConfinementEnabled(options: {
  readonly strictConfinement?: boolean | undefined
  readonly settingsStrictConfinement?: boolean | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
} = {}): boolean {
  if (options.strictConfinement !== undefined) {
    return options.strictConfinement === true
  }
  const env = options.env ?? process.env
  const rawEnv = (
    env["PSIONIC_STRICT_CONFINEMENT"] ?? env["OA_PSIONIC_STRICT_CONFINEMENT"]
  )
    ?.trim()
    .toLowerCase()
  if (rawEnv === "1" || rawEnv === "true" || rawEnv === "on" || rawEnv === "yes") {
    return true
  }
  if (rawEnv === "0" || rawEnv === "false" || rawEnv === "off" || rawEnv === "no") {
    return false
  }
  return options.settingsStrictConfinement === true
}

/**
 * Extracts `confined`, `mechanism`, and `trust_manifest_sha256` from `/server_info`
 * (`sandbox` object from `psionic-serve-security.h:979` or top-level / `coax_trust` `coax.trust.v1` fields).
 */
export function extractPsionicSidecarConfinement(
  rawInfo: unknown
): PsionicServerSandboxInfo | undefined {
  const rec = asPlainObject(rawInfo)
  if (!rec) return undefined

  const sb = asPlainObject(rec["sandbox"]) ?? asPlainObject(rec["coax_trust"])
  const confinedVal =
    typeof sb?.["confined"] === "boolean"
      ? sb["confined"]
      : typeof rec["confined"] === "boolean"
        ? rec["confined"]
        : undefined
  if (confinedVal === undefined) return undefined

  const rawMech =
    sb?.["mechanism"] ??
    rec["sandbox_mechanism"] ??
    rec["mechanism"]
  const mechanism =
    typeof rawMech === "string" && rawMech.trim().length > 0 ? rawMech.trim() : "none"

  const rawSha =
    sb?.["trust_manifest_sha256"] ??
    sb?.["trustManifestSha256"] ??
    rec["trust_manifest_sha256"] ??
    rec["trustManifestSha256"]
  const trustManifestSha256 =
    typeof rawSha === "string" && rawSha.trim().length > 0 ? rawSha.trim() : null

  return {
    confined: confinedVal,
    mechanism,
    trustManifestSha256
  }
}

export function supportsPsionicWireV2FromServerInfo(
  info: PsionicResidencyInfoLike | undefined
): boolean {
  if (!info) return false
  if (info.capabilities?.psionic_wire_v2 === true) return true
  if (Array.isArray(info.psionic_wire_versions)) {
    return info.psionic_wire_versions.includes(2)
  }
  return false
}

export function formatPsionicSandboxSummary(
  info: PsionicResidencyInfoLike | undefined
): string | undefined {
  const sb = extractPsionicSidecarConfinement(info)
  if (!sb) return undefined
  const mech = sb.mechanism || "none"
  const shortTrust = isValidTrustManifestSha256(sb.trustManifestSha256)
    ? ` · trust:${sb.trustManifestSha256.slice(0, 12)}`
    : ""
  if (sb.confined) {
    const base = mech !== "none" ? `confined:${mech}` : "confined"
    return `${base}${shortTrust}`
  }
  const unconf = mech !== "none" ? `unconfined:${mech}` : "unconfined"
  return `${unconf}${shortTrust}`
}

export function formatBytesHumanCompact(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B"
  const gib = 1024 ** 3
  const mib = 1024 * 1024
  const kib = 1024
  if (bytes >= gib) return `${(bytes / gib).toFixed(2)} GiB`
  if (bytes >= mib) return `${(bytes / mib).toFixed(1)} MiB`
  if (bytes >= kib) return `${(bytes / kib).toFixed(1)} KiB`
  return `${Math.round(bytes)} B`
}

export function formatPsionicResidencySummary(
  info: PsionicResidencyInfoLike | undefined
): string | undefined {
  if (!info) return undefined
  const parts: Array<string> = []
  if (typeof info.gpu_resident_bytes === "number" && Number.isFinite(info.gpu_resident_bytes)) {
    parts.push(`gpu ${formatBytesHumanCompact(info.gpu_resident_bytes)}`)
  }
  if (typeof info.host_anon_bytes === "number" && Number.isFinite(info.host_anon_bytes)) {
    parts.push(`host anon ${formatBytesHumanCompact(info.host_anon_bytes)}`)
  }
  if (
    typeof info.peak_footprint_bytes === "number" &&
    Number.isFinite(info.peak_footprint_bytes)
  ) {
    parts.push(`peak ${formatBytesHumanCompact(info.peak_footprint_bytes)}`)
  }
  if (
    typeof info.in_flight_requests === "number" &&
    Number.isFinite(info.in_flight_requests)
  ) {
    parts.push(`in-flight ${Math.max(0, Math.trunc(info.in_flight_requests))}`)
  }
  if (info.draining === true) {
    parts.push("draining")
  }
  if (typeof info.kernel_cache_hit === "boolean") {
    parts.push(info.kernel_cache_hit ? "kernel-cache hit" : "kernel-cache cold")
  }
  if (
    typeof info.compile_ms === "number" &&
    Number.isFinite(info.compile_ms) &&
    info.compile_ms > 0
  ) {
    parts.push(`compile ${Math.round(info.compile_ms)}ms`)
  }
  if (
    typeof info.kernel_cache_timeout_fallbacks === "number" &&
    Number.isFinite(info.kernel_cache_timeout_fallbacks) &&
    info.kernel_cache_timeout_fallbacks > 0
  ) {
    parts.push(`cache-timeout-fallbacks ${Math.trunc(info.kernel_cache_timeout_fallbacks)}`)
  }
  const sandboxSummary = formatPsionicSandboxSummary(info)
  if (sandboxSummary) {
    parts.push(sandboxSummary)
  }
  return parts.length > 0 ? parts.join(" · ") : undefined
}

/**
 * Evaluates a live local sidecar's `/server_info` against the `coax.trust.v1` kernel confinement
 * contract, returning `"warn"` with actionable remediation when `confined === false` or when
 * `trust_manifest_sha256` / `sandbox` is missing under strict confinement mode.
 */
export function auditSidecarConfinement(
  info: unknown,
  options: SidecarConfinementAuditOptions = {}
): SidecarConfinementAuditResult {
  const strictMode = isStrictSidecarConfinementEnabled({
    strictConfinement: options.strictConfinement,
    settingsStrictConfinement: options.settingsStrictConfinement,
    env: options.env
  })
  const portPrefix = options.port !== undefined ? `:${options.port} ` : ""
  const portTarget = options.port !== undefined ? `:${options.port}` : "local sidecar"
  const binaryLabel = options.expectedBinaryName ?? "psionic-qwen4-serve"
  const extracted = extractPsionicSidecarConfinement(info)

  if (!extracted) {
    if (strictMode) {
      return {
        contract: SIDECAR_CONFINEMENT_CONTRACT,
        status: "warn",
        verdict: "unreported",
        strictMode,
        confined: null,
        mechanism: "none",
        trustManifestSha256: null,
        validTrustManifest: false,
        badge: "unconfined:unreported",
        detailLine: `${portPrefix}sandbox: confined=unreported · mechanism=none · trust_manifest_sha256=null`,
        warningReason: `${portTarget} did not report sandbox-trust-v1 confinement in /server_info (strict confinement active)`,
        remediation: `Upgrade ${binaryLabel} to a Coax sandbox-trust-v1 build exposing /server_info.sandbox, or run 'psionic-code setup'.`
      }
    }
    return {
      contract: SIDECAR_CONFINEMENT_CONTRACT,
      status: "pass",
      verdict: "unreported",
      strictMode,
      confined: null,
      mechanism: "none",
      trustManifestSha256: null,
      validTrustManifest: false,
      badge: "unreported"
    }
  }

  const validTrust = isValidTrustManifestSha256(extracted.trustManifestSha256)
  const trustLabel = extracted.trustManifestSha256 ?? "null"
  const detailLine = `${portPrefix}sandbox: confined=${String(extracted.confined)} · mechanism=${extracted.mechanism} · trust_manifest_sha256=${trustLabel}`

  if (!extracted.confined) {
    const badge =
      extracted.mechanism !== "none" ? `unconfined:${extracted.mechanism}` : "unconfined"
    return {
      contract: SIDECAR_CONFINEMENT_CONTRACT,
      status: "warn",
      verdict: "unconfined",
      strictMode,
      confined: false,
      mechanism: extracted.mechanism,
      trustManifestSha256: extracted.trustManifestSha256,
      validTrustManifest: validTrust,
      badge,
      detailLine,
      warningReason: `${portTarget} running unconfined (confined=false, mechanism=${extracted.mechanism})`,
      remediation: `Stop the unconfined ${binaryLabel} process on ${portTarget} and relaunch ~/.openagents/bin/${binaryLabel} without '--no-sandbox' so Coax sandbox-trust-v1 OS kernel confinement (Seatbelt / Landlock+seccomp-bpf) engages.`
    }
  }

  const shortTrust = validTrust ? ` · trust:${extracted.trustManifestSha256!.slice(0, 12)}` : ""
  const baseBadge =
    extracted.mechanism !== "none" ? `confined:${extracted.mechanism}` : "confined"
  const badge = `${baseBadge}${shortTrust}`

  if (!validTrust && strictMode) {
    return {
      contract: SIDECAR_CONFINEMENT_CONTRACT,
      status: "warn",
      verdict: "confined_unpinned_manifest",
      strictMode,
      confined: true,
      mechanism: extracted.mechanism,
      trustManifestSha256: extracted.trustManifestSha256,
      validTrustManifest: false,
      badge,
      detailLine,
      warningReason: `${portTarget} missing valid 64-hex sandbox-trust-v1 trust_manifest_sha256 in strict confinement mode`,
      remediation: `Rebuild or update ${binaryLabel} with Coax sandbox-trust-v1 ('coax-notes-gate.sh') so /server_info binds trust_manifest_sha256.`
    }
  }

  return {
    contract: SIDECAR_CONFINEMENT_CONTRACT,
    status: "pass",
    verdict: validTrust ? "confined_verified" : "confined_unpinned_manifest",
    strictMode,
    confined: true,
    mechanism: extracted.mechanism,
    trustManifestSha256: extracted.trustManifestSha256,
    validTrustManifest: validTrust,
    badge,
    detailLine
  }
}
