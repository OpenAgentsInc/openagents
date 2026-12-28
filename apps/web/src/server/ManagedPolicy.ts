import { createHash } from "node:crypto"
import * as fs from "node:fs/promises"
import * as os from "node:os"
import { Data, Context, Effect, Layer, Schema } from "effect"
import { type HttpServerRequest, HttpServerResponse } from "effect/http"
import {
  isBrowserOriginAllowedByManagedPolicy
} from "@openagentsinc/shared/browser-policy.ts"
import { type AuthError, type AuthPrincipal } from "./Auth.ts"
import {
  clampRuntimeModeToPolicy,
  evaluateRuntimePolicy,
  isProviderAllowedByPolicy,
  isRuntimeAllowedByPolicy,
  isRuntimeModeAllowedByPolicy,
  isSettingLockedByPolicy,
  ManagedPolicyDocument,
  type ManagedPolicySummary,
  type ManagedRuntimeMode,
  type ManagedRuntimePolicySpec,
  UNMANAGED_POLICY_SUMMARY
} from "@openagentsinc/shared/managed-policy.ts"

/**
 * Fail-closed Enterprise Managed Policy service.
 *
 * When a policy file or environment policy is present, any parse/schema/read
 * error fails startup or loading with `ManagedPolicyError` rather than silently
 * downgrading to unmanaged mode.
 */
export class ManagedPolicyError extends Data.TaggedError("ManagedPolicyError")<{
  readonly source: string
  readonly reason: string
  readonly status: 403
  readonly message: string
  readonly failClosedValue?: unknown
}> {
  constructor(source: string, reason: string, failClosedValue?: unknown) {
    super({
      source,
      reason,
      status: 403,
      message: `Managed policy error (${source}): ${reason}`,
      ...(failClosedValue !== undefined ? { failClosedValue } : {})
    })
  }
}

export interface ManagedPolicyProfileConfig {
  readonly profile: string
  readonly document?: ManagedPolicyDocument | undefined
  /**
   * Enterprise fail-closed poison pill (`failClosedValue`).
   * When set to any non-null, non-false value (or when an unrecognized directive/poison pill
   * is pushed to fleet instances), policy evaluation refuses to fall open and fails closed (403).
   */
  readonly failClosedValue?: unknown
  readonly instanceAllowlist?: ReadonlyArray<string> | undefined
}

export interface ManagedPolicySelfPayload {
  readonly profile: string
  readonly instanceId: string
  readonly etag: string
  readonly failClosed: boolean
  readonly failClosedValue: null
  readonly summary: ManagedPolicySummary
  readonly document: ManagedPolicyDocument | null
}

export interface ManagedPolicyApi {
  readonly source: string
  readonly document: ManagedPolicyDocument | undefined
  readonly summary: ManagedPolicySummary
  readonly registerProfile: (
    config: ManagedPolicyProfileConfig
  ) => Effect.Effect<void, ManagedPolicyError>
  readonly resolveSelfProfile: (input: {
    readonly profile: string
    readonly instanceId: string
  }) => Effect.Effect<ManagedPolicySelfPayload, ManagedPolicyError>
  readonly clampRuntimeMode: (requested: ManagedRuntimeMode) => ManagedRuntimeMode
  readonly isRuntimeModeAllowed: (requested: ManagedRuntimeMode) => boolean
  readonly isBypassAllowed: () => boolean
  readonly isProviderAllowed: (provider: string) => boolean
  readonly isRuntimeAllowed: (runtimeSpec: ManagedRuntimePolicySpec) => boolean
  readonly isCustomLocalAcpAllowed: () => boolean
  readonly isExternalBrowserSessionsAllowed: () => boolean
  readonly isExternalBrowserOriginAllowed: (origin: string) => boolean
  readonly isWebhooksAllowed: () => boolean
  readonly isPreviewTunnelAllowed: () => boolean
  readonly isSettingLocked: (settingPath: string) => boolean
  readonly assertSettingUnlocked: (
    settingPath: string
  ) => Effect.Effect<void, ManagedPolicyError>
  readonly assertProviderAllowed: (
    provider: string
  ) => Effect.Effect<void, ManagedPolicyError>
  readonly assertRuntimeAllowed: (
    runtimeSpec: ManagedRuntimePolicySpec
  ) => Effect.Effect<void, ManagedPolicyError>
  readonly assertExternalBrowserOriginAllowed: (
    origin: string
  ) => Effect.Effect<void, ManagedPolicyError>
  readonly assertWebhooksAllowed: () => Effect.Effect<void, ManagedPolicyError>
  readonly assertPreviewTunnelAllowed: () => Effect.Effect<void, ManagedPolicyError>
}

export const defaultManagedPolicyPath = (
  platform: NodeJS.Platform = os.platform()
): string => {
  if (platform === "darwin") {
    return "/Library/Application Support/OpenAgents/policy.json"
  }
  if (platform === "win32") {
    return "C:\\ProgramData\\OpenAgents\\policy.json"
  }
  return "/etc/openagents/policy.json"
}

const canonicalizePolicyDocument = (doc: ManagedPolicyDocument): ManagedPolicyDocument => {
  const organization = doc.organization.trim()
  const allowedProviders =
    doc.allowedProviders !== undefined
      ? [...new Set(doc.allowedProviders.map((p) => p.trim().toLowerCase()).filter(Boolean))].sort()
      : undefined
  const allowedRuntimes =
    doc.allowedRuntimes !== undefined
      ? [...new Set(doc.allowedRuntimes.map((r) => r.trim().toLowerCase()).filter(Boolean))].sort()
      : undefined
  const allowedBrowserOrigins =
    doc.allowedBrowserOrigins !== undefined
      ? [
          ...new Set(
            doc.allowedBrowserOrigins.map((o) => o.trim().toLowerCase()).filter(Boolean)
          )
        ].sort()
      : undefined
  const lockedSettings =
    doc.lockedSettings !== undefined
      ? [...new Set(doc.lockedSettings.map((s) => s.trim()).filter(Boolean))].sort()
      : undefined
  const supportUrl =
    doc.supportUrl !== undefined && doc.supportUrl.trim().length > 0
      ? doc.supportUrl.trim()
      : undefined
  return {
    organization,
    ...(supportUrl !== undefined ? { supportUrl } : {}),
    ...(doc.maxRuntimeMode !== undefined ? { maxRuntimeMode: doc.maxRuntimeMode } : {}),
    ...(allowedProviders !== undefined ? { allowedProviders } : {}),
    ...(allowedRuntimes !== undefined ? { allowedRuntimes } : {}),
    ...(doc.allowCustomLocalAcp !== undefined
      ? { allowCustomLocalAcp: doc.allowCustomLocalAcp }
      : {}),
    ...(doc.allowExternalBrowserSessions !== undefined
      ? { allowExternalBrowserSessions: doc.allowExternalBrowserSessions }
      : {}),
    ...(allowedBrowserOrigins !== undefined ? { allowedBrowserOrigins } : {}),
    ...(doc.disableWebhooks !== undefined ? { disableWebhooks: doc.disableWebhooks } : {}),
    ...(doc.disablePreviewTunnel !== undefined
      ? { disablePreviewTunnel: doc.disablePreviewTunnel }
      : {}),
    ...(lockedSettings !== undefined ? { lockedSettings } : {})
  }
}

export const computePolicyFingerprint = (doc: ManagedPolicyDocument): string => {
  const canonical = canonicalizePolicyDocument(doc)
  return createHash("sha256")
    .update(JSON.stringify(canonical))
    .digest("hex")
    .slice(0, 12)
}

export const validateManagedPolicyDocument = (
  source: string,
  raw: unknown
): Effect.Effect<ManagedPolicyDocument, ManagedPolicyError> =>
  Effect.gen(function*() {
    let candidate = raw
    if (typeof raw === "object" && raw !== null && !Array.isArray(raw) && "failClosedValue" in raw) {
      const fcv = (raw as Record<string, unknown>)["failClosedValue"]
      if (fcv !== undefined && fcv !== null && fcv !== false) {
        return yield* Effect.fail(
          new ManagedPolicyError(
            source,
            `Policy poison pill triggered (failClosedValue=${JSON.stringify(fcv)}).`,
            fcv
          )
        )
      }
      const { failClosedValue: _benignNull, ...rest } = raw as Record<string, unknown>
      candidate = rest
    }
    const decoded = yield* Schema.decodeUnknownEffect(ManagedPolicyDocument, {
      onExcessProperty: "error"
    })(candidate).pipe(
      Effect.mapError(
        (err) => new ManagedPolicyError(source, `Invalid policy schema: ${String(err)}`)
      )
    )
    const normalized = canonicalizePolicyDocument(decoded)
    if (normalized.organization.length === 0) {
      return yield* Effect.fail(
        new ManagedPolicyError(source, "Policy 'organization' must be a non-empty string.")
      )
    }
    if (normalized.supportUrl !== undefined) {
      try {
        const parsed = new URL(normalized.supportUrl)
        if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
          return yield* Effect.fail(
            new ManagedPolicyError(source, "Policy 'supportUrl' must use http or https.")
          )
        }
      } catch {
        return yield* Effect.fail(
          new ManagedPolicyError(source, "Policy 'supportUrl' is not a valid URL.")
        )
      }
    }
    if (normalized.allowedProviders !== undefined && normalized.allowedProviders.length === 0) {
      return yield* Effect.fail(
        new ManagedPolicyError(
          source,
          "Policy 'allowedProviders' cannot be empty when specified."
        )
      )
    }
    return normalized
  })

export const buildManagedPolicyApi = (
  source: string,
  document: ManagedPolicyDocument | undefined
): ManagedPolicyApi => {
  const summary: ManagedPolicySummary =
    document === undefined
      ? { ...UNMANAGED_POLICY_SUMMARY, source }
      : {
          managed: true,
          source,
          organization: document.organization,
          fingerprint: computePolicyFingerprint(document),
          ...(document.supportUrl !== undefined ? { supportUrl: document.supportUrl } : {}),
          maxRuntimeMode: document.maxRuntimeMode ?? null,
          allowedProviders:
            document.allowedProviders !== undefined ? [...document.allowedProviders] : null,
          allowedRuntimes:
            document.allowedRuntimes !== undefined && document.allowedRuntimes.length > 0
              ? [...document.allowedRuntimes]
              : null,
          allowCustomLocalAcp: document.allowCustomLocalAcp !== false,
          allowExternalBrowserSessions: document.allowExternalBrowserSessions !== false,
          allowedBrowserOrigins:
            document.allowedBrowserOrigins !== undefined
              ? [...document.allowedBrowserOrigins]
              : null,
          disableWebhooks: document.disableWebhooks === true,
          disablePreviewTunnel: document.disablePreviewTunnel === true,
          lockedSettings: document.lockedSettings ? [...document.lockedSettings] : []
        }

  const isSettingLocked = (settingPath: string): boolean =>
    isSettingLockedByPolicy(settingPath, summary.lockedSettings)

  const isProviderAllowed = (provider: string): boolean =>
    isProviderAllowedByPolicy(provider, summary.allowedProviders)

  const isRuntimeAllowed = (runtimeSpec: ManagedRuntimePolicySpec): boolean =>
    isRuntimeAllowedByPolicy(summary, runtimeSpec)

  const profiles = new Map<string, {
    readonly profile: string
    readonly api: ManagedPolicyApi | null
    readonly failClosedValue: unknown
    readonly instanceAllowlist: ReadonlySet<string> | null
  }>()

  const computeProfileEtag = (profile: string, summaryVal: ManagedPolicySummary): string => {
    const hash = createHash("sha256")
      .update(JSON.stringify({ profile, summary: summaryVal }))
      .digest("hex")
      .slice(0, 24)
    return `"sha256-${hash}"`
  }

  return {
    source,
    document,
    summary,
    registerProfile: (cfg) =>
      Effect.gen(function*() {
        const cleanProfile = cfg.profile.trim().toLowerCase()
        if (!/^[a-z0-9._-]{1,64}$/.test(cleanProfile)) {
          return yield* Effect.fail(
            new ManagedPolicyError(`profile:${cfg.profile}`, "Invalid policy profile name.")
          )
        }
        const validatedDoc =
          cfg.document !== undefined
            ? yield* validateManagedPolicyDocument(`profile:${cleanProfile}`, cfg.document)
            : undefined
        const subApi =
          validatedDoc !== undefined
            ? buildManagedPolicyApi(`profile:${cleanProfile}`, validatedDoc)
            : null
        const allowSet =
          cfg.instanceAllowlist && cfg.instanceAllowlist.length > 0
            ? new Set(cfg.instanceAllowlist.map((id) => id.trim()).filter(Boolean))
            : null
        profiles.set(cleanProfile, {
          profile: cleanProfile,
          api: subApi,
          failClosedValue: cfg.failClosedValue,
          instanceAllowlist: allowSet
        })
      }),
    resolveSelfProfile: ({ profile, instanceId }) =>
      Effect.gen(function*() {
        const cleanProfile = (profile.trim() || "default").toLowerCase()
        if (!/^[a-z0-9._-]{1,64}$/.test(cleanProfile)) {
          return yield* Effect.fail(
            new ManagedPolicyError(source, `Invalid policy profile "${profile}".`)
          )
        }
        const registered = profiles.get(cleanProfile)
        if (registered) {
          if (registered.instanceAllowlist && !registered.instanceAllowlist.has(instanceId)) {
            return yield* Effect.fail(
              new ManagedPolicyError(
                `profile:${cleanProfile}`,
                `Instance '${instanceId}' is not authorized for policy profile '${cleanProfile}'.`
              )
            )
          }
          if (
            registered.failClosedValue !== undefined &&
            registered.failClosedValue !== null &&
            registered.failClosedValue !== false
          ) {
            return yield* Effect.fail(
              new ManagedPolicyError(
                `profile:${cleanProfile}`,
                `Policy poison pill triggered (failClosedValue=${JSON.stringify(registered.failClosedValue)}).`,
                registered.failClosedValue
              )
            )
          }
          const targetSummary = registered.api?.summary ?? summary
          const targetDoc = registered.api?.document ?? document ?? null
          return {
            profile: cleanProfile,
            instanceId,
            etag: computeProfileEtag(cleanProfile, targetSummary),
            failClosed: true,
            failClosedValue: null,
            summary: targetSummary,
            document: targetDoc
          }
        }
        if (cleanProfile !== "default") {
          return yield* Effect.fail(
            new ManagedPolicyError(
              source,
              `Unknown enterprise policy profile '${cleanProfile}'; failing closed.`
            )
          )
        }
        return {
          profile: "default",
          instanceId,
          etag: computeProfileEtag("default", summary),
          failClosed: true,
          failClosedValue: null,
          summary,
          document: document ?? null
        }
      }),
    clampRuntimeMode: (requested) => clampRuntimeModeToPolicy(requested, summary.maxRuntimeMode),
    isRuntimeModeAllowed: (requested) =>
      isRuntimeModeAllowedByPolicy(requested, summary.maxRuntimeMode),
    isBypassAllowed: () => isRuntimeModeAllowedByPolicy("auto", summary.maxRuntimeMode),
    isProviderAllowed,
    isRuntimeAllowed,
    isCustomLocalAcpAllowed: () => summary.allowCustomLocalAcp !== false,
    isExternalBrowserSessionsAllowed: () => summary.allowExternalBrowserSessions !== false,
    isExternalBrowserOriginAllowed: (origin) =>
      isBrowserOriginAllowedByManagedPolicy(origin, summary).allowed,
    isWebhooksAllowed: () => !summary.disableWebhooks,
    isPreviewTunnelAllowed: () => !summary.disablePreviewTunnel,
    isSettingLocked,
    assertSettingUnlocked: (settingPath) =>
      isSettingLocked(settingPath)
        ? Effect.fail(
            new ManagedPolicyError(
              source,
              `Setting '${settingPath}' is locked by ${summary.organization ?? "organization"} policy.`
            )
          )
        : Effect.void,
    assertProviderAllowed: (provider) =>
      isProviderAllowed(provider)
        ? Effect.void
        : Effect.fail(
            new ManagedPolicyError(
              source,
              `Provider '${provider}' is not allowed by ${summary.organization ?? "organization"} policy.`
            )
          ),
    assertRuntimeAllowed: (runtimeSpec) => {
      const verdict = evaluateRuntimePolicy(summary, runtimeSpec)
      return verdict.allowed
        ? Effect.void
        : Effect.fail(new ManagedPolicyError(source, verdict.reason))
    },
    assertExternalBrowserOriginAllowed: (origin) => {
      const verdict = isBrowserOriginAllowedByManagedPolicy(origin, summary)
      return verdict.allowed
        ? Effect.void
        : Effect.fail(new ManagedPolicyError(source, verdict.reason))
    },
    assertWebhooksAllowed: () =>
      summary.disableWebhooks
        ? Effect.fail(
            new ManagedPolicyError(
              source,
              `Webhooks are disabled by ${summary.organization ?? "organization"} policy.`
            )
          )
        : Effect.void,
    assertPreviewTunnelAllowed: () =>
      summary.disablePreviewTunnel
        ? Effect.fail(
            new ManagedPolicyError(
              source,
              `Preview tunnels are disabled by ${summary.organization ?? "organization"} policy.`
            )
          )
        : Effect.void
  }
}

export const makeManagedPolicyFromDocument = (
  source: string,
  document: ManagedPolicyDocument | undefined
): Effect.Effect<ManagedPolicyApi, ManagedPolicyError> =>
  document === undefined
    ? Effect.succeed(buildManagedPolicyApi(source, undefined))
    : validateManagedPolicyDocument(source, document).pipe(
        Effect.map((validated) => buildManagedPolicyApi(source, validated))
      )

/**
 * Loads and validates a `policy.json` file.
 * - `ENOENT`: missing file means unmanaged (returns unmanaged policy).
 * - Any other read/permission/JSON/schema error fails closed with `ManagedPolicyError`.
 */
export const loadManagedPolicyFile = (
  filePath: string
): Effect.Effect<ManagedPolicyApi, ManagedPolicyError> =>
  Effect.gen(function*() {
    const readRes = yield* Effect.tryPromise({
      try: () => fs.readFile(filePath, "utf8"),
      catch: (err) => ({
        code:
          typeof err === "object" && err !== null && "code" in err
            ? String((err as { readonly code?: unknown }).code)
            : "",
        message: err instanceof Error ? err.message : String(err)
      })
    }).pipe(Effect.result)

    if (readRes._tag === "Failure") {
      const err = readRes.failure
      if (err.code === "ENOENT") {
        return buildManagedPolicyApi(filePath, undefined)
      }
      return yield* Effect.fail(
        new ManagedPolicyError(filePath, `Could not read policy file: ${String(err)}`)
      )
    }

    let parsed: unknown
    try {
      parsed = JSON.parse(readRes.success) as unknown
    } catch (err) {
      return yield* Effect.fail(
        new ManagedPolicyError(filePath, `Malformed policy JSON: ${String(err)}`)
      )
    }

    const doc = yield* validateManagedPolicyDocument(filePath, parsed)
    return buildManagedPolicyApi(filePath, doc)
  })

const parseEnvBoolean = (
  source: string,
  key: string,
  raw: string
): Effect.Effect<boolean, ManagedPolicyError> => {
  const lower = raw.trim().toLowerCase()
  if (lower === "1" || lower === "true" || lower === "yes") return Effect.succeed(true)
  if (lower === "0" || lower === "false" || lower === "no") return Effect.succeed(false)
  return Effect.fail(
    new ManagedPolicyError(source, `Invalid boolean value '${raw}' for ${key}.`)
  )
}

/**
 * Loads ManagedPolicy fail-closed from environment variables or policy.json:
 * 1. `OA_MANAGED_POLICY_JSON` (inline JSON document)
 * 2. `OA_MANAGED_POLICY_PATH` (explicit file path; fails if unreadable/malformed, unmanaged if ENOENT unless explicit)
 * 3. Structured env flags (`OA_POLICY_MAX_RUNTIME_MODE`, `OA_POLICY_ALLOWED_PROVIDERS`,
 *    `OA_POLICY_DISABLE_WEBHOOKS`, `OA_POLICY_DISABLE_PREVIEW_TUNNEL`, `OA_POLICY_LOCKED_SETTINGS`)
 * 4. Default platform policy file path (`/etc/openagents/policy.json`, etc.) if present.
 */
export const loadManagedPolicyFromEnv = (
  env: Readonly<Record<string, string | undefined>> = process.env
): Effect.Effect<ManagedPolicyApi, ManagedPolicyError> =>
  Effect.gen(function*() {
    const rawJson = (env["OA_MANAGED_POLICY_JSON"] ?? "").trim()
    if (rawJson.length > 0) {
      let parsed: unknown
      try {
        parsed = JSON.parse(rawJson) as unknown
      } catch (err) {
        return yield* Effect.fail(
          new ManagedPolicyError(
            "env:OA_MANAGED_POLICY_JSON",
            `Malformed policy JSON: ${String(err)}`
          )
        )
      }
      const doc = yield* validateManagedPolicyDocument("env:OA_MANAGED_POLICY_JSON", parsed)
      return buildManagedPolicyApi("env:OA_MANAGED_POLICY_JSON", doc)
    }

    const explicitPath = (env["OA_MANAGED_POLICY_PATH"] ?? "").trim()
    if (explicitPath.length > 0) {
      return yield* loadManagedPolicyFile(explicitPath)
    }

    const maxModeRaw = (env["OA_POLICY_MAX_RUNTIME_MODE"] ?? "").trim()
    const allowedProvidersRaw = (env["OA_POLICY_ALLOWED_PROVIDERS"] ?? "").trim()
    const allowedRuntimesRaw = (env["OA_POLICY_ALLOWED_RUNTIMES"] ?? "").trim()
    const allowCustomLocalAcpRaw = (env["OA_POLICY_ALLOW_CUSTOM_LOCAL_ACP"] ?? "").trim()
    const allowExternalBrowserRaw = (env["OA_POLICY_ALLOW_EXTERNAL_BROWSER_SESSIONS"] ?? "").trim()
    const allowedBrowserOriginsRaw = (env["OA_POLICY_ALLOWED_BROWSER_ORIGINS"] ?? "").trim()
    const disableWebhooksRaw = (env["OA_POLICY_DISABLE_WEBHOOKS"] ?? "").trim()
    const disableTunnelRaw = (env["OA_POLICY_DISABLE_PREVIEW_TUNNEL"] ?? "").trim()
    const lockedSettingsRaw = (env["OA_POLICY_LOCKED_SETTINGS"] ?? "").trim()
    const orgRaw = (env["OA_POLICY_ORGANIZATION"] ?? "").trim()

    const hasStructuredEnv =
      maxModeRaw.length > 0 ||
      allowedProvidersRaw.length > 0 ||
      allowedRuntimesRaw.length > 0 ||
      allowCustomLocalAcpRaw.length > 0 ||
      allowExternalBrowserRaw.length > 0 ||
      allowedBrowserOriginsRaw.length > 0 ||
      disableWebhooksRaw.length > 0 ||
      disableTunnelRaw.length > 0 ||
      lockedSettingsRaw.length > 0

    if (hasStructuredEnv) {
      const source = "env:OA_POLICY_*"
      const candidate: Record<string, unknown> = {
        organization: orgRaw.length > 0 ? orgRaw : "Enterprise Policy"
      }
      if (maxModeRaw.length > 0) {
        candidate["maxRuntimeMode"] = maxModeRaw
      }
      if (allowedProvidersRaw.length > 0) {
        candidate["allowedProviders"] = allowedProvidersRaw
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      }
      if (allowedRuntimesRaw.length > 0) {
        candidate["allowedRuntimes"] = allowedRuntimesRaw
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      }
      if (allowCustomLocalAcpRaw.length > 0) {
        candidate["allowCustomLocalAcp"] = yield* parseEnvBoolean(
          source,
          "OA_POLICY_ALLOW_CUSTOM_LOCAL_ACP",
          allowCustomLocalAcpRaw
        )
      }
      if (allowExternalBrowserRaw.length > 0) {
        candidate["allowExternalBrowserSessions"] = yield* parseEnvBoolean(
          source,
          "OA_POLICY_ALLOW_EXTERNAL_BROWSER_SESSIONS",
          allowExternalBrowserRaw
        )
      }
      if (allowedBrowserOriginsRaw.length > 0) {
        candidate["allowedBrowserOrigins"] = allowedBrowserOriginsRaw
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      }
      if (disableWebhooksRaw.length > 0) {
        candidate["disableWebhooks"] = yield* parseEnvBoolean(
          source,
          "OA_POLICY_DISABLE_WEBHOOKS",
          disableWebhooksRaw
        )
      }
      if (disableTunnelRaw.length > 0) {
        candidate["disablePreviewTunnel"] = yield* parseEnvBoolean(
          source,
          "OA_POLICY_DISABLE_PREVIEW_TUNNEL",
          disableTunnelRaw
        )
      }
      if (lockedSettingsRaw.length > 0) {
        candidate["lockedSettings"] = lockedSettingsRaw
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      }
      const doc = yield* validateManagedPolicyDocument(source, candidate)
      return buildManagedPolicyApi(source, doc)
    }

    return yield* loadManagedPolicyFile(defaultManagedPolicyPath())
  })

export const buildPoisonedManagedPolicyApi = (error: ManagedPolicyError): ManagedPolicyApi => {
  const lockedSummary: ManagedPolicySummary = {
    ...UNMANAGED_POLICY_SUMMARY,
    managed: true,
    source: error.source,
    organization: "Poisoned Policy (Fail-Closed)",
    maxRuntimeMode: "plan",
    allowedProviders: [],
    allowedRuntimes: [],
    allowCustomLocalAcp: false,
    allowExternalBrowserSessions: false,
    allowedBrowserOrigins: [],
    disableWebhooks: true,
    disablePreviewTunnel: true
  }
  return {
    source: error.source,
    document: undefined,
    summary: lockedSummary,
    registerProfile: () => Effect.fail(error),
    resolveSelfProfile: () => Effect.fail(error),
    clampRuntimeMode: () => "plan",
    isRuntimeModeAllowed: (mode) => mode === "plan",
    isBypassAllowed: () => false,
    isProviderAllowed: () => false,
    isRuntimeAllowed: () => false,
    isCustomLocalAcpAllowed: () => false,
    isExternalBrowserSessionsAllowed: () => false,
    isExternalBrowserOriginAllowed: () => false,
    isWebhooksAllowed: () => false,
    isPreviewTunnelAllowed: () => false,
    isSettingLocked: () => true,
    assertSettingUnlocked: () => Effect.fail(error),
    assertProviderAllowed: () => Effect.fail(error),
    assertRuntimeAllowed: () => Effect.fail(error),
    assertExternalBrowserOriginAllowed: () => Effect.fail(error),
    assertWebhooksAllowed: () => Effect.fail(error),
    assertPreviewTunnelAllowed: () => Effect.fail(error)
  }
}

export class ManagedPolicy extends Context.Service<ManagedPolicy, ManagedPolicyApi>()(
  "openagents/ManagedPolicy"
) {
  static readonly layerUnmanaged: Layer.Layer<ManagedPolicy> = Layer.succeed(
    ManagedPolicy,
    ManagedPolicy.of(buildManagedPolicyApi("unmanaged", undefined))
  )

  static readonly layerFromDocument = (
    document: ManagedPolicyDocument | undefined,
    source = "inline"
  ): Layer.Layer<ManagedPolicy, ManagedPolicyError> =>
    Layer.effect(ManagedPolicy, makeManagedPolicyFromDocument(source, document))

  static readonly layerFromFile = (
    filePath: string
  ): Layer.Layer<ManagedPolicy, ManagedPolicyError> =>
    Layer.effect(ManagedPolicy, loadManagedPolicyFile(filePath))

  static readonly layerFromEnv: Layer.Layer<ManagedPolicy, ManagedPolicyError> = Layer.effect(
    ManagedPolicy,
    loadManagedPolicyFromEnv(process.env)
  )

  static readonly layerHttpFailClosedFromEnv = (
    env: Readonly<Record<string, string | undefined>> = process.env
  ): Layer.Layer<ManagedPolicy> =>
    Layer.effect(
      ManagedPolicy,
      loadManagedPolicyFromEnv(env).pipe(
        Effect.catch((err) => Effect.succeed(buildPoisonedManagedPolicyApi(err)))
      )
    )
}

const INSTANCE_ID_RE = /^[a-zA-Z0-9._:-]{3,128}$/

const POLICY_AUTH_ERROR_HEADERS = {
  "cache-control": "private, no-store",
  "x-content-type-options": "nosniff"
} as const

export const ifNoneMatchMatchesEtag = (
  ifNoneMatchHeader: string | undefined,
  etag: string
): boolean => {
  if (!ifNoneMatchHeader) return false
  const trimmed = ifNoneMatchHeader.trim()
  if (trimmed === "*") return true
  const normalize = (tag: string): string => tag.trim().replace(/^W\//i, "")
  const expected = normalize(etag)
  return trimmed
    .split(",")
    .map(normalize)
    .some((candidate) => candidate === expected)
}

/**
 * Serves `GET /api/v1/policy/self?profile=<name>`:
 *   - Strict no-redirect Bearer credential verification (rejects cookie-only/redirect flows with 401 JSON).
 *   - Requires `X-Psionic-Instance-Id` header.
 *   - Enforces `failClosedValue` poison pills (`403 policy_poison_pill`).
 *   - Supports `ETag` + `If-None-Match` -> `304 Not Modified`.
 */
export const serveManagedPolicySelfHttp = (input: {
  readonly req: HttpServerRequest.HttpServerRequest
  readonly resolveHeaders: (
    headers: Readonly<Record<string, string | undefined>>,
    method: string,
    url?: string
  ) => Effect.Effect<AuthPrincipal, AuthError>
  readonly policy: ManagedPolicyApi
}): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  Effect.gen(function*() {
    const rawAuthHeader = input.req.headers["authorization"]
    const authStr = Array.isArray(rawAuthHeader) ? rawAuthHeader[0] : rawAuthHeader
    if (!authStr || !/^bearer\s+\S+/i.test(authStr.trim())) {
      return yield* HttpServerResponse.json(
        {
          error: "missing_bearer_token",
          code: "missing_bearer_token",
          failClosed: true,
          message: "GET /api/v1/policy/self requires an explicit Authorization: Bearer instance credential (redirects disabled)."
        },
        { status: 401, headers: POLICY_AUTH_ERROR_HEADERS }
      ).pipe(Effect.orDie)
    }

    const rawInstanceId = input.req.headers["x-psionic-instance-id"]
    const instanceId = (Array.isArray(rawInstanceId) ? rawInstanceId[0] : rawInstanceId)?.trim() ?? ""
    if (!INSTANCE_ID_RE.test(instanceId)) {
      return yield* HttpServerResponse.json(
        {
          error: "invalid_instance_id",
          code: "invalid_instance_id",
          failClosed: true,
          message: "Valid X-Psionic-Instance-Id header (3..128 chars) is required."
        },
        { status: 400, headers: POLICY_AUTH_ERROR_HEADERS }
      ).pipe(Effect.orDie)
    }

    const bearerOnlyHeaders: Record<string, string | undefined> = {}
    for (const [k, v] of Object.entries(input.req.headers)) {
      const lower = k.toLowerCase()
      if (lower === "cookie") continue
      bearerOnlyHeaders[lower] = Array.isArray(v) ? v.join(", ") : typeof v === "string" ? v : undefined
    }
    const authRes = yield* input
      .resolveHeaders(bearerOnlyHeaders, input.req.method, input.req.url)
      .pipe(Effect.result)
    if (authRes._tag === "Failure" || authRes.success.authMethod !== "bearer") {
      return yield* HttpServerResponse.json(
        {
          error: "invalid_bearer_token",
          code: "invalid_bearer_token",
          failClosed: true,
          message: "Instance Bearer credential rejected."
        },
        { status: 401, headers: POLICY_AUTH_ERROR_HEADERS }
      ).pipe(Effect.orDie)
    }

    const parsedUrl = new URL(input.req.url, "http://localhost")
    const requestedProfile = parsedUrl.searchParams.get("profile") ?? "default"
    const poisonParam = parsedUrl.searchParams.get("failClosedValue")
    if (poisonParam !== null && poisonParam.trim().length > 0 && poisonParam !== "false") {
      return yield* HttpServerResponse.json(
        {
          error: "policy_poison_pill",
          code: "policy_poison_pill",
          failClosed: true,
          failClosedValue: poisonParam,
          message: "Policy poison pill failClosedValue triggered; refusing to fall open."
        },
        { status: 403, headers: POLICY_AUTH_ERROR_HEADERS }
      ).pipe(Effect.orDie)
    }

    const evalRes = yield* input.policy
      .resolveSelfProfile({ profile: requestedProfile, instanceId })
      .pipe(Effect.result)
    if (evalRes._tag === "Failure") {
      const err = evalRes.failure
      const isPoison = err.reason.includes("poison pill") || err.failClosedValue !== undefined
      return yield* HttpServerResponse.json(
        {
          error: isPoison ? "policy_poison_pill" : "policy_locked",
          code: isPoison ? "policy_poison_pill" : "policy_locked",
          failClosed: true,
          ...(err.failClosedValue !== undefined ? { failClosedValue: err.failClosedValue } : {}),
          message: err.message
        },
        { status: 403, headers: POLICY_AUTH_ERROR_HEADERS }
      ).pipe(Effect.orDie)
    }

    const payload = evalRes.success
    const cacheHeaders = {
      etag: payload.etag,
      "cache-control": "private, max-age=0, must-revalidate",
      vary: "Authorization, X-Psionic-Instance-Id",
      "x-content-type-options": "nosniff"
    }
    const rawIfNoneMatch = input.req.headers["if-none-match"]
    const ifNoneMatch = Array.isArray(rawIfNoneMatch) ? rawIfNoneMatch.join(", ") : rawIfNoneMatch
    if (ifNoneMatchMatchesEtag(ifNoneMatch, payload.etag)) {
      return HttpServerResponse.empty({ status: 304, headers: cacheHeaders })
    }

    return yield* HttpServerResponse.json(payload, {
      status: 200,
      headers: cacheHeaders
    }).pipe(Effect.orDie)
  })
