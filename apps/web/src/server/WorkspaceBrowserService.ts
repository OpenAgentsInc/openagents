import { randomBytes } from "node:crypto"
import { Context, Effect, Layer, Option } from "effect"
import type { ActionScopeKind } from "@openagentsinc/shared/action-catalog.ts"
import {
  classifyBrowserActionRisk,
  normalizeExternalBrowserOrigin,
  validateExternalBrowserUrl
} from "@openagentsinc/shared/browser-policy.ts"
import {
  admitBrowserBatchStep,
  admitBrowserProfileLease,
  BROWSER_DEFAULT_LEASE_TTL_MS,
  BROWSER_MAX_BATCH_STEPS,
  type BrowserBatchStepSpec,
  type BrowserLandmarkExpectation,
  isPasswordFieldStep,
  isValidBrowserElementRef,
  mapBatchVerbToVaultActionKind,
  stepRequiresElementTarget,
  verifyBrowserReplayDrift
} from "@openagentsinc/shared/workspace-browser.ts"
import {
  ActionInvokeError,
  ActionInvokeService,
  type ActionInvokeServiceApi,
  type RegisteredActionHandlerSpec
} from "./ActionInvokeService.ts"
import { BrowserSessionVault, type BrowserSessionVaultApi } from "./BrowserSessionVault.ts"
import { PersistedMap, type SubstratePersistenceAdapter } from "./substrateSqliteStore.ts"
import {
  WorkspaceBrowserCdpRunner,
  type WorkspaceBrowserCdpRunnerApi
} from "./WorkspaceBrowserCdpRunner.ts"
import {
  mapVaultError,
  objSchema,
  parseStepSpec,
  RECIPE_SLUG_RE,
  type StoredBrowserDomFixtureDoc,
  type StoredBrowserProfileLeaseDoc,
  type StoredBrowserRecipeDoc,
  type StoredBrowserSnapshotElement,
  type StoredPendingBrowserApproval
} from "./workspaceBrowserHelpers.ts"

export type { StoredBrowserRecipeDoc, StoredBrowserSnapshotElement }

export interface WorkspaceBrowserServiceApi {
  readonly seedSessionDomSnapshotForTest: (params: {
    readonly sessionId: string
    readonly currentOrigin: string
    readonly elements: ReadonlyArray<StoredBrowserSnapshotElement>
  }) => void
  readonly getActiveLeaseSync: (
    scope: ActionScopeKind,
    scopeId: string,
    sessionId: string,
    nowMs?: number
  ) => StoredBrowserProfileLeaseDoc | undefined
}

export const makeWorkspaceBrowserServiceImpl = (deps: {
  readonly actionInvoke: ActionInvokeServiceApi
  readonly browserVault: BrowserSessionVaultApi
  readonly cdpRunner?: WorkspaceBrowserCdpRunnerApi | undefined
  readonly persistence?: SubstratePersistenceAdapter | undefined
}): WorkspaceBrowserServiceApi => {
  const { actionInvoke, browserVault, cdpRunner, persistence } = deps
  const store = persistence ?? actionInvoke.persistence
  const urlPolicyOpts =
    browserVault.allowLoopbackHttpsForTest || cdpRunner?.allowLoopbackHttpsForTest
      ? { allowLoopbackHttpsForTest: true as const }
      : undefined

  const profileLeases = new PersistedMap<StoredBrowserProfileLeaseDoc>(
    store,
    "workspace_browser.leases"
  )
  const recipes = new PersistedMap<StoredBrowserRecipeDoc>(
    store,
    "workspace_browser.recipes"
  )
  const domFixtures = new PersistedMap<StoredBrowserDomFixtureDoc>(
    store,
    "workspace_browser.dom_snapshots"
  )

  const leaseKey = (scope: ActionScopeKind, scopeId: string, sessionId: string): string =>
    `${scope}:${scopeId}:${sessionId}`
  const recipeKey = (scope: ActionScopeKind, scopeId: string, slug: string): string =>
    `${scope}:${scopeId}:${slug}`

  for (const r of recipes.values()) {
    actionInvoke.registerWorkspaceResourceForListing({
      id: r.recipeSlug,
      resourceType: "browser_recipe",
      scope: r.scope,
      scopeId: r.scopeId,
      displayName: r.recipeSlug,
      visibility: "workspace",
      ownerAccountId: r.ownerAccountId,
      configuration: {
        origin: r.origin,
        step_count: r.steps.length,
        landmark_count: r.expectedLandmarks.length
      },
      createdAtMs: r.createdAtMs
    })
  }

  const seedSessionDomSnapshotForTest: WorkspaceBrowserServiceApi["seedSessionDomSnapshotForTest"] =
    (params) => {
      domFixtures.set(params.sessionId, {
        sessionId: params.sessionId,
        currentOrigin: params.currentOrigin.trim().toLowerCase(),
        elements: params.elements,
        updatedAtMs: Date.now()
      })
    }

  const pendingBrowserApprovals = new Map<string, StoredPendingBrowserApproval>()

  const getActiveLeaseSync: WorkspaceBrowserServiceApi["getActiveLeaseSync"] = (
    scope,
    scopeId,
    sessionId,
    nowMs = Date.now()
  ) => {
    const doc = profileLeases.get(leaseKey(scope, scopeId, sessionId))
    if (!doc || nowMs >= doc.expiresAtMs) return undefined
    return doc
  }

  const getOrDefaultElements = (
    sessionId: string,
    sessionOrigin: string
  ): {
    readonly currentOrigin: string
    readonly elements: ReadonlyArray<StoredBrowserSnapshotElement>
  } => {
    const existing = domFixtures.get(sessionId)
    if (existing) return existing
    return {
      currentOrigin: sessionOrigin.toLowerCase(),
      elements: [
        { ref: "e1", role: "heading", label: "Dashboard Overview", text: "Dashboard Overview" },
        { ref: "e2", role: "row", label: "Primary Metric Row", text: "Active Status: Nominal" },
        { ref: "e3", role: "button", label: "Save Changes", text: "Save Changes" }
      ]
    }
  }

  const openSignInAction = Effect.fn("WorkspaceBrowserService.open_signin")(function*({
    caller,
    input
  }: Parameters<RegisteredActionHandlerSpec["invoke"]>[0]) {
    const url = typeof input["url"] === "string" ? input["url"].trim() : ""
    if (!url) {
      return yield* Effect.fail(
        new ActionInvokeError({
          status: 400,
          code: "invalid_input",
          message: "'url' is required to open an authenticated browser sign-in card."
        })
      )
    }
    const label = typeof input["label"] === "string" ? input["label"].trim() : undefined
    const hostKind =
      input["host_kind"] === "desktop_host" ? "desktop_host" : ("cloud_cdp" as const)
    const storageMode =
      input["storage_mode"] === "ephemeral" || input["storage_mode"] === "desktop_profile"
        ? input["storage_mode"]
        : ("encrypted_vault" as const)

    const started = yield* browserVault
      .startSignIn(caller.accountId, {
        url,
        ...(label ? { label } : {}),
        hostKind,
        storageMode
      })
      .pipe(Effect.mapError(mapVaultError))

    return {
      session: started.session,
      sign_in_url: started.signInUrl,
      instructions: started.instructions,
      card: started.card
    }
  })

  const sessionsListAction = Effect.fn("WorkspaceBrowserService.sessions_list")(function*({
    caller
  }: Parameters<RegisteredActionHandlerSpec["invoke"]>[0]) {
    const list = yield* browserVault
      .listSessions(caller.accountId)
      .pipe(Effect.mapError(mapVaultError))
    return {
      sessions: list,
      policy: browserVault.policySummary(),
      count: list.length
    }
  })

  const revokeSessionAction = Effect.fn("WorkspaceBrowserService.revoke_session")(function*({
    caller,
    input,
    scope,
    scopeId
  }: Parameters<RegisteredActionHandlerSpec["invoke"]>[0]) {
    const sessionId = typeof input["session_id"] === "string" ? input["session_id"].trim() : ""
    if (!sessionId) {
      return yield* Effect.fail(
        new ActionInvokeError({
          status: 400,
          code: "invalid_input",
          message: "'session_id' is required."
        })
      )
    }
    const res = yield* browserVault
      .revokeSession(caller.accountId, sessionId)
      .pipe(Effect.mapError(mapVaultError))
    profileLeases.delete(leaseKey(scope, scopeId, sessionId))
    return {
      session_id: sessionId,
      revoked: res.revoked
    }
  })

  const acquireLeaseAction = Effect.fn("WorkspaceBrowserService.acquire_lease")(function*({
    caller,
    input,
    scope,
    scopeId
  }: Parameters<RegisteredActionHandlerSpec["invoke"]>[0]) {
    const sessionId = typeof input["session_id"] === "string" ? input["session_id"].trim() : ""
    if (!sessionId) {
      return yield* Effect.fail(
        new ActionInvokeError({
          status: 400,
          code: "invalid_input",
          message: "'session_id' is required."
        })
      )
    }
    const holderId =
      typeof input["holder_id"] === "string" && input["holder_id"].trim().length > 0
        ? `${caller.accountId}:${input["holder_id"].trim()}`
        : caller.accountId
    const ttlMs =
      typeof input["ttl_ms"] === "number" && Number.isFinite(input["ttl_ms"])
        ? Math.trunc(input["ttl_ms"])
        : BROWSER_DEFAULT_LEASE_TTL_MS
    const nowMs =
      typeof input["now_ms"] === "number" && Number.isFinite(input["now_ms"])
        ? Math.trunc(input["now_ms"])
        : Date.now()

    const session = yield* browserVault
      .getSession(caller.accountId, sessionId)
      .pipe(Effect.mapError(mapVaultError))
    if (!session) {
      return yield* Effect.fail(
        new ActionInvokeError({
          status: 404,
          code: "resource_not_found",
          message: `Browser session '${sessionId}' not found.`
        })
      )
    }

    const k = leaseKey(scope, scopeId, sessionId)
    const existing = profileLeases.get(k)
    const decision = admitBrowserProfileLease({
      hasActiveLease: existing !== undefined,
      leaseExpiresAtMs: existing?.expiresAtMs ?? 0,
      nowMs,
      sameHolder: existing?.holderId === holderId,
      requestedTtlMs: ttlMs
    })

    if (decision === "reject_bad_ttl") {
      return yield* Effect.fail(
        new ActionInvokeError({
          status: 400,
          code: "invalid_lease_ttl",
          message: "Profile lease 'ttl_ms' must be an integer between 5000 and 900000 ms."
        })
      )
    }
    if (decision === "reject_profile_in_use") {
      return yield* Effect.fail(
        new ActionInvokeError({
          status: 409,
          code: "profile_in_use",
          message: `Browser profile '${sessionId}' is currently leased by another active writer until ${existing!.expiresAtMs}.`
        })
      )
    }

    const nextDoc: StoredBrowserProfileLeaseDoc =
      decision === "renew_holder" && existing
        ? {
            ...existing,
            expiresAtMs: nowMs + ttlMs,
            updatedAtMs: nowMs
          }
        : {
            leaseId: `blease_${randomBytes(8).toString("hex")}`,
            sessionId,
            scope,
            scopeId,
            holderId,
            expiresAtMs: nowMs + ttlMs,
            createdAtMs: nowMs,
            updatedAtMs: nowMs
          }

    profileLeases.set(k, nextDoc)
    return {
      lease_id: nextDoc.leaseId,
      session_id: sessionId,
      holder_id: holderId,
      renewed: decision === "renew_holder",
      expires_at_ms: nextDoc.expiresAtMs
    }
  })

  const releaseLeaseAction = Effect.fn("WorkspaceBrowserService.release_lease")(function*({
    input,
    scope,
    scopeId
  }: Parameters<RegisteredActionHandlerSpec["invoke"]>[0]) {
    const sessionId = typeof input["session_id"] === "string" ? input["session_id"].trim() : ""
    const leaseId = typeof input["lease_id"] === "string" ? input["lease_id"].trim() : ""
    if (!sessionId || !leaseId) {
      return yield* Effect.fail(
        new ActionInvokeError({
          status: 400,
          code: "invalid_input",
          message: "'session_id' and 'lease_id' are required."
        })
      )
    }
    const k = leaseKey(scope, scopeId, sessionId)
    const existing = profileLeases.get(k)
    if (!existing || existing.leaseId !== leaseId) {
      return yield* Effect.fail(
        new ActionInvokeError({
          status: 409,
          code: "lease_mismatch",
          message: `Provided lease_id '${leaseId}' does not match active lease on '${sessionId}'.`
        })
      )
    }
    profileLeases.delete(k)
    return {
      released: true,
      session_id: sessionId,
      lease_id: leaseId
    }
  })

  const executeStepBatchInternal = (params: {
    readonly accountId: string
    readonly scope: ActionScopeKind
    readonly scopeId: string
    readonly sessionId: string
    readonly rawSteps: ReadonlyArray<BrowserBatchStepSpec>
    readonly providedLeaseId?: string | undefined
    readonly holderId: string
    readonly nowMs: number
    readonly snapshotOverride?:
      | {
          readonly currentOrigin: string
          readonly elements: ReadonlyArray<StoredBrowserSnapshotElement>
        }
      | undefined
  }) =>
    Effect.gen(function*() {
      const { accountId, scope, scopeId, sessionId, rawSteps, providedLeaseId, holderId, nowMs } =
        params

      if (rawSteps.length < 1 || rawSteps.length > BROWSER_MAX_BATCH_STEPS) {
        return yield* Effect.fail(
          new ActionInvokeError({
            status: 400,
            code: "invalid_batch_bounds",
            message: `Browser batch must contain between 1 and ${BROWSER_MAX_BATCH_STEPS} steps.`
          })
        )
      }

      const session = yield* browserVault
        .getSession(accountId, sessionId)
        .pipe(Effect.mapError(mapVaultError))
      if (!session) {
        return yield* Effect.fail(
          new ActionInvokeError({
            status: 404,
            code: "resource_not_found",
            message: `Browser session '${sessionId}' not found.`
          })
        )
      }
      if (session.status !== "active") {
        return yield* Effect.fail(
          new ActionInvokeError({
            status: 409,
            code: "session_not_active",
            message: `Browser session '${sessionId}' is '${session.status}'; complete sign-in before executing batches.`
          })
        )
      }

      // Single-writer profile lease enforcement!
      const k = leaseKey(scope, scopeId, sessionId)
      const activeLease = getActiveLeaseSync(scope, scopeId, sessionId, nowMs)
      let ephemeralLeaseId: string | null = null

      if (activeLease) {
        if (providedLeaseId) {
          if (activeLease.leaseId !== providedLeaseId) {
            return yield* Effect.fail(
              new ActionInvokeError({
                status: 409,
                code: "profile_in_use",
                message: `Browser profile '${sessionId}' is leased by another writer.`
              })
            )
          }
        } else if (activeLease.holderId !== holderId) {
          return yield* Effect.fail(
            new ActionInvokeError({
              status: 409,
              code: "profile_in_use",
              message: `Browser profile '${sessionId}' is leased by '${activeLease.holderId}'; pass valid lease_id or wait for release.`
            })
          )
        }
      } else {
        // Auto-acquire ephemeral single-batch lease and release in cleanup
        ephemeralLeaseId = `blease_eph_${randomBytes(6).toString("hex")}`
        profileLeases.set(k, {
          leaseId: ephemeralLeaseId,
          sessionId,
          scope,
          scopeId,
          holderId,
          expiresAtMs: nowMs + 30_000,
          createdAtMs: nowMs,
          updatedAtMs: nowMs
        })
      }

      const cleanupEphemeral = () => {
        if (ephemeralLeaseId) {
          const cur = profileLeases.get(k)
          if (cur?.leaseId === ephemeralLeaseId) {
            profileLeases.delete(k)
          }
        }
      }

      const grantedOrigins = session.grantedOrigins ?? [session.origin]
      const canUseLiveCdp =
        cdpRunner !== undefined &&
        params.snapshotOverride === undefined &&
        !domFixtures.has(sessionId) &&
        (yield* cdpRunner.isAvailable())

      const runStepLoop = (liveSession?: {
        readonly executeStep: (p: {
          readonly index: number
          readonly step: BrowserBatchStepSpec
          readonly expectedOrigin: string
          readonly grantedOrigins: ReadonlyArray<string>
          readonly risk: "read" | "write"
        }) => Effect.Effect<{
          readonly completedStep: Record<string, unknown>
          readonly extractedRow?: Record<string, unknown> | undefined
          readonly snapshot?: {
            readonly currentOrigin: string
            readonly elements: ReadonlyArray<StoredBrowserSnapshotElement>
          } | undefined
        }, ActionInvokeError>
      }) =>
        Effect.gen(function*() {
          let domState: {
            readonly currentOrigin: string
            readonly elements: ReadonlyArray<StoredBrowserSnapshotElement>
          } =
            params.snapshotOverride ??
            (liveSession
              ? { currentOrigin: session.origin.toLowerCase(), elements: [] }
              : getOrDefaultElements(sessionId, session.origin))
          const elemByRef = new Map(domState.elements.map((e) => [e.ref, e]))

          const completedSteps: Array<Record<string, unknown>> = []
          const extractedRows: Array<Record<string, unknown>> = []

          for (let i = 0; i < rawSteps.length; i += 1) {
            const step = rawSteps[i]!
            const needsTarget = stepRequiresElementTarget(step.op)
            const hasValidRef = step.ref !== undefined && isValidBrowserElementRef(step.ref)
            const selectorLen = (step.selector ?? "").length
            const isPwd = isPasswordFieldStep(step)

            if (step.op === "navigate") {
              if (!step.url) {
                return yield* Effect.fail(
                  new ActionInvokeError({
                    status: 400,
                    code: "invalid_input",
                    message: `Navigate step ${i} requires 'url'.`
                  })
                )
              }
              const urlCheck = validateExternalBrowserUrl(step.url, grantedOrigins, urlPolicyOpts)
              if (!urlCheck.ok) {
                return yield* Effect.fail(
                  new ActionInvokeError({
                    status: urlCheck.status,
                    code: urlCheck.code,
                    message: urlCheck.error
                  })
                )
              }
            }

            const vaultKind = mapBatchVerbToVaultActionKind(step.op)
            const riskClass = classifyBrowserActionRisk({
              kind: vaultKind,
              sessionOrigin: session.origin,
              ...(step.url ? { targetUrl: step.url } : {}),
              ...(step.selector ? { selector: step.selector } : {}),
              ...(step.label ? { label: step.label } : {}),
              ...(step.field_type ? { fieldType: step.field_type } : {})
            })

            // Preliminary #authority check before hitting vault approval token consumption
            const preAdmit = admitBrowserBatchStep({
              batchLen: rawSteps.length,
              stepNeedsTarget: needsTarget,
              hasValidElemRef: hasValidRef,
              selectorLen,
              isPasswordField: isPwd,
              isWriteRisk: riskClass.risk === "write",
              hasStepApproval: Boolean(step.approval_token)
            })

            if (preAdmit === "reject_password") {
              return yield* Effect.fail(
                new ActionInvokeError({
                  status: 422,
                  code: "password_field_rejected",
                  message: `Step ${i} targets a password field; zero-password policy forbids automated password capture or entry.`
                })
              )
            }
            if (preAdmit === "reject_bad_target") {
              return yield* Effect.fail(
                new ActionInvokeError({
                  status: 400,
                  code: "invalid_element_target",
                  message: `Step ${i} ('${step.op}') requires a valid eN ref (e.g. 'e1') or 1..512 char CSS selector.`
                })
              )
            }

            // Evaluate through BrowserSessionVault (mints ApprovalCard on unapproved write, or verifies single-use approval_token!)
            const evaluated = yield* browserVault
              .evaluateAction(accountId, sessionId, {
                kind: vaultKind,
                sessionOrigin: session.origin,
                ...(step.url ? { targetUrl: step.url } : {}),
                ...(step.selector ? { selector: step.selector } : {}),
                ...(step.label ? { label: step.label } : {}),
                ...(step.field_type ? { fieldType: step.field_type } : {}),
                ...(step.approval_token ? { approvalToken: step.approval_token } : {})
              })
              .pipe(Effect.mapError(mapVaultError))

            if (evaluated.status === "approval_required") {
              pendingBrowserApprovals.set(evaluated.approvalId, {
                approvalId: evaluated.approvalId,
                scope,
                scopeId,
                accountId,
                sessionId,
                holderId,
                pausedAtIndex: i,
                remainingSteps: rawSteps.slice(i),
                approvalCard: evaluated.approvalCard as unknown as Record<string, unknown>,
                createdAtMs: Date.now()
              })
              return {
                status: "approval_required" as const,
                session_id: sessionId,
                paused_at_index: i,
                completed_steps: completedSteps,
                extracted_rows: extractedRows,
                approval_id: evaluated.approvalId,
                approval_card: evaluated.approvalCard
              }
            }

            if (liveSession) {
              const stepOutcome = yield* liveSession.executeStep({
                index: i,
                step,
                expectedOrigin: session.origin,
                grantedOrigins,
                risk: evaluated.risk
              })
              completedSteps.push(stepOutcome.completedStep)
              if (stepOutcome.extractedRow) {
                extractedRows.push(stepOutcome.extractedRow)
              }
              if (stepOutcome.snapshot) {
                domState = stepOutcome.snapshot
                elemByRef.clear()
                for (const el of domState.elements) elemByRef.set(el.ref, el)
              }
              continue
            }

            const targetElem = step.ref ? elemByRef.get(step.ref) : undefined
            if (step.op === "snapshot") {
              completedSteps.push({
                index: i,
                op: "snapshot",
                origin: domState.currentOrigin,
                elements: domState.elements
              })
            } else if (step.op === "extract_text") {
              const textVal =
                targetElem?.text ?? targetElem?.label ?? `extracted:${step.ref ?? step.selector ?? ""}`
              const row = {
                ref: step.ref ?? null,
                selector: step.selector ?? null,
                label: targetElem?.label ?? step.label ?? null,
                text: textVal
              }
              extractedRows.push(row)
              completedSteps.push({
                index: i,
                op: "extract_text",
                extracted: row
              })
            } else {
              completedSteps.push({
                index: i,
                op: step.op,
                ...(step.url ? { url: step.url } : {}),
                ...(step.ref ? { ref: step.ref } : {}),
                ...(step.selector ? { selector: step.selector } : {}),
                risk: evaluated.risk
              })
            }
          }

          return {
            status: "completed" as const,
            session_id: sessionId,
            paused_at_index: null,
            completed_steps: completedSteps,
            extracted_rows: extractedRows,
            dom_state: domState
          }
        })

      if (canUseLiveCdp && cdpRunner) {
        const restored = yield* browserVault
          .restoreSnapshotForOrigin(accountId, sessionId, session.origin)
          .pipe(
            Effect.mapError(mapVaultError),
            Effect.ensuring(Effect.sync(cleanupEphemeral))
          )
        return yield* cdpRunner
          .withIsolatedSession((liveSession) =>
            Effect.gen(function*() {
              const cookieRes = yield* liveSession.injectHostOnlyCookies(
                session.origin,
                restored.snapshot.cookies
              )
              const batchOut = yield* runStepLoop(liveSession)
              return {
                ...batchOut,
                execution_mode: "live_cdp" as const,
                injected_cookies: cookieRes.injectedCount,
                rejected_cookies: cookieRes.rejectedCount
              }
            })
          )
          .pipe(Effect.ensuring(Effect.sync(cleanupEphemeral)))
      }

      return yield* runStepLoop().pipe(Effect.ensuring(Effect.sync(cleanupEphemeral)))
    })

  const batchAction = Effect.fn("WorkspaceBrowserService.batch")(function*({
    caller,
    input,
    scope,
    scopeId
  }: Parameters<RegisteredActionHandlerSpec["invoke"]>[0]) {
    const sessionId = typeof input["session_id"] === "string" ? input["session_id"].trim() : ""
    if (!sessionId) {
      return yield* Effect.fail(
        new ActionInvokeError({
          status: 400,
          code: "invalid_input",
          message: "'session_id' is required."
        })
      )
    }
    const rawArr = Array.isArray(input["steps"]) ? input["steps"] : []
    if (rawArr.length < 1 || rawArr.length > BROWSER_MAX_BATCH_STEPS) {
      return yield* Effect.fail(
        new ActionInvokeError({
          status: 400,
          code: "invalid_batch_bounds",
          message: `Browser batch must contain between 1 and ${BROWSER_MAX_BATCH_STEPS} steps.`
        })
      )
    }
    const parsedSteps: Array<BrowserBatchStepSpec> = []
    for (let i = 0; i < rawArr.length; i += 1) {
      const parsed = parseStepSpec(rawArr[i], i)
      if (parsed instanceof ActionInvokeError) {
        return yield* Effect.fail(parsed)
      }
      parsedSteps.push(parsed)
    }

    const holderId =
      typeof input["holder_id"] === "string" && input["holder_id"].trim().length > 0
        ? `${caller.accountId}:${input["holder_id"].trim()}`
        : caller.accountId
    const providedLeaseId =
      typeof input["lease_id"] === "string" && input["lease_id"].trim().length > 0
        ? input["lease_id"].trim()
        : undefined
    const nowMs =
      typeof input["now_ms"] === "number" && Number.isFinite(input["now_ms"])
        ? Math.trunc(input["now_ms"])
        : Date.now()

    return yield* executeStepBatchInternal({
      accountId: caller.accountId,
      scope,
      scopeId,
      sessionId,
      rawSteps: parsedSteps,
      providedLeaseId,
      holderId,
      nowMs
    })
  })

  const recordRecipeAction = Effect.fn("WorkspaceBrowserService.record_recipe")(function*({
    caller,
    input,
    scope,
    scopeId
  }: Parameters<RegisteredActionHandlerSpec["invoke"]>[0]) {
    const recipeSlug =
      typeof input["recipe_slug"] === "string" ? input["recipe_slug"].trim() : ""
    if (!RECIPE_SLUG_RE.test(recipeSlug)) {
      return yield* Effect.fail(
        new ActionInvokeError({
          status: 400,
          code: "invalid_input",
          message: "'recipe_slug' must match ^[a-z0-9][a-z0-9-]{1,62}$."
        })
      )
    }
    const rawOrigin = typeof input["origin"] === "string" ? input["origin"].trim() : ""
    const normOrigin = normalizeExternalBrowserOrigin(rawOrigin, urlPolicyOpts)
    if (!normOrigin.ok) {
      return yield* Effect.fail(
        new ActionInvokeError({
          status: normOrigin.status,
          code: normOrigin.code,
          message: normOrigin.error
        })
      )
    }

    const rawArr = Array.isArray(input["steps"]) ? input["steps"] : []
    if (rawArr.length < 1 || rawArr.length > BROWSER_MAX_BATCH_STEPS) {
      return yield* Effect.fail(
        new ActionInvokeError({
          status: 400,
          code: "invalid_batch_bounds",
          message: `Recipe must contain between 1 and ${BROWSER_MAX_BATCH_STEPS} steps.`
        })
      )
    }
    const parsedSteps: Array<BrowserBatchStepSpec> = []
    for (let i = 0; i < rawArr.length; i += 1) {
      const parsed = parseStepSpec(rawArr[i], i)
      if (parsed instanceof ActionInvokeError) {
        return yield* Effect.fail(parsed)
      }
      if (isPasswordFieldStep(parsed)) {
        return yield* Effect.fail(
          new ActionInvokeError({
            status: 422,
            code: "password_field_rejected",
            message: `Recipe step ${i} targets a password field and cannot be recorded.`
          })
        )
      }
      if (
        stepRequiresElementTarget(parsed.op) &&
        !(parsed.ref && isValidBrowserElementRef(parsed.ref)) &&
        ((parsed.selector ?? "").length < 1 || (parsed.selector ?? "").length > 512)
      ) {
        return yield* Effect.fail(
          new ActionInvokeError({
            status: 400,
            code: "invalid_element_target",
            message: `Recipe step ${i} requires a valid eN ref or 1..512 char selector.`
          })
        )
      }
      parsedSteps.push(parsed)
    }

    const rawLandmarks = Array.isArray(input["expected_landmarks"])
      ? input["expected_landmarks"]
      : []
    const expectedLandmarks: Array<BrowserLandmarkExpectation> = []
    for (const lm of rawLandmarks) {
      if (typeof lm === "object" && lm !== null) {
        const rec = lm as Record<string, unknown>
        const label = typeof rec["label"] === "string" ? rec["label"].trim() : ""
        if (label) {
          expectedLandmarks.push({
            label,
            ...(typeof rec["role"] === "string" ? { role: rec["role"].trim() } : {}),
            ...(typeof rec["ref"] === "string" ? { ref: rec["ref"].trim() } : {})
          })
        }
      }
    }

    const minExtractedRows =
      typeof input["min_extracted_rows"] === "number" &&
      Number.isFinite(input["min_extracted_rows"])
        ? Math.max(0, Math.trunc(input["min_extracted_rows"]))
        : 0
    const emitDriftEvent = input["emit_drift_event"] !== false
    const sessionId =
      typeof input["session_id"] === "string" && input["session_id"].trim().length > 0
        ? input["session_id"].trim()
        : null
    const nowMs = Date.now()

    const doc: StoredBrowserRecipeDoc = {
      recipeSlug,
      scope,
      scopeId,
      ownerAccountId: caller.accountId,
      sessionId,
      origin: normOrigin.origin,
      steps: parsedSteps,
      expectedLandmarks,
      minExtractedRows,
      emitDriftEvent,
      createdAtMs: nowMs,
      updatedAtMs: nowMs
    }
    recipes.set(recipeKey(scope, scopeId, recipeSlug), doc)

    actionInvoke.registerWorkspaceResourceForListing({
      id: doc.recipeSlug,
      resourceType: "browser_recipe",
      scope,
      scopeId,
      displayName: doc.recipeSlug,
      visibility: "workspace",
      ownerAccountId: caller.accountId,
      configuration: {
        origin: doc.origin,
        step_count: doc.steps.length,
        landmark_count: doc.expectedLandmarks.length
      },
      createdAtMs: nowMs
    })

    if (emitDriftEvent) {
      yield* actionInvoke
        .invoke({
          caller,
          request: {
            action: "openagents.event.create",
            scope,
            scope_id: scopeId,
            input: {
              event_type: "browser.dom_drift",
              description: "Emitted when a recorded zero-LLM browser recipe encounters DOM landmark drift."
            },
            options: { version: 1 }
          }
        })
        .pipe(Effect.ignore)
    }

    return {
      recipe: {
        recipe_slug: doc.recipeSlug,
        origin: doc.origin,
        session_id: doc.sessionId,
        step_count: doc.steps.length,
        landmark_count: doc.expectedLandmarks.length,
        min_extracted_rows: doc.minExtractedRows,
        emit_drift_event: doc.emitDriftEvent
      }
    }
  })

  const replayRecipeAction = Effect.fn("WorkspaceBrowserService.replay_recipe")(function*({
    caller,
    input,
    scope,
    scopeId
  }: Parameters<RegisteredActionHandlerSpec["invoke"]>[0]) {
    const recipeSlug =
      typeof input["recipe_slug"] === "string" ? input["recipe_slug"].trim() : ""
    const recipe = recipes.get(recipeKey(scope, scopeId, recipeSlug))
    if (!recipe) {
      return yield* Effect.fail(
        new ActionInvokeError({
          status: 404,
          code: "resource_not_found",
          message: `Browser recipe '${recipeSlug}' not found.`
        })
      )
    }

    const sessionId =
      typeof input["session_id"] === "string" && input["session_id"].trim().length > 0
        ? input["session_id"].trim()
        : (recipe.sessionId ?? "")
    if (!sessionId) {
      return yield* Effect.fail(
        new ActionInvokeError({
          status: 400,
          code: "invalid_input",
          message: "Replay requires 'session_id' (either in input or bound on the recorded recipe)."
        })
      )
    }

    // Optional inline observed_snapshot override for deterministic replay/drift testing
    let snapshotOverride:
      | {
          readonly currentOrigin: string
          readonly elements: ReadonlyArray<StoredBrowserSnapshotElement>
        }
      | undefined
    if (typeof input["observed_snapshot"] === "object" && input["observed_snapshot"] !== null) {
      const obs = input["observed_snapshot"] as Record<string, unknown>
      const curOrigin =
        typeof obs["origin"] === "string" ? obs["origin"].trim().toLowerCase() : recipe.origin
      const rawEls = Array.isArray(obs["elements"]) ? obs["elements"] : []
      const els: Array<StoredBrowserSnapshotElement> = []
      for (const item of rawEls) {
        if (typeof item === "object" && item !== null) {
          const r = item as Record<string, unknown>
          if (
            typeof r["ref"] === "string" &&
            typeof r["role"] === "string" &&
            typeof r["label"] === "string"
          ) {
            els.push({
              ref: r["ref"],
              role: r["role"],
              label: r["label"],
              ...(typeof r["text"] === "string" ? { text: r["text"] } : {})
            })
          }
        }
      }
      snapshotOverride = { currentOrigin: curOrigin, elements: els }
    }

    const providedLeaseId =
      typeof input["lease_id"] === "string" && input["lease_id"].trim().length > 0
        ? input["lease_id"].trim()
        : undefined
    const holderId =
      typeof input["holder_id"] === "string" && input["holder_id"].trim().length > 0
        ? `${caller.accountId}:${input["holder_id"].trim()}`
        : caller.accountId

    const emitDomDriftAndFail = (details: {
      readonly matchedLandmarks: number
      readonly actualExtractedRows: number
      readonly reason: string
    }) =>
      Effect.gen(function*() {
        if (recipe.emitDriftEvent) {
          yield* actionInvoke
            .invoke({
              caller,
              request: {
                action: "openagents.event.dispatch",
                scope,
                scope_id: scopeId,
                input: {
                  event_type: "browser.dom_drift",
                  data: {
                    recipe_slug: recipeSlug,
                    session_id: sessionId,
                    origin: recipe.origin,
                    required_landmarks: recipe.expectedLandmarks.length,
                    matched_landmarks: details.matchedLandmarks,
                    min_extracted_rows: recipe.minExtractedRows,
                    actual_extracted_rows: details.actualExtractedRows,
                    reason: details.reason
                  }
                },
                options: { version: 1 }
              }
            })
            .pipe(Effect.ignore)
        }
        return yield* Effect.fail(
          new ActionInvokeError({
            status: 422,
            code: "dom_drift_detected",
            message: details.reason
          })
        )
      })

    const batchRes = yield* executeStepBatchInternal({
      accountId: caller.accountId,
      scope,
      scopeId,
      sessionId,
      rawSteps: recipe.steps,
      providedLeaseId,
      holderId,
      nowMs: Date.now(),
      snapshotOverride
    }).pipe(
      Effect.catch((err) =>
        err.code === "invalid_element_target" || err.code === "element_not_found"
          ? emitDomDriftAndFail({
              matchedLandmarks: 0,
              actualExtractedRows: 0,
              reason: `DOM drift detected during recipe '${recipeSlug}' replay: ${err.message}`
            })
          : Effect.fail(err)
      )
    )

    if (batchRes.status === "approval_required") {
      return {
        ...batchRes,
        recipe_slug: recipeSlug,
        llm_calls: 0,
        llm_usd_micros: 0
      }
    }

    const domState = batchRes.dom_state
    const originMatches = domState.currentOrigin.toLowerCase() === recipe.origin.toLowerCase()
    let matchedLandmarks = 0
    for (const expected of recipe.expectedLandmarks) {
      const hit = domState.elements.some((el) => {
        if (expected.ref && el.ref !== expected.ref) return false
        if (expected.role && el.role.toLowerCase() !== expected.role.toLowerCase()) return false
        return el.label.toLowerCase().includes(expected.label.toLowerCase())
      })
      if (hit) matchedLandmarks += 1
    }

    const driftDecision = verifyBrowserReplayDrift({
      originMatches,
      requiredLandmarks: recipe.expectedLandmarks.length,
      matchedLandmarks,
      minExtractedRows: recipe.minExtractedRows,
      actualExtractedRows: batchRes.extracted_rows.length
    })

    if (driftDecision === "origin_redirect_blocked") {
      return yield* Effect.fail(
        new ActionInvokeError({
          status: 403,
          code: "origin_redirect_blocked",
          message: `Recipe '${recipeSlug}' expected origin '${recipe.origin}', but page redirected to '${domState.currentOrigin}'.`
        })
      )
    }

    if (driftDecision === "dom_drift_detected") {
      if (recipe.emitDriftEvent) {
        yield* actionInvoke
          .invoke({
            caller,
            request: {
              action: "openagents.event.dispatch",
              scope,
              scope_id: scopeId,
              input: {
                event_type: "browser.dom_drift",
                data: {
                  recipe_slug: recipeSlug,
                  session_id: sessionId,
                  origin: recipe.origin,
                  required_landmarks: recipe.expectedLandmarks.length,
                  matched_landmarks: matchedLandmarks,
                  min_extracted_rows: recipe.minExtractedRows,
                  actual_extracted_rows: batchRes.extracted_rows.length
                }
              },
              options: { version: 1 }
            }
          })
          .pipe(Effect.ignore)
      }

      return yield* Effect.fail(
        new ActionInvokeError({
          status: 422,
          code: "dom_drift_detected",
          message: `DOM drift detected in recipe '${recipeSlug}' (matched ${matchedLandmarks}/${recipe.expectedLandmarks.length} landmarks, ${batchRes.extracted_rows.length}/${recipe.minExtractedRows} rows).`
        })
      )
    }

    return {
      status: "replay_ok",
      ...("execution_mode" in batchRes ? { execution_mode: batchRes.execution_mode } : {}),
      recipe_slug: recipeSlug,
      session_id: sessionId,
      origin: recipe.origin,
      llm_calls: 0,
      llm_usd_micros: 0,
      matched_landmarks: matchedLandmarks,
      completed_steps: batchRes.completed_steps,
      extracted_rows: batchRes.extracted_rows
    }
  })

  const specs: ReadonlyArray<RegisteredActionHandlerSpec> = [
    {
      name: "openagents.browser.open_signin",
      version: 1,
      description:
        "Open a zero-password authenticated cloud/desktop BrowserSignInCard for an external HTTPS origin.",
      effect: "manage",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["url"]),
      invoke: openSignInAction
    },
    {
      name: "openagents.browser.sessions_list",
      version: 1,
      description:
        "List non-secret authenticated browser session metadata (zero cookies, passwords, or ciphertexts).",
      effect: "view",
      idempotency: "no_side_effects",
      inputSchema: objSchema(),
      invoke: sessionsListAction
    },
    {
      name: "openagents.browser.revoke_session",
      version: 1,
      description:
        "Permanently revoke an authenticated browser session, wiping encrypted cookies and active profile leases.",
      effect: "manage",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["session_id"]),
      invoke: revokeSessionAction
    },
    {
      name: "openagents.browser.acquire_lease",
      version: 1,
      description:
        "Acquire or renew a single-writer profile lease (5,000..900,000 ms) on a browser session (`409 profile_in_use` on conflict).",
      effect: "use",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["session_id"]),
      invoke: acquireLeaseAction
    },
    {
      name: "openagents.browser.release_lease",
      version: 1,
      description: "Release an active single-writer browser profile lease.",
      effect: "use",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["session_id", "lease_id"]),
      invoke: releaseLeaseAction
    },
    {
      name: "openagents.browser.batch",
      version: 1,
      description:
        "Execute 1..50 ordered browser steps over eN snapshot refs under single-writer lease fencing, halting before unapproved writes.",
      effect: "use",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["session_id", "steps"]),
      invoke: batchAction
    },
    {
      name: "openagents.browser.record_recipe",
      version: 1,
      description:
        "Persist a deterministic browser step sequence and DOM landmark invariants for $0.00 zero-LLM scheduled replay.",
      effect: "write",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["recipe_slug", "origin", "steps"]),
      invoke: recordRecipeAction
    },
    {
      name: "openagents.browser.replay_recipe",
      version: 1,
      description:
        "Execute a stored browser recipe at zero LLM token cost, returning 422 dom_drift_detected and emitting browser.dom_drift on DOM drift.",
      effect: "use",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["recipe_slug"]),
      invoke: replayRecipeAction
    },
    {
      name: "openagents.browser.list_recipes",
      version: 1,
      description:
        "List recorded zero-LLM browser recipes and active single-writer profile lease status in a workspace scope.",
      effect: "view",
      idempotency: "no_side_effects",
      inputSchema: objSchema(),
      invoke: Effect.fn("WorkspaceBrowserService.list_recipes")(function*({ scope, scopeId }) {
        const nowMs = Date.now()
        const items = Array.from(recipes.values())
          .filter((r) => r.scope === scope && r.scopeId === scopeId)
          .map((r) => {
            const lease = r.sessionId
              ? getActiveLeaseSync(scope, scopeId, r.sessionId, nowMs)
              : undefined
            return {
              recipe_slug: r.recipeSlug,
              origin: r.origin,
              session_id: r.sessionId,
              step_count: r.steps.length,
              landmark_count: r.expectedLandmarks.length,
              min_extracted_rows: r.minExtractedRows,
              emit_drift_event: r.emitDriftEvent,
              active_lease: lease
                ? {
                    lease_id: lease.leaseId,
                    holder_id: lease.holderId,
                    expires_at_ms: lease.expiresAtMs
                  }
                : null,
              updated_at_ms: r.updatedAtMs
            }
          })
        return { recipes: items, count: items.length }
      })
    },
    {
      name: "openagents.browser.pending_approvals",
      version: 1,
      description:
        "List paused browser batch ApprovalCards awaiting human approval in the current scope.",
      effect: "view",
      idempotency: "no_side_effects",
      inputSchema: objSchema(),
      invoke: Effect.fn("WorkspaceBrowserService.pending_approvals")(function*({
        caller,
        scope,
        scopeId
      }: Parameters<RegisteredActionHandlerSpec["invoke"]>[0]) {
        const items = Array.from(pendingBrowserApprovals.values())
          .filter(
            (item) =>
              item.scope === scope &&
              item.scopeId === scopeId &&
              item.accountId === caller.accountId
          )
          .sort((a, b) => b.createdAtMs - a.createdAtMs)
          .map((item) => ({
            approval_id: item.approvalId,
            session_id: item.sessionId,
            paused_at_index: item.pausedAtIndex,
            remaining_step_count: item.remainingSteps.length,
            approval_card: item.approvalCard,
            created_at_ms: item.createdAtMs
          }))
        return { approvals: items, count: items.length }
      })
    },
    {
      name: "openagents.browser.resolve_approval",
      version: 1,
      description:
        "Approve or deny a paused browser ApprovalCard and optionally auto-resume the paused browser.batch with the minted single-use approval_token.",
      effect: "use",
      idempotency: "non_idempotent",
      inputSchema: objSchema(["approval_id", "decision"]),
      invoke: Effect.fn("WorkspaceBrowserService.resolve_approval")(function*({
        caller,
        input,
        scope,
        scopeId
      }: Parameters<RegisteredActionHandlerSpec["invoke"]>[0]) {
        const approvalId =
          typeof input["approval_id"] === "string" ? input["approval_id"].trim() : ""
        const decision = input["decision"]
        if (decision !== "approve" && decision !== "deny") {
          return yield* Effect.fail(
            new ActionInvokeError({
              status: 400,
              code: "invalid_input",
              message: "'decision' must be 'approve' or 'deny'."
            })
          )
        }
        const entry = pendingBrowserApprovals.get(approvalId)
        if (
          !entry ||
          entry.scope !== scope ||
          entry.scopeId !== scopeId ||
          entry.accountId !== caller.accountId
        ) {
          return yield* Effect.fail(
            new ActionInvokeError({
              status: 404,
              code: "resource_not_found",
              message: `Pending browser approval '${approvalId}' not found.`
            })
          )
        }
        pendingBrowserApprovals.delete(approvalId)
        if (decision === "deny") {
          return {
            approval_id: approvalId,
            session_id: entry.sessionId,
            decision: "denied" as const,
            resumed: false
          }
        }
        const minted = yield* browserVault
          .approvePendingAction(caller.accountId, entry.sessionId, approvalId)
          .pipe(Effect.mapError(mapVaultError))
        const autoResume = input["auto_resume"] !== false
        if (!autoResume || entry.remainingSteps.length === 0) {
          return {
            approval_id: approvalId,
            session_id: entry.sessionId,
            decision: "approved" as const,
            approval_token: minted.approvalToken,
            resumed: false
          }
        }
        const stepsWithToken = entry.remainingSteps.map((s, idx) =>
          idx === 0 ? { ...s, approval_token: minted.approvalToken } : s
        )
        const resumed = yield* actionInvoke.invoke({
          caller,
          request: {
            action: "openagents.browser.batch",
            scope,
            scope_id: scopeId,
            input: {
              session_id: entry.sessionId,
              holder_id: entry.holderId,
              steps: stepsWithToken
            },
            options: { version: 1 }
          }
        })
        return {
          approval_id: approvalId,
          session_id: entry.sessionId,
          decision: "approved" as const,
          resumed: true,
          batch_result: resumed.result
        }
      })
    }
  ]

  actionInvoke.registerActions(specs)

  return {
    seedSessionDomSnapshotForTest,
    getActiveLeaseSync
  }
}

export class WorkspaceBrowserService extends Context.Service<
  WorkspaceBrowserService,
  WorkspaceBrowserServiceApi
>()("openagents/server/WorkspaceBrowserService") {
  static readonly makeMemory = makeWorkspaceBrowserServiceImpl

  static readonly layerFromEnv = Layer.effect(
    WorkspaceBrowserService,
    Effect.gen(function*() {
      const actionInvoke = yield* ActionInvokeService
      const browserVault = yield* BrowserSessionVault
      const cdpRunnerOpt = yield* Effect.serviceOption(WorkspaceBrowserCdpRunner)
      return makeWorkspaceBrowserServiceImpl({
        actionInvoke,
        browserVault,
        cdpRunner: Option.getOrUndefined(cdpRunnerOpt)
      })
    })
  )
}
