import { createHash } from "node:crypto"
import { Context, Effect, Layer, Option } from "effect"
import { canonicalizeAtifJson, computeSha256Hex, redactAtifContent, scanAtifForSecrets } from "@openagentsinc/shared/atif-traces.ts"
import { detectManifestSensitiveLeaks, scrubManifestText } from "@openagentsinc/shared/capability-grants.ts"
import {
  generateNostrKeypair,
  getPublicKeyHex,
  npubToPubkeyHex,
  pubkeyHexToNpub,
  signNostrEvent,
  verifyNostrEvent,
  type SignedNostrEvent
} from "@openagentsinc/shared/nip-schnorr.ts"
import { isSensitiveProviderEnvKey, redactProviderSecrets, validateProviderBaseUrl } from "@openagentsinc/shared/provider-security.ts"
import {
  DEFAULT_DATA_RIGHTS_PREFERENCES,
  NIP98_EVENT_KIND,
  NIP_AGENT_EVENT_KIND,
  NIP_AGENT_SCHEMA_VERSION,
  type DataRightsPreferences,
  type ExportNipAgentRequest,
  type Nip98VerificationResult,
  type NipAgentDefinition,
  type NipAgentRuntimeEntry,
  type SignedNostrEventPayload,
  type SovereignIdentityStatus,
  type UpdateDataRightsRequest
} from "@openagentsinc/shared/sovereign-identity.ts"
import { AgentRuntimeStore, type AgentRuntimeStoreApi } from "./AgentRuntimeStore.ts"
import { Nip98ReplayCache } from "./Auth.ts"
import { TraceArchiveStore, type TraceArchiveStoreApi } from "./TraceArchiveStore.ts"

/**
 * Sovereign Portable Identity Service (`NIP-98` HTTP Auth + `NIP-AGENT` `kind: 30187`
 * portable definitions + per-account Data Rights preferences) (#55 / ADE-7).
 *
 * Strictly zero X402 / Lightning / Bitcoin micropayment primitives.
 */

export type NostrIdentityErrorCode =
  | "invalid_input"
  | "invalid_signature"
  | "invalid_event_id"
  | "invalid_kind"
  | "expired_timestamp"
  | "method_mismatch"
  | "url_mismatch"
  | "nip98_replay"
  | "unredacted_secret"
  | "not_found"

export class NostrIdentityError {
  readonly _tag = "NostrIdentityError"
  readonly status: number
  readonly code: NostrIdentityErrorCode
  readonly message: string

  constructor(
    message: string,
    status = 400,
    code: NostrIdentityErrorCode = "invalid_input"
  ) {
    this.message = message
    this.status = status
    this.code = code
  }
}

export interface VerifyNip98Input {
  readonly event: unknown
  readonly expectedMethod: string
  readonly expectedUrl?: string | undefined
  readonly nowMs?: number | undefined
  readonly maxSkewSeconds?: number | undefined
  readonly checkReplay?: boolean | undefined
}

export interface AuthenticateNip98Input {
  readonly event: unknown
  readonly expectedMethod: string
  readonly expectedUrl: string
  readonly currentAccountId?: string | undefined
  readonly linkToCurrentAccount?: boolean | undefined
  readonly nowMs?: number | undefined
}

export interface AuthenticateNip98Result {
  readonly verification: Nip98VerificationResult
  readonly accountId: string
  readonly pubkeyHex: string
  readonly npub: string
  readonly linked: boolean
}

export interface ImportNipAgentResult {
  readonly ok: true
  readonly definition: NipAgentDefinition
  readonly importedAtMs: number
}

export interface NostrIdentityServiceDeps {
  readonly runtimeStore?: AgentRuntimeStoreApi | undefined
  readonly traceStore?: TraceArchiveStoreApi | undefined
  readonly signingPrivateKeyHex?: string | undefined
  readonly replayCacheMaxEntries?: number | undefined
  readonly replayCacheTtlMs?: number | undefined
}

export interface NostrIdentityServiceApi {
  readonly verifyNip98: (
    input: VerifyNip98Input
  ) => Effect.Effect<Nip98VerificationResult, NostrIdentityError>
  readonly verifyNip98Header: (
    header: string | undefined,
    opts: {
      readonly expectedMethod: string
      readonly expectedUrl?: string | undefined
      readonly nowMs?: number | undefined
      readonly maxSkewSeconds?: number | undefined
      readonly checkReplay?: boolean | undefined
    }
  ) => Effect.Effect<Nip98VerificationResult, NostrIdentityError>
  readonly authenticateNip98: (
    input: AuthenticateNip98Input
  ) => Effect.Effect<AuthenticateNip98Result, NostrIdentityError>
  readonly unlinkIdentity: (
    accountId: string
  ) => Effect.Effect<DataRightsPreferences>
  readonly getStatus: (accountId: string) => Effect.Effect<SovereignIdentityStatus>
  readonly getDataRights: (accountId: string) => Effect.Effect<DataRightsPreferences>
  readonly updateDataRights: (
    accountId: string,
    patch: UpdateDataRightsRequest,
    nowMs?: number
  ) => Effect.Effect<DataRightsPreferences>
  readonly markExported: (accountId: string, atMs?: number) => Effect.Effect<void>
  readonly exportNipAgentDefinition: (
    accountId: string,
    input?: ExportNipAgentRequest,
    opts?: {
      readonly privateKeyHex?: string | undefined
      readonly nowMs?: number | undefined
    }
  ) => Effect.Effect<NipAgentDefinition, NostrIdentityError>
  readonly importNipAgentDefinition: (
    accountId: string,
    input: {
      readonly definition?: unknown
      readonly nostrEvent?: SignedNostrEventPayload | undefined
    },
    nowMs?: number
  ) => Effect.Effect<ImportNipAgentResult, NostrIdentityError>
  readonly listImportedAgents: (
    accountId: string
  ) => Effect.Effect<ReadonlyArray<NipAgentDefinition>>
}

const DEFAULT_NIP98_MAX_SKEW_SECONDS = 60

const normalizeComparableUrl = (raw: string): string | null => {
  try {
    const parsed = new URL(raw.trim())
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null
    const pathname = parsed.pathname.length > 1 ? parsed.pathname.replace(/\/+$/, "") : parsed.pathname
    return `${parsed.origin.toLowerCase()}${pathname}${parsed.search}`
  } catch {
    return null
  }
}

const slugifyDTag = (raw: string): string =>
  raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64) || "openagents-agent"

const PRIVATE_HOST_OR_INVENTORY_RE =
  /(?:\b(?:127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+|169\.254\.\d+\.\d+|localhost)\b|[a-z0-9-]+\.(?:local|internal|lan|home\.arpa)\b|dhost_[A-Za-z0-9_-]+)/gi

const scrubPortableText = (
  raw: string,
  fieldLabel: string,
  scrubbedFields: Set<string>
): string => {
  let out = raw
  const afterSecrets = redactAtifContent(redactProviderSecrets(out))
  if (afterSecrets !== out) {
    scrubbedFields.add(`${fieldLabel}:secret`)
    out = afterSecrets
  }
  const manifestScrubbed = scrubManifestText(out, fieldLabel)
  if (manifestScrubbed.scrubbedTags.length > 0) {
    for (const t of manifestScrubbed.scrubbedTags) scrubbedFields.add(t)
    out = manifestScrubbed.text
  }
  PRIVATE_HOST_OR_INVENTORY_RE.lastIndex = 0
  if (PRIVATE_HOST_OR_INVENTORY_RE.test(out)) {
    PRIVATE_HOST_OR_INVENTORY_RE.lastIndex = 0
    out = out.replace(PRIVATE_HOST_OR_INVENTORY_RE, "[REDACTED_HOST]")
    scrubbedFields.add(`${fieldLabel}:private_host_inventory`)
  }
  return out.trim()
}

const deriveServerSigningKeyHex = (explicitKey?: string | undefined): string => {
  const clean = explicitKey?.trim().toLowerCase() ?? ""
  if (/^[0-9a-f]{64}$/.test(clean)) return clean
  const envSeed = (process.env["OA_NOSTR_SIGNING_KEY"] ?? "").trim().toLowerCase()
  if (/^[0-9a-f]{64}$/.test(envSeed)) return envSeed
  const sessionSecret = (process.env["OA_SESSION_SECRET"] ?? "").trim()
  if (sessionSecret.length > 0) {
    return createHash("sha256")
      .update(`openagents.nip-agent.signing-key.v1:${sessionSecret}`, "utf8")
      .digest("hex")
  }
  return generateNostrKeypair().privateKeyHex
}

const asRecord = (val: unknown): Record<string, unknown> | null =>
  val !== null && typeof val === "object" && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null

interface AccountIdentityState {
  linkedPubkeyHex: string | null
  linkedNpub: string | null
  ownerEncryptedDefault: boolean
  allowRedactedEvalSharing: boolean
  updatedAtMs: number
  lastExportedAtMs: number | null
  readonly importedAgents: Map<string, NipAgentDefinition>
}

export const makeNostrIdentityService = (
  deps: NostrIdentityServiceDeps = {}
): NostrIdentityServiceApi => {
  const replayCache = new Nip98ReplayCache({
    maxEntries: deps.replayCacheMaxEntries ?? 4_096,
    ttlMs: deps.replayCacheTtlMs ?? 180_000
  })
  const defaultSigningKeyHex = deriveServerSigningKeyHex(deps.signingPrivateKeyHex)
  const statesByAccount = new Map<string, AccountIdentityState>()
  const pubkeyToAccount = new Map<string, string>()

  const getOrInitState = (accountId: string): AccountIdentityState => {
    const clean = accountId.trim()
    let st = statesByAccount.get(clean)
    if (!st) {
      st = {
        linkedPubkeyHex: null,
        linkedNpub: null,
        ownerEncryptedDefault: DEFAULT_DATA_RIGHTS_PREFERENCES.ownerEncryptedDefault,
        allowRedactedEvalSharing: DEFAULT_DATA_RIGHTS_PREFERENCES.allowRedactedEvalSharing,
        updatedAtMs: 0,
        lastExportedAtMs: null,
        importedAgents: new Map()
      }
      statesByAccount.set(clean, st)
    }
    return st
  }

  const toDataRights = (st: AccountIdentityState): DataRightsPreferences => ({
    ownerEncryptedDefault: st.ownerEncryptedDefault,
    allowRedactedEvalSharing: st.allowRedactedEvalSharing,
    linkedNpub: st.linkedNpub,
    linkedPubkeyHex: st.linkedPubkeyHex,
    updatedAtMs: st.updatedAtMs
  })

  const verifyNip98Sync = (
    input: VerifyNip98Input
  ): { readonly ok: true; readonly result: Nip98VerificationResult } | { readonly ok: false; readonly err: NostrIdentityError } => {
    const rec = asRecord(input.event)
    if (!rec) {
      return {
        ok: false,
        err: new NostrIdentityError("NIP-98 event must be a JSON object.", 401, "invalid_input")
      }
    }

    if (rec["kind"] !== NIP98_EVENT_KIND) {
      return {
        ok: false,
        err: new NostrIdentityError(
          `Invalid NIP-98 event kind: expected ${NIP98_EVENT_KIND}.`,
          401,
          "invalid_kind"
        )
      }
    }

    const sigCheck = verifyNostrEvent(rec)
    if (!sigCheck.ok) {
      const isIdErr = sigCheck.reason.toLowerCase().includes("event id")
      return {
        ok: false,
        err: new NostrIdentityError(
          sigCheck.reason,
          401,
          isIdErr ? "invalid_event_id" : "invalid_signature"
        )
      }
    }

    const ev = rec as unknown as SignedNostrEvent
    const nowMs = input.nowMs ?? Date.now()
    const nowSec = Math.floor(nowMs / 1000)
    const maxSkew = input.maxSkewSeconds ?? DEFAULT_NIP98_MAX_SKEW_SECONDS
    if (Math.abs(nowSec - ev.created_at) > maxSkew) {
      return {
        ok: false,
        err: new NostrIdentityError(
          `NIP-98 event timestamp outside allowed ±${maxSkew}s window.`,
          401,
          "expired_timestamp"
        )
      }
    }

    let methodTag = ""
    let urlTag = ""
    for (const tag of ev.tags) {
      if (tag.length >= 2 && tag[0] === "method" && methodTag.length === 0) {
        methodTag = tag[1]!.trim().toUpperCase()
      }
      if (tag.length >= 2 && tag[0] === "u" && urlTag.length === 0) {
        urlTag = tag[1]!.trim()
      }
    }

    const expectedMethod = input.expectedMethod.trim().toUpperCase()
    if (methodTag !== expectedMethod) {
      return {
        ok: false,
        err: new NostrIdentityError(
          `NIP-98 method tag mismatch: expected ${expectedMethod}, got ${methodTag || "(missing)"}.`,
          401,
          "method_mismatch"
        )
      }
    }

    const normEventUrl = normalizeComparableUrl(urlTag)
    if (!normEventUrl) {
      return {
        ok: false,
        err: new NostrIdentityError("NIP-98 event is missing a valid 'u' URL tag.", 401, "url_mismatch")
      }
    }

    if (input.expectedUrl !== undefined && input.expectedUrl.trim().length > 0) {
      const normExpected = normalizeComparableUrl(input.expectedUrl)
      if (!normExpected || normEventUrl !== normExpected) {
        return {
          ok: false,
          err: new NostrIdentityError(
            `NIP-98 URL tag mismatch: expected ${normExpected ?? input.expectedUrl}, got ${normEventUrl}.`,
            401,
            "url_mismatch"
          )
        }
      }
    }

    if (input.checkReplay !== false) {
      const accepted = replayCache.checkAndRecord(ev.id, nowMs)
      if (!accepted) {
        return {
          ok: false,
          err: new NostrIdentityError(
            "NIP-98 event replay detected: event ID has already been consumed.",
            401,
            "nip98_replay"
          )
        }
      }
    }

    const npub = pubkeyHexToNpub(ev.pubkey)
    return {
      ok: true,
      result: {
        valid: true,
        pubkeyHex: ev.pubkey,
        npub,
        eventId: ev.id,
        method: methodTag,
        url: urlTag,
        createdAt: ev.created_at
      }
    }
  }

  return NostrIdentityService.of({
    verifyNip98: (input) =>
      Effect.suspend(() => {
        const res = verifyNip98Sync(input)
        return res.ok ? Effect.succeed(res.result) : Effect.fail(res.err)
      }),

    verifyNip98Header: (header, opts) =>
      Effect.suspend(() => {
        if (!header || !header.startsWith("Nostr ")) {
          return Effect.fail(
            new NostrIdentityError("Missing or malformed Authorization: Nostr header.", 401, "invalid_input")
          )
        }
        const rawB64 = header.slice(6).trim()
        if (rawB64.length === 0) {
          return Effect.fail(
            new NostrIdentityError("Empty NIP-98 Authorization payload.", 401, "invalid_input")
          )
        }
        let parsed: unknown
        try {
          parsed = JSON.parse(Buffer.from(rawB64, "base64").toString("utf8"))
        } catch {
          return Effect.fail(
            new NostrIdentityError("Failed to decode base64 NIP-98 JSON event.", 401, "invalid_input")
          )
        }
        const res = verifyNip98Sync({
          event: parsed,
          expectedMethod: opts.expectedMethod,
          expectedUrl: opts.expectedUrl,
          nowMs: opts.nowMs,
          maxSkewSeconds: opts.maxSkewSeconds,
          checkReplay: opts.checkReplay
        })
        return res.ok ? Effect.succeed(res.result) : Effect.fail(res.err)
      }),

    authenticateNip98: (input) =>
      Effect.suspend(() => {
        const verified = verifyNip98Sync({
          event: input.event,
          expectedMethod: input.expectedMethod,
          expectedUrl: input.expectedUrl,
          nowMs: input.nowMs,
          checkReplay: true
        })
        if (!verified.ok) return Effect.fail(verified.err)
        const { pubkeyHex, npub } = verified.result
        const nowMs = input.nowMs ?? Date.now()

        let resolvedAccountId: string
        let linked = false
        if (input.linkToCurrentAccount && input.currentAccountId && input.currentAccountId.trim().length > 0) {
          resolvedAccountId = input.currentAccountId.trim()
          const st = getOrInitState(resolvedAccountId)
          if (st.linkedPubkeyHex && st.linkedPubkeyHex !== pubkeyHex) {
            pubkeyToAccount.delete(st.linkedPubkeyHex)
          }
          st.linkedPubkeyHex = pubkeyHex
          st.linkedNpub = npub
          st.updatedAtMs = nowMs
          pubkeyToAccount.set(pubkeyHex, resolvedAccountId)
          linked = true
        } else {
          const existingAccount = pubkeyToAccount.get(pubkeyHex)
          resolvedAccountId = existingAccount ?? `npub_${pubkeyHex.slice(0, 16)}`
          const st = getOrInitState(resolvedAccountId)
          st.linkedPubkeyHex = pubkeyHex
          st.linkedNpub = npub
          st.updatedAtMs = nowMs
          pubkeyToAccount.set(pubkeyHex, resolvedAccountId)
          linked = true
        }

        return Effect.succeed({
          verification: verified.result,
          accountId: resolvedAccountId,
          pubkeyHex,
          npub,
          linked
        })
      }),

    unlinkIdentity: (accountId) =>
      Effect.sync(() => {
        const st = getOrInitState(accountId)
        if (st.linkedPubkeyHex) {
          if (pubkeyToAccount.get(st.linkedPubkeyHex) === accountId.trim()) {
            pubkeyToAccount.delete(st.linkedPubkeyHex)
          }
        }
        st.linkedPubkeyHex = null
        st.linkedNpub = null
        st.updatedAtMs = Date.now()
        return toDataRights(st)
      }),

    getStatus: (accountId) =>
      Effect.gen(function*() {
        const cleanAcct = accountId.trim()
        const st = getOrInitState(cleanAcct)
        const traces =
          deps.traceStore !== undefined
            ? yield* deps.traceStore
                .listTraces(cleanAcct, { limit: 200 })
                .pipe(Effect.orElseSucceed(() => []))
            : []
        const runtimes =
          deps.runtimeStore !== undefined
            ? yield* deps.runtimeStore
                .listRuntimes(cleanAcct, { includeProjectedNative: true })
                .pipe(Effect.orElseSucceed(() => []))
            : []
        const nowMs = Date.now()
        return {
          accountId: cleanAcct,
          linkedNpub: st.linkedNpub,
          linkedPubkeyHex: st.linkedPubkeyHex,
          dataRights: toDataRights(st),
          exportSummary: {
            traceCount: traces.length,
            runtimeCount: runtimes.length,
            ownerEncryptedDefault: st.ownerEncryptedDefault,
            allowRedactedEvalSharing: st.allowRedactedEvalSharing,
            lastExportedAtMs: st.lastExportedAtMs
          },
          checkedAtMs: nowMs
        }
      }),

    getDataRights: (accountId) =>
      Effect.sync(() => toDataRights(getOrInitState(accountId))),

    updateDataRights: (accountId, patch, nowMs = Date.now()) =>
      Effect.sync(() => {
        const st = getOrInitState(accountId)
        if (typeof patch.ownerEncryptedDefault === "boolean") {
          st.ownerEncryptedDefault = patch.ownerEncryptedDefault
        }
        if (typeof patch.allowRedactedEvalSharing === "boolean") {
          st.allowRedactedEvalSharing = patch.allowRedactedEvalSharing
        }
        st.updatedAtMs = nowMs
        return toDataRights(st)
      }),

    markExported: (accountId, atMs = Date.now()) =>
      Effect.sync(() => {
        const st = getOrInitState(accountId)
        st.lastExportedAtMs = atMs
      }),

    exportNipAgentDefinition: (accountId, input = {}, opts = {}) =>
      Effect.gen(function*() {
        const cleanAcct = accountId.trim()
        const st = getOrInitState(cleanAcct)
        const nowMs = opts.nowMs ?? Date.now()
        const createdAt = Math.floor(nowMs / 1000)
        const scrubbedFields = new Set<string>()

        // Scrub any supplied extra environment tokens/secrets (never emitted in portable definition!)
        if (input.extraEnv) {
          for (const key of Object.keys(input.extraEnv)) {
            if (isSensitiveProviderEnvKey(key)) {
              scrubbedFields.add(`extraEnv:${key}`)
            } else {
              scrubbedFields.add(`extraEnv:${key}:omitted_local_env`)
            }
          }
        }

        const name = scrubPortableText(
          input.name?.trim() || "OpenAgents Portable Workspace Agent",
          "name",
          scrubbedFields
        ).slice(0, 120)
        const description = scrubPortableText(
          input.description?.trim() ||
            "Portable secret-scrubbed OpenAgents agent and runtime definition (NIP-AGENT kind 30187).",
          "description",
          scrubbedFields
        ).slice(0, 500)
        const dTag = slugifyDTag(input.dTag ?? name)
        const defaultModel = scrubPortableText(
          input.defaultModel?.trim() || "google/gemini-4-neon",
          "defaultModel",
          scrubbedFields
        ).slice(0, 120)
        const executionMode = input.executionMode ?? "auto"
        const systemPromptSummary = scrubPortableText(
          input.systemPromptSummary?.trim() ||
            "Human-supremacy coding agent with explicit approval gates and zero embedded secrets.",
          "systemPromptSummary",
          scrubbedFields
        ).slice(0, 1000)

        const portableRuntimes: Array<NipAgentRuntimeEntry> = []

        // 1. Include registered runtimes from AgentRuntimeStore (scrubbing local host IDs, private endpoints, and env tokens)
        if (deps.runtimeStore !== undefined) {
          const stored = yield* deps.runtimeStore
            .listRuntimes(cleanAcct, { includeProjectedNative: true })
            .pipe(Effect.orElseSucceed(() => []))
          for (const rt of stored) {
            if (rt.desktopHostId) {
              scrubbedFields.add(`runtime.${rt.runtimeId}:desktopHostId`)
            }
            const cleanDisplayName = scrubPortableText(
              rt.displayName,
              `runtime.${rt.runtimeId}.displayName`,
              scrubbedFields
            )
            let model: string | undefined
            if (rt.transportConfig.kind === "openai_compat" && rt.transportConfig.model) {
              model = scrubPortableText(
                rt.transportConfig.model,
                `runtime.${rt.runtimeId}.model`,
                scrubbedFields
              )
            }
            if (
              rt.transportConfig.kind === "openai_compat" ||
              rt.transportConfig.kind === "remote_api" ||
              rt.transportConfig.kind === "remote_ws" ||
              rt.transportConfig.kind === "acp_http" ||
              rt.transportConfig.kind === "acp_ws" ||
              rt.transportConfig.kind === "a2a"
            ) {
              const rawUrl =
                "baseUrl" in rt.transportConfig
                  ? rt.transportConfig.baseUrl
                  : "endpointUrl" in rt.transportConfig
                    ? rt.transportConfig.endpointUrl
                    : ""
              if (rawUrl && !validateProviderBaseUrl(rawUrl).ok) {
                scrubbedFields.add(`runtime.${rt.runtimeId}:private_endpoint`)
              } else if (rawUrl) {
                scrubbedFields.add(`runtime.${rt.runtimeId}:endpoint_omitted`)
              }
            }
            const caps: Array<string> = []
            if (rt.capabilities.midTurnSteer) caps.push("mid_turn_steer")
            if (rt.capabilities.planCard) caps.push("plan_card")
            if (rt.capabilities.nativeFork) caps.push("native_fork")
            if (rt.capabilities.nativeRollback) caps.push("native_rollback")
            if (rt.capabilities.hasDiffs) caps.push("diffs")
            portableRuntimes.push({
              slug: slugifyDTag(rt.runtimeId),
              displayName: cleanDisplayName || "Runtime",
              kind: rt.kind,
              transportKind: rt.transportConfig.kind,
              hostScope: rt.hostScope,
              ...(model !== undefined && model.length > 0 ? { model } : {}),
              capabilities: caps
            })
          }
        }

        // 2. Include caller-supplied custom runtimes, strictly scrubbing all env secrets, local hostnames, and private endpoints
        for (let idx = 0; idx < (input.runtimes ?? []).length; idx++) {
          const rt = input.runtimes![idx]!
          const label = `customRuntime[${idx}]`
          if (rt.desktopHostId) scrubbedFields.add(`${label}:desktopHostId`)
          if (rt.hostname) scrubbedFields.add(`${label}:hostname`)
          if (rt.endpointUrl) {
            scrubbedFields.add(
              validateProviderBaseUrl(rt.endpointUrl).ok
                ? `${label}:endpointUrl_omitted`
                : `${label}:private_endpoint`
            )
          }
          if (rt.env) {
            for (const envKey of Object.keys(rt.env)) {
              scrubbedFields.add(
                isSensitiveProviderEnvKey(envKey)
                  ? `${label}.env:${envKey}`
                  : `${label}.env:${envKey}:omitted_local_env`
              )
            }
          }
          const cleanName = scrubPortableText(rt.displayName, `${label}.displayName`, scrubbedFields)
          const cleanModel = rt.model
            ? scrubPortableText(rt.model, `${label}.model`, scrubbedFields)
            : undefined
          const cleanCaps = (rt.capabilities ?? [])
            .map((c) => scrubPortableText(c, `${label}.capability`, scrubbedFields))
            .filter((c) => c.length > 0)
            .slice(0, 16)
          portableRuntimes.push({
            slug: slugifyDTag(rt.slug ?? cleanName),
            displayName: cleanName || `Runtime ${idx + 1}`,
            kind: scrubPortableText(rt.kind, `${label}.kind`, scrubbedFields) || "custom",
            transportKind:
              scrubPortableText(rt.transportKind ?? "portable", `${label}.transportKind`, scrubbedFields) ||
              "portable",
            hostScope:
              scrubPortableText(rt.hostScope ?? "cloud", `${label}.hostScope`, scrubbedFields) ||
              "cloud",
            ...(cleanModel !== undefined && cleanModel.length > 0 ? { model: cleanModel } : {}),
            capabilities: cleanCaps
          })
        }

        const cleanTags = Array.from(
          new Set(
            (input.tags ?? ["openagents", "nip-agent"])
              .map((t) => scrubPortableText(t, "tags", scrubbedFields).toLowerCase())
              .filter((t) => t.length > 0)
          )
        ).slice(0, 16)

        const signingKeyHex =
          opts.privateKeyHex && /^[0-9a-f]{64}$/i.test(opts.privateKeyHex.trim())
            ? opts.privateKeyHex.trim().toLowerCase()
            : defaultSigningKeyHex
        const authorPubkey = getPublicKeyHex(signingKeyHex)
        const authorNpub = pubkeyHexToNpub(authorPubkey)

        const bodyPayload = {
          schemaVersion: NIP_AGENT_SCHEMA_VERSION,
          kind: NIP_AGENT_EVENT_KIND,
          dTag,
          name,
          description,
          authorPubkey,
          authorNpub,
          createdAt,
          defaultModel,
          executionMode,
          systemPromptSummary,
          runtimes: portableRuntimes,
          tags: cleanTags,
          scrubbedFields: Array.from(scrubbedFields).sort()
        }

        const canonicalContent = canonicalizeAtifJson(bodyPayload)

        // Fail-closed defense-in-depth leak check before signing
        const secretTripwire = scanAtifForSecrets(canonicalContent)
        if (!secretTripwire.ok) {
          return yield* Effect.fail(
            new NostrIdentityError(
              `NIP-AGENT export blocked by secret tripwire (${secretTripwire.rule}).`,
              422,
              "unredacted_secret"
            )
          )
        }
        const manifestLeaks = detectManifestSensitiveLeaks(canonicalContent)
        if (manifestLeaks.length > 0) {
          return yield* Effect.fail(
            new NostrIdentityError(
              `NIP-AGENT export blocked due to sensitive material (${manifestLeaks.join(", ")}).`,
              422,
              "unredacted_secret"
            )
          )
        }

        const digestSha256 = computeSha256Hex(canonicalContent)
        const nostrEvent = signNostrEvent(
          {
            pubkey: authorPubkey,
            created_at: createdAt,
            kind: NIP_AGENT_EVENT_KIND,
            tags: [
              ["d", dTag],
              ["name", name],
              ["schema", NIP_AGENT_SCHEMA_VERSION],
              ["digest", digestSha256],
              ...cleanTags.map((t) => ["t", t] as const)
            ],
            content: canonicalContent
          },
          signingKeyHex
        )

        st.lastExportedAtMs = nowMs

        return {
          ...bodyPayload,
          digestSha256,
          nostrEvent
        } satisfies NipAgentDefinition
      }),

    importNipAgentDefinition: (accountId, input, nowMs = Date.now()) =>
      Effect.suspend((): Effect.Effect<ImportNipAgentResult, NostrIdentityError> => {
        const rawDef = asRecord(input.definition)
        const rawEvent = input.nostrEvent ?? (rawDef ? rawDef["nostrEvent"] : undefined)
        if (!rawEvent) {
          return Effect.fail(
            new NostrIdentityError(
              "NIP-AGENT import requires a signed kind 30187 Nostr event.",
              400,
              "invalid_input"
            )
          )
        }

        const sigCheck = verifyNostrEvent(rawEvent)
        if (!sigCheck.ok) {
          return Effect.fail(
            new NostrIdentityError(
              `NIP-AGENT signature verification failed: ${sigCheck.reason}`,
              400,
              sigCheck.reason.toLowerCase().includes("event id")
                ? "invalid_event_id"
                : "invalid_signature"
            )
          )
        }

        const ev = rawEvent as SignedNostrEvent
        if (ev.kind !== NIP_AGENT_EVENT_KIND) {
          return Effect.fail(
            new NostrIdentityError(
              `Expected NIP-AGENT event kind ${NIP_AGENT_EVENT_KIND}, received ${ev.kind}.`,
              400,
              "invalid_kind"
            )
          )
        }

        // Fail-closed secret check on imported content
        const secretCheck = scanAtifForSecrets(ev.content)
        if (!secretCheck.ok) {
          return Effect.fail(
            new NostrIdentityError(
              `Imported NIP-AGENT bundle contains unredacted secret (${secretCheck.rule}).`,
              422,
              "unredacted_secret"
            )
          )
        }
        const leakHits = detectManifestSensitiveLeaks(ev.content)
        if (leakHits.length > 0) {
          return Effect.fail(
            new NostrIdentityError(
              `Imported NIP-AGENT bundle contains sensitive local material (${leakHits.join(", ")}).`,
              422,
              "unredacted_secret"
            )
          )
        }

        let parsedBody: Record<string, unknown> | null = null
        try {
          parsedBody = asRecord(JSON.parse(ev.content))
        } catch {
          return Effect.fail(
            new NostrIdentityError("NIP-AGENT event content is not valid JSON.", 400, "invalid_input")
          )
        }
        if (!parsedBody) {
          return Effect.fail(
            new NostrIdentityError("NIP-AGENT event content must be a JSON object.", 400, "invalid_input")
          )
        }

        if (parsedBody["schemaVersion"] !== NIP_AGENT_SCHEMA_VERSION) {
          return Effect.fail(
            new NostrIdentityError(
              `Unsupported NIP-AGENT schemaVersion "${String(parsedBody["schemaVersion"])}".`,
              400,
              "invalid_input"
            )
          )
        }

        const computedDigest = computeSha256Hex(ev.content)
        const digestTag = ev.tags.find((t) => t.length >= 2 && t[0] === "digest")?.[1]
        if (digestTag && digestTag !== computedDigest) {
          return Effect.fail(
            new NostrIdentityError(
              "NIP-AGENT digest tag does not match event content SHA-256.",
              400,
              "invalid_input"
            )
          )
        }
        if (
          rawDef &&
          typeof rawDef["digestSha256"] === "string" &&
          rawDef["digestSha256"] !== computedDigest
        ) {
          return Effect.fail(
            new NostrIdentityError(
              "NIP-AGENT definition digestSha256 does not match signed event content.",
              400,
              "invalid_input"
            )
          )
        }

        const authorPubkey = ev.pubkey
        const authorNpub = pubkeyHexToNpub(authorPubkey)
        if (
          typeof parsedBody["authorPubkey"] === "string" &&
          parsedBody["authorPubkey"] !== authorPubkey
        ) {
          return Effect.fail(
            new NostrIdentityError(
              "NIP-AGENT authorPubkey does not match signed event pubkey.",
              400,
              "invalid_signature"
            )
          )
        }
        if (typeof parsedBody["authorNpub"] === "string") {
          const decodedAuthor = npubToPubkeyHex(parsedBody["authorNpub"])
          if (decodedAuthor !== authorPubkey) {
            return Effect.fail(
              new NostrIdentityError(
                "NIP-AGENT authorNpub does not match signed event pubkey.",
                400,
                "invalid_signature"
              )
            )
          }
        }

        const dTag =
          (typeof parsedBody["dTag"] === "string" && parsedBody["dTag"].trim()) ||
          ev.tags.find((t) => t.length >= 2 && t[0] === "d")?.[1] ||
          "imported-agent"
        const name =
          typeof parsedBody["name"] === "string" && parsedBody["name"].trim().length > 0
            ? parsedBody["name"].trim()
            : ""
        if (name.length === 0) {
          return Effect.fail(
            new NostrIdentityError("NIP-AGENT definition is missing a non-empty name.", 400, "invalid_input")
          )
        }

        const rawRuntimes = Array.isArray(parsedBody["runtimes"]) ? parsedBody["runtimes"] : []
        const runtimes: Array<NipAgentRuntimeEntry> = []
        for (const item of rawRuntimes) {
          const rt = asRecord(item)
          if (!rt || typeof rt["displayName"] !== "string" || typeof rt["kind"] !== "string") {
            continue
          }
          runtimes.push({
            slug: typeof rt["slug"] === "string" ? rt["slug"] : slugifyDTag(rt["displayName"]),
            displayName: rt["displayName"],
            kind: rt["kind"],
            transportKind: typeof rt["transportKind"] === "string" ? rt["transportKind"] : "portable",
            hostScope: typeof rt["hostScope"] === "string" ? rt["hostScope"] : "cloud",
            ...(typeof rt["model"] === "string" ? { model: rt["model"] } : {}),
            capabilities: Array.isArray(rt["capabilities"])
              ? rt["capabilities"].filter((c): c is string => typeof c === "string")
              : []
          })
        }

        const execModeRaw = parsedBody["executionMode"]
        const executionMode: "auto" | "ask" | "plan" =
          execModeRaw === "ask" || execModeRaw === "plan" ? execModeRaw : "auto"

        const definition: NipAgentDefinition = {
          schemaVersion: NIP_AGENT_SCHEMA_VERSION,
          kind: NIP_AGENT_EVENT_KIND,
          dTag,
          name,
          description:
            typeof parsedBody["description"] === "string" ? parsedBody["description"] : "",
          authorPubkey,
          authorNpub,
          createdAt: ev.created_at,
          defaultModel:
            typeof parsedBody["defaultModel"] === "string"
              ? parsedBody["defaultModel"]
              : "google/gemini-4-neon",
          executionMode,
          systemPromptSummary:
            typeof parsedBody["systemPromptSummary"] === "string"
              ? parsedBody["systemPromptSummary"]
              : "",
          runtimes,
          tags: Array.isArray(parsedBody["tags"])
            ? parsedBody["tags"].filter((t): t is string => typeof t === "string")
            : [],
          scrubbedFields: Array.isArray(parsedBody["scrubbedFields"])
            ? parsedBody["scrubbedFields"].filter((t): t is string => typeof t === "string")
            : [],
          digestSha256: computedDigest,
          nostrEvent: ev
        }

        const st = getOrInitState(accountId)
        st.importedAgents.set(dTag, definition)

        return Effect.succeed({
          ok: true as const,
          definition,
          importedAtMs: nowMs
        })
      }),

    listImportedAgents: (accountId) =>
      Effect.sync(() => Array.from(getOrInitState(accountId).importedAgents.values()))
  })
}

export class NostrIdentityService extends Context.Service<
  NostrIdentityService,
  NostrIdentityServiceApi
>()("openagents/NostrIdentityService") {
  static readonly make = makeNostrIdentityService

  static readonly layerMemory: Layer.Layer<NostrIdentityService> = Layer.sync(
    NostrIdentityService,
    () => makeNostrIdentityService()
  )

  static readonly layerLive: Layer.Layer<NostrIdentityService> = Layer.effect(
    NostrIdentityService,
    Effect.gen(function*() {
      const runtimeStoreOpt = yield* Effect.serviceOption(AgentRuntimeStore)
      const traceStoreOpt = yield* Effect.serviceOption(TraceArchiveStore)
      return makeNostrIdentityService({
        runtimeStore: Option.getOrUndefined(runtimeStoreOpt),
        traceStore: Option.getOrUndefined(traceStoreOpt)
      })
    })
  )
}
