import { Command, Mount, Subscription, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import { AttachAutoResizeTextarea, autosizeValueSignature } from "../autoResizeTextarea.ts"
import {
  formatTerminalContextChipBlock,
  formatTerminalContextChipLabel,
  type TerminalContextChip
} from "../../shared/pty-protocol.ts"
import { PreviewContextChipSchema } from "../../shared/preview-schema.ts"
import { ENABLE_WEB_EXTENDED_WORKSPACE_UI } from "../../shared/workspace-flags.ts"
import {
  buildMentionPopoverItems,
  classifyAttachmentFile,
  COMPOSER_FILE_ACCEPT_ATTR,
  ComposerDispatchMode,
  ComposerMentionFile,
  ComposerMentionPr,
  ComposerMentionThread,
  ComposerSlashCommandName,
  detectComposerTrigger,
  formatByteSize,
  MAX_COMPOSER_FILE_ATTACHMENTS,
  MAX_DOCUMENT_UPLOAD_BYTES,
  MAX_STASH_ENTRIES,
  nextPastedTextFileName,
  PromptStashEntry,
  replaceTriggerRange,
  shouldAutoAttachPastedText,
  stepPromptHistory,
  utf8ByteSize,
  writeLocalDispatchMode,
  writeLocalPromptStash,
  type ComposerPopoverItem
} from "../../shared/composer.ts"
import {
  AgentRuntimeHostScope,
  AgentRuntimeKind,
  AgentRuntimeStatus,
  type AgentRuntimeRecord
} from "../../shared/agent-runtimes.ts"
import {
  DEFAULT_PROVIDER_MODELS,
  defaultHarnessForProvider,
  formatShortModelName,
  MANAGED_PROVIDER_ACCOUNT_ID,
  ProviderAccountPublic,
  ProviderAccountStatus,
  ProviderAuthKind,
  ProviderExecutionScope,
  ProviderKind,
  providerDisplayName
} from "../../shared/provider-accounts.ts"
import { ProviderHarnessSchema, type ProviderHarness } from "../../shared/provider-adapter.ts"
import { formatVoiceStateLabel } from "../../shared/voice.ts"
import {
  detectPasteableWebUrl,
  WebDocumentResultSchema,
  webDocumentToContextChip
} from "../../shared/web-reader.ts"
import {
  ContextChipRecord,
  FileAttachmentRef,
  ImageAttachment,
  MAX_IMAGE_ATTACHMENTS,
  QueuedTurnItem
} from "../../shared/wire.ts"
import { DiffReviewCommentChip } from "../../shared/workspace.ts"
import { Icon, IconName } from "../Icon.ts"
import {
  subscribeComposerCitations,
  type ComposerCitationPayload
} from "./AssistantSelectionToolbar.ts"
import { renderComposerStashMenu } from "./ComposerStashMenu.ts"
import {
  contextChipIconName,
  diffReviewCommentToContextChip,
  renderContextChip,
  renderFileAttachmentChip
} from "./ContextChip.ts"
import { attachmentPreviewUrl, processImageFiles } from "./ImageAttachments.ts"
import { QueuedRunsBar } from "./QueuedRunsBar.ts"

export const T3VoiceState = Schema.Literals([
  "off",
  "dictating",
  "listening",
  "thinking",
  "speaking",
  "error"
])
export type T3VoiceState = typeof T3VoiceState.Type

export const T3ControlSize = Schema.Literals(["sm", "xs"])
export type T3ControlSize = typeof T3ControlSize.Type

export const T3RuntimeMode = Schema.Literals(["approval-required", "plan", "full-access"])
export type T3RuntimeMode = typeof T3RuntimeMode.Type

export const T3EffortLevel = Schema.Literals(["low", "medium", "high", "max"])
export type T3EffortLevel = typeof T3EffortLevel.Type

export const T3ComposerRuntimeOptionSchema = Schema.Struct({
  runtimeId: Schema.String,
  displayName: Schema.String,
  kind: AgentRuntimeKind,
  hostScope: AgentRuntimeHostScope,
  status: AgentRuntimeStatus,
  model: Schema.optional(Schema.String),
  providerAccountId: Schema.optional(Schema.String),
  desktopHostId: Schema.optional(Schema.String),
  desktopHostLabel: Schema.optional(Schema.String),
  registryAgentId: Schema.optional(Schema.String),
  supportsEffort: Schema.optional(Schema.Boolean)
})
export type T3ComposerRuntimeOption = typeof T3ComposerRuntimeOptionSchema.Type

export const agentRuntimeToComposerOption = (
  rt: AgentRuntimeRecord
): T3ComposerRuntimeOption => {
  const tc = rt.transportConfig
  const transportModel =
    tc.kind === "remote_api" ||
    tc.kind === "remote_ws" ||
    tc.kind === "openai_compat" ||
    tc.kind === "a2a"
      ? tc.model
      : undefined
  return {
    runtimeId: rt.runtimeId,
    displayName: rt.displayName,
    kind: rt.kind,
    hostScope: rt.hostScope,
    status: rt.status,
    ...(transportModel !== undefined && transportModel.length > 0 ? { model: transportModel } : {}),
    ...(rt.providerAccountId !== undefined ? { providerAccountId: rt.providerAccountId } : {}),
    ...(rt.desktopHostId !== undefined ? { desktopHostId: rt.desktopHostId } : {}),
    ...(rt.registryAgentId !== undefined ? { registryAgentId: rt.registryAgentId } : {}),
    supportsEffort: rt.kind === "native"
  }
}

export const T3ModelOptionSchema = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  provider: Schema.String,
  providerIcon: IconName,
  badge: Schema.optional(Schema.String),
  providerAccountId: Schema.optional(Schema.String),
  providerKind: Schema.optional(ProviderKind),
  authKind: Schema.optional(ProviderAuthKind),
  executionScope: Schema.optional(ProviderExecutionScope),
  desktopHostLabel: Schema.optional(Schema.String),
  hostOnline: Schema.optional(Schema.Boolean),
  status: Schema.optional(ProviderAccountStatus),
  supportsEffort: Schema.optional(Schema.Boolean),
  harness: Schema.optional(ProviderHarnessSchema),
  runtimeId: Schema.optional(Schema.String),
  runtimeKind: Schema.optional(AgentRuntimeKind),
  runtimeLabel: Schema.optional(Schema.String),
  hostScope: Schema.optional(AgentRuntimeHostScope),
  desktopHostId: Schema.optional(Schema.String)
})
export type T3ModelOption = typeof T3ModelOptionSchema.Type

export const T3SelectedModelTarget = Schema.Struct({
  model: Schema.String,
  label: Schema.String,
  providerAccountId: Schema.optional(Schema.String),
  harness: Schema.optional(ProviderHarnessSchema),
  executionScope: Schema.optional(ProviderExecutionScope),
  desktopHostLabel: Schema.optional(Schema.String),
  runtimeId: Schema.optional(Schema.String),
  runtimeKind: Schema.optional(AgentRuntimeKind),
  runtimeLabel: Schema.optional(Schema.String),
  desktopHostId: Schema.optional(Schema.String)
})
export type T3SelectedModelTarget = typeof T3SelectedModelTarget.Type

export const T3HandoffHostOption = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  platform: Schema.optional(Schema.String),
  online: Schema.Boolean
})
export type T3HandoffHostOption = typeof T3HandoffHostOption.Type

const MAX_MULTI_MODEL_SELECTION = 6

const modelTargetKey = (
  modelId: string,
  providerAccountId?: string | null | undefined,
  runtimeId?: string | null | undefined
): string =>
  runtimeId && runtimeId.length > 0
    ? `rt::${runtimeId}::${modelId}`
    : `${providerAccountId ?? ""}::${modelId}`

const optionToModelTarget = (opt: T3ModelOption): T3SelectedModelTarget => ({
  model: opt.id,
  label: opt.label,
  ...(opt.providerAccountId !== undefined ? { providerAccountId: opt.providerAccountId } : {}),
  ...(opt.harness !== undefined ? { harness: opt.harness } : {}),
  ...(opt.executionScope !== undefined ? { executionScope: opt.executionScope } : {}),
  ...(opt.desktopHostLabel !== undefined ? { desktopHostLabel: opt.desktopHostLabel } : {}),
  ...(opt.runtimeId !== undefined ? { runtimeId: opt.runtimeId } : {}),
  ...(opt.runtimeKind !== undefined ? { runtimeKind: opt.runtimeKind } : {}),
  ...(opt.runtimeLabel !== undefined ? { runtimeLabel: opt.runtimeLabel } : {}),
  ...(opt.desktopHostId !== undefined ? { desktopHostId: opt.desktopHostId } : {})
})

export const runtimeKindIcon = (kind: AgentRuntimeKind): IconName => {
  switch (kind) {
    case "remote_api":
    case "remote_ws":
    case "acp_remote":
    case "a2a":
      return "cloud"
    case "openai_compat":
      return "zap"
    case "acp_registry":
    case "acp_local":
      return "bot"
    case "native":
      return "sparkles"
  }
}

export const providerKindIcon = (provider: ProviderKind): IconName => {
  switch (provider) {
    case "anthropic":
      return "bot"
    case "openai":
      return "terminal"
    case "google":
      return "brain"
    case "openagents":
      return "sparkles"
  }
}

export const T3_DEFAULT_MODELS: ReadonlyArray<T3ModelOption> =
  DEFAULT_PROVIDER_MODELS.openagents.map((m, idx) => ({
    id: m.id,
    label: m.label,
    provider: "OpenAgents Managed",
    providerIcon: "sparkles" as const,
    ...(idx === 0 ? { badge: "Default" } : {}),
    providerAccountId: MANAGED_PROVIDER_ACCOUNT_ID,
    providerKind: "openagents" as const,
    authKind: "managed_credits" as const,
    executionScope: "cloud_and_local" as const,
    status: "connected" as const,
    supportsEffort: m.supportsEffort,
    harness: "oa-worker" as const
  }))

const buildConnectedRuntimeOptions = (
  runtimes: ReadonlyArray<T3ComposerRuntimeOption> | undefined,
  seenAccountIds: ReadonlySet<string>
): ReadonlyArray<T3ModelOption> => {
  if (!runtimes || runtimes.length === 0) return []
  const out: Array<T3ModelOption> = []
  const seenRuntimeIds = new Set<string>()
  const sorted = [...runtimes].sort((a, b) => {
    const aConn = a.status === "connected" ? 0 : 1
    const bConn = b.status === "connected" ? 0 : 1
    if (aConn !== bConn) return aConn - bConn
    return a.displayName.localeCompare(b.displayName)
  })
  for (const rt of sorted) {
    if (rt.status === "disabled") continue
    if (seenRuntimeIds.has(rt.runtimeId)) continue
    // Skip projected native runtimes already represented by OpenAgents Managed / provider accounts
    if (
      rt.kind === "native" &&
      (rt.runtimeId.startsWith("native:") ||
        (rt.providerAccountId !== undefined && seenAccountIds.has(rt.providerAccountId)))
    ) {
      continue
    }
    seenRuntimeIds.add(rt.runtimeId)
    const statusMapped: ProviderAccountStatus =
      rt.status === "auth_required"
        ? "needs_reauth"
        : rt.status === "offline"
          ? "error"
          : "connected"
    const badge =
      rt.status === "auth_required"
        ? "Auth required"
        : rt.status === "offline"
          ? "Offline"
          : rt.status === "degraded"
            ? "Degraded"
            : rt.hostScope === "desktop"
              ? "Local"
              : rt.hostScope === "remote"
                ? "Remote"
                : undefined
    const executionScope: ProviderExecutionScope =
      rt.hostScope === "desktop" ? "local_only" : "cloud_and_local"
    const modelId = rt.model?.trim() || rt.registryAgentId?.trim() || rt.runtimeId
    out.push({
      id: modelId,
      label: rt.displayName,
      provider: "Connected Runtimes",
      providerIcon: runtimeKindIcon(rt.kind),
      ...(badge !== undefined ? { badge } : {}),
      ...(rt.providerAccountId !== undefined ? { providerAccountId: rt.providerAccountId } : {}),
      executionScope,
      ...(rt.desktopHostLabel !== undefined ? { desktopHostLabel: rt.desktopHostLabel } : {}),
      ...(rt.desktopHostId !== undefined ? { desktopHostId: rt.desktopHostId } : {}),
      hostOnline: rt.status !== "offline",
      status: statusMapped,
      supportsEffort: rt.supportsEffort ?? false,
      runtimeId: rt.runtimeId,
      runtimeKind: rt.kind,
      runtimeLabel: rt.displayName,
      hostScope: rt.hostScope
    })
  }
  return out
}

export const buildComposerModelOptions = (
  accounts: ReadonlyArray<ProviderAccountPublic> | undefined,
  runtimes?: ReadonlyArray<T3ComposerRuntimeOption> | undefined
): ReadonlyArray<T3ModelOption> => {
  const seenAccountIds = new Set<string>()
  const baseModels: Array<T3ModelOption> = []

  if (!accounts || accounts.length === 0) {
    baseModels.push(...T3_DEFAULT_MODELS)
    seenAccountIds.add(MANAGED_PROVIDER_ACCOUNT_ID)
  } else {
    const out: Array<T3ModelOption> = []
    let hasManaged = false

    // Sort OpenAgents Managed first, then connected BYO accounts, then accounts needing attention
    const sorted = [...accounts].sort((a, b) => {
      const aManaged = a.provider === "openagents" || a.providerAccountId === MANAGED_PROVIDER_ACCOUNT_ID ? 0 : 1
      const bManaged = b.provider === "openagents" || b.providerAccountId === MANAGED_PROVIDER_ACCOUNT_ID ? 0 : 1
      if (aManaged !== bManaged) return aManaged - bManaged
      const aConn = a.status === "connected" ? 0 : 1
      const bConn = b.status === "connected" ? 0 : 1
      if (aConn !== bConn) return aConn - bConn
      return a.label.localeCompare(b.label)
    })

    for (const acct of sorted) {
      if (acct.status === "disconnected") continue
      if (seenAccountIds.has(acct.providerAccountId)) continue
      seenAccountIds.add(acct.providerAccountId)
      if (acct.provider === "openagents" || acct.providerAccountId === MANAGED_PROVIDER_ACCOUNT_ID) {
        hasManaged = true
      }

      const models =
        acct.availableModels.length > 0
          ? acct.availableModels
          : DEFAULT_PROVIDER_MODELS[acct.provider]
      const providerGroupLabel =
        acct.provider === "openagents"
          ? "OpenAgents Managed"
          : acct.label.trim().length > 0
            ? acct.label.trim()
            : providerDisplayName(acct.provider)
      const icon = providerKindIcon(acct.provider)
      const harness: ProviderHarness = defaultHarnessForProvider(acct.provider)
      const scopeOrStatusBadge =
        acct.status === "needs_reauth"
          ? "Reconnect"
          : acct.status === "rate_limited"
            ? "Rate limited"
            : acct.status === "error"
              ? "Error"
              : acct.executionScope === "local_only"
                ? acct.hostOnline === false
                  ? "Local · offline"
                  : "Local"
                : undefined

      for (const m of models) {
        out.push({
          id: m.id,
          label: m.label,
          provider: providerGroupLabel,
          providerIcon: icon,
          ...(scopeOrStatusBadge !== undefined ? { badge: scopeOrStatusBadge } : {}),
          providerAccountId: acct.providerAccountId,
          providerKind: acct.provider,
          authKind: acct.authKind,
          executionScope: acct.executionScope,
          ...(acct.desktopHostLabel !== undefined ? { desktopHostLabel: acct.desktopHostLabel } : {}),
          ...(acct.hostOnline !== undefined ? { hostOnline: acct.hostOnline } : {}),
          status: acct.status,
          supportsEffort: m.supportsEffort,
          harness
        })
      }
    }

    if (!hasManaged) {
      baseModels.push(...T3_DEFAULT_MODELS, ...out)
    } else {
      baseModels.push(...(out.length > 0 ? out : T3_DEFAULT_MODELS))
    }
  }

  const runtimeOptions = buildConnectedRuntimeOptions(runtimes, seenAccountIds)
  return runtimeOptions.length > 0 ? [...baseModels, ...runtimeOptions] : baseModels
}

interface RuntimeModeMeta {
  readonly mode: T3RuntimeMode
  readonly label: string
  readonly description: string
  readonly icon: IconName
}

const RUNTIME_MODES: ReadonlyArray<RuntimeModeMeta> = [
  {
    mode: "approval-required",
    label: "Ask before edits",
    description: "Prompts for confirmation before modifying files or running shell commands.",
    icon: "shield"
  },
  {
    mode: "plan",
    label: "Plan mode",
    description: "Read-only exploration and step-by-step planning before making any changes.",
    icon: "list-checks"
  },
  {
    mode: "full-access",
    label: "Full access",
    description: "Runs tools, edits files, and executes commands autonomously without asking.",
    icon: "terminal"
  }
]

const normalizeEffort = (raw: string | undefined): T3EffortLevel => {
  if (raw === "low" || raw === "medium" || raw === "high" || raw === "max") {
    return raw
  }
  return "low"
}

const ComposerHistoryItemSchema = Schema.Struct({
  id: Schema.String,
  prompt: Schema.String,
  chips: Schema.Array(ContextChipRecord)
})

const HistoryPositionSchema = Schema.Struct({
  entryId: Schema.String,
  recalled: Schema.String
})

const SavedDraftSchema = Schema.Struct({
  prompt: Schema.String,
  chips: Schema.Array(ContextChipRecord),
  attachments: Schema.Array(ImageAttachment),
  fileAttachments: Schema.Array(FileAttachmentRef)
})

export const T3ComposerProps = Schema.Struct({
  sessionId: Schema.optional(Schema.String),
  models: Schema.optional(Schema.Array(T3ModelOptionSchema)),
  providerAccounts: Schema.optional(Schema.Array(ProviderAccountPublic)),
  providerAccountId: Schema.optional(Schema.NullOr(Schema.String)),
  runtimes: Schema.optional(Schema.Array(T3ComposerRuntimeOptionSchema)),
  selectedRuntimeId: Schema.optional(Schema.NullOr(Schema.String)),
  model: Schema.optional(Schema.String),
  effort: Schema.optional(Schema.String),
  runtimeMode: Schema.optional(T3RuntimeMode),
  dispatchMode: Schema.optional(ComposerDispatchMode),
  queuedTurns: Schema.optional(Schema.Array(QueuedTurnItem)),
  mentionFiles: Schema.optional(Schema.Array(ComposerMentionFile)),
  mentionPrs: Schema.optional(Schema.Array(ComposerMentionPr)),
  mentionThreads: Schema.optional(Schema.Array(ComposerMentionThread)),
  promptHistory: Schema.optional(Schema.Array(ComposerHistoryItemSchema)),
  promptSuggestions: Schema.optional(Schema.Array(Schema.String)),
  initialStashEntries: Schema.optional(Schema.Array(PromptStashEntry)),
  placeholder: Schema.optional(Schema.String),
  controlSize: Schema.optional(T3ControlSize),
  showContextStrip: Schema.optional(Schema.Boolean),
  running: Schema.optional(Schema.Boolean),
  submitting: Schema.optional(Schema.Boolean),
  autoFocus: Schema.optional(Schema.Boolean),
  ariaLabel: Schema.optional(Schema.String),
  textareaTestId: Schema.optional(Schema.String),
  sendAriaLabel: Schema.optional(Schema.String),
  stopAriaLabel: Schema.optional(Schema.String),
  sendTestId: Schema.optional(Schema.String),
  stopTestId: Schema.optional(Schema.String),
  envTestId: Schema.optional(Schema.String),
  environmentLabel: Schema.optional(Schema.String),
  branchLabel: Schema.optional(Schema.String),
  voiceState: Schema.optional(T3VoiceState),
  voiceDuplexActive: Schema.optional(Schema.Boolean),
  voiceLevel: Schema.optional(Schema.Number),
  voicePartial: Schema.optional(Schema.String),
  voiceError: Schema.optional(Schema.NullOr(Schema.String)),
  allowMultiModel: Schema.optional(Schema.Boolean),
  allowTargetHandoff: Schema.optional(Schema.Boolean),
  executionTarget: Schema.optional(Schema.Literals(["cloud", "desktop"])),
  desktopHostId: Schema.optional(Schema.NullOr(Schema.String)),
  desktopHosts: Schema.optional(Schema.Array(T3HandoffHostOption)),
  draftKey: Schema.optional(Schema.String),
  testId: Schema.optional(Schema.String)
})
export type T3ComposerProps = typeof T3ComposerProps.Type

export const T3ComposerEvents = UiSchema.TaggedEnum({
  Submitted: {
    prompt: Schema.String,
    attachments: Schema.Array(ImageAttachment),
    fileAttachments: Schema.optional(Schema.Array(FileAttachmentRef)),
    chips: Schema.optional(Schema.Array(ContextChipRecord)),
    action: Schema.optional(ComposerDispatchMode),
    model: Schema.String,
    providerAccountId: Schema.optional(Schema.String),
    harness: Schema.optional(ProviderHarnessSchema),
    runtimeId: Schema.optional(Schema.String),
    runtimeKind: Schema.optional(AgentRuntimeKind),
    runtimeLabel: Schema.optional(Schema.String),
    effort: T3EffortLevel,
    runtimeMode: T3RuntimeMode
  },
  SubmittedMultiModel: {
    prompt: Schema.String,
    attachments: Schema.Array(ImageAttachment),
    fileAttachments: Schema.optional(Schema.Array(FileAttachmentRef)),
    chips: Schema.optional(Schema.Array(ContextChipRecord)),
    effort: T3EffortLevel,
    runtimeMode: T3RuntimeMode,
    targets: Schema.Array(T3SelectedModelTarget)
  },
  RequestedTargetHandoff: {
    target: Schema.Literals(["cloud", "desktop"]),
    desktopHostId: Schema.optional(Schema.String)
  },
  ChangedDraft: {
    prompt: Schema.String,
    attachments: Schema.Array(ImageAttachment)
  },
  Stopped: {},
  ChangedModel: {
    model: Schema.String,
    providerAccountId: Schema.optional(Schema.String),
    harness: Schema.optional(ProviderHarnessSchema),
    runtimeId: Schema.optional(Schema.String),
    runtimeKind: Schema.optional(AgentRuntimeKind),
    runtimeLabel: Schema.optional(Schema.String)
  },
  ChangedEffort: { effort: T3EffortLevel },
  ChangedRuntimeMode: { mode: T3RuntimeMode },
  ChangedDispatchMode: { mode: ComposerDispatchMode },
  RequestedSendQueuedNow: { id: Schema.String },
  RequestedRemoveQueued: { id: Schema.String },
  SavedQueuedEdit: {
    id: Schema.String,
    prompt: Schema.String,
    attachments: Schema.Array(ImageAttachment),
    fileAttachments: Schema.Array(FileAttachmentRef),
    chips: Schema.Array(ContextChipRecord),
    sendNow: Schema.Boolean
  },
  ExecutedSlashCommand: {
    command: ComposerSlashCommandName,
    args: Schema.String
  },
  UpdatedStashEntries: {
    entries: Schema.Array(PromptStashEntry)
  },
  RequestedOpenEnvironments: {},
  RequestedIngestUrl: { url: Schema.String },
  ToggledDictation: {},
  ToggledLiveVoice: {},
  StoppedVoice: {}
})
export type T3ComposerEvents = typeof T3ComposerEvents.Type

export const T3ContextChipSchema = Schema.Struct({
  id: Schema.String,
  terminalId: Schema.String,
  terminalLabel: Schema.String,
  lineStart: Schema.Number,
  lineEnd: Schema.Number,
  text: Schema.String
})
export type T3ContextChip = typeof T3ContextChipSchema.Type

const T3ComposerModel = Schema.Struct({
  prompt: Schema.String,
  chips: Schema.Array(ContextChipRecord),
  attachments: Schema.Array(ImageAttachment),
  contextChips: Schema.Array(T3ContextChipSchema),
  fileAttachments: Schema.Array(FileAttachmentRef),
  processingImages: Schema.Boolean,
  processingDocuments: Schema.Boolean,
  attachmentError: Schema.NullOr(Schema.String),
  pasteNotice: Schema.NullOr(Schema.String),
  draggingImages: Schema.Boolean,
  selectedModelId: Schema.String,
  selectedProviderAccountId: Schema.NullOr(Schema.String),
  selectedHarness: Schema.NullOr(ProviderHarnessSchema),
  selectedRuntimeId: Schema.NullOr(Schema.String),
  selectedRuntimeKind: Schema.NullOr(AgentRuntimeKind),
  selectedRuntimeLabel: Schema.NullOr(Schema.String),
  selectedModels: Schema.Array(T3SelectedModelTarget),
  effort: T3EffortLevel,
  runtimeMode: T3RuntimeMode,
  dispatchModeOverride: Schema.NullOr(ComposerDispatchMode),
  modelPickerOpen: Schema.Boolean,
  permissionsOpen: Schema.Boolean,
  handoffMenuOpen: Schema.Boolean,
  stashOpen: Schema.Boolean,
  stashEntries: Schema.Array(PromptStashEntry),
  modelSearch: Schema.String,
  highlightedModelIndex: Schema.Number,
  previewMode: Schema.NullOr(T3RuntimeMode),
  mentionDismissedForPrompt: Schema.NullOr(Schema.String),
  mentionIndex: Schema.Number,
  historyPosition: Schema.NullOr(HistoryPositionSchema),
  editingQueuedId: Schema.NullOr(Schema.String),
  savedDraftBeforeEdit: Schema.NullOr(SavedDraftSchema),
  inlinePasteBypassActive: Schema.Boolean,
  suggestionIndex: Schema.Number,
  dismissedSuggestionsKey: Schema.NullOr(Schema.String),
  ingestingUrl: Schema.NullOr(Schema.String),
  dismissedUrlChip: Schema.NullOr(Schema.String)
})

const T3ComposerMessage = UiSchema.TaggedEnum({
  UpdatedPrompt: { value: Schema.String },
  AppliedExternalPrefill: { text: Schema.String, append: Schema.Boolean },
  AddedContextChip: { chip: T3ContextChipSchema },
  AddedDiffReviewChip: { chip: DiffReviewCommentChip },
  RemovedContextChip: { id: Schema.String },
  ReceivedPreviewChip: { chip: PreviewContextChipSchema },
  AppliedExternalDraft: {
    draftKey: Schema.String,
    prompt: Schema.String,
    attachments: Schema.Array(ImageAttachment)
  },
  ReceivedCitation: { messageId: Schema.String, text: Schema.String },
  ChoseFiles: { files: Schema.Array(Schema.instanceOf(File)) },
  CompletedProcessImages: {
    attachments: Schema.Array(ImageAttachment),
    error: Schema.NullOr(Schema.String)
  },
  CompletedProcessDocuments: {
    fileAttachments: Schema.Array(FileAttachmentRef),
    error: Schema.NullOr(Schema.String)
  },
  RemovedAttachment: { id: Schema.String },
  RemovedFileAttachment: { id: Schema.String },
  RemovedChip: { id: Schema.String },
  DismissedAttachmentError: {},
  DismissedPasteNotice: {},
  ChangedDraggingImages: { dragging: Schema.Boolean },
  HandledLargePaste: { text: Schema.String, bypassInline: Schema.Boolean },
  ArmedInlinePasteBypass: {},
  ToggledModelPicker: {},
  ToggledPermissions: {},
  ToggledHandoffMenu: {},
  ToggledStashMenu: {},
  ClosedPopovers: {},
  UpdatedModelSearch: { value: Schema.String },
  MovedModelHighlight: { delta: Schema.Number, count: Schema.Number },
  SelectedModel: {
    id: Schema.String,
    providerAccountId: Schema.optional(Schema.String),
    harness: Schema.optional(ProviderHarnessSchema),
    runtimeId: Schema.optional(Schema.String),
    runtimeKind: Schema.optional(AgentRuntimeKind),
    runtimeLabel: Schema.optional(Schema.String)
  },
  ToggledMultiModel: {
    target: T3SelectedModelTarget
  },
  RemovedMultiModel: {
    key: Schema.String
  },
  ClearedMultiModels: {},
  PickedHandoffTarget: {
    target: Schema.Literals(["cloud", "desktop"]),
    desktopHostId: Schema.optional(Schema.String)
  },
  SelectedEffort: { effort: T3EffortLevel },
  SelectedRuntimeMode: { mode: T3RuntimeMode },
  SelectedDispatchMode: { mode: ComposerDispatchMode },
  HoveredRuntimeMode: { mode: Schema.NullOr(T3RuntimeMode) },
  MovedMentionHighlight: { delta: Schema.Number, count: Schema.Number },
  PickedMentionIndex: { index: Schema.Number },
  DismissedMentionPopover: {},
  SteppedHistory: { direction: Schema.Literals(["backward", "forward"]) },
  TriggeredStashShortcut: {},
  RestoredStashEntry: { id: Schema.String },
  DeletedStashEntry: { id: Schema.String },
  StartedEditingQueued: { id: Schema.String },
  CancelledEditingQueued: {},
  ClickedSendQueuedNow: { id: Schema.String },
  ClickedRemoveQueued: { id: Schema.String },
  RequestedSubmit: { overrideAction: Schema.optional(ComposerDispatchMode) },
  RequestedStop: {},
  ClickedEnvironments: {},
  AcceptedPromptSuggestion: { text: Schema.String },
  DismissedPromptSuggestion: { key: Schema.String },
  CycledPromptSuggestion: { count: Schema.Number },
  ClickedIngestUrl: { url: Schema.String },
  CompletedIngestUrl: {
    url: Schema.String,
    chip: Schema.NullOr(ContextChipRecord),
    error: Schema.NullOr(Schema.String)
  },
  ClickedDictation: {},
  ClickedLiveVoice: {},
  ClickedStopVoice: {}
})

const nextLocalId = (prefix: string): string => {
  if (typeof globalThis.crypto !== "undefined" && typeof globalThis.crypto.randomUUID === "function") {
    return `${prefix}_${globalThis.crypto.randomUUID().replace(/-/g, "").slice(0, 14)}`
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
}

const ProcessComposerImages = Command.make(
  "t3-composer/ProcessImages",
  {
    args: {
      files: Schema.Array(Schema.instanceOf(File)),
      existingCount: Schema.Number
    },
    mode: "queue"
  },
  ({ files, existingCount }) =>
    Effect.promise(async () => {
      const result = await processImageFiles(files, existingCount)
      return T3ComposerMessage.CompletedProcessImages({
        attachments: [...result.attachments],
        error: result.error
      })
    })
)

const uploadOrReadSingleDocument = async (
  file: File,
  sessionId?: string | undefined
): Promise<FileAttachmentRef> => {
  const classified = classifyAttachmentFile(file.name, file.type)
  if (!classified.supported) {
    throw new Error(`Unsupported file format "${file.name}".`)
  }
  if (file.size === 0) {
    throw new Error(`"${file.name}" is empty.`)
  }
  if (file.size > MAX_DOCUMENT_UPLOAD_BYTES) {
    throw new Error(
      `"${file.name}" exceeds the ${formatByteSize(MAX_DOCUMENT_UPLOAD_BYTES)} upload limit.`
    )
  }

  // Try live server upload + isolated extraction endpoint when in an HTTP browser session
  const canUploadToServer =
    typeof sessionId === "string" &&
    sessionId.trim().length > 0 &&
    typeof globalThis.fetch === "function" &&
    typeof window !== "undefined" &&
    typeof window.location?.origin === "string" &&
    window.location.origin.startsWith("http")

  if (canUploadToServer) {
    try {
      const form = new FormData()
      form.append("file", file, file.name)
      const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/uploads`, {
        method: "POST",
        body: form
      })
      if (res.ok) {
        const payload = (await res.json()) as { attachment?: unknown }
        const decoded = Schema.decodeUnknownOption(FileAttachmentRef)(payload.attachment)
        if (decoded._tag === "Some") {
          return decoded.value
        }
      } else {
        const errBody = (await res.json().catch(() => ({}))) as { error?: unknown }
        if (typeof errBody.error === "string" && errBody.error.length > 0) {
          throw new Error(errBody.error)
        }
      }
    } catch (err) {
      // Only rethrow explicit server validation errors; fall back to local text read in offline/test envs
      if (err instanceof Error && !err.message.toLowerCase().includes("fetch")) {
        throw err
      }
    }
  }

  // Local client-side fallback for text/code/csv/ipynb files (and headless DOM tests)
  let extractedText: string | undefined = undefined
  if (
    classified.category === "text" ||
    classified.category === "code" ||
    classified.category === "csv" ||
    classified.category === "ipynb" ||
    classified.category === "pasted-text"
  ) {
    extractedText = await file.text()
  }

  return {
    id: nextLocalId("doc"),
    name: file.name || "attachment",
    mimeType: classified.mimeType,
    sizeBytes: file.size,
    category: classified.category,
    ...(extractedText !== undefined
      ? { extractedText, extractedChars: extractedText.length }
      : {}),
    source: "upload",
    status: "ready"
  }
}

const ProcessComposerDocuments = Command.make(
  "t3-composer/ProcessDocuments",
  {
    args: {
      files: Schema.Array(Schema.instanceOf(File)),
      existingCount: Schema.Number,
      sessionId: Schema.optional(Schema.String)
    },
    mode: "queue"
  },
  ({ files, existingCount, sessionId }) =>
    Effect.promise(async () => {
      const remaining = Math.max(0, MAX_COMPOSER_FILE_ATTACHMENTS - existingCount)
      if (remaining === 0) {
        return T3ComposerMessage.CompletedProcessDocuments({
          fileAttachments: [],
          error: `You can attach up to ${MAX_COMPOSER_FILE_ATTACHMENTS} files per message.`
        })
      }
      const accepted = files.slice(0, remaining)
      let firstError: string | null =
        files.length > remaining
          ? `Only the first ${MAX_COMPOSER_FILE_ATTACHMENTS} files can be attached per message.`
          : null
      const out: Array<FileAttachmentRef> = []
      for (const file of accepted) {
        try {
          out.push(await uploadOrReadSingleDocument(file, sessionId))
        } catch (err) {
          if (firstError === null) {
            firstError = err instanceof Error ? err.message : `Could not attach "${file.name}".`
          }
        }
      }
      return T3ComposerMessage.CompletedProcessDocuments({
        fileAttachments: out,
        error: firstError
      })
    })
)

const IngestComposerUrl = Command.make(
  "t3-composer/IngestUrl",
  {
    args: {
      url: Schema.String
    },
    mode: "switch"
  },
  ({ url }) =>
    Effect.promise(async () => {
      if (typeof globalThis.fetch !== "function") {
        return T3ComposerMessage.CompletedIngestUrl({
          url,
          chip: null,
          error: "Network fetch is unavailable."
        })
      }
      try {
        const res = await globalThis.fetch("/api/web/fetch", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ url })
        })
        const payload = (await res.json().catch(() => ({}))) as {
          readonly documents?: ReadonlyArray<unknown>
          readonly error?: unknown
        }
        if (!res.ok) {
          const errMsg =
            typeof payload.error === "string" && payload.error.length > 0
              ? payload.error
              : `Failed to read URL (HTTP ${res.status}).`
          return T3ComposerMessage.CompletedIngestUrl({
            url,
            chip: null,
            error: errMsg
          })
        }
        const firstRaw = Array.isArray(payload.documents) ? payload.documents[0] : undefined
        const decoded = Schema.decodeUnknownOption(WebDocumentResultSchema)(firstRaw)
        if (decoded._tag === "None") {
          return T3ComposerMessage.CompletedIngestUrl({
            url,
            chip: null,
            error: "No readable article or document content returned."
          })
        }
        return T3ComposerMessage.CompletedIngestUrl({
          url,
          chip: webDocumentToContextChip(decoded.value, nextLocalId("web")),
          error: null
        })
      } catch (err) {
        return T3ComposerMessage.CompletedIngestUrl({
          url,
          chip: null,
          error: err instanceof Error ? err.message : "Failed to read URL."
        })
      }
    })
)

type PasteDropEvent =
  | { readonly _tag: "Files"; readonly files: ReadonlyArray<File> }
  | { readonly _tag: "Dragging"; readonly dragging: boolean }
  | { readonly _tag: "LargePaste"; readonly text: string; readonly bypassInline: boolean }

export type ComposerContextChipInput = TerminalContextChip | DiffReviewCommentChip

const activeComposerPrefillListeners = new Set<(text: string, append: boolean) => void>()
const activeComposerContextChipListeners = new Set<(chip: ComposerContextChipInput) => void>()
const activeComposerPreviewChipListeners = new Set<(chip: PreviewContextChipSchema) => void>()
const activeComposerDraftListeners = new Set<
  (draftKey: string, prompt: string, attachments: ReadonlyArray<ImageAttachment>) => void
>()
let pendingComposerPrefill: { readonly text: string; readonly append: boolean } | null = null

export const dispatchComposerPrefill = (text: string, append = false): boolean => {
  if (activeComposerPrefillListeners.size === 0) {
    pendingComposerPrefill = { text, append }
    return false
  }
  pendingComposerPrefill = null
  for (const fn of activeComposerPrefillListeners) {
    try {
      fn(text, append)
    } catch {
      // isolate listener errors
    }
  }
  return true
}

export const dispatchComposerContextChip = (chip: ComposerContextChipInput): boolean => {
  if (activeComposerContextChipListeners.size === 0) return false
  for (const fn of activeComposerContextChipListeners) {
    try {
      fn(chip)
    } catch {
      // isolate listener errors
    }
  }
  return true
}

export const dispatchComposerPreviewChip = (chip: PreviewContextChipSchema): boolean => {
  if (activeComposerPreviewChipListeners.size === 0) return false
  for (const fn of activeComposerPreviewChipListeners) {
    try {
      fn(chip)
    } catch {
      // isolate listener errors
    }
  }
  return true
}

export const dispatchComposerDraft = (
  draftKey: string,
  prompt: string,
  attachments: ReadonlyArray<ImageAttachment>
): boolean => {
  if (activeComposerDraftListeners.size === 0) return false
  for (const fn of activeComposerDraftListeners) {
    try {
      fn(draftKey, prompt, attachments)
    } catch {
      // isolate listener errors
    }
  }
  return true
}

const composerExternalPrefillSubscription = Subscription.make(
  "t3-composer/ExternalPrefill",
  Stream.callback<typeof T3ComposerMessage.Type>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const listener = (text: string, append: boolean) => {
          Queue.offerUnsafe(queue, T3ComposerMessage.AppliedExternalPrefill({ text, append }))
        }
        const chipListener = (chip: ComposerContextChipInput) => {
          if ("terminalId" in chip) {
            Queue.offerUnsafe(queue, T3ComposerMessage.AddedContextChip({ chip }))
          } else {
            Queue.offerUnsafe(queue, T3ComposerMessage.AddedDiffReviewChip({ chip }))
          }
        }
        const previewChipListener = (chip: PreviewContextChipSchema) => {
          Queue.offerUnsafe(queue, T3ComposerMessage.ReceivedPreviewChip({ chip }))
        }
        const draftListener = (
          draftKey: string,
          prompt: string,
          attachments: ReadonlyArray<ImageAttachment>
        ) => {
          Queue.offerUnsafe(
            queue,
            T3ComposerMessage.AppliedExternalDraft({
              draftKey,
              prompt,
              attachments: [...attachments]
            })
          )
        }
        activeComposerPrefillListeners.add(listener)
        activeComposerContextChipListeners.add(chipListener)
        activeComposerPreviewChipListeners.add(previewChipListener)
        activeComposerDraftListeners.add(draftListener)
        if (pendingComposerPrefill !== null) {
          const queued = pendingComposerPrefill
          pendingComposerPrefill = null
          listener(queued.text, queued.append)
        }
        return () => {
          activeComposerPrefillListeners.delete(listener)
          activeComposerContextChipListeners.delete(chipListener)
          activeComposerPreviewChipListeners.delete(previewChipListener)
          activeComposerDraftListeners.delete(draftListener)
        }
      }),
      (cleanup) => Effect.sync(cleanup)
    )
  )
)

const composerCitationSubscription = subscribeComposerCitations(
  "t3-composer/Citations",
  (citation: ComposerCitationPayload) =>
    T3ComposerMessage.ReceivedCitation({
      messageId: citation.messageId,
      text: citation.text
    })
)

const extractSupportedFilesFromDataTransfer = (dt: DataTransfer | null): ReadonlyArray<File> => {
  if (!dt) return []
  const out: Array<File> = []
  if (dt.items && dt.items.length > 0) {
    for (let i = 0; i < dt.items.length; i += 1) {
      const item = dt.items[i]
      if (!item || item.kind !== "file") continue
      const f = item.getAsFile()
      if (f && classifyAttachmentFile(f.name, f.type).supported) {
        out.push(f)
      }
    }
  }
  if (out.length === 0 && dt.files && dt.files.length > 0) {
    for (let i = 0; i < dt.files.length; i += 1) {
      const f = dt.files[i]
      if (f && classifyAttachmentFile(f.name, f.type).supported) {
        out.push(f)
      }
    }
  }
  return out
}

const AttachComposerPasteDrop = Mount.makeStream(
  "t3-composer/PasteDrop",
  {},
  (node: HTMLElement) =>
    Stream.callback<PasteDropEvent>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          let dragDepth = 0
          let bypassInlineUntil = 0

          const hasDraggedFiles = (ev: DragEvent): boolean => {
            const types = ev.dataTransfer?.types
            if (!types) return false
            for (let i = 0; i < types.length; i += 1) {
              if (types[i] === "Files") return true
            }
            return false
          }

          const onKeyDown = (ev: KeyboardEvent) => {
            if ((ev.metaKey || ev.ctrlKey) && ev.shiftKey && ev.key.toLowerCase() === "v") {
              bypassInlineUntil = Date.now() + 800
            }
          }

          const onPaste = (ev: ClipboardEvent) => {
            const files = extractSupportedFilesFromDataTransfer(ev.clipboardData)
            if (files.length > 0) {
              ev.preventDefault()
              Queue.offerUnsafe(queue, { _tag: "Files", files })
              return
            }
            const plainText = ev.clipboardData?.getData("text/plain") ?? ""
            const bypass = Date.now() <= bypassInlineUntil
            bypassInlineUntil = 0
            if (plainText.length > 0 && shouldAutoAttachPastedText(plainText, false)) {
              ev.preventDefault()
              Queue.offerUnsafe(queue, {
                _tag: "LargePaste",
                text: plainText,
                bypassInline: bypass
              })
            }
          }

          const onDragEnter = (ev: DragEvent) => {
            if (!hasDraggedFiles(ev)) return
            ev.preventDefault()
            dragDepth += 1
            if (dragDepth === 1) {
              Queue.offerUnsafe(queue, { _tag: "Dragging", dragging: true })
            }
          }

          const onDragOver = (ev: DragEvent) => {
            if (!hasDraggedFiles(ev)) return
            ev.preventDefault()
            if (ev.dataTransfer) {
              ev.dataTransfer.dropEffect = "copy"
            }
          }

          const onDragLeave = (ev: DragEvent) => {
            if (!hasDraggedFiles(ev)) return
            dragDepth = Math.max(0, dragDepth - 1)
            if (dragDepth === 0) {
              Queue.offerUnsafe(queue, { _tag: "Dragging", dragging: false })
            }
          }

          const onDrop = (ev: DragEvent) => {
            dragDepth = 0
            Queue.offerUnsafe(queue, { _tag: "Dragging", dragging: false })
            const files = extractSupportedFilesFromDataTransfer(ev.dataTransfer)
            if (files.length > 0) {
              ev.preventDefault()
              Queue.offerUnsafe(queue, { _tag: "Files", files })
            }
          }

          node.addEventListener("keydown", onKeyDown, true)
          node.addEventListener("paste", onPaste)
          node.addEventListener("dragenter", onDragEnter)
          node.addEventListener("dragover", onDragOver)
          node.addEventListener("dragleave", onDragLeave)
          node.addEventListener("drop", onDrop)

          return () => {
            node.removeEventListener("keydown", onKeyDown, true)
            node.removeEventListener("paste", onPaste)
            node.removeEventListener("dragenter", onDragEnter)
            node.removeEventListener("dragover", onDragOver)
            node.removeEventListener("dragleave", onDragLeave)
            node.removeEventListener("drop", onDrop)
          }
        }),
        (cleanup) => Effect.sync(cleanup)
      )
    )
)

const parseLeadingSlashCommand = (
  prompt: string
): { readonly command: ComposerSlashCommandName; readonly args: string } | null => {
  const m = /^\/(plan|compact|side|btw|clear|model)(?:\s+([\s\S]*))?$/i.exec(prompt.trim())
  if (!m) return null
  return {
    command: m[1]!.toLowerCase() as ComposerSlashCommandName,
    args: (m[2] ?? "").trim()
  }
}

const EFFORT_LEVELS: ReadonlyArray<{
  readonly value: T3EffortLevel
  readonly label: string
  readonly bars: number
  readonly isDefault?: boolean
}> = [
  { value: "low", label: "Low", bars: 1, isDefault: true },
  { value: "medium", label: "Medium", bars: 2 },
  { value: "high", label: "High", bars: 3 },
  { value: "max", label: "Max", bars: 4 }
]

const renderEffortGlyph = <Msg>(h: Html.H<Msg>, bars: number) =>
  h.span
    .class("t3-effort-glyph")
    .attrs({ "aria-hidden": "true" })
    .children(
      ...[1, 2, 3, 4].map((idx) =>
        h.span
          .class("t3-effort-glyph-bar")
          .attrs({ "data-filled": idx <= bars ? "true" : "false" })
          .style({ height: `${4 + idx * 2}px` })
      )
    )

const isModelOptionDisabled = (opt: T3ModelOption): boolean =>
  opt.status === "needs_reauth" || opt.status === "disconnected" || opt.status === "error"

const resolveModelsCatalog = (props: T3ComposerProps): ReadonlyArray<T3ModelOption> => {
  if (props.models && props.models.length > 0) {
    if (props.runtimes && props.runtimes.length > 0) {
      const seenAccounts = new Set<string>(
        props.models.map((m) => m.providerAccountId).filter((v): v is string => Boolean(v))
      )
      return [...props.models, ...buildConnectedRuntimeOptions(props.runtimes, seenAccounts)]
    }
    return props.models
  }
  if (
    (props.providerAccounts && props.providerAccounts.length > 0) ||
    (props.runtimes && props.runtimes.length > 0)
  ) {
    return buildComposerModelOptions(props.providerAccounts, props.runtimes)
  }
  return T3_DEFAULT_MODELS
}

const findActiveModelOption = (
  catalog: ReadonlyArray<T3ModelOption>,
  modelId: string,
  providerAccountId: string | null | undefined,
  runtimeId?: string | null | undefined
): T3ModelOption => {
  if (runtimeId && runtimeId.length > 0) {
    const byRuntime = catalog.find((m) => m.runtimeId === runtimeId)
    if (byRuntime) return byRuntime
  }
  if (providerAccountId) {
    const exactBoth = catalog.find(
      (m) => m.id === modelId && m.providerAccountId === providerAccountId && !m.runtimeId
    )
    if (exactBoth) return exactBoth
  }
  const byId = catalog.find((m) => m.id === modelId && !m.runtimeId) ?? catalog.find((m) => m.id === modelId)
  if (byId) return byId
  const short = formatShortModelName(modelId).toLowerCase()
  const byShort = catalog.find(
    (m) =>
      formatShortModelName(m.id).toLowerCase() === short &&
      (!providerAccountId || m.providerAccountId === providerAccountId)
  )
  if (byShort) return byShort
  return catalog[0] ?? T3_DEFAULT_MODELS[0]!
}

const filterModelCatalog = (
  catalog: ReadonlyArray<T3ModelOption>,
  rawQuery: string
): ReadonlyArray<T3ModelOption> => {
  const q = rawQuery.trim().toLowerCase()
  if (q.length === 0) return catalog
  return catalog.filter(
    (m) =>
      m.label.toLowerCase().includes(q) ||
      m.id.toLowerCase().includes(q) ||
      m.provider.toLowerCase().includes(q) ||
      (m.runtimeId?.toLowerCase().includes(q) ?? false) ||
      (m.runtimeLabel?.toLowerCase().includes(q) ?? false) ||
      (m.badge?.toLowerCase().includes(q) ?? false)
  )
}

interface ModelPickerGroup {
  readonly key: string
  readonly label: string
  readonly icon: IconName
  readonly badge?: string | undefined
  readonly items: ReadonlyArray<{ readonly option: T3ModelOption; readonly flatIndex: number }>
}

const groupFilteredModels = (
  items: ReadonlyArray<T3ModelOption>
): ReadonlyArray<ModelPickerGroup> => {
  const groups: Array<{
    readonly key: string
    readonly label: string
    readonly icon: IconName
    readonly badge?: string | undefined
    readonly items: Array<{ readonly option: T3ModelOption; readonly flatIndex: number }>
  }> = []
  const byKey = new Map<string, (typeof groups)[number]>()

  items.forEach((option, flatIndex) => {
    const isConnectedRuntimeGroup =
      option.runtimeId !== undefined && option.provider === "Connected Runtimes"
    const key = isConnectedRuntimeGroup
      ? "connected-runtimes"
      : (option.providerAccountId ?? option.provider)
    let group = byKey.get(key)
    if (!group) {
      group = {
        key,
        label: isConnectedRuntimeGroup ? "Connected Runtimes" : option.provider,
        icon: isConnectedRuntimeGroup ? "bot" : option.providerIcon,
        ...(!isConnectedRuntimeGroup && option.executionScope === "local_only"
          ? { badge: option.hostOnline === false ? "Local · offline" : "Local" }
          : !isConnectedRuntimeGroup && option.status === "needs_reauth"
            ? { badge: "Needs reconnect" }
            : !isConnectedRuntimeGroup && option.status === "rate_limited"
              ? { badge: "Rate limited" }
              : {}),
        items: []
      }
      byKey.set(key, group)
      groups.push(group)
    }
    group.items.push({ option, flatIndex })
  })

  return groups
}

const renderModelEffortPopover = <Msg>(
  h: Html.H<Msg>,
  opts: {
    readonly visibleModels: ReadonlyArray<T3ModelOption>
    readonly activeOption: T3ModelOption
    readonly activeEffort: T3EffortLevel
    readonly activeRuntimeMode: T3RuntimeMode
    readonly allowMultiModel: boolean
    readonly selectedModels: ReadonlyArray<T3SelectedModelTarget>
    readonly search: string
    readonly highlightedIndex: number
    readonly onSearch: (value: string) => Msg
    readonly onMoveHighlight: (delta: number, count: number) => Msg
    readonly onSelectModel: (opt: T3ModelOption) => Msg
    readonly onToggleMultiModel: (opt: T3ModelOption) => Msg
    readonly onClearMultiModels: () => Msg
    readonly onSelectEffort: (effort: T3EffortLevel) => Msg
    readonly onSelectRuntimeMode: (mode: T3RuntimeMode) => Msg
    readonly onClose: () => Msg
  }
) => {
  const groups = groupFilteredModels(opts.visibleModels)
  const supportsEffort = opts.activeOption.supportsEffort !== false
  const selectableCount = opts.visibleModels.length
  const multiSelectedKeys = new Set(
    opts.selectedModels.map((m) => modelTargetKey(m.model, m.providerAccountId, m.runtimeId))
  )
  const isMultiActive = opts.allowMultiModel && opts.selectedModels.length > 1

  const handlePickerKeydown = (ev: {
    readonly key: string
    readonly shift: boolean
    readonly composing: boolean
  }): Msg | undefined => {
    if (ev.composing) return undefined
    if (ev.key === "Escape") return opts.onClose()
    if (ev.key === "ArrowDown" && selectableCount > 0) {
      return opts.onMoveHighlight(1, selectableCount)
    }
    if (ev.key === "ArrowUp" && selectableCount > 0) {
      return opts.onMoveHighlight(-1, selectableCount)
    }
    if (ev.key === "Enter" && selectableCount > 0) {
      const idx = Math.max(0, Math.min(selectableCount - 1, opts.highlightedIndex))
      const target = opts.visibleModels[idx]
      if (target && !isModelOptionDisabled(target)) {
        return ev.shift && opts.allowMultiModel
          ? opts.onToggleMultiModel(target)
          : opts.onSelectModel(target)
      }
      return undefined
    }
    if (opts.search.trim().length === 0 && /^[1-9]$/.test(ev.key)) {
      const jumpIdx = Number(ev.key) - 1
      const target = opts.visibleModels[jumpIdx]
      if (target && !isModelOptionDisabled(target)) {
        return ev.shift && opts.allowMultiModel
          ? opts.onToggleMultiModel(target)
          : opts.onSelectModel(target)
      }
    }
    return undefined
  }

  return h.div
    .class("t3-composer-popover t3-model-picker-popover")
    .attrs({
      role: "dialog",
      "aria-label": "Select model and reasoning effort",
      "data-testid": "t3-model-picker-popover"
    })
    .children(
      // Left pane: search + grouped accounts & models with 1..9 quick jump & Shift-click multi-select
      h.div.class("t3-model-picker-list-pane").children(
        h.div.class("t3-model-picker-search-wrap").children(
          Icon(h, { name: "search", size: 13, className: "shrink-0 text-tertiary" }),
          h.input
            .class("t3-composer-popover-search")
            .attrs({
              type: "text",
              placeholder: "Search models or accounts…",
              "aria-label": "Search models",
              "data-testid": "t3-model-picker-search",
              autofocus: ""
            })
            .value(opts.search)
            .on("input", ({ value }) => opts.onSearch(value))
            .on("keydown", handlePickerKeydown, { preventDefault: true })
        ),
        h.div
          .class("t3-model-picker-scroll")
          .attrs({
            role: "listbox",
            "aria-label": "Available models",
            ...(opts.allowMultiModel ? { "aria-multiselectable": "true" } : {})
          })
          .children(
            groups.length === 0
              ? h.div
                  .class("px-3 py-4 text-center text-xs text-tertiary")
                  .attrs({ "data-testid": "t3-model-picker-empty" })
                  .children("No matching models")
              : h.div.class("flex flex-col gap-2 p-1.5").children(
                  ...groups.map((group) =>
                    h.div
                      .key(group.key)
                      .class("flex flex-col gap-0.5")
                      .attrs({ "data-testid": `t3-model-group-${group.key}` })
                      .children(
                        h.div.class("t3-model-picker-group-header").children(
                          h.span.class("inline-flex min-w-0 items-center gap-1.5 truncate").children(
                            Icon(h, { name: group.icon, size: 12, className: "shrink-0 opacity-75" }),
                            h.span.class("truncate").children(group.label)
                          ),
                          group.badge
                            ? h.span.class("t3-model-picker-scope-tag").children(group.badge)
                            : null
                        ),
                        ...group.items.map(({ option, flatIndex }) => {
                          const disabled = isModelOptionDisabled(option)
                          const optKey = modelTargetKey(
                            option.id,
                            option.providerAccountId,
                            option.runtimeId
                          )
                          const isSingleSelected =
                            option.runtimeId !== undefined || opts.activeOption.runtimeId !== undefined
                              ? option.runtimeId === opts.activeOption.runtimeId &&
                                option.id === opts.activeOption.id
                              : option.id === opts.activeOption.id &&
                                (option.providerAccountId ?? "") ===
                                  (opts.activeOption.providerAccountId ?? "")
                          const isSelected = isMultiActive
                            ? multiSelectedKeys.has(optKey)
                            : isSingleSelected
                          const isHighlighted = flatIndex === opts.highlightedIndex
                          const jumpKey = flatIndex < 9 ? String(flatIndex + 1) : null
                          return h.div
                            .key(`${option.runtimeId ?? option.providerAccountId ?? option.provider}:${option.id}`)
                            .class("t3-composer-model-row-wrap")
                            .children(
                              h.button
                                .class("t3-composer-model-row")
                                .attrs({
                                  type: "button",
                                  role: "option",
                                  "aria-selected": isSelected ? "true" : "false",
                                  "data-selected": isSelected ? "true" : "false",
                                  "data-multi-selected":
                                    isMultiActive && isSelected ? "true" : undefined,
                                  "data-highlighted": isHighlighted ? "true" : undefined,
                                  "data-model-id": option.id,
                                  "data-provider-account-id": option.providerAccountId,
                                  "data-runtime-id": option.runtimeId,
                                  "data-testid": `t3-model-option-${flatIndex + 1}`
                                })
                                .prop("disabled", disabled)
                                .on("click", (ev) =>
                                  ev.shift && opts.allowMultiModel
                                    ? opts.onToggleMultiModel(option)
                                    : opts.onSelectModel(option)
                                )
                                .children(
                                  h.span.class("inline-flex min-w-0 flex-1 items-center gap-1.5").children(
                                    h.span
                                      .class("inline-flex w-3.5 shrink-0 items-center justify-center")
                                      .children(
                                        isSelected ? Icon(h, { name: "check", size: 12 }) : null
                                      ),
                                    h.span.class("truncate font-medium").children(option.label)
                                  ),
                                  h.span.class("inline-flex shrink-0 items-center gap-1.5").children(
                                    option.badge && option.badge !== group.badge
                                      ? h.span.class("t3-model-picker-scope-tag").children(option.badge)
                                      : null,
                                    jumpKey !== null && !disabled
                                      ? h.kbd
                                          .class("t3-model-picker-kbd")
                                          .attrs({ "aria-hidden": "true" })
                                          .children(jumpKey)
                                      : null
                                  )
                                ),
                              opts.allowMultiModel && !disabled
                                ? h.button
                                    .class("t3-composer-model-compare-btn")
                                    .attrs({
                                      type: "button",
                                      "aria-label": isMultiActive && isSelected
                                        ? `Remove ${option.label} from comparison`
                                        : `Add ${option.label} to comparison`,
                                      "aria-pressed": isMultiActive && isSelected ? "true" : "false",
                                      "data-selected": isMultiActive && isSelected ? "true" : "false",
                                      title: "Shift-click or press + to compare models in parallel",
                                      "data-testid": `t3-model-compare-toggle-${flatIndex + 1}`
                                    })
                                    .on("click", () => opts.onToggleMultiModel(option))
                                    .children(
                                      Icon(h, {
                                        name: isMultiActive && isSelected ? "check" : "plus",
                                        size: 11
                                      })
                                    )
                                : null
                            )
                        })
                      )
                  )
                )
          ),
        opts.allowMultiModel
          ? h.div
              .class("t3-model-picker-multi-footer")
              .attrs({ "data-testid": "t3-model-picker-multi-footer" })
              .children(
                h.span.class("truncate text-[11px] text-tertiary").children(
                  isMultiActive
                    ? `Comparing ${opts.selectedModels.length} models in parallel`
                    : "Shift-click to compare models"
                ),
                isMultiActive
                  ? h.button
                      .class("t3-model-picker-clear-btn")
                      .attrs({
                        type: "button",
                        "data-testid": "t3-model-picker-clear-multi"
                      })
                      .on("click", () => opts.onClearMultiModels())
                      .children("Clear")
                  : null
              )
          : null
      ),

      // Right docked pane: Effort selector for active model
      h.div
        .class("t3-model-picker-effort-pane")
        .attrs({ "data-testid": "t3-effort-picker-pane" })
        .children(
          h.div.class("t3-model-picker-effort-header").children(
            h.span.class("text-[11px] font-semibold uppercase tracking-wide text-secondary").children("Effort"),
            h.span.class("truncate text-[11px] text-tertiary").children(opts.activeOption.label)
          ),
          supportsEffort
            ? h.div
                .class("flex flex-col gap-0.5")
                .attrs({ role: "radiogroup", "aria-label": "Reasoning effort" })
                .children(
                  ...EFFORT_LEVELS.map((lvl) => {
                    const checked = opts.activeEffort === lvl.value
                    return h.button
                      .key(lvl.value)
                      .class("t3-effort-option-row")
                      .attrs({
                        type: "button",
                        role: "menuitemradio",
                        "aria-checked": checked ? "true" : "false",
                        "data-checked": checked ? "true" : "false",
                        "data-testid": `t3-effort-option-${lvl.value}`
                      })
                      .on("click", () => opts.onSelectEffort(lvl.value))
                      .children(
                        h.span.class("inline-flex items-center gap-2").children(
                          renderEffortGlyph(h, lvl.bars),
                          h.span.class("text-xs font-medium").children(lvl.label)
                        ),
                        h.span.class("inline-flex items-center gap-1").children(
                          lvl.isDefault && !checked
                            ? h.span.class("text-[10px] text-tertiary").children("Default")
                            : null,
                          checked ? Icon(h, { name: "check", size: 12 }) : null
                        )
                      )
                  })
                )
            : h.div
                .class("px-2 py-3 text-[11px] leading-4 text-tertiary")
                .children("Effort levels are not configurable for this model."),

          // Quiet monochrome Permissions quick-switcher tucked at the bottom of the Effort pane
          h.div
            .class("t3-model-picker-permissions-footer")
            .attrs({ "data-testid": "t3-model-popover-permissions" })
            .children(
              h.span.class("text-[10px] font-semibold uppercase tracking-wide text-tertiary").children(
                "Permissions"
              ),
              h.div
                .class("t3-permissions-track")
                .attrs({ role: "radiogroup", "aria-label": "Permissions quick selector" })
                .children(
                  ...RUNTIME_MODES.map((opt) =>
                    h.button
                      .key(`pop-perm-${opt.mode}`)
                      .attrs({
                        type: "button",
                        role: "menuitemradio",
                        "aria-checked": opt.mode === opts.activeRuntimeMode ? "true" : "false",
                        "aria-label": opt.label,
                        title: `${opt.label}: ${opt.description}`,
                        "data-checked": opt.mode === opts.activeRuntimeMode ? "true" : "false",
                        "data-testid": `t3-model-popover-perm-${opt.mode}`
                      })
                      .class("t3-permissions-segment")
                      .on("click", () => opts.onSelectRuntimeMode(opt.mode))
                      .children(Icon(h, { name: opt.icon, size: 12 }))
                  )
                ),
              h.span.class("truncate text-[11px] text-secondary").children(
                (RUNTIME_MODES.find((m) => m.mode === opts.activeRuntimeMode) ?? RUNTIME_MODES[0]!).label
              )
            )
        )
    )
}

const renderPermissionsSection = <Msg>(
  h: Html.H<Msg>,
  activeMode: T3RuntimeMode,
  previewMode: T3RuntimeMode | null,
  dispatchMode: ComposerDispatchMode,
  onSelect: (mode: T3RuntimeMode) => Msg,
  onHover: (mode: T3RuntimeMode | null) => Msg,
  onSelectDispatchMode: (mode: ComposerDispatchMode) => Msg
) => {
  const shownMode = previewMode ?? activeMode
  const shown = RUNTIME_MODES.find((m) => m.mode === shownMode) ?? RUNTIME_MODES[0]!
  return h.div.class("grid w-72 max-w-[calc(100vw-2rem)] gap-2 px-2.5 py-2").children(
    h.div.class("grid gap-1.5").children(
      h.div.class("text-xs font-medium text-secondary").children("Permissions"),
      h.div
        .class("t3-permissions-track")
        .attrs({ role: "radiogroup", "aria-label": "Permissions" })
        .children(
          ...RUNTIME_MODES.map((opt) =>
            h.button
              .attrs({
                type: "button",
                role: "menuitemradio",
                "aria-checked": opt.mode === activeMode ? "true" : "false",
                "aria-label": opt.label,
                "data-checked": opt.mode === activeMode ? "true" : "false"
              })
              .class("t3-permissions-segment")
              .on("click", () => onSelect(opt.mode))
              .on("pointerenter", () => onHover(opt.mode))
              .on("pointerleave", () => onHover(null))
              .children(Icon(h, { name: opt.icon, size: 14 }))
          )
        ),
      h.div.class("grid gap-0.5").children(
        h.span
          .class(
            shownMode === activeMode
              ? "text-xs font-medium text-primary"
              : "text-xs font-medium text-secondary"
          )
          .children(shown.label),
        h.span.class("min-h-8 text-xs leading-4 text-secondary").children(shown.description)
      )
    ),
    h.div.class("t3-permissions-divider").attrs({ "aria-hidden": "true" }),
    h.div.class("grid gap-1.5").children(
      h.div.class("text-xs font-medium text-secondary").children("While running (Enter)"),
      h.div
        .class("t3-permissions-track")
        .attrs({ role: "radiogroup", "aria-label": "While running default action" })
        .children(
          h.button
            .attrs({
              type: "button",
              role: "menuitemradio",
              "aria-checked": dispatchMode === "queue" ? "true" : "false",
              "aria-label": "Queue while running",
              "data-checked": dispatchMode === "queue" ? "true" : "false",
              "data-testid": "t3-dispatch-mode-queue"
            })
            .class("t3-permissions-segment text-xs font-medium")
            .on("click", () => onSelectDispatchMode("queue"))
            .children("Queue"),
          h.button
            .attrs({
              type: "button",
              role: "menuitemradio",
              "aria-checked": dispatchMode === "steer" ? "true" : "false",
              "aria-label": "Steer while running",
              "data-checked": dispatchMode === "steer" ? "true" : "false",
              "data-testid": "t3-dispatch-mode-steer"
            })
            .class("t3-permissions-segment text-xs font-medium")
            .on("click", () => onSelectDispatchMode("steer"))
            .children("Steer")
        ),
      h.span.class("text-[11px] leading-4 text-tertiary").children(
        dispatchMode === "queue"
          ? "Enter queues a follow-up; ⌘Enter steers the active turn immediately."
          : "Enter steers immediately; ⌘Enter queues a follow-up for when the turn ends."
      )
    )
  )
}

const popoverItemIcon = (item: ComposerPopoverItem): IconName => {
  switch (item.kind) {
    case "file":
      return contextChipIconName("file")
    case "pr":
      return contextChipIconName("pr")
    case "thread":
      return contextChipIconName("thread")
    case "session":
      return contextChipIconName("session")
    case "model":
      return contextChipIconName("model")
    case "slash":
      return contextChipIconName("slash")
  }
}

export const T3Composer = Html.component({
  name: "T3Composer",
  props: T3ComposerProps,
  model: T3ComposerModel,
  message: T3ComposerMessage,
  events: T3ComposerEvents,
  restore: false
}).make({
  init: ($) => {
    const models = resolveModelsCatalog($.props)
    const initialRuntimeId = $.props.selectedRuntimeId ?? null
    const initialModelId = $.props.model ?? models[0]!.id
    const initialOption = findActiveModelOption(
      models,
      initialModelId,
      $.props.providerAccountId,
      initialRuntimeId
    )
    const initialAccountId =
      $.props.providerAccountId ?? initialOption.providerAccountId ?? null
    return {
      prompt: "",
      chips: [],
      attachments: [],
      contextChips: [],
      fileAttachments: [],
      processingImages: false,
      processingDocuments: false,
      attachmentError: null,
      pasteNotice: null,
      draggingImages: false,
      selectedModelId: initialOption.runtimeId ? initialOption.id : initialModelId,
      selectedProviderAccountId: initialAccountId,
      selectedHarness: initialOption.harness ?? null,
      selectedRuntimeId: initialOption.runtimeId ?? initialRuntimeId,
      selectedRuntimeKind: initialOption.runtimeKind ?? null,
      selectedRuntimeLabel: initialOption.runtimeLabel ?? null,
      selectedModels: [],
      effort: normalizeEffort($.props.effort ?? "low"),
      runtimeMode: $.props.runtimeMode ?? ("full-access" as const),
      dispatchModeOverride: null,
      modelPickerOpen: false,
      permissionsOpen: false,
      handoffMenuOpen: false,
      stashOpen: false,
      stashEntries: $.props.initialStashEntries ? [...$.props.initialStashEntries] : [],
      modelSearch: "",
      highlightedModelIndex: 0,
      previewMode: null,
      mentionDismissedForPrompt: null,
      mentionIndex: 0,
      historyPosition: null,
      editingQueuedId: null,
      savedDraftBeforeEdit: null,
      inlinePasteBypassActive: false,
      suggestionIndex: 0,
      dismissedSuggestionsKey: null,
      ingestingUrl: null,
      dismissedUrlChip: null
    }
  },
  subscriptions: () => [composerExternalPrefillSubscription, composerCitationSubscription],
  update: {
    UpdatedPrompt: ($, { value }) =>
      $.evolve({
        prompt: value,
        mentionIndex: 0,
        mentionDismissedForPrompt:
          $.model.mentionDismissedForPrompt === value ? value : null,
        historyPosition: null,
        pasteNotice: null,
        inlinePasteBypassActive: false
      }).emit(
        T3ComposerEvents.ChangedDraft({
          prompt: value,
          attachments: [...$.model.attachments]
        })
      ),

    AppliedExternalPrefill: ($, { text, append }) => {
      const next =
        append && $.model.prompt.trim().length > 0
          ? `${$.model.prompt.replace(/\s+$/, "")} ${text.trim()}`
          : text
      return $.evolve({
        prompt: next,
        historyPosition: null,
        mentionDismissedForPrompt: null
      }).emit(
        T3ComposerEvents.ChangedDraft({
          prompt: next,
          attachments: [...$.model.attachments]
        })
      )
    },

    AppliedExternalDraft: ($, { draftKey, prompt, attachments }) => {
      if (!$.props.draftKey || $.props.draftKey !== draftKey) return $.model
      if (
        $.model.prompt.length > 0 ||
        $.model.attachments.length > 0 ||
        $.model.chips.length > 0 ||
        $.model.fileAttachments.length > 0 ||
        $.model.contextChips.length > 0
      ) {
        return $.model
      }
      return $.evolve({
        prompt,
        attachments: [...attachments].slice(0, MAX_IMAGE_ATTACHMENTS)
      })
    },

    AddedContextChip: ($, { chip }) => {
      const trimmed = chip.text.trim()
      if (trimmed.length === 0) return $.model
      const deduped = $.model.contextChips.filter((c) => c.id !== chip.id)
      return $.evolve({
        contextChips: [...deduped, { ...chip, text: trimmed }].slice(-8)
      })
    },

    AddedDiffReviewChip: ($, { chip }) => {
      const record = diffReviewCommentToContextChip(chip)
      const deduped = $.model.chips.filter((c) => c.id !== record.id)
      return $.evolve({
        chips: [...deduped, record].slice(-20)
      })
    },

    RemovedContextChip: ($, { id }) =>
      $.evolve({
        contextChips: $.model.contextChips.filter((c) => c.id !== id)
      }),

    ReceivedPreviewChip: ($, { chip }) => {
      const mappedKind =
        chip.kind === "element"
          ? ("preview-element" as const)
          : chip.kind === "region"
            ? ("preview-region" as const)
            : ("preview-annotation" as const)
      const meta: Record<string, string> = { url: chip.url }
      if (chip.selector) meta["selector"] = chip.selector
      if (chip.tagName) meta["tagName"] = chip.tagName
      if (chip.textPreview) meta["textPreview"] = chip.textPreview
      if (chip.note) meta["note"] = chip.note
      if (chip.rect) {
        meta["rect"] = `x=${Math.round(chip.rect.x)}, y=${Math.round(chip.rect.y)}, w=${Math.round(chip.rect.width)}, h=${Math.round(chip.rect.height)}`
      }
      if (chip.imageAttachment) {
        meta["attachmentId"] = chip.imageAttachment.id
        meta["thumbDataUrl"] = attachmentPreviewUrl(chip.imageAttachment)
      }
      const nextChip: ContextChipRecord = {
        id: chip.id,
        kind: mappedKind,
        label: chip.label,
        detail: chip.url,
        ...(chip.selector ? { refId: chip.selector } : {}),
        meta
      }
      const nextChips = [...$.model.chips.filter((c) => c.id !== chip.id), nextChip]
      const nextAttachments = chip.imageAttachment
        ? [
            ...$.model.attachments.filter((a) => a.id !== chip.imageAttachment!.id),
            chip.imageAttachment
          ].slice(0, MAX_IMAGE_ATTACHMENTS)
        : $.model.attachments
      return $.evolve({
        chips: nextChips,
        attachments: nextAttachments,
        attachmentError: null
      }).emit(
        T3ComposerEvents.ChangedDraft({
          prompt: $.model.prompt,
          attachments: [...nextAttachments]
        })
      )
    },

    ReceivedCitation: ($, { messageId, text }) => {
      const clean = text.trim()
      if (clean.length === 0) return $.model
      const snippet = clean.replace(/\s+/g, " ")
      const chip: ContextChipRecord = {
        id: nextLocalId("cite"),
        kind: "citation",
        label: `“${snippet.slice(0, 64)}${snippet.length > 64 ? "…" : ""}”`,
        detail: snippet,
        refId: messageId,
        meta: { citationText: clean, messageId }
      }
      return $.evolve({
        chips: [...$.model.chips, chip]
      })
    },
    ChoseFiles: ($, { files }) => {
      if (files.length === 0) return $.model
      const imageFiles: Array<File> = []
      const docFiles: Array<File> = []
      for (const file of files) {
        const cls = classifyAttachmentFile(file.name, file.type)
        if (cls.category === "image") {
          imageFiles.push(file)
        } else {
          docFiles.push(file)
        }
      }
      const cmds = []
      if (imageFiles.length > 0) {
        cmds.push(
          ProcessComposerImages.make({
            files: imageFiles,
            existingCount: $.model.attachments.length
          })
        )
      }
      if (docFiles.length > 0) {
        cmds.push(
          ProcessComposerDocuments.make({
            files: docFiles,
            existingCount: $.model.fileAttachments.length,
            ...($.props.sessionId !== undefined ? { sessionId: $.props.sessionId } : {})
          })
        )
      }
      return $.evolve({
        processingImages: imageFiles.length > 0 ? true : $.model.processingImages,
        processingDocuments: docFiles.length > 0 ? true : $.model.processingDocuments,
        attachmentError: null,
        draggingImages: false
      }).run(...cmds)
    },
    CompletedProcessImages: ($, { attachments, error }) => {
      const nextAttachments = [...$.model.attachments, ...attachments].slice(
        0,
        MAX_IMAGE_ATTACHMENTS
      )
      return $.evolve({
        processingImages: false,
        attachmentError: error ?? $.model.attachmentError,
        attachments: nextAttachments
      }).emit(
        T3ComposerEvents.ChangedDraft({
          prompt: $.model.prompt,
          attachments: nextAttachments
        })
      )
    },

    CompletedProcessDocuments: ($, { fileAttachments, error }) =>
      $.evolve({
        processingDocuments: false,
        attachmentError: error ?? $.model.attachmentError,
        fileAttachments: [...$.model.fileAttachments, ...fileAttachments].slice(
          0,
          MAX_COMPOSER_FILE_ATTACHMENTS
        )
      }),

    RemovedAttachment: ($, { id }) => {
      const nextAttachments = $.model.attachments.filter((a) => a.id !== id)
      return $.evolve({
        attachments: nextAttachments,
        attachmentError: null
      }).emit(
        T3ComposerEvents.ChangedDraft({
          prompt: $.model.prompt,
          attachments: nextAttachments
        })
      )
    },

    RemovedFileAttachment: ($, { id }) =>
      $.evolve({
        fileAttachments: $.model.fileAttachments.filter((f) => f.id !== id),
        attachmentError: null
      }),

    RemovedChip: ($, { id }) => {
      const removed = $.model.chips.find((c) => c.id === id)
      const linkedAttachmentId = removed?.meta?.["attachmentId"]
      const nextChips = $.model.chips.filter((c) => c.id !== id)
      if (!linkedAttachmentId) {
        return $.evolve({ chips: nextChips })
      }
      const nextAttachments = $.model.attachments.filter((a) => a.id !== linkedAttachmentId)
      return $.evolve({
        chips: nextChips,
        attachments: nextAttachments
      }).emit(
        T3ComposerEvents.ChangedDraft({
          prompt: $.model.prompt,
          attachments: nextAttachments
        })
      )
    },
    DismissedAttachmentError: ($) => $.evolve({ attachmentError: null }),
    DismissedPasteNotice: ($) => $.evolve({ pasteNotice: null }),
    ChangedDraggingImages: ($, { dragging }) => $.evolve({ draggingImages: dragging }),

    ArmedInlinePasteBypass: ($) => $.evolve({ inlinePasteBypassActive: true }),

    HandledLargePaste: ($, { text, bypassInline }) => {
      const effectiveBypass = bypassInline || $.model.inlinePasteBypassActive
      if (!shouldAutoAttachPastedText(text, effectiveBypass)) {
        const nextPrompt =
          $.model.prompt.length > 0 ? `${$.model.prompt}${text}` : text
        return $.evolve({
          prompt: nextPrompt,
          inlinePasteBypassActive: false,
          pasteNotice: null
        })
      }
      const sizeBytes = utf8ByteSize(text)
      if ($.model.fileAttachments.length >= MAX_COMPOSER_FILE_ATTACHMENTS) {
        return $.evolve({
          inlinePasteBypassActive: false,
          attachmentError: `Maximum ${MAX_COMPOSER_FILE_ATTACHMENTS} files attached.`
        })
      }
      const fileName = nextPastedTextFileName($.model.fileAttachments.map((f) => f.name))
      const attachment: FileAttachmentRef = {
        id: nextLocalId("paste"),
        name: fileName,
        mimeType: "text/plain",
        sizeBytes,
        category: "pasted-text",
        extractedText: text,
        extractedChars: text.length,
        source: "pasted-text",
        status: "ready"
      }
      return $.evolve({
        fileAttachments: [...$.model.fileAttachments, attachment],
        inlinePasteBypassActive: false,
        pasteNotice: `Pasted ${formatByteSize(sizeBytes)} converted to ${fileName} (⌘⇧V pastes inline)`
      })
    },

    ToggledModelPicker: ($) =>
      $.evolve({
        modelPickerOpen: !$.model.modelPickerOpen,
        permissionsOpen: false,
        handoffMenuOpen: false,
        stashOpen: false,
        modelSearch: "",
        highlightedModelIndex: 0
      }),

    ToggledPermissions: ($) =>
      $.evolve({
        permissionsOpen: !$.model.permissionsOpen,
        modelPickerOpen: false,
        handoffMenuOpen: false,
        stashOpen: false,
        previewMode: null
      }),

    ToggledHandoffMenu: ($) =>
      $.evolve({
        handoffMenuOpen: !$.model.handoffMenuOpen,
        modelPickerOpen: false,
        permissionsOpen: false,
        stashOpen: false,
        previewMode: null
      }),

    ToggledStashMenu: ($) =>
      $.evolve({
        stashOpen: !$.model.stashOpen,
        permissionsOpen: false,
        handoffMenuOpen: false,
        modelPickerOpen: false
      }),

    ClosedPopovers: ($) =>
      $.evolve({
        modelPickerOpen: false,
        permissionsOpen: false,
        handoffMenuOpen: false,
        stashOpen: false,
        previewMode: null
      }),
    UpdatedModelSearch: ($, { value }) =>
      $.evolve({ modelSearch: value, highlightedModelIndex: 0 }),

    MovedModelHighlight: ($, { delta, count }) => {
      if (count <= 0) return $.evolve({ highlightedModelIndex: 0 })
      const next = ($.model.highlightedModelIndex + delta + count) % count
      return $.evolve({ highlightedModelIndex: next })
    },

    SelectedModel: ($, { id, providerAccountId, harness, runtimeId, runtimeKind, runtimeLabel }) =>
      $.evolve({
        selectedModelId: id,
        selectedProviderAccountId: providerAccountId ?? null,
        selectedHarness: harness ?? null,
        selectedRuntimeId: runtimeId ?? null,
        selectedRuntimeKind: runtimeKind ?? null,
        selectedRuntimeLabel: runtimeLabel ?? null,
        selectedModels: [],
        modelPickerOpen: false,
        modelSearch: "",
        highlightedModelIndex: 0
      }).emit(
        T3ComposerEvents.ChangedModel({
          model: id,
          ...(providerAccountId !== undefined ? { providerAccountId } : {}),
          ...(harness !== undefined ? { harness } : {}),
          ...(runtimeId !== undefined ? { runtimeId } : {}),
          ...(runtimeKind !== undefined ? { runtimeKind } : {}),
          ...(runtimeLabel !== undefined ? { runtimeLabel } : {})
        })
      ),

    ToggledMultiModel: ($, { target }) => {
      const catalog = resolveModelsCatalog($.props)
      const resolvedModelId = $.props.model ?? $.model.selectedModelId
      const resolvedAccountId = $.props.providerAccountId ?? $.model.selectedProviderAccountId
      const resolvedRuntimeId =
        $.props.selectedRuntimeId !== undefined
          ? $.props.selectedRuntimeId
          : $.model.selectedRuntimeId
      const activeOption = findActiveModelOption(
        catalog,
        resolvedModelId,
        resolvedAccountId,
        resolvedRuntimeId
      )
      const activeTarget = optionToModelTarget(activeOption)
      const clickedKey = modelTargetKey(target.model, target.providerAccountId, target.runtimeId)

      const current: ReadonlyArray<T3SelectedModelTarget> =
        $.model.selectedModels.length > 0 ? $.model.selectedModels : [activeTarget]
      const exists = current.some(
        (m) => modelTargetKey(m.model, m.providerAccountId, m.runtimeId) === clickedKey
      )
      if (exists) {
        const remaining = current.filter(
          (m) => modelTargetKey(m.model, m.providerAccountId, m.runtimeId) !== clickedKey
        )
        if (remaining.length <= 1) {
          const single = remaining[0] ?? activeTarget
          return $.evolve({
            selectedModelId: single.model,
            selectedProviderAccountId: single.providerAccountId ?? null,
            selectedHarness: single.harness ?? null,
            selectedRuntimeId: single.runtimeId ?? null,
            selectedRuntimeKind: single.runtimeKind ?? null,
            selectedRuntimeLabel: single.runtimeLabel ?? null,
            selectedModels: []
          })
        }
        return $.evolve({ selectedModels: [...remaining] })
      }
      if (current.length >= MAX_MULTI_MODEL_SELECTION) {
        return $.model
      }
      const nextList = [...current, target]
      return $.evolve({
        selectedModels: nextList.length > 1 ? nextList : []
      })
    },

    RemovedMultiModel: ($, { key }) => {
      const remaining = $.model.selectedModels.filter(
        (m) => modelTargetKey(m.model, m.providerAccountId, m.runtimeId) !== key
      )
      if (remaining.length <= 1) {
        const single = remaining[0]
        return $.evolve({
          ...(single !== undefined
            ? {
                selectedModelId: single.model,
                selectedProviderAccountId: single.providerAccountId ?? null,
                selectedHarness: single.harness ?? null,
                selectedRuntimeId: single.runtimeId ?? null,
                selectedRuntimeKind: single.runtimeKind ?? null,
                selectedRuntimeLabel: single.runtimeLabel ?? null
              }
            : {}),
          selectedModels: []
        })
      }
      return $.evolve({ selectedModels: [...remaining] })
    },

    ClearedMultiModels: ($) => $.evolve({ selectedModels: [] }),

    PickedHandoffTarget: ($, { target, desktopHostId }) =>
      $.evolve({
        handoffMenuOpen: false,
        modelPickerOpen: false,
        permissionsOpen: false,
        stashOpen: false
      }).emit(
        T3ComposerEvents.RequestedTargetHandoff({
          target,
          ...(desktopHostId !== undefined ? { desktopHostId } : {})
        })
      ),
    SelectedEffort: ($, { effort }) =>
      $.evolve({ effort }).emit(T3ComposerEvents.ChangedEffort({ effort })),

    SelectedRuntimeMode: ($, { mode }) =>
      $.evolve({
        runtimeMode: mode,
        permissionsOpen: false,
        previewMode: null
      }).emit(T3ComposerEvents.ChangedRuntimeMode({ mode })),

    SelectedDispatchMode: ($, { mode }) => {
      writeLocalDispatchMode(mode)
      return $.evolve({
        dispatchModeOverride: mode,
        permissionsOpen: false
      }).emit(T3ComposerEvents.ChangedDispatchMode({ mode }))
    },

    HoveredRuntimeMode: ($, { mode }) => $.evolve({ previewMode: mode }),

    MovedMentionHighlight: ($, { delta, count }) => {
      if (count <= 0) return $.model
      const next = ($.model.mentionIndex + delta + count) % count
      return $.evolve({ mentionIndex: next })
    },

    DismissedMentionPopover: ($) =>
      $.evolve({ mentionDismissedForPrompt: $.model.prompt, mentionIndex: 0 }),

    PickedMentionIndex: ($, { index }) => {
      const trigger = detectComposerTrigger($.model.prompt)
      if (!trigger) return $.model
      const models =
        $.props.models && $.props.models.length > 0 ? $.props.models : T3_DEFAULT_MODELS
      const items = buildMentionPopoverItems({
        trigger,
        files: $.props.mentionFiles ?? [],
        prs: $.props.mentionPrs ?? [],
        threads: $.props.mentionThreads ?? [],
        models
      })
      const picked = items[Math.max(0, Math.min(items.length - 1, index))]
      if (!picked) return $.model

      const replaced = replaceTriggerRange(
        $.model.prompt,
        trigger.rangeStart,
        trigger.rangeEnd,
        picked.kind === "session" ? `@session:${picked.refId} ` : ""
      )
      const cleanedPrompt = replaced.nextText.replace(/^\s+/, "")

      if (picked.kind === "slash") {
        if (picked.command === "plan") {
          return $.evolve({
            prompt: cleanedPrompt,
            runtimeMode: "plan",
            mentionIndex: 0,
            mentionDismissedForPrompt: null
          }).emit(
            T3ComposerEvents.ChangedRuntimeMode({ mode: "plan" }),
            T3ComposerEvents.ExecutedSlashCommand({ command: "plan", args: cleanedPrompt.trim() })
          )
        }
        if (picked.command === "clear") {
          return $.evolve({
            prompt: "",
            chips: [],
            attachments: [],
            fileAttachments: [],
            mentionIndex: 0,
            mentionDismissedForPrompt: null,
            pasteNotice: null
          }).emit(T3ComposerEvents.ExecutedSlashCommand({ command: "clear", args: "" }))
        }
        if (picked.command === "model") {
          return $.evolve({
            prompt: cleanedPrompt,
            modelPickerOpen: true,
            permissionsOpen: false,
            stashOpen: false,
            mentionIndex: 0,
            mentionDismissedForPrompt: null
          }).emit(T3ComposerEvents.ExecutedSlashCommand({ command: "model", args: cleanedPrompt.trim() }))
        }
        return $.evolve({
          prompt: "",
          mentionIndex: 0,
          mentionDismissedForPrompt: null
        }).emit(
          T3ComposerEvents.ExecutedSlashCommand({
            command: picked.command,
            args: cleanedPrompt.trim()
          })
        )
      }

      let newChip: ContextChipRecord
      if (picked.kind === "file") {
        newChip = {
          id: picked.id,
          kind: "file",
          label: picked.label,
          detail: picked.path,
          refId: picked.path
        }
      } else if (picked.kind === "pr") {
        newChip = {
          id: picked.id,
          kind: "pr",
          label: picked.label,
          detail: picked.detail,
          refId: String(picked.pr.prNumber),
          meta: {
            repoSlug: picked.pr.repoSlug,
            status: picked.pr.status,
            ...(picked.pr.url ? { url: picked.pr.url } : {})
          }
        }
      } else if (picked.kind === "thread" || picked.kind === "session") {
        newChip = {
          id: picked.id,
          kind: picked.kind,
          label: picked.label,
          detail: picked.detail,
          refId: picked.refId
        }
      } else if (picked.kind === "model") {
        newChip = {
          id: picked.id,
          kind: "model",
          label: picked.label,
          detail: picked.detail,
          refId: picked.modelId
        }
      } else {
        return $.model
      }

      const exists = $.model.chips.some((c) => c.id === newChip.id)
      const nextChips = exists ? $.model.chips : [...$.model.chips, newChip]
      return $.evolve({
        prompt: replaced.nextText,
        chips: nextChips,
        mentionIndex: 0,
        mentionDismissedForPrompt: null
      })
    },

    SteppedHistory: ($, { direction }) => {
      const entries = $.props.promptHistory ?? []
      const step = stepPromptHistory({
        direction,
        entries,
        position: $.model.historyPosition,
        currentPrompt: $.model.prompt
      })
      if (!step) return $.model
      return $.evolve({
        prompt: step.prompt,
        chips: [...step.chips],
        historyPosition: step.position,
        mentionDismissedForPrompt: step.prompt
      })
    },

    TriggeredStashShortcut: ($) => {
      const hasDraft =
        $.model.prompt.trim().length > 0 ||
        $.model.chips.length > 0 ||
        $.model.attachments.length > 0 ||
        $.model.fileAttachments.length > 0

      if (hasDraft) {
        const entry: PromptStashEntry = {
          id: nextLocalId("stash"),
          createdAtMs: Date.now(),
          prompt: $.model.prompt,
          chips: [...$.model.chips],
          attachments: [...$.model.attachments],
          fileAttachments: [...$.model.fileAttachments]
        }
        const nextEntries = [entry, ...$.model.stashEntries].slice(0, MAX_STASH_ENTRIES)
        writeLocalPromptStash(nextEntries)
        return $.evolve({
          prompt: "",
          chips: [],
          attachments: [],
          fileAttachments: [],
          stashEntries: nextEntries,
          stashOpen: false,
          pasteNotice: null,
          historyPosition: null
        }).emit(T3ComposerEvents.UpdatedStashEntries({ entries: nextEntries }))
      }

      if ($.model.stashEntries.length === 0) return $.model
      const [latest, ...rest] = $.model.stashEntries
      if (!latest) return $.model
      writeLocalPromptStash(rest)
      return $.evolve({
        prompt: latest.prompt,
        chips: [...latest.chips],
        attachments: [...latest.attachments],
        fileAttachments: [...latest.fileAttachments],
        stashEntries: rest,
        stashOpen: false,
        historyPosition: null
      }).emit(T3ComposerEvents.UpdatedStashEntries({ entries: rest }))
    },

    RestoredStashEntry: ($, { id }) => {
      const target = $.model.stashEntries.find((e) => e.id === id)
      if (!target) return $.model
      const rest = $.model.stashEntries.filter((e) => e.id !== id)
      writeLocalPromptStash(rest)
      return $.evolve({
        prompt: target.prompt,
        chips: [...target.chips],
        attachments: [...target.attachments],
        fileAttachments: [...target.fileAttachments],
        stashEntries: rest,
        stashOpen: false,
        historyPosition: null
      }).emit(T3ComposerEvents.UpdatedStashEntries({ entries: rest }))
    },

    DeletedStashEntry: ($, { id }) => {
      const rest = $.model.stashEntries.filter((e) => e.id !== id)
      writeLocalPromptStash(rest)
      return $.evolve({
        stashEntries: rest,
        stashOpen: rest.length > 0 ? $.model.stashOpen : false
      }).emit(T3ComposerEvents.UpdatedStashEntries({ entries: rest }))
    },

    StartedEditingQueued: ($, { id }) => {
      const queuedTurns = $.props.queuedTurns ?? []
      const target = queuedTurns.find((item) => item.id === id)
      if (!target) return $.model
      const savedDraft =
        $.model.editingQueuedId === null
          ? {
              prompt: $.model.prompt,
              chips: [...$.model.chips],
              attachments: [...$.model.attachments],
              fileAttachments: [...$.model.fileAttachments]
            }
          : $.model.savedDraftBeforeEdit
      return $.evolve({
        editingQueuedId: target.id,
        savedDraftBeforeEdit: savedDraft,
        prompt: target.text,
        chips: target.contextChips ? [...target.contextChips] : [],
        attachments: target.attachments ? [...target.attachments] : [],
        fileAttachments: target.fileAttachments ? [...target.fileAttachments] : [],
        mentionDismissedForPrompt: target.text,
        historyPosition: null,
        stashOpen: false,
        permissionsOpen: false,
        modelPickerOpen: false
      })
    },

    CancelledEditingQueued: ($) => {
      if ($.model.editingQueuedId === null) return $.model
      const restore = $.model.savedDraftBeforeEdit
      return $.evolve({
        editingQueuedId: null,
        savedDraftBeforeEdit: null,
        prompt: restore?.prompt ?? "",
        chips: restore ? [...restore.chips] : [],
        attachments: restore ? [...restore.attachments] : [],
        fileAttachments: restore ? [...restore.fileAttachments] : [],
        mentionDismissedForPrompt: null
      })
    },

    ClickedSendQueuedNow: ($, { id }) => {
      const cancelEdit = $.model.editingQueuedId === id
      const restore = cancelEdit ? $.model.savedDraftBeforeEdit : null
      return (
        cancelEdit
          ? $.evolve({
              editingQueuedId: null,
              savedDraftBeforeEdit: null,
              prompt: restore?.prompt ?? "",
              chips: restore ? [...restore.chips] : [],
              attachments: restore ? [...restore.attachments] : [],
              fileAttachments: restore ? [...restore.fileAttachments] : []
            })
          : $
      ).emit(T3ComposerEvents.RequestedSendQueuedNow({ id }))
    },

    ClickedRemoveQueued: ($, { id }) => {
      const cancelEdit = $.model.editingQueuedId === id
      const restore = cancelEdit ? $.model.savedDraftBeforeEdit : null
      return (
        cancelEdit
          ? $.evolve({
              editingQueuedId: null,
              savedDraftBeforeEdit: null,
              prompt: restore?.prompt ?? "",
              chips: restore ? [...restore.chips] : [],
              attachments: restore ? [...restore.attachments] : [],
              fileAttachments: restore ? [...restore.fileAttachments] : []
            })
          : $
      ).emit(T3ComposerEvents.RequestedRemoveQueued({ id }))
    },

    RequestedSubmit: ($, { overrideAction }) => {
      const trimmed = $.model.prompt.trim()
      const termChips = $.model.contextChips
      const termPrefix = termChips.map((c) => formatTerminalContextChipBlock(c)).join("\n\n")
      const chips = [...$.model.chips]
      const diffReviewPrefix = chips
        .map((c) => (c.meta?.["source"] === "diff-review" ? c.meta["promptBlock"] ?? "" : ""))
        .filter((s) => s.length > 0)
        .join("\n\n")
      const chipPrefix = [termPrefix, diffReviewPrefix].filter((s) => s.length > 0).join("\n\n")
      const combinedPrompt =
        chipPrefix.length > 0
          ? trimmed.length > 0
            ? `${chipPrefix}\n\n${trimmed}`
            : chipPrefix
          : trimmed
      const fileAttachments = [...$.model.fileAttachments]
      const attachments = [...$.model.attachments]

      // If currently editing a queued item, Enter saves edit and mod+Enter saves + sends now!
      if ($.model.editingQueuedId !== null) {
        const hasEditedContent =
          trimmed.length > 0 ||
          attachments.length > 0 ||
          fileAttachments.length > 0 ||
          chips.length > 0
        if (!hasEditedContent) return $.model
        const editId = $.model.editingQueuedId
        const restore = $.model.savedDraftBeforeEdit
        const sendNow = overrideAction === "steer"
        return $.evolve({
          editingQueuedId: null,
          savedDraftBeforeEdit: null,
          prompt: restore?.prompt ?? "",
          chips: restore ? [...restore.chips] : [],
          attachments: restore ? [...restore.attachments] : [],
          fileAttachments: restore ? [...restore.fileAttachments] : [],
          attachmentError: null,
          pasteNotice: null
        }).emit(
          T3ComposerEvents.SavedQueuedEdit({
            id: editId,
            prompt: trimmed,
            attachments,
            fileAttachments,
            chips,
            sendNow
          })
        )
      }

      // Direct slash command execution on Enter (e.g. `/plan`, `/compact`, `/side`, `/clear`, `/model`)
      const slash = parseLeadingSlashCommand(trimmed)
      if (slash !== null) {
        if (slash.command === "clear") {
          return $.evolve({
            prompt: "",
            chips: [],
            contextChips: [],
            attachments: [],
            fileAttachments: [],
            attachmentError: null,
            pasteNotice: null
          }).emit(T3ComposerEvents.ExecutedSlashCommand(slash))
        }
        if (slash.command === "plan") {
          if (slash.args.length === 0) {
            return $.evolve({
              prompt: "",
              runtimeMode: "plan"
            }).emit(
              T3ComposerEvents.ChangedRuntimeMode({ mode: "plan" }),
              T3ComposerEvents.ExecutedSlashCommand(slash)
            )
          }
          const resolvedModel = $.props.model ?? $.model.selectedModelId
          const resolvedEffort = normalizeEffort($.props.effort ?? $.model.effort)
          const planPrompt =
            chipPrefix.length > 0 ? `${chipPrefix}\n\n${slash.args}` : slash.args
          return $.evolve({
            prompt: "",
            chips: [],
            contextChips: [],
            attachments: [],
            fileAttachments: [],
            runtimeMode: "plan",
            attachmentError: null,
            pasteNotice: null
          }).emit(
            T3ComposerEvents.ChangedRuntimeMode({ mode: "plan" }),
            T3ComposerEvents.ExecutedSlashCommand(slash),
            T3ComposerEvents.Submitted({
              prompt: planPrompt,
              attachments,
              ...(fileAttachments.length > 0 ? { fileAttachments } : {}),
              ...(chips.length > 0 ? { chips } : {}),
              ...(overrideAction !== undefined ? { action: overrideAction } : {}),
              model: resolvedModel,
              effort: resolvedEffort,
              runtimeMode: "plan"
            })
          )
        }
        if (slash.command === "model") {
          const catalog = resolveModelsCatalog($.props)
          if (slash.args.length > 0) {
            const q = slash.args.toLowerCase()
            const matched = catalog.find(
              (m) =>
                !isModelOptionDisabled(m) &&
                (m.id.toLowerCase().includes(q) ||
                  m.label.toLowerCase().includes(q) ||
                  (m.runtimeId?.toLowerCase().includes(q) ?? false))
            )
            if (matched) {
              return $.evolve({
                prompt: "",
                selectedModelId: matched.id,
                selectedProviderAccountId: matched.providerAccountId ?? null,
                selectedHarness: matched.harness ?? null,
                selectedRuntimeId: matched.runtimeId ?? null,
                selectedRuntimeKind: matched.runtimeKind ?? null,
                selectedRuntimeLabel: matched.runtimeLabel ?? null,
                modelPickerOpen: false,
                modelSearch: "",
                highlightedModelIndex: 0
              }).emit(
                T3ComposerEvents.ChangedModel({
                  model: matched.id,
                  ...(matched.providerAccountId !== undefined
                    ? { providerAccountId: matched.providerAccountId }
                    : {}),
                  ...(matched.harness !== undefined ? { harness: matched.harness } : {}),
                  ...(matched.runtimeId !== undefined ? { runtimeId: matched.runtimeId } : {}),
                  ...(matched.runtimeKind !== undefined ? { runtimeKind: matched.runtimeKind } : {}),
                  ...(matched.runtimeLabel !== undefined
                    ? { runtimeLabel: matched.runtimeLabel }
                    : {})
                }),
                T3ComposerEvents.ExecutedSlashCommand({ command: "model", args: matched.id })
              )
            }
          }
          return $.evolve({
            prompt: "",
            modelPickerOpen: true,
            permissionsOpen: false,
            stashOpen: false,
            modelSearch: "",
            highlightedModelIndex: 0
          }).emit(T3ComposerEvents.ExecutedSlashCommand(slash))
        }
        return $.evolve({
          prompt: "",
          attachmentError: null,
          pasteNotice: null
        }).emit(T3ComposerEvents.ExecutedSlashCommand(slash))
      }

      const running = Boolean($.props.running)
      const effectiveAction: ComposerDispatchMode | undefined = running
        ? overrideAction ?? $.model.dispatchModeOverride ?? $.props.dispatchMode ?? "queue"
        : undefined
      const isSteer = running && effectiveAction === "steer"
      const canSubmit = isSteer
        ? combinedPrompt.length > 0 || chips.length > 0 || fileAttachments.length > 0
        : combinedPrompt.length > 0 ||
          attachments.length > 0 ||
          fileAttachments.length > 0 ||
          chips.length > 0
      if (!canSubmit || $.props.submitting || $.model.processingImages || $.model.processingDocuments) {
        return $
      }
      const catalog = resolveModelsCatalog($.props)
      const delegatedModelChip = chips.find((c) => c.kind === "model" && c.refId)
      const resolvedModel =
        delegatedModelChip?.refId ?? $.props.model ?? $.model.selectedModelId
      const resolvedAccountId =
        $.props.providerAccountId ?? $.model.selectedProviderAccountId ?? undefined
      const resolvedRuntimeId =
        $.props.selectedRuntimeId !== undefined
          ? $.props.selectedRuntimeId
          : $.model.selectedRuntimeId
      const activeOpt = findActiveModelOption(
        catalog,
        resolvedModel,
        resolvedAccountId,
        resolvedRuntimeId
      )
      const effectiveAccountId = resolvedAccountId ?? activeOpt.providerAccountId
      const effectiveHarness = $.model.selectedHarness ?? activeOpt.harness
      const effectiveRuntimeId = resolvedRuntimeId ?? activeOpt.runtimeId ?? undefined
      const effectiveRuntimeKind = $.model.selectedRuntimeKind ?? activeOpt.runtimeKind
      const effectiveRuntimeLabel = $.model.selectedRuntimeLabel ?? activeOpt.runtimeLabel
      const resolvedEffort = normalizeEffort($.props.effort ?? $.model.effort)
      const resolvedMode = $.props.runtimeMode ?? $.model.runtimeMode

      if (!running && $.props.allowMultiModel !== false && $.model.selectedModels.length > 1) {
        const targets = [...$.model.selectedModels]
        return $.evolve({
          prompt: "",
          chips: [],
          contextChips: [],
          attachments: [],
          fileAttachments: [],
          selectedModels: [],
          attachmentError: null,
          pasteNotice: null,
          modelPickerOpen: false,
          permissionsOpen: false,
          handoffMenuOpen: false,
          stashOpen: false,
          historyPosition: null
        }).emit(
          T3ComposerEvents.SubmittedMultiModel({
            prompt: combinedPrompt,
            attachments,
            ...(fileAttachments.length > 0 ? { fileAttachments } : {}),
            ...(chips.length > 0 ? { chips } : {}),
            effort: resolvedEffort,
            runtimeMode: resolvedMode,
            targets
          })
        )
      }

      return $.evolve({
        prompt: "",
        chips: [],
        contextChips: [],
        attachments: isSteer ? $.model.attachments : [],
        fileAttachments: [],
        attachmentError: null,
        pasteNotice: null,
        modelPickerOpen: false,
        permissionsOpen: false,
        handoffMenuOpen: false,
        stashOpen: false,
        historyPosition: null
      }).emit(
        T3ComposerEvents.Submitted({
          prompt: combinedPrompt,
          attachments: isSteer ? [] : attachments,
          ...(fileAttachments.length > 0 ? { fileAttachments } : {}),
          ...(chips.length > 0 ? { chips } : {}),
          ...(effectiveAction !== undefined ? { action: effectiveAction } : {}),
          model: resolvedModel,
          ...(effectiveAccountId !== undefined ? { providerAccountId: effectiveAccountId } : {}),
          ...(effectiveHarness !== undefined ? { harness: effectiveHarness } : {}),
          ...(effectiveRuntimeId !== undefined && effectiveRuntimeId.length > 0
            ? { runtimeId: effectiveRuntimeId }
            : {}),
          ...(effectiveRuntimeKind !== undefined ? { runtimeKind: effectiveRuntimeKind } : {}),
          ...(effectiveRuntimeLabel !== undefined ? { runtimeLabel: effectiveRuntimeLabel } : {}),
          effort: resolvedEffort,
          runtimeMode: resolvedMode
        })
      )
    },

    RequestedStop: ($) =>
      $.evolve({ modelPickerOpen: false, permissionsOpen: false, stashOpen: false }).emit(
        T3ComposerEvents.Stopped()
      ),
    ClickedEnvironments: ($) =>
      $.evolve({ modelPickerOpen: false, permissionsOpen: false, stashOpen: false }).emit(
        T3ComposerEvents.RequestedOpenEnvironments()
      ),
    AcceptedPromptSuggestion: ($, { text }) =>
      $.evolve({
        prompt: text,
        suggestionIndex: 0,
        mentionIndex: 0,
        mentionDismissedForPrompt: null,
        historyPosition: null
      }).emit(
        T3ComposerEvents.ChangedDraft({
          prompt: text,
          attachments: [...$.model.attachments]
        })
      ),
    DismissedPromptSuggestion: ($, { key }) =>
      $.evolve({
        dismissedSuggestionsKey: key,
        suggestionIndex: 0
      }),
    CycledPromptSuggestion: ($, { count }) => {
      if (count <= 1) return $.model
      return $.evolve({
        suggestionIndex: ($.model.suggestionIndex + 1) % count
      })
    },
    ClickedIngestUrl: ($, { url }) => {
      if ($.model.ingestingUrl === url) return $.model
      return $.evolve({
        ingestingUrl: url,
        attachmentError: null
      })
        .emit(T3ComposerEvents.RequestedIngestUrl({ url }))
        .run(IngestComposerUrl.make({ url }))
    },
    CompletedIngestUrl: ($, { url, chip, error }) => {
      if (chip === null) {
        return $.evolve({
          ingestingUrl: null,
          attachmentError: error ?? $.model.attachmentError
        })
      }
      const deduped = $.model.chips.filter(
        (c) => c.meta?.["url"] !== url && c.refId !== url && c.id !== chip.id
      )
      return $.evolve({
        ingestingUrl: null,
        attachmentError: null,
        chips: [...deduped, chip]
      })
    },
    ClickedDictation: ($) =>
      $.evolve({ modelPickerOpen: false, permissionsOpen: false, stashOpen: false }).emit(
        T3ComposerEvents.ToggledDictation()
      ),
    ClickedLiveVoice: ($) =>
      $.evolve({ modelPickerOpen: false, permissionsOpen: false, stashOpen: false }).emit(
        T3ComposerEvents.ToggledLiveVoice()
      ),
    ClickedStopVoice: ($) =>
      $.evolve({ modelPickerOpen: false, permissionsOpen: false, stashOpen: false }).emit(
        T3ComposerEvents.StoppedVoice()
      )
  },
  view: (h, model) => {
    const props = h.props
    const size = props.controlSize ?? "sm"
    const running = Boolean(props.running)
    const submitting = Boolean(props.submitting)
    const dispatchMode: ComposerDispatchMode =
      model.dispatchModeOverride ?? props.dispatchMode ?? "queue"
    const queuedTurns = props.queuedTurns ?? []
    const catalog = resolveModelsCatalog(props)
    const models = catalog
    const resolvedModelId = props.model ?? model.selectedModelId
    const resolvedAccountId = props.providerAccountId ?? model.selectedProviderAccountId
    const resolvedRuntimeId =
      props.selectedRuntimeId !== undefined ? props.selectedRuntimeId : model.selectedRuntimeId
    const activeModelOption = findActiveModelOption(
      catalog,
      resolvedModelId,
      resolvedAccountId,
      resolvedRuntimeId
    )
    const visibleModels = filterModelCatalog(catalog, model.modelSearch)
    const allowMultiModel = props.allowMultiModel !== false && !running && catalog.length > 1
    const multiModels = allowMultiModel && model.selectedModels.length > 1 ? model.selectedModels : []
    const isMultiModelMode = multiModels.length > 1
    const modelTriggerLabel = isMultiModelMode
      ? multiModels.length === 2
        ? `${multiModels[0]!.label}, ${multiModels[1]!.label}`
        : `${multiModels[0]!.label}, ${multiModels[1]!.label} +${multiModels.length - 2}`
      : activeModelOption.label
    const desktopHosts = props.desktopHosts ?? []
    const onlineDesktopHosts = desktopHosts.filter((host) => host.online)
    const activeTargetLabel =
      props.executionTarget === "desktop"
        ? (desktopHosts.find((host) => host.id === props.desktopHostId)?.label ?? "Desktop")
        : "Cloud"
    const activeEffort = normalizeEffort(props.effort ?? model.effort)
    const activeEffortMeta =
      EFFORT_LEVELS.find((l) => l.value === activeEffort) ?? EFFORT_LEVELS[0]!

    const hasPrompt = model.prompt.trim().length > 0
    const hasAttachments = model.attachments.length > 0
    const hasContextChips = model.contextChips.length > 0
    const hasFileAttachments = model.fileAttachments.length > 0
    const hasChips = model.chips.length > 0
    const hasDraft =
      hasPrompt || hasAttachments || hasFileAttachments || hasChips || hasContextChips
    const isProcessing = model.processingImages || model.processingDocuments
    const canSend = hasDraft && !submitting && !isProcessing
    const atAttachmentLimit =
      model.attachments.length >= MAX_IMAGE_ATTACHMENTS &&
      model.fileAttachments.length >= MAX_COMPOSER_FILE_ATTACHMENTS
    const resolvedMode = props.runtimeMode ?? model.runtimeMode
    const activeMode = RUNTIME_MODES.find((m) => m.mode === resolvedMode) ?? RUNTIME_MODES[0]!
    const computedRows = Math.min(8, Math.max(1, model.prompt.split("\n").length))
    const voiceState = props.voiceState ?? "off"
    const voiceDuplexActive = Boolean(props.voiceDuplexActive)
    const voiceLevel = Math.min(1, Math.max(0, props.voiceLevel ?? 0))
    const voicePartial = (props.voicePartial ?? "").trim()
    const voiceError = props.voiceError ?? null
    const showVoiceBar = voiceState !== "off" || voiceError !== null
    const isDictating = voiceState === "dictating"
    const isSpeaking = voiceState === "speaking"
    const voiceBarHeights = [0.45, 0.9, 0.65, 1.0].map((w) => {
      const activeAmp =
        voiceState === "dictating" || voiceState === "listening" || voiceState === "speaking"
          ? Math.max(0.25, voiceLevel)
          : 0.2
      return `${Math.round(3 + activeAmp * w * 10)}px`
    })

    const activeTrigger =
      model.mentionDismissedForPrompt === model.prompt
        ? null
        : detectComposerTrigger(model.prompt)
    const popoverItems =
      activeTrigger !== null
        ? buildMentionPopoverItems({
            trigger: activeTrigger,
            files: props.mentionFiles ?? [],
            prs: props.mentionPrs ?? [],
            threads: props.mentionThreads ?? [],
            models
          })
        : []
    const showMentionPopover = activeTrigger !== null && popoverItems.length > 0
    const clampedMentionIdx = showMentionPopover
      ? Math.max(0, Math.min(popoverItems.length - 1, model.mentionIndex))
      : 0

    const isEditingQueued = model.editingQueuedId !== null
    const defaultRunningActionLabel = dispatchMode === "queue" ? "Queue" : "Steer"

    const rawSuggestions = (props.promptSuggestions ?? [])
      .map((s) => s.trim())
      .filter((s) => s.length > 0)
    const suggestionsKey = rawSuggestions.join("\0")
    const showGhostSuggestion =
      model.prompt.length === 0 &&
      rawSuggestions.length > 0 &&
      model.dismissedSuggestionsKey !== suggestionsKey &&
      !isEditingQueued
    const activeSuggestionIndex =
      rawSuggestions.length > 0
        ? ((model.suggestionIndex % rawSuggestions.length) + rawSuggestions.length) %
          rawSuggestions.length
        : 0
    const activeSuggestion = showGhostSuggestion ? rawSuggestions[activeSuggestionIndex]! : null

    const detectedPasteableUrl = detectPasteableWebUrl(model.prompt)
    const isDetectedUrlAlreadyAttached =
      detectedPasteableUrl !== null &&
      model.chips.some(
        (c) =>
          c.meta?.["url"] === detectedPasteableUrl.url ||
          c.refId === detectedPasteableUrl.url
      )
    const showUrlIngestChip =
      detectedPasteableUrl !== null &&
      !isDetectedUrlAlreadyAttached &&
      model.dismissedUrlChip !== detectedPasteableUrl.url
    const isIngestingDetectedUrl =
      detectedPasteableUrl !== null && model.ingestingUrl === detectedPasteableUrl.url

    const placeholder =
      activeSuggestion !== null
        ? ""
        : props.placeholder ??
          (isEditingQueued
            ? "Edit queued follow-up…"
            : running
              ? dispatchMode === "queue"
                ? "Queue a follow-up (⌘Enter to steer)…"
                : "Steer the active turn (⌘Enter to queue)…"
              : "Message OpenAgents")

    return h.div
      .class("t3-composer-shell")
      .attrs({
        "data-slot": "composer-shell",
        "data-testid": props.testId ?? "t3-composer"
      })
      .children(
        // Queued follow-up turns bar (rendered only when queue is non-empty)
        queuedTurns.length > 0
          ? QueuedRunsBar(h, {
              key: "queued-runs-bar",
              props: {
                items: [...queuedTurns],
                editingId: model.editingQueuedId,
                running
              },
              onEmit: {
                RequestedSendNow: ({ id }) => T3ComposerMessage.ClickedSendQueuedNow({ id }),
                RequestedEdit: ({ id }) => T3ComposerMessage.StartedEditingQueued({ id }),
                RequestedCancelEdit: () => T3ComposerMessage.CancelledEditingQueued(),
                RequestedRemove: ({ id }) => T3ComposerMessage.ClickedRemoveQueued({ id })
              }
            })
          : null,

        // ComposerSurface.Host
        h.div
          .class("t3-composer-host")
          .attrs({
            "data-slot": "composer-host",
            "data-dragging": model.draggingImages ? "true" : undefined
          })
          .onMount(
            AttachComposerPasteDrop().pipe(
              Mount.map((ev) =>
                ev._tag === "Files"
                  ? T3ComposerMessage.ChoseFiles({ files: [...ev.files] })
                  : ev._tag === "LargePaste"
                    ? T3ComposerMessage.HandledLargePaste({
                        text: ev.text,
                        bypassInline: ev.bypassInline
                      })
                    : T3ComposerMessage.ChangedDraggingImages({ dragging: ev.dragging })
              )
            )
          )
          .children(
            // Fuzzy Mention (@file, #PR, @thread, @model) & Slash Command (/) Popover
            showMentionPopover && activeTrigger !== null
              ? h.div
                  .class("t3-mention-popover")
                  .attrs({
                    role: "listbox",
                    "aria-label":
                      activeTrigger.kind === "slash-command"
                        ? "Slash commands"
                        : activeTrigger.kind === "pull-request"
                          ? "Pull requests"
                          : "Mentions",
                    "data-testid": "composer-mention-popover",
                    "data-trigger-kind": activeTrigger.kind
                  })
                  .children(
                    h.div.class("t3-mention-popover-header").children(
                      h.span(
                        activeTrigger.kind === "slash-command"
                          ? "Commands"
                          : activeTrigger.kind === "pull-request"
                            ? "Pull requests (#PR)"
                            : "Files, threads & models (@)"
                      ),
                      h.span("↑↓ navigate · Enter select · Esc close")
                    ),
                    ...popoverItems.map((item, idx) =>
                      h.button
                        .class("t3-mention-row")
                        .key(item.id)
                        .attrs({
                          type: "button",
                          role: "option",
                          "aria-selected": idx === clampedMentionIdx ? "true" : "false",
                          "data-highlighted": idx === clampedMentionIdx ? "true" : "false",
                          "data-mention-kind": item.kind,
                          "data-testid": "composer-mention-option"
                        })
                        .on("click", () => T3ComposerMessage.PickedMentionIndex({ index: idx }))
                        .children(
                          h.span.class("t3-mention-row-main").children(
                            Icon(h, {
                              name: popoverItemIcon(item),
                              size: 13,
                              className: "shrink-0 opacity-75"
                            }),
                            h.span.class("t3-mention-row-label").children(item.label)
                          ),
                          h.span.class("t3-mention-row-detail").children(item.detail)
                        )
                    )
                  )
              : null,

            // ComposerSurface.Main
            h.div
              .class("t3-composer-main")
              .attrs({ "data-chat-composer-main-surface": "true" })
              .children(
                h.div.class("t3-composer-surface").children(
                  // Editing queued item banner
                  isEditingQueued
                    ? h.div
                        .key("composer-editing-banner")
                        .class("t3-composer-editing-banner")
                        .attrs({ "data-testid": "composer-editing-queued-banner" })
                        .children(
                          h.span("Editing queued follow-up · Enter to save · ⌘Enter to send now · Esc to cancel"),
                          h.div.class("flex items-center gap-1.5").children(
                            h.button
                              .class("t3-queued-action-btn")
                              .attrs({
                                type: "button",
                                "data-testid": "composer-cancel-queued-edit-btn"
                              })
                              .on("click", () => T3ComposerMessage.CancelledEditingQueued())
                              .children("Cancel"),
                            h.button
                              .class("t3-queued-action-btn t3-queued-action-btn--primary")
                              .attrs({
                                type: "button",
                                "data-testid": "composer-save-queued-edit-btn"
                              })
                              .on("click", () => T3ComposerMessage.RequestedSubmit({}))
                              .children("Save")
                          )
                        )
                    : null,

                  // Live Voice / Dictation status & waveform bar
                  showVoiceBar
                    ? h.div
                        .key("composer-voice-bar")
                        .class("t3-composer-voice-bar")
                        .attrs({
                          role: "status",
                          "aria-live": "polite",
                          "data-testid": "composer-voice-bar",
                          "data-voice-state": voiceState
                        })
                        .children(
                          h.div.class("flex min-w-0 flex-1 items-center gap-2").children(
                            voiceState !== "error"
                              ? h.span
                                  .class("t3-composer-voice-meter")
                                  .attrs({ "aria-hidden": "true" })
                                  .children(
                                    ...voiceBarHeights.map((height) =>
                                      h.span
                                        .class("t3-composer-voice-meter-bar")
                                        .style({ height })
                                    )
                                  )
                              : Icon(h, { name: "alert-circle", size: 13 }),
                            h.span
                              .class("shrink-0 font-medium text-primary")
                              .attrs({ "data-testid": "composer-voice-status" })
                              .children(
                                voiceError ?? formatVoiceStateLabel(voiceState, voiceDuplexActive)
                              ),
                            voicePartial.length > 0
                              ? h.span
                                  .class("truncate italic text-secondary")
                                  .attrs({ "data-testid": "composer-voice-partial" })
                                  .children(`“${voicePartial}”`)
                              : null
                          ),
                          h.button
                            .class("t3-composer-voice-stop")
                            .attrs({
                              type: "button",
                              "aria-label": isSpeaking ? "Interrupt voice" : "Stop voice",
                              "data-testid": "composer-voice-stop-btn"
                            })
                            .on("click", () => T3ComposerMessage.ClickedStopVoice())
                            .children(
                              Icon(h, { name: isSpeaking ? "volume-x" : "x", size: 11 }),
                              h.span(isSpeaking ? "Interrupt" : "Stop")
                            )
                        )
                    : null,

                  // Unified inline context chips & file attachment strip
                  hasChips || hasFileAttachments || model.processingDocuments
                    ? h.div
                        .key("composer-context-chip-strip")
                        .class("t3-context-chip-strip")
                        .attrs({ "data-testid": "t3-composer-context-chips" })
                        .children(
                          ...model.chips.map((chip) =>
                            renderContextChip(h, {
                              chip,
                              removable: true,
                              onRemove: (id) => T3ComposerMessage.RemovedChip({ id })
                            })
                          ),
                          ...model.fileAttachments.map((file) =>
                            renderFileAttachmentChip(h, {
                              file,
                              removable: true,
                              onRemove: (id) => T3ComposerMessage.RemovedFileAttachment({ id })
                            })
                          ),
                          model.processingDocuments
                            ? h.span
                                .class("t3-context-chip")
                                .attrs({ role: "status" })
                                .children(
                                  Icon(h, {
                                    name: "loader",
                                    size: 12,
                                    className: "animate-spin opacity-75"
                                  }),
                                  h.span.class("t3-context-chip-label").children("Extracting file…")
                                )
                            : null
                        )
                    : null,

                  // Quiet large-paste notice
                  model.pasteNotice !== null
                    ? h.div
                        .key("composer-paste-notice")
                        .class("t3-composer-paste-notice")
                        .attrs({ role: "status", "data-testid": "composer-paste-notice" })
                        .children(
                          h.span(model.pasteNotice),
                          h.button
                            .class("t3-composer-attach-error-dismiss")
                            .attrs({ type: "button", "aria-label": "Dismiss paste notice" })
                            .on("click", () => T3ComposerMessage.DismissedPasteNotice())
                            .children(Icon(h, { name: "x", size: 12 }))
                        )
                    : null,

                  // Attached terminal selection ContextChips (strictly monochrome)
                  hasContextChips
                    ? h.div
                        .key("composer-terminal-context-chips")
                        .class("t3-composer-context-chips")
                        .attrs({ "data-testid": "composer-context-chips" })
                        .children(
                          ...model.contextChips.map((chip) =>
                            h.span
                              .key(chip.id)
                              .class("t3-composer-context-chip")
                              .attrs({
                                title: chip.text.slice(0, 240),
                                "data-testid": `composer-context-chip-${chip.id}`
                              })
                              .children(
                                Icon(h, { name: "terminal", size: 11, className: "shrink-0 opacity-80" }),
                                h.span
                                  .class("truncate max-w-52 font-mono text-2xs")
                                  .children(formatTerminalContextChipLabel(chip)),
                                h.button
                                  .class("t3-composer-context-chip-remove")
                                  .attrs({
                                    type: "button",
                                    "aria-label": `Remove ${formatTerminalContextChipLabel(chip)}`,
                                    "data-testid": `composer-context-chip-remove-${chip.id}`
                                  })
                                  .on("click", () =>
                                    T3ComposerMessage.RemovedContextChip({ id: chip.id })
                                  )
                                  .children(Icon(h, { name: "x", size: 10 }))
                              )
                          )
                        )
                    : null,

                  // Attached image thumbnail strip (visible only when images or status exist)
                  hasAttachments || model.processingImages || model.attachmentError !== null
                    ? h.div
                        .key("composer-attachments")
                        .class("t3-composer-attachments")
                        .attrs({ "data-testid": "t3-composer-attachments" })
                        .children(
                          ...model.attachments.map((att) =>
                            h.div
                              .class("t3-composer-thumb")
                              .attrs({ "data-testid": "t3-attachment-preview" })
                              .children(
                                h.img
                                  .attrs({
                                    src: attachmentPreviewUrl(att),
                                    alt: att.name
                                  })
                                  .class("t3-composer-thumb-img"),
                                h.button
                                  .class("t3-composer-thumb-remove")
                                  .attrs({
                                    type: "button",
                                    "aria-label": `Remove ${att.name}`,
                                    title: `Remove ${att.name}`,
                                    "data-testid": "t3-remove-attachment-btn"
                                  })
                                  .on("click", () =>
                                    T3ComposerMessage.RemovedAttachment({ id: att.id })
                                  )
                                  .children(Icon(h, { name: "x", size: 11 }))
                              )
                          ),
                          model.processingImages
                            ? h.div
                                .class("t3-composer-thumb-loading")
                                .attrs({ role: "status" })
                                .children(
                                  Icon(h, {
                                    name: "loader",
                                    size: 14,
                                    className: "animate-spin text-tertiary"
                                  })
                                )
                            : null,
                          model.attachmentError !== null
                            ? h.div
                                .class("t3-composer-attach-error")
                                .attrs({ role: "alert", "data-testid": "t3-attachment-error" })
                                .children(
                                  h.span(model.attachmentError),
                                  h.button
                                    .class("t3-composer-attach-error-dismiss")
                                    .attrs({
                                      type: "button",
                                      "aria-label": "Dismiss image error"
                                    })
                                    .on("click", () =>
                                      T3ComposerMessage.DismissedAttachmentError()
                                    )
                                    .children(Icon(h, { name: "x", size: 12 }))
                                )
                            : null
                        )
                    : null,

                  // Monochrome multi-model parallel run selection bar (only when >= 2 models picked)
                  isMultiModelMode
                    ? h.div
                        .key("composer-multi-model-strip")
                        .class("t3-multi-model-strip")
                        .attrs({
                          role: "region",
                          "aria-label": "Parallel model comparison targets",
                          "data-testid": "t3-multi-model-strip"
                        })
                        .children(
                          h.span.class("t3-multi-model-label").children(`Compare (${multiModels.length})`),
                          ...multiModels.map((target, idx) => {
                            const key = modelTargetKey(
                              target.model,
                              target.providerAccountId,
                              target.runtimeId
                            )
                            return h.span
                              .key(key)
                              .class("t3-multi-model-chip")
                              .attrs({ "data-testid": `t3-multi-model-chip-${idx + 1}` })
                              .children(
                                h.span.class("truncate max-w-36").children(target.label),
                                target.executionScope === "local_only"
                                  ? h.span.class("text-[10px] text-tertiary").children("Local")
                                  : null,
                                h.button
                                  .class("t3-multi-model-chip-remove")
                                  .attrs({
                                    type: "button",
                                    "aria-label": `Remove ${target.label}`,
                                    "data-testid": `t3-multi-model-remove-${idx + 1}`
                                  })
                                  .on("click", () => T3ComposerMessage.RemovedMultiModel({ key }))
                                  .children(Icon(h, { name: "x", size: 10 }))
                              )
                          }),
                          h.button
                            .class("t3-multi-model-clear")
                            .attrs({
                              type: "button",
                              "data-testid": "t3-multi-model-clear-btn"
                            })
                            .on("click", () => T3ComposerMessage.ClearedMultiModels())
                            .children("Clear")
                        )
                    : null,

                  // Quiet monochrome URL attach chip (only when draft contains an unattached public https:// URL)
                  showUrlIngestChip && detectedPasteableUrl !== null
                    ? h.div.key("composer-url-ingest-strip").class("t3-url-ingest-strip").children(
                        h.button
                          .class("t3-context-chip t3-url-ingest-chip")
                          .attrs({
                            type: "button",
                            "data-testid": "t3-url-ingest-chip",
                            "data-url": detectedPasteableUrl.url,
                            "data-loading": isIngestingDetectedUrl ? "true" : undefined,
                            title: `Fetch clean text and attach ${detectedPasteableUrl.url}`
                          })
                          .prop("disabled", isIngestingDetectedUrl)
                          .on("click", () =>
                            T3ComposerMessage.ClickedIngestUrl({ url: detectedPasteableUrl.url })
                          )
                          .children(
                            Icon(h, {
                              name: isIngestingDetectedUrl ? "loader" : "globe",
                              size: 12,
                              className: isIngestingDetectedUrl
                                ? "shrink-0 animate-spin opacity-75"
                                : "shrink-0 opacity-75"
                            }),
                            h.span.class("t3-context-chip-label").children(
                              isIngestingDetectedUrl
                                ? `Reading ${detectedPasteableUrl.displayPath}…`
                                : detectedPasteableUrl.label
                            )
                          )
                      )
                    : null,

                  // Prompt editor (with quiet monochrome ghost-text prediction overlay when empty)
                  h.div.key("composer-editor-wrap").class("t3-composer-editor-wrap").children(
                    activeSuggestion !== null
                      ? h.div
                          .key("composer-ghost-overlay")
                          .class("t3-composer-ghost-overlay text-tertiary")
                          .attrs({
                            "aria-hidden": "true",
                            "data-testid": "t3-prompt-suggestion-ghost",
                            "data-suggestion-index": String(activeSuggestionIndex),
                            "data-suggestion-count": String(rawSuggestions.length)
                          })
                          .children(activeSuggestion)
                      : null,
                    h.textarea
                      .key("composer-textarea")
                      .class("t3-composer-textarea")
                      .attrs({
                        rows: String(computedRows),
                        placeholder,
                        "aria-label": props.ariaLabel ?? "Prompt input",
                        "data-testid": props.textareaTestId ?? "t3-composer-textarea",
                        "data-autosize-sig": autosizeValueSignature(model.prompt),
                        "data-autosize-min-rows": "1",
                        "data-autosize-max-rows": "8",
                        autofocus: props.autoFocus ? "" : undefined
                      })
                      .value(model.prompt)
                      .onMount(AttachAutoResizeTextarea())
                      .on("input", ({ value }) => T3ComposerMessage.UpdatedPrompt({ value }))
                      .on(
                        "keydown",
                        (ev) => {
                          if (ev.composing) return undefined
                          const mod = ev.meta || ev.ctrl

                          // Ghost-text prompt suggestion shortcuts: Tab accepts, Alt+] cycles, Esc dismisses
                          if (activeSuggestion !== null && !showMentionPopover) {
                            if (!mod && !ev.alt && !ev.shift && ev.key === "Tab") {
                              return T3ComposerMessage.AcceptedPromptSuggestion({
                                text: activeSuggestion
                              })
                            }
                            if (
                              ev.alt &&
                              !mod &&
                              rawSuggestions.length > 1 &&
                              (ev.key === "]" || ev.key === "\u2018")
                            ) {
                              return T3ComposerMessage.CycledPromptSuggestion({
                                count: rawSuggestions.length
                              })
                            }
                          }

                          // mod+Shift+V arms inline paste bypass for large text
                          if (mod && ev.shift && ev.key.toLowerCase() === "v") {
                            return T3ComposerMessage.ArmedInlinePasteBypass()
                          }

                          // mod+S: Prompt Stash (stash current draft or restore latest in empty composer)
                          if (mod && !ev.alt && !ev.shift && ev.key.toLowerCase() === "s") {
                            return T3ComposerMessage.TriggeredStashShortcut()
                          }

                          // Alt+ArrowUp: edit most-recently-queued item without clobbering current draft
                          if (ev.alt && !mod && ev.key === "ArrowUp" && queuedTurns.length > 0) {
                            const latestQueued = queuedTurns[queuedTurns.length - 1]
                            if (latestQueued) {
                              return T3ComposerMessage.StartedEditingQueued({ id: latestQueued.id })
                            }
                          }

                          // Mention / slash popover keyboard navigation
                          if (showMentionPopover) {
                            if (ev.key === "ArrowDown") {
                              return T3ComposerMessage.MovedMentionHighlight({
                                delta: 1,
                                count: popoverItems.length
                              })
                            }
                            if (ev.key === "ArrowUp") {
                              return T3ComposerMessage.MovedMentionHighlight({
                                delta: -1,
                                count: popoverItems.length
                              })
                            }
                            if ((ev.key === "Enter" && !ev.shift) || ev.key === "Tab") {
                              return T3ComposerMessage.PickedMentionIndex({
                                index: clampedMentionIdx
                              })
                            }
                            if (ev.key === "Escape") {
                              return T3ComposerMessage.DismissedMentionPopover()
                            }
                          }

                          // Empty-composer ArrowUp / ArrowDown prompt history recall
                          if (
                            !mod &&
                            !ev.alt &&
                            !ev.shift &&
                            !model.stashOpen &&
                            !model.permissionsOpen &&
                            !model.modelPickerOpen
                          ) {
                            if (
                              ev.key === "ArrowUp" &&
                              (model.prompt.trim().length === 0 || model.historyPosition !== null) &&
                              (props.promptHistory?.length ?? 0) > 0
                            ) {
                              return T3ComposerMessage.SteppedHistory({ direction: "backward" })
                            }
                            if (ev.key === "ArrowDown" && model.historyPosition !== null) {
                              return T3ComposerMessage.SteppedHistory({ direction: "forward" })
                            }
                          }

                          // Submit: Enter performs default action; mod+Enter performs opposite action while running
                          if (ev.key === "Enter" && !ev.shift) {
                            if (isEditingQueued) {
                              return T3ComposerMessage.RequestedSubmit({
                                ...(mod ? { overrideAction: "steer" as const } : {})
                              })
                            }
                            if (running) {
                              const opposite: ComposerDispatchMode =
                                dispatchMode === "queue" ? "steer" : "queue"
                              return T3ComposerMessage.RequestedSubmit({
                                overrideAction: mod ? opposite : dispatchMode
                              })
                            }
                            return T3ComposerMessage.RequestedSubmit({})
                          }

                          if (ev.key === "Escape") {
                            if (isEditingQueued) {
                              return T3ComposerMessage.CancelledEditingQueued()
                            }
                            if (
                              model.modelPickerOpen ||
                              model.permissionsOpen ||
                              model.handoffMenuOpen ||
                              model.stashOpen
                            ) {
                              return T3ComposerMessage.ClosedPopovers()
                            }
                            if (activeSuggestion !== null) {
                              return T3ComposerMessage.DismissedPromptSuggestion({
                                key: suggestionsKey
                              })
                            }
                            if (running) {
                              return T3ComposerMessage.RequestedStop()
                            }
                          }
                          return undefined
                        },
                        { preventDefault: true }
                      )
                  ),

                  // Inside composer footer: ultra-clean [Attach] + [Model & Effort] on left, [Mic] [Live Voice] [Send] on right
                  h.div.key("composer-footer").class("t3-composer-footer").children(
                    h.div.class("t3-composer-footer-left").children(
                      h.label
                        .class("t3-composer-attach-btn")
                        .attrs({
                          "data-disabled": submitting || atAttachmentLimit ? "true" : undefined,
                          title: atAttachmentLimit
                            ? "Attachment limit reached"
                            : "Attach images, documents, or code files",
                          "data-testid": "t3-attach-image-btn"
                        })
                        .children(
                          h.span.class("t3-composer-file-input").children("Attach image"),
                          Icon(h, { name: "paperclip", size: 15 }),
                          h.input
                            .class("t3-composer-file-input")
                            .attrs({
                              type: "file",
                              accept: COMPOSER_FILE_ACCEPT_ATTR,
                              multiple: "",
                              "aria-label": "Attach image",
                              "data-testid": "t3-attach-image-input"
                            })
                            .prop("disabled", submitting || atAttachmentLimit)
                            .value("")
                            .on("change", ({ files }) => T3ComposerMessage.ChoseFiles({ files }))
                        ),

                      // Unified Model & Effort trigger (spacious — never crowds or truncates)
                      h.button
                        .class("t3-composer-control")
                        .attrs({
                          type: "button",
                          "data-size": size,
                          "data-shrinkable": "true",
                          "data-popup-open": model.modelPickerOpen ? "true" : "false",
                          "aria-haspopup": "dialog",
                          "aria-expanded": model.modelPickerOpen ? "true" : "false",
                          "aria-label": `Model: ${activeModelOption.label}, effort: ${activeEffortMeta.label}`,
                          title: `${activeModelOption.provider} · ${activeModelOption.label}${activeModelOption.supportsEffort !== false ? ` · ${activeEffortMeta.label} effort` : ""}${activeModelOption.executionScope === "local_only" ? " · Local" : ""}`,
                          "data-testid": "t3-model-picker-trigger"
                        })
                        .on("click", () => T3ComposerMessage.ToggledModelPicker())
                        .children(
                          Icon(h, {
                            name: activeModelOption.providerIcon,
                            size: size === "xs" ? 13 : 14,
                            className: "shrink-0 opacity-80"
                          }),
                          h.span
                            .class("truncate max-w-52 text-primary/90")
                            .attrs({ "data-testid": "t3-model-picker-label" })
                            .children(modelTriggerLabel),
                          ENABLE_WEB_EXTENDED_WORKSPACE_UI &&
                          !isMultiModelMode &&
                          activeModelOption.supportsEffort !== false
                            ? h.span
                                .class("inline-flex shrink-0 items-center gap-1 text-tertiary")
                                .attrs({ "data-testid": "t3-model-picker-effort-badge" })
                                .children(
                                  renderEffortGlyph(h, activeEffortMeta.bars),
                                  h.span
                                    .class("t3-effort-trigger-text text-[11px]")
                                    .children(activeEffortMeta.label)
                                )
                            : null,
                          Icon(h, { name: "chevron-down", size: 11, className: "shrink-0 opacity-55" })
                        )
                    ),

                    // Unified Model & Effort Popover (opened via trigger button OR `/model` slash command)
                    model.modelPickerOpen
                      ? renderModelEffortPopover(h, {
                          visibleModels,
                          activeOption: activeModelOption,
                          activeEffort,
                          activeRuntimeMode: resolvedMode,
                          allowMultiModel,
                          selectedModels: model.selectedModels,
                          search: model.modelSearch,
                          highlightedIndex: model.highlightedModelIndex,
                          onSearch: (value) => T3ComposerMessage.UpdatedModelSearch({ value }),
                          onMoveHighlight: (delta, count) =>
                            T3ComposerMessage.MovedModelHighlight({ delta, count }),
                          onSelectModel: (opt) =>
                            T3ComposerMessage.SelectedModel({
                              id: opt.id,
                              ...(opt.providerAccountId !== undefined
                                ? { providerAccountId: opt.providerAccountId }
                                : {}),
                              ...(opt.harness !== undefined ? { harness: opt.harness } : {}),
                              ...(opt.runtimeId !== undefined ? { runtimeId: opt.runtimeId } : {}),
                              ...(opt.runtimeKind !== undefined
                                ? { runtimeKind: opt.runtimeKind }
                                : {}),
                              ...(opt.runtimeLabel !== undefined
                                ? { runtimeLabel: opt.runtimeLabel }
                                : {})
                            }),
                          onToggleMultiModel: (opt) =>
                            T3ComposerMessage.ToggledMultiModel({
                              target: optionToModelTarget(opt)
                            }),
                          onClearMultiModels: () => T3ComposerMessage.ClearedMultiModels(),
                          onSelectEffort: (effort) => T3ComposerMessage.SelectedEffort({ effort }),
                          onSelectRuntimeMode: (mode) =>
                            T3ComposerMessage.SelectedRuntimeMode({ mode }),
                          onClose: () => T3ComposerMessage.ClosedPopovers()
                        })
                      : null,

                    // Prompt Stash Drawer
                    model.stashOpen
                      ? renderComposerStashMenu(h, {
                          entries: model.stashEntries,
                          onRestore: (id) => T3ComposerMessage.RestoredStashEntry({ id }),
                          onDelete: (id) => T3ComposerMessage.DeletedStashEntry({ id }),
                          onClose: () => T3ComposerMessage.ClosedPopovers()
                        })
                      : null,

                    // Right: Stash badge (only when stashed entries exist) + Mic + Live Voice + Queue/Steer + Stop/Send
                    h.div.class("t3-composer-footer-right").children(
                      model.stashEntries.length > 0
                        ? h.button
                            .class("t3-composer-control")
                            .attrs({
                              type: "button",
                              "data-size": "xs",
                              "data-popup-open": model.stashOpen ? "true" : "false",
                              "aria-label": `Stashed prompts (${model.stashEntries.length})`,
                              title: `Stashed prompts (${model.stashEntries.length}) · ⌘S`,
                              "data-testid": "composer-stash-trigger"
                            })
                            .on("click", () => T3ComposerMessage.ToggledStashMenu())
                            .children(
                              Icon(h, { name: "bookmark", size: 13 }),
                              h.span(String(model.stashEntries.length))
                            )
                        : null,
                      ENABLE_WEB_EXTENDED_WORKSPACE_UI
                        ? h.button
                            .class("t3-composer-voice-btn")
                            .attrs({
                              type: "button",
                              "data-active": isDictating ? "true" : undefined,
                              "data-state": isDictating ? "dictating" : undefined,
                              "aria-pressed": isDictating ? "true" : "false",
                              "aria-label": isDictating ? "Stop voice dictation" : "Voice dictation",
                              title: isDictating ? "Stop dictation (⌥Space)" : "Voice dictation (⌥Space)",
                              "data-testid": "composer-mic-btn"
                            })
                            .on("click", () => T3ComposerMessage.ClickedDictation())
                            .children(Icon(h, { name: isDictating ? "mic-off" : "mic", size: 15 }))
                        : null,
                      ENABLE_WEB_EXTENDED_WORKSPACE_UI
                        ? h.button
                            .class("t3-composer-voice-btn")
                            .attrs({
                              type: "button",
                              "data-active": voiceDuplexActive ? "true" : undefined,
                              "data-state": voiceDuplexActive
                                ? voiceState === "speaking"
                                  ? "speaking"
                                  : "listening"
                                : undefined,
                              "aria-pressed": voiceDuplexActive ? "true" : "false",
                              "aria-label": voiceDuplexActive
                                ? "End Live Voice conversation"
                                : "Start Live Voice conversation",
                              title: voiceDuplexActive
                                ? "End Live Voice duplex (⌥⇧Space)"
                                : "Live Voice duplex (⌥⇧Space)",
                              "data-testid": "composer-live-voice-btn"
                            })
                            .on("click", () => T3ComposerMessage.ClickedLiveVoice())
                            .children(Icon(h, { name: "radio", size: 15 }))
                        : null,
                      // While running with a draft (and not editing a queued item): show both Queue and Steer
                      running && hasDraft && !isEditingQueued
                        ? h.div.class("flex items-center gap-1.5").children(
                            h.button
                              .class(
                                dispatchMode === "queue"
                                  ? "t3-composer-steer-btn"
                                  : "t3-composer-queue-btn"
                              )
                              .attrs({
                                type: "button",
                                "aria-label": "Queue",
                                title:
                                  dispatchMode === "queue"
                                    ? "Queue follow-up (Enter)"
                                    : "Queue follow-up (⌘Enter)",
                                "data-testid": "composer-queue",
                                "data-default": dispatchMode === "queue" ? "true" : "false"
                              })
                              .prop("disabled", submitting || isProcessing)
                              .on("click", () =>
                                T3ComposerMessage.RequestedSubmit({ overrideAction: "queue" })
                              )
                              .children(
                                Icon(h, { name: "corner-down-left", size: 12 }),
                                h.span("Queue")
                              ),
                            h.button
                              .class(
                                dispatchMode === "steer"
                                  ? "t3-composer-steer-btn"
                                  : "t3-composer-queue-btn"
                              )
                              .attrs({
                                type: "button",
                                "aria-label": "Steer",
                                title:
                                  dispatchMode === "steer"
                                    ? "Steer active turn immediately (Enter)"
                                    : "Steer active turn immediately (⌘Enter)",
                                "data-testid": "composer-steer",
                                "data-default": dispatchMode === "steer" ? "true" : "false"
                              })
                              .prop("disabled", submitting || isProcessing)
                              .on("click", () =>
                                T3ComposerMessage.RequestedSubmit({ overrideAction: "steer" })
                              )
                              .children(
                                Icon(h, { name: "arrow-up", size: 12 }),
                                h.span("Steer")
                              )
                          )
                        : null,
                      running
                        ? h.button
                            .class("t3-composer-send-btn")
                            .attrs({
                              type: "button",
                              "data-running": "true",
                              "aria-label": props.stopAriaLabel ?? "Stop run",
                              title: "Stop turn (Esc)",
                              "data-testid": props.stopTestId ?? "t3-stop-btn"
                            })
                            .on("click", () => T3ComposerMessage.RequestedStop())
                            .children(
                              h.span
                                .class("t3-composer-stop-square")
                                .attrs({ "aria-hidden": "true" })
                            )
                        : h.button
                            .class("t3-composer-send-btn")
                            .attrs({
                              type: "button",
                              "data-active": canSend ? "true" : "false",
                              "aria-label": props.sendAriaLabel ?? "Send message",
                              title: isEditingQueued
                                ? "Save queued edit (Enter)"
                                : `Send (${defaultRunningActionLabel} while running)`,
                              "data-testid": props.sendTestId ?? "t3-send-btn"
                            })
                            .prop("disabled", !canSend)
                            .on("click", () => T3ComposerMessage.RequestedSubmit({}))
                            .children(Icon(h, { name: "arrow-up", size: 15 }))
                    )
                  )
                )
              )
          ),

        // Quiet monochrome sub-bar outside and directly below the composer card:
        // Environment / Repo / Branch + Cloud↔Local Target on left, Permissions on right.
        h.div
          .class("t3-composer-subbar")
              .attrs({
                "data-slot": "composer-subbar",
                "data-testid": "t3-composer-subbar"
              })
              .children(
                // Cloud ↔ Local Target Handoff Popover anchored above the sub-bar
                props.allowTargetHandoff && model.handoffMenuOpen
                  ? h.div
                      .class("t3-composer-popover t3-handoff-popover")
                      .attrs({
                        role: "menu",
                        "aria-label": "Hand off execution target",
                        "data-testid": "t3-handoff-target-popover"
                      })
                      .children(
                        h.div.class("px-2.5 pb-1.5 pt-2 text-[11px] font-medium text-secondary").children(
                          "Move thread & git branch"
                        ),
                        h.button
                          .class("t3-composer-model-row")
                          .attrs({
                            type: "button",
                            role: "menuitemradio",
                            "aria-checked": props.executionTarget !== "desktop" ? "true" : "false",
                            "data-selected": props.executionTarget !== "desktop" ? "true" : "false",
                            "data-testid": "t3-handoff-option-cloud"
                          })
                          .on("click", () =>
                            T3ComposerMessage.PickedHandoffTarget({ target: "cloud" })
                          )
                          .children(
                            h.span.class("inline-flex min-w-0 flex-1 items-center gap-2").children(
                              Icon(h, { name: "cloud", size: 13, className: "shrink-0 opacity-75" }),
                              h.span.class("truncate font-medium").children("Cloud Sandbox")
                            ),
                            props.executionTarget !== "desktop"
                              ? Icon(h, { name: "check", size: 12 })
                              : null
                          ),
                        ...(onlineDesktopHosts.length > 0
                          ? onlineDesktopHosts.map((host) => {
                              const isCurrent =
                                props.executionTarget === "desktop" &&
                                props.desktopHostId === host.id
                              return h.button
                                .key(host.id)
                                .class("t3-composer-model-row")
                                .attrs({
                                  type: "button",
                                  role: "menuitemradio",
                                  "aria-checked": isCurrent ? "true" : "false",
                                  "data-selected": isCurrent ? "true" : "false",
                                  "data-testid": `t3-handoff-option-desktop-${host.id}`
                                })
                                .on("click", () =>
                                  T3ComposerMessage.PickedHandoffTarget({
                                    target: "desktop",
                                    desktopHostId: host.id
                                  })
                                )
                                .children(
                                  h.span.class("inline-flex min-w-0 flex-1 items-center gap-2").children(
                                    Icon(h, { name: "laptop", size: 13, className: "shrink-0 opacity-75" }),
                                    h.span.class("truncate font-medium").children(host.label)
                                  ),
                                  isCurrent ? Icon(h, { name: "check", size: 12 }) : null
                                )
                            })
                          : [
                              h.div
                                .class("px-2.5 py-2 text-[11px] text-tertiary")
                                .attrs({ "data-testid": "t3-handoff-no-desktop" })
                                .children("No desktop workstation online")
                            ])
                      )
                  : null,

                // Permissions + Dispatch Mode Popover anchored right above the sub-bar
                model.permissionsOpen
                  ? h.div
                      .class("t3-composer-popover t3-permissions-popover-right")
                      .attrs({
                        role: "menu",
                        "aria-label": "Permissions menu",
                        "data-testid": "t3-permissions-popover"
                      })
                      .children(
                        renderPermissionsSection(
                          h,
                          resolvedMode,
                          model.previewMode,
                          dispatchMode,
                          (mode) => T3ComposerMessage.SelectedRuntimeMode({ mode }),
                          (mode) => T3ComposerMessage.HoveredRuntimeMode({ mode }),
                          (mode) => T3ComposerMessage.SelectedDispatchMode({ mode })
                        )
                      )
                  : null,

                h.div.class("t3-composer-subbar-left").children(
                  h.button
                    .class("t3-composer-subbar-btn")
                    .attrs({
                      type: "button",
                      title: "Configure sandbox environment & repositories",
                      "data-testid": props.envTestId ?? "t3-context-env-btn"
                    })
                    .on("click", () => T3ComposerMessage.ClickedEnvironments())
                    .children(
                      Icon(h, {
                        name: "cloud",
                        size: 12,
                        className: "shrink-0 opacity-70"
                      }),
                      h.span
                        .class("truncate max-w-48")
                        .children(props.environmentLabel ?? "Local workspace"),
                      props.branchLabel
                        ? h.span
                            .class(
                              "t3-composer-branch inline-flex shrink-0 items-center gap-1 truncate font-mono text-[11px] text-tertiary"
                            )
                            .children(
                              Icon(h, { name: "git-branch", size: 11 }),
                              h.span(props.branchLabel)
                            )
                        : null
                    ),

                  props.allowTargetHandoff
                    ? h.span.class("t3-composer-subbar-dot").attrs({ "aria-hidden": "true" }).children("·")
                    : null,

                  props.allowTargetHandoff
                    ? h.button
                        .class("t3-composer-subbar-btn")
                        .attrs({
                          type: "button",
                          "data-popup-open": model.handoffMenuOpen ? "true" : "false",
                          "aria-haspopup": "menu",
                          "aria-expanded": model.handoffMenuOpen ? "true" : "false",
                          title: "Hand off thread between Cloud Sandbox and Desktop workstation",
                          "data-testid": "t3-handoff-target-trigger"
                        })
                        .on("click", () => T3ComposerMessage.ToggledHandoffMenu())
                        .children(
                          Icon(h, {
                            name: props.executionTarget === "desktop" ? "laptop" : "cloud",
                            size: 12,
                            className: "shrink-0 opacity-70"
                          }),
                          h.span.class("truncate max-w-36").children(activeTargetLabel),
                          Icon(h, { name: "chevron-down", size: 10, className: "shrink-0 opacity-55" })
                        )
                    : null
                ),

                h.div.class("t3-composer-subbar-right").children(
                  h.button
                    .class("t3-composer-subbar-btn")
                    .attrs({
                      type: "button",
                      "data-popup-open": model.permissionsOpen ? "true" : "false",
                      "aria-haspopup": "menu",
                      "aria-expanded": model.permissionsOpen ? "true" : "false",
                      title: "Permissions & running dispatch mode",
                      "data-testid": "t3-permissions-trigger"
                    })
                    .on("click", () => T3ComposerMessage.ToggledPermissions())
                    .children(
                      Icon(h, {
                        name: activeMode.icon,
                        size: 12,
                        className: "shrink-0 opacity-75"
                      }),
                      h.span.class("truncate").children(activeMode.label),
                      Icon(h, { name: "chevron-down", size: 10, className: "shrink-0 opacity-55" })
                    )
                )
              )
      )
  }
})
