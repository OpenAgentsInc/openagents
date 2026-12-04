import { Mount } from "effect/ui"
import { AsyncResult } from "effect/reactivity"
import { inferWorkspaceMode } from "@openagentsinc/shared/briefings.ts"
import type { ComposerMentionFile, ComposerMentionPr, ComposerMentionThread, PromptHistoryEntry } from "@openagentsinc/shared/composer.ts"
import type { EnvironmentRepo, SandboxEnvironment } from "@openagentsinc/shared/environments.ts"
import type { AgentRuntimeRecord } from "@openagentsinc/shared/agent-runtimes.ts"
import type { ProviderAccountPublic } from "@openagentsinc/shared/provider-accounts.ts"
import type { ProjectRecord } from "@openagentsinc/shared/teams-projects.ts"
import { findMatchesInMessages } from "@openagentsinc/shared/thread-hygiene.ts"
import type { ChatMessage, SessionSnapshot } from "@openagentsinc/shared/wire.ts"
import type { DesktopHostState } from "@openagentsinc/shared/desktop-bridge.ts"
import { ErrorBanner, OfflineOutboxIndicator, renderEmptyHero, renderTodosPanel, renderTranscript, ThreadDetailsCard, ThreadFindBar } from "@openagentsinc/ui/ai"
import type { OAComposerRuntimeOption } from "@openagentsinc/ui/composer"
import { Icon } from "@openagentsinc/ui/icons"
import { Alert, Button, EmptyMessage, LoadingIndicator, Select } from "@openagentsinc/ui/primitives"
import { LazyTerminalWorkspace } from "@openagentsinc/ui/terminal"
import { resolveTheme } from "@openagentsinc/ui/tokens"
import { formatSidebarRelativeAge } from "@openagentsinc/ui/workbench"
import { generateFallbackPromptSuggestions } from "../../acp/normalizer.ts"
import { ApprovalCard } from "../components/ApprovalCard.ts"
import { Composer } from "../components/Composer.ts"
import type { PlatformCapabilitiesInfo } from "../services/PlatformCapabilities.ts"
import { AppMessage, type AppModel, type AppViewH, type DesktopHostSelectSummary } from "./AppTypes.ts"
import { orderThreadsForDirectJump } from "./KeybindingAndMruSlice.ts"
import { AttachTerminalDrawerResize } from "./SessionViewSlice.ts"

type TurnStats = NonNullable<SessionSnapshot["stats"]>

export interface EmptyChatRecentThread {
  readonly id: string
  readonly title: string
  readonly updatedAtMs: number
  readonly running: boolean
}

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
  readonly recentThreads: ReadonlyArray<EmptyChatRecentThread>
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
  readonly canClaimStarterCredits: boolean
  readonly sessionTitle: string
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
    recentThreads,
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
    showZeroCreditsBanner,
    canClaimStarterCredits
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
  const activeMinimapIdx =
    model.activeMinimapMessageId !== null
      ? displayMessages.findIndex((m) => m.id === model.activeMinimapMessageId)
      : -1
  const effectiveScrollIndex =
    model.findOpen && activeFindMatch !== null
      ? activeFindMatch.messageIndex
      : model.scrollToMessageIndex
  const showThreadDetailsCard =
    !isEmptyChat &&
    !isLoadingConversation &&
    model.activityLogMode !== "zen" &&
    model.threadDetailsOpen
  const detailsExecutionTarget: "cloud" | "desktop" =
    snapshot?.executionTarget === "desktop" ? "desktop" : "cloud"
  const matchedDesktopHost =
    detailsExecutionTarget === "desktop" && snapshot?.desktopHostId
      ? desktopHosts.find((host) => host.id === snapshot.desktopHostId)
      : undefined
  const detailsTargetLabel =
    detailsExecutionTarget === "desktop"
      ? matchedDesktopHost?.label || desktopHost?.folderLabel || "Desktop Host"
      : "Cloud Sandbox"
  const detailsPrimaryRepo = effectiveEnvRepos[0]?.slug
  const detailsBranchLabel = isDesktop
    ? desktopHost?.gitBranch || effectiveEnvRepos[0]?.ref || "local"
    : effectiveEnvRepos[0]?.ref ||
      (effectiveEnvRepos.length > 1 ? `${effectiveEnvRepos.length} repos` : "main")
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
                Icon(h, { name: "git-branch", size: 12, className: "shrink-0 text-tertiary" }),
                h.span
                  .class("truncate")
                  .children(`Previous environment unavailable · using ${activeEnv.name}`)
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
        ? h.div
            .class(
              "mx-auto mt-2 flex w-full max-w-3xl items-center justify-between gap-2 rounded-lg border border-default bg-surface-secondary px-3 py-2 text-xs text-secondary"
            )
            .attrs({
              role: "status",
              "data-testid": "archived-thread-banner"
            })
            .children(
              h.span.class("inline-flex items-center gap-1.5").children(
                Icon(h, { name: "archive", size: 13 }),
                "Archived thread (read-only). Restore to resume messaging."
              ),
              Button(h, {
                color: "primary",
                variant: "solid",
                size: "2xs",
                attrs: { "data-testid": "archived-thread-restore-btn" },
                onClick: AppMessage.RestoredActiveArchivedThread(),
                children: [Icon(h, { name: "rotate-ccw", size: 12 }), "Restore"]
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
              minimapEnabled: model.minimapEnabled,
              activeMinimapMessageId: model.activeMinimapMessageId,
              detailsCardVisible: showThreadDetailsCard,
              scrollToMessageIndex: effectiveScrollIndex,
              onMinimapJump: (messageId) => {
                const idx = displayMessages.findIndex((m) => m.id === messageId)
                return AppMessage.JumpedMinimapMessage({
                  messageId,
                  messageIndex: idx >= 0 ? idx : 0
                })
              },
              onMinimapPrevTurn: () => {
                const cur = activeMinimapIdx >= 0 ? activeMinimapIdx : displayMessages.length - 1
                const nextIdx = Math.max(0, cur - 1)
                const target = displayMessages[nextIdx]
                return AppMessage.JumpedMinimapMessage({
                  messageId: target?.id ?? "",
                  messageIndex: nextIdx
                })
              },
              onMinimapNextTurn: () => {
                const cur = activeMinimapIdx >= 0 ? activeMinimapIdx : 0
                const nextIdx = Math.min(Math.max(0, displayMessages.length - 1), cur + 1)
                const target = displayMessages[nextIdx]
                return AppMessage.JumpedMinimapMessage({
                  messageId: target?.id ?? "",
                  messageIndex: nextIdx
                })
              },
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
              onMcpAppOpenLink: ({ url }) => AppMessage.RequestedMcpAppOpenLink({ url })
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
                ? h.div
                    .class(
                      "mx-auto mb-2.5 flex w-full max-w-3xl flex-wrap items-center justify-between gap-2.5 rounded-xl border border-warning/40 bg-warning/10 px-3.5 py-2.5 text-xs text-primary"
                    )
                    .attrs({
                      role: "status",
                      "data-testid": "zero-credits-banner"
                    })
                    .children(
                      h.span.class("inline-flex items-center gap-2").children(
                        Icon(h, { name: "warning", size: 14 }),
                        canClaimStarterCredits
                          ? "You have $0.00 in cloud credits. Connect GitHub to claim $100 in free starter credits, or connect your own API key."
                          : "You have $0.00 in cloud credits remaining. Add credits or connect your own API key before sending."
                      ),
                      h.div.class("flex flex-wrap items-center gap-1.5").children(
                        canClaimStarterCredits
                          ? Button(h, {
                              color: "primary",
                              variant: "solid",
                              size: "2xs",
                              attrs: { "data-testid": "zero-credits-claim-btn" },
                              onClick: AppMessage.OpenedClaimCredits(),
                              children: "Claim $100 Free Credits"
                            })
                          : Button(h, {
                              color: "primary",
                              variant: "solid",
                              size: "2xs",
                              attrs: { "data-testid": "zero-credits-billing-btn" },
                              onClick: AppMessage.OpenedSettings({ section: "usage" }),
                              children: "Billing & Credits"
                            }),
                        Button(h, {
                          color: "secondary",
                          variant: "outline",
                          size: "2xs",
                          attrs: { "data-testid": "zero-credits-keys-btn" },
                          onClick: AppMessage.OpenedSettings({ section: "accounts" }),
                          children: "API Keys"
                        })
                      )
                    )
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
                  ...(isDesktop && activeWorkspaceMode === "code"
                    ? {
                        showContextStrip: true,
                        contextBranchLabel: desktopHost?.gitBranch || "local"
                      }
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
              })
            ),

      isEmptyChat
        ? h.div
            .class("flex flex-1 flex-col items-center px-3 pt-3 sm:px-6")
            .children(
              recentThreads.length > 0
                ? h.div
                    .attrs({ "data-testid": "empty-chat-recent-threads" })
                    .class(
                      "flex w-full max-w-[var(--oa-chat-content-max-width,44rem)] flex-col gap-0.5"
                    )
                    .children(
                      ...recentThreads.map((thread) =>
                        Button(h, {
                          key: `empty-recent-${thread.id}`,
                          color: "secondary",
                          variant: "ghost",
                          size: "xs",
                          block: true,
                          className:
                            "group !justify-between gap-3 px-2.5 py-1.5 text-left font-normal",
                          attrs: {
                            "data-testid": `empty-recent-thread-${thread.id}`
                          },
                          onClick: AppMessage.SelectedConversation({ id: thread.id }),
                          children: [
                            h.span.class("flex min-w-0 items-center gap-2").children(
                              h.span
                                .attrs({ "aria-hidden": "true" })
                                .class(
                                  thread.running
                                    ? "h-1.5 w-1.5 shrink-0 rounded-full bg-success"
                                    : "h-1.5 w-1.5 shrink-0 rounded-full bg-white/25 group-hover:bg-white/45"
                                ),
                              h.span
                                .class(
                                  "oa-text-13 truncate text-secondary transition-colors duration-150 group-hover:text-primary"
                                )
                                .children(thread.title)
                            ),
                            thread.updatedAtMs > 0
                              ? h.span
                                  .class("oa-text-12 shrink-0 tabular-nums text-tertiary")
                                  .children(formatSidebarRelativeAge(thread.updatedAtMs))
                              : null
                          ]
                        })
                      )
                    )
                : null
            )
        : null,

      showThreadDetailsCard
        ? ThreadDetailsCard(h, {
            key: `thread-details-${model.sessionId}`,
            props: {
              open: true,
              executionTarget: detailsExecutionTarget,
              targetLabel: detailsTargetLabel,
              workspaceLabel: effectiveProject?.name || effectiveEnvName,
              workspaceMode: activeWorkspaceMode,
              ...(detailsPrimaryRepo !== undefined && activeWorkspaceMode === "code"
                ? { repoLabel: detailsPrimaryRepo }
                : {}),
              ...(activeWorkspaceMode === "code" ? { branchLabel: detailsBranchLabel } : {}),
              canHandoff: !model.activeConversationArchived,
              ...(snapshot?.desktopHostId !== undefined
                ? { desktopHostId: snapshot.desktopHostId }
                : {}),
              desktopHosts: desktopHosts.map((host) => ({
                id: host.id,
                label: host.label,
                online: host.online
              })),
              findBarOpen: model.findOpen
            },
            onEmit: (ev) => {
              if (ev._tag === "RequestedHandoff") {
                return AppMessage.RequestedDetailsHandoff({
                  target: ev.target,
                  ...(ev.desktopHostId !== undefined ? { desktopHostId: ev.desktopHostId } : {})
                })
              }
              if (ev._tag === "RequestedOpenEnvironments") {
                return platform.local.localFilesystem && activeEnv.id === "local_mac"
                  ? AppMessage.RequestedPickFolder()
                  : AppMessage.OpenedEnvironments()
              }
              if (ev._tag === "RequestedOpenTerminal") {
                return AppMessage.ToggledTerminalDrawer()
              }
              if (ev._tag === "RequestedOpenSideChat") {
                return AppMessage.OpenedBtw()
              }
              if (ev._tag === "RequestedClose") {
                return AppMessage.ToggledThreadDetails()
              }
              return undefined
            }
          })
        : null,

      model.terminalDrawerOpen
        ? h.section
            .class("oa-terminal-drawer")
            .style({ height: `${model.terminalDrawerHeight}px` })
            .attrs({
              "aria-label": "Interactive terminal drawer",
              "data-thread-terminal-drawer": "true",
              "data-testid": "terminal-bottom-drawer"
            })
            .children(
              h.div
                .class("oa-terminal-drawer-resize-handle")
                .attrs({
                  role: "separator",
                  "aria-orientation": "horizontal",
                  "aria-label": "Resize terminal drawer",
                  "data-testid": "terminal-drawer-resize-handle"
                })
                .onMount(
                  AttachTerminalDrawerResize({
                    currentHeight: model.terminalDrawerHeight
                  }).pipe(Mount.map((height) => AppMessage.ResizedTerminalDrawer({ height })))
                ),
              LazyTerminalWorkspace(h, {
                key: `drawer-pty-${model.sessionId}`,
                props: {
                  sessionId: model.sessionId,
                  dockMode: "drawer"
                },
                onEmit: (ev) => {
                  if (ev._tag === "SentSelectionToComposer") {
                    return AppMessage.SentDrawerTerminalSelection(ev)
                  }
                  if (ev._tag === "RequestedToggleDock") {
                    return AppMessage.ToggledTerminalDrawer()
                  }
                  return undefined
                },
                fallback: (result) =>
                  h.div.class("flex flex-1 items-center justify-center p-4").children(
                    result._tag === "Failure"
                      ? Alert(h, {
                          color: "danger",
                          variant: "soft",
                          title: "Terminal bundle failed to load",
                          description: "Reload the page to retry."
                        })
                      : LoadingIndicator(h, { size: 16, label: "Loading interactive terminal" })
                  )
              })
            )
        : null
    )

  if (model.splitThreadId === null) {
    return primaryMain
  }

  const splitThreadId = model.splitThreadId
  const splitRes = h.queries.splitSession
  const splitSnapshot = AsyncResult.isSuccess(splitRes) ? splitRes.value : null
  const splitMessages = splitSnapshot?.messages ?? []
  const mentionConvsRes = h.queries.mentionConversations
  const allVisibleConvs =
    AsyncResult.isSuccess(mentionConvsRes) &&
    Array.isArray(mentionConvsRes.value?.conversations)
      ? orderThreadsForDirectJump(mentionConvsRes.value.conversations)
      : []
  const splitCandidates = allVisibleConvs.filter((c) => c.id !== model.sessionId)
  const splitSelectItems = [
    ...splitCandidates.map((c) => ({
      value: c.id,
      label: c.title && c.title.trim().length > 0 ? c.title.trim() : `Thread ${c.id.slice(0, 8)}`
    })),
    ...(!splitCandidates.some((c) => c.id === splitThreadId)
      ? [
          {
            value: splitThreadId,
            label:
              splitSnapshot?.title && splitSnapshot.title.trim().length > 0
                ? splitSnapshot.title.trim()
                : `Thread ${splitThreadId.slice(0, 8)}`
          }
        ]
      : [])
  ]

  return h.div
    .class("flex flex-1 min-w-0 min-h-0 overflow-hidden")
    .attrs({ "data-testid": "split-thread-layout" })
    .children(
      primaryMain,
      h.section
        .class(
          "flex w-1/2 min-w-[340px] max-w-[50%] flex-col min-h-0 border-l border-subtle bg-surface overflow-hidden"
        )
        .attrs({
          "aria-label": "Split-thread compare pane",
          "data-testid": "split-thread-pane",
          "data-split-thread-id": splitThreadId
        })
        .children(
          h.div
            .class(
              "flex h-10 shrink-0 items-center justify-between gap-2 border-b border-subtle bg-surface px-3"
            )
            .children(
              h.div.class("flex items-center gap-2 min-w-0 flex-1").children(
                Icon(h, {
                  name: "columns",
                  size: 13,
                  className: "shrink-0 text-tertiary"
                }),
                Select(h, {
                  key: `split-select-${splitThreadId}`,
                  props: {
                    value: splitThreadId,
                    items: splitSelectItems,
                    size: "xs",
                    variant: "ghost",
                    ariaLabel: "Select thread to compare",
                    testId: "split-thread-select",
                    className: "min-w-0 max-w-[260px]"
                  },
                  onEmit: {
                    Picked: ({ value }) => AppMessage.SelectedSplitThread({ threadId: value })
                  }
                })
              ),
              h.div.class("flex items-center gap-1 shrink-0").children(
                Button(h, {
                  color: "secondary",
                  variant: "ghost",
                  size: "xs",
                  uniform: true,
                  attrs: {
                    "aria-label": "Swap primary and compare threads",
                    title: "Swap threads",
                    "data-testid": "split-thread-swap-btn"
                  },
                  onClick: AppMessage.SwappedSplitThreads(),
                  children: Icon(h, { name: "rotate-cw", size: 13 })
                }),
                Button(h, {
                  color: "secondary",
                  variant: "ghost",
                  size: "xs",
                  uniform: true,
                  attrs: {
                    "aria-label": "Close split-thread compare",
                    title: "Close compare pane",
                    "data-testid": "split-thread-close-btn"
                  },
                  onClick: AppMessage.ClosedSplitThread(),
                  children: Icon(h, { name: "x", size: 13 })
                })
              )
            ),
          h.div
            .class("flex flex-1 min-h-0 flex-col gap-3 overflow-y-auto px-4 py-4")
            .attrs({ "data-testid": "split-thread-messages" })
            .children(
              AsyncResult.isInitial(splitRes)
                ? h.div
                    .class("flex flex-1 items-center justify-center p-6")
                    .children(LoadingIndicator(h, { size: 15, label: "Loading compare thread" }))
                : splitMessages.length === 0
                  ? h.div
                      .class("flex flex-1 items-center justify-center p-6")
                      .children(
                        EmptyMessage(h, {
                          icon: "message-square",
                          title: "No messages yet",
                          description: "Messages in the compared thread appear live here."
                        })
                      )
                  : splitMessages.map((msg, idx) =>
                      h.div
                        .key(`split-msg-${msg.id || idx}`)
                        .class(
                          msg.role === "user"
                            ? "ml-auto max-w-[85%] rounded-lg border border-default bg-surface-secondary px-3 py-2 text-xs text-primary whitespace-pre-wrap"
                            : "max-w-full rounded-lg border border-subtle bg-surface px-3 py-2 text-xs text-primary whitespace-pre-wrap"
                        )
                        .attrs({
                          "data-testid": `split-thread-message-${idx + 1}`,
                          "data-role": msg.role
                        })
                        .children(
                          h.div
                            .class(
                              "mb-1 text-[10px] font-medium uppercase tracking-wide text-tertiary"
                            )
                            .children(msg.role === "user" ? "You" : "Assistant"),
                          h.div.class("leading-relaxed").children(msg.text)
                        )
                    )
            )
        )
    )
}
