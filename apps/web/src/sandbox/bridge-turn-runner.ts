/**
 * `POST /sessions/:id/turn` coordinator: binds per-turn provider credentials,
 * switches between `oa-worker`/`opencode` and native Phase B harnesses, computes
 * sandbox boot/delegation routing, hydrates repos/checkpoints/library files, and
 * dispatches the task.
 *
 * Pure Node + erasable TypeScript (`node --experimental-strip-types` safe).
 */
import fs from "node:fs"
import type http from "node:http"
import path from "node:path"
import {
  formatDesktopGpuSummary,
  matchHostLocalRepos,
  parseDesktopHostTelemetry
} from "@openagentsinc/shared/desktop-host-telemetry.ts"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import {
  parseSandboxLibraryFilesPayload,
  planSandboxLibraryWrites
} from "@openagentsinc/shared/project-library-files.ts"
import {
  isProviderPermissionMode,
  prefixModelForOpenRouterLoopback,
  type isProviderHarness as IsProviderHarnessFn,
  type ProviderHarness,
  type ProviderPermissionMode
} from "@openagentsinc/shared/provider-adapter-core.ts"
import {
  decideSandboxBoot,
  type RoutingDesktopHostContext,
  type TurnExecutionRoute
} from "@openagentsinc/shared/sandbox-boot-decision.ts"
import {
  parseSideEffectLedger,
  parseWorkspaceCheckpoint,
  reconcileSideEffects
} from "@openagentsinc/shared/turn-recovery.ts"
import {
  buildPersistedAttachments,
  defaultImagePrompt,
  encodePinnedLine,
  encodeStopLine,
  encodeTaskLine,
  sanitizeDocumentAttachments,
  sanitizeImageAttachments,
  type DocumentAttachmentWire,
  type ImageAttachmentWire
} from "@openagentsinc/shared/wire-encode.ts"
import { CHECKPOINT_BASELINE_TURN } from "@openagentsinc/shared/workspace-core.ts"
import type { ConnectedDesktopSummary } from "@openagentsinc/shared/workspace-manifest.ts"
import {
  enqueueTurnGitCheckpoint,
  restoreWorkspaceCheckpoint
} from "./bridge-checkpoints.ts"
import {
  DEFAULT_REPOS,
  fetchLiveDesktopHosts,
  parseRequestedRepos,
  prepareSessionRepos,
  sessionGitEnv,
  writeWorkspaceManifest
} from "./bridge-git-hydration.ts"
import {
  emitPhase,
  recordAndBroadcastLine,
  recordCanonicalNativeEvent,
  schedulePersistFlush
} from "./bridge-persistence.ts"
import {
  bridgeLogError,
  bridgeLogInfo,
  bridgeLogWarning,
  canUseCloudSyncForAccount,
  cloudSyncBridge,
  isAllowedCallbackUrl,
  isBridgePersisting,
  makeTurnId,
  PORT,
  runExec,
  sendJson,
  sessionIsolation,
  shortModelName,
  workers
} from "./bridge-state.ts"
import type { GitAuthPayload, LiveSandboxWorker } from "./bridge-types.ts"
import {
  parseSandboxProviderExecution,
  providerProxy,
  recycleOaWorkerForRuntime,
  writeWorkerLine
} from "./bridge-worker-proc.ts"
import type {
  createSandboxDriver as CreateSandboxDriverFn,
  NativeProviderHarness
} from "./provider-drivers.ts"
import type { SandboxProviderKind } from "./providers.ts"
import {
  buildSessionIsolationEnv,
  chownSessionPath,
  chownSessionTree
} from "./session-isolation.ts"

export interface BridgeDriverDeps {
  readonly createSandboxDriver: typeof CreateSandboxDriverFn
  readonly isProviderHarness: typeof IsProviderHarnessFn
}

export const handleSessionTurnAction = async (
  res: http.ServerResponse,
  sessionId: string,
  live: LiveSandboxWorker,
  body: Record<string, unknown>,
  gitAuth: GitAuthPayload | undefined,
  deps: BridgeDriverDeps
): Promise<void> => {
  const rawTask = typeof body["task"] === "string" ? body["task"].trim() : ""
  const attachments = sanitizeImageAttachments(body["attachments"])
  const documentAttachments = sanitizeDocumentAttachments(body["documentAttachments"])
  if (!rawTask && attachments.length === 0 && documentAttachments.length === 0) {
    sendJson(res, 400, { error: "task is required" })
    return
  }
  const task =
    rawTask.length > 0
      ? rawTask
      : attachments.length > 0
        ? defaultImagePrompt(attachments.length)
        : "Analyze the attached PDF document."
  const persistedAttachments = buildPersistedAttachments(attachments)
  // Immutable account binding already verified by caller; never overwrite live.accountId!
  if (typeof body["projectId"] === "string" && body["projectId"].trim().length > 0) {
    live.projectId = body["projectId"].trim()
  }
  if (typeof body["turnId"] === "string" && body["turnId"].trim().length > 0) {
    live.currentTurnId = body["turnId"].trim()
  } else {
    live.currentTurnId = makeTurnId()
  }
  if (typeof body["model"] === "string" && body["model"].trim().length > 0) {
    live.model = body["model"].trim()
  }
  if (typeof body["callbackUrl"] === "string" && isAllowedCallbackUrl(body["callbackUrl"])) {
    live.callbackUrl = body["callbackUrl"].trim()
  }

  // Bind per-turn provider execution config & zero-secret loopback proxy session (#28)
  const parsedExecution = parseSandboxProviderExecution(body["providerExecution"])
  const requestedProviderAccountId =
    parsedExecution?.providerAccountId ||
    (typeof body["providerAccountId"] === "string" && body["providerAccountId"].trim().length > 0
      ? body["providerAccountId"].trim()
      : "managed_openagents_default")
  const requestedHarness: ProviderHarness =
    parsedExecution?.harness ??
    (deps.isProviderHarness(body["harness"]) ? body["harness"] : "oa-worker")
  const requestedProvider: SandboxProviderKind =
    parsedExecution?.provider ??
    (body["provider"] === "anthropic" ||
    body["provider"] === "openai" ||
    body["provider"] === "google" ||
    body["provider"] === "openagents"
      ? body["provider"]
      : "openagents")
  const requestedPermissionMode: ProviderPermissionMode = isProviderPermissionMode(body["mode"])
    ? body["mode"]
    : body["gated"] === true
      ? "default"
      : "bypass"

  live.providerExecution = parsedExecution
  live.providerAccountId = requestedProviderAccountId
  live.provider = requestedProvider
  live.harness = requestedHarness

  const isByoProvider =
    requestedProviderAccountId !== "managed_openagents_default" &&
    (requestedProvider === "anthropic" ||
      requestedProvider === "openai" ||
      requestedProvider === "google")

  if (
    isByoProvider ||
    (parsedExecution !== null && parsedExecution.credentials.kind !== "managed_credits")
  ) {
    providerProxy.registerSession({
      sessionId,
      accountId: live.accountId,
      providerAccountId: requestedProviderAccountId,
      provider: requestedProvider,
      providerProxySecret: live.providerProxySecret,
      providerTokenSecret: live.providerTokenSecret,
      desktopSecret: live.desktopSecret,
      ...(parsedExecution?.tokenBrokerUrl !== undefined
        ? { tokenBrokerUrl: parsedExecution.tokenBrokerUrl }
        : {}),
      ...(parsedExecution?.statusCallbackUrl !== undefined
        ? { statusCallbackUrl: parsedExecution.statusCallbackUrl }
        : {}),
      ...(parsedExecution?.credentials !== undefined
        ? { initialCredential: parsedExecution.credentials }
        : {})
    })
  } else {
    providerProxy.evictSession(sessionId)
  }

  if (requestedHarness === "oa-worker") {
    if (live.nativeDriver) {
      const prevDriver = live.nativeDriver
      live.nativeDriver = null
      void prevDriver.dispose().catch((err) => {
        recordNonFatalError("bridge-turn-runner", err, "disposePrevDriver")
      })
    }
    const desiredRuntimeKey = isByoProvider
      ? `oa-worker:${requestedProvider}:${requestedProviderAccountId}`
      : "oa-worker:managed"
    if (
      !live.child ||
      live.child.exitCode !== null ||
      live.child.killed ||
      live.runtimeKey !== desiredRuntimeKey
    ) {
      await recycleOaWorkerForRuntime(
        live,
        requestedProvider,
        requestedProviderAccountId,
        desiredRuntimeKey
      )
    }
  } else {
    // Detach any prior oa-worker child BEFORE sending SIGTERM so its exit handler never tears down the native session.
    if (live.child !== null) {
      const prevOaChild = live.child
      live.child = null
      live.workerReady = false
      try {
        if (!prevOaChild.stdin.destroyed && prevOaChild.stdin.writable) {
          prevOaChild.stdin.write(encodeStopLine(), "utf8")
        }
        prevOaChild.kill("SIGTERM")
      } catch (err) {
        recordNonFatalError("bridge-turn-runner", err, "stopPrevOaChild")
      }
    }
    const desiredRuntimeKey = `native:${requestedHarness}:${requestedProvider}:${requestedProviderAccountId}`
    if (
      !live.nativeDriver ||
      live.nativeDriver.harness !== requestedHarness ||
      live.runtimeKey !== desiredRuntimeKey
    ) {
      if (live.nativeDriver) {
        const prevDriver = live.nativeDriver
        live.nativeDriver = null
        void prevDriver.dispose().catch((err) => {
          recordNonFatalError("bridge-turn-runner", err, "disposeNativeDriver")
        })
      }
      live.runtimeKey = desiredRuntimeKey
      live.nativeDriver = deps.createSandboxDriver(requestedHarness as NativeProviderHarness, {
        onEvent: (ev) => recordCanonicalNativeEvent(live, ev)
      })
    }
  }

  const forceRecall = body["forceRecall"] === true
  if (forceRecall) {
    live.recalled = false
  }

  const dispatchToActiveRuntime = async (params: {
    readonly effectiveTask: string
    readonly pinned: string
    readonly memoryDoc?: string | undefined
    readonly recall?: ReadonlyArray<{ readonly task: string; readonly reply: string }> | undefined
    readonly gated: boolean
    readonly model?: string | undefined
    readonly effort?: string | undefined
    readonly mode: string
  }) => {
    if (live.harness !== "oa-worker" && live.nativeDriver) {
      const iso = await sessionIsolation.ensureSession(sessionId, { cwd: live.cwd })
      const loopbackBaseUrl = `http://127.0.0.1:${PORT}`
      void live.nativeDriver.sendTurn({
        sessionId,
        turnId: live.currentTurnId,
        task: params.effectiveTask,
        cwd: live.cwd,
        model: params.model ?? live.model,
        effort: params.effort,
        permissionMode: requestedPermissionMode,
        gated: params.gated,
        ...(params.pinned.length > 0 ? { pinnedContext: params.pinned } : {}),
        ...(params.memoryDoc && params.memoryDoc.length > 0 ? { memoryDoc: params.memoryDoc } : {}),
        ...(params.recall && params.recall.length > 0 ? { recall: params.recall } : {}),
        provider: live.provider,
        providerAccountId: live.providerAccountId,
        ...(live.providerExecution?.authKind !== undefined
          ? { authKind: live.providerExecution.authKind }
          : {}),
        loopbackBaseUrl,
        providerProxySecret: live.providerProxySecret,
        providerTokenSecret: live.providerTokenSecret,
        desktopAuthFile: live.desktopAuthFile,
        mcpGatewayUrl: `${loopbackBaseUrl}/local/gateway`,
        mcpGatewaySecret: live.desktopSecret,
        uid: iso.uid,
        gid: iso.gid,
        isolationEnv: buildSessionIsolationEnv(iso)
      })
      return
    }

    if (!live.recalled && params.recall && params.recall.length > 0) {
      writeWorkerLine(live, `${JSON.stringify({ recall: params.recall })}\n`)
      live.recalled = true
    }
    if (params.pinned !== live.lastPinned) {
      writeWorkerLine(live, encodePinnedLine(params.pinned))
      live.lastPinned = params.pinned
    }
    const effectiveModel =
      isByoProvider && params.model
        ? prefixModelForOpenRouterLoopback(live.provider, params.model)
        : params.model
    writeWorkerLine(
      live,
      encodeTaskLine({
        task: params.effectiveTask,
        session: sessionId,
        cwd: live.cwd,
        gated: params.gated,
        model: effectiveModel,
        effort: params.effort,
        mode: params.mode,
        ...(attachments.length > 0 ? { attachments } : {}),
        ...(documentAttachments.length > 0 ? { documentAttachments } : {})
      })
    )
  }

  const isResume = body["resume"] === true
  if (isResume) {
    const seeded = parseSideEffectLedger(body["sideEffectLedger"])
    live.sideEffectLedger = [...seeded.entries]
    if (
      live.sideEffectLedger.length === 0 &&
      canUseCloudSyncForAccount(live.accountId) &&
      cloudSyncBridge
    ) {
      const priorEvents = await cloudSyncBridge
        .listEvents({
          accountId: live.accountId,
          conversationId: sessionId,
          limit: 500
        })
        .catch(() => [])
      if (priorEvents.length > 0) {
        live.sideEffectLedger = [
          ...reconcileSideEffects(priorEvents, { turnId: live.currentTurnId }).entries
        ]
      }
    }
  } else {
    live.sideEffectLedger = []
  }
  let workspaceCheckpoint = parseWorkspaceCheckpoint(body["workspaceCheckpoint"])
  const checkpointStorageId =
    typeof body["workspaceCheckpointStorageId"] === "string"
      ? body["workspaceCheckpointStorageId"].trim()
      : ""
  const repos = parseRequestedRepos(body["repos"]) ?? DEFAULT_REPOS
  live.activeRepos = repos
  const setupCommand = typeof body["setupCommand"] === "string" ? body["setupCommand"] : undefined
  live.configuredSetupCommand = setupCommand

  live.convexDeltaSeq = 0
  live.convexDeltaTurnId = live.currentTurnId
  live.hasUncompactedConvexDeltas = false

  if (canUseCloudSyncForAccount(live.accountId) && cloudSyncBridge) {
    await cloudSyncBridge
      .ensureConversation({
        accountId: live.accountId,
        externalId: sessionId,
        workspace: live.cwd,
        sourceDevice: "cloud-sandbox"
      })
      .catch((err) => {
        recordNonFatalError("bridge-turn-runner", err, "cloudSync.ensureConversation")
      })
    if (!isResume) {
      await cloudSyncBridge
        .recordTurnStart({
          accountId: live.accountId,
          turnId: live.currentTurnId,
          conversationId: sessionId,
          request: {
            task,
            cwd: live.cwd,
            gated: body["gated"] === true,
            model: live.model || undefined,
            effort: typeof body["effort"] === "string" ? body["effort"] : undefined,
            mode: typeof body["mode"] === "string" ? body["mode"] : "auto",
            repos: repos.map((r) => ({ slug: r.slug, ref: r.ref, dir: r.dir })),
            setupCommand,
            callbackUrl: live.callbackUrl || undefined,
            ...(requestedProviderAccountId !== "managed_openagents_default"
              ? { providerAccountId: requestedProviderAccountId }
              : {}),
            ...(requestedHarness !== "oa-worker" ? { harness: requestedHarness } : {})
          },
          model: live.model || "google/gemini-4-neon",
          compute: "sandbox",
          workspace: live.cwd
        })
        .catch((err) => {
          bridgeLogWarning(
            `[bridge] convex turns:recordStart failed session=${sessionId}: ${err instanceof Error ? err.message : String(err)}`
          )
        })
    }
  }

  live.turnCount += 1
  live.running = true
  live.userStopped = false
  live.lastPhaseKey = ""
  live.turnUsageCount = 0
  live.turnPromptChars = task.length
  live.turnStreamedCharsSinceLastUsage = 0
  live.turnCostMicros = 0
  const warmupStartMs = Date.now()
  // Best-effort materialize attached images and PDFs into .openagents/attachments/ inside the session workspace
  // so sandbox tools (read, read_pdf, pdftoppm, python, imagemagick) can also inspect or transform them on disk.
  if (attachments.length > 0 || documentAttachments.length > 0) {
    try {
      const iso = sessionIsolation.getSession(live.sessionId)
      const oaDir = path.join(live.cwd, ".openagents")
      const attDir = path.join(oaDir, "attachments")
      fs.mkdirSync(attDir, { recursive: true, mode: 0o700 })
      await chownSessionPath(iso, oaDir, 0o700)
      await chownSessionPath(iso, attDir, 0o700)
      for (let i = 0; i < attachments.length; i += 1) {
        const att: ImageAttachmentWire = attachments[i]!
        const ext =
          att.mimeType === "image/png"
            ? "png"
            : att.mimeType === "image/webp"
              ? "webp"
              : att.mimeType === "image/gif"
                ? "gif"
                : "jpg"
        const safeBase =
          att.name
            .replace(/[^a-zA-Z0-9._-]/g, "_")
            .replace(/\.[^.]+$/, "")
            .slice(0, 48) || `image-${i + 1}`
        const filePath = path.join(attDir, `turn-${live.turnCount}-${i + 1}-${safeBase}.${ext}`)
        fs.writeFileSync(filePath, Buffer.from(att.data, "base64"), { mode: 0o600 })
        await chownSessionPath(iso, filePath, 0o600)
      }
      for (let i = 0; i < documentAttachments.length; i += 1) {
        const doc: DocumentAttachmentWire = documentAttachments[i]!
        const safeBase =
          doc.name
            .replace(/[^a-zA-Z0-9._-]/g, "_")
            .replace(/\.[^.]+$/, "")
            .slice(0, 64) || `document-${i + 1}`
        const filePath = path.join(attDir, `turn-${live.turnCount}-doc-${i + 1}-${safeBase}.pdf`)
        fs.writeFileSync(filePath, Buffer.from(doc.data, "base64"), { mode: 0o600 })
        await chownSessionPath(iso, filePath, 0o600)
      }
    } catch (err) {
      recordNonFatalError("bridge-turn-runner", err, "materializeAttachments")
    }
  }
  // Broadcast & record the turn start immediately. For automatic resumptions (`resume: true`),
  // emit `source: "resume"` with empty text so no duplicate user message bubble appears.
  recordAndBroadcastLine(
    live,
    JSON.stringify({
      kind: "turn",
      turn: live.turnCount,
      turnId: live.currentTurnId,
      source: isResume ? "resume" : "user",
      id: `${isResume ? "resume" : "user"}-turn-${live.turnCount}`,
      text: isResume ? "" : rawTask,
      ...(persistedAttachments.length > 0 && !isResume
        ? { attachments: persistedAttachments }
        : {})
    })
  )

  const missingRepos = repos.filter(
    (r) => !live.hydratedDirs.has(r.dir) && !fs.existsSync(path.join(live.cwd, r.dir, ".git"))
  )
  const alreadyHasHydratedRepos =
    live.hydratedDirs.size > 0 ||
    repos.some((r) => fs.existsSync(path.join(live.cwd, r.dir, ".git")))

  let shouldBootWorkspace: boolean
  let shouldLoadDesktopHosts: boolean
  let executionRoute: TurnExecutionRoute | undefined =
    body["executionRoute"] === "simple_chat" ||
    body["executionRoute"] === "prior_conversation" ||
    body["executionRoute"] === "connected_device" ||
    body["executionRoute"] === "cloud_sandbox" ||
    body["executionRoute"] === "hybrid_cloud_and_device"
      ? body["executionRoute"]
      : undefined
  let targetHostId: string | null =
    typeof body["targetHostId"] === "string" && body["targetHostId"].trim().length > 0
      ? body["targetHostId"].trim()
      : null
  let targetHostLabel: string | null =
    typeof body["targetHostLabel"] === "string" && body["targetHostLabel"].trim().length > 0
      ? body["targetHostLabel"].trim()
      : null
  let decisionSource = "caller"
  let prefetchedHostsForDecision: ReadonlyArray<ConnectedDesktopSummary> | undefined = undefined

  if (isResume) {
    shouldBootWorkspace = true
    shouldLoadDesktopHosts = true
    executionRoute = "cloud_sandbox"
    decisionSource = "resume"
  } else if (typeof body["bootSandbox"] === "boolean") {
    shouldBootWorkspace = body["bootSandbox"]
    shouldLoadDesktopHosts =
      typeof body["loadDesktopHosts"] === "boolean"
        ? body["loadDesktopHosts"]
        : shouldBootWorkspace || executionRoute === "connected_device"
    if (!executionRoute) {
      executionRoute = shouldBootWorkspace
        ? "cloud_sandbox"
        : shouldLoadDesktopHosts
          ? "connected_device"
          : "simple_chat"
    }
  } else if (missingRepos.length === 0 && !setupCommand) {
    shouldBootWorkspace = false
    shouldLoadDesktopHosts = true
    executionRoute = executionRoute ?? "cloud_sandbox"
    decisionSource = "already_warm"
  } else {
    prefetchedHostsForDecision = await fetchLiveDesktopHosts(live)
    const envSlugs = repos.map((r) => r.slug)
    const routingHosts: Array<RoutingDesktopHostContext> = prefetchedHostsForDecision.map((h) => {
      const tel = parseDesktopHostTelemetry(h.capabilities)
      const matched = matchHostLocalRepos(tel, h.workspaceRoots, envSlugs)
      return {
        id: h.id,
        label: h.label || h.hostname || h.id.slice(0, 12),
        hostname: h.hostname,
        platform: h.platform,
        arch: h.arch,
        online: h.online,
        hasTerminalGrant: true,
        workspaceRoots: h.workspaceRoots,
        localRepos: matched,
        activeRuns: tel.activeRuns,
        maxRuns: tel.maxRuns,
        spareCapacity: tel.spareCapacity,
        cpus: tel.cpus,
        load1m: tel.load1m,
        memFreeGb: tel.memFreeGb,
        memTotalGb: tel.memTotalGb,
        gpu: formatDesktopGpuSummary(tel.gpu),
        tools: tel.tools
      }
    })
    let cloudActiveCount = 0
    for (const s of workers.values()) {
      if (s.accountId === live.accountId && s.running && s.sessionId !== sessionId) {
        cloudActiveCount += 1
      }
    }
    const decision = await decideSandboxBoot({
      message: task,
      environmentRepos: envSlugs,
      hasSetupCommand: Boolean(setupCommand && setupCommand.trim().length > 0),
      sessionSandboxWarm: alreadyHasHydratedRepos,
      connectedHosts: routingHosts,
      activeRuns: {
        totalActive: cloudActiveCount,
        cloudSandboxActive: cloudActiveCount,
        cloudSandboxLimit: 8,
        delegatedByHost: {}
      },
      priorTurns: Math.max(0, live.turnCount - 1)
    })
    shouldBootWorkspace = decision.bootSandbox
    shouldLoadDesktopHosts = decision.loadDesktopHosts
    executionRoute = decision.route
    targetHostId = decision.targetHostId
    targetHostLabel = decision.targetHostLabel
    decisionSource = `${decision.source}:${decision.route}${decision.targetHostLabel ? `:${decision.targetHostLabel}` : ""}`
  }

  const reposStartMs = Date.now()
  let reposMs = 0
  let hostsMs = 0
  let readyRepos: ReadonlyArray<string> = []
  let liveDesktopHosts: ReadonlyArray<ConnectedDesktopSummary> | undefined = undefined
  let checkpointRestored:
    | { readonly appliedRepos: ReadonlyArray<string>; readonly failedRepos: ReadonlyArray<string> }
    | undefined = undefined

  if (!shouldBootWorkspace && !alreadyHasHydratedRepos) {
    // Lightweight chat / prior-conversation / connected-device delegated turn:
    // skip cloning/syncing cloud repository workspaces completely (0s clone, 0 bytes tmpfs).
    if (shouldLoadDesktopHosts) {
      if (executionRoute === "connected_device" && targetHostLabel) {
        emitPhase(live, "delegating_device", `Delegating to ${targetHostLabel}…`)
      } else {
        emitPhase(live, "checking_desktops", "Checking connected computers…")
      }
      liveDesktopHosts = prefetchedHostsForDecision ?? (await fetchLiveDesktopHosts(live))
      hostsMs = Date.now() - reposStartMs
    }
    const manifestStartMs = Date.now()
    const isoLight = sessionIsolation.getSession(live.sessionId)
    await writeWorkspaceManifest(
      live.cwd,
      [],
      sessionGitEnv(live.sessionId, gitAuth),
      liveDesktopHosts,
      {
        deferredRepos: repos.map((r) => r.slug),
        executionRoute,
        targetHostId,
        targetHostLabel
      },
      isoLight
    )
    const manifestMs = Date.now() - manifestStartMs

    if (executionRoute === "connected_device" && targetHostLabel) {
      emitPhase(live, "delegating_device", `Running on ${targetHostLabel}…`, shortModelName(live.model))
    } else {
      emitPhase(live, "waiting_for_model", "Waiting for model…", shortModelName(live.model))
    }

    const fastPinned = typeof body["pinned"] === "string" ? body["pinned"] : ""
    await dispatchToActiveRuntime({
      effectiveTask: task,
      pinned: fastPinned,
      memoryDoc: typeof body["memoryDoc"] === "string" ? body["memoryDoc"].trim() : undefined,
      recall: Array.isArray(body["recall"])
        ? (body["recall"] as ReadonlyArray<{ readonly task: string; readonly reply: string }>)
        : undefined,
      gated: body["gated"] === true,
      model: typeof body["model"] === "string" ? body["model"] : undefined,
      effort: typeof body["effort"] === "string" ? body["effort"] : undefined,
      mode: typeof body["mode"] === "string" ? body["mode"] : "auto"
    })
    bridgeLogInfo(
      `[bridge] turn_warmup session=${sessionId} route=${executionRoute ?? "simple_chat"} target=${targetHostLabel ?? "none"} bootSandbox=false loadDesktopHosts=${shouldLoadDesktopHosts} source=${decisionSource} totalMs=${Date.now() - warmupStartMs} reposMs=0 hostsMs=${hostsMs} manifestMs=${manifestMs} missing=${missingRepos.length} workerReady=${live.workerReady}`
    )
    sendJson(res, 202, {
      ok: true,
      cwd: live.cwd,
      repos: readyRepos,
      bootSandbox: false,
      executionRoute: executionRoute ?? "simple_chat",
      targetHostId,
      targetHostLabel,
      turnId: live.currentTurnId,
      resumed: isResume,
      bridgePersists: isBridgePersisting(live)
    })
    return
  }

  const runtimeReadyNow =
    live.harness !== "oa-worker" ? live.nativeDriver !== null : live.workerReady
  const isWarmFollowUp =
    !isResume &&
    missingRepos.length === 0 &&
    !(typeof setupCommand === "string" && setupCommand.trim().length > 0 && !live.setupRan) &&
    alreadyHasHydratedRepos &&
    runtimeReadyNow

  if (missingRepos.length > 0) {
    emitPhase(
      live,
      "cloning_repos",
      "Cloning repositories…",
      missingRepos.map((r) => r.dir).join(", ")
    )
  } else if (isResume) {
    emitPhase(live, "resuming_turn", "Resuming interrupted turn…")
  } else if (isWarmFollowUp) {
    emitPhase(live, "waiting_for_model", "Waiting for model…", shortModelName(live.model))
  } else {
    emitPhase(live, "preparing_workspace", "Preparing workspace…")
  }

  const taskModel = typeof body["model"] === "string" ? body["model"] : undefined
  const taskEffort = typeof body["effort"] === "string" ? body["effort"] : undefined
  const taskMode = typeof body["mode"] === "string" ? body["mode"] : "auto"
  const taskGated = body["gated"] === true
  live.gated = taskGated || taskMode === "ask"
  const taskRecall = Array.isArray(body["recall"]) ? body["recall"] : undefined
  const taskPinned = typeof body["pinned"] === "string" ? body["pinned"] : ""
  const requestedBranch =
    typeof body["branchName"] === "string" ? body["branchName"].trim() : ""
  const requestedMemory =
    typeof body["memoryDoc"] === "string" ? body["memoryDoc"].trim() : ""
  const requestedLibraryFiles = parseSandboxLibraryFilesPayload(body["libraryFiles"])
  const bridgePersistsNow = isBridgePersisting(live)

  const runWorkspaceBootAndDispatch = async (): Promise<{
    readonly readyRepos: ReadonlyArray<string>
    readonly checkpointRestored?:
      | { readonly appliedRepos: ReadonlyArray<string>; readonly failedRepos: ReadonlyArray<string> }
      | undefined
  }> => {
    const [hydratedRepos, fetchedHosts] = await Promise.all([
      shouldBootWorkspace
        ? prepareSessionRepos(live, repos, setupCommand, gitAuth, {
            skipManifest: true,
            onPhase: (phase, label, detail) => emitPhase(live, phase, label, detail)
          }).then((r) => {
            reposMs = Date.now() - reposStartMs
            return r
          })
        : Promise.resolve(
            repos.map((r) => r.dir).filter((d) => fs.existsSync(path.join(live.cwd, d, ".git")))
          ),
      shouldLoadDesktopHosts
        ? fetchLiveDesktopHosts(live).then((h) => {
            hostsMs = Date.now() - reposStartMs
            return h
          })
        : Promise.resolve(undefined)
    ])
    readyRepos = hydratedRepos
    liveDesktopHosts = fetchedHosts
    const needsCheckpointBlobDownload =
      checkpointStorageId.length > 0 &&
      canUseCloudSyncForAccount(live.accountId) &&
      cloudSyncBridge !== null &&
      (isResume || missingRepos.length > 0) &&
      (!workspaceCheckpoint ||
        workspaceCheckpoint.repos.length === 0 ||
        workspaceCheckpoint.repos.some((r) => r.truncated === true && r.patch.length === 0))
    if (needsCheckpointBlobDownload && cloudSyncBridge) {
      try {
        const blob = await cloudSyncBridge.downloadBlobBytes(checkpointStorageId, {
          accountId: live.accountId
        })
        if (blob !== null) {
          const decoded: unknown = JSON.parse(Buffer.from(blob).toString("utf8"))
          const parsedBlob = parseWorkspaceCheckpoint(decoded)
          if (parsedBlob && parsedBlob.repos.length > 0) {
            workspaceCheckpoint = parsedBlob
          }
        }
      } catch (err) {
        recordNonFatalError("bridge-turn-runner", err, "downloadCheckpointBlob")
      }
    }
    const shouldRestoreCheckpoint =
      workspaceCheckpoint !== undefined &&
      workspaceCheckpoint.repos.length > 0 &&
      (isResume || missingRepos.length > 0)
    if (shouldRestoreCheckpoint && workspaceCheckpoint) {
      emitPhase(
        live,
        "restoring_checkpoint",
        "Restoring workspace checkpoint…",
        workspaceCheckpoint.repos.map((r) => r.dir).join(", ")
      )
      checkpointRestored = await restoreWorkspaceCheckpoint(
        live.cwd,
        workspaceCheckpoint,
        sessionIsolation.getSession(live.sessionId)
      )
    }
    if (isResume) {
      const restoredNote =
        checkpointRestored && checkpointRestored.appliedRepos.length > 0
          ? `Sandbox restarted mid-turn — restored workspace checkpoint (${checkpointRestored.appliedRepos.join(", ")}) and continuing automatically.`
          : "Sandbox restarted mid-turn — continuing automatically."
      recordAndBroadcastLine(
        live,
        JSON.stringify({
          kind: "thought",
          text: restoredNote
        })
      )
    } else if (checkpointRestored && checkpointRestored.appliedRepos.length > 0) {
      recordAndBroadcastLine(
        live,
        JSON.stringify({
          kind: "thought",
          text: `Restored saved workspace changes (${checkpointRestored.appliedRepos.join(", ")}) from the previous turn.`
        })
      )
    }
    const turnIso = sessionIsolation.getSession(live.sessionId)
    // Materialize thread branch and shared MEMORY.md when running inside a Project thread
    if (
      requestedBranch.length > 0 &&
      /^[a-zA-Z0-9._/-]{1,120}$/.test(requestedBranch) &&
      !requestedBranch.includes("..") &&
      !requestedBranch.startsWith("-")
    ) {
      const gitEnv = sessionGitEnv(live.sessionId, gitAuth)
      for (const repo of repos) {
        const dirPath = path.join(live.cwd, repo.dir)
        if (!fs.existsSync(path.join(dirPath, ".git"))) continue
        const curBranch = await runExec(
          "git",
          ["-C", dirPath, "rev-parse", "--abbrev-ref", "HEAD"],
          { timeoutMs: 5_000, env: gitEnv, uid: turnIso?.uid, gid: turnIso?.gid }
        )
        if (curBranch.ok && curBranch.stdout.trim() !== requestedBranch) {
          await runExec("git", ["-C", dirPath, "checkout", "-B", requestedBranch], {
            timeoutMs: 8_000,
            env: gitEnv,
            uid: turnIso?.uid,
            gid: turnIso?.gid
          })
        }
      }
    }
    if (requestedMemory.length > 0) {
      try {
        const memoryPath = path.join(live.cwd, "MEMORY.md")
        fs.writeFileSync(memoryPath, `${requestedMemory}\n`, { encoding: "utf8", mode: 0o600 })
        await chownSessionPath(turnIso, memoryPath, 0o600)
      } catch (err) {
        recordNonFatalError("bridge-turn-runner", err, "writeMemoryDoc")
      }
    }
    if (requestedLibraryFiles.length > 0) {
      try {
        const libraryPlan = planSandboxLibraryWrites(requestedLibraryFiles)
        if (libraryPlan.writes.length > 0) {
          const libraryRoot = path.resolve(live.cwd, ".library")
          const libraryPrefix = `${libraryRoot}${path.sep}`
          fs.mkdirSync(libraryRoot, { recursive: true, mode: 0o700 })
          for (const entry of libraryPlan.writes) {
            const resolvedPath = path.resolve(libraryRoot, entry.relativePath)
            if (!resolvedPath.startsWith(libraryPrefix)) continue
            const parentDir = path.dirname(resolvedPath)
            if (parentDir !== libraryRoot && !parentDir.startsWith(libraryPrefix)) continue
            fs.mkdirSync(parentDir, { recursive: true, mode: 0o700 })
            fs.writeFileSync(resolvedPath, entry.content, { encoding: "utf8", mode: 0o600 })
          }
          await chownSessionTree(turnIso, libraryRoot)
        }
      } catch (err) {
        recordNonFatalError("bridge-turn-runner", err, "materializeLibraryFiles")
      }
    }

    // Refresh /workspace/<session>/AGENTS.md whenever repos/hosts/branch changed or missing;
    // skip redundant git subprocesses on warm follow-ups ("Go" / "yes push") so dispatch is <5ms.
    const manifestStartMs = Date.now()
    const nextManifestSig = [
      readyRepos.join(","),
      requestedBranch,
      (liveDesktopHosts ?? []).map((h) => `${h.id}:${h.online ? 1 : 0}`).join(",")
    ].join("|")
    const manifestPath = path.join(live.cwd, "AGENTS.md")
    const needsManifestWrite =
      !isWarmFollowUp ||
      nextManifestSig !== live.manifestSignature ||
      !fs.existsSync(manifestPath)
    if (needsManifestWrite) {
      await writeWorkspaceManifest(
        live.cwd,
        repos,
        sessionGitEnv(live.sessionId, gitAuth),
        liveDesktopHosts,
        undefined,
        turnIso
      )
      live.manifestSignature = nextManifestSig
    }
    const manifestMs = Date.now() - manifestStartMs

    if (live.userStopped || live.shuttingDown) {
      return { readyRepos, checkpointRestored }
    }

    const runtimeReadyAfterBoot =
      live.harness !== "oa-worker" ? live.nativeDriver !== null : live.workerReady
    if (!runtimeReadyAfterBoot) {
      emitPhase(live, "starting_worker", "Starting agent runtime…")
    } else {
      emitPhase(live, "waiting_for_model", "Waiting for model…", shortModelName(live.model))
    }

    if (!live.baselineCaptured && !live.shuttingDown) {
      live.baselineCaptured = true
      await enqueueTurnGitCheckpoint(live, CHECKPOINT_BASELINE_TURN, true)
    }
    const effectiveTask =
      !isResume && checkpointRestored && checkpointRestored.appliedRepos.length > 0
        ? `[Workspace restored from previous turn checkpoint (${checkpointRestored.appliedRepos.join(", ")}) — run git status if needed before committing/pushing]\n\n${task}`
        : task
    await dispatchToActiveRuntime({
      effectiveTask,
      pinned: taskPinned,
      memoryDoc: requestedMemory || undefined,
      recall: taskRecall as ReadonlyArray<{ readonly task: string; readonly reply: string }> | undefined,
      gated: taskGated,
      model: taskModel,
      effort: taskEffort,
      mode: taskMode
    })
    bridgeLogInfo(
      `[bridge] turn_warmup session=${sessionId} bootSandbox=true fastPath=${isWarmFollowUp} loadDesktopHosts=${shouldLoadDesktopHosts} source=${decisionSource} totalMs=${Date.now() - warmupStartMs} reposMs=${reposMs} hostsMs=${hostsMs} manifestMs=${manifestMs} missing=${missingRepos.length} workerReady=${live.workerReady}`
    )
    return { readyRepos, checkpointRestored }
  }

  // Return HTTP 202 immediately when heavy repository cloning/setup is needed so Vercel
  // POST /api/sessions/:id/turn never blocks 15-30s+ or returns 503 Gateway Timeout while
  // the sandbox container hydrates repos asynchronously (Cloud Run has --no-cpu-throttling).
  const shouldHydrateAsync =
    !isResume &&
    shouldBootWorkspace &&
    (missingRepos.length > 0 ||
      (typeof setupCommand === "string" && setupCommand.trim().length > 0 && !live.setupRan))

  if (shouldHydrateAsync) {
    sendJson(res, 202, {
      ok: true,
      cwd: live.cwd,
      repos: [],
      asyncHydration: true,
      bootSandbox: true,
      turnId: live.currentTurnId,
      resumed: false,
      bridgePersists: bridgePersistsNow
    })
    void runWorkspaceBootAndDispatch().catch((err) => {
      const msg = err instanceof Error ? err.message : String(err)
      bridgeLogError(`[bridge] async workspace boot failed session=${sessionId}: ${msg}`)
      live.running = false
      recordAndBroadcastLine(
        live,
        JSON.stringify({
          kind: "ended",
          ending: "failed",
          text: `Workspace preparation failed: ${msg}`
        })
      )
      schedulePersistFlush(live, true)
    })
    return
  }

  const result = await runWorkspaceBootAndDispatch()
  sendJson(res, 202, {
    ok: true,
    cwd: live.cwd,
    repos: result.readyRepos,
    bootSandbox: true,
    turnId: live.currentTurnId,
    resumed: isResume,
    ...(result.checkpointRestored !== undefined
      ? { checkpointRestored: result.checkpointRestored }
      : {}),
    bridgePersists: bridgePersistsNow
  })
}
