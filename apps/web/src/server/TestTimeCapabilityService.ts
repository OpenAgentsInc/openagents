import {
  createHash,
  createHmac,
  generateKeyPairSync,
  randomUUID,
  sign as cryptoSign,
  timingSafeEqual,
  verify as cryptoVerify,
  type KeyObject
} from "node:crypto"
import vm from "node:vm"
import { Clock, Context, Data, Effect, Layer } from "effect"
import {
  CAPABILITY_EFFECT_KINDS,
  type CapabilityAdmissionRequest,
  type CapabilityAuthDenialCode,
  type CapabilityDefinition,
  type CapabilityEffectKind,
  type CapabilityEffects,
  type CapabilityEffectsPatch,
  type CapabilityEffectScope,
  type CapabilityEvalCase,
  type CapabilityEvalCaseResult,
  type CapabilityEvalRunRecord,
  type CapabilityExecutionReceipt,
  type CapabilityGrantV1,
  type CapabilitySummaryItem,
  type DraftCapabilityRequest,
  type SignedCapabilityManifest,
  canonicalizeJson,
  checkGrantAuthorizesEffect,
  detectManifestSensitiveLeaks,
  extractManifestDigestPayload,
  extractScopeFromEffects,
  intersectCapabilityEffects,
  intersectScopes,
  normalizeCapabilityEffects,
  scrubManifestText
} from "@openagentsinc/shared/capability-grants.ts"
import {
  CapabilityGrantError,
  CapabilityGrantService,
  type CapabilityGrantServiceApi
} from "./CapabilityGrantService.ts"

/**
 * Test-Time Capabilities Orchestration Service (ADE-5).
 *
 * Implements the full Episode 289 + NIP-CAP + NIP-EVAL + NIP-EXT lifecycle:
 *   1. `draftCapability`            — draft definition + eval cases (status: "draft", NOT executable)
 *   2. `runCapabilityEvals`         — issues a bounded `evaluation` grant (zero operational writes,
 *                                     isolated deterministic runner with zero host `process`/`fs`),
 *                                     runs every eval case, revokes the ephemeral eval grant,
 *                                     records `CapabilityEvalRunRecord`
 *   3. `requestOperationalAdmission`— HARD INVARIANT: refuses if no passing eval exists for the
 *                                     current capability revision; produces `CapabilityAdmissionRequest`
 *   4. `approveOperationalAdmission`— re-verifies passing eval, issues `openagents.grant.v1`
 *                                     operational grant with ONLY explicitly approved separated effects
 *   5. `executeCapability`          — enforces valid non-expired non-revoked operational grant and
 *                                     checks every required effect independently; records receipt
 *   6. `revokeCapability`           — revokes operational grants cleanly
 *   7. `exportSignedManifest`       — exports SHA-256-digested signed `NIP-EXT` manifest scrubbed
 *                                     of local secrets and filesystem paths
 */

export class TestTimeCapabilityError extends Data.TaggedError("TestTimeCapabilityError")<{
  readonly code:
    | CapabilityAuthDenialCode
    | "not_found"
    | "invalid_input"
    | "eval_required"
    | "eval_cases_required"
    | "undeclared_effect"
    | "operational_grant_required"
    | "execution_error"
    | "manifest_leak_detected"
  readonly message: string
  readonly status: number
  readonly effect?: CapabilityEffectKind | undefined
}> {}

class SandboxAuthorizationThrownError extends Error {
  readonly code: CapabilityAuthDenialCode
  readonly effect: CapabilityEffectKind
  constructor(code: CapabilityAuthDenialCode, effect: CapabilityEffectKind, message: string) {
    super(message)
    this.name = "SandboxAuthorizationThrownError"
    this.code = code
    this.effect = effect
  }
}

export interface RunCapabilityEvalsOptions {
  readonly timeoutMs?: number | undefined
}

export interface ApproveAdmissionOptions {
  readonly ttlMs?: number | undefined
  readonly scope?: CapabilityEffectScope | undefined
  readonly principalId?: string | undefined
  readonly requestId?: string | undefined
}

export interface ExecuteCapabilityContext {
  readonly requiredEffects?: ReadonlyArray<CapabilityEffectKind> | undefined
  readonly targetPath?: string | undefined
  readonly targetHost?: string | undefined
  readonly principalId?: string | undefined
  readonly grantId?: string | undefined
  readonly timeoutMs?: number | undefined
}

export interface ManifestSigningConfig {
  readonly algorithm?: "ed25519" | "hmac-sha256" | undefined
  readonly hmacSecret?: string | undefined
  readonly signerKeyId?: string | undefined
}

export interface TestTimeCapabilityServiceApi {
  readonly draftCapability: (
    accountId: string,
    input: DraftCapabilityRequest
  ) => Effect.Effect<CapabilityDefinition, TestTimeCapabilityError>
  readonly runCapabilityEvals: (
    accountId: string,
    capabilityId: string,
    opts?: RunCapabilityEvalsOptions | undefined
  ) => Effect.Effect<CapabilityEvalRunRecord, TestTimeCapabilityError>
  readonly requestOperationalAdmission: (
    accountId: string,
    capabilityId: string,
    requestedEffects?: CapabilityEffectsPatch | undefined,
    scope?: CapabilityEffectScope | undefined
  ) => Effect.Effect<CapabilityAdmissionRequest, TestTimeCapabilityError>
  readonly approveOperationalAdmission: (
    accountId: string,
    capabilityId: string,
    approvedEffects: CapabilityEffectsPatch,
    opts?: ApproveAdmissionOptions | undefined
  ) => Effect.Effect<
    {
      readonly capability: CapabilityDefinition
      readonly grant: CapabilityGrantV1
      readonly evalRun: CapabilityEvalRunRecord
    },
    TestTimeCapabilityError
  >
  readonly rejectOperationalAdmission: (
    accountId: string,
    capabilityId: string,
    requestId?: string | undefined,
    reason?: string | undefined
  ) => Effect.Effect<CapabilityAdmissionRequest, TestTimeCapabilityError>
  readonly executeCapability: (
    accountId: string,
    capabilityId: string,
    input: unknown,
    context?: ExecuteCapabilityContext | undefined
  ) => Effect.Effect<
    {
      readonly output: unknown
      readonly receipt: CapabilityExecutionReceipt
      readonly grant: CapabilityGrantV1
    },
    TestTimeCapabilityError
  >
  readonly revokeCapability: (
    accountId: string,
    capabilityId: string,
    reason?: string | undefined
  ) => Effect.Effect<
    {
      readonly ok: true
      readonly capabilityId: string
      readonly revokedGrantCount: number
      readonly capability: CapabilityDefinition
    },
    TestTimeCapabilityError
  >
  readonly exportSignedManifest: (
    accountId: string,
    capabilityId: string
  ) => Effect.Effect<SignedCapabilityManifest, TestTimeCapabilityError>
  readonly verifySignedManifest: (
    manifest: SignedCapabilityManifest
  ) => Effect.Effect<
    {
      readonly valid: boolean
      readonly digestValid: boolean
      readonly signatureValid: boolean
      readonly leakFree: boolean
      readonly reasons: ReadonlyArray<string>
    }
  >
  readonly listCapabilities: (
    accountId: string
  ) => Effect.Effect<ReadonlyArray<CapabilitySummaryItem>>
  readonly getCapability: (
    accountId: string,
    capabilityId: string
  ) => Effect.Effect<CapabilitySummaryItem | null>
  readonly listReceipts: (
    accountId: string,
    capabilityId?: string | undefined
  ) => Effect.Effect<ReadonlyArray<CapabilityExecutionReceipt>>
  readonly grantService: CapabilityGrantServiceApi
}

// ---- Deterministic Helpers ----

const MAX_SANDBOX_TIMEOUT_MS = 2_000
const DEFAULT_SANDBOX_TIMEOUT_MS = 250
const MAX_OUTPUT_BYTES = 65_536

const slugify = (raw: string): string => {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
  return cleaned.length > 0 ? cleaned : "capability"
}

const clonePlainJson = (value: unknown): unknown => {
  if (value === undefined) return null
  try {
    return JSON.parse(JSON.stringify(value))
  } catch {
    return String(value)
  }
}

const deepEqualJson = (a: unknown, b: unknown): boolean => {
  if (Object.is(a, b)) return true
  if (typeof a !== typeof b || a === null || b === null) return false
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    for (let i = 0; i < a.length; i += 1) {
      if (!deepEqualJson(a[i], b[i])) return false
    }
    return true
  }
  if (typeof a === "object" && typeof b === "object") {
    const recA = a as Record<string, unknown>
    const recB = b as Record<string, unknown>
    const keysA = Object.keys(recA).filter((k) => recA[k] !== undefined)
    const keysB = Object.keys(recB).filter((k) => recB[k] !== undefined)
    if (keysA.length !== keysB.length) return false
    for (const key of keysA) {
      if (!Object.prototype.hasOwnProperty.call(recB, key)) return false
      if (!deepEqualJson(recA[key], recB[key])) return false
    }
    return true
  }
  return false
}

const readPath = (root: unknown, dottedPath: string): unknown => {
  const segments = dottedPath.split(".").filter((s) => s.length > 0)
  let current: unknown = root
  for (const seg of segments) {
    if (current === null || current === undefined || typeof current !== "object") return undefined
    current = (current as Record<string, unknown>)[seg]
  }
  return current
}

const renderTemplateValue = (
  template: unknown,
  ctx: {
    readonly item?: unknown
    readonly index?: number
    readonly input: unknown
    readonly state: Record<string, unknown>
  }
): unknown => {
  if (typeof template === "string") {
    const exactMatch = /^\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}$/.exec(template)
    if (exactMatch) {
      const expr = exactMatch[1]!
      if (expr === "item") return ctx.item ?? null
      if (expr === "index") return ctx.index ?? 0
      if (expr.startsWith("item.")) return readPath(ctx.item, expr.slice(5)) ?? null
      if (expr.startsWith("input.")) return readPath(ctx.input, expr.slice(6)) ?? null
      if (expr.startsWith("state.")) return readPath(ctx.state, expr.slice(6)) ?? null
    }
    return template.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_all, expr: string) => {
      if (expr === "item") return String(ctx.item ?? "")
      if (expr === "index") return String(ctx.index ?? 0)
      if (expr.startsWith("item.")) return String(readPath(ctx.item, expr.slice(5)) ?? "")
      if (expr.startsWith("input.")) return String(readPath(ctx.input, expr.slice(6)) ?? "")
      if (expr.startsWith("state.")) return String(readPath(ctx.state, expr.slice(6)) ?? "")
      return ""
    })
  }
  if (Array.isArray(template)) {
    return template.map((entry) => renderTemplateValue(entry, ctx))
  }
  if (template !== null && typeof template === "object") {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(template as Record<string, unknown>)) {
      out[k] = renderTemplateValue(v, ctx)
    }
    return out
  }
  return template
}

interface DeclarativeStep {
  readonly op: string
  readonly field?: string
  readonly from?: string
  readonly as?: string
  readonly prefix?: string
  readonly stripPrefix?: boolean
  readonly contains?: string
  readonly notContains?: string
  readonly minLength?: number
  readonly delimiter?: string
  readonly template?: unknown
  readonly fields?: ReadonlyArray<string>
  readonly value?: unknown
  readonly effect?: CapabilityEffectKind
  readonly targetPath?: string
  readonly targetHost?: string
  readonly isMutation?: boolean
}

const isCapabilityEffectKind = (val: unknown): val is CapabilityEffectKind =>
  typeof val === "string" && (CAPABILITY_EFFECT_KINDS as ReadonlyArray<string>).includes(val)

interface RunnerExecutionOutcome {
  readonly output: unknown
  readonly checkedEffects: ReadonlyArray<CapabilityEffectKind>
}

/**
 * Isolated deterministic capability runner shared by evaluation and operational paths.
 *
 * - Enforces `checkGrantAuthorizesEffect` synchronously before any effectful bridge call.
 * - For `sandbox_script`, creates a null-prototype `vm` context with `codeGeneration` disabled
 *   and ZERO host globals (`process`, `require`, `fs`, `fetch`, `Buffer`, `globalThis`).
 */
const runIsolatedCapability = (params: {
  readonly capability: CapabilityDefinition
  readonly grant: CapabilityGrantV1
  readonly input: unknown
  readonly nowMs: number
  readonly timeoutMs: number
}): RunnerExecutionOutcome => {
  const { capability, grant, nowMs, timeoutMs } = params
  const plainInput = clonePlainJson(params.input)
  const checkedEffects = new Set<CapabilityEffectKind>()
  let callCounter = 0

  const enforceEffect = (
    effect: CapabilityEffectKind,
    opts?: {
      readonly targetPath?: string | undefined
      readonly targetHost?: string | undefined
      readonly isMutation?: boolean | undefined
    }
  ): void => {
    callCounter += 1
    checkedEffects.add(effect)
    const verdict = checkGrantAuthorizesEffect(grant, effect, {
      declaredEffects: capability.declaredEffects,
      nowMs,
      capabilityId: capability.capabilityId,
      callCount: callCounter,
      ...(opts?.targetPath !== undefined ? { targetPath: opts.targetPath } : {}),
      ...(opts?.targetHost !== undefined ? { targetHost: opts.targetHost } : {}),
      ...(opts?.isMutation !== undefined ? { isMutation: opts.isMutation } : {})
    })
    if (!verdict.allowed) {
      throw new SandboxAuthorizationThrownError(verdict.code, effect, verdict.reason)
    }
  }

  if (capability.implementationKind === "declarative_pipeline") {
    let spec: { readonly steps?: ReadonlyArray<DeclarativeStep> }
    try {
      spec = JSON.parse(capability.implementationSource) as {
        readonly steps?: ReadonlyArray<DeclarativeStep>
      }
    } catch (err) {
      throw new Error(
        `Invalid declarative_pipeline JSON: ${err instanceof Error ? err.message : String(err)}`
      )
    }
    if (!spec || !Array.isArray(spec.steps)) {
      throw new Error('declarative_pipeline requires a JSON object with a "steps" array.')
    }

    if (capability.declaredEffects.reads) {
      enforceEffect("reads")
    }

    const state: Record<string, unknown> = {}
    let explicitReturn: unknown = undefined
    let hasExplicitReturn = false

    const resolveSource = (step: DeclarativeStep): unknown => {
      if (step.from !== undefined) {
        return step.from.startsWith("input.")
          ? readPath(plainInput, step.from.slice(6))
          : readPath(state, step.from)
      }
      if (step.field !== undefined) {
        return readPath(plainInput, step.field)
      }
      return plainInput
    }

    for (const step of spec.steps) {
      const targetKey = step.as ?? "result"
      switch (step.op) {
        case "extract_lines": {
          const raw = resolveSource(step)
          const text = typeof raw === "string" ? raw : ""
          const lines = text
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter((l) => l.length > 0)
            .filter((l) => (step.prefix ? l.startsWith(step.prefix) : true))
            .filter((l) => (step.contains ? l.includes(step.contains) : true))
            .filter((l) => (step.notContains ? !l.includes(step.notContains) : true))
            .map((l) =>
              step.prefix && step.stripPrefix !== false ? l.slice(step.prefix.length).trim() : l
            )
            .filter((l) => l.length > 0)
          state[targetKey] = lines
          break
        }
        case "split": {
          const raw = resolveSource(step)
          const text = typeof raw === "string" ? raw : ""
          const delim = step.delimiter ?? ","
          state[targetKey] = text
            .split(delim)
            .map((s) => s.trim())
            .filter((s) => s.length > 0)
          break
        }
        case "filter": {
          const src = resolveSource(step)
          const arr = Array.isArray(src) ? src : []
          state[targetKey] = arr.filter((item) => {
            const s = typeof item === "string" ? item : JSON.stringify(item)
            if (step.contains && !s.includes(step.contains)) return false
            if (step.notContains && s.includes(step.notContains)) return false
            if (step.minLength !== undefined && s.length < step.minLength) return false
            return true
          })
          break
        }
        case "dedupe": {
          const src = resolveSource(step)
          const arr = Array.isArray(src) ? src : []
          const seen = new Set<string>()
          const unique: Array<unknown> = []
          for (const item of arr) {
            const key = canonicalizeJson(item)
            if (!seen.has(key)) {
              seen.add(key)
              unique.push(item)
            }
          }
          state[targetKey] = unique
          break
        }
        case "map_template": {
          const src = resolveSource(step)
          const arr = Array.isArray(src) ? src : []
          state[targetKey] = arr.map((item, index) =>
            renderTemplateValue(step.template ?? "{{item}}", {
              item,
              index,
              input: plainInput,
              state
            })
          )
          break
        }
        case "count": {
          const src = resolveSource(step)
          state[targetKey] = Array.isArray(src) ? src.length : 0
          break
        }
        case "set": {
          state[targetKey] = renderTemplateValue(step.value ?? null, {
            input: plainInput,
            state
          })
          break
        }
        case "require_effect": {
          if (!isCapabilityEffectKind(step.effect)) {
            throw new Error(`Invalid effect kind "${String(step.effect)}" in require_effect step.`)
          }
          enforceEffect(step.effect, {
            targetPath: step.targetPath,
            targetHost: step.targetHost,
            isMutation: step.isMutation
          })
          break
        }
        case "return": {
          hasExplicitReturn = true
          if (step.fields && step.fields.length > 0) {
            const out: Record<string, unknown> = {}
            for (const f of step.fields) {
              out[f] = Object.prototype.hasOwnProperty.call(state, f)
                ? state[f]
                : readPath(plainInput, f)
            }
            explicitReturn = out
          } else if (step.template !== undefined) {
            explicitReturn = renderTemplateValue(step.template, {
              input: plainInput,
              state
            })
          } else if (step.from !== undefined) {
            explicitReturn = resolveSource(step)
          } else {
            explicitReturn = state
          }
          break
        }
        default:
          throw new Error(`Unsupported declarative_pipeline step op "${step.op}".`)
      }
    }

    const finalOut = clonePlainJson(hasExplicitReturn ? explicitReturn : state)
    const serialized = JSON.stringify(finalOut) ?? "null"
    if (Buffer.byteLength(serialized, "utf8") > MAX_OUTPUT_BYTES) {
      throw new Error(`Capability output exceeds ${MAX_OUTPUT_BYTES} byte limit.`)
    }
    return { output: finalOut, checkedEffects: Array.from(checkedEffects) }
  }

  // `sandbox_script`: strict isolated Node `vm` context with zero host process/fs/require access
  const capBridge = Object.freeze({
    purpose: grant.purpose,
    read: (targetPath: string, fallbackValue?: unknown) => {
      enforceEffect("reads", { targetPath })
      return clonePlainJson(fallbackValue ?? { path: targetPath, read: true })
    },
    write: (targetPath: string, payload: unknown) => {
      enforceEffect("writes", { targetPath })
      return clonePlainJson({ ok: true, targetPath, written: payload })
    },
    fetch: (host: string, payload?: unknown, opts?: { readonly isMutation?: boolean }) => {
      enforceEffect("network", {
        targetHost: host,
        isMutation: opts?.isMutation ?? true
      })
      return clonePlainJson({ ok: true, host, payload: payload ?? null })
    },
    exec: (command: string) => {
      enforceEffect("process")
      return clonePlainJson({ ok: true, command })
    },
    delegate: (targetCapabilityId: string, payload?: unknown) => {
      enforceEffect("delegates")
      return clonePlainJson({ ok: true, targetCapabilityId, payload: payload ?? null })
    }
  })

  const sandbox = Object.create(null) as Record<string, unknown>
  sandbox["input"] = plainInput
  sandbox["cap"] = capBridge
  // Explicitly shadow host Node globals with undefined so untrusted scripts cannot reach them
  sandbox["process"] = undefined
  sandbox["require"] = undefined
  sandbox["module"] = undefined
  sandbox["exports"] = undefined
  sandbox["Buffer"] = undefined
  sandbox["global"] = undefined
  sandbox["fetch"] = undefined
  sandbox["setTimeout"] = undefined
  sandbox["setInterval"] = undefined

  const vmCtx = vm.createContext(sandbox, {
    name: `openagents-capability-${capability.capabilityId}`,
    codeGeneration: { strings: false, wasm: false }
  })

  const wrappedSource = `(() => {\n"use strict";\n${capability.implementationSource}\n})()`
  const script = new vm.Script(wrappedSource, {
    filename: `capability-${capability.capabilityId}.js`
  })
  const rawResult = script.runInContext(vmCtx, { timeout: timeoutMs })
  const finalOut = clonePlainJson(rawResult)
  const serialized = JSON.stringify(finalOut) ?? "null"
  if (Buffer.byteLength(serialized, "utf8") > MAX_OUTPUT_BYTES) {
    throw new Error(`Capability output exceeds ${MAX_OUTPUT_BYTES} byte limit.`)
  }
  return { output: finalOut, checkedEffects: Array.from(checkedEffects) }
}

const evaluateCaseAssertions = (
  evalCase: CapabilityEvalCase,
  actualOutput: unknown
): { readonly passed: boolean; readonly diff: string | null } => {
  const diffs: Array<string> = []
  const actualJson = JSON.stringify(actualOutput) ?? "null"

  if (evalCase.expectedOutput !== undefined) {
    const expectedPlain = clonePlainJson(evalCase.expectedOutput)
    if (!deepEqualJson(actualOutput, expectedPlain)) {
      diffs.push(
        `Expected ${JSON.stringify(expectedPlain)}, got ${actualJson}`
      )
    }
  }

  if (evalCase.expectedContains && evalCase.expectedContains.length > 0) {
    for (const needle of evalCase.expectedContains) {
      if (!actualJson.includes(needle)) {
        diffs.push(`Output missing expected substring "${needle}"`)
      }
    }
  }

  if (evalCase.mustNotContain && evalCase.mustNotContain.length > 0) {
    for (const forbidden of evalCase.mustNotContain) {
      if (actualJson.includes(forbidden)) {
        diffs.push(`Output contained forbidden substring "${forbidden}"`)
      }
    }
  }

  if (evalCase.expectedMinItems !== undefined) {
    let count = 0
    if (Array.isArray(actualOutput)) {
      count = actualOutput.length
    } else if (actualOutput && typeof actualOutput === "object") {
      const firstArr = Object.values(actualOutput as Record<string, unknown>).find((v) =>
        Array.isArray(v)
      ) as ReadonlyArray<unknown> | undefined
      count = firstArr ? firstArr.length : 0
    }
    if (count < evalCase.expectedMinItems) {
      diffs.push(`Expected at least ${evalCase.expectedMinItems} item(s), got ${count}`)
    }
  }

  return {
    passed: diffs.length === 0,
    diff: diffs.length > 0 ? diffs.join("; ") : null
  }
}

// ---- Cryptographic Digest & Signature Helpers (NIP-EXT) ----

export const computeManifestContentDigest = (
  manifest: Omit<
    SignedCapabilityManifest,
    "contentDigest" | "signature" | "signatureAlgorithm" | "signerKeyId" | "publicKeyPem"
  >
): string => {
  const canonical = canonicalizeJson(extractManifestDigestPayload(manifest))
  return createHash("sha256").update(canonical, "utf8").digest("hex")
}

export const verifyCapabilityManifestStandalone = (
  manifest: SignedCapabilityManifest,
  options?: { readonly hmacSecret?: string | undefined; readonly publicKeyPem?: string | undefined }
): {
  readonly valid: boolean
  readonly digestValid: boolean
  readonly signatureValid: boolean
  readonly leakFree: boolean
  readonly reasons: ReadonlyArray<string>
} => {
  const reasons: Array<string> = []
  if (manifest.schema !== "openagents.nip-ext.manifest.v1") {
    reasons.push(`Invalid manifest schema "${String(manifest.schema)}"`)
  }
  const recomputedDigest = computeManifestContentDigest(manifest)
  const digestValid = recomputedDigest === manifest.contentDigest
  if (!digestValid) {
    reasons.push(
      `Content digest mismatch: expected ${recomputedDigest}, found ${manifest.contentDigest}`
    )
  }

  let signatureValid = false
  if (manifest.signatureAlgorithm === "ed25519") {
    const pubPem = options?.publicKeyPem ?? manifest.publicKeyPem
    if (!pubPem) {
      reasons.push("Missing Ed25519 public key for signature verification.")
    } else {
      try {
        signatureValid = cryptoVerify(
          null,
          Buffer.from(manifest.contentDigest, "utf8"),
          pubPem,
          Buffer.from(manifest.signature, "base64url")
        )
        if (!signatureValid) reasons.push("Ed25519 signature verification failed.")
      } catch (err) {
        reasons.push(
          `Ed25519 verification error: ${err instanceof Error ? err.message : String(err)}`
        )
      }
    }
  } else if (manifest.signatureAlgorithm === "hmac-sha256") {
    const secret = options?.hmacSecret
    if (!secret) {
      reasons.push("Missing HMAC secret for hmac-sha256 verification.")
    } else {
      const expected = createHmac("sha256", secret)
        .update(manifest.contentDigest, "utf8")
        .digest("base64url")
      const a = Buffer.from(manifest.signature)
      const b = Buffer.from(expected)
      signatureValid = a.length === b.length && timingSafeEqual(a, b)
      if (!signatureValid) reasons.push("HMAC-SHA256 signature verification failed.")
    }
  }

  const leakPayload = JSON.stringify({
    name: manifest.name,
    description: manifest.description,
    inputSchemaJson: manifest.inputSchemaJson,
    implementationSource: manifest.implementationSource,
    declaredEffects: manifest.declaredEffects
  })
  const leaks = detectManifestSensitiveLeaks(leakPayload)
  const leakFree = leaks.length === 0
  if (!leakFree) {
    reasons.push(`Manifest contains sensitive leaks: ${leaks.join(", ")}`)
  }

  return {
    valid: reasons.length === 0 && digestValid && signatureValid && leakFree,
    digestValid,
    signatureValid,
    leakFree,
    reasons
  }
}

interface AccountCapabilityState {
  readonly capabilities: Map<string, CapabilityDefinition>
  readonly evalRuns: Map<string, Array<CapabilityEvalRunRecord>>
  readonly admissionRequests: Map<string, CapabilityAdmissionRequest>
  readonly receipts: Array<CapabilityExecutionReceipt>
}

export class TestTimeCapabilityService extends Context.Service<
  TestTimeCapabilityService,
  TestTimeCapabilityServiceApi
>()("openagents/server/TestTimeCapabilityService") {
  static make(deps: {
    readonly grantService: CapabilityGrantServiceApi
    readonly signing?: ManifestSigningConfig | undefined
  }): TestTimeCapabilityServiceApi {
    const { grantService } = deps
    const stateByAccount = new Map<string, AccountCapabilityState>()

    const algorithm: "ed25519" | "hmac-sha256" =
      deps.signing?.algorithm ?? (deps.signing?.hmacSecret ? "hmac-sha256" : "ed25519")
    let ed25519PrivateKey: KeyObject | undefined
    let ed25519PublicKeyPem: string | undefined
    let hmacSecret: string | undefined
    let signerKeyId: string

    if (algorithm === "hmac-sha256") {
      hmacSecret =
        deps.signing?.hmacSecret ??
        process.env["OA_CAPABILITY_MANIFEST_SECRET"] ??
        "openagents-dev-capability-manifest-hmac-key"
      signerKeyId =
        deps.signing?.signerKeyId ??
        `hmac:${createHash("sha256").update(hmacSecret).digest("hex").slice(0, 12)}`
    } else {
      const pair = generateKeyPairSync("ed25519")
      ed25519PrivateKey = pair.privateKey
      ed25519PublicKeyPem = pair.publicKey.export({ type: "spki", format: "pem" }).toString()
      signerKeyId =
        deps.signing?.signerKeyId ??
        `ed25519:${createHash("sha256").update(ed25519PublicKeyPem).digest("hex").slice(0, 12)}`
    }

    const getAccountState = (accountId: string): AccountCapabilityState => {
      let state = stateByAccount.get(accountId)
      if (!state) {
        state = {
          capabilities: new Map(),
          evalRuns: new Map(),
          admissionRequests: new Map(),
          receipts: []
        }
        stateByAccount.set(accountId, state)
      }
      return state
    }

    const findLatestEvalForRevision = (
      state: AccountCapabilityState,
      capabilityId: string,
      revision: number
    ): CapabilityEvalRunRecord | null => {
      const runs = state.evalRuns.get(capabilityId) ?? []
      for (let i = runs.length - 1; i >= 0; i -= 1) {
        if (runs[i]!.capabilityRevision === revision) return runs[i]!
      }
      return null
    }

    const findLatestPassingEvalForRevision = (
      state: AccountCapabilityState,
      capabilityId: string,
      revision: number
    ): CapabilityEvalRunRecord | null => {
      const runs = state.evalRuns.get(capabilityId) ?? []
      for (let i = runs.length - 1; i >= 0; i -= 1) {
        const run = runs[i]!
        if (run.capabilityRevision === revision && run.passed) return run
      }
      return null
    }

    const mapGrantError = (err: CapabilityGrantError): TestTimeCapabilityError =>
      new TestTimeCapabilityError({
        code:
          err.code === "grant_not_found"
            ? "operational_grant_required"
            : err.code === "forbidden"
              ? "effect_not_granted"
              : err.code,
        message: err.message,
        status: err.status,
        ...(err.effect !== undefined ? { effect: err.effect } : {})
      })

    const draftCapability: TestTimeCapabilityServiceApi["draftCapability"] = (accountId, input) =>
      Effect.gen(function*() {
        const cleanAccount = accountId.trim()
        const name = input.name.trim()
        const description = input.description.trim()
        const source = input.implementationSource.trim()
        if (cleanAccount.length === 0 || name.length === 0 || description.length === 0) {
          return yield* Effect.fail(
            new TestTimeCapabilityError({
              code: "invalid_input",
              message: "name and description are required to draft a capability.",
              status: 400
            })
          )
        }
        if (source.length === 0) {
          return yield* Effect.fail(
            new TestTimeCapabilityError({
              code: "invalid_input",
              message: "implementationSource is required.",
              status: 400
            })
          )
        }
        const inputSchemaJson = (input.inputSchemaJson ?? '{"type":"object"}').trim()
        try {
          const parsedSchema = JSON.parse(inputSchemaJson) as unknown
          if (!parsedSchema || typeof parsedSchema !== "object" || Array.isArray(parsedSchema)) {
            return yield* Effect.fail(
              new TestTimeCapabilityError({
                code: "invalid_input",
                message: "inputSchemaJson must parse to a JSON Schema object.",
                status: 400
              })
            )
          }
        } catch {
          return yield* Effect.fail(
            new TestTimeCapabilityError({
              code: "invalid_input",
              message: "inputSchemaJson must be valid JSON.",
              status: 400
            })
          )
        }

        const nowMs = yield* Clock.currentTimeMillis
        const state = getAccountState(cleanAccount)
        const requestedId = input.capabilityId?.trim()
        const existing = requestedId ? state.capabilities.get(requestedId) : undefined
        const capabilityId =
          requestedId && requestedId.length > 0
            ? requestedId
            : `cap_${slugify(name)}_${randomUUID().replace(/-/g, "").slice(0, 8)}`
        const revision = existing ? existing.revision + 1 : 1

        // Updating a capability invalidates any prior active operational grants (NIP-CAP)
        if (existing) {
          yield* grantService.revokeCapabilityGrants(
            cleanAccount,
            capabilityId,
            "operational",
            `Superseded by revision ${revision}`
          )
        }

        const definition: CapabilityDefinition = {
          capabilityId,
          version: input.version?.trim() || "0.1.0",
          revision,
          name,
          description,
          inputSchemaJson,
          declaredEffects: normalizeCapabilityEffects(input.declaredEffects),
          implementationKind: input.implementationKind,
          implementationSource: source,
          evalCases: input.evalCases.map((c) => ({
            caseId: c.caseId.trim() || `case_${randomUUID().slice(0, 6)}`,
            description: c.description.trim(),
            ...(c.kind !== undefined ? { kind: c.kind } : {}),
            input: clonePlainJson(c.input),
            ...(c.expectedOutput !== undefined
              ? { expectedOutput: clonePlainJson(c.expectedOutput) }
              : {}),
            ...(c.expectedContains !== undefined ? { expectedContains: [...c.expectedContains] } : {}),
            ...(c.mustNotContain !== undefined ? { mustNotContain: [...c.mustNotContain] } : {}),
            ...(c.expectedMinItems !== undefined ? { expectedMinItems: c.expectedMinItems } : {}),
            ...(c.requiredEffects !== undefined ? { requiredEffects: [...c.requiredEffects] } : {})
          })),
          status: "draft",
          activeGrantId: null,
          createdAtMs: existing?.createdAtMs ?? nowMs,
          updatedAtMs: nowMs
        }

        state.capabilities.set(capabilityId, definition)
        state.admissionRequests.delete(capabilityId)
        return definition
      })

    const runCapabilityEvals: TestTimeCapabilityServiceApi["runCapabilityEvals"] = (
      accountId,
      capabilityId,
      opts
    ) =>
      Effect.gen(function*() {
        const cleanAccount = accountId.trim()
        const state = getAccountState(cleanAccount)
        const cap = state.capabilities.get(capabilityId.trim())
        if (!cap) {
          return yield* Effect.fail(
            new TestTimeCapabilityError({
              code: "not_found",
              message: `Capability "${capabilityId}" was not found.`,
              status: 404
            })
          )
        }
        if (cap.evalCases.length === 0) {
          return yield* Effect.fail(
            new TestTimeCapabilityError({
              code: "eval_cases_required",
              message: `Capability "${cap.name}" has no eval cases; at least one eval case is required before evaluation.`,
              status: 400
            })
          )
        }

        const timeoutMs = Math.max(
          25,
          Math.min(MAX_SANDBOX_TIMEOUT_MS, Math.floor(opts?.timeoutMs ?? DEFAULT_SANDBOX_TIMEOUT_MS))
        )
        const startedAtMs = yield* Clock.currentTimeMillis

        // Issue a fresh bounded evaluation grant (strictly zero operational writes/process/delegates/network mutations)
        const evalGrant = yield* grantService
          .issueEvaluationGrant(cleanAccount, {
            capabilityId: cap.capabilityId,
            capabilityRevision: cap.revision,
            declaredEffects: cap.declaredEffects,
            ttlMs: Math.max(10_000, timeoutMs * (cap.evalCases.length + 2))
          })
          .pipe(Effect.mapError(mapGrantError))

        const caseResults: Array<CapabilityEvalCaseResult> = []
        try {
          for (const evalCase of cap.evalCases) {
            const caseStart = yield* Clock.currentTimeMillis
            let caseFailedByRequiredEffect: string | null = null

            // If an eval case declares required effects, verify every one against the evaluation grant!
            if (evalCase.requiredEffects && evalCase.requiredEffects.length > 0) {
              for (const reqEffect of evalCase.requiredEffects) {
                const checkRes = yield* grantService
                  .assertEffectAuthorized(cleanAccount, {
                    grantId: evalGrant.grantId,
                    effect: reqEffect,
                    capabilityId: cap.capabilityId,
                    declaredEffects: cap.declaredEffects,
                    isMutation: reqEffect === "network" ? true : undefined
                  })
                  .pipe(Effect.result)
                if (checkRes._tag === "Failure") {
                  caseFailedByRequiredEffect = `${checkRes.failure.code}: ${checkRes.failure.message}`
                  break
                }
              }
            }

            if (caseFailedByRequiredEffect !== null) {
              const caseEnd = yield* Clock.currentTimeMillis
              caseResults.push({
                caseId: evalCase.caseId,
                description: evalCase.description,
                passed: false,
                actualOutput: null,
                ...(evalCase.expectedOutput !== undefined
                  ? { expectedOutput: evalCase.expectedOutput }
                  : {}),
                diff: caseFailedByRequiredEffect,
                error: caseFailedByRequiredEffect,
                durationMs: Math.max(0, caseEnd - caseStart)
              })
              continue
            }

            try {
              const outcome = runIsolatedCapability({
                capability: cap,
                grant: evalGrant,
                input: evalCase.input,
                nowMs: caseStart,
                timeoutMs
              })
              const verdict = evaluateCaseAssertions(evalCase, outcome.output)
              const caseEnd = yield* Clock.currentTimeMillis
              caseResults.push({
                caseId: evalCase.caseId,
                description: evalCase.description,
                passed: verdict.passed,
                actualOutput: outcome.output,
                ...(evalCase.expectedOutput !== undefined
                  ? { expectedOutput: evalCase.expectedOutput }
                  : {}),
                diff: verdict.diff,
                error: null,
                durationMs: Math.max(0, caseEnd - caseStart)
              })
            } catch (err) {
              const caseEnd = yield* Clock.currentTimeMillis
              const message =
                err instanceof SandboxAuthorizationThrownError
                  ? `${err.code}: ${err.message}`
                  : err instanceof Error
                    ? err.message
                    : String(err)
              caseResults.push({
                caseId: evalCase.caseId,
                description: evalCase.description,
                passed: false,
                actualOutput: null,
                ...(evalCase.expectedOutput !== undefined
                  ? { expectedOutput: evalCase.expectedOutput }
                  : {}),
                diff: message,
                error: message,
                durationMs: Math.max(0, caseEnd - caseStart)
              })
            }
          }
        } finally {
          // NIP-CAP: Evaluation grant authorizes NOTHING outside the run it names — revoke immediately.
          yield* grantService
            .revokeGrant(cleanAccount, evalGrant.grantId, "Evaluation run finished")
            .pipe(Effect.ignore)
        }

        const finishedAtMs = yield* Clock.currentTimeMillis
        const passedCount = caseResults.filter((r) => r.passed).length
        const totalCount = caseResults.length
        const passed = totalCount > 0 && passedCount === totalCount

        const record: CapabilityEvalRunRecord = {
          evalRunId: `eval_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
          capabilityId: cap.capabilityId,
          capabilityRevision: cap.revision,
          passed,
          passedCount,
          totalCount,
          caseResults,
          grantId: evalGrant.grantId,
          ranAtMs: startedAtMs,
          durationMs: Math.max(0, finishedAtMs - startedAtMs)
        }

        const list = state.evalRuns.get(cap.capabilityId) ?? []
        list.push(record)
        state.evalRuns.set(cap.capabilityId, list)

        if (passed && cap.status === "draft") {
          state.capabilities.set(cap.capabilityId, {
            ...cap,
            status: "evaluated",
            updatedAtMs: finishedAtMs
          })
        }

        return record
      })

    const requestOperationalAdmission: TestTimeCapabilityServiceApi["requestOperationalAdmission"] = (
      accountId,
      capabilityId,
      requestedEffectsPatch,
      scope
    ) =>
      Effect.gen(function*() {
        const cleanAccount = accountId.trim()
        const state = getAccountState(cleanAccount)
        const cap = state.capabilities.get(capabilityId.trim())
        if (!cap) {
          return yield* Effect.fail(
            new TestTimeCapabilityError({
              code: "not_found",
              message: `Capability "${capabilityId}" was not found.`,
              status: 404
            })
          )
        }

        // HARD INVARIANT: Cannot request operational admission without a passing eval for current revision!
        const passingEval = findLatestPassingEvalForRevision(state, cap.capabilityId, cap.revision)
        if (!passingEval) {
          const latest = findLatestEvalForRevision(state, cap.capabilityId, cap.revision)
          const detail = latest
            ? `Latest eval run "${latest.evalRunId}" failed (${latest.passedCount}/${latest.totalCount} passed).`
            : "No evaluation run has been executed for the current revision."
          return yield* Effect.fail(
            new TestTimeCapabilityError({
              code: "eval_required",
              message: `Cannot admit capability "${cap.name}" without a passing evaluation run. ${detail}`,
              status: 412
            })
          )
        }

        const requestedEffects = requestedEffectsPatch
          ? normalizeCapabilityEffects(requestedEffectsPatch)
          : cap.declaredEffects

        // Refuse requests that attempt to escalate beyond declared effects
        for (const kind of CAPABILITY_EFFECT_KINDS) {
          if (requestedEffects[kind] && !cap.declaredEffects[kind]) {
            return yield* Effect.fail(
              new TestTimeCapabilityError({
                code: "undeclared_effect",
                message: `Requested effect "${kind}" is not declared by capability "${cap.name}".`,
                status: 400,
                effect: kind
              })
            )
          }
        }

        const intersected = intersectCapabilityEffects(cap.declaredEffects, requestedEffects)
        const mergedScope = intersectScopes(extractScopeFromEffects(intersected), scope)
        const nowMs = yield* Clock.currentTimeMillis
        const request: CapabilityAdmissionRequest = {
          requestId: `adm_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
          capabilityId: cap.capabilityId,
          name: cap.name,
          description: cap.description,
          version: cap.version,
          revision: cap.revision,
          evalRunId: passingEval.evalRunId,
          evalPassedCount: passingEval.passedCount,
          evalTotalCount: passingEval.totalCount,
          evalRanAtMs: passingEval.ranAtMs,
          declaredEffects: cap.declaredEffects,
          requestedEffects: intersected,
          scope: mergedScope,
          status: "pending",
          createdAtMs: nowMs
        }

        state.admissionRequests.set(cap.capabilityId, request)
        return request
      })

    const approveOperationalAdmission: TestTimeCapabilityServiceApi["approveOperationalAdmission"] = (
      accountId,
      capabilityId,
      approvedEffectsPatch,
      opts
    ) =>
      Effect.gen(function*() {
        const cleanAccount = accountId.trim()
        const state = getAccountState(cleanAccount)
        const cap = state.capabilities.get(capabilityId.trim())
        if (!cap) {
          return yield* Effect.fail(
            new TestTimeCapabilityError({
              code: "not_found",
              message: `Capability "${capabilityId}" was not found.`,
              status: 404
            })
          )
        }

        // HARD INVARIANT: Re-verify passing eval for current revision even if called directly!
        const passingEval = findLatestPassingEvalForRevision(state, cap.capabilityId, cap.revision)
        if (!passingEval) {
          return yield* Effect.fail(
            new TestTimeCapabilityError({
              code: "eval_required",
              message: `Operational admission refused for "${cap.name}": no passing eval run exists for revision ${cap.revision}.`,
              status: 412
            })
          )
        }

        const approvedEffects = normalizeCapabilityEffects(approvedEffectsPatch)
        const pending = state.admissionRequests.get(cap.capabilityId)
        const effectiveScope = intersectScopes(
          pending?.scope,
          opts?.scope ?? extractScopeFromEffects(approvedEffects)
        )

        // Revoke any superseded operational grant for this capability before issuing the new one
        yield* grantService.revokeCapabilityGrants(
          cleanAccount,
          cap.capabilityId,
          "operational",
          "Replaced by newly approved operational grant"
        )

        const grant = yield* grantService
          .issueOperationalGrant(cleanAccount, {
            capabilityId: cap.capabilityId,
            capabilityRevision: cap.revision,
            declaredEffects: cap.declaredEffects,
            approvedEffects,
            basisEvalRunId: passingEval.evalRunId,
            scope: effectiveScope,
            ...(opts?.ttlMs !== undefined ? { ttlMs: opts.ttlMs } : {}),
            ...(opts?.principalId !== undefined ? { principalId: opts.principalId } : {})
          })
          .pipe(Effect.mapError(mapGrantError))

        const nowMs = yield* Clock.currentTimeMillis
        const updatedCap: CapabilityDefinition = {
          ...cap,
          status: "admitted",
          activeGrantId: grant.grantId,
          updatedAtMs: nowMs
        }
        state.capabilities.set(cap.capabilityId, updatedCap)

        if (pending && (!opts?.requestId || pending.requestId === opts.requestId)) {
          state.admissionRequests.set(cap.capabilityId, {
            ...pending,
            requestedEffects: grant.effects,
            status: "approved"
          })
        }

        return {
          capability: updatedCap,
          grant,
          evalRun: passingEval
        }
      })

    const rejectOperationalAdmission: TestTimeCapabilityServiceApi["rejectOperationalAdmission"] = (
      accountId,
      capabilityId,
      requestId
    ) =>
      Effect.gen(function*() {
        const cleanAccount = accountId.trim()
        const state = getAccountState(cleanAccount)
        const cap = state.capabilities.get(capabilityId.trim())
        if (!cap) {
          return yield* Effect.fail(
            new TestTimeCapabilityError({
              code: "not_found",
              message: `Capability "${capabilityId}" was not found.`,
              status: 404
            })
          )
        }
        const existing = state.admissionRequests.get(cap.capabilityId)
        if (!existing || (requestId !== undefined && existing.requestId !== requestId)) {
          return yield* Effect.fail(
            new TestTimeCapabilityError({
              code: "not_found",
              message: `No matching admission request found for capability "${capabilityId}".`,
              status: 404
            })
          )
        }
        const rejected: CapabilityAdmissionRequest = {
          ...existing,
          status: "rejected"
        }
        state.admissionRequests.set(cap.capabilityId, rejected)
        return rejected
      })

    const executeCapability: TestTimeCapabilityServiceApi["executeCapability"] = (
      accountId,
      capabilityId,
      input,
      context
    ) =>
      Effect.gen(function*() {
        const cleanAccount = accountId.trim()
        const state = getAccountState(cleanAccount)
        const cap = state.capabilities.get(capabilityId.trim())
        if (!cap) {
          return yield* Effect.fail(
            new TestTimeCapabilityError({
              code: "not_found",
              message: `Capability "${capabilityId}" was not found.`,
              status: 404
            })
          )
        }

        const grantId = context?.grantId?.trim() || cap.activeGrantId || ""
        if (grantId.length === 0) {
          return yield* Effect.fail(
            new TestTimeCapabilityError({
              code: "operational_grant_required",
              message: `Capability "${cap.name}" has no active operational grant (status=${cap.status}).`,
              status: 403
            })
          )
        }

        // Verify the grant is active, non-expired, non-revoked, bound to this capability, and operational!
        const grant = yield* grantService
          .assertGrantActive(cleanAccount, grantId, {
            capabilityId: cap.capabilityId,
            principalId: context?.principalId,
            expectedPurpose: "operational"
          })
          .pipe(Effect.mapError(mapGrantError))

        const requiredEffects: ReadonlyArray<CapabilityEffectKind> =
          context?.requiredEffects && context.requiredEffects.length > 0
            ? context.requiredEffects
            : cap.declaredEffects.reads
              ? ["reads"]
              : []

        // Enforce EVERY required effect independently via CapabilityGrantService!
        for (const effect of requiredEffects) {
          yield* grantService
            .assertEffectAuthorized(cleanAccount, {
              grantId: grant.grantId,
              effect,
              capabilityId: cap.capabilityId,
              principalId: context?.principalId,
              declaredEffects: cap.declaredEffects,
              targetPath: context?.targetPath,
              targetHost: context?.targetHost
            })
            .pipe(Effect.mapError(mapGrantError))
        }

        const startedAtMs = yield* Clock.currentTimeMillis
        const timeoutMs = Math.max(
          25,
          Math.min(
            MAX_SANDBOX_TIMEOUT_MS,
            Math.floor(context?.timeoutMs ?? DEFAULT_SANDBOX_TIMEOUT_MS)
          )
        )

        let outcome: RunnerExecutionOutcome
        try {
          outcome = runIsolatedCapability({
            capability: cap,
            grant,
            input,
            nowMs: startedAtMs,
            timeoutMs
          })
        } catch (err) {
          const finishedAtMs = yield* Clock.currentTimeMillis
          const isAuth = err instanceof SandboxAuthorizationThrownError
          const errMessage = err instanceof Error ? err.message : String(err)
          const failedReceipt: CapabilityExecutionReceipt = {
            receiptId: `rcpt_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
            capabilityId: cap.capabilityId,
            capabilityVersion: cap.version,
            capabilityRevision: cap.revision,
            grantId: grant.grantId,
            accountId: cleanAccount,
            principalId: context?.principalId ?? grant.principalId,
            checkedEffects: isAuth
              ? Array.from(new Set([...requiredEffects, err.effect]))
              : [...requiredEffects],
            ok: false,
            output: null,
            error: errMessage,
            executedAtMs: startedAtMs,
            durationMs: Math.max(0, finishedAtMs - startedAtMs)
          }
          state.receipts.push(failedReceipt)
          return yield* Effect.fail(
            new TestTimeCapabilityError({
              code: isAuth ? err.code : "execution_error",
              message: errMessage,
              status: isAuth ? 403 : 500,
              ...(isAuth ? { effect: err.effect } : {})
            })
          )
        }

        const finishedAtMs = yield* Clock.currentTimeMillis
        const allChecked = Array.from(new Set([...requiredEffects, ...outcome.checkedEffects]))
        const receipt: CapabilityExecutionReceipt = {
          receiptId: `rcpt_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
          capabilityId: cap.capabilityId,
          capabilityVersion: cap.version,
          capabilityRevision: cap.revision,
          grantId: grant.grantId,
          accountId: cleanAccount,
          principalId: context?.principalId ?? grant.principalId,
          checkedEffects: allChecked,
          ok: true,
          output: outcome.output,
          error: null,
          executedAtMs: startedAtMs,
          durationMs: Math.max(0, finishedAtMs - startedAtMs)
        }
        state.receipts.push(receipt)
        return { output: outcome.output, receipt, grant }
      })

    const revokeCapability: TestTimeCapabilityServiceApi["revokeCapability"] = (
      accountId,
      capabilityId,
      reason
    ) =>
      Effect.gen(function*() {
        const cleanAccount = accountId.trim()
        const state = getAccountState(cleanAccount)
        const cap = state.capabilities.get(capabilityId.trim())
        if (!cap) {
          return yield* Effect.fail(
            new TestTimeCapabilityError({
              code: "not_found",
              message: `Capability "${capabilityId}" was not found.`,
              status: 404
            })
          )
        }
        const revokedGrantCount = yield* grantService.revokeCapabilityGrants(
          cleanAccount,
          cap.capabilityId,
          "operational",
          reason ?? "Revoked by operator"
        )
        const nowMs = yield* Clock.currentTimeMillis
        const updated: CapabilityDefinition = {
          ...cap,
          status: "revoked",
          activeGrantId: null,
          updatedAtMs: nowMs
        }
        state.capabilities.set(cap.capabilityId, updated)
        return {
          ok: true as const,
          capabilityId: cap.capabilityId,
          revokedGrantCount,
          capability: updated
        }
      })

    const exportSignedManifest: TestTimeCapabilityServiceApi["exportSignedManifest"] = (
      accountId,
      capabilityId
    ) =>
      Effect.gen(function*() {
        const cleanAccount = accountId.trim()
        const state = getAccountState(cleanAccount)
        const cap = state.capabilities.get(capabilityId.trim())
        if (!cap) {
          return yield* Effect.fail(
            new TestTimeCapabilityError({
              code: "not_found",
              message: `Capability "${capabilityId}" was not found.`,
              status: 404
            })
          )
        }
        const passingEval = findLatestPassingEvalForRevision(state, cap.capabilityId, cap.revision)
        if (!passingEval) {
          return yield* Effect.fail(
            new TestTimeCapabilityError({
              code: "eval_required",
              message: `Cannot export a verified NIP-EXT manifest for "${cap.name}" without a passing evaluation run.`,
              status: 412
            })
          )
        }

        const scrubbedTags: Array<string> = []
        const scrubField = (raw: string, label: string): string => {
          const res = scrubManifestText(raw, label)
          scrubbedTags.push(...res.scrubbedTags)
          return res.text
        }

        const cleanName = scrubField(cap.name, "name")
        const cleanDescription = scrubField(cap.description, "description")
        const cleanInputSchema = scrubField(cap.inputSchemaJson, "inputSchemaJson")
        const cleanSource = scrubField(cap.implementationSource, "implementationSource")

        // Scrub local machine paths out of exported declaredEffects.allowedPaths (NIP-CAP: no private inventories)
        const scrubbedPaths = cap.declaredEffects.allowedPaths?.map((p) =>
          scrubField(p, "declaredEffects.allowedPaths")
        )
        const cleanDeclaredEffects: CapabilityEffects = {
          reads: cap.declaredEffects.reads,
          writes: cap.declaredEffects.writes,
          network: cap.declaredEffects.network,
          process: cap.declaredEffects.process,
          delegates: cap.declaredEffects.delegates,
          ...(scrubbedPaths !== undefined ? { allowedPaths: scrubbedPaths } : {}),
          ...(cap.declaredEffects.allowedHosts !== undefined
            ? { allowedHosts: [...cap.declaredEffects.allowedHosts] }
            : {}),
          ...(cap.declaredEffects.maxCallsPerRun !== undefined
            ? { maxCallsPerRun: cap.declaredEffects.maxCallsPerRun }
            : {})
        }

        const exportedAtMs = yield* Clock.currentTimeMillis
        const unsignedBody = {
          schema: "openagents.nip-ext.manifest.v1" as const,
          manifestId: `man_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
          capabilityId: cap.capabilityId,
          version: cap.version,
          name: cleanName,
          description: cleanDescription,
          inputSchemaJson: cleanInputSchema,
          declaredEffects: cleanDeclaredEffects,
          implementationKind: cap.implementationKind,
          implementationSource: cleanSource,
          evalSummary: {
            evalRunId: passingEval.evalRunId,
            passed: passingEval.passed,
            passedCount: passingEval.passedCount,
            totalCount: passingEval.totalCount,
            ranAtMs: passingEval.ranAtMs
          },
          exportedAtMs,
          scrubbedFields: Array.from(new Set(scrubbedTags))
        }

        // Fail-closed leak check on the scrubbed manifest body
        const remainingLeaks = detectManifestSensitiveLeaks(JSON.stringify(unsignedBody))
        if (remainingLeaks.length > 0) {
          return yield* Effect.fail(
            new TestTimeCapabilityError({
              code: "manifest_leak_detected",
              message: `Manifest export aborted; sensitive patterns remained: ${remainingLeaks.join(", ")}`,
              status: 500
            })
          )
        }

        const contentDigest = computeManifestContentDigest(unsignedBody)
        const signature =
          algorithm === "ed25519"
            ? cryptoSign(null, Buffer.from(contentDigest, "utf8"), ed25519PrivateKey!).toString(
                "base64url"
              )
            : createHmac("sha256", hmacSecret!)
                .update(contentDigest, "utf8")
                .digest("base64url")

        return {
          ...unsignedBody,
          contentDigest,
          signatureAlgorithm: algorithm,
          signerKeyId,
          ...(ed25519PublicKeyPem !== undefined ? { publicKeyPem: ed25519PublicKeyPem } : {}),
          signature
        }
      })

    const verifySignedManifest: TestTimeCapabilityServiceApi["verifySignedManifest"] = (manifest) =>
      Effect.sync(() =>
        verifyCapabilityManifestStandalone(manifest, {
          ...(hmacSecret !== undefined ? { hmacSecret } : {}),
          ...(ed25519PublicKeyPem !== undefined ? { publicKeyPem: ed25519PublicKeyPem } : {})
        })
      )

    const buildSummaryItem = (
      accountId: string,
      state: AccountCapabilityState,
      cap: CapabilityDefinition
    ): Effect.Effect<CapabilitySummaryItem> =>
      Effect.gen(function*() {
        const runs = state.evalRuns.get(cap.capabilityId) ?? []
        const latestEval = runs.length > 0 ? runs[runs.length - 1]! : null
        const activeGrant = cap.activeGrantId
          ? yield* grantService.getGrant(accountId, cap.activeGrantId)
          : null
        const pending = state.admissionRequests.get(cap.capabilityId) ?? null
        const receiptCount = state.receipts.filter(
          (r) => r.capabilityId === cap.capabilityId
        ).length
        return {
          capability: cap,
          latestEval,
          activeGrant,
          pendingAdmission: pending,
          receiptCount
        }
      })

    const listCapabilities: TestTimeCapabilityServiceApi["listCapabilities"] = (accountId) =>
      Effect.gen(function*() {
        const cleanAccount = accountId.trim()
        const state = getAccountState(cleanAccount)
        const caps = Array.from(state.capabilities.values()).sort(
          (a, b) => b.updatedAtMs - a.updatedAtMs
        )
        const items: Array<CapabilitySummaryItem> = []
        for (const cap of caps) {
          items.push(yield* buildSummaryItem(cleanAccount, state, cap))
        }
        return items
      })

    const getCapability: TestTimeCapabilityServiceApi["getCapability"] = (
      accountId,
      capabilityId
    ) =>
      Effect.gen(function*() {
        const cleanAccount = accountId.trim()
        const state = getAccountState(cleanAccount)
        const cap = state.capabilities.get(capabilityId.trim())
        if (!cap) return null
        return yield* buildSummaryItem(cleanAccount, state, cap)
      })

    const listReceipts: TestTimeCapabilityServiceApi["listReceipts"] = (accountId, capabilityId) =>
      Effect.sync(() => {
        const state = getAccountState(accountId.trim())
        return capabilityId
          ? state.receipts.filter((r) => r.capabilityId === capabilityId)
          : [...state.receipts]
      })

    return TestTimeCapabilityService.of({
      draftCapability,
      runCapabilityEvals,
      requestOperationalAdmission,
      approveOperationalAdmission,
      rejectOperationalAdmission,
      executeCapability,
      revokeCapability,
      exportSignedManifest,
      verifySignedManifest,
      listCapabilities,
      getCapability,
      listReceipts,
      grantService
    })
  }

  static readonly layer = Layer.effect(
    TestTimeCapabilityService,
    Effect.gen(function*() {
      const grantService = yield* CapabilityGrantService
      return TestTimeCapabilityService.make({ grantService })
    })
  )

  static readonly layerFromEnv = TestTimeCapabilityService.layer.pipe(
    Layer.provideMerge(CapabilityGrantService.layerFromEnv)
  )
}
