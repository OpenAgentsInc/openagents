import { Effect } from "effect"
import type {
  SwitchProviderRequest,
  SwitchRuntimeRequest
} from "@openagentsinc/shared/api.ts"
import {
  defaultCapabilitiesForRuntimeKind,
  type AgentRuntimeCapabilities,
  type AgentRuntimeKind
} from "@openagentsinc/shared/agent-runtimes.ts"
import { makeTurnId } from "@openagentsinc/shared/cloud-wire.ts"
import {
  buildPortableHandoff,
  buildPortableHandoffFromMessages,
  encodeHandoffCloudEvent,
  extractRemotePrHandoffTarget,
  resolveConfiguredHandoffTokenCap,
  type ContextHandoffRecord
} from "@openagentsinc/shared/context-handoff.ts"
import {
  DEFAULT_PROVIDER_MODELS,
  defaultHarnessForProvider,
  MANAGED_PROVIDER_ACCOUNT_ID,
  providerDisplayName
} from "@openagentsinc/shared/provider-accounts.ts"
import { isProviderHarness, type ProviderHarness } from "@openagentsinc/shared/provider-adapter-core.ts"
import type { EffortLevel } from "@openagentsinc/shared/teams-projects.ts"
import type { SessionSnapshot } from "@openagentsinc/shared/wire.ts"
import { loadAllConversationEvents } from "../SessionEventStore.ts"
import {
  type RemotePrCheckoutOutcome,
  type RemotePrCheckoutRunner,
  resolveAccount,
  type SessionContext,
  type SessionHubDeps,
  SessionHubError,
  type SwitchProviderResult,
  type SwitchRuntimeResult
} from "./sessionHubTypes.ts"
import type { SessionStateManager } from "./sessionStateManager.ts"
import type { SessionTurnContextHelpers } from "./sessionTurnContext.ts"

export const createSessionProviderRuntimeSwitch = (
  deps: SessionHubDeps,
  turnCtx: SessionTurnContextHelpers,
  stateMgr: SessionStateManager
) => {
  const {
    store,
    backend,
    projectWorkspaceStore,
    providerAccountServiceOpt,
    agentRuntimeStoreOpt,
    workspaceServiceOpt,
    callbacks
  } = deps

  const switchProvider = (
    sessionId: string,
    req: SwitchProviderRequest,
    ctx?: SessionContext | undefined
  ): Effect.Effect<SwitchProviderResult, SessionHubError> =>
    Effect.gen(function*() {
      const targetModel = req.model.trim()
      if (targetModel.length === 0) {
        return yield* Effect.fail(new SessionHubError("model must be non-empty", 400))
      }
      const accountId = resolveAccount(ctx)
      const managed = yield* stateMgr.ensureManaged(accountId, sessionId, undefined, {
        createIfMissing: true
      })
      yield* stateMgr.assertSessionWriteAccess(accountId, sessionId, managed)
      if (ctx?.accountKind !== undefined) {
        managed.accountKind = ctx.accountKind
      }
      if (ctx?.callbackUrl) {
        managed.lastCallbackUrl = ctx.callbackUrl
      }

      const prevProviderAccountId =
        managed.activeProviderAccountId || MANAGED_PROVIDER_ACCOUNT_ID
      const prevProviderLabel = managed.activeProviderLabel || "OpenAgents Managed"
      const prevModel = managed.snapshot.model
      const prevHarness = managed.activeHarness

      const targetProviderAccountId =
        req.providerAccountId?.trim() || MANAGED_PROVIDER_ACCOUNT_ID

      let targetProviderKind: "anthropic" | "openai" | "google" | "openagents" = "openagents"
      let targetProviderLabel = "OpenAgents Managed"
      let resolvedContextWindow: number | undefined =
        typeof req.modelContextWindow === "number" &&
        Number.isFinite(req.modelContextWindow) &&
        req.modelContextWindow > 0
          ? Math.floor(req.modelContextWindow)
          : undefined

      if (
        providerAccountServiceOpt._tag === "Some" &&
        targetProviderAccountId !== MANAGED_PROVIDER_ACCOUNT_ID
      ) {
        const acct = yield* providerAccountServiceOpt.value
          .getAccount(accountId, targetProviderAccountId)
          .pipe(Effect.orElseSucceed(() => null))
        if (acct !== null) {
          targetProviderKind = acct.provider
          targetProviderLabel = acct.label || providerDisplayName(acct.provider)
          if (resolvedContextWindow === undefined) {
            const shortId = targetModel.includes("/")
              ? targetModel.slice(targetModel.indexOf("/") + 1)
              : targetModel
            const matchedModel = acct.availableModels.find(
              (m) => m.id === targetModel || m.id === shortId
            )
            if (matchedModel && matchedModel.contextWindow > 0) {
              resolvedContextWindow = matchedModel.contextWindow
            }
          }
        }
      }
      if (resolvedContextWindow === undefined) {
        const shortId = targetModel.includes("/")
          ? targetModel.slice(targetModel.indexOf("/") + 1)
          : targetModel
        for (const models of Object.values(DEFAULT_PROVIDER_MODELS)) {
          const match = models.find((m) => m.id === targetModel || m.id === shortId)
          if (match && match.contextWindow > 0) {
            resolvedContextWindow = match.contextWindow
            break
          }
        }
      }

      const targetHarness: ProviderHarness =
        req.harness ?? defaultHarnessForProvider(targetProviderKind)
      const currentTarget: "cloud" | "desktop" =
        managed.activeExecutionTarget ??
        managed.snapshot.executionTarget ??
        (managed.activeRoute === "connected_device" ? "desktop" : "cloud")
      const isLocalSession = backend.mode === "local_worker" || currentTarget === "desktop"

      const verifiedExec = yield* turnCtx.resolveProviderExecutionForTurn({
        accountId,
        providerAccountId: targetProviderAccountId,
        harness: targetHarness,
        target: isLocalSession ? "local" : "cloud",
        callbackUrl: ctx?.callbackUrl ?? managed.lastCallbackUrl
      })
      if (verifiedExec !== undefined) {
        targetProviderKind = verifiedExec.provider
        targetProviderLabel =
          targetProviderLabel === "OpenAgents Managed"
            ? providerDisplayName(verifiedExec.provider)
            : targetProviderLabel
      }

      if (
        req.stopActiveTurn !== false &&
        (managed.snapshot.status === "running" ||
          managed.snapshot.status === "waiting_approval") &&
        callbacks.stop !== null
      ) {
        yield* callbacks.stop(sessionId, { interrupt: true }, ctx).pipe(Effect.ignore)
      }

      const persistedEvents = yield* loadAllConversationEvents(
        store,
        managed.accountId,
        sessionId
      ).pipe(Effect.orElseSucceed(() => []))
      const tokenBudget =
        req.tokenBudget ?? resolveConfiguredHandoffTokenCap(process.env["OA_HANDOFF_TOKEN_CAP"])
      const handoffOpts = {
        sessionId,
        tokenBudget,
        ...(resolvedContextWindow !== undefined
          ? { modelContextWindow: resolvedContextWindow }
          : {}),
        ...(req.continuePrompt !== undefined && req.continuePrompt.trim().length > 0
          ? { newPromptText: req.continuePrompt.trim() }
          : {}),
        fromProvider: prevProviderLabel,
        toProvider: targetProviderLabel,
        ...(prevModel ? { fromModel: prevModel } : {}),
        toModel: targetModel,
        fromHarness: prevHarness,
        toHarness: targetHarness
      }
      const handoff =
        persistedEvents.length > 0
          ? buildPortableHandoff(persistedEvents, handoffOpts)
          : buildPortableHandoffFromMessages(managed.snapshot.messages, handoffOpts)

      const nowMs = Date.now()
      const record: ContextHandoffRecord = {
        kind: "provider_handoff",
        fromProviderAccountId: prevProviderAccountId,
        toProviderAccountId: targetProviderAccountId,
        ...(prevModel ? { fromModel: prevModel } : {}),
        toModel: targetModel,
        fromHarness: prevHarness,
        toHarness: targetHarness,
        ...(req.effort && req.effort.trim().length > 0 ? { toEffort: req.effort.trim() } : {}),
        estimatedTokens: handoff.estimatedTokens,
        tokenBudget: handoff.tokenBudget,
        omittedTurnsCount: handoff.omittedTurnsCount,
        includedTurnIds: handoff.includedTurnIds,
        wasCompacted: handoff.wasCompacted,
        retrievalHint: handoff.retrievalHint,
        createdAtMs: nowMs
      }

      const appendedHandoff = yield* store
        .appendEvent(managed.accountId, {
          conversation: sessionId,
          turn: managed.currentTurnId || makeTurnId(),
          event: encodeHandoffCloudEvent(record),
          compute: isLocalSession ? "local" : "sandbox",
          model: targetModel,
          costMsat: 0,
          sourceDevice: "control_plane",
          workspace: managed.snapshot.cwd
        })
        .pipe(Effect.orElseSucceed(() => null))
      if (appendedHandoff && appendedHandoff.eventId > managed.lastDbEventId) {
        managed.lastDbEventId = appendedHandoff.eventId
        managed.lastEventAtMs = appendedHandoff.createdAtMs
      }

      managed.activeProviderAccountId = targetProviderAccountId
      managed.activeProviderLabel = targetProviderLabel
      managed.activeHarness = targetHarness
      managed.activeProviderRateLimited = false
      managed.pendingHandoffRecall = handoff.recallPairs
      managed.pendingHandoffGitContext = null
      managed.pendingHandoffModelContextWindow = resolvedContextWindow ?? null
      managed.pendingHandoffTokenBudget = tokenBudget
      managed.forceNextRecall = true

      const cur = managed.snapshot
      const nextSnap: SessionSnapshot = {
        ...cur,
        seq: cur.seq + 1,
        model: targetModel,
        providerAccountId: targetProviderAccountId,
        providerLabel: targetProviderLabel,
        harness: targetHarness,
        lastHandoff: {
          kind: "provider_handoff",
          ...(prevModel ? { fromModel: prevModel } : {}),
          toModel: targetModel,
          toProviderAccountId: targetProviderAccountId,
          estimatedTokens: handoff.estimatedTokens,
          tokenBudget: handoff.tokenBudget,
          omittedTurnsCount: handoff.omittedTurnsCount,
          wasCompacted: handoff.wasCompacted,
          createdAtMs: nowMs
        }
      }
      stateMgr.publish(managed, nextSnap)

      if (managed.snapshot.projectId && projectWorkspaceStore._tag === "Some") {
        const validEffort: EffortLevel | undefined =
          req.effort === "low" ||
          req.effort === "medium" ||
          req.effort === "high" ||
          req.effort === "max"
            ? req.effort
            : undefined
        yield* projectWorkspaceStore.value
          .updateThreadState(managed.accountId, managed.snapshot.projectId, sessionId, {
            threadModel: targetModel,
            providerAccountId: targetProviderAccountId,
            harness: targetHarness,
            ...(validEffort !== undefined ? { threadEffort: validEffort } : {})
          })
          .pipe(Effect.ignore)
      }

      let finalSnapshot = managed.snapshot
      if (req.continuePrompt && req.continuePrompt.trim().length > 0 && callbacks.startTurn) {
        finalSnapshot = yield* callbacks.startTurn(
          sessionId,
          {
            task: req.continuePrompt.trim(),
            model: targetModel,
            providerAccountId: targetProviderAccountId,
            harness: targetHarness,
            ...(req.effort && req.effort.trim().length > 0 ? { effort: req.effort.trim() } : {}),
            ...(managed.activeExecutionTarget !== null
              ? { executionTarget: managed.activeExecutionTarget }
              : {}),
            ...(managed.activeDesktopHostId !== null
              ? { desktopHostId: managed.activeDesktopHostId }
              : {}),
            ...(managed.activeBranchName !== null
              ? { branchName: managed.activeBranchName }
              : {})
          },
          ctx
        )
      }

      return {
        ok: true as const,
        sessionId,
        handoff,
        record,
        snapshot: finalSnapshot
      }
    })

  const switchRuntime = (
    sessionId: string,
    req: SwitchRuntimeRequest,
    ctx?: SessionContext | undefined,
    opts?: {
      readonly checkoutRemotePrBranch?: RemotePrCheckoutRunner | undefined
    }
  ): Effect.Effect<SwitchRuntimeResult, SessionHubError> =>
    Effect.gen(function*() {
      const targetRuntimeId = req.targetRuntimeId.trim()
      if (targetRuntimeId.length === 0) {
        return yield* Effect.fail(new SessionHubError("targetRuntimeId must be non-empty", 400))
      }
      const accountId = resolveAccount(ctx)
      const managed = yield* stateMgr.ensureManaged(accountId, sessionId, undefined, {
        createIfMissing: true
      })
      yield* stateMgr.assertSessionWriteAccess(accountId, sessionId, managed)
      if (ctx?.accountKind !== undefined) {
        managed.accountKind = ctx.accountKind
      }
      if (ctx?.callbackUrl) {
        managed.lastCallbackUrl = ctx.callbackUrl
      }

      const targetRuntime =
        agentRuntimeStoreOpt._tag === "Some"
          ? yield* agentRuntimeStoreOpt.value
              .getRuntime(accountId, targetRuntimeId)
              .pipe(Effect.orElseSucceed(() => null))
          : null

      if (agentRuntimeStoreOpt._tag === "Some" && targetRuntime === null) {
        return yield* Effect.fail(
          new SessionHubError(`Runtime "${targetRuntimeId}" not found.`, 404)
        )
      }

      const prevRuntimeId = managed.activeRuntimeId ?? null
      const prevRuntimeLabel =
        managed.activeRuntimeLabel ?? managed.activeProviderLabel ?? "OpenAgents Managed"
      const prevRuntimeKind = managed.activeRuntimeKind ?? undefined
      const prevProviderAccountId =
        managed.activeProviderAccountId || MANAGED_PROVIDER_ACCOUNT_ID
      const prevModel = managed.snapshot.model
      const prevHarness = managed.activeHarness

      const targetRuntimeKind: AgentRuntimeKind = targetRuntime?.kind ?? "acp_local"
      const targetRuntimeLabel = targetRuntime?.displayName ?? targetRuntimeId
      const targetCapabilities: AgentRuntimeCapabilities =
        targetRuntime?.capabilities ??
        defaultCapabilitiesForRuntimeKind(
          targetRuntimeKind,
          targetRuntime?.hostScope ??
            (req.targetExecutionTarget === "desktop" ? "desktop" : "cloud")
        )

      const transportModel =
        targetRuntime &&
        (targetRuntime.transportConfig.kind === "remote_api" ||
          targetRuntime.transportConfig.kind === "remote_ws" ||
          targetRuntime.transportConfig.kind === "openai_compat" ||
          targetRuntime.transportConfig.kind === "a2a")
          ? targetRuntime.transportConfig.model
          : undefined
      const targetModel =
        req.targetModel?.trim() ||
        transportModel ||
        targetRuntime?.registryAgentId ||
        managed.snapshot.model ||
        targetRuntimeId
      const targetProviderAccountId =
        targetRuntime?.providerAccountId?.trim() || prevProviderAccountId
      const isAcpKind =
        targetRuntimeKind === "acp_registry" ||
        targetRuntimeKind === "acp_local" ||
        targetRuntimeKind === "acp_remote"
      const targetHarness: ProviderHarness = isAcpKind
        ? "acp"
        : targetRuntime?.transportConfig.kind === "native" &&
            isProviderHarness(targetRuntime.transportConfig.harness)
          ? targetRuntime.transportConfig.harness
          : targetRuntime?.transportConfig.kind === "native"
            ? defaultHarnessForProvider(targetRuntime.transportConfig.provider)
            : "oa-worker"

      const targetExecutionTarget: "cloud" | "desktop" =
        req.targetExecutionTarget ??
        (targetRuntime?.hostScope === "desktop"
          ? "desktop"
          : (managed.activeExecutionTarget ?? "cloud"))
      const targetDesktopHostId: string | null =
        targetExecutionTarget === "desktop"
          ? (req.targetDesktopHostId?.trim() ||
            targetRuntime?.desktopHostId ||
            managed.activeDesktopHostId ||
            null)
          : null
      const isLocalSession =
        backend.mode === "local_worker" || targetExecutionTarget === "desktop"

      if (
        req.stopActiveTurn !== false &&
        (managed.snapshot.status === "running" ||
          managed.snapshot.status === "waiting_approval") &&
        callbacks.stop !== null
      ) {
        yield* callbacks.stop(sessionId, { interrupt: true }, ctx).pipe(Effect.ignore)
      }

      const persistedEvents = yield* loadAllConversationEvents(
        store,
        managed.accountId,
        sessionId
      ).pipe(Effect.orElseSucceed(() => []))

      const remotePrTarget = extractRemotePrHandoffTarget(persistedEvents)
      const branchToCheckout =
        remotePrTarget?.branch ??
        (remotePrTarget?.prNumber !== null && remotePrTarget?.prNumber !== undefined
          ? `pr/${remotePrTarget.prNumber}`
          : null)
      let remotePrCheckout: RemotePrCheckoutOutcome = {
        attempted: false,
        checkedOut: false,
        prUrl: remotePrTarget?.prUrl ?? null,
        branch: branchToCheckout
      }

      const shouldCheckoutPrBranch =
        req.checkoutRemotePrBranch !== false &&
        targetCapabilities.hasWorkspaceFs &&
        remotePrTarget !== null &&
        (branchToCheckout !== null || remotePrTarget.prUrl !== null)

      if (shouldCheckoutPrBranch) {
        if (opts?.checkoutRemotePrBranch !== undefined) {
          const outcome = yield* opts.checkoutRemotePrBranch({
            sessionId,
            accountId,
            prUrl: remotePrTarget.prUrl,
            branch: branchToCheckout,
            ...(req.repoDir ? { repoDir: req.repoDir } : {}),
            targetRuntimeId
          })
          remotePrCheckout = {
            attempted: true,
            checkedOut: outcome.checkedOut,
            prUrl: remotePrTarget.prUrl,
            branch: branchToCheckout,
            ...(outcome.error !== undefined ? { error: outcome.error } : {})
          }
        } else if (workspaceServiceOpt._tag === "Some" && branchToCheckout !== null) {
          const switchRes = yield* workspaceServiceOpt.value
            .runGitAction({
              action: "switch_branch",
              branch: branchToCheckout,
              ...(req.repoDir ? { repoDir: req.repoDir } : {})
            })
            .pipe(Effect.result)
          if (switchRes._tag === "Success" && switchRes.success.ok) {
            remotePrCheckout = {
              attempted: true,
              checkedOut: true,
              prUrl: remotePrTarget.prUrl,
              branch: branchToCheckout
            }
          } else {
            const createRes = yield* workspaceServiceOpt.value
              .runGitAction({
                action: "create_branch",
                branch: branchToCheckout,
                ...(req.repoDir ? { repoDir: req.repoDir } : {})
              })
              .pipe(Effect.result)
            if (createRes._tag === "Success" && createRes.success.ok) {
              remotePrCheckout = {
                attempted: true,
                checkedOut: true,
                prUrl: remotePrTarget.prUrl,
                branch: branchToCheckout
              }
            } else {
              const errMsg =
                createRes._tag === "Failure"
                  ? createRes.failure.message
                  : createRes.success.error ||
                    (switchRes._tag === "Failure"
                      ? switchRes.failure.message
                      : switchRes.success.error || "Branch checkout failed")
              remotePrCheckout = {
                attempted: true,
                checkedOut: false,
                prUrl: remotePrTarget.prUrl,
                branch: branchToCheckout,
                error: errMsg
              }
            }
          }
        } else {
          remotePrCheckout = {
            attempted: true,
            checkedOut: false,
            prUrl: remotePrTarget.prUrl,
            branch: branchToCheckout,
            error: "No local or sandbox workspace service attached for PR branch checkout."
          }
        }
      }

      const tokenBudget =
        req.tokenCap ??
        req.tokenBudget ??
        resolveConfiguredHandoffTokenCap(process.env["OA_HANDOFF_TOKEN_CAP"])
      const handoffOpts = {
        sessionId,
        tokenBudget,
        ...(typeof req.modelContextWindow === "number" && req.modelContextWindow > 0
          ? { modelContextWindow: Math.floor(req.modelContextWindow) }
          : {}),
        ...(req.continuePrompt !== undefined && req.continuePrompt.trim().length > 0
          ? { newPromptText: req.continuePrompt.trim() }
          : {}),
        fromProvider: prevRuntimeLabel,
        toProvider: targetRuntimeLabel,
        ...(prevRuntimeId !== null ? { fromRuntimeId: prevRuntimeId } : {}),
        toRuntimeId: targetRuntimeId,
        fromRuntimeLabel: prevRuntimeLabel,
        toRuntimeLabel: targetRuntimeLabel,
        ...(prevRuntimeKind !== undefined ? { fromRuntimeKind: prevRuntimeKind } : {}),
        toRuntimeKind: targetRuntimeKind,
        ...(prevModel ? { fromModel: prevModel } : {}),
        toModel: targetModel,
        fromHarness: prevHarness,
        toHarness: targetHarness,
        ...(remotePrTarget?.prUrl ? { remotePrUrl: remotePrTarget.prUrl } : {}),
        ...(branchToCheckout ? { remotePrBranch: branchToCheckout } : {}),
        ...(branchToCheckout
          ? {
              gitState: {
                branchName: branchToCheckout
              }
            }
          : {})
      }
      const handoff =
        persistedEvents.length > 0
          ? buildPortableHandoff(persistedEvents, handoffOpts)
          : buildPortableHandoffFromMessages(managed.snapshot.messages, handoffOpts)

      const nowMs = Date.now()
      const record: ContextHandoffRecord = {
        kind: "runtime_handoff",
        fromProviderAccountId: prevProviderAccountId,
        toProviderAccountId: targetProviderAccountId,
        ...(prevRuntimeId !== null ? { fromRuntimeId: prevRuntimeId } : {}),
        toRuntimeId: targetRuntimeId,
        fromRuntimeLabel: prevRuntimeLabel,
        toRuntimeLabel: targetRuntimeLabel,
        ...(prevRuntimeKind !== undefined ? { fromRuntimeKind: prevRuntimeKind } : {}),
        toRuntimeKind: targetRuntimeKind,
        ...(prevModel ? { fromModel: prevModel } : {}),
        toModel: targetModel,
        fromHarness: prevHarness,
        toHarness: targetHarness,
        ...(req.targetEffort && req.targetEffort.trim().length > 0
          ? { toEffort: req.targetEffort.trim() }
          : {}),
        toTarget: targetExecutionTarget,
        ...(targetDesktopHostId !== null ? { toDesktopHostId: targetDesktopHostId } : {}),
        ...(branchToCheckout ? { branchName: branchToCheckout } : {}),
        ...(remotePrTarget?.prUrl ? { remotePrUrl: remotePrTarget.prUrl } : {}),
        ...(branchToCheckout ? { remotePrBranch: branchToCheckout } : {}),
        ...(remotePrCheckout.attempted
          ? { remotePrCheckedOut: remotePrCheckout.checkedOut }
          : {}),
        estimatedTokens: handoff.estimatedTokens,
        tokenBudget: handoff.tokenBudget,
        omittedTurnsCount: handoff.omittedTurnsCount,
        includedTurnIds: handoff.includedTurnIds,
        wasCompacted: handoff.wasCompacted,
        retrievalHint: handoff.retrievalHint,
        createdAtMs: nowMs
      }

      const appendedHandoff = yield* store
        .appendEvent(managed.accountId, {
          conversation: sessionId,
          turn: managed.currentTurnId || makeTurnId(),
          event: encodeHandoffCloudEvent(record),
          compute: isLocalSession ? "local" : "sandbox",
          model: targetModel,
          costMsat: 0,
          sourceDevice: "control_plane",
          workspace: managed.snapshot.cwd
        })
        .pipe(Effect.orElseSucceed(() => null))
      if (appendedHandoff && appendedHandoff.eventId > managed.lastDbEventId) {
        managed.lastDbEventId = appendedHandoff.eventId
        managed.lastEventAtMs = appendedHandoff.createdAtMs
      }

      managed.activeRuntimeId = targetRuntimeId
      managed.activeRuntimeKind = targetRuntimeKind
      managed.activeRuntimeLabel = targetRuntimeLabel
      managed.activeRuntimeCapabilities = targetCapabilities
      managed.activeProviderAccountId = targetProviderAccountId
      managed.activeProviderLabel = targetRuntimeLabel
      managed.activeHarness = targetHarness
      managed.activeExecutionTarget = targetExecutionTarget
      managed.activeDesktopHostId = targetDesktopHostId
      if (branchToCheckout) {
        managed.activeBranchName = branchToCheckout
      }
      managed.pendingHandoffRecall = handoff.recallPairs
      managed.pendingHandoffGitContext = branchToCheckout
        ? { branchName: branchToCheckout }
        : null
      managed.pendingHandoffModelContextWindow = req.modelContextWindow ?? null
      managed.pendingHandoffTokenBudget = tokenBudget
      managed.forceNextRecall = true

      const cur = managed.snapshot
      const nextSnap: SessionSnapshot = {
        ...cur,
        seq: cur.seq + 1,
        model: targetModel,
        providerAccountId: targetProviderAccountId,
        providerLabel: targetRuntimeLabel,
        runtimeId: targetRuntimeId,
        runtimeKind: targetRuntimeKind,
        runtimeLabel: targetRuntimeLabel,
        runtimeCapabilities: targetCapabilities,
        harness: targetHarness,
        executionTarget: targetExecutionTarget,
        ...(targetDesktopHostId !== null ? { desktopHostId: targetDesktopHostId } : {}),
        ...(branchToCheckout ? { branchName: branchToCheckout } : {}),
        lastHandoff: {
          kind: "runtime_handoff",
          ...(prevModel ? { fromModel: prevModel } : {}),
          toModel: targetModel,
          ...(prevRuntimeId !== null ? { fromRuntimeId: prevRuntimeId } : {}),
          toRuntimeId: targetRuntimeId,
          fromRuntimeLabel: prevRuntimeLabel,
          toRuntimeLabel: targetRuntimeLabel,
          ...(prevRuntimeKind !== undefined ? { fromRuntimeKind: prevRuntimeKind } : {}),
          toRuntimeKind: targetRuntimeKind,
          toProviderAccountId: targetProviderAccountId,
          toTarget: targetExecutionTarget,
          ...(branchToCheckout ? { branchName: branchToCheckout } : {}),
          ...(remotePrTarget?.prUrl ? { remotePrUrl: remotePrTarget.prUrl } : {}),
          ...(branchToCheckout ? { remotePrBranch: branchToCheckout } : {}),
          ...(remotePrCheckout.attempted
            ? { remotePrCheckedOut: remotePrCheckout.checkedOut }
            : {}),
          estimatedTokens: handoff.estimatedTokens,
          tokenBudget: handoff.tokenBudget,
          omittedTurnsCount: handoff.omittedTurnsCount,
          wasCompacted: handoff.wasCompacted,
          createdAtMs: nowMs
        }
      }
      stateMgr.publish(managed, nextSnap)

      if (managed.snapshot.projectId && projectWorkspaceStore._tag === "Some") {
        yield* projectWorkspaceStore.value
          .updateThreadState(managed.accountId, managed.snapshot.projectId, sessionId, {
            threadModel: targetModel,
            providerAccountId: targetProviderAccountId,
            runtimeId: targetRuntimeId,
            runtimeKind: targetRuntimeKind,
            runtimeLabel: targetRuntimeLabel,
            harness: targetHarness,
            executionTarget: targetExecutionTarget,
            ...(targetDesktopHostId !== null ? { desktopHostId: targetDesktopHostId } : {}),
            ...(branchToCheckout ? { branchName: branchToCheckout } : {})
          })
          .pipe(Effect.ignore)
      }

      let finalSnapshot = managed.snapshot
      if (req.continuePrompt && req.continuePrompt.trim().length > 0 && callbacks.startTurn) {
        finalSnapshot = yield* callbacks.startTurn(
          sessionId,
          {
            task: req.continuePrompt.trim(),
            model: targetModel,
            providerAccountId: targetProviderAccountId,
            runtimeId: targetRuntimeId,
            runtimeKind: targetRuntimeKind,
            runtimeLabel: targetRuntimeLabel,
            harness: targetHarness,
            ...(req.targetEffort && req.targetEffort.trim().length > 0
              ? { effort: req.targetEffort.trim() }
              : {}),
            executionTarget: targetExecutionTarget,
            ...(targetDesktopHostId !== null ? { desktopHostId: targetDesktopHostId } : {}),
            ...(managed.activeBranchName !== null
              ? { branchName: managed.activeBranchName }
              : {})
          },
          ctx
        )
      }

      return {
        ok: true as const,
        sessionId,
        fromRuntimeId: prevRuntimeId,
        targetRuntimeId,
        targetRuntimeKind,
        targetRuntimeLabel,
        handoff,
        record,
        remotePrCheckout,
        snapshot: finalSnapshot
      }
    })

  return {
    switchProvider,
    switchRuntime
  }
}
