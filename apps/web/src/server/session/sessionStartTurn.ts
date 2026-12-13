import { Duration, Effect } from "effect"
import {
  prepareDirectSimpleChatStream,
  startPreparedDirectSimpleChat
} from "./directSimpleChat.ts"
import type { StartTurnRequest } from "@openagentsinc/shared/api.ts"
import { settleMessageActivity } from "@openagentsinc/shared/activity-fold.ts"
import { isCanonicalAgentQModelId } from "@openagentsinc/shared/agent-q-routing.ts"
import { defaultCapabilitiesForRuntimeKind } from "@openagentsinc/shared/agent-runtimes.ts"
import {
  buildMultiplayerPinnedContext,
  buildRecallHistory,
  collectMessageParticipants,
  formatMultiplayerSpeakerTask,
  hasMultipleMessageAuthors,
  makeTurnId,
  SB_MAX_PER_ACCT
} from "@openagentsinc/shared/cloud-wire.ts"
import {
  buildTaskWithComposerContext,
  COMPOSER_CONTEXT_TOOL_NAME,
  encodeComposerContextToolArgs,
  stripFileAttachmentExtractedTextForEvent
} from "@openagentsinc/shared/composer.ts"
import {
  buildPortableHandoff,
  buildPortableHandoffFromMessages,
  resolveConfiguredHandoffTokenCap
} from "@openagentsinc/shared/context-handoff.ts"
import {
  isManagedProviderAccountId,
  STARTER_CREDIT_DOLLARS
} from "@openagentsinc/shared/credits.ts"
import { resolveEffectiveBillingTarget } from "../resolveEffectiveBillingTarget.ts"
import {
  formatDesktopGpuSummary,
  matchHostLocalRepos,
  parseDesktopHostTelemetry
} from "@openagentsinc/shared/desktop-host.ts"
import {
  createGoalState,
  normalizeGoalSpec,
  parseGoalCommand
} from "@openagentsinc/shared/goal-verification.ts"
import { stripInternalCoordinatorPreamble } from "@openagentsinc/shared/project-chats.ts"
import {
  buildSandboxLibraryFiles,
  type SandboxLibraryFile
} from "@openagentsinc/shared/project-library-files.ts"
import { MANAGED_PROVIDER_ACCOUNT_ID } from "@openagentsinc/shared/provider-accounts.ts"
import type { ProviderHarness } from "@openagentsinc/shared/provider-adapter-core.ts"
import {
  decideSandboxBoot,
  type ActiveRunSummary,
  type RoutingDesktopHostContext,
  type TurnExecutionRoute
} from "@openagentsinc/shared/sandbox-boot-decision.ts"
import {
  isTurnActivityStale,
  TURN_STATE_FAILED,
  type DurableTurnRequest,
  type WorkspaceCheckpoint
} from "@openagentsinc/shared/turn-recovery.ts"
import {
  appendExtraPinnedContext,
  ATTACHMENTS_TOOL_NAME,
  buildPersistedAttachments,
  defaultImagePrompt,
  encodeAttachmentsToolArgs,
  formatPinnedMemoryContext,
  formatPinnedProjectContext,
  MAX_PINNED_CONTEXT_BYTES,
  sanitizeImageAttachments,
  type ChatMessage,
  type ContextChipRecord,
  type FileAttachmentRef,
  type MessageAuthor,
  type SessionSnapshot
} from "@openagentsinc/shared/wire.ts"
import {
  MAX_DOCUMENT_ATTACHMENTS,
  type DocumentAttachmentWire
} from "@openagentsinc/shared/wire-encode.ts"
import type { RecallPair, SandboxBridgeError } from "../SandboxBridge.ts"
import { loadAllConversationEvents } from "../SessionEventStore.ts"
import { generateConversationTitle } from "../TitleGenerator.ts"
import {
  resolveAccount,
  resolveKind,
  type SessionContext,
  type SessionHubDeps,
  SessionHubError,
  sessionKey,
  type StartTurnInput
} from "./sessionHubTypes.ts"
import type { SessionStateManager } from "./sessionStateManager.ts"
import type { SessionTurnContextHelpers } from "./sessionTurnContext.ts"
import type { SessionWorkerSupervisor } from "./sessionWorkerSupervisor.ts"

export const createStartTurnHandler = (
  deps: SessionHubDeps,
  turnCtx: SessionTurnContextHelpers,
  stateMgr: SessionStateManager,
  workerSup: SessionWorkerSupervisor
) => {
  const {
    store,
    backend,
    desktopHostHubOpt,
    teamProjectStore,
    projectWorkspaceStore,
    agentRuntimeStoreOpt,
    creditLedgerOpt,
    uploadStoreOpt,
    sessions
  } = deps

  return Effect.fn("SessionHub.startTurn")(function*(
    sessionId: string,
    req: StartTurnInput,
    ctx?: SessionContext | undefined
  ): Effect.fn.Return<SessionSnapshot, SessionHubError> {
      const rawTask = req.task.trim()
      const attachments = sanitizeImageAttachments(req.attachments)
      const rawFileAttachments: ReadonlyArray<FileAttachmentRef> = req.fileAttachments ?? []
      const contextChips: ReadonlyArray<ContextChipRecord> = req.contextChips ?? []
      const accountId = resolveAccount(ctx)
      const kind = resolveKind(ctx)
      const callbackUrl = ctx?.callbackUrl
      const resolvedFileAttachments: ReadonlyArray<FileAttachmentRef> =
        rawFileAttachments.length > 0 && uploadStoreOpt._tag === "Some"
          ? yield* uploadStoreOpt.value.resolveAttachmentsForTurn(
              accountId,
              sessionId,
              rawFileAttachments
            )
          : rawFileAttachments

      // Resolve raw PDF bytes (up to 2 PDFs <= 6 MiB each) for native multimodal worker dispatch
      // and sandbox `.openagents/attachments/` materialization — NEVER persisted in Convex events.
      const documentAttachments: Array<DocumentAttachmentWire> = []
      const MAX_INLINE_PDF_BYTES = 6 * 1024 * 1024
      if (resolvedFileAttachments.length > 0) {
        for (const ref of resolvedFileAttachments) {
          if (documentAttachments.length >= MAX_DOCUMENT_ATTACHMENTS) break
          if (ref.status === "error") continue
          const isPdf =
            ref.category === "pdf" ||
            ref.mimeType.trim().toLowerCase() === "application/pdf" ||
            ref.name.trim().toLowerCase().endsWith(".pdf")
          if (!isPdf) continue
          if (typeof ref.dataBase64 === "string" && ref.dataBase64.trim().length > 0) {
            const clean = ref.dataBase64.replace(/^data:[^;]+;base64,/i, "").trim()
            if (clean.length > 0 && clean.length <= 8_500_000) {
              documentAttachments.push({
                name: ref.name,
                mimeType: "application/pdf",
                data: clean,
                sizeBytes: ref.sizeBytes
              })
            }
            continue
          }
          if (uploadStoreOpt._tag === "Some") {
            const lookupId = ref.uploadId ?? ref.id
            const rawDoc = yield* uploadStoreOpt.value
              .readUploadBytes(accountId, sessionId, lookupId)
              .pipe(Effect.orElseSucceed(() => null))
            if (rawDoc && rawDoc.bytes.byteLength > 0 && rawDoc.bytes.byteLength <= MAX_INLINE_PDF_BYTES) {
              documentAttachments.push({
                name: rawDoc.name || ref.name,
                mimeType: "application/pdf",
                data: Buffer.from(rawDoc.bytes).toString("base64"),
                sizeBytes: rawDoc.bytes.byteLength
              })
            }
          }
        }
      }
      if (
        rawTask.length === 0 &&
        attachments.length === 0 &&
        resolvedFileAttachments.length === 0 &&
        contextChips.length === 0
      ) {
        return yield* Effect.fail(new SessionHubError("task must be non-empty", 400))
      }
      const baseTask =
        rawTask.length > 0
          ? rawTask
          : attachments.length > 0
            ? defaultImagePrompt(attachments.length)
            : "Analyze the attached files and context."
      const task = buildTaskWithComposerContext({
        prompt: baseTask,
        contextChips,
        fileAttachments: resolvedFileAttachments
      })
      const persistedAttachments = buildPersistedAttachments(attachments)
      const persistedFileAttachments =
        stripFileAttachmentExtractedTextForEvent(resolvedFileAttachments)
      const hasRichComposerContext =
        persistedFileAttachments.length > 0 || contextChips.length > 0
      const persistedAttachmentsJson = hasRichComposerContext
        ? encodeComposerContextToolArgs({
            attachments: persistedAttachments,
            fileAttachments: persistedFileAttachments,
            contextChips
          })
        : encodeAttachmentsToolArgs(attachments)
      const persistedContextToolName = hasRichComposerContext
        ? COMPOSER_CONTEXT_TOOL_NAME
        : ATTACHMENTS_TOOL_NAME

      const preExistingConv = yield* store
        .getConversation(accountId, sessionId)
        .pipe(Effect.orElseSucceed(() => null))
      const preOwnerAccount = preExistingConv?.account ?? accountId
      const preManaged = sessions.get(sessionKey(preOwnerAccount, sessionId))

      const effectiveExecutionTarget: "cloud" | "desktop" | undefined =
        req.executionTarget ??
        preManaged?.activeExecutionTarget ??
        preExistingConv?.executionTarget
      const effectiveDesktopHostId: string | undefined =
        (req.desktopHostId && req.desktopHostId.trim().length > 0
          ? req.desktopHostId.trim()
          : undefined) ??
        (effectiveExecutionTarget === "desktop"
          ? (preManaged?.activeDesktopHostId ?? preExistingConv?.desktopHostId ?? undefined)
          : undefined)
      const effectiveBranchName: string | undefined =
        (req.branchName && req.branchName.trim().length > 0
          ? req.branchName.trim()
          : undefined) ??
        preManaged?.activeBranchName ??
        preExistingConv?.branchName

      const requestedProviderAccountId =
        req.providerAccountId?.trim() ||
        preManaged?.activeProviderAccountId ||
        MANAGED_PROVIDER_ACCOUNT_ID
      const requestedHarness: ProviderHarness =
        req.harness ?? preManaged?.activeHarness ?? "oa-worker"
      const isRequestedLocalTarget =
        backend.mode === "local_worker" ||
        req.local === true ||
        effectiveExecutionTarget === "desktop" ||
        Boolean(effectiveDesktopHostId && effectiveDesktopHostId.length > 0)
      let preResolvedBillingTeamId: string | undefined
      if (
        creditLedgerOpt._tag === "Some" &&
        creditLedgerOpt.value.enforceBalance &&
        isManagedProviderAccountId(requestedProviderAccountId) &&
        accountId.trim().length > 0 &&
        accountId !== "dev-local" &&
        accountId !== "local"
      ) {
        const preProjectId =
          (req.projectId && req.projectId.trim().length > 0 ? req.projectId.trim() : undefined) ??
          preExistingConv?.projectId
        const preProject =
          preProjectId && teamProjectStore._tag === "Some"
            ? yield* teamProjectStore.value
                .getProject(accountId, preProjectId)
                .pipe(Effect.orElseSucceed(() => null))
            : null
        const preCandidateTeamId =
          (preProject?.teamId && preProject.teamId.trim().length > 0
            ? preProject.teamId.trim()
            : undefined) ??
          (preExistingConv?.teamId && preExistingConv.teamId.trim().length > 0
            ? preExistingConv.teamId.trim()
            : undefined) ??
          (req.teamId && req.teamId.trim().length > 0 ? req.teamId.trim() : undefined)
        const resolvedBilling = yield* resolveEffectiveBillingTarget({
          accountId,
          email: ctx?.email,
          organizationId: ctx?.organizationId,
          requestedTeamId: preCandidateTeamId,
          strictTeamMembership: false,
          teamProjectStore: teamProjectStore._tag === "Some" ? teamProjectStore.value : null,
          creditLedger: creditLedgerOpt.value
        })
        const billingTeamId = resolvedBilling.ok ? resolvedBilling.billingTeamId : undefined
        preResolvedBillingTeamId = billingTeamId
        const summary =
          resolvedBilling.ok && resolvedBilling.summary !== null
            ? resolvedBilling.summary
            : yield* creditLedgerOpt.value.getAccountSummary(accountId)
        if (summary.balanceUsdMicros <= 0) {
          const expired = Boolean(summary.starterGrant?.expired)
          return yield* Effect.fail(
            new SessionHubError(
              billingTeamId
                ? "This team's OpenAgents credit balance is $0.00."
                : summary.starterClaimed
                  ? expired
                    ? `Your $${STARTER_CREDIT_DOLLARS} starter credits have expired.`
                    : "Your OpenAgents credit balance is $0.00."
                  : "Your OpenAgents credit balance is $0.00.",
              402
            )
          )
        }
      }
      const providerExecution = yield* turnCtx.resolveProviderExecutionForTurn({
        accountId,
        providerAccountId: requestedProviderAccountId,
        harness: requestedHarness,
        target: isRequestedLocalTarget ? "local" : "cloud",
        callbackUrl
      })

      const { managed, worker: attachedWorker, useDirect } = yield* workerSup.ensureAttachedOrDirect(
        accountId,
        kind,
        sessionId,
        req.cwd,
        {
          callbackUrl,
          preferDirectIfIdle: Boolean(callbackUrl && callbackUrl.length > 0)
        }
      )
      const sessionOwnerAccountId = managed.accountId
      managed.activeProviderAccountId = requestedProviderAccountId
      managed.activeProviderLabel =
        providerExecution !== undefined
          ? providerExecution.provider === "anthropic"
            ? "Claude"
            : providerExecution.provider === "openai"
              ? "OpenAI / Codex"
              : providerExecution.provider === "google"
                ? "Google / Gemini"
                : "OpenAgents Managed"
          : "OpenAgents Managed"
      managed.activeHarness = requestedHarness
      managed.activeBillingTeamId = preResolvedBillingTeamId ?? null
      if (req.runtimeId !== undefined && req.runtimeId.trim().length > 0) {
        const cleanRuntimeId = req.runtimeId.trim()
        const lookedUpRuntime =
          agentRuntimeStoreOpt._tag === "Some"
            ? yield* agentRuntimeStoreOpt.value
                .getRuntime(accountId, cleanRuntimeId)
                .pipe(Effect.orElseSucceed(() => null))
            : null
        managed.activeRuntimeId = cleanRuntimeId
        managed.activeRuntimeKind =
          req.runtimeKind ?? lookedUpRuntime?.kind ?? managed.activeRuntimeKind
        managed.activeRuntimeLabel =
          req.runtimeLabel?.trim() || lookedUpRuntime?.displayName || managed.activeRuntimeLabel
        managed.activeRuntimeCapabilities =
          lookedUpRuntime?.capabilities ??
          (managed.activeRuntimeKind !== null
            ? defaultCapabilitiesForRuntimeKind(
                managed.activeRuntimeKind,
                effectiveExecutionTarget === "desktop" ? "desktop" : "cloud"
              )
            : managed.activeRuntimeCapabilities)
        yield* stateMgr.publishEffect(managed, {
          ...managed.snapshot,
          seq: managed.snapshot.seq + 1,
          runtimeId: managed.activeRuntimeId,
          ...(managed.activeRuntimeKind !== null
            ? { runtimeKind: managed.activeRuntimeKind }
            : {}),
          ...(managed.activeRuntimeLabel !== null
            ? { runtimeLabel: managed.activeRuntimeLabel }
            : {}),
          ...(managed.activeRuntimeCapabilities !== null
            ? { runtimeCapabilities: managed.activeRuntimeCapabilities }
            : {})
        })
      }
      if (effectiveExecutionTarget !== undefined) {
        managed.activeExecutionTarget = effectiveExecutionTarget
      }
      if (effectiveDesktopHostId !== undefined) {
        managed.activeDesktopHostId = effectiveDesktopHostId
      } else if (effectiveExecutionTarget === "cloud") {
        managed.activeDesktopHostId = null
      }
      if (effectiveBranchName !== undefined) {
        managed.activeBranchName = effectiveBranchName
      }

      if (attachedWorker && attachedWorker.mode === "unattached") {
        return yield* attachedWorker
          .sendTask({
            ...req,
            task,
            ...(attachments.length > 0 ? { attachments: [...attachments] } : {}),
            session: sessionId,
            cwd: req.cwd || managed.snapshot.cwd
          })
          .pipe(
            Effect.mapError((e: SandboxBridgeError) => new SessionHubError(e.message, e.status)),
            Effect.as(managed.snapshot)
          )
      }

      const convMeta = yield* store
        .getConversation(accountId, sessionId)
        .pipe(Effect.orElseSucceed(() => null))
      const reqTeamId =
        req.teamId && req.teamId.trim().length > 0 ? req.teamId.trim() : undefined
      const activeProjectId =
        (req.projectId && req.projectId.trim().length > 0 ? req.projectId.trim() : undefined) ??
        convMeta?.projectId
      const activeProject =
        activeProjectId && teamProjectStore._tag === "Some"
          ? yield* teamProjectStore.value
              .getProject(accountId, activeProjectId)
              .pipe(Effect.orElseSucceed(() => null))
          : null
      const candidateTeamId = activeProject?.teamId ?? convMeta?.teamId ?? reqTeamId ?? null
      const activeTeam =
        candidateTeamId && teamProjectStore._tag === "Some"
          ? yield* teamProjectStore.value
              .getTeam(accountId, candidateTeamId)
              .pipe(
                Effect.map((d) => d?.team ?? null),
                Effect.orElseSucceed(() => null)
              )
          : null
      const activeTeamId =
        activeTeam !== null
          ? activeTeam.id
          : (activeProject?.teamId ??
            convMeta?.teamId ??
            (teamProjectStore._tag === "None" ? (reqTeamId ?? null) : null))

      const needsProjectMeta = activeProject !== null && !convMeta?.projectId
      const needsTeamMeta = activeTeamId !== null && !convMeta?.teamId
      if (needsProjectMeta || needsTeamMeta) {
        yield* store
          .updateConversationMeta(accountId, sessionId, {
            ...(activeProject !== null ? { projectId: activeProject.id } : {}),
            ...(activeTeamId !== null ? { teamId: activeTeamId, isShared: true } : {})
          })
          .pipe(Effect.ignore)
        yield* stateMgr.publishEffect(managed, {
          ...managed.snapshot,
          seq: managed.snapshot.seq + 1,
          ...(activeProject !== null ? { projectId: activeProject.id } : {}),
          ...(activeTeamId !== null ? { teamId: activeTeamId } : {})
        })
      }

      const cur = managed.snapshot
      const nextTurn = cur.activeTurn + 1
      const turnId = makeTurnId()
      managed.currentTurnId = turnId
      const cwd = req.cwd && req.cwd.length > 0 ? req.cwd : cur.cwd

      if (req.goalSpec !== undefined) {
        const normalizedSpec = normalizeGoalSpec(req.goalSpec, {
          ...(activeProject !== null ? { projectId: activeProject.id } : {}),
          ...(req.goalSpec.requirePushed === true && req.branchName
            ? { expectedBranch: req.branchName }
            : {}),
          ...(cwd ? { cwd } : {})
        })
        if (
          managed.goalState === null ||
          managed.goalState.spec.goalId !== normalizedSpec.goalId ||
          managed.goalState.status === "complete" ||
          managed.goalState.status === "failed"
        ) {
          managed.goalState = createGoalState(normalizedSpec)
        } else {
          managed.goalState = {
            ...managed.goalState,
            spec: normalizedSpec,
            status: "active",
            updatedAt: Date.now()
          }
        }
      } else {
        const parsedGoal = parseGoalCommand(rawTask, {
          source: "slash_goal",
          ...(activeProject !== null ? { projectId: activeProject.id } : {}),
          ...(cwd ? { cwd } : {})
        })
        if (parsedGoal !== null) {
          if (parsedGoal.kind === "clear") {
            managed.goalState = null
          } else if (parsedGoal.kind === "pause" && managed.goalState !== null) {
            managed.goalState = {
              ...managed.goalState,
              status: "blocked",
              reason: "Paused by user.",
              updatedAt: Date.now()
            }
          } else if (parsedGoal.kind === "resume" && managed.goalState !== null) {
            managed.goalState = {
              ...managed.goalState,
              status: "active",
              updatedAt: Date.now()
            }
          } else if (parsedGoal.kind === "start") {
            managed.goalState = createGoalState(parsedGoal.spec)
          }
        } else if (managed.goalState !== null && managed.goalState.status === "blocked") {
          managed.goalState = {
            ...managed.goalState,
            status: "active",
            updatedAt: Date.now()
          }
        }
      }

      if (managed.goalState !== null && managed.goalState.status === "active") {
        managed.goalState = {
          ...managed.goalState,
          turnsUsed: managed.goalState.turnsUsed + 1,
          updatedAt: Date.now()
        }
      }
      const isLocalWorker = attachedWorker?.mode === "local_worker"
      const defaultCloudModel =
        (process.env["OA_DEFAULT_MODEL"] ?? "").trim() || "google/gemini-4-neon"
      const requestedModel =
        req.model && req.model.trim().length > 0
          ? req.model.trim()
          : activeProject?.defaultModel && activeProject.defaultModel.trim().length > 0
            ? activeProject.defaultModel.trim()
            : cur.model && cur.model.trim().length > 0
              ? cur.model.trim()
              : defaultCloudModel
      // Agent Q (`agent-q/agent-q`) is the canonical client-facing model ID (#14457).
      // Local Electron/Desktop workers execute it directly on local Qwen4 (`psionic-qwen4-serve`);
      // hosted cloud sandboxes & direct cloud chat resolve it to the configured cloud model
      // so the cloud worker never fails with "Model unavailable: agent-q/agent-q".
      const resolvedModel =
        !isLocalWorker && isCanonicalAgentQModelId(requestedModel)
          ? defaultCloudModel
          : requestedModel
      const speakerName =
        ctx?.label?.trim() ||
        (ctx?.email?.trim() ? ctx.email.trim().split("@")[0] ?? "" : "")
      const speakerAuthor: MessageAuthor | undefined =
        speakerName.length > 0
          ? {
              accountId,
              name: speakerName,
              ...(ctx?.email?.trim() ? { email: ctx.email.trim() } : {})
            }
          : undefined
      const isMultiplayer = Boolean(
        activeTeamId ||
          preExistingConv?.teamId ||
          preExistingConv?.isShared ||
          cur.teamId ||
          cur.isShared ||
          hasMultipleMessageAuthors(cur.messages, accountId)
      )
      const baseRecall = buildRecallHistory(cur.messages, { includeAuthors: isMultiplayer })
      const completedPriorMessages = cur.messages.filter(
        (m) => m.role === "assistant" && !m.streaming
      ).length
      const priorTurnCount = Math.max(baseRecall.length, completedPriorMessages)
      const hasPriorHistory = priorTurnCount > 0 || cur.messages.some((m) => !m.streaming)
      const pinnedMemory = yield* turnCtx.resolvePinnedMemoryContext({
        accountId,
        ...(activeProject !== null ? { projectId: activeProject.id } : {}),
        ...(activeTeamId ? { teamId: activeTeamId } : {}),
        query: task,
        memoryProxyAvailable: backend.mode === "remote_sandbox"
      })
      let pinnedContext = ""
      let projectLibraryFiles: ReadonlyArray<SandboxLibraryFile> = []
      if (activeProject !== null) {
        const wsBundle =
          projectWorkspaceStore._tag === "Some"
            ? yield* projectWorkspaceStore.value
                .getWorkspace(accountId, activeProject.id)
                .pipe(Effect.orElseSucceed(() => null))
            : null
        if (wsBundle && wsBundle.libraryItems.length > 0) {
          projectLibraryFiles = buildSandboxLibraryFiles(wsBundle.libraryItems)
        }
        const liveMcp = yield* turnCtx.resolveLiveProjectMcpContext(
          accountId,
          activeProject.id,
          wsBundle?.connectors ?? []
        )
        pinnedContext = formatPinnedProjectContext({
          projectName: activeProject.name,
          goal: activeProject.goal,
          instructions: activeProject.instructions,
          memoryDoc: req.memoryDoc !== undefined ? req.memoryDoc : activeProject.memoryDoc,
          ...(pinnedMemory !== undefined ? { memory: pinnedMemory } : {}),
          libraryItems: wsBundle?.libraryItems,
          liveConnectors: liveMcp.liveConnectors,
          mcpProxyAvailable: liveMcp.mcpProxyAvailable,
          ...(req.extraPinnedContext !== undefined
            ? { extraContext: req.extraPinnedContext }
            : {})
        })
      } else if (pinnedMemory !== undefined) {
        pinnedContext = appendExtraPinnedContext(
          formatPinnedMemoryContext({
            ...pinnedMemory,
            maxBytes: MAX_PINNED_CONTEXT_BYTES
          }),
          req.extraPinnedContext,
          MAX_PINNED_CONTEXT_BYTES
        )
      } else if (req.extraPinnedContext !== undefined) {
        pinnedContext = appendExtraPinnedContext(
          "",
          req.extraPinnedContext,
          MAX_PINNED_CONTEXT_BYTES
        )
      }
      if (isMultiplayer && speakerAuthor !== undefined) {
        const multiplayerContext = buildMultiplayerPinnedContext(
          collectMessageParticipants(cur.messages, speakerAuthor),
          speakerAuthor
        )
        pinnedContext = appendExtraPinnedContext(
          pinnedContext,
          multiplayerContext,
          MAX_PINNED_CONTEXT_BYTES
        )
      }
      if (activeTeam !== null) {
        const teamDocsHint = [
          "## Team Docs (Living Collaborative Documents)",
          `Active team: ${activeTeam.name} (teamId: \`${activeTeam.id}\`).`,
          "You can read, create, and collaboratively edit this team's living docs without locking the user out using the OpenAgents MCP gateway tools (`openagents.docs.list`, `openagents.docs.get`, `openagents.docs.create`, `openagents.docs.edit`, `openagents.docs.update`) via the `openagents-gateway` MCP server or `oa-mcp call openagents.docs.<op> '<json>'`.",
          "Always call `openagents.docs.get` before `openagents.docs.edit` so edits build cleanly on the latest doc state, and share the returned `/teams/<teamId>/docs/<docId>` link."
        ].join("\n")
        pinnedContext = appendExtraPinnedContext(
          pinnedContext,
          teamDocsHint,
          MAX_PINNED_CONTEXT_BYTES
        )
      }
      const recall = baseRecall
      const persistedSessionEnvId =
        cur.environmentId && cur.environmentId.trim().length > 0
          ? cur.environmentId.trim()
          : undefined
      const fallbackEnvId =
        persistedSessionEnvId ??
        activeProject?.defaultEnvironmentId ??
        activeTeam?.defaultEnvironmentId ??
        undefined
      const effectiveReq: StartTurnRequest = {
        ...req,
        ...(req.environmentId === undefined && fallbackEnvId
          ? { environmentId: fallbackEnvId }
          : {}),
        ...(req.repos === undefined && activeProject && activeProject.repos.length > 0
          ? { repos: activeProject.repos }
          : {})
      }
      const resolvedSessionEnvId =
        effectiveReq.environmentId && effectiveReq.environmentId.trim().length > 0
          ? effectiveReq.environmentId.trim()
          : undefined
      const envConfig = yield* turnCtx.resolveTurnRepos(accountId, effectiveReq, {
        activeTeam,
        activeProject
      })

      const envRepoSlugs = (envConfig.repos ?? []).map((r) => r.slug)
      const hasWorkspaceTargets =
        envConfig.repos === undefined ||
        envConfig.repos.length > 0 ||
        Boolean(envConfig.setupCommand && envConfig.setupCommand.trim().length > 0)

      const recentExchange =
        baseRecall.length > 0
          ? {
              user: baseRecall[baseRecall.length - 1]!.task,
              assistant: baseRecall[baseRecall.length - 1]!.reply
            }
          : undefined

      let bootSandbox = true
      let loadDesktopHosts = true
      let loadPriorConversations = false
      let executionRoute: TurnExecutionRoute = "cloud_sandbox"
      let targetHostId: string | null = null
      let targetHostLabel: string | null = null
      let targetHostDetail: string | null = null

      if (isLocalWorker) {
        bootSandbox = true
        loadDesktopHosts = false
        executionRoute = "cloud_sandbox"
      } else if (
        effectiveExecutionTarget === "desktop" ||
        (effectiveDesktopHostId !== undefined && effectiveDesktopHostId.length > 0)
      ) {
        executionRoute = "connected_device"
        bootSandbox = false
        loadDesktopHosts = true
        const explicitHostId = effectiveDesktopHostId || null
        targetHostId = explicitHostId
        if (desktopHostHubOpt._tag === "Some") {
          const listed = yield* desktopHostHubOpt.value
            .listHosts(accountId)
            .pipe(
              Effect.timeoutOption(Duration.millis(1500)),
              Effect.map((opt) => (opt._tag === "Some" ? opt.value.hosts : null)),
              Effect.orElseSucceed(() => null)
            )
          if (listed !== null) {
            const matched =
              (explicitHostId ? listed.find((h) => h.id === explicitHostId) : undefined) ??
              listed.find((h) => h.online)
            if (matched) {
              targetHostId = matched.id
              targetHostLabel = matched.label || matched.hostname || matched.id.slice(0, 12)
              const tel = parseDesktopHostTelemetry(matched.capabilities)
              targetHostDetail =
                formatDesktopGpuSummary(tel.gpu) ?? `${matched.platform}/${matched.arch}`
            }
          }
        }
      } else if (managed.sandboxBooted) {
        bootSandbox = true
        loadDesktopHosts = effectiveExecutionTarget !== "cloud"
        executionRoute = "cloud_sandbox"
      } else {
        const forceCloudOnly = effectiveExecutionTarget === "cloud"
        const nowMs = Date.now()
        const activeRunsList: Array<ActiveRunSummary> = []
        const delegatedByHost: Record<string, number> = {}
        let cloudSandboxActive = 0
        for (const other of sessions.values()) {
          if (
            (other.accountId !== accountId && other.accountId !== sessionOwnerAccountId) ||
            other.sessionId === sessionId
          ) {
            continue
          }
          const isOtherActive =
            (other.snapshot.status === "running" ||
              other.snapshot.status === "waiting_approval") &&
            !isTurnActivityStale(other.lastEventAtMs || other.activeTurnStartedAtMs, {
              nowMs,
              waitingApproval: other.snapshot.status === "waiting_approval"
            })
          if (!isOtherActive) continue
          const otherRoute: TurnExecutionRoute | "unknown" =
            other.activeRoute ?? (other.sandboxBooted ? "cloud_sandbox" : "unknown")
          if (
            otherRoute === "cloud_sandbox" ||
            otherRoute === "hybrid_cloud_and_device" ||
            otherRoute === "unknown"
          ) {
            cloudSandboxActive += 1
          }
          if (other.activeTargetHostId) {
            delegatedByHost[other.activeTargetHostId] =
              (delegatedByHost[other.activeTargetHostId] ?? 0) + 1
          }
          activeRunsList.push({
            sessionId: other.sessionId,
            title: other.snapshot.title || undefined,
            route: otherRoute,
            targetHostLabel: other.activeTargetHostLabel || undefined,
            ageSeconds:
              other.activeTurnStartedAtMs > 0
                ? Math.max(0, Math.round((nowMs - other.activeTurnStartedAtMs) / 1000))
                : undefined
          })
        }

        let routingHosts: ReadonlyArray<RoutingDesktopHostContext> | undefined =
          forceCloudOnly ? [] : undefined
        if (!forceCloudOnly && desktopHostHubOpt._tag === "Some") {
          const listed = yield* desktopHostHubOpt.value
            .listHosts(accountId)
            .pipe(
              Effect.timeoutOption(Duration.millis(1500)),
              Effect.map((opt) => (opt._tag === "Some" ? opt.value.hosts : null)),
              Effect.orElseSucceed(() => null)
            )
          if (listed !== null) {
            routingHosts = listed.map((h) => {
              const tel = parseDesktopHostTelemetry(h.capabilities)
              const hasTerminalGrant = h.activeGrants.some(
                (g) => g.revokedAtMs === null && g.expiresAtMs > nowMs && g.rights.includes("terminal")
              )
              const inFlightDelegated = delegatedByHost[h.id] ?? 0
              const combinedActive = Math.max(tel.activeRuns, inFlightDelegated)
              const spareCapacity =
                h.online && hasTerminalGrant ? Math.max(0, tel.maxRuns - combinedActive) : 0
              return {
                id: h.id,
                label: h.label || h.hostname || h.id.slice(0, 12),
                hostname: h.hostname,
                platform: h.platform,
                arch: h.arch,
                online: h.online,
                hasTerminalGrant,
                workspaceRoots: h.workspaceRoots,
                localRepos: matchHostLocalRepos(tel, h.workspaceRoots, envRepoSlugs),
                activeRuns: combinedActive,
                maxRuns: tel.maxRuns,
                spareCapacity,
                cpus: tel.cpus,
                load1m: tel.load1m,
                memFreeGb: tel.memFreeGb,
                memTotalGb: tel.memTotalGb,
                gpu: formatDesktopGpuSummary(tel.gpu),
                tools: tel.tools
              }
            })
          }
        }

        const decision = yield* Effect.promise(() =>
          decideSandboxBoot({
            message: task,
            environmentId: effectiveReq.environmentId,
            environmentRepos: envRepoSlugs,
            ...(activeProject
              ? {
                  projectName: activeProject.name,
                  ...(activeProject.goal && activeProject.goal.trim().length > 0
                    ? { projectGoal: activeProject.goal }
                    : {})
                }
              : {}),
            hasSetupCommand: Boolean(
              envConfig.setupCommand && envConfig.setupCommand.trim().length > 0
            ),
            sessionSandboxWarm: managed.sandboxBooted,
            hasConnectedDesktops: forceCloudOnly
              ? false
              : routingHosts !== undefined
                ? routingHosts.some((h) => h.online && h.hasTerminalGrant)
                : true,
            connectedHosts: routingHosts,
            activeRuns: {
              totalActive: activeRunsList.length,
              cloudSandboxActive,
              cloudSandboxLimit: SB_MAX_PER_ACCT,
              delegatedByHost,
              runs: activeRunsList
            },
            priorTurns: priorTurnCount,
            recentExchange
          })
        )
        executionRoute =
          forceCloudOnly &&
          (decision.route === "connected_device" || decision.route === "hybrid_cloud_and_device")
            ? "cloud_sandbox"
            : decision.route
        bootSandbox =
          hasWorkspaceTargets &&
          (executionRoute === "cloud_sandbox" ||
            executionRoute === "hybrid_cloud_and_device" ||
            decision.bootSandbox)
        loadDesktopHosts = forceCloudOnly ? false : decision.loadDesktopHosts
        loadPriorConversations = decision.loadPriorConversations
        targetHostId = forceCloudOnly ? null : decision.targetHostId
        targetHostLabel = forceCloudOnly ? null : decision.targetHostLabel
        if (!forceCloudOnly && targetHostId && routingHosts) {
          const matchedHost = routingHosts.find((h) => h.id === targetHostId)
          if (matchedHost) {
            targetHostDetail = matchedHost.gpu ?? `${matchedHost.platform}/${matchedHost.arch}`
          }
        }
        if (bootSandbox) {
          managed.sandboxBooted = true
        }
        yield* Effect.logInfo(
          `[session-hub] turn_route session=${sessionId} route=${executionRoute} target=${targetHostLabel ?? "none"} bootSandbox=${bootSandbox} hosts=${routingHosts?.length ?? -1} activeRuns=${activeRunsList.length} source=${decision.source} latencyMs=${decision.latencyMs}${decision.reason ? ` reason=${decision.reason}` : ""}`
        )
      }
      managed.activeRoute = executionRoute
      managed.activeTargetHostId = targetHostId
      managed.activeTargetHostLabel = targetHostLabel
      managed.activeTurnStartedAtMs = Date.now()

      const gitAuth = yield* turnCtx.resolveStoredGitAuth(accountId, ctx)

      let priorWorkspaceCheckpoint: WorkspaceCheckpoint | undefined =
        managed.pendingHandoffCheckpoint ?? undefined
      let priorWorkspaceCheckpointStorageId: string | undefined =
        managed.pendingHandoffCheckpointStorageId ?? undefined
      if (
        bootSandbox &&
        !isLocalWorker &&
        hasPriorHistory &&
        priorWorkspaceCheckpoint === undefined
      ) {
        const latestTurn = yield* store
          .getLatestTurn(accountId, sessionId)
          .pipe(Effect.orElseSucceed(() => null))
        const savedWs = latestTurn?.snapshot.workspace
        if (
          savedWs &&
          savedWs.repos.some(
            (r) => r.patch.length > 0 || r.untrackedFiles.length > 0 || r.truncated === true
          )
        ) {
          priorWorkspaceCheckpoint = savedWs
        }
        if (latestTurn?.checkpointStorageId) {
          priorWorkspaceCheckpointStorageId = latestTurn.checkpointStorageId
        }
      }

      let finalRecall: ReadonlyArray<RecallPair> = recall
      let forceRecallForTurn = false
      if (managed.forceNextRecall || managed.pendingHandoffRecall !== null) {
        const allEvents = yield* loadAllConversationEvents(
          store,
          managed.accountId,
          sessionId
        ).pipe(Effect.orElseSucceed(() => []))
        const handoffAttachments = [
          ...attachments.map((a) => ({ kind: "image", mimeType: a.mimeType })),
          ...resolvedFileAttachments.map((f) => ({ kind: f.category, mimeType: f.mimeType }))
        ]
        const handoffOpts = {
          sessionId,
          tokenBudget:
            managed.pendingHandoffTokenBudget ??
            resolveConfiguredHandoffTokenCap(process.env["OA_HANDOFF_TOKEN_CAP"]),
          ...(managed.pendingHandoffModelContextWindow !== null
            ? { modelContextWindow: managed.pendingHandoffModelContextWindow }
            : {}),
          newPromptText: task,
          ...(handoffAttachments.length > 0
            ? { newPromptAttachments: handoffAttachments }
            : {}),
          toModel: resolvedModel,
          toHarness: requestedHarness,
          ...(managed.pendingHandoffGitContext !== null
            ? { gitState: managed.pendingHandoffGitContext }
            : {})
        }
        const computedHandoff =
          allEvents.length > 0
            ? buildPortableHandoff(allEvents, handoffOpts)
            : buildPortableHandoffFromMessages(cur.messages, handoffOpts)
        if (computedHandoff.recallPairs.length > 0) {
          finalRecall = computedHandoff.recallPairs
          forceRecallForTurn = true
        } else if (managed.pendingHandoffRecall && managed.pendingHandoffRecall.length > 0) {
          finalRecall = managed.pendingHandoffRecall
          forceRecallForTurn = true
        }
      } else if (loadPriorConversations && !hasPriorHistory) {
        const priorList = yield* store
          .listConversations(accountId, { includeArchived: false, limit: 8 })
          .pipe(Effect.orElseSucceed(() => []))
        const otherConvs = priorList.filter((c) => c.id !== sessionId).slice(0, 4)
        if (otherConvs.length > 0) {
          const detailLines = yield* Effect.forEach(
            otherConvs.slice(0, 3),
            (c) =>
              store.listEvents(accountId, c.id, 0, 64).pipe(
                Effect.map((evs) => {
                  const title = (c.title || "Untitled chat").trim()
                  let lastUser = ""
                  let lastAsst = ""
                  for (const ev of evs) {
                    if (ev.kind === "user_message" && ev.text.trim().length > 0) {
                      lastUser = stripInternalCoordinatorPreamble(ev.text).trim()
                    } else if (
                      (ev.kind === "text_delta" || ev.kind === "completed") &&
                      ev.text.trim().length > 0
                    ) {
                      lastAsst =
                        ev.kind === "completed" ? ev.text.trim() : `${lastAsst}${ev.text}`
                    }
                  }
                  const uSnippet = lastUser.slice(0, 180).replace(/\s+/g, " ")
                  const aSnippet = lastAsst.trim().slice(0, 260).replace(/\s+/g, " ")
                  return [
                    `- **${title}** (id \`${c.id.slice(0, 8)}\`)`,
                    uSnippet ? `  - User: ${uSnippet}` : "",
                    aSnippet ? `  - Assistant: ${aSnippet}` : ""
                  ]
                    .filter(Boolean)
                    .join("\n")
                }),
                Effect.orElseSucceed(() => `- **${(c.title || "Untitled chat").trim()}**`)
              ),
            { concurrency: 3 }
          )
          const extraTitles = otherConvs
            .slice(3)
            .map((c) => `- **${(c.title || "Untitled chat").trim()}**`)
          const summaryBlock = [
            "[Recent Prior Conversations for This Account]",
            ...detailLines,
            ...extraTitles
          ].join("\n")
          finalRecall = [
            {
              task: summaryBlock,
              reply: "Noted. I can reference these recent conversations if helpful."
            },
            ...recall
          ]
        }
      }

      const durableRequest: DurableTurnRequest = {
        task,
        cwd,
        ...(req.gated !== undefined ? { gated: req.gated } : {}),
        ...(req.local !== undefined ? { local: req.local } : {}),
        ...(req.model !== undefined ? { model: req.model } : {}),
        ...(req.effort !== undefined ? { effort: req.effort } : {}),
        ...(req.mode !== undefined ? { mode: req.mode } : {}),
        ...(req.environmentId !== undefined ? { environmentId: req.environmentId } : {}),
        ...(requestedProviderAccountId !== MANAGED_PROVIDER_ACCOUNT_ID
          ? { providerAccountId: requestedProviderAccountId }
          : {}),
        ...(requestedHarness !== "oa-worker" ? { harness: requestedHarness } : {}),
        ...(envConfig.repos !== undefined
          ? {
              repos: envConfig.repos.map((r) => ({
                slug: r.slug,
                ref: r.ref,
                ...(r.dir !== undefined ? { dir: r.dir } : {})
              }))
            }
          : {}),
        ...(envConfig.setupCommand !== undefined
          ? { setupCommand: envConfig.setupCommand }
          : {}),
        ...(callbackUrl !== undefined ? { callbackUrl } : {}),
        ...(req.extraPinnedContext && req.extraPinnedContext.trim().length > 0
          ? { extraPinnedContext: req.extraPinnedContext.trim() }
          : {})
      }
      const dispatchedTask =
        isMultiplayer && speakerAuthor !== undefined
          ? formatMultiplayerSpeakerTask(task, speakerAuthor)
          : task
      const needsTeamDocTools =
        /\b(?:openagents\.docs\.[a-z_]+|docs_(?:list|get|create|edit|update)|doc_[a-f0-9]{8,})\b/i.test(
          task
        ) ||
        /\/teams\/[^/\s]+\/docs\/doc_[a-f0-9]+/i.test(task) ||
        (activeTeam !== null &&
          (/\b(?:team\s+docs?|living\s+docs?)\b/i.test(task) ||
            /\b(?:create|draft|write|edit|update|revise|read|open|append|add\s+to|summarize|review)\b[\s\S]{0,60}\b(?:doc|document)\b/i.test(
              task
            )))
      const needsGitHubTools =
        gitAuth !== undefined &&
        /\b(?:github(?:_[a-z_]+)?|pull\s*requests?|prs?\b|issues?\b|repos?|repositories|commits?|branches)\b/i.test(
          task
        )
      if ((needsTeamDocTools || needsGitHubTools) && executionRoute === "simple_chat") {
        executionRoute = "cloud_sandbox"
        managed.activeRoute = executionRoute
      }
      const canUseDirectSimpleChat =
        !isLocalWorker &&
        !needsTeamDocTools &&
        !needsGitHubTools &&
        executionRoute === "simple_chat" &&
        !bootSandbox &&
        !loadDesktopHosts &&
        attachments.length === 0 &&
        documentAttachments.length === 0 &&
        !(req.gated ?? false) &&
        requestedHarness === "oa-worker" &&
        requestedProviderAccountId === MANAGED_PROVIDER_ACCOUNT_ID
      const preparedDirectSimpleChat = canUseDirectSimpleChat
        ? yield* Effect.promise(() =>
            prepareDirectSimpleChatStream({
              managed,
              stateMgr,
              model: resolvedModel,
              task: dispatchedTask,
              memoryDoc:
                req.memoryDoc !== undefined
                  ? req.memoryDoc
                  : activeProject?.memoryDoc && activeProject.memoryDoc.trim().length > 0
                    ? activeProject.memoryDoc
                    : undefined,
              pinnedContext: pinnedContext.length > 0 ? pinnedContext : undefined,
              recall: finalRecall.length > 0 ? finalRecall : undefined
            })
          )
        : null
      const compute: "cloud" | "local" | "sandbox" = isLocalWorker
        ? "local"
        : preparedDirectSimpleChat !== null
          ? "cloud"
          : "sandbox"
      yield* store
        .recordTurnStart(accountId, {
          id: turnId,
          conversation: sessionId,
          request: durableRequest,
          compute,
          model: resolvedModel,
          sourceDevice: "web",
          workspace: cwd
        })
        .pipe(Effect.ignore)

      const shortModel = resolvedModel.includes("/")
        ? resolvedModel.slice(resolvedModel.indexOf("/") + 1)
        : resolvedModel
      const warmFollowUp = managed.sandboxBooted && baseRecall.length > 0
      const initialPhase =
        executionRoute === "connected_device" && targetHostLabel
          ? `Delegating to ${targetHostLabel}…`
          : executionRoute === "hybrid_cloud_and_device" && targetHostLabel
            ? `Starting sandbox & ${targetHostLabel}…`
            : executionRoute === "prior_conversation"
              ? "Recalling recent chats…"
              : !bootSandbox
                ? loadDesktopHosts
                  ? "Checking connected computers…"
                  : "Waiting for model…"
                : warmFollowUp
                  ? "Waiting for model…"
                  : "Starting sandbox…"
      const initialPhaseDetail =
        executionRoute === "connected_device" && targetHostDetail
          ? targetHostDetail
          : (((!bootSandbox && !loadDesktopHosts && executionRoute === "simple_chat") ||
              warmFollowUp) &&
              shortModel.trim().length > 0)
            ? shortModel.trim()
            : null
      const userMsgStopReason =
        executionRoute === "connected_device" && targetHostLabel
          ? `route:connected_device:${targetHostLabel}`
          : executionRoute === "hybrid_cloud_and_device" && targetHostLabel
            ? `route:hybrid:${targetHostLabel}`
            : executionRoute === "prior_conversation"
              ? "route:prior_conversation"
              : bootSandbox
                ? warmFollowUp
                  ? "warm_sandbox"
                  : ""
                : loadDesktopHosts
                  ? "desktop_only"
                  : "chat_only"

      managed.nextMsgSeq += 1
      const userMsg: ChatMessage = {
        id: `msg-${managed.nextMsgSeq}`,
        role: "user",
        turn: nextTurn,
        thinking: "",
        text: rawTask,
        ...(speakerAuthor !== undefined ? { author: speakerAuthor } : {}),
        ...(persistedAttachments.length > 0 ? { attachments: [...persistedAttachments] } : {}),
        ...(persistedFileAttachments.length > 0
          ? { fileAttachments: [...persistedFileAttachments] }
          : {}),
        ...(contextChips.length > 0 ? { contextChips: [...contextChips] } : {}),
        tools: [],
        ending: null,
        streaming: false
      }
      yield* stateMgr.publishEffect(managed, {
        ...cur,
        seq: cur.seq + 1,
        status: "running",
        activeTurn: nextTurn,
        cwd,
        model: resolvedModel,
        providerAccountId: requestedProviderAccountId,
        providerLabel: managed.activeProviderLabel,
        harness: requestedHarness,
        ...(effectiveExecutionTarget !== undefined
          ? { executionTarget: effectiveExecutionTarget }
          : {}),
        ...(effectiveDesktopHostId !== undefined
          ? { desktopHostId: effectiveDesktopHostId }
          : effectiveExecutionTarget === "cloud"
            ? { desktopHostId: null }
            : {}),
        ...(effectiveBranchName !== undefined ? { branchName: effectiveBranchName } : {}),
        messages: [...cur.messages, userMsg],
        pendingPermit: null,
        lastError: null,
        phase: initialPhase,
        phaseDetail: initialPhaseDetail,
        ...(resolvedSessionEnvId !== undefined ? { environmentId: resolvedSessionEnvId } : {}),
        ...(activeProject !== null
          ? {
              projectId: activeProject.id,
              ...(activeProject.teamId ? { teamId: activeProject.teamId } : {})
            }
          : {})
      })

      const effectiveUserToolArgs =
        hasRichComposerContext || resolvedSessionEnvId !== undefined || speakerAuthor !== undefined
          ? encodeComposerContextToolArgs({
              attachments: persistedAttachments,
              fileAttachments: persistedFileAttachments,
              contextChips,
              ...(resolvedSessionEnvId !== undefined
                ? { environmentId: resolvedSessionEnvId }
                : {}),
              ...(speakerAuthor !== undefined ? { author: speakerAuthor } : {})
            })
          : persistedAttachmentsJson
      const effectiveUserToolName =
        hasRichComposerContext || resolvedSessionEnvId !== undefined || speakerAuthor !== undefined
          ? COMPOSER_CONTEXT_TOOL_NAME
          : persistedContextToolName

      const appendedUserEv = yield* store
        .appendEvent(accountId, {
          conversation: sessionId,
          turn: turnId,
          event: {
            kind: "user_message",
            text: rawTask,
            ...(effectiveUserToolArgs !== undefined
              ? {
                  toolName: effectiveUserToolName,
                  toolArgs: effectiveUserToolArgs
                }
              : {}),
            ...(userMsgStopReason.length > 0 ? { stopReason: userMsgStopReason } : {})
          },
          compute,
          model: resolvedModel,
          costMsat: 0,
          sourceDevice: "web",
          workspace: cwd
        })
        .pipe(Effect.orElseSucceed(() => null))
      if (appendedUserEv && appendedUserEv.eventId > managed.lastDbEventId) {
        managed.lastDbEventId = appendedUserEv.eventId
        managed.lastEventAtMs = appendedUserEv.createdAtMs
      }

      if (managed.snapshot.title.trim().length === 0) {
        const titleSeed =
          rawTask.length > 0
            ? rawTask
            : persistedFileAttachments.length > 0
              ? persistedFileAttachments[0]!.name
              : contextChips.length > 0
                ? contextChips[0]!.label
                : attachments.length > 1
                  ? "Shared images"
                  : "Shared image"
        yield* Effect.tryPromise(() => generateConversationTitle(titleSeed)).pipe(
          Effect.flatMap((res) =>
            Effect.gen(function*() {
              const title = res.title.trim()
              if (title.length === 0 || managed.snapshot.title.trim().length > 0) return
              const latest = managed.snapshot
              yield* stateMgr.publishEffect(managed, {
                ...latest,
                seq: latest.seq + 1,
                title
              })
              yield* store
                .updateConversationMeta(sessionOwnerAccountId, sessionId, { title })
                .pipe(Effect.ignore)
            })
          ),
          Effect.ignore,
          Effect.forkIn(managed.scope)
        )
      }

      const taskPayload = {
        task: dispatchedTask,
        ...(attachments.length > 0 ? { attachments: [...attachments] } : {}),
        ...(documentAttachments.length > 0 ? { documentAttachments: [...documentAttachments] } : {}),
        session: sessionId,
        cwd,
        // Sandbox isolation (`x-oa-account-id` / `sessionIsolation`) and Convex persistence
        // are immutably bound to the canonical conversation owner (`managed.accountId`),
        // matching `attachWorker` (`GET /stream`) and `recoverDurableTurn`. Write access for
        // non-owner team writers (`accountId !== sessionOwnerAccountId`) is already enforced
        // by `assertSessionWriteAccess` above, and caller attribution stays in `speakerAuthor`.
        accountId: sessionOwnerAccountId,
        ...(activeProject !== null ? { projectId: activeProject.id } : {}),
        turnId,
        callbackUrl,
        ...(ctx?.requestOrigin ? { requestOrigin: ctx.requestOrigin } : {}),
        gated: req.gated ?? false,
        local: req.local,
        model: resolvedModel,
        effort: req.effort,
        mode: req.mode ?? "auto",
        ...(requestedProviderAccountId !== MANAGED_PROVIDER_ACCOUNT_ID
          ? { providerAccountId: requestedProviderAccountId }
          : {}),
        ...(requestedHarness !== "oa-worker" ? { harness: requestedHarness } : {}),
        ...(providerExecution !== undefined ? { providerExecution } : {}),
        ...(effectiveBranchName !== undefined ? { branchName: effectiveBranchName } : {}),
        ...(req.memoryDoc !== undefined
          ? { memoryDoc: req.memoryDoc }
          : activeProject?.memoryDoc && activeProject.memoryDoc.trim().length > 0
            ? { memoryDoc: activeProject.memoryDoc }
            : {}),
        ...(projectLibraryFiles.length > 0 ? { libraryFiles: projectLibraryFiles } : {}),
        repos: envConfig.repos ? [...envConfig.repos] : undefined,
        setupCommand: envConfig.setupCommand,
        gitAuth,
        recall: finalRecall.length > 0 ? finalRecall : undefined,
        ...(forceRecallForTurn ? { forceRecall: true } : {}),
        ...(pinnedContext.length > 0 ? { pinned: pinnedContext } : {}),
        ...(priorWorkspaceCheckpoint !== undefined
          ? { workspaceCheckpoint: priorWorkspaceCheckpoint }
          : {}),
        ...(priorWorkspaceCheckpointStorageId !== undefined
          ? { workspaceCheckpointStorageId: priorWorkspaceCheckpointStorageId }
          : {}),
        bootSandbox,
        loadDesktopHosts,
        executionRoute,
        targetHostId,
        targetHostLabel
      }

      const markTurnDispatchFailed = (
        err: SandboxBridgeError
      ): Effect.Effect<never, SessionHubError> =>
        Effect.gen(function*() {
          managed.activeRoute = null
          managed.activeTargetHostId = null
          managed.activeTargetHostLabel = null
          managed.activeTurnStartedAtMs = 0
          yield* store
            .updateTurnState(sessionOwnerAccountId, turnId, {
              state: TURN_STATE_FAILED,
              stopReason: "dispatch_failed",
              error: err.message
            })
            .pipe(Effect.ignore, Effect.forkIn(managed.scope))
          const latest = managed.snapshot
          yield* stateMgr.publishEffect(managed, {
            ...latest,
            seq: latest.seq + 1,
            status: "error",
            messages: latest.messages.map((m) =>
              m.streaming
                ? settleMessageActivity(m, {
                    ending: "failed",
                    nowMs: Date.now(),
                    markUnfinishedInterrupted: true
                  })
                : m
            ),
            lastError: err.message,
            phase: null,
            phaseDetail: null
          })
          return yield* Effect.fail(new SessionHubError(err.message, err.status))
        })

      if (preparedDirectSimpleChat !== null) {
        startPreparedDirectSimpleChat(preparedDirectSimpleChat, {
          managed,
          stateMgr,
          model: resolvedModel
        })
      } else {
        if (useDirect && backend.direct) {
          yield* backend.direct
            .sendTask(sessionId, taskPayload)
            .pipe(Effect.catch(markTurnDispatchFailed))
        } else if (attachedWorker) {
          yield* attachedWorker
            .sendTask(taskPayload)
            .pipe(Effect.catch(markTurnDispatchFailed))
        }
      }

      if (forceRecallForTurn) {
        managed.forceNextRecall = false
        managed.pendingHandoffRecall = null
        managed.pendingHandoffGitContext = null
        managed.pendingHandoffModelContextWindow = null
        managed.pendingHandoffTokenBudget = null
      }
      if (managed.pendingHandoffCheckpoint !== null) {
        managed.pendingHandoffCheckpoint = null
        managed.pendingHandoffCheckpointStorageId = null
      }

      return managed.snapshot
    })
}
