import { inferWorkspaceMode } from "@openagentsinc/shared/briefings.ts"
import type { ComposerMentionFile, ComposerMentionPr, ComposerMentionThread, PromptHistoryEntry } from "@openagentsinc/shared/composer.ts"
import type { EnvironmentRepo, SandboxEnvironment } from "@openagentsinc/shared/environments.ts"
import type { AgentRuntimeRecord } from "@openagentsinc/shared/agent-runtimes.ts"
import type { ProviderAccountPublic } from "@openagentsinc/shared/provider-accounts.ts"
import type { ProjectRecord } from "@openagentsinc/shared/teams-projects.ts"
import { findMatchesInMessages } from "@openagentsinc/shared/thread-hygiene.ts"
import type { ChatMessage, SessionSnapshot } from "@openagentsinc/shared/wire.ts"
import type { DesktopHostState } from "@openagentsinc/shared/desktop-bridge.ts"
import { ErrorBanner, OfflineOutboxIndicator, renderEmptyHero, renderTodosPanel, renderTranscript, ThreadFindBar } from "@openagentsinc/ui/ai"
import { SuggestionStack } from "@openagentsinc/ui"
import type { OAComposerRuntimeOption } from "@openagentsinc/ui/composer"
import { Icon } from "@openagentsinc/ui/icons"
import { Button, LoadingIndicator, MoreMenu } from "@openagentsinc/ui/primitives"
import { ComposerStatusBanner } from "@openagentsinc/ui/workbench"
import { resolveTheme } from "@openagentsinc/ui/tokens"
import { generateFallbackPromptSuggestions } from "../../acp/normalizer.ts"
import { ApprovalCard } from "../components/ApprovalCard.ts"
import { ChatWaitingQueueBar } from "../components/ChatWaitingQueueBar.ts"
import { Composer } from "../components/Composer.ts"
import { GovernanceApprovalsDrawer } from "../components/GovernanceApprovalsDrawer.ts"
import {
  extractMessageOutputItems,
  ThreadRightSidebar
} from "../components/ThreadRightSidebar.ts"
import { deriveConversationRsiLoopSnapshot } from "../components/rsiSidebarBridge.ts"
import { sanitizeRsiActionHref } from "@openagentsinc/ui/rsi"
import type { PlatformCapabilitiesInfo } from "../services/PlatformCapabilities.ts"
import { AppMessage, type AppModel, type AppViewH, type DesktopHostSelectSummary } from "./AppTypes.ts"

type TurnStats = NonNullable<SessionSnapshot["stats"]>

export interface SessionChatViewContext {
  readonly snapshot: SessionSnapshot | null
  readonly streamError: string | null
  readonly baseMessages: ReadonlyArray<ChatMessage>
  readonly displayMessages: ReadonlyArray<ChatMessage>
  readonly running: boolean
  readonly isLoadingConversation: boolean
  readonly isEmptyChat: boolean
  readonly activePhase: string | undefined
  readonly activePhaseDetail: string | undefined
  readonly stats: TurnStats | null
  readonly modelShortLabel: string
  readonly activeProviderLabel: string | undefined
  readonly activeEnv: SandboxEnvironment
  readonly effectiveEnvRepos: ReadonlyArray<EnvironmentRepo>
  readonly effectiveEnvName: string
  readonly missingPreferredEnvWarning: boolean
  readonly effectiveProject: ProjectRecord | null
  readonly headerProject: ProjectRecord | null
  readonly effectiveTeamId: string | null
  readonly isDesktop: boolean
  readonly desktopHost: DesktopHostState | null
  readonly desktopHosts: ReadonlyArray<DesktopHostSelectSummary>
  readonly platform: PlatformCapabilitiesInfo
  readonly providerAccounts: ReadonlyArray<ProviderAccountPublic>
  readonly composerRuntimes: ReadonlyArray<OAComposerRuntimeOption>
  readonly activeRuntimeId: string | null
  readonly activeRuntimeRecord: AgentRuntimeRecord | undefined
  readonly mentionFiles: ReadonlyArray<ComposerMentionFile>
  readonly mentionPrs: ReadonlyArray<ComposerMentionPr>
  readonly mentionThreadItems: ReadonlyArray<ComposerMentionThread>
  readonly promptHistory: ReadonlyArray<PromptHistoryEntry>
  readonly showZeroCreditsBanner: boolean
  readonly sessionTitle: string
  readonly sessionContextPct: number
  readonly signedIn: boolean
  readonly accountId?: string | null | undefined
}

export const renderActiveSessionChatMain = (
  h: AppViewH,
  model: AppModel,
  ctx: SessionChatViewContext
) => {
  const {
    snapshot,
    streamError,
    baseMessages,
    displayMessages,
    running,
    isLoadingConversation,
    isEmptyChat,
    activePhase,
    activePhaseDetail,
    stats,
    modelShortLabel,
    activeProviderLabel,
    activeEnv,
    effectiveEnvRepos,
    effectiveEnvName,
    missingPreferredEnvWarning,
    effectiveProject,
    headerProject,
    effectiveTeamId,
    isDesktop,
    desktopHost,
    desktopHosts,
    platform,
    providerAccounts,
    composerRuntimes,
    activeRuntimeId,
    activeRuntimeRecord,
    mentionFiles,
    mentionPrs,
    mentionThreadItems,
    promptHistory,
    showZeroCreditsBanner
  } = ctx

  const findMatches = model.findOpen
    ? findMatchesInMessages(displayMessages, model.findQuery, {
        caseSensitive: model.findCaseSensitive
      })
    : []
  const clampedFindIdx =
    findMatches.length > 0
      ? ((model.findActiveIndex % findMatches.length) + findMatches.length) % findMatches.length
      : 0
  const activeFindMatch = findMatches[clampedFindIdx] ?? null
  const activeFindOccurrenceParsed =
    activeFindMatch !== null
      ? Number.parseInt(activeFindMatch.id.slice(activeFindMatch.messageId.length + 1), 10)
      : Number.NaN
  const activeFindOccurrenceIndex = Number.isFinite(activeFindOccurrenceParsed)
    ? activeFindOccurrenceParsed
    : null
  const findMatchedMessageIds = new Set(findMatches.map((m) => m.messageId))
  const effectiveScrollIndex =
    model.findOpen && activeFindMatch !== null
      ? activeFindMatch.messageIndex
      : model.scrollToMessageIndex
  const effectiveRuntimeCaps =
    activeRuntimeRecord?.capabilities ?? snapshot?.runtimeCapabilities ?? null
  const projectExplicitlyRepoLess =
    effectiveProject !== null &&
    effectiveProject.repos.length === 0 &&
    (effectiveProject.githubRepo?.trim().length ?? 0) === 0 &&
    !(effectiveProject.defaultEnvironmentId && activeEnv.repos.length > 0)
  const activeWorkspaceMode = inferWorkspaceMode({
    hasGitRepo: projectExplicitlyRepoLess
      ? false
      : isDesktop
        ? Boolean(desktopHost?.gitBranch?.trim()) || effectiveEnvRepos.length > 0
        : effectiveEnvRepos.length > 0,
    repoCount: projectExplicitlyRepoLess ? 0 : effectiveEnvRepos.length,
    workspacePath: snapshot?.cwd,
    runtimeHasWorkspaceFs: effectiveRuntimeCaps?.hasWorkspaceFs
  })

  const primaryMain = h.main
    .attrs({
      "data-slot": "chat-main",
      "data-empty": String(isEmptyChat),
      "data-zen-mode": model.activityLogMode === "zen" ? "true" : undefined,
      "data-activity-mode": model.activityLogMode
    })
    .class(
      isEmptyChat
        ? "flex flex-1 flex-col min-w-0 min-h-0 overflow-y-auto overflow-x-hidden"
        : "relative flex flex-1 flex-col min-w-0 min-h-0 overflow-hidden"
    )
    .children(
      ThreadFindBar(h, {
        key: `thread-find-${model.sessionId}`,
        props: {
          open: model.findOpen,
          query: model.findQuery,
          caseSensitive: model.findCaseSensitive,
          matchCount: findMatches.length,
          activeMatchIndex: clampedFindIdx
        },
        onEmit: {
          ChangedQuery: ({ query }) => AppMessage.ChangedFindQuery({ query }),
          ToggledCaseSensitive: () => AppMessage.ToggledFindCaseSensitive(),
          RequestedNext: () => {
            const nextIdx = findMatches.length > 0 ? (clampedFindIdx + 1) % findMatches.length : 0
            return AppMessage.MovedFindMatch({
              delta: 1,
              totalMatches: findMatches.length,
              ...(findMatches[nextIdx] !== undefined
                ? { targetMessageIndex: findMatches[nextIdx]!.messageIndex }
                : {})
            })
          },
          RequestedPrev: () => {
            const prevIdx =
              findMatches.length > 0
                ? (clampedFindIdx - 1 + findMatches.length) % findMatches.length
                : 0
            return AppMessage.MovedFindMatch({
              delta: -1,
              totalMatches: findMatches.length,
              ...(findMatches[prevIdx] !== undefined
                ? { targetMessageIndex: findMatches[prevIdx]!.messageIndex }
                : {})
            })
          },
          RequestedClose: () => AppMessage.ClosedFindInThread()
        }
      }),

      missingPreferredEnvWarning
        ? h.div
            .class(
              "mx-auto mt-2 flex w-full max-w-[var(--oa-chat-content-max-width,44rem)] items-center justify-between gap-3 rounded-lg border border-subtle bg-surface-elevated px-3 py-1.5 oa-text-12 text-secondary"
            )
            .attrs({
              role: "status",
              "data-testid": "missing-environment-banner"
            })
            .children(
              h.span.class("inline-flex min-w-0 items-center gap-1.5 truncate").children(
                Icon(h, { name: "git-branch", size: 14, className: "shrink-0 text-tertiary" }),
                h.span
                  .class("truncate")
                  .children(`Fallback environment · ${activeEnv.name}`)
              ),
              Button(h, {
                color: "secondary",
                variant: "ghost",
                size: "2xs",
                attrs: { "data-testid": "missing-environment-open-btn" },
                onClick: AppMessage.OpenedEnvironments(),
                children: "Switch"
              })
            )
        : null,

      model.activeConversationArchived
        ? h.div.class("mx-auto mt-2 w-full max-w-3xl px-3").children(
            ComposerStatusBanner(h, {
              key: "archived-thread-banner",
              testId: "archived-thread-banner",
              title: "Archived",
              action: Button(h, {
                color: "primary",
                variant: "solid",
                size: "xs",
                attrs: { "data-testid": "archived-thread-restore-btn" },
                onClick: AppMessage.RestoredActiveArchivedThread(),
                children: "Restore"
              })
            })
          )
        : null,

      (streamError !== null && streamError !== model.dismissedStreamError) ||
      (snapshot?.lastError && snapshot.lastError !== model.dismissedWorkerError)
        ? h.div
            .class(
              "relative z-20 mx-auto flex w-full max-w-3xl shrink-0 flex-col gap-2 px-3.5 pt-3 sm:px-6"
            )
            .children(
              streamError !== null && streamError !== model.dismissedStreamError
                ? ErrorBanner(h, {
                    key: `stream-err-${model.sessionId}-${streamError.slice(0, 32)}`,
                    props: {
                      rawError: streamError,
                      source: "stream",
                      sessionId: model.sessionId,
                      testId: "stream-error"
                    },
                    onEmit: {
                      Dismissed: () => AppMessage.DismissedStreamError({ error: streamError })
                    }
                  })
                : null,
              snapshot?.lastError && snapshot.lastError !== model.dismissedWorkerError
                ? ErrorBanner(h, {
                    key: `worker-err-${model.sessionId}-${snapshot.lastError.slice(0, 32)}`,
                    props: {
                      rawError: snapshot.lastError,
                      source: "worker",
                      sessionId: model.sessionId,
                      testId: "worker-error"
                    },
                    onEmit: {
                      Dismissed: () =>
                        AppMessage.DismissedWorkerError({ error: snapshot.lastError! })
                    }
                  })
                : null
            )
        : null,

      isLoadingConversation
        ? h.div
            .attrs({ "data-testid": "transcript-loading" })
            .class("flex flex-1 items-center justify-center px-6 py-10")
            .children(LoadingIndicator(h, { size: 18, label: "Loading conversation" }))
        : isEmptyChat
          ? renderEmptyHero(h, { projectName: headerProject?.name ?? effectiveProject?.name })
          : renderTranscript(h, displayMessages, {
              sessionId: model.sessionId,
              projectId: effectiveProject?.id ?? snapshot?.projectId ?? null,
              multiplayer: Boolean(
                snapshot?.teamId ||
                  snapshot?.isShared ||
                  effectiveProject?.teamId ||
                  effectiveTeamId ||
                  model.activeTeamId
              ),
              running,
              providerLabel: activeProviderLabel,
              theme: resolveTheme(model.theme),
              modelLabel: modelShortLabel,
              lastStats: stats,
              phase: activePhase,
              phaseDetail: activePhaseDetail,
              extraBottomClearance:
                Boolean(snapshot?.pendingPermit) ||
                (snapshot?.todos.length ?? 0) > 0 ||
                (snapshot?.queuedTurns?.length ?? 0) > 0 ||
                model.composerHasError ||
                model.voiceState !== "off",
              speakingMessageId: model.speakingMessageId,
              resolvedMcpElicitations: model.resolvedMcpElicitations,
              submittingMcpElicitationKey: model.submittingMcpElicitationKey,
              mcpElicitationErrors: model.mcpElicitationErrors,
              activityLogMode: model.activityLogMode,
              findOpen: model.findOpen,
              findQuery: model.findQuery,
              findCaseSensitive: model.findCaseSensitive,
              findMatchedMessageIds,
              activeFindMessageId: activeFindMatch?.messageId ?? null,
              activeFindOccurrenceIndex,
              scrollToMessageIndex: effectiveScrollIndex,
              onForkFromMessage: ({ messageId }) => AppMessage.ForkedFromMessage({ messageId }),
              onEditPrompt: (text) => AppMessage.EditedPrompt({ text }),
              onToggleSpeak: ({ messageId, text }) =>
                AppMessage.ToggledSpeakMessage({ messageId, text }),
              onRetryPrompt: (prompt) =>
                AppMessage.PickedSuggestion({
                  prompt,
                  environmentId: activeEnv.id,
                  repos: [...effectiveEnvRepos],
                  setupCommand: activeEnv.setupCommand,
                  messageCount: baseMessages.length
                }),
              onMcpElicitationDecision: (payload) => {
                const targetProjectId = effectiveProject?.id ?? snapshot?.projectId
                return AppMessage.DecidedMcpElicitation({
                  ...payload,
                  ...(targetProjectId ? { projectId: targetProjectId } : {}),
                  running,
                  activeTurn: snapshot?.activeTurn ?? 1
                })
              },
              onMcpAppToolCall: (payload) => {
                const targetProjectId = effectiveProject?.id ?? snapshot?.projectId
                return AppMessage.RequestedMcpAppToolCall({
                  ...(payload.connectorId !== undefined
                    ? { connectorId: payload.connectorId }
                    : {}),
                  toolName: payload.toolName,
                  argumentsJson: payload.argumentsJson,
                  ...(targetProjectId ? { projectId: targetProjectId } : {}),
                  running,
                  activeTurn: snapshot?.activeTurn ?? 1
                })
              },
              onMcpAppMessage: ({ text }) => {
                const targetProjectId = effectiveProject?.id ?? snapshot?.projectId
                return AppMessage.SentMcpAppMessage({
                  text,
                  environmentId: activeEnv.id,
                  repos: [...effectiveEnvRepos],
                  setupCommand: activeEnv.setupCommand,
                  ...(targetProjectId ? { projectId: targetProjectId } : {}),
                  running,
                  activeTurn: snapshot?.activeTurn ?? 1,
                  messageCount: baseMessages.length
                })
              },
              onMcpAppOpenLink: ({ url }) => AppMessage.RequestedMcpAppOpenLink({ url }),
              selectedRsiCapMicrosByLoopId: Object.fromEntries(
                Object.entries(model.rsiLoopOverrides ?? {})
                  .filter(([, v]) => v.monthlyCapUsdMicros !== undefined)
                  .map(([k, v]) => [k, v.monthlyCapUsdMicros!])
              ),
              selectingRsiCapMicrosByLoopId: Object.fromEntries(
                Object.entries(model.rsiLoopOverrides ?? {})
                  .filter(([, v]) => v.selectingCapMicros !== undefined)
                  .map(([k, v]) => [k, v.selectingCapMicros ?? null])
              ),
              startingRsiLoopIds: Object.entries(model.rsiLoopOverrides ?? {})
                .filter(([, v]) => v.busyAction === "start")
                .map(([k]) => k),
              busyRsiLoopIds: Object.entries(model.rsiLoopOverrides ?? {})
                .filter(([, v]) => v.busyAction === "raise_cap" || v.busyAction === "resume")
                .map(([k]) => k),
              onSelectRsiCapMicros: ({ loopId, capMicros }) =>
                AppMessage.SelectedRsiPresetCap({ loopId, capMicros }),
              onStartRsiLoop: ({ loopId, selectedCapMicros }) =>
                AppMessage.StartedRsiLoopFromCard({ loopId, selectedCapMicros }),
              onAdjustRsiInChat: ({ loopId }) =>
                AppMessage.EditedPrompt({ text: `/rsi cap ${loopId} $50` }),
              onOpenRsiArtifact: ({ artifact }) => {
                const safeHref = sanitizeRsiActionHref(artifact.href)
                return safeHref !== undefined
                  ? AppMessage.RequestedMcpAppOpenLink({ url: safeHref })
                  : AppMessage.EditedPrompt({ text: `/rsi status` })
              },
              onRaiseRsiCap: ({ loopId }) => AppMessage.RaisedRsiCapFromCard({ loopId }),
              onResumeRsiLoop: ({ loopId }) => AppMessage.ResumedRsiLoopFromCard({ loopId })
            }),

      model.activeConversationArchived
        ? null
        : h.div
            .key("composer-dock")
            .attrs({
              "data-slot": "composer-dock",
              "data-centered": isEmptyChat ? "true" : undefined
            })
            .children(
              renderTodosPanel(h, snapshot?.todos ?? []),

              snapshot?.pendingPermit
                ? ApprovalCard(h, {
                    key: `permit-${snapshot.pendingPermit.ticket}`,
                    props: {
                      sessionId: model.sessionId,
                      permit: snapshot.pendingPermit
                    }
                  })
                : null,

              (() => {
                const sessionOutboxItems = model.outboxItems.filter(
                  (item) => item.sessionId === model.sessionId
                )
                if (model.outboxOnline && sessionOutboxItems.length === 0) return null
                return h.div.class("mb-2 w-full px-3 sm:px-6").children(
                  OfflineOutboxIndicator(h, {
                    online: model.outboxOnline,
                    syncing: model.outboxSyncing,
                    items: sessionOutboxItems,
                    testId: "chat-offline-outbox-indicator",
                    onSyncNow: AppMessage.ClickedSyncOutbox(),
                    onRetryItem: (id) => AppMessage.ClickedRetryOutboxItem({ id }),
                    onDiscardItem: (id) => AppMessage.ClickedDiscardOutboxItem({ id })
                  })
                )
              })(),

              showZeroCreditsBanner
                ? h.div.key("zero-credits-banner-wrap").class("mx-auto mb-2 w-full max-w-3xl px-3").children(
                    ComposerStatusBanner(h, {
                      key: "zero-credits-banner",
                      testId: "zero-credits-banner",
                      ring: { state: "semantic", tone: "warn" },
                      title: "$0 credits",
                      action: Button(h, {
                        color: "primary",
                        variant: "solid",
                        size: "xs",
                        attrs: { "data-testid": "zero-credits-billing-btn" },
                        onClick: AppMessage.OpenedSettings({ section: "usage" }),
                        children: "Add credits"
                      }),
                      more: MoreMenu(h, {
                        key: "zero-credits-more",
                        label: "More",
                        align: "end",
                        side: "top",
                        testId: "zero-credits-more",
                        items: [{ value: "keys", label: "API keys" }],
                        onPick: (value) =>
                          value === "keys"
                            ? AppMessage.OpenedSettings({ section: "accounts" })
                            : undefined
                      })
                    })
                  )
                : null,

              !isEmptyChat && model.sessionId.trim().length > 0
                ? (() => {
                    const substrateProjectId =
                      (effectiveProject?.id ?? snapshot?.projectId ?? "").trim()
                    const cleanAccountId = (ctx.accountId ?? "").trim()
                    const substrateScope: "account" | "team" | "project" =
                      substrateProjectId.length > 0 ? "project" : "account"
                    const substrateScopeId =
                      substrateProjectId.length > 0 ? substrateProjectId : cleanAccountId
                    return h.div.key("chat-waiting-queue-wrap").class("mx-auto w-full max-w-3xl px-3").children(
                      h.div.class("mb-1.5 flex items-center justify-end").children(
                        Button(h, {
                          variant: model.approvalsDrawerOpen ? "soft" : "ghost",
                          color: model.approvalsDrawerOpen ? "primary" : "secondary",
                          size: "xs",
                          attrs: { "data-testid": "approvals-drawer-toggle" },
                          onClick: AppMessage.ToggledApprovalsDrawer(),
                          children: "Approvals"
                        })
                      ),
                      substrateScopeId.length > 0
                        ? ChatWaitingQueueBar(h, {
                            key: `waiting-queue-${model.sessionId}`,
                            props: {
                              sessionId: model.sessionId,
                              scope: substrateScope,
                              scopeId: substrateScopeId,
                              streaming: running
                            }
                          })
                        : null
                    )
                  })()
                : null,

              Composer(h, {
                key: `composer-${model.sessionId}`,
                props: {
                  sessionId: model.sessionId,
                  running,
                  activeTurn: snapshot?.activeTurn ?? 0,
                  messageCount: baseMessages.length,
                  centered: isEmptyChat,
                  isMobile: model.isMobile,
                  model: model.model,
                  providerAccountId: model.providerAccountId,
                  providerAccounts: [...providerAccounts],
                  ...(composerRuntimes.length > 0 ? { runtimes: [...composerRuntimes] } : {}),
                  selectedRuntimeId: activeRuntimeId,
                  ...(model.harness !== null ? { harness: model.harness } : {}),
                  effort: model.effort,
                  gated: model.gated,
                  mode: model.executionMode,
                  dispatchMode: model.dispatchMode,
                  queuedTurns: snapshot?.queuedTurns ? [...snapshot.queuedTurns] : [],
                  mentionFiles: [...mentionFiles],
                  mentionPrs: [...mentionPrs],
                  mentionThreads: [...mentionThreadItems],
                  promptHistory: [...promptHistory],
                  promptSuggestions:
                    !running && !isEmptyChat
                      ? [...generateFallbackPromptSuggestions(baseMessages)]
                      : [],
                  initialStashEntries: [...model.stashEntries],
                  environmentId: activeEnv.id,
                  teamId: effectiveTeamId ?? undefined,
                  projectId: effectiveProject?.id,
                  environmentName: effectiveEnvName,
                  environmentRepos: [...effectiveEnvRepos],
                  environmentSetupCommand: activeEnv.setupCommand || undefined,
                  workspaceMode: activeWorkspaceMode,
                  ...(platform.local.localFilesystem && activeEnv.id === "local_mac"
                    ? { allowFolderAttach: true }
                    : {}),
                  voiceState: model.voiceState,
                  voiceDuplexActive: model.voiceDuplexActive,
                  voiceLevel: model.voiceLevel,
                  voicePartial: model.voicePartial,
                  voiceError: model.voiceError,
                  allowTargetHandoff: !isEmptyChat,
                  ...(snapshot?.executionTarget !== undefined
                    ? { executionTarget: snapshot.executionTarget }
                    : {}),
                  ...(snapshot?.desktopHostId !== undefined
                    ? { desktopHostId: snapshot.desktopHostId }
                    : {}),
                  desktopHosts: desktopHosts.map((dh) => ({
                    id: dh.id,
                    label: dh.label,
                    ...(dh.platform !== undefined ? { platform: dh.platform } : {}),
                    online: dh.online
                  }))
                },
                onEmit: {
                  ChangedModel: ({
                    model: m,
                    providerAccountId,
                    harness,
                    runtimeId,
                    runtimeKind,
                    runtimeLabel
                  }) =>
                    AppMessage.SelectedModel({
                      model: m,
                      ...(providerAccountId !== undefined ? { providerAccountId } : {}),
                      ...(harness !== undefined ? { harness } : {}),
                      ...(runtimeId !== undefined ? { runtimeId } : {}),
                      ...(runtimeKind !== undefined ? { runtimeKind } : {}),
                      ...(runtimeLabel !== undefined ? { runtimeLabel } : {}),
                      hasMessages: baseMessages.length > 0
                    }),
                  LaunchedMultiModel: ({ sessions }) =>
                    AppMessage.LaunchedMultiModelSessions({ sessions: [...sessions] }),
                  HandedOffTarget: ({ target, desktopHostId }) =>
                    AppMessage.HandedOffSessionTarget({
                      target,
                      ...(desktopHostId !== undefined ? { desktopHostId } : {})
                    }),
                  ChangedEffort: ({ effort }) => AppMessage.SelectedEffort({ effort }),
                  ChangedMode: ({ mode }) => AppMessage.SelectedMode({ mode }),
                  ChangedDispatchMode: ({ mode }) => AppMessage.ChangedDispatchMode({ mode }),
                  ToggledGated: () => AppMessage.ToggledGated(),
                  RequestedOpenEnvironments: () =>
                    platform.local.localFilesystem && activeEnv.id === "local_mac"
                      ? AppMessage.RequestedPickFolder()
                      : AppMessage.OpenedEnvironments(),
                  RequestedToggleDictation: () => AppMessage.ToggledDictation(),
                  RequestedToggleLiveVoice: () => AppMessage.ToggledLiveVoice(),
                  RequestedStopVoice: () => AppMessage.StoppedVoice(),
                  ExecutedSlashCommand: ({ command, args }) =>
                    AppMessage.ExecutedSlashCommand({
                      command,
                      args,
                      messageCount: baseMessages.length
                    }),
                  UpdatedStashEntries: ({ entries }) =>
                    AppMessage.UpdatedStashEntries({ entries }),
                  SubmittedTask: ({
                    task,
                    attachments,
                    fileAttachments,
                    contextChips,
                    messageCount
                  }) =>
                    AppMessage.SubmittedComposerTask({
                      task,
                      ...(attachments !== undefined ? { attachments } : {}),
                      ...(fileAttachments !== undefined ? { fileAttachments } : {}),
                      ...(contextChips !== undefined ? { contextChips } : {}),
                      messageCount
                    }),
                  SubmittedSteer: ({ steer, messageCount }) =>
                    AppMessage.SubmittedComposerSteer({ steer, messageCount }),
                  ErrorVisibilityChanged: ({ hasError }) =>
                    AppMessage.ChangedComposerError({ hasError })
                }
              }),

              isEmptyChat && effectiveProject !== null
                ? (() => {
                    const dismissed = new Set(model.dismissedSuggestionIds)
                    const cards = [
                      {
                        id: "review-changes",
                        title: "Review recent changes",
                        body: "Summarize modified files and open risks",
                        prompt: "Review recent changes in this project and summarize open risks."
                      },
                      {
                        id: "run-checks",
                        title: "Run project checks",
                        body: "Verify typecheck, lint, and tests",
                        prompt: "Run the project checks and report any failures."
                      },
                      {
                        id: "map-codebase",
                        title: "Map the codebase",
                        body: "List key modules and entry points",
                        prompt: "Map the key modules and entry points in this project."
                      }
                    ].filter((card) => !dismissed.has(card.id))
                    if (cards.length === 0) return null
                    return h.div.class("mx-auto mt-4 w-full max-w-3xl px-3").children(
                      SuggestionStack(h, {
                        source: "From this project",
                        testId: "empty-chat-suggestions",
                        cards: cards.map((card) => ({
                          id: card.id,
                          title: card.title,
                          body: card.body,
                          testId: `empty-chat-suggestion-${card.id}`,
                          onOpen: AppMessage.SubmittedComposerTask({
                            task: card.prompt,
                            messageCount: 0
                          }),
                          onDismiss: AppMessage.DismissedEmptySuggestion({ id: card.id })
                        }))
                      })
                    )
                  })()
                : null
            ),

      isEmptyChat ? h.div.class("flex-1") : null,

    )

  const showThreadRightSidebar =
    model.threadRightSidebarOpen &&
    model.activityLogMode !== "zen"
  const primaryRepoSlug =
    effectiveEnvRepos[0]?.slug ??
    (desktopHost?.folderLabel && desktopHost.folderLabel.trim().length > 0
      ? desktopHost.folderLabel.trim()
      : null)
  const effectiveBranchName =
    (snapshot?.branchName && snapshot.branchName.trim().length > 0
      ? snapshot.branchName.trim()
      : null) ??
    (desktopHost?.gitBranch && desktopHost.gitBranch.trim().length > 0
      ? desktopHost.gitBranch.trim()
      : null) ??
    (effectiveEnvRepos[0]?.ref && effectiveEnvRepos[0].ref.trim().length > 0
      ? effectiveEnvRepos[0].ref.trim()
      : null)
  const effectiveExecTarget =
    snapshot?.executionTarget === "desktop" || isDesktop ? ("desktop" as const) : ("cloud" as const)
  const derivedRsiLoop = deriveConversationRsiLoopSnapshot({
    messages: displayMessages,
    overridesByLoopId: model.rsiLoopOverrides,
    includeClientStore: true
  })
  const rightSidebarNode = showThreadRightSidebar
    ? ThreadRightSidebar(h, {
        key: `thread-right-sidebar-${model.sessionId}`,
        props: {
          sessionId: model.sessionId,
          signedIn: ctx.signedIn,
          isEmptyChat,
          running,
          ...(snapshot?.status ? { workerStatus: snapshot.status } : {}),
          executionTarget: effectiveExecTarget,
          environmentName: effectiveEnvName || "Default",
          repoSlug: primaryRepoSlug,
          branchName: effectiveBranchName,
          contextPct: ctx.sessionContextPct,
          outputTokens: stats?.outputTokens ?? null,
          messageCount: displayMessages.length,
          projectId: effectiveProject?.id ?? snapshot?.projectId ?? null,
          projectName: effectiveProject?.name ?? headerProject?.name ?? null,
          modelLabel: modelShortLabel,
          modeLabel: model.executionMode,
          isMobile: model.isMobile,
          messageOutputs: [...extractMessageOutputItems(displayMessages)],
          ...(derivedRsiLoop !== null ? { rsiLoop: derivedRsiLoop } : {})
        },
        onEmit: {
          RequestedOpenEnvironments: () => AppMessage.OpenedEnvironments(),
          RequestedOpenSettings: () => AppMessage.OpenedSettings({ section: "accounts" }),
          RequestedOpenProject: ({ projectId }) =>
            AppMessage.OpenedProjectWorkspace({ projectId }),
          RequestedOpenExternalUrl: ({ url }) => AppMessage.RequestedMcpAppOpenLink({ url }),
          RequestedClose: () => AppMessage.ToggledThreadRightSidebar(),
          RsiLoopMutated: ({ override }) =>
            AppMessage.SettledRsiCardAction({
              loopId: override.loopId,
              ok: true,
              override
            })
        }
      })
    : null

  const approvalsPaneNode = model.approvalsDrawerOpen
    ? (() => {
        const substrateProjectId = (effectiveProject?.id ?? snapshot?.projectId ?? "").trim()
        const substrateScope: "account" | "team" | "project" =
          substrateProjectId.length > 0 ? "project" : "account"
        const substrateScopeId =
          substrateProjectId.length > 0
            ? substrateProjectId
            : (ctx.accountId ?? "").trim() || "acct_local_dev"
        return h.div
          .key("chat-governance-approvals-pane")
          .class("w-[360px] shrink-0 overflow-hidden")
          .children(
            GovernanceApprovalsDrawer(h, {
              key: `chat-approvals-${substrateScope}-${substrateScopeId}`,
              props: {
                scope: substrateScope,
                scopeId: substrateScopeId
              },
              onEmit: {
                Closed: () => AppMessage.ToggledApprovalsDrawer()
              }
            })
          )
      })()
    : null

  return {
    center: primaryMain,
    rightPanel: approvalsPaneNode ?? rightSidebarNode,
    rightPaneMode: model.approvalsDrawerOpen
      ? ("approvals" as const)
      : showThreadRightSidebar
        ? ("chat_info" as const)
        : ("closed" as const)
  }
}
