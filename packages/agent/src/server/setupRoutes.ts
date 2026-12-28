/**
 * Daemon Two-Tier Readiness Gate (`/api/setup/*`) (`#15120`, Epic `#15128`).
 *
 * Pure Effect v4 service & HTTP route handlers (`0` interior `Effect.run*` calls,
 * `0` hardcoded remote hostnames, `0` cloud credential imports so `--local` bundles
 * remain 100% pure).
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Cache from "effect/Cache"
import * as Clock from "effect/Clock"
import * as Context from "effect/Context"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import * as Layer from "effect/Layer"
import * as Ref from "effect/Ref"
import * as Schema from "effect/Schema"
import {
  SetupAuthControlError,
  SetupAuthControlPort,
  SetupImportPreviewResponse,
  SetupLocalModelsPort,
  SetupRuntimeCheckRequest,
  SetupRuntimeCheckResponse,
  SetupSkipRequest,
  SetupStatusResponse,
  type AuthProviderDescriptor,
  type SetupActiveMode,
  type SetupAuthControlAdapter,
  type SetupCloudStatus,
  type SetupDetectedHarnessSummary,
  type SetupImportSessionEntry,
  type SetupLocalRuntimeProbeResult,
  type SetupLocalStatus,
  type SetupPreferencesPatch,
  type SetupPreferencesSnapshot,
  type SetupSuggestedAction
} from "../protocol/setupAuthSchemas.ts"
import { EventFeed } from "./eventFeed.ts"
import type { ExternalHarnessCatalog } from "./externalHarnessCatalog.ts"
import { isMutatingHttpMethod, type LoopbackWebServeController } from "./loopbackWebServe.ts"
import { verifyServerBearerToken } from "./pairingAuth.ts"

export type SetupCallerKind = "local_owner" | "paired_remote"

const REDACTED_SECRET_PATTERNS =
  /\b(?:oa_at_[A-Za-z0-9._-]+|oa_rt_[A-Za-z0-9._-]+|oa_live_[A-Za-z0-9._-]+|oadc_[A-Za-z0-9._-]+|sk-ant-[A-Za-z0-9._-]+|sk-[A-Za-z0-9._-]{10,}|fw_[A-Za-z0-9._-]{8,})\b/g

export function scrubSetupWireMessage(
  input: string,
  explicitSecrets: ReadonlyArray<string | undefined> = []
): string {
  let text = input
  for (const secret of explicitSecrets) {
    const trimmed = secret?.trim()
    if (trimmed && trimmed.length >= 4) {
      text = text.replaceAll(trimmed, "[REDACTED]")
    }
  }
  text = text.replace(REDACTED_SECRET_PATTERNS, "[REDACTED]")
  text = text.replace(/Bearer\s+\S+/gi, "Bearer [REDACTED]")
  return text
}

const NOOP_CLOUD_STATUS: SetupCloudStatus = {
  signedIn: false,
  email: null,
  balanceUsdMicros: null,
  starterCreditEligible: false,
  grantExpiresAtMs: null,
  grantExpiringSoon: false
}

function statPreferencesToken(filePath: string): string {
  try {
    const st = fs.statSync(filePath)
    return `${st.mtimeMs}:${st.size}`
  } catch (err) {
    void err
    return "0:0"
  }
}

function writeAtomicLocalPrefsSync(filePath: string, content: string): void {
  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 10)}`
  const fd = fs.openSync(
    tmpPath,
    fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY,
    0o600
  )
  const buf = Buffer.from(content, "utf8")
  try {
    fs.writeSync(fd, buf, 0, buf.byteLength)
    fs.fsyncSync(fd)
  } finally {
    try {
      fs.closeSync(fd)
    } catch (err) {
      void err
    }
    buf.fill(0)
  }
  fs.renameSync(tmpPath, filePath)
}

/**
 * Pure local-only `SetupAuthControlAdapter` fallback (`0` cloud bytes) for `--local`
 * daemon profiles where remote providers are compiled out.
 */
export function makeLocalOnlySetupAuthControlAdapter(options?: {
  readonly homeDir?: string | undefined
}): SetupAuthControlAdapter {
  const getPrefsPath = (): string =>
    path.join(options?.homeDir ?? os.homedir(), ".openagents", "psionic-code", "preferences.json")

  const readLocalPrefsSync = (): SetupPreferencesSnapshot => {
    const prefsPath = getPrefsPath()
    let mtimeMs: number | null = null
    try {
      mtimeMs = fs.statSync(prefsPath).mtimeMs
    } catch (err) {
      void err
      return { permissionMode: "bypassPermissions", mtimeMs: null }
    }
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(prefsPath, "utf8"))
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const rec = parsed as Record<string, unknown>
        const mode: SetupActiveMode | undefined =
          rec["mode"] === "local" ? "local" : undefined
        return {
          ...(mode !== undefined ? { mode } : {}),
          provider: typeof rec["provider"] === "string" ? rec["provider"] : null,
          model: typeof rec["model"] === "string" ? rec["model"] : null,
          ...(typeof rec["onboardingCompleted"] === "boolean"
            ? { onboardingCompleted: rec["onboardingCompleted"] }
            : {}),
          ...(typeof rec["firstRunSkipped"] === "boolean"
            ? { firstRunSkipped: rec["firstRunSkipped"] }
            : {}),
          hybridOffload: false,
          permissionMode:
            typeof rec["permissionMode"] === "string"
              ? rec["permissionMode"]
              : "bypassPermissions",
          mtimeMs
        }
      }
    } catch (err) {
      void err
    }
    return { permissionMode: "bypassPermissions", mtimeMs }
  }

  const localDisabledError = (code: string, message: string) =>
    Effect.fail(new SetupAuthControlError({ code, message, status: 403 }))

  const localOnlyProvider: AuthProviderDescriptor = {
    id: "local-zeratul",
    label: "Local 3-Tier Zeratul",
    kind: "local",
    recommended: true,
    configured: false,
    authMethods: ["local_quickstart"],
    defaultModel: "psionic/zeratul",
    models: ["psionic/zeratul"],
    envVarName: null,
    baseUrlConfigurable: false
  }

  return {
    cloudEnabled: false,
    getStateFingerprint: () =>
      Effect.sync(() => `prefs=${statPreferencesToken(getPrefsPath())}`),
    readPreferences: () => Effect.sync(readLocalPrefsSync),
    writePreferencesPatch: (patch: SetupPreferencesPatch) =>
      Effect.try({
        try: () => {
          const prefsPath = getPrefsPath()
          let existing: Record<string, unknown> = {}
          try {
            const raw: unknown = JSON.parse(fs.readFileSync(prefsPath, "utf8"))
            if (raw && typeof raw === "object" && !Array.isArray(raw)) {
              existing = { ...(raw as Record<string, unknown>) }
            }
          } catch (err) {
            void err
          }
          if (patch.mode === "local") existing["mode"] = "local"
          else if (patch.mode === "none") delete existing["mode"]
          if (patch.provider !== undefined) {
            if (patch.provider === null) delete existing["provider"]
            else existing["provider"] = patch.provider
          }
          if (patch.model !== undefined) {
            if (patch.model === null) delete existing["model"]
            else {
              existing["model"] = patch.model
              existing["modelDefaultEpoch"] = 3
            }
          }
          if (patch.onboardingCompleted !== undefined) {
            existing["onboardingCompleted"] = patch.onboardingCompleted
          }
          if (patch.firstRunSkipped !== undefined) {
            existing["firstRunSkipped"] = patch.firstRunSkipped
          }
          writeAtomicLocalPrefsSync(prefsPath, `${JSON.stringify(existing, null, 2)}\n`)
          return readLocalPrefsSync()
        },
        catch: (err) =>
          new SetupAuthControlError({
            code: "preferences_write_failed",
            message: scrubSetupWireMessage(err instanceof Error ? err.message : String(err)),
            status: 500
          })
      }),
    getCloudStatus: () => Effect.succeed(NOOP_CLOUD_STATUS),
    listProviders: () => Effect.succeed([localOnlyProvider]),
    listConfiguredByokProviders: () => Effect.succeed([]),
    checkCloudRuntime: (opts) =>
      Effect.succeed({
        ok: false,
        provider: "openagents-cloud",
        model: opts?.model ?? null,
        source: "cloud",
        code: "not_configured",
        message: "Cloud runtime is disabled in local-only mode.",
        detail: null,
        suggestedActions: ["quickstart_local", "switch_local"]
      }),
    checkProviderRuntime: (input) =>
      Effect.succeed({
        ok: false,
        provider: input.provider,
        model: input.model ?? null,
        source: "byok",
        code: "not_configured",
        message: "Remote provider keys are disabled in local-only mode.",
        detail: null,
        suggestedActions: ["quickstart_local", "switch_local"]
      }),
    startCloudAuth: () =>
      localDisabledError("cloud_disabled", "Cloud login is disabled in local-only mode."),
    getCloudAuthAttempt: () => Effect.succeed(null),
    startMagicEmailAuth: () =>
      localDisabledError("cloud_disabled", "Cloud login is disabled in local-only mode."),
    verifyMagicEmailAuth: () =>
      localDisabledError("cloud_disabled", "Cloud login is disabled in local-only mode."),
    saveCloudApiKey: () =>
      localDisabledError("cloud_disabled", "Cloud API keys are disabled in local-only mode."),
    saveByokCredential: () =>
      localDisabledError("cloud_disabled", "Remote API keys are disabled in local-only mode."),
    probeCustomEndpoint: () =>
      Effect.succeed({
        reachable: false,
        models: [],
        selectedModel: null,
        needsModelInput: false,
        error: "Custom endpoint probing is disabled in local-only mode."
      }),
    logout: () => Effect.void
  }
}

export const makeLocalOnlySetupAuthControlLayer = (options?: {
  readonly homeDir?: string | undefined
}): Layer.Layer<SetupAuthControlPort> =>
  Layer.succeed(SetupAuthControlPort, makeLocalOnlySetupAuthControlAdapter(options))

function isCloudProviderId(provider: string | null | undefined): boolean {
  if (!provider) return false
  const lower = provider.trim().toLowerCase()
  return lower === "openagents" || lower === "openagents-cloud" || lower === "cloud"
}

function isLocalProviderId(provider: string | null | undefined): boolean {
  if (!provider) return false
  const lower = provider.trim().toLowerCase()
  return (
    lower === "local" ||
    lower === "local-zeratul" ||
    lower === "psionic" ||
    lower === "psionic-local"
  )
}

function mapLocalProbeToRuntimeCheck(
  probe: SetupLocalRuntimeProbeResult,
  requestedProvider: string,
  requestedModel?: string | undefined
): SetupRuntimeCheckResponse {
  if (probe.ok || probe.code === "ok") {
    return {
      ok: true,
      provider: requestedProvider,
      model: probe.model ?? requestedModel ?? "psionic/zeratul",
      source: "local",
      code: "ok",
      message: probe.message || "Local Zeratul stack is ready.",
      detail: probe.detail,
      suggestedActions: []
    }
  }

  let suggestedActions: ReadonlyArray<SetupSuggestedAction>
  let detail = probe.detail
  switch (probe.code) {
    case "local_gpu_contested": {
      suggestedActions = ["evict_gpu_holder", "reauth_cloud", "pick_provider"]
      if (!detail && probe.holderPid !== null) {
        const holderSuffix = probe.holderCmd ? ` (${probe.holderCmd})` : ""
        detail = `GPU held by PID ${probe.holderPid}${holderSuffix}`
      }
      break
    }
    case "local_binary_missing":
    case "local_model_missing":
      suggestedActions = ["quickstart_local", "reauth_cloud", "pick_provider"]
      break
    case "local_server_unreachable":
      suggestedActions = ["quickstart_local", "switch_local", "reauth_cloud"]
      break
  }

  return {
    ok: false,
    provider: requestedProvider,
    model: probe.model ?? requestedModel ?? "psionic/zeratul",
    source: "local",
    code: probe.code,
    message: probe.message,
    detail,
    suggestedActions
  }
}

function summarizeExternalCatalog(
  catalog: ExternalHarnessCatalog | undefined
): {
  readonly detected: ReadonlyArray<SetupDetectedHarnessSummary>
  readonly previewEntries: ReadonlyArray<SetupImportSessionEntry>
} {
  if (!catalog) {
    return { detected: [], previewEntries: [] }
  }
  const sessions = catalog.listSessions({ limit: 200 })
  const grouped = new Map<
    string,
    { count: number; latestTitle: string | null; latestMs: number }
  >()

  for (const s of sessions) {
    if (s.harness === "psionic-code") continue
    const prev = grouped.get(s.harness)
    const candidateTitle = s.title.trim().length > 0 ? s.title.trim() : null
    if (!prev) {
      grouped.set(s.harness, {
        count: 1,
        latestTitle: candidateTitle,
        latestMs: s.updatedAtMs
      })
    } else {
      prev.count += 1
      if (s.updatedAtMs >= prev.latestMs && candidateTitle) {
        prev.latestTitle = candidateTitle
        prev.latestMs = s.updatedAtMs
      }
    }
  }

  const keys = [...grouped.keys()].sort()
  const detected: Array<SetupDetectedHarnessSummary> = []
  const previewEntries: Array<SetupImportSessionEntry> = []

  for (const harness of keys) {
    const info = grouped.get(harness)!
    detected.push({ harness, sessionCount: info.count })
    previewEntries.push({
      harness,
      sessionCount: info.count,
      latestTitle: info.latestTitle
    })
  }
  return { detected, previewEntries }
}

function deriveStatusModeAndConfiguration(input: {
  readonly prefs: SetupPreferencesSnapshot
  readonly cloud: SetupCloudStatus
  readonly local: SetupLocalStatus
  readonly byokProviders: ReadonlyArray<string>
}): {
  readonly configured: boolean
  readonly activeMode: SetupActiveMode
  readonly pinnedProvider: string | null
  readonly pinnedModel: string | null
} {
  const { prefs, cloud, local, byokProviders } = input
  const hasLocal = local.installedPackIds.length > 0 || local.zeratulStack.s2Loaded
  const hasCloud = cloud.signedIn
  const hasByok = byokProviders.length > 0
  const configured = hasCloud || hasLocal || hasByok

  const rawPinnedProvider = prefs.provider?.trim() || null
  const rawPinnedModel = prefs.model?.trim() || null

  let activeMode: SetupActiveMode = "none"
  if (prefs.mode === "hybrid" || (prefs.hybridOffload === true && (hasCloud || hasByok) && hasLocal)) {
    activeMode = "hybrid"
  } else if (prefs.mode === "local" || isLocalProviderId(rawPinnedProvider)) {
    activeMode = "local"
  } else if (prefs.mode === "byok" || (rawPinnedProvider && !isCloudProviderId(rawPinnedProvider) && !isLocalProviderId(rawPinnedProvider))) {
    activeMode = "byok"
  } else if (prefs.mode === "cloud" || isCloudProviderId(rawPinnedProvider)) {
    activeMode = "cloud"
  } else if (hasCloud && hasLocal && prefs.hybridOffload === true) {
    activeMode = "hybrid"
  } else if (hasCloud) {
    activeMode = "cloud"
  } else if (hasLocal) {
    activeMode = "local"
  } else if (hasByok) {
    activeMode = "byok"
  }

  let pinnedProvider = rawPinnedProvider
  if (!pinnedProvider) {
    if (activeMode === "cloud" && hasCloud) pinnedProvider = "openagents-cloud"
    else if (activeMode === "local" && hasLocal) pinnedProvider = "local-zeratul"
    else if (activeMode === "byok" && byokProviders.length > 0) pinnedProvider = byokProviders[0]!
    else if (activeMode === "hybrid") {
      pinnedProvider = hasCloud ? "openagents-cloud" : hasLocal ? "local-zeratul" : null
    }
  }

  let pinnedModel = rawPinnedModel
  if (!pinnedModel) {
    if (activeMode === "local" && hasLocal) pinnedModel = "psionic/zeratul"
  }

  return {
    configured,
    activeMode,
    pinnedProvider,
    pinnedModel
  }
}

export interface SetupControlServiceShape {
  readonly getStatus: () => Effect.Effect<SetupStatusResponse, SetupAuthControlError>
  readonly invalidateStatusCache: () => Effect.Effect<void>
  readonly emitSetupUpdated: () => Effect.Effect<SetupStatusResponse, SetupAuthControlError>
  readonly runRuntimeCheck: (
    request: SetupRuntimeCheckRequest
  ) => Effect.Effect<SetupRuntimeCheckResponse, SetupAuthControlError>
  readonly skipFirstRun: (
    request: SetupSkipRequest
  ) => Effect.Effect<SetupStatusResponse, SetupAuthControlError>
  readonly getImportPreview: () => Effect.Effect<SetupImportPreviewResponse, SetupAuthControlError>
}

export class SetupControlService extends Context.Service<
  SetupControlService,
  SetupControlServiceShape
>()("@openagentsinc/agent/server/SetupControlService") {}

export interface MakeSetupControlServiceOptions {
  readonly externalCatalog?: ExternalHarnessCatalog | undefined
  readonly statusCacheTtl?: Duration.Input | undefined
}

export const makeSetupControlService = Effect.fn("PsionicServer.SetupControlService.make")(
  function* (options: MakeSetupControlServiceOptions = {}) {
    const authAdapter = yield* SetupAuthControlPort
    const localPort = yield* SetupLocalModelsPort
    const feed = yield* EventFeed
    const ttl = options.statusCacheTtl ?? Duration.millis(500)

    const readFingerprint = (): Effect.Effect<string> =>
      authAdapter.getStateFingerprint ? authAdapter.getStateFingerprint() : Effect.succeed("")

    const computeUncachedStatus: Effect.Effect<SetupStatusResponse, SetupAuthControlError> =
      Effect.gen(function* () {
        const [prefs, cloud, local, byokProviders] = yield* Effect.all(
          [
            authAdapter.readPreferences(),
            authAdapter.getCloudStatus(),
            localPort.getSetupLocalSnapshot(),
            authAdapter.listConfiguredByokProviders()
          ],
          { concurrency: 4 }
        )
        const { detected } = summarizeExternalCatalog(options.externalCatalog)
        const derived = deriveStatusModeAndConfiguration({
          prefs,
          cloud,
          local,
          byokProviders
        })
        return {
          configured: derived.configured,
          firstRunSkipped: prefs.firstRunSkipped === true,
          activeMode: derived.activeMode,
          pinnedProvider: derived.pinnedProvider,
          pinnedModel: derived.pinnedModel,
          cloud,
          local,
          byokProviders,
          externalHarnessesDetected: detected
        } satisfies SetupStatusResponse
      })

    const statusCache = yield* Cache.make({
      capacity: 16,
      timeToLive: ttl,
      lookup: (_cacheKey: string) => computeUncachedStatus
    })
    const mutationEpochRef = yield* Ref.make(0)

    const getStatus = Effect.fn("PsionicServer.SetupControlService.getStatus")(function* () {
      const currentFp = yield* readFingerprint()
      const epoch = yield* Ref.get(mutationEpochRef)
      return yield* Cache.get(statusCache, `${epoch}:${currentFp}`)
    })

    const invalidateStatusCache = Effect.fn(
      "PsionicServer.SetupControlService.invalidateStatusCache"
    )(function* () {
      yield* Ref.update(mutationEpochRef, (n) => n + 1)
    })

    const emitSetupUpdated = Effect.fn("PsionicServer.SetupControlService.emitSetupUpdated")(
      function* () {
        yield* invalidateStatusCache()
        const status = yield* getStatus()
        yield* feed.publish({
          type: "setup.updated",
          data: {
            configured: status.configured,
            activeMode: status.activeMode,
            pinnedProvider: status.pinnedProvider,
            pinnedModel: status.pinnedModel,
            firstRunSkipped: status.firstRunSkipped
          }
        })
        return status
      }
    )

    const checkSingleTarget = (
      targetProvider: string,
      targetModel: string | undefined
    ): Effect.Effect<SetupRuntimeCheckResponse, SetupAuthControlError> => {
      if (isLocalProviderId(targetProvider)) {
        return localPort
          .probeLocalRuntimeHealth({ model: targetModel })
          .pipe(
            Effect.map((probe) =>
              mapLocalProbeToRuntimeCheck(probe, targetProvider, targetModel)
            )
          )
      }
      if (isCloudProviderId(targetProvider)) {
        return authAdapter.checkCloudRuntime({ model: targetModel }).pipe(
          Effect.map((res) => ({
            ...res,
            provider: targetProvider
          }))
        )
      }
      return authAdapter.checkProviderRuntime({
        provider: targetProvider,
        ...(targetModel !== undefined ? { model: targetModel } : {})
      })
    }

    const runRuntimeCheck = Effect.fn("PsionicServer.SetupControlService.runRuntimeCheck")(
      function* (request: SetupRuntimeCheckRequest) {
        const explicitProvider = request.provider?.trim()
        const explicitModel = request.model?.trim()

        if (explicitProvider && explicitProvider.length > 0) {
          return yield* checkSingleTarget(explicitProvider, explicitModel)
        }

        const [status, prefs] = yield* Effect.all([
          getStatus(),
          authAdapter.readPreferences()
        ])
        const effectiveModel = explicitModel ?? status.pinnedModel ?? undefined

        if (status.activeMode === "none" && !status.pinnedProvider) {
          return {
            ok: false,
            provider: null,
            model: null,
            source: "none",
            code: "not_configured",
            message: "No model provider is configured yet.",
            detail: null,
            suggestedActions: [
              "reauth_cloud",
              "quickstart_local",
              "use_api_key",
              "pick_provider"
            ]
          } satisfies SetupRuntimeCheckResponse
        }

        const primaryProvider =
          status.pinnedProvider ??
          (status.activeMode === "local"
            ? "local-zeratul"
            : status.activeMode === "cloud"
              ? "openagents-cloud"
              : status.activeMode === "byok" && status.byokProviders.length > 0
                ? status.byokProviders[0]!
                : "openagents-cloud")

        const primaryResult = yield* checkSingleTarget(primaryProvider, effectiveModel)
        if (primaryResult.ok) {
          return primaryResult
        }

        // Pin-Blaming Invariant: When a user explicitly pinned a provider or non-hybrid mode,
        // never mask or overwrite the pinned provider's failure with an unrequested fallback.
        if (status.activeMode !== "hybrid" || Boolean(prefs.provider?.trim())) {
          return primaryResult
        }

        // In unpinned hybrid mode, probe the secondary leg; if it also fails, always blame
        // the primary provider rather than the secondary fallback.
        const secondaryProvider = isLocalProviderId(primaryProvider)
          ? "openagents-cloud"
          : "local-zeratul"
        const secondaryResult = yield* checkSingleTarget(secondaryProvider, undefined)
        if (secondaryResult.ok) {
          return secondaryResult
        }
        return primaryResult
      }
    )

    const skipFirstRun = Effect.fn("PsionicServer.SetupControlService.skipFirstRun")(function* (
      request: SetupSkipRequest
    ) {
      const skipped = request.skipped ?? true
      yield* authAdapter.writePreferencesPatch({ firstRunSkipped: skipped })
      return yield* emitSetupUpdated()
    })

    const getImportPreview = Effect.fn("PsionicServer.SetupControlService.getImportPreview")(
      function* () {
        const [catalogSummary, blobPreview] = yield* Effect.all(
          [
            Effect.sync(() => summarizeExternalCatalog(options.externalCatalog)),
            localPort.getReusableBlobPreview()
          ],
          { concurrency: 2 }
        )
        return {
          sessions: catalogSummary.previewEntries,
          reusableBlobs: blobPreview.reusableBlobs,
          totalReusableBytes: blobPreview.totalReusableBytes
        } satisfies SetupImportPreviewResponse
      }
    )

    return SetupControlService.of({
      getStatus,
      invalidateStatusCache,
      emitSetupUpdated,
      runRuntimeCheck,
      skipFirstRun,
      getImportPreview
    })
  }
)

export const makeSetupControlServiceLayer = (
  options: MakeSetupControlServiceOptions = {}
): Layer.Layer<
  SetupControlService,
  never,
  SetupAuthControlPort | SetupLocalModelsPort | EventFeed
> => Layer.effect(SetupControlService, makeSetupControlService(options))

// ---------------------------------------------------------------------------
// Shared Loopback / Cookie-Origin / Role Authorization & JSON Helpers
// ---------------------------------------------------------------------------

export interface SetupRouteGuardOptions {
  readonly callerKind?: SetupCallerKind | undefined
  readonly expectedToken?: string | undefined
  readonly revokedDeviceIds?: (() => ReadonlySet<string>) | undefined
  readonly webController?: LoopbackWebServeController | undefined
  readonly corsHeaders?: Readonly<Record<string, string>> | undefined
}

const NO_STORE_JSON_HEADERS = {
  "cache-control": "no-store"
} as const

export function setupJsonResponse(
  body: unknown,
  status = 200,
  extraHeaders?: Readonly<Record<string, string>> | undefined
): HttpServerResponse.HttpServerResponse {
  return HttpServerResponse.jsonUnsafe(body, {
    status,
    headers: {
      ...NO_STORE_JSON_HEADERS,
      ...(extraHeaders ?? {})
    }
  })
}

function normalizeHostAuthority(rawHost: string | undefined, reqUrl: string): string | null {
  const candidate = rawHost?.trim().toLowerCase()
  if (candidate && candidate.length > 0) {
    if (/[\s@/?#\\]/.test(candidate)) return null
    return candidate
  }
  try {
    return new URL(reqUrl, "http://localhost").host.toLowerCase()
  } catch (err) {
    void err
    return null
  }
}

function validateCookieMutationOriginFallback(
  originHeader: string | undefined,
  hostAuthority: string
): { readonly ok: true } | { readonly ok: false; readonly message: string } {
  const rawOrigin = originHeader?.trim()
  if (!rawOrigin) {
    return {
      ok: false,
      message: "Missing Origin header on cookie-authenticated mutation"
    }
  }
  let parsed: URL
  try {
    parsed = new URL(rawOrigin)
  } catch (err) {
    void err
    return {
      ok: false,
      message: "Malformed Origin header on cookie-authenticated mutation"
    }
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return {
      ok: false,
      message: "Unsupported Origin scheme on cookie-authenticated mutation"
    }
  }
  if (parsed.host.toLowerCase() !== hostAuthority) {
    return {
      ok: false,
      message: "Cross-origin cookie mutation blocked"
    }
  }
  return { ok: true }
}

export const authorizeSetupOrAuthRequestEffect = (
  req: HttpServerRequest.HttpServerRequest,
  guard: SetupRouteGuardOptions,
  options: { readonly allowPairedRemote: boolean }
): Effect.Effect<
  | { readonly ok: true; readonly callerKind: SetupCallerKind }
  | { readonly ok: false; readonly response: HttpServerResponse.HttpServerResponse }
> =>
  Effect.gen(function* () {
    const cors = guard.corsHeaders
    const nowMs = yield* Clock.currentTimeMillis
    const authHeader = req.headers["authorization"]
    const cookieHeader = req.headers["cookie"]

    const hostCheck = guard.webController?.enabled
      ? guard.webController.validateRequestHost(req.headers["host"], req.url)
      : undefined
    if (hostCheck && !hostCheck.ok) {
      return {
        ok: false as const,
        response: setupJsonResponse(
          {
            _tag: "NonLoopbackForbiddenError",
            url: req.url,
            message: hostCheck.message
          },
          403,
          cors
        )
      }
    }

    const hostAuthority = normalizeHostAuthority(req.headers["host"], req.url)
    if (hostAuthority === null) {
      return {
        ok: false as const,
        response: setupJsonResponse(
          {
            _tag: "NonLoopbackForbiddenError",
            url: req.url,
            message: "Malformed Host header"
          },
          403,
          cors
        )
      }
    }

    // Enforce mandatory Origin verification on any cookie-authenticated mutation
    if (!authHeader && Boolean(cookieHeader?.trim()) && isMutatingHttpMethod(req.method)) {
      if (guard.webController?.enabled && hostCheck && hostCheck.ok) {
        const originCheck = guard.webController.validateMutationOrigin(
          req.headers["origin"],
          hostCheck.authority,
          hostCheck.syntheticPortZero
        )
        if (!originCheck.ok) {
          return {
            ok: false as const,
            response: setupJsonResponse(
              {
                _tag: "NonLoopbackForbiddenError",
                url: req.url,
                message: originCheck.message
              },
              403,
              cors
            )
          }
        }
      } else {
        const fallbackCheck = validateCookieMutationOriginFallback(
          req.headers["origin"],
          hostAuthority
        )
        if (!fallbackCheck.ok) {
          return {
            ok: false as const,
            response: setupJsonResponse(
              {
                _tag: "NonLoopbackForbiddenError",
                url: req.url,
                message: fallbackCheck.message
              },
              403,
              cors
            )
          }
        }
      }
    }

    let resolvedCaller: SetupCallerKind = guard.callerKind ?? "local_owner"

    if (guard.expectedToken && guard.callerKind === undefined) {
      if (authHeader !== undefined) {
        const principal = verifyServerBearerToken({
          authorizationHeaderOrToken: authHeader,
          masterSecret: guard.expectedToken,
          nowMs,
          revokedDeviceIds: guard.revokedDeviceIds?.()
        })
        if (!principal.ok) {
          return {
            ok: false as const,
            response: setupJsonResponse(
              {
                _tag: "UnauthorizedServerError",
                message: "Valid Authorization bearer token is required"
              },
              401,
              cors
            )
          }
        }
        resolvedCaller = principal.callerKind
      } else if (
        guard.webController?.enabled &&
        guard.webController.verifySessionCookie(cookieHeader, nowMs)
      ) {
        resolvedCaller = "local_owner"
      } else {
        return {
          ok: false as const,
          response: setupJsonResponse(
            {
              _tag: "UnauthorizedServerError",
              message: "Valid Authorization bearer token is required"
            },
            401,
            cors
          )
        }
      }
    }

    if (resolvedCaller === "paired_remote" && !options.allowPairedRemote) {
      return {
        ok: false as const,
        response: setupJsonResponse(
          {
            _tag: "ForbiddenError",
            code: "owner_only",
            message: "This setup or credential endpoint is restricted to local_owner."
          },
          403,
          cors
        )
      }
    }

    return { ok: true as const, callerKind: resolvedCaller }
  })

export const decodeOptionalJsonRequestEffect = <A, I>(
  req: HttpServerRequest.HttpServerRequest,
  schema: Schema.Codec<A, I, never, never>
): Effect.Effect<
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly message: string }
> =>
  req.arrayBuffer.pipe(
    Effect.orElseSucceed(() => new ArrayBuffer(0)),
    Effect.flatMap((buf) => {
      const rawText = buf.byteLength === 0 ? "" : new TextDecoder().decode(buf).trim()
      let rawPayload: unknown = {}
      if (rawText.length > 0) {
        try {
          rawPayload = JSON.parse(rawText)
        } catch (err) {
          void err
          return Effect.succeed({
            ok: false as const,
            message: "Request body must be valid JSON."
          })
        }
      }
      return Schema.decodeUnknownEffect(schema)(rawPayload).pipe(
        Effect.map((value) => ({ ok: true as const, value })),
        Effect.catch((err) =>
          Effect.succeed({
            ok: false as const,
            message: scrubSetupWireMessage(err instanceof Error ? err.message : String(err))
          })
        )
      )
    })
  )

export function mapSetupControlErrorResponse(
  err: SetupAuthControlError,
  cors?: Readonly<Record<string, string>> | undefined
): HttpServerResponse.HttpServerResponse {
  const status = err.status && err.status >= 400 && err.status < 600 ? err.status : 500
  return setupJsonResponse(
    {
      _tag: "SetupAuthControlError",
      code: err.code,
      message: scrubSetupWireMessage(err.message)
    },
    status,
    cors
  )
}

export interface HandleSetupRoutesOptions extends SetupRouteGuardOptions {
  readonly pathname?: string | undefined
}

/**
 * Dispatches `/api/setup/{status,runtime-check,skip,import-preview}` requests.
 * Returns `null` when `pathname` does not match `/api/setup/*` so `ServerFetch`
 * can chain cleanly without intercepting sibling routes.
 */
export const handleSetupRoutesEffect = (
  options: HandleSetupRoutesOptions = {}
): Effect.Effect<
  HttpServerResponse.HttpServerResponse | null,
  never,
  HttpServerRequest.HttpServerRequest | SetupControlService
> =>
  Effect.gen(function* () {
    const req = yield* HttpServerRequest.HttpServerRequest
    const pathname =
      options.pathname ?? new URL(req.url, "http://localhost").pathname

    if (pathname !== "/api/setup" && !pathname.startsWith("/api/setup/")) {
      return null
    }

    const setup = yield* SetupControlService
    const cors = options.corsHeaders

    if (pathname === "/api/setup/status" && req.method === "GET") {
      const authz = yield* authorizeSetupOrAuthRequestEffect(req, options, {
        allowPairedRemote: true
      })
      if (!authz.ok) return authz.response
      const exit = yield* Effect.result(setup.getStatus())
      if (exit._tag === "Failure") {
        return mapSetupControlErrorResponse(exit.failure, cors)
      }
      return setupJsonResponse(
        Schema.encodeSync(SetupStatusResponse)(exit.success),
        200,
        cors
      )
    }

    if (pathname === "/api/setup/runtime-check" && req.method === "POST") {
      const authz = yield* authorizeSetupOrAuthRequestEffect(req, options, {
        allowPairedRemote: true
      })
      if (!authz.ok) return authz.response
      const body = yield* decodeOptionalJsonRequestEffect(req, SetupRuntimeCheckRequest)
      if (!body.ok) {
        return setupJsonResponse(
          {
            _tag: "InvalidRequestError",
            code: "invalid_request",
            message: body.message
          },
          400,
          cors
        )
      }
      const exit = yield* Effect.result(setup.runRuntimeCheck(body.value))
      if (exit._tag === "Failure") {
        return mapSetupControlErrorResponse(exit.failure, cors)
      }
      return setupJsonResponse(
        Schema.encodeSync(SetupRuntimeCheckResponse)(exit.success),
        200,
        cors
      )
    }

    if (pathname === "/api/setup/skip" && req.method === "POST") {
      const authz = yield* authorizeSetupOrAuthRequestEffect(req, options, {
        allowPairedRemote: false
      })
      if (!authz.ok) return authz.response
      const body = yield* decodeOptionalJsonRequestEffect(req, SetupSkipRequest)
      if (!body.ok) {
        return setupJsonResponse(
          {
            _tag: "InvalidRequestError",
            code: "invalid_request",
            message: body.message
          },
          400,
          cors
        )
      }
      const exit = yield* Effect.result(setup.skipFirstRun(body.value))
      if (exit._tag === "Failure") {
        return mapSetupControlErrorResponse(exit.failure, cors)
      }
      return setupJsonResponse(
        Schema.encodeSync(SetupStatusResponse)(exit.success),
        200,
        cors
      )
    }

    if (pathname === "/api/setup/import-preview" && req.method === "GET") {
      const authz = yield* authorizeSetupOrAuthRequestEffect(req, options, {
        allowPairedRemote: false
      })
      if (!authz.ok) return authz.response
      const exit = yield* Effect.result(setup.getImportPreview())
      if (exit._tag === "Failure") {
        return mapSetupControlErrorResponse(exit.failure, cors)
      }
      return setupJsonResponse(
        Schema.encodeSync(SetupImportPreviewResponse)(exit.success),
        200,
        cors
      )
    }

    return setupJsonResponse(
      {
        _tag: "NotFoundError",
        message: `Unknown setup endpoint: ${req.method} ${pathname}`
      },
      404,
      cors
    )
  })

export const makeSetupHttpRoutesLayer = (
  options: SetupRouteGuardOptions = {}
) =>
  HttpRouter.addAll([
    HttpRouter.route("GET", "/api/setup/status", () =>
      handleSetupRoutesEffect({ ...options, pathname: "/api/setup/status" }).pipe(
        Effect.map((res) => res ?? setupJsonResponse({ _tag: "NotFoundError" }, 404))
      )
    ),
    HttpRouter.route("POST", "/api/setup/runtime-check", () =>
      handleSetupRoutesEffect({ ...options, pathname: "/api/setup/runtime-check" }).pipe(
        Effect.map((res) => res ?? setupJsonResponse({ _tag: "NotFoundError" }, 404))
      )
    ),
    HttpRouter.route("POST", "/api/setup/skip", () =>
      handleSetupRoutesEffect({ ...options, pathname: "/api/setup/skip" }).pipe(
        Effect.map((res) => res ?? setupJsonResponse({ _tag: "NotFoundError" }, 404))
      )
    ),
    HttpRouter.route("GET", "/api/setup/import-preview", () =>
      handleSetupRoutesEffect({ ...options, pathname: "/api/setup/import-preview" }).pipe(
        Effect.map((res) => res ?? setupJsonResponse({ _tag: "NotFoundError" }, 404))
      )
    )
  ])
