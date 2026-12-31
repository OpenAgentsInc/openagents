import type {
  AcpAgentDescriptor,
  AgentPersonaRecord,
  AgyEffortLevel,
  AgyPlanStep,
  AgyPromptAttachment,
  AgyQuestionAnswer,
  AgyQuestionRequest,
  AgyToolCallInfo,
  AutopilotAuditEntry,
  AutopilotAuditStatus,
  DesktopBridgeApi,
  MemoryCategory,
  MemoryRecord,
  MemoryScope,
  RoutineExecutionTarget,
  RoutineRecord,
  RoutineRunRecord,
  RoutineRunStatus,
  WorkspaceEnvMode,
  WorkspaceGitInfo,
} from "@openagentsinc/app-contracts";
import type {
  AgyModelFamily,
  RoutineOfferDirective,
  SecretRequestDirective,
} from "@openagentsinc/shared/app";

export type UiKitCategory = "primitives" | "agent" | "autopilot" | "chat";
export type UiKitPlatform = "dom" | "native";

export type UiKitComponentId =
  | "switch"
  | "hairline-row"
  | "section-header"
  | "empty-state"
  | "filter-tabs"
  | "search-input"
  | "error-boundary"
  | "secret-request-card"
  | "offer-routine-card"
  | "memory-panel"
  | "routines-panel"
  | "personas-panel"
  | "audit-log-panel"
  | "chat-markdown"
  | "timeline-messages"
  | "composer-context-strip"
  | "composer-model-effort-picker"
  | "chat-composer";

export interface UiKitRegistryEntry {
  readonly id: UiKitComponentId;
  readonly name: string;
  readonly category: UiKitCategory;
  readonly platforms: readonly UiKitPlatform[];
  readonly summary: string;
}

/**
 * Canonical cross-platform catalog of every `@openagentsinc/ui-kit` component.
 * Verified by `scripts/verify-ui-kit.mjs` against `src/dom/index.ts`,
 * `src/fixtures/index.ts`, and `apps/storybook` stories.
 */
export const UI_KIT_REGISTRY: readonly UiKitRegistryEntry[] = [
  // Core primitives
  {
    id: "switch",
    name: "Switch",
    category: "primitives",
    platforms: ["dom", "native"],
    summary: "Accessible monochrome boolean toggle with role=\"switch\" semantics.",
  },
  {
    id: "hairline-row",
    name: "HairlineRow",
    category: "primitives",
    platforms: ["dom", "native"],
    summary: "Flat hairline list row supporting up to two lines of copy and a trailing control.",
  },
  {
    id: "section-header",
    name: "SectionHeader",
    category: "primitives",
    platforms: ["dom", "native"],
    summary: "Panel header with title, optional muted count, and a single primary or text action.",
  },
  {
    id: "empty-state",
    name: "EmptyState",
    category: "primitives",
    platforms: ["dom", "native"],
    summary: "Restrained empty placeholder with optional hint and recovery action.",
  },
  {
    id: "filter-tabs",
    name: "FilterTabs",
    category: "primitives",
    platforms: ["dom", "native"],
    summary: "Horizontal tablist filter strip with selected state styling.",
  },
  {
    id: "search-input",
    name: "SearchInput",
    category: "primitives",
    platforms: ["dom", "native"],
    summary: "Monochrome search field with inline clear button.",
  },
  {
    id: "error-boundary",
    name: "ErrorBoundary",
    category: "primitives",
    platforms: ["dom", "native"],
    summary: "Secret-redacting crash recovery boundary with resetKeys and retry action.",
  },
  // Agent inline cards
  {
    id: "secret-request-card",
    name: "SecretRequestCard",
    category: "agent",
    platforms: ["dom", "native"],
    summary: "Zero-transcript masked credential capture card backed by OS Keychain.",
  },
  {
    id: "offer-routine-card",
    name: "OfferRoutineCard",
    category: "agent",
    platforms: ["dom", "native"],
    summary: "Inline one-tap routine offer card with schedule and optional local check indicator.",
  },
  // Autopilot settings panels
  {
    id: "memory-panel",
    name: "MemoryPanel",
    category: "autopilot",
    platforms: ["dom", "native"],
    summary: "Searchable, category-filtered Autopilot memory manager with inline edit and secret guard.",
  },
  {
    id: "routines-panel",
    name: "RoutinesPanel",
    category: "autopilot",
    platforms: ["dom", "native"],
    summary: "Scheduled routines list with run history, preset catalog, and live run triggers.",
  },
  {
    id: "personas-panel",
    name: "PersonasPanel",
    category: "autopilot",
    platforms: ["dom", "native"],
    summary: "Custom Autopilot persona manager with default indicator and secret guard.",
  },
  {
    id: "audit-log-panel",
    name: "AuditLogPanel",
    category: "autopilot",
    platforms: ["dom", "native"],
    summary: "Chronological Autopilot activity log with status filtering and refresh control.",
  },
  // Core Chat components
  {
    id: "chat-markdown",
    name: "ChatMarkdown",
    category: "chat",
    platforms: ["dom"],
    summary:
      "Streaming Coder Noir Markdown renderer with syntax highlighting, incomplete-table buffering, 11-class secret masking, file links, and thinking variant.",
  },
  {
    id: "timeline-messages",
    name: "TimelineMessages",
    category: "chat",
    platforms: ["dom"],
    summary:
      "Full chat timeline with user bubbles, chronologically interleaved work/prose parts, todo progress, ask-question cards, interrupted resume banners, and mid-turn errors.",
  },
  {
    id: "composer-context-strip",
    name: "ComposerContextStrip",
    category: "chat",
    platforms: ["dom", "native"],
    summary:
      "Composer attachment chips, active workspace context badges, and queued follow-up prompts with edit/remove/send-now controls.",
  },
  {
    id: "composer-model-effort-picker",
    name: "ComposerModelEffortPicker",
    category: "chat",
    platforms: ["dom"],
    summary:
      "Compact Coder Noir agent, model, and thinking-effort popover selector with clean spacing.",
  },
  {
    id: "chat-composer",
    name: "ChatComposer",
    category: "chat",
    platforms: ["dom"],
    summary:
      "Double-framed Coder Noir chat input card with auto-growing textarea, send/stop/queue controls, attachments, slash & file mention popovers, and drag-and-drop highlight.",
  },
] as const;

// ---------------------------------------------------------------------------
// Primitive contracts (100% platform-neutral)
// ---------------------------------------------------------------------------

export interface SwitchProps {
  readonly checked: boolean;
  readonly onCheckedChange?: ((checked: boolean) => void) | undefined;
  readonly ariaLabel: string;
  readonly disabled?: boolean | undefined;
  readonly id?: string | undefined;
}

export interface HairlineRowContractProps {
  readonly title: string;
  readonly subtitle?: string | undefined;
  readonly meta?: string | undefined;
  readonly badge?: string | undefined;
  readonly onPress?: (() => void) | undefined;
  readonly ariaExpanded?: boolean | undefined;
  readonly disabled?: boolean | undefined;
}

export interface SectionHeaderProps {
  readonly title: string;
  readonly count?: number | undefined;
  readonly actionLabel?: string | undefined;
  readonly onAction?: (() => void) | undefined;
  readonly actionDisabled?: boolean | undefined;
  readonly actionVariant?: "primary" | "text" | undefined;
  readonly showAction?: boolean | undefined;
}

export interface EmptyStateProps {
  readonly title: string;
  readonly hint?: string | undefined;
  readonly actionLabel?: string | undefined;
  readonly onAction?: (() => void) | undefined;
  readonly layout?: "stacked" | "inline" | undefined;
}

export interface FilterTabOption<T extends string = string> {
  readonly id: T;
  readonly label: string;
}

export interface FilterTabsProps<T extends string = string> {
  readonly tabs: readonly FilterTabOption<T>[];
  readonly activeId: T;
  readonly onSelect?: ((id: T) => void) | undefined;
  readonly ariaLabel: string;
}

export interface SearchInputProps {
  readonly value: string;
  readonly onChange?: ((value: string) => void) | undefined;
  readonly placeholder?: string | undefined;
  readonly ariaLabel: string;
  readonly clearAriaLabel?: string | undefined;
  readonly disabled?: boolean | undefined;
}

export type ErrorBoundaryVariant = "full" | "sidebar" | "panel" | "modal";

export interface ErrorBoundaryFallbackContext {
  readonly scope: string;
  readonly error: Error;
  readonly formattedError: string;
  readonly reset: () => void;
  readonly goHome?: (() => void) | undefined;
}

export interface ErrorBoundaryContractProps {
  readonly scope: string;
  readonly variant?: ErrorBoundaryVariant | undefined;
  readonly resetKeys?: readonly unknown[] | undefined;
  readonly showReload?: boolean | undefined;
  readonly resetLabel?: string | undefined;
  readonly goHomeLabel?: string | undefined;
  readonly onReset?: (() => void) | undefined;
  readonly onGoHome?: (() => void) | undefined;
}

// ---------------------------------------------------------------------------
// Agent & Autopilot domain contracts
// ---------------------------------------------------------------------------

export type SecretStoreWriter = Pick<DesktopBridgeApi, "setSecureItem">;

export interface NativeSecretStoreWriter {
  readonly setSecureItem?: ((key: string, value: string) => void | boolean) | undefined;
}

export type SaveSecretResult =
  | {
      readonly ok: true;
      readonly key: string;
      readonly storageKey: string;
      readonly notice: string;
    }
  | {
      readonly ok: false;
      readonly error: string;
    };

export interface SecretRequestCardProps {
  readonly directive: SecretRequestDirective;
  readonly onProvided?: ((key: string) => void) | undefined;
  readonly desktopApi?: SecretStoreWriter | null | undefined;
  readonly writer?: NativeSecretStoreWriter | null | undefined;
  readonly initialSaved?: boolean | undefined;
  readonly initialError?: string | undefined;
}

export type RoutineUpsertWriter = Pick<DesktopBridgeApi, "upsertRoutine">;

export type EnableRoutineOfferResult =
  | {
      readonly ok: true;
      readonly routine: RoutineRecord;
    }
  | {
      readonly ok: false;
      readonly error: string;
    };

export interface OfferRoutineCardProps {
  readonly offer: RoutineOfferDirective;
  readonly onEnableRoutine?:
    | ((routine: RoutineRecord) => Promise<RoutineRecord | void> | RoutineRecord | void)
    | undefined;
  readonly onEnabled?: ((routine: RoutineRecord) => void) | undefined;
  readonly onDismiss?: (() => void) | undefined;
  readonly desktopApi?: RoutineUpsertWriter | null | undefined;
  readonly initialStatus?: "idle" | "saving" | "enabled" | undefined;
  readonly initialError?: string | undefined;
}

export type MemoryCategoryFilter = "all" | MemoryCategory;

export interface NewMemoryFormInput {
  readonly category: MemoryCategory;
  readonly text: string;
  readonly scope?: MemoryScope | undefined;
}

export type NewMemoryValidationResult =
  | {
      readonly ok: true;
      readonly value: {
        readonly category: MemoryCategory;
        readonly text: string;
        readonly scope: MemoryScope;
      };
    }
  | { readonly ok: false; readonly error: string };

export interface MemoryPanelProps {
  readonly desktopApi?: DesktopBridgeApi | undefined;
  readonly initialItems?: readonly MemoryRecord[] | undefined;
  readonly initialCategoryFilter?: MemoryCategoryFilter | undefined;
  readonly initialSearchQuery?: string | undefined;
}

export type DisplayRoutineStatus = RoutineRunStatus | "completed" | "running";

export interface FormattedRoutineStatus {
  readonly label: string;
  readonly tone: "ok" | "muted" | "error" | "active" | "warn";
}

export type RoutineTargetKind = RoutineExecutionTarget["kind"];

export interface NewRoutineFormInput {
  readonly title: string;
  readonly cronExpression: string;
  readonly prompt: string;
  readonly gateCommand?: string | undefined;
  readonly targetKind: RoutineTargetKind;
  readonly timezone?: string | undefined;
}

export type NewRoutineValidationResult =
  | {
      readonly ok: true;
      readonly value: {
        readonly title: string;
        readonly cronExpression: string;
        readonly prompt: string;
        readonly gateCommand?: string | undefined;
        readonly target: RoutineExecutionTarget;
        readonly timezone: string;
      };
    }
  | { readonly ok: false; readonly error: string };

export interface RoutinesPanelProps {
  readonly desktopApi?: DesktopBridgeApi | undefined;
  readonly initialRoutines?: readonly RoutineRecord[] | undefined;
  readonly initialRunsByRoutine?: Readonly<Record<string, readonly RoutineRunRecord[]>> | undefined;
  readonly initialExpandedId?: string | null | undefined;
}

export interface NewPersonaFormInput {
  readonly name: string;
  readonly role: string;
  readonly instructions: string;
  readonly pinned?: boolean | undefined;
}

export type NewPersonaValidationResult =
  | {
      readonly ok: true;
      readonly value: {
        readonly name: string;
        readonly role: string;
        readonly instructions: string;
        readonly pinned: boolean;
      };
    }
  | { readonly ok: false; readonly error: string };

export interface PersonasPanelProps {
  readonly desktopApi?: DesktopBridgeApi | undefined;
  readonly initialItems?: readonly AgentPersonaRecord[] | undefined;
}

export type AuditStatusFilter = "all" | AutopilotAuditStatus;

export interface AuditLogPanelProps {
  readonly desktopApi?: DesktopBridgeApi | undefined;
  readonly initialEntries?: readonly AutopilotAuditEntry[] | undefined;
  readonly statusFilter?: AuditStatusFilter | undefined;
  readonly limit?: number | undefined;
}

// ---------------------------------------------------------------------------
// Core Chat contracts (platform-neutral)
// ---------------------------------------------------------------------------

export interface ChatFileLinkTarget {
  readonly path: string;
  readonly line?: number | undefined;
  readonly endLine?: number | undefined;
}

export type ChatMarkdownVariant = "default" | "thinking";

export interface ChatMarkdownProps {
  readonly text: string;
  readonly streaming?: boolean | undefined;
  readonly smooth?: boolean | undefined;
  readonly variant?: ChatMarkdownVariant | undefined;
  readonly onOpenFile?: ((target: ChatFileLinkTarget) => void) | undefined;
  readonly onOpenFileLink?: ((target: ChatFileLinkTarget) => void) | undefined;
  readonly onSecretProvided?: ((key: string) => void) | undefined;
  readonly onRoutineEnabled?: ((routine: RoutineRecord) => void) | undefined;
  readonly onStreamReveal?: (() => void) | undefined;
}

export type TimelineMessagePart =
  | {
      readonly kind: "work";
      readonly id: string;
      readonly startedAt?: number | undefined;
      readonly completedAt?: number | undefined;
      readonly thought?: string | undefined;
      readonly toolCalls: readonly AgyToolCallInfo[];
    }
  | {
      readonly kind: "text";
      readonly id: string;
      readonly text: string;
    };

export interface TimelineMessage {
  readonly id: string;
  readonly role: "assistant" | "user";
  readonly text: string;
  readonly runId?: string | undefined;
  readonly streaming?: boolean | undefined;
  readonly startedAt?: number | undefined;
  readonly activity?: string | undefined;
  readonly focus?: string | undefined;
  readonly thought?: string | undefined;
  readonly toolCalls?: readonly AgyToolCallInfo[] | undefined;
  readonly parts?: readonly TimelineMessagePart[] | undefined;
  readonly planSteps?: readonly AgyPlanStep[] | undefined;
  readonly pendingQuestion?: AgyQuestionRequest | undefined;
  readonly attachments?: readonly AgyPromptAttachment[] | undefined;
  readonly error?: boolean | undefined;
  readonly errorMessage?: string | undefined;
  readonly interrupted?: boolean | undefined;
  readonly interruptedReason?: string | undefined;
  readonly interruptedLastStep?: string | undefined;
  readonly interruptedAutoResumed?: boolean | undefined;
  readonly durationSeconds?: number | undefined;
  readonly modelLabel?: string | undefined;
}

export interface TimelineMessagesProps {
  readonly messages: readonly TimelineMessage[];
  readonly conversationId?: string | undefined;
  readonly highlightedMessageId?: string | null | undefined;
  readonly emptyTitle?: string | undefined;
  readonly emptySubtitle?: string | undefined;
  readonly activeRunId?: string | null | undefined;
  readonly onAnswerQuestion?: ((answer: AgyQuestionAnswer) => void) | undefined;
  readonly onRetryMessage?: ((message: TimelineMessage, index: number) => void) | undefined;
  readonly onResumeInterrupted?: ((message: TimelineMessage) => void) | undefined;
  readonly onDeleteMessage?: ((message: TimelineMessage) => void) | undefined;
  readonly onStreamReveal?: (() => void) | undefined;
  readonly onOpenFile?: ((target: ChatFileLinkTarget) => void) | undefined;
  readonly onSecretProvided?: ((key: string) => void) | undefined;
  readonly onRoutineEnabled?: ((routine: RoutineRecord) => void) | undefined;
}

export interface QueuedPromptEntry {
  readonly id: string;
  readonly text: string;
  readonly attachments?: readonly AgyPromptAttachment[] | undefined;
}

export interface ComposerContextChip {
  readonly id: string;
  readonly label: string;
  readonly detail?: string | undefined;
  readonly kind?: "workspace" | "branch" | "file" | "mode" | undefined;
  readonly removable?: boolean | undefined;
}

export interface ComposerContextStripProps {
  readonly attachments?: readonly AgyPromptAttachment[] | undefined;
  readonly contextChips?: readonly ComposerContextChip[] | undefined;
  readonly queuedPrompts?: readonly QueuedPromptEntry[] | undefined;
  readonly onRemoveAttachment?: ((id: string) => void) | undefined;
  readonly onRemoveContextChip?: ((id: string) => void) | undefined;
  readonly onEditQueued?: ((entry: QueuedPromptEntry) => void) | undefined;
  readonly onRemoveQueued?: ((id: string) => void) | undefined;
  readonly onSendQueuedNow?: ((entry: QueuedPromptEntry) => void) | undefined;
}

export interface ProjectEntry {
  readonly id: string;
  readonly cwd: string;
  readonly name: string;
  readonly pinned?: boolean | undefined;
}

export interface HeaderProjectPickerProps {
  readonly projects: readonly ProjectEntry[];
  readonly projectName: string;
  readonly activeCwd: string;
  readonly worktreePath: string | null;
  readonly isWorktree?: boolean | undefined;
  readonly envLocked: boolean;
  readonly onSelectProjectCwd: (cwd: string) => void;
  readonly onBrowseFolder: () => void;
  readonly onCopyPath: (path: string) => void;
}

export interface HeaderWorkspaceControlsProps {
  readonly worktreePath: string | null;
  readonly envMode: WorkspaceEnvMode;
  readonly envLocked: boolean;
  readonly gitInfo: WorkspaceGitInfo | null;
  readonly selectedBaseBranch: string | null;
  readonly branchBusy?: boolean | undefined;
  readonly onChangeEnvMode: (mode: WorkspaceEnvMode) => void;
  readonly onSelectBranch: (branch: string) => void;
}

export interface ComposerModelEffortPickerProps {
  readonly agents: readonly AcpAgentDescriptor[];
  readonly selectedAgentId: string;
  readonly agentLocked?: boolean | undefined;
  readonly families: readonly AgyModelFamily[];
  readonly selectedFamilyId: string;
  readonly selectedEffort: AgyEffortLevel;
  readonly supportsEffort: boolean;
  readonly disabled?: boolean | undefined;
  readonly defaultOpen?: boolean | undefined;
  readonly onSelectAgent: (agentId: string) => void;
  readonly onSelectModel: (familyId: string, nextEffort: AgyEffortLevel) => void;
  readonly onSelectEffort: (effort: AgyEffortLevel) => void;
}

export interface ComposerSlashCommand {
  readonly command: string;
  readonly description: string;
}

export interface ChatComposerContractProps {
  readonly value: string;
  readonly onChange?: ((value: string) => void) | undefined;
  readonly onSubmit?: (() => void) | undefined;
  readonly onStop?: (() => void) | undefined;
  readonly onQueueSubmit?: (() => void) | undefined;
  readonly placeholder?: string | undefined;
  readonly ariaLabel?: string | undefined;
  readonly disabled?: boolean | undefined;
  readonly autoFocus?: boolean | undefined;
  readonly streaming?: boolean | undefined;
  readonly autopilotMode?: boolean | undefined;
  readonly attachments?: readonly AgyPromptAttachment[] | undefined;
  readonly onRemoveAttachment?: ((id: string) => void) | undefined;
  readonly onAttachFiles?: (() => void) | undefined;
  readonly contextChips?: readonly ComposerContextChip[] | undefined;
  readonly onRemoveContextChip?: ((id: string) => void) | undefined;
  readonly queuedPrompts?: readonly QueuedPromptEntry[] | undefined;
  readonly onEditQueued?: ((entry: QueuedPromptEntry) => void) | undefined;
  readonly onRemoveQueued?: ((id: string) => void) | undefined;
  readonly onSendQueuedNow?: ((entry: QueuedPromptEntry) => void) | undefined;
  readonly errorBanner?: string | null | undefined;
  readonly slashCommands?: readonly ComposerSlashCommand[] | undefined;
  readonly activeSlashIndex?: number | undefined;
  readonly onSelectSlashCommand?: ((command: string) => void) | undefined;
  readonly fileMentions?: readonly string[] | undefined;
  readonly activeMentionIndex?: number | undefined;
  readonly onSelectFileMention?: ((file: string) => void) | undefined;
  readonly modelPickerProps?: ComposerModelEffortPickerProps | undefined;
  readonly envMode?: WorkspaceEnvMode | undefined;
  readonly showEnvToggle?: boolean | undefined;
  readonly onChangeEnvMode?: ((mode: "local" | "cloud") => void) | undefined;
  readonly dragOver?: boolean | undefined;
}
