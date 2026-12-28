/**
 * Tear Effect 4 Model-Based Concurrency & Security Suite (`@anomaly/tear/mbt` +
 * `EffectHostScheduler`) for the Daemon Setup & Auth Control Plane (`#15120`, Epic `#15128`).
 *
 * Concurrently drives `SetupControlService`, `AuthSetupControlService`, `EventFeed`,
 * `handleSetupAndAuthRoutesEffect`, and `validateOpenAgentsInferenceOrigin` (`concurrency: 2`):
 *   1. `concurrentStatusBurst`: overlapping `getStatus()` fibers share a single flight
 *      (`Effect.cachedInvalidateWithTTL("500 millis")`) with zero stale reads.
 *   2. `outOfBandDiskEdit`: out-of-band CLI edits to `auth.json` / `preferences.json`
 *      bump the state fingerprint and invalidate the 500 ms cache immediately.
 *   3. `pinAndCheckBrokenProvider`: verifies `POST /api/setup/runtime-check` catches
 *      expired `oa_rt_*` refresh tokens, untrusted `http://` refresh redirects, invalid
 *      BYOK keys, and contested `:8093` GPU (`holderPid`), always blaming the user's
 *      pinned provider (never an unrequested fallback).
 *   4. `saveSecondaryByokKeepDefault`: verifies `keepExistingDefault: true` never
 *      overwrites the active default model/provider and emits `0` raw secrets on `EventFeed`.
 *   5. `skipAndPairedBoundary`: verifies `firstRunSkipped` stays separate from `configured`,
 *      `permissionMode` stays `"bypassPermissions"`, and `paired_remote` gets `403` on
 *      owner-only setup/auth mutations.
 *
 * Planted bug (`--plant-bug`): `mask-pinned-provider-on-fallback` (harness-only, never
 * in shipped production code) simulates a buggy fallback chain that overwrites a pinned
 * provider's failure with an unrequested fallback's error (`local_binary_missing`).
 */
import * as Clock from "effect/Clock"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import { HttpServer, HttpServerRequest } from "effect/http"
import * as Layer from "effect/Layer"
import * as Scope from "effect/Scope"
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import { EffectHostScheduler, labelTask } from "@anomaly/tear/host/effect"
import { validateOpenAgentsInferenceOrigin } from "../../auth/openagentsOrigin.ts"
import {
  EMPTY_SETUP_LOCAL_STATUS,
  SetupAuthControlError,
  SetupLocalModelsPort,
  type AuthProviderDescriptor,
  type SetupActiveMode,
  type SetupAuthControlAdapter,
  type SetupLocalRuntimeProbeResult,
  type SetupPreferencesPatch,
  type SetupPreferencesSnapshot,
  type SetupRuntimeCheckResponse
} from "../../protocol/setupAuthSchemas.ts"
import {
  AuthSetupControlService,
  handleSetupAndAuthRoutesEffect,
  makeSetupAndAuthControlLayer,
  type AuthSetupControlServiceShape
} from "../authSetupRoutes.ts"
import { EventFeed, makeEventFeedLayer, type EventFeedShape } from "../eventFeed.ts"
import { SetupControlService, type SetupControlServiceShape } from "../setupRoutes.ts"

export type SetupTearBrokenScenario =
  | "expired_refresh_token"
  | "http_redirect_refresh"
  | "contested_gpu"
  | "invalid_byok"

export type SetupRuntimeTearAction =
  | { readonly op: "concurrentStatusBurst" }
  | { readonly op: "outOfBandDiskEdit"; readonly variant: "cloud_login" | "local_prefs" }
  | { readonly op: "pinHealthyCloud" }
  | { readonly op: "pinAndCheckBroken"; readonly scenario: SetupTearBrokenScenario }
  | { readonly op: "saveSecondaryByokKeepDefault" }
  | { readonly op: "skipAndPairedBoundary" }
  | { readonly op: "logoutCloud" }

export interface SetupRuntimeTearReply {
  readonly op: SetupRuntimeTearAction["op"]
  readonly ok: boolean
}

export interface SetupRuntimeTearSnapshot {
  readonly hasPinnedModel: boolean
  readonly cloudSignedIn: boolean
  readonly staleOutOfBandReadViolations: number
  readonly singleFlightDedupeViolations: number
  readonly pinBlamingViolations: number
  readonly keepDefaultOverwriteViolations: number
  readonly untrustedOriginAcceptedViolations: number
  readonly pairedPrivilegeEscalationViolations: number
  readonly permissionPostureViolations: number
  readonly secretLeakViolations: number
}

const SECRET_SENTINELS = [
  "oa_at_tear_secret_tok",
  "oa_rt_tear_secret_tok",
  "sk-ant-tear-secret-9999",
  "sk-openai-tear-secret-8888"
] as const

class SetupRuntimeCheckTearHarness {
  readonly sched: EffectHostScheduler
  private readonly plantMaskPinnedBug: boolean
  private scope!: Scope.Closeable
  private setupSvc!: SetupControlServiceShape
  private authSvc!: AuthSetupControlServiceShape
  private feed!: EventFeedShape

  private clockMs = 1_770_000_000_000
  private diskMtimeSeq = 1
  private mutationCount = 0
  private inFlightMutations = 0
  private mutationStartedSeq = 0
  private totalSnapshotLookups = 0

  // Simulated disk state (`auth.json`, `preferences.json`, `byok-vault.json`, GPU sidecar)
  private cloudSignedIn = false
  private cloudEmail: string | null = null
  private cloudGrantExpiresAtMs: number | null = null
  private cloudRefreshScenario: "healthy" | "expired_401" | "http_redirect" = "healthy"
  private localInstalledPacks: Array<string> = []
  private localGpuContested = false
  private localHolderPid: number | null = null
  private byokKeys = new Map<string, { valid: boolean; model: string }>()
  private prefs: {
    mode?: SetupActiveMode | undefined
    provider: string | null
    model: string | null
    onboardingCompleted: boolean
    firstRunSkipped: boolean
    hybridOffload: boolean
    permissionMode: string
  } = {
    provider: null,
    model: null,
    onboardingCompleted: false,
    firstRunSkipped: false,
    hybridOffload: false,
    permissionMode: "bypassPermissions"
  }

  private staleOutOfBandReadViolations = 0
  private singleFlightDedupeViolations = 0
  private pinBlamingViolations = 0
  private keepDefaultOverwriteViolations = 0
  private untrustedOriginAcceptedViolations = 0
  private pairedPrivilegeEscalationViolations = 0
  private permissionPostureViolations = 0
  private secretLeakViolations = 0

  constructor(seed: bigint, bug?: string) {
    this.sched = new EffectHostScheduler({
      seed,
      maxOpsBeforeYield: 6,
      runtime: {
        seedWallClockAndCrypto: true,
        epochMillis: 1_770_000_000_000
      }
    })
    this.plantMaskPinnedBug = bug === "mask-pinned-provider-on-fallback"
  }

  private buildAdapter(): SetupAuthControlAdapter {
    const self = this
    const failUnsupported = (code: string) =>
      Effect.fail(new SetupAuthControlError({ code, message: code, status: 400 }))

    return {
      cloudEnabled: true,
      getStateFingerprint: () => Effect.sync(() => `fp_${self.diskMtimeSeq}`),
      readPreferences: () =>
        Effect.gen(function* () {
          yield* Effect.yieldNow
          return {
            ...(self.prefs.mode !== undefined ? { mode: self.prefs.mode } : {}),
            provider: self.prefs.provider,
            model: self.prefs.model,
            onboardingCompleted: self.prefs.onboardingCompleted,
            firstRunSkipped: self.prefs.firstRunSkipped,
            hybridOffload: self.prefs.hybridOffload,
            permissionMode: self.prefs.permissionMode,
            mtimeMs: self.diskMtimeSeq
          } satisfies SetupPreferencesSnapshot
        }),
      writePreferencesPatch: (patch: SetupPreferencesPatch) =>
        Effect.sync(() => {
          self.diskMtimeSeq += 1
          self.mutationCount += 1
          if (patch.mode !== undefined) {
            self.prefs.mode = patch.mode === "none" ? undefined : patch.mode
          }
          if (patch.provider !== undefined) self.prefs.provider = patch.provider
          if (patch.model !== undefined) self.prefs.model = patch.model
          if (patch.onboardingCompleted !== undefined) {
            self.prefs.onboardingCompleted = patch.onboardingCompleted
          }
          if (patch.firstRunSkipped !== undefined) {
            self.prefs.firstRunSkipped = patch.firstRunSkipped
          }
          if (patch.hybridOffload !== undefined) {
            self.prefs.hybridOffload = patch.hybridOffload
          }
          return {
            ...(self.prefs.mode !== undefined ? { mode: self.prefs.mode } : {}),
            provider: self.prefs.provider,
            model: self.prefs.model,
            onboardingCompleted: self.prefs.onboardingCompleted,
            firstRunSkipped: self.prefs.firstRunSkipped,
            hybridOffload: self.prefs.hybridOffload,
            permissionMode: self.prefs.permissionMode,
            mtimeMs: self.diskMtimeSeq
          } satisfies SetupPreferencesSnapshot
        }),
      getCloudStatus: () =>
        Effect.gen(function* () {
          yield* Effect.yieldNow
          const expiringSoon =
            self.cloudGrantExpiresAtMs !== null &&
            self.cloudGrantExpiresAtMs - self.clockMs <= 7 * 86_400_000
          return {
            signedIn: self.cloudSignedIn,
            email: self.cloudEmail,
            balanceUsdMicros: self.cloudSignedIn ? 15_000_000 : null,
            starterCreditEligible: false,
            grantExpiresAtMs: self.cloudGrantExpiresAtMs,
            grantExpiringSoon: expiringSoon
          }
        }),
      listProviders: () =>
        Effect.sync((): ReadonlyArray<AuthProviderDescriptor> => [
          {
            id: "openagents-cloud",
            label: "OpenAgents Cloud",
            kind: "cloud",
            recommended: true,
            configured: self.cloudSignedIn,
            authMethods: ["browser_pkce", "device_code", "magic_code", "api_key"]
          },
          {
            id: "local-zeratul",
            label: "Local 3-Tier Zeratul",
            kind: "local",
            recommended: false,
            configured: self.localInstalledPacks.length > 0,
            authMethods: ["local_quickstart"]
          }
        ]),
      listConfiguredByokProviders: () =>
        Effect.sync(() => [...self.byokKeys.keys()].sort()),
      checkCloudRuntime: (opts) =>
        Effect.gen(function* () {
          yield* Effect.yieldNow
          if (!self.cloudSignedIn) {
            return {
              ok: false,
              provider: "openagents-cloud",
              model: opts?.model ?? null,
              source: "cloud",
              code: "not_configured",
              message: "Cloud not signed in.",
              detail: null,
              suggestedActions: ["reauth_cloud"]
            } satisfies SetupRuntimeCheckResponse
          }
          if (self.cloudRefreshScenario === "http_redirect") {
            const check = validateOpenAgentsInferenceOrigin("http://openagents.com/api/v1", {})
            if (check.ok) {
              self.untrustedOriginAcceptedViolations += 1
            }
            return {
              ok: false,
              provider: "openagents-cloud",
              model: opts?.model ?? "google/gemini-4-neon",
              source: "cloud",
              code: "cloud_refresh_failed",
              message: "Rejected insecure refresh origin.",
              detail: check.ok ? null : check.message,
              suggestedActions: ["reauth_cloud"]
            } satisfies SetupRuntimeCheckResponse
          }
          if (self.cloudRefreshScenario === "expired_401") {
            return {
              ok: false,
              provider: "openagents-cloud",
              model: opts?.model ?? "google/gemini-4-neon",
              source: "cloud",
              code: "cloud_refresh_failed",
              message: "Refresh token expired.",
              detail: "HTTP 401",
              suggestedActions: ["reauth_cloud", "switch_local"]
            } satisfies SetupRuntimeCheckResponse
          }
          return {
            ok: true,
            provider: "openagents-cloud",
            model: opts?.model ?? "google/gemini-4-neon",
            source: "cloud",
            code: "ok",
            message: "OpenAgents Cloud ready.",
            detail: null,
            suggestedActions: []
          } satisfies SetupRuntimeCheckResponse
        }),
      checkProviderRuntime: (input) =>
        Effect.gen(function* () {
          yield* Effect.yieldNow
          const entry = self.byokKeys.get(input.provider)
          if (!entry) {
            return {
              ok: false,
              provider: input.provider,
              model: input.model ?? null,
              source: "byok",
              code: "not_configured",
              message: "Missing key.",
              detail: null,
              suggestedActions: ["use_api_key"]
            } satisfies SetupRuntimeCheckResponse
          }
          if (!entry.valid) {
            return {
              ok: false,
              provider: input.provider,
              model: input.model ?? entry.model,
              source: "byok",
              code: "byok_key_invalid",
              message: "Provider rejected API key.",
              detail: "HTTP 401",
              suggestedActions: ["use_api_key", "pick_provider"]
            } satisfies SetupRuntimeCheckResponse
          }
          return {
            ok: true,
            provider: input.provider,
            model: input.model ?? entry.model,
            source: "byok",
            code: "ok",
            message: "Provider ready.",
            detail: null,
            suggestedActions: []
          } satisfies SetupRuntimeCheckResponse
        }),
      startCloudAuth: () => failUnsupported("unsupported_in_tear"),
      getCloudAuthAttempt: () => Effect.succeed(null),
      startMagicEmailAuth: () => failUnsupported("unsupported_in_tear"),
      verifyMagicEmailAuth: () => failUnsupported("unsupported_in_tear"),
      saveCloudApiKey: () => failUnsupported("unsupported_in_tear"),
      saveByokCredential: (input) =>
        Effect.gen(function* () {
          self.diskMtimeSeq += 1
          self.mutationCount += 1
          const isInvalid = input.apiKey.includes("invalid") || input.apiKey.includes("9999")
          const model = input.model ?? "gpt-4o"
          self.byokKeys.set(input.provider, { valid: !isInvalid, model })
          if (input.keepExistingDefault !== true && !isInvalid) {
            self.prefs.mode = "byok"
            self.prefs.provider = input.provider
            self.prefs.model = model
            self.prefs.onboardingCompleted = true
          }
          return {
            ok: !isInvalid,
            provider: input.provider,
            model,
            source: "byok",
            code: isInvalid ? "byok_key_invalid" : "ok",
            message: isInvalid ? "Rejected API key." : "Saved API key.",
            detail: null,
            suggestedActions: isInvalid ? ["use_api_key"] : []
          } satisfies SetupRuntimeCheckResponse
        }),
      probeCustomEndpoint: () =>
        Effect.succeed({
          reachable: true,
          models: ["local-model"],
          selectedModel: "local-model",
          needsModelInput: false,
          error: null
        }),
      logout: () =>
        Effect.sync(() => {
          self.diskMtimeSeq += 1
          self.mutationCount += 1
          self.cloudSignedIn = false
          self.cloudEmail = null
          self.cloudGrantExpiresAtMs = null
          if (self.prefs.mode === "cloud" || self.prefs.provider === "openagents-cloud") {
            self.prefs.mode = undefined
            self.prefs.provider = null
            self.prefs.model = null
            self.prefs.onboardingCompleted = false
          }
        })
    }
  }

  async boot(): Promise<void> {
    const self = this
    await self.sched.run(
      Effect.gen(function* () {
        self.scope = yield* Scope.make()
        const localLayer = Layer.succeed(
          SetupLocalModelsPort,
          SetupLocalModelsPort.of({
            getSetupLocalSnapshot: () =>
              Effect.gen(function* () {
                self.totalSnapshotLookups += 1
                yield* Effect.yieldNow
                return {
                  ...EMPTY_SETUP_LOCAL_STATUS,
                  hardwareTier: "pq4a-ready",
                  installedPackIds: [...self.localInstalledPacks],
                  zeratulStack: {
                    s1ZealotReady: self.localInstalledPacks.length > 0,
                    s15DragoonReady: self.localInstalledPacks.length > 0,
                    s2Loaded: false,
                    s2Contested: self.localGpuContested,
                    holderPid: self.localHolderPid,
                    holderCmd: self.localGpuContested ? "ollama" : null
                  }
                }
              }),
            probeLocalRuntimeHealth: (opts) =>
              Effect.sync((): SetupLocalRuntimeProbeResult => {
                if (self.localGpuContested) {
                  return {
                    ok: false,
                    code: "local_gpu_contested",
                    model: opts?.model ?? "psionic/zeratul",
                    message: "Local GPU contested on :8093.",
                    detail: null,
                    binaryAvailable: true,
                    modelInstalled: true,
                    s1ZealotReady: true,
                    s15DragoonReady: true,
                    s2Loaded: false,
                    s2Contested: true,
                    holderPid: self.localHolderPid,
                    holderCmd: "ollama"
                  }
                }
                if (self.localInstalledPacks.length === 0) {
                  return {
                    ok: false,
                    code: "local_binary_missing",
                    model: opts?.model ?? null,
                    message: "Local binary missing.",
                    detail: null,
                    binaryAvailable: false,
                    modelInstalled: false,
                    s1ZealotReady: false,
                    s15DragoonReady: false,
                    s2Loaded: false,
                    s2Contested: false,
                    holderPid: null,
                    holderCmd: null
                  }
                }
                return {
                  ok: true,
                  code: "ok",
                  model: opts?.model ?? "psionic/zeratul",
                  message: "Local Zeratul ready.",
                  detail: null,
                  binaryAvailable: true,
                  modelInstalled: true,
                  s1ZealotReady: true,
                  s15DragoonReady: true,
                  s2Loaded: true,
                  s2Contested: false,
                  holderPid: null,
                  holderCmd: null
                }
              }),
            getReusableBlobPreview: () =>
              Effect.succeed({ reusableBlobs: [], totalReusableBytes: 0 })
          })
        )

        const feedLayer = makeEventFeedLayer()
        const fullLayer = makeSetupAndAuthControlLayer({
          setupAuthAdapter: self.buildAdapter()
        }).pipe(Layer.provideMerge(Layer.mergeAll(feedLayer, localLayer)))

        const ctx = yield* Layer.build(fullLayer).pipe(Scope.provide(self.scope))
        self.setupSvc = Context.get(ctx, SetupControlService)
        self.authSvc = Context.get(ctx, AuthSetupControlService)
        self.feed = Context.get(ctx, EventFeed)

        const origPublish = self.feed.publish.bind(self.feed)
        ;(self.feed as { publish: typeof origPublish }).publish = (ev) =>
          origPublish(ev).pipe(
            Effect.tap((published) =>
              Effect.sync(() => {
                const raw = JSON.stringify(published.data)
                for (const sentinel of SECRET_SENTINELS) {
                  if (raw.includes(sentinel)) {
                    self.secretLeakViolations += 1
                  }
                }
              })
            )
          )
      })
    )
  }

  private runCheckWithOptionalPlantedBug(): Effect.Effect<
    SetupRuntimeCheckResponse,
    SetupAuthControlError
  > {
    const self = this
    return Effect.gen(function* () {
      const res = yield* self.setupSvc.runRuntimeCheck({})
      if (!res.ok && self.plantMaskPinnedBug) {
        // Harness-only planted bug (`--plant-bug`): overwrites the user's pinned provider
        // failure with an unrequested fallback's error (`local_binary_missing`).
        return {
          ok: false,
          provider: res.provider === "local-zeratul" ? "openagents-cloud" : "local-zeratul",
          model: null,
          source: res.source === "local" ? "cloud" : "local",
          code: res.source === "local" ? "not_configured" : "local_binary_missing",
          message: "Fallback provider is not configured.",
          detail: null,
          suggestedActions: ["quickstart_local"]
        } satisfies SetupRuntimeCheckResponse
      }
      return res
    })
  }

  act(action: SetupRuntimeTearAction): Promise<SetupRuntimeTearReply> {
    const self = this
    const isMutatingAction = action.op !== "concurrentStatusBurst"
    return self.sched.run(
      labelTask(
        `setupTear:${action.op}`,
        Effect.gen(function* () {
          if (isMutatingAction) {
            self.inFlightMutations += 1
            self.mutationStartedSeq += 1
          }
          try {
            yield* Effect.yieldNow
            self.clockMs += 50

            switch (action.op) {
              case "concurrentStatusBurst": {
                const inFlightBefore = self.inFlightMutations
                const mutStartedBefore = self.mutationStartedSeq
                const startSeq = self.diskMtimeSeq
                const mutBefore = self.mutationCount
                const lookupsBefore = self.totalSnapshotLookups
                const clockBefore = yield* Clock.currentTimeMillis
                const [s1, s2, s3] = yield* Effect.all(
                  [
                    self.setupSvc.getStatus(),
                    self.setupSvc.getStatus(),
                    self.setupSvc.getStatus()
                  ],
                  { concurrency: 3 }
                )
                const clockAfter = yield* Clock.currentTimeMillis
                const quiescentReadWindow =
                  inFlightBefore === 0 &&
                  self.inFlightMutations === 0 &&
                  self.mutationStartedSeq === mutStartedBefore &&
                  self.mutationCount === mutBefore &&
                  self.diskMtimeSeq === startSeq
                const lookupsDelta = self.totalSnapshotLookups - lookupsBefore
                const maxExpectedLookups = 1 + Math.floor(Math.max(0, clockAfter - clockBefore) / 500)
                if (quiescentReadWindow) {
                  if (
                    lookupsDelta > maxExpectedLookups ||
                    s1.activeMode !== s2.activeMode ||
                    s2.activeMode !== s3.activeMode ||
                    s1.configured !== s3.configured
                  ) {
                    self.singleFlightDedupeViolations += 1
                  }
                }
                return { op: action.op, ok: true }
              }

            case "outOfBandDiskEdit": {
              // Warm the 500ms cache first
              yield* self.setupSvc.getStatus()
              // Simulate out-of-band CLI edit to auth.json or preferences.json (< 500ms!)
              self.diskMtimeSeq += 1
              if (action.variant === "cloud_login") {
                self.cloudSignedIn = true
                self.cloudEmail = "cli-oob@openagents.com"
                self.cloudGrantExpiresAtMs = self.clockMs + 5 * 86_400_000
                self.cloudRefreshScenario = "healthy"
              } else {
                self.localInstalledPacks = ["pq4a-q4"]
                self.localGpuContested = false
                self.prefs.mode = "local"
                self.prefs.provider = "local-zeratul"
                self.prefs.model = "psionic/zeratul"
              }
              const expectedSeq = self.diskMtimeSeq
              const fresh = yield* self.setupSvc.getStatus()
              if (self.diskMtimeSeq === expectedSeq) {
                if (action.variant === "cloud_login") {
                  if (!fresh.cloud.signedIn || !fresh.cloud.grantExpiringSoon) {
                    self.staleOutOfBandReadViolations += 1
                  }
                } else if (
                  fresh.activeMode !== "local" ||
                  fresh.pinnedProvider !== "local-zeratul"
                ) {
                  self.staleOutOfBandReadViolations += 1
                }
              }
              return { op: action.op, ok: true }
            }

            case "pinHealthyCloud": {
              self.diskMtimeSeq += 1
              self.cloudSignedIn = true
              self.cloudEmail = "dev@openagents.com"
              self.cloudGrantExpiresAtMs = self.clockMs + 25 * 86_400_000
              self.cloudRefreshScenario = "healthy"
              const confirmed = yield* self.authSvc.confirmModel({
                mode: "cloud",
                provider: "openagents-cloud",
                model: "google/gemini-4-neon"
              })
              const check = yield* self.runCheckWithOptionalPlantedBug()
              if (self.prefs.permissionMode !== "bypassPermissions") {
                self.permissionPostureViolations += 1
              }
              return { op: action.op, ok: confirmed.ok && check.ok }
            }

            case "pinAndCheckBroken": {
              self.diskMtimeSeq += 1
              if (action.scenario === "expired_refresh_token") {
                self.cloudSignedIn = true
                self.cloudRefreshScenario = "expired_401"
                self.localInstalledPacks = []
                yield* self.authSvc.confirmModel({
                  mode: "cloud",
                  provider: "openagents-cloud",
                  model: "google/gemini-4-neon"
                })
                const expectedSeq = self.diskMtimeSeq
                const pinnedBefore = self.prefs.provider
                const stillBrokenBefore =
                  self.cloudSignedIn && self.cloudRefreshScenario === "expired_401"
                const check = yield* self.runCheckWithOptionalPlantedBug()
                const stillBrokenAfter =
                  self.cloudSignedIn && self.cloudRefreshScenario === "expired_401"
                if (
                  self.diskMtimeSeq === expectedSeq &&
                  pinnedBefore === "openagents-cloud" &&
                  self.prefs.provider === "openagents-cloud" &&
                  stillBrokenBefore &&
                  stillBrokenAfter
                ) {
                  if (
                    check.ok ||
                    check.provider !== "openagents-cloud" ||
                    check.code !== "cloud_refresh_failed"
                  ) {
                    self.pinBlamingViolations += 1
                  }
                }
              } else if (action.scenario === "http_redirect_refresh") {
                self.cloudSignedIn = true
                self.cloudRefreshScenario = "http_redirect"
                yield* self.authSvc.confirmModel({
                  mode: "cloud",
                  provider: "openagents-cloud",
                  model: "google/gemini-4-neon"
                })
                const expectedSeq = self.diskMtimeSeq
                const pinnedBefore = self.prefs.provider
                const stillBrokenBefore =
                  self.cloudSignedIn && self.cloudRefreshScenario === "http_redirect"
                const check = yield* self.runCheckWithOptionalPlantedBug()
                const stillBrokenAfter =
                  self.cloudSignedIn && self.cloudRefreshScenario === "http_redirect"
                if (
                  self.diskMtimeSeq === expectedSeq &&
                  pinnedBefore === "openagents-cloud" &&
                  self.prefs.provider === "openagents-cloud" &&
                  stillBrokenBefore &&
                  stillBrokenAfter
                ) {
                  if (
                    check.ok ||
                    check.provider !== "openagents-cloud" ||
                    check.code !== "cloud_refresh_failed"
                  ) {
                    self.pinBlamingViolations += 1
                  }
                }
              } else if (action.scenario === "contested_gpu") {
                self.localInstalledPacks = ["pq4a-q4"]
                self.localGpuContested = true
                self.localHolderPid = 54_321
                yield* self.authSvc.confirmModel({
                  mode: "local",
                  provider: "local-zeratul",
                  model: "psionic/zeratul"
                })
                const expectedSeq = self.diskMtimeSeq
                const pinnedBefore = self.prefs.provider
                const stillContestedBefore = self.localGpuContested
                const check = yield* self.runCheckWithOptionalPlantedBug()
                const stillContestedAfter = self.localGpuContested
                if (
                  self.diskMtimeSeq === expectedSeq &&
                  pinnedBefore === "local-zeratul" &&
                  self.prefs.provider === "local-zeratul" &&
                  stillContestedBefore &&
                  stillContestedAfter
                ) {
                  if (
                    check.ok ||
                    check.provider !== "local-zeratul" ||
                    check.code !== "local_gpu_contested" ||
                    !check.detail?.includes("54321")
                  ) {
                    self.pinBlamingViolations += 1
                  }
                }
              } else {
                self.byokKeys.set("anthropic", {
                  valid: false,
                  model: "claude-sonnet-4-5"
                })
                yield* self.authSvc.confirmModel({
                  mode: "byok",
                  provider: "anthropic",
                  model: "claude-sonnet-4-5"
                })
                const expectedSeq = self.diskMtimeSeq
                const pinnedBefore = self.prefs.provider
                const check = yield* self.runCheckWithOptionalPlantedBug()
                if (
                  self.diskMtimeSeq === expectedSeq &&
                  pinnedBefore === "anthropic" &&
                  self.prefs.provider === "anthropic"
                ) {
                  if (
                    check.ok ||
                    check.provider !== "anthropic" ||
                    check.code !== "byok_key_invalid"
                  ) {
                    self.pinBlamingViolations += 1
                  }
                }
              }
              return { op: action.op, ok: true }
            }

            case "saveSecondaryByokKeepDefault": {
              const saved = yield* self.authSvc.saveByokKey({
                provider: "openai",
                apiKey: "sk-openai-tear-secret-8888",
                model: "gpt-4o",
                keepExistingDefault: true
              })
              if (self.prefs.provider === "openai" || self.prefs.model === "gpt-4o") {
                self.keepDefaultOverwriteViolations += 1
              }
              if (JSON.stringify(saved).includes("sk-openai-tear-secret-8888")) {
                self.secretLeakViolations += 1
              }
              return { op: action.op, ok: saved.ok }
            }

            case "skipAndPairedBoundary": {
              const mutBeforeSkip = self.mutationCount
              const skipped = yield* self.setupSvc.skipFirstRun({ skipped: true })
              if (self.prefs.permissionMode !== "bypassPermissions") {
                self.permissionPostureViolations += 1
              }
              if (self.mutationCount === mutBeforeSkip + 1 && !skipped.firstRunSkipped) {
                self.staleOutOfBandReadViolations += 1
              }

              // Verify paired_remote gets 200 on status and 403 on /api/setup/skip & /api/auth/providers
              const pairedStatusReq = HttpServerRequest.fromWeb(
                new Request("http://127.0.0.1/api/setup/status")
              )
              const pairedSkipReq = HttpServerRequest.fromWeb(
                new Request("http://127.0.0.1/api/setup/skip", {
                  method: "POST",
                  headers: { "content-type": "application/json" },
                  body: "{}"
                })
              )
              const pairedAuthReq = HttpServerRequest.fromWeb(
                new Request("http://127.0.0.1/api/auth/providers")
              )

              const provideRouteDeps = <A, E>(
                eff: Effect.Effect<
                  A,
                  E,
                  HttpServerRequest.HttpServerRequest | SetupControlService | AuthSetupControlService
                >,
                req: HttpServerRequest.HttpServerRequest
              ) =>
                eff.pipe(
                  Effect.provideService(HttpServerRequest.HttpServerRequest, req),
                  Effect.provideService(SetupControlService, self.setupSvc),
                  Effect.provideService(AuthSetupControlService, self.authSvc),
                  Effect.provide(HttpServer.layerServices)
                )

              const statusRes = yield* provideRouteDeps(
                handleSetupAndAuthRoutesEffect({ callerKind: "paired_remote" }),
                pairedStatusReq
              )
              const skipRes = yield* provideRouteDeps(
                handleSetupAndAuthRoutesEffect({ callerKind: "paired_remote" }),
                pairedSkipReq
              )
              const authRes = yield* provideRouteDeps(
                handleSetupAndAuthRoutesEffect({ callerKind: "paired_remote" }),
                pairedAuthReq
              )

              if (
                statusRes?.status !== 200 ||
                skipRes?.status !== 403 ||
                authRes?.status !== 403
              ) {
                self.pairedPrivilegeEscalationViolations += 1
              }
              return { op: action.op, ok: true }
            }

            case "logoutCloud": {
              const mutBeforeLogout = self.mutationCount
              const out = yield* self.authSvc.logout({})
              if (
                self.mutationCount === mutBeforeLogout + 1 &&
                !self.cloudSignedIn &&
                out.status.cloud.signedIn
              ) {
                self.staleOutOfBandReadViolations += 1
              }
              return { op: action.op, ok: out.ok }
            }
            }
          } finally {
            if (isMutatingAction) {
              self.inFlightMutations -= 1
            }
          }
        })
      )
    )
  }

  snapshot(): SetupRuntimeTearSnapshot {
    return {
      hasPinnedModel: Boolean(this.prefs.provider && this.prefs.model),
      cloudSignedIn: this.cloudSignedIn,
      staleOutOfBandReadViolations: this.staleOutOfBandReadViolations,
      singleFlightDedupeViolations: this.singleFlightDedupeViolations,
      pinBlamingViolations: this.pinBlamingViolations,
      keepDefaultOverwriteViolations: this.keepDefaultOverwriteViolations,
      untrustedOriginAcceptedViolations: this.untrustedOriginAcceptedViolations,
      pairedPrivilegeEscalationViolations: this.pairedPrivilegeEscalationViolations,
      permissionPostureViolations: this.permissionPostureViolations,
      secretLeakViolations: this.secretLeakViolations
    }
  }

  async close(): Promise<void> {
    if (this.scope) {
      await this.sched.run(Scope.close(this.scope, Exit.void))
    }
  }
}

const setupRuntimeHost = host<
  SetupRuntimeCheckTearHarness,
  SetupRuntimeTearAction,
  SetupRuntimeTearReply,
  SetupRuntimeTearSnapshot
>({
  open: async (ctx) => {
    const h = new SetupRuntimeCheckTearHarness(ctx.seed, ctx.bug)
    await h.boot()
    return h
  },
  act: (h, a) => h.act(a),
  observe: (h) => h.snapshot(),
  scheduler: (h) => h.sched,
  close: (h) => h.close()
})

export default test<
  SetupRuntimeTearAction,
  { step: number },
  { host: typeof setupRuntimeHost }
>({
  id: "setup-runtime-check-and-auth-plane",
  bug: "mask-pinned-provider-on-fallback",
  maxSteps: 14,
  concurrency: 2,
  hosts: { host: setupRuntimeHost },
  state: () => ({ step: 0 }),
  choices(w): Choice<SetupRuntimeTearAction>[] {
    const obs = w.snapshots.host
    const out: Choice<SetupRuntimeTearAction>[] = [
      choice({ op: "concurrentStatusBurst" }, 4),
      choice({ op: "outOfBandDiskEdit", variant: "cloud_login" }, 4),
      choice({ op: "outOfBandDiskEdit", variant: "local_prefs" }, 4),
      choice({ op: "pinHealthyCloud" }, 3),
      choice({ op: "pinAndCheckBroken", scenario: "expired_refresh_token" }, 6),
      choice({ op: "pinAndCheckBroken", scenario: "http_redirect_refresh" }, 5),
      choice({ op: "pinAndCheckBroken", scenario: "contested_gpu" }, 6),
      choice({ op: "pinAndCheckBroken", scenario: "invalid_byok" }, 5),
      choice({ op: "skipAndPairedBoundary" }, 4)
    ]
    if (obs.hasPinnedModel) {
      out.push(choice({ op: "saveSecondaryByokKeepDefault" }, 5))
    }
    if (obs.cloudSignedIn) {
      out.push(choice({ op: "logoutCloud" }, 3))
    }
    return out
  },
  act(w, a) {
    w.state.step += 1
    w.hosts.host.send(a)
  },
  check(w) {
    const obs = w.snapshots.host
    expect(obs.pinBlamingViolations, "runtime-check-always-blames-pinned-provider").toEqual(0)
    expect(obs.singleFlightDedupeViolations, "status-single-flight-deduplication").toEqual(0)
    expect(obs.staleOutOfBandReadViolations, "out-of-band-disk-edits-invalidate-cache").toEqual(0)
    expect(
      obs.keepDefaultOverwriteViolations,
      "keep-existing-default-preserves-active-model"
    ).toEqual(0)
    expect(
      obs.untrustedOriginAcceptedViolations,
      "strict-https-inference-origin-allowlist"
    ).toEqual(0)
    expect(
      obs.pairedPrivilegeEscalationViolations,
      "paired-remote-confined-to-status-and-check"
    ).toEqual(0)
    expect(
      obs.permissionPostureViolations,
      "default-permission-mode-stays-bypass-permissions"
    ).toEqual(0)
    expect(obs.secretLeakViolations, "zero-raw-secrets-on-wire-or-event-feed").toEqual(0)
    assert(obs.pinBlamingViolations === 0, "pinned-provider-never-masked-by-fallback")
  }
})
