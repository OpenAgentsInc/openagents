import { UiSchema } from "effect/ui"
import { Schema } from "effect"
import {
  AGENT_Q_ONLY_MODE,
  isCanonicalAgentQModelId
} from "@openagentsinc/shared/agent-q-routing.ts"
import { OpenAgentsModeSchema } from "@openagentsinc/shared/openagents-mode.ts"
import {
  AgentRuntimeHostScope,
  AgentRuntimeKind,
  AgentRuntimeStatus,
  type AgentRuntimeRecord
} from "@openagentsinc/shared/agent-runtimes.ts"
import {
  ComposerDispatchMode,
  ComposerExternalDelegate,
  ComposerMentionFile,
  ComposerMentionPr,
  ComposerMentionThread,
  ComposerSlashCommandName,
  ComposerTBenchTaskOption,
  PromptStashEntry,
  isComposerSlashCommandEnabled,
  type ComposerPopoverItem
} from "@openagentsinc/shared/composer.ts"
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
} from "@openagentsinc/shared/provider-accounts.ts"
import { ProviderHarnessSchema, type ProviderHarness } from "@openagentsinc/shared/provider-adapter.ts"
import {
  ContextChipRecord,
  FileAttachmentRef,
  ImageAttachment,
  QueuedTurnItem
} from "@openagentsinc/shared/wire.ts"
import { IconName } from "../../Icon.ts"
import { contextChipIconName } from "../ContextChip.ts"

export const OAEditorEngine = Schema.Literal("textarea")
export type OAEditorEngine = typeof OAEditorEngine.Type

export const OAVoiceState = Schema.Literals([
  "off",
  "dictating",
  "listening",
  "thinking",
  "speaking",
  "error"
])
export type OAVoiceState = typeof OAVoiceState.Type

export const OAControlSize = Schema.Literals(["sm", "xs"])
export type OAControlSize = typeof OAControlSize.Type

export const OARuntimeMode = Schema.Literals(["approval-required", "plan", "full-access"])
export type OARuntimeMode = typeof OARuntimeMode.Type

export const OAEffortLevel = Schema.Literals(["low", "medium", "high", "max"])
export type OAEffortLevel = typeof OAEffortLevel.Type

export const OAComposerRuntimeOptionSchema = Schema.Struct({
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
export type OAComposerRuntimeOption = typeof OAComposerRuntimeOptionSchema.Type

export const agentRuntimeToComposerOption = (
  rt: AgentRuntimeRecord
): OAComposerRuntimeOption => {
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

export const OAModelOptionSchema = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  /** Optional compact user-facing abbreviation shown when selected in the composer pill (e.g. `"PQ4A"`). */
  shortLabel: Schema.optional(Schema.String),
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
  desktopHostId: Schema.optional(Schema.String),
  disabled: Schema.optional(Schema.Boolean)
})
export type OAModelOption = typeof OAModelOptionSchema.Type

export const OASelectedModelTarget = Schema.Struct({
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
export type OASelectedModelTarget = typeof OASelectedModelTarget.Type

export const OAHandoffHostOption = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  platform: Schema.optional(Schema.String),
  online: Schema.Boolean
})
export type OAHandoffHostOption = typeof OAHandoffHostOption.Type

export const MAX_MULTI_MODEL_SELECTION = 6

export const modelTargetKey = (
  modelId: string,
  providerAccountId?: string | null | undefined,
  runtimeId?: string | null | undefined
): string =>
  runtimeId && runtimeId.length > 0
    ? `rt::${runtimeId}::${modelId}`
    : `${providerAccountId ?? ""}::${modelId}`

export const optionToModelTarget = (opt: OAModelOption): OASelectedModelTarget => ({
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

export const OA_DEFAULT_MODELS: ReadonlyArray<OAModelOption> =
  DEFAULT_PROVIDER_MODELS.openagents.map((m) => {
    const isAgentQ = isCanonicalAgentQModelId(m.id)
    return {
      id: m.id,
      label: m.label,
      provider: isAgentQ ? "OpenAgents" : "OpenAgents Managed",
      providerIcon: isAgentQ ? ("openagents" as const) : ("sparkles" as const),
      ...(isAgentQ ? { badge: "Default" } : {}),
      providerAccountId: MANAGED_PROVIDER_ACCOUNT_ID,
      providerKind: "openagents" as const,
      authKind: "managed_credits" as const,
      executionScope: "cloud_and_local" as const,
      status: "connected" as const,
      supportsEffort: m.supportsEffort,
      harness: "oa-worker" as const,
      ...(AGENT_Q_ONLY_MODE && !isAgentQ ? { disabled: true } : {})
    }
  })

const buildConnectedRuntimeOptions = (
  runtimes: ReadonlyArray<OAComposerRuntimeOption> | undefined,
  seenAccountIds: ReadonlySet<string>
): ReadonlyArray<OAModelOption> => {
  if (!runtimes || runtimes.length === 0) return []
  const out: Array<OAModelOption> = []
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
  runtimes?: ReadonlyArray<OAComposerRuntimeOption> | undefined
): ReadonlyArray<OAModelOption> => {
  const seenAccountIds = new Set<string>()
  const baseModels: Array<OAModelOption> = []

  if (!accounts || accounts.length === 0) {
    baseModels.push(...OA_DEFAULT_MODELS)
    seenAccountIds.add(MANAGED_PROVIDER_ACCOUNT_ID)
  } else {
    const out: Array<OAModelOption> = []
    let hasManaged = false

    const sorted = [...accounts].sort((a, b) => {
      const aManaged =
        a.provider === "openagents" || a.providerAccountId === MANAGED_PROVIDER_ACCOUNT_ID ? 0 : 1
      const bManaged =
        b.provider === "openagents" || b.providerAccountId === MANAGED_PROVIDER_ACCOUNT_ID ? 0 : 1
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
      if (
        acct.provider === "openagents" ||
        acct.providerAccountId === MANAGED_PROVIDER_ACCOUNT_ID
      ) {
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
          ...(acct.desktopHostLabel !== undefined
            ? { desktopHostLabel: acct.desktopHostLabel }
            : {}),
          ...(acct.hostOnline !== undefined ? { hostOnline: acct.hostOnline } : {}),
          status: acct.status,
          supportsEffort: m.supportsEffort,
          harness
        })
      }
    }

    if (!hasManaged) {
      baseModels.push(...OA_DEFAULT_MODELS, ...out)
    } else {
      baseModels.push(...(out.length > 0 ? out : OA_DEFAULT_MODELS))
    }
  }

  const runtimeOptions = buildConnectedRuntimeOptions(runtimes, seenAccountIds)
  const combined = runtimeOptions.length > 0 ? [...baseModels, ...runtimeOptions] : baseModels
  if (!AGENT_Q_ONLY_MODE) {
    return combined
  }
  const hasAgentQ = combined.some((opt) => isCanonicalAgentQModelId(opt.id))
  const withAgentQ = hasAgentQ ? combined : [OA_DEFAULT_MODELS[0]!, ...combined]
  return withAgentQ.map((opt) =>
    isCanonicalAgentQModelId(opt.id)
      ? { ...opt, disabled: false }
      : { ...opt, disabled: true, disabledReason: "Agent Q only" }
  )
}

export interface RuntimeModeMeta {
  readonly mode: OARuntimeMode
  readonly label: string
  readonly description: string
  readonly icon: IconName
}

export const RUNTIME_MODES: ReadonlyArray<RuntimeModeMeta> = [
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

export const EFFORT_LEVELS: ReadonlyArray<{
  readonly value: OAEffortLevel
  readonly label: string
  readonly bars: number
  readonly isDefault?: boolean
}> = [
  { value: "low", label: "Low", bars: 1, isDefault: true },
  { value: "medium", label: "Medium", bars: 2 },
  { value: "high", label: "High", bars: 3 },
  { value: "max", label: "Max", bars: 4 }
]

export const normalizeEffort = (raw: string | undefined): OAEffortLevel => {
  if (raw === "low" || raw === "medium" || raw === "high" || raw === "max") {
    return raw
  }
  return "low"
}

export const ComposerHistoryItemSchema = Schema.Struct({
  id: Schema.String,
  prompt: Schema.String,
  chips: Schema.Array(ContextChipRecord)
})

export const HistoryPositionSchema = Schema.Struct({
  entryId: Schema.String,
  recalled: Schema.String
})

export const SavedDraftSchema = Schema.Struct({
  prompt: Schema.String,
  chips: Schema.Array(ContextChipRecord),
  attachments: Schema.Array(ImageAttachment),
  fileAttachments: Schema.Array(FileAttachmentRef)
})

export const OAComposerToolOptionSchema = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  source: Schema.optional(Schema.String)
})
export type OAComposerToolOption = typeof OAComposerToolOptionSchema.Type

export const OAComposerProps = Schema.Struct({
  sessionId: Schema.optional(Schema.String),
  editorEngine: Schema.optional(OAEditorEngine),
  compactNotch: Schema.optional(Schema.Boolean),
  models: Schema.optional(Schema.Array(OAModelOptionSchema)),
  providerAccounts: Schema.optional(Schema.Array(ProviderAccountPublic)),
  providerAccountId: Schema.optional(Schema.NullOr(Schema.String)),
  runtimes: Schema.optional(Schema.Array(OAComposerRuntimeOptionSchema)),
  selectedRuntimeId: Schema.optional(Schema.NullOr(Schema.String)),
  model: Schema.optional(Schema.String),
  effort: Schema.optional(Schema.String),
  runtimeMode: Schema.optional(OARuntimeMode),
  openagentsMode: Schema.optional(OpenAgentsModeSchema),
  showModeSwitcher: Schema.optional(Schema.Boolean),
  showVoice: Schema.optional(Schema.Boolean),
  modeSwitchTestId: Schema.optional(Schema.String),
  dispatchMode: Schema.optional(ComposerDispatchMode),
  queuedTurns: Schema.optional(Schema.Array(QueuedTurnItem)),
  mentionFiles: Schema.optional(Schema.Array(ComposerMentionFile)),
  mentionPrs: Schema.optional(Schema.Array(ComposerMentionPr)),
  mentionThreads: Schema.optional(Schema.Array(ComposerMentionThread)),
  externalDelegates: Schema.optional(Schema.Array(ComposerExternalDelegate)),
  tbenchTasks: Schema.optional(Schema.Array(ComposerTBenchTaskOption)),
  promptHistory: Schema.optional(Schema.Array(ComposerHistoryItemSchema)),
  promptSuggestions: Schema.optional(Schema.Array(Schema.String)),
  initialStashEntries: Schema.optional(Schema.Array(PromptStashEntry)),
  /** The draft the composer mounts with. */
  initialPrompt: Schema.optional(Schema.String),
  /** Mounts with the `···` tray open. */
  initialMoreOpen: Schema.optional(Schema.Boolean),
  placeholder: Schema.optional(Schema.String),
  controlSize: Schema.optional(OAControlSize),
  showContextStrip: Schema.optional(Schema.Boolean),
  /** The host can't take a message now, for a reason it shows itself. Typing still works. */
  sendDisabled: Schema.optional(Schema.Boolean),
  /** Why attaching is off, in one line: the model takes text only. Unset when attaching works. */
  attachDisabledReason: Schema.optional(Schema.String),
  /** When true (e.g. Desktop), `+` attach offers both file attach and choosing a working folder. */
  allowFolderAttach: Schema.optional(Schema.Boolean),
  /** `false` when the host shows its own model picker beside the tray. Defaults to `true`. */
  showModelPicker: Schema.optional(Schema.Boolean),
  /** Renders the inline tool icon + enabled count (`v4` style) inside the composer bar. */
  showToolsPicker: Schema.optional(Schema.Boolean),
  tools: Schema.optional(Schema.Array(OAComposerToolOptionSchema)),
  enabledPluginIds: Schema.optional(Schema.Array(Schema.String)),
  bareModelMode: Schema.optional(Schema.Boolean),
  connectorsHref: Schema.optional(Schema.String),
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
  voiceState: Schema.optional(OAVoiceState),
  voiceDuplexActive: Schema.optional(Schema.Boolean),
  voiceLevel: Schema.optional(Schema.Number),
  voicePartial: Schema.optional(Schema.String),
  voiceError: Schema.optional(Schema.NullOr(Schema.String)),
  allowMultiModel: Schema.optional(Schema.Boolean),
  allowTargetHandoff: Schema.optional(Schema.Boolean),
  executionTarget: Schema.optional(Schema.Literals(["cloud", "desktop"])),
  desktopHostId: Schema.optional(Schema.NullOr(Schema.String)),
  desktopHosts: Schema.optional(Schema.Array(OAHandoffHostOption)),
  extendedWorkspaceUi: Schema.optional(Schema.Boolean),
  draftKey: Schema.optional(Schema.String),
  testId: Schema.optional(Schema.String)
})
export type OAComposerProps = typeof OAComposerProps.Type

export const OAComposerEvents = UiSchema.TaggedEnum({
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
    effort: OAEffortLevel,
    runtimeMode: OARuntimeMode,
    disabledToolIds: Schema.optional(Schema.Array(Schema.String))
  },
  SubmittedMultiModel: {
    prompt: Schema.String,
    attachments: Schema.Array(ImageAttachment),
    fileAttachments: Schema.optional(Schema.Array(FileAttachmentRef)),
    chips: Schema.optional(Schema.Array(ContextChipRecord)),
    effort: OAEffortLevel,
    runtimeMode: OARuntimeMode,
    targets: Schema.Array(OASelectedModelTarget)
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
  ChangedEffort: { effort: OAEffortLevel },
  ChangedRuntimeMode: { mode: OARuntimeMode },
  ChangedOpenAgentsMode: { mode: OpenAgentsModeSchema },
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
export type OAComposerEvents = typeof OAComposerEvents.Type

export const parseLeadingSlashCommand = (
  prompt: string,
  options?: {
    readonly enabledPluginIds?: ReadonlyArray<string> | undefined
    readonly bareModelMode?: boolean | undefined
  }
): { readonly command: ComposerSlashCommandName; readonly args: string } | null => {
  if (options?.bareModelMode === true) return null
  const m = /^\/(plan|compact|side|btw|clear|model|settings|tbench|tb|terminal-bench|docs)(?:\s+([\s\S]*))?$/i.exec(
    prompt.trim()
  )
  if (!m) return null
  const rawCmd = m[1]!.toLowerCase()
  const command: ComposerSlashCommandName =
    rawCmd === "tb" || rawCmd === "terminal-bench"
      ? "tbench"
      : (rawCmd as ComposerSlashCommandName)
  if (
    options?.enabledPluginIds !== undefined &&
    !isComposerSlashCommandEnabled(command, options.enabledPluginIds)
  ) {
    return null
  }
  return {
    command,
    args: (m[2] ?? "").trim()
  }
}

export const isModelOptionDisabled = (opt: OAModelOption): boolean =>
  opt.disabled === true ||
  opt.status === "needs_reauth" ||
  opt.status === "disconnected" ||
  opt.status === "error"

export const isCatalogTargetDisabled = (
  catalog: ReadonlyArray<OAModelOption>,
  id: string,
  providerAccountId?: string | null | undefined,
  runtimeId?: string | null | undefined
): boolean => {
  const matched = catalog.find(
    (m) =>
      m.id === id &&
      (runtimeId ? m.runtimeId === runtimeId : !m.runtimeId) &&
      (!providerAccountId || m.providerAccountId === providerAccountId)
  )
  return matched !== undefined && isModelOptionDisabled(matched)
}

export const resolveModelsCatalog = (props: OAComposerProps): ReadonlyArray<OAModelOption> => {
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
  return OA_DEFAULT_MODELS
}

export const findActiveModelOption = (
  catalog: ReadonlyArray<OAModelOption>,
  modelId: string,
  providerAccountId: string | null | undefined,
  runtimeId?: string | null | undefined
): OAModelOption => {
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
  const byId =
    catalog.find((m) => m.id === modelId && !m.runtimeId) ??
    catalog.find((m) => m.id === modelId)
  if (byId) return byId
  const short = formatShortModelName(modelId).toLowerCase()
  const byShort = catalog.find(
    (m) =>
      formatShortModelName(m.id).toLowerCase() === short &&
      (!providerAccountId || m.providerAccountId === providerAccountId)
  )
  if (byShort) return byShort
  return catalog.find((m) => !isModelOptionDisabled(m)) ?? catalog[0] ?? OA_DEFAULT_MODELS[0]!
}

export const filterModelCatalog = (
  catalog: ReadonlyArray<OAModelOption>,
  rawQuery: string
): ReadonlyArray<OAModelOption> => {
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

export interface ModelPickerGroup {
  readonly key: string
  readonly label: string
  readonly icon: IconName
  readonly badge?: string | undefined
  readonly items: ReadonlyArray<{ readonly option: OAModelOption; readonly flatIndex: number }>
}

export const groupFilteredModels = (
  items: ReadonlyArray<OAModelOption>
): ReadonlyArray<ModelPickerGroup> => {
  const groups: Array<{
    readonly key: string
    readonly label: string
    readonly icon: IconName
    readonly badge?: string | undefined
    readonly items: Array<{ readonly option: OAModelOption; readonly flatIndex: number }>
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

export const popoverItemIcon = (item: ComposerPopoverItem): IconName => {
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
    case "delegate":
      return "bot"
    case "tbench-task":
      return "terminal"
    case "tbench-subcommand":
      return contextChipIconName("slash")
  }
}
