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
  ColorFormat,
  NoirThemePresetId,
  NoirThemeScope,
  ThemeSeed,
} from "@openagentsinc/design-tokens";
import type {
  AgyModelFamily,
  RoutineOfferDirective,
  SecretRequestDirective,
} from "@openagentsinc/shared/app";

export type UiKitCategory = "primitives" | "agent" | "autopilot" | "chat";
export type UiKitPlatform = "dom" | "native";

export type UiKitComponentId =
  | "button"
  | "input"
  | "textarea"
  | "menu"
  | "dialog"
  | "tooltip"
  | "badge"
  | "checkbox"
  | "avatar"
  | "toast"
  | "theme-scope"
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
  | "chat-composer"
  | "diff-viewer";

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
  // Foundational StyleX DOM primitives
  {
    id: "button",
    name: "Button",
    category: "primitives",
    platforms: ["dom"],
    summary:
      "Nine-kind foundational button with 4 desktop/touch sizes, optical -2px icon padding trim, noInvisiblePadding, ButtonGroup, and IconButton.",
  },
  {
    id: "input",
    name: "Input",
    category: "primitives",
    platforms: ["dom"],
    summary:
      "Single-line Coder Noir input across 5 sizes with thinPixel hairline border, inset focus outline, and disabled ligatures.",
  },
  {
    id: "textarea",
    name: "Textarea",
    category: "primitives",
    platforms: ["dom"],
    summary:
      "Auto-growing multiline textarea with field-sizing: content, invisible grid sizer fallback, 3lh–30lh bounds, and disabled ligatures.",
  },
  {
    id: "menu",
    name: "Menu",
    category: "primitives",
    platforms: ["dom"],
    summary:
      "Dialog-aware floating Menu, Popover, and Select with monotonic ResizeObserver width stabilization, 500ms/5px open deadzone, and trigger lock.",
  },
  {
    id: "dialog",
    name: "Dialog",
    category: "primitives",
    platforms: ["dom"],
    summary:
      "Portal-mounted focus-trapped modal dialog with 3 padding tiers and DialogLayerContext elevation for nested menus and toasts.",
  },
  {
    id: "tooltip",
    name: "Tooltip",
    category: "primitives",
    platforms: ["dom"],
    summary:
      "Portal-mounted tooltip at noirZIndex.tooltip with 50ms-throttled dynamic safe-corridor hit geometry and 150ms grace timer.",
  },
  {
    id: "badge",
    name: "Badge",
    category: "primitives",
    platforms: ["dom"],
    summary:
      "Semantic status and neutral Badge with thinPixel alpha borders plus inline mention/file and filter Chip primitive.",
  },
  {
    id: "checkbox",
    name: "Checkbox",
    category: "primitives",
    platforms: ["dom"],
    summary:
      "14px/12px accessible checkbox supporting checked, unchecked, aria-checked=\"mixed\" indeterminate, and disabled states.",
  },
  {
    id: "avatar",
    name: "Avatar",
    category: "primitives",
    platforms: ["dom"],
    summary:
      "7-size user and agent avatar with touch diameter bump and 4-column optical initial kerning.",
  },
  {
    id: "toast",
    name: "Toast",
    category: "primitives",
    platforms: ["dom"],
    summary:
      "384px notification toast with 16px status icon, 24px negative-margin close button, and dialog-aware z-index elevation.",
  },
  {
    id: "theme-scope",
    name: "ThemeScope",
    category: "primitives",
    platforms: ["dom"],
    summary:
      "Zero-layout display: contents StyleX theme boundary for Coder Noir Dark/Dark-HC/Light/Light-HC presets, recursive sub-theme scopes, and custom CIE LCH seeds.",
  },
  // Core primitives
  {
    id: "switch",
    name: "Switch",
    category: "primitives",
    platforms: ["dom", "native"],
    summary:
      "Accessible monochrome kinetic boolean toggle with normal/small sizes, pointer-drag scrubbing, and hover/press knob stretch.",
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
  {
    id: "diff-viewer",
    name: "DiffViewer",
    category: "chat",
    platforms: ["dom"],
    summary:
      "Accessible StyleX unified & split diff viewer with opaque word-diff highlights, APCA-solved gutters, dual-guarded find matches, Blue/Yellow colorblind mode, and -45deg diagonal hatch overlay.",
  },
] as const;

// ---------------------------------------------------------------------------
// Primitive contracts (100% platform-neutral)
// ---------------------------------------------------------------------------

export type ButtonSize = "small" | "medium" | "normal" | "large";

export type ButtonKind =
  | "primary"
  | "secondary"
  | "ghost"
  | "borderless"
  | "muted"
  | "danger"
  | "danger-borderless"
  | "tab"
  | "circle";

export interface ButtonContractProps {
  readonly label?: string | undefined;
  readonly kind?: ButtonKind | undefined;
  readonly size?: ButtonSize | undefined;
  readonly touch?: boolean | undefined;
  readonly disabled?: boolean | undefined;
  readonly active?: boolean | undefined;
  readonly menuOpen?: boolean | undefined;
  readonly noInvisiblePadding?: boolean | undefined;
  readonly external?: boolean | undefined;
  readonly ariaLabel?: string | undefined;
  readonly ariaPressed?: boolean | undefined;
  readonly ariaExpanded?: boolean | undefined;
  readonly ariaHaspopup?: "menu" | "listbox" | "dialog" | "true" | "false" | undefined;
  readonly title?: string | undefined;
  readonly type?: "button" | "submit" | "reset" | undefined;
  readonly id?: string | undefined;
  readonly onPress?: (() => void) | undefined;
}

export interface IconButtonContractProps
  extends Omit<ButtonContractProps, "label" | "ariaLabel"> {
  readonly ariaLabel: string;
}

export interface ButtonGroupContractProps {
  readonly ariaLabel?: string | undefined;
}

export type InputSize = "small" | "medium" | "normal" | "large" | "xlarge";

export interface InputContractProps {
  readonly value?: string | undefined;
  readonly defaultValue?: string | undefined;
  readonly onChangeValue?: ((value: string) => void) | undefined;
  readonly placeholder?: string | undefined;
  readonly ariaLabel?: string | undefined;
  readonly size?: InputSize | undefined;
  readonly touch?: boolean | undefined;
  readonly monospace?: boolean | undefined;
  readonly disabled?: boolean | undefined;
  readonly readOnly?: boolean | undefined;
  readonly invalid?: boolean | undefined;
  readonly type?: "text" | "password" | "search" | "email" | "url" | "number" | "time" | undefined;
  readonly name?: string | undefined;
  readonly id?: string | undefined;
  readonly autoComplete?: string | undefined;
  readonly maxLength?: number | undefined;
}

export interface TextareaContractProps {
  readonly value?: string | undefined;
  readonly defaultValue?: string | undefined;
  readonly onChangeValue?: ((value: string) => void) | undefined;
  readonly placeholder?: string | undefined;
  readonly ariaLabel?: string | undefined;
  readonly autoGrow?: boolean | undefined;
  readonly monospace?: boolean | undefined;
  readonly disabled?: boolean | undefined;
  readonly readOnly?: boolean | undefined;
  readonly invalid?: boolean | undefined;
  readonly rows?: number | undefined;
  readonly maxLength?: number | undefined;
  readonly name?: string | undefined;
  readonly id?: string | undefined;
}

export interface MenuItemOption {
  readonly id: string;
  readonly label: string;
  readonly description?: string | undefined;
  readonly shortcut?: string | undefined;
  readonly disabled?: boolean | undefined;
  readonly danger?: boolean | undefined;
  readonly selected?: boolean | undefined;
  readonly separatorBefore?: boolean | undefined;
}

export interface MenuContractProps {
  readonly items: readonly MenuItemOption[];
  readonly triggerLabel?: string | undefined;
  readonly triggerKind?: ButtonKind | undefined;
  readonly triggerSize?: ButtonSize | undefined;
  readonly ariaLabel?: string | undefined;
  readonly open?: boolean | undefined;
  readonly defaultOpen?: boolean | undefined;
  readonly align?: "start" | "end" | undefined;
  readonly onOpenChange?: ((open: boolean) => void) | undefined;
  readonly onSelect?: ((id: string) => void) | undefined;
}

export interface PopoverContractProps {
  readonly triggerLabel?: string | undefined;
  readonly triggerKind?: ButtonKind | undefined;
  readonly triggerSize?: ButtonSize | undefined;
  readonly ariaLabel?: string | undefined;
  readonly open?: boolean | undefined;
  readonly defaultOpen?: boolean | undefined;
  readonly align?: "start" | "end" | undefined;
  readonly onOpenChange?: ((open: boolean) => void) | undefined;
}

export interface SelectOption<T extends string = string> {
  readonly value: T;
  readonly label: string;
  readonly description?: string | undefined;
  readonly disabled?: boolean | undefined;
}

export interface SelectContractProps<T extends string = string> {
  readonly options: readonly SelectOption<T>[];
  readonly value: T;
  readonly onChange?: ((value: T) => void) | undefined;
  readonly placeholder?: string | undefined;
  readonly ariaLabel?: string | undefined;
  readonly size?: ButtonSize | undefined;
  readonly disabled?: boolean | undefined;
  readonly defaultOpen?: boolean | undefined;
}

export type DialogPaddingTier = "standard" | "reduced" | "compact";

export interface DialogContractProps {
  readonly open: boolean;
  readonly title: string;
  readonly description?: string | undefined;
  readonly paddingTier?: DialogPaddingTier | undefined;
  readonly closeOnEscape?: boolean | undefined;
  readonly closeOnBackdropClick?: boolean | undefined;
  readonly closeAriaLabel?: string | undefined;
  readonly bodyText?: string | undefined;
  readonly onOpenChange?: ((open: boolean) => void) | undefined;
}

export type TooltipPlacement = "top" | "bottom" | "left" | "right";

export interface TooltipContractProps {
  readonly content: string;
  readonly triggerLabel?: string | undefined;
  readonly placement?: TooltipPlacement | undefined;
  readonly open?: boolean | undefined;
  readonly defaultOpen?: boolean | undefined;
  readonly disabled?: boolean | undefined;
  readonly interactive?: boolean | undefined;
  readonly id?: string | undefined;
}

export type BadgeTone =
  | "neutral"
  | "accent"
  | "success"
  | "warning"
  | "danger"
  | "info";

export type BadgeSize = "small" | "normal";

export interface BadgeContractProps {
  readonly label?: string | undefined;
  readonly tone?: BadgeTone | undefined;
  readonly size?: BadgeSize | undefined;
  readonly dot?: boolean | undefined;
  readonly title?: string | undefined;
  readonly dataStatus?: string | undefined;
}

export type ChipVariant = "inline" | "filter";

export interface ChipContractProps {
  readonly label: string;
  readonly detail?: string | undefined;
  readonly variant?: ChipVariant | undefined;
  readonly active?: boolean | undefined;
  readonly disabled?: boolean | undefined;
  readonly removable?: boolean | undefined;
  readonly removeAriaLabel?: string | undefined;
  readonly onPress?: (() => void) | undefined;
  readonly onRemove?: (() => void) | undefined;
}

export type CheckboxSize = "small" | "normal";

export interface CheckboxContractProps {
  readonly checked: boolean;
  readonly indeterminate?: boolean | undefined;
  readonly onCheckedChange?: ((checked: boolean) => void) | undefined;
  readonly label?: string | undefined;
  readonly description?: string | undefined;
  readonly ariaLabel?: string | undefined;
  readonly size?: CheckboxSize | undefined;
  readonly disabled?: boolean | undefined;
  readonly id?: string | undefined;
}

export type AvatarSize =
  | "micro"
  | "tiny"
  | "small"
  | "regular"
  | "large"
  | "xlarge"
  | "huge";

export type AvatarShape = "circle" | "rounded";
export type AvatarStatus = "online" | "busy" | "away" | "offline";

export interface AvatarContractProps {
  readonly name: string;
  readonly initials?: string | undefined;
  readonly src?: string | undefined;
  readonly alt?: string | undefined;
  readonly size?: AvatarSize | undefined;
  readonly touch?: boolean | undefined;
  readonly shape?: AvatarShape | undefined;
  readonly status?: AvatarStatus | undefined;
}

export type ToastTone = "neutral" | "info" | "success" | "warning" | "danger";

export interface ToastContractProps {
  readonly title: string;
  readonly description?: string | undefined;
  readonly tone?: ToastTone | undefined;
  readonly actionLabel?: string | undefined;
  readonly onAction?: (() => void) | undefined;
  readonly dismissible?: boolean | undefined;
  readonly closeAriaLabel?: string | undefined;
  readonly onClose?: (() => void) | undefined;
  readonly aboveDialog?: boolean | undefined;
}

export type SwitchSize = "normal" | "small";

export interface SwitchProps {
  readonly checked: boolean;
  readonly onCheckedChange?: ((checked: boolean) => void) | undefined;
  readonly ariaLabel: string;
  readonly size?: SwitchSize | undefined;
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
  readonly selected?: boolean | undefined;
  readonly focused?: boolean | undefined;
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
  readonly focusedId?: T | undefined;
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
  readonly workspaceCwd?: string | undefined;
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
  readonly onCreateBranch?: ((branch: string) => void) | undefined;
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
  readonly onConfigureAgent?: ((agentId: string) => void) | undefined;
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

export interface ThemeScopeContractProps {
  readonly preset?: NoirThemePresetId | undefined;
  readonly scope?: NoirThemeScope | undefined;
  readonly seed?: ThemeSeed | undefined;
  readonly format?: ColorFormat | "auto" | undefined;
  readonly testId?: string | undefined;
}

export type DiffViewMode = "unified" | "split";

export interface DiffViewerProps {
  readonly diff: string;
  readonly filePath?: string | undefined;
  readonly viewMode?: DiffViewMode | undefined;
  readonly defaultViewMode?: DiffViewMode | undefined;
  readonly onViewModeChange?: ((mode: DiffViewMode) => void) | undefined;
  readonly showViewModeToggle?: boolean | undefined;
  readonly showLineNumbers?: boolean | undefined;
  readonly inlineWordDiff?: boolean | undefined;
  readonly detectMovedLines?: boolean | undefined;
  readonly findQuery?: string | undefined;
  readonly activeMatchIndex?: number | undefined;
  readonly onMatchCountChange?: ((count: number) => void) | undefined;
  readonly colorblind?: boolean | undefined;
  readonly differentiateWithoutColor?: boolean | undefined;
  readonly fontSizePx?: number | undefined;
  readonly lineHeightPx?: number | undefined;
  readonly emptyMessage?: string | undefined;
  readonly ariaLabel?: string | undefined;
  readonly maxHeight?: string | undefined;
}
