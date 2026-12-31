import type {
  AgentPersonaRecord,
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
} from "@openagentsinc/app-contracts";
import type {
  RoutineOfferDirective,
  SecretRequestDirective,
} from "@openagentsinc/shared/app";

export type UiKitCategory = "primitives" | "agent" | "autopilot";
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
  | "audit-log-panel";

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
    platforms: ["dom"],
    summary: "Searchable, category-filtered Autopilot memory manager with inline edit and secret guard.",
  },
  {
    id: "routines-panel",
    name: "RoutinesPanel",
    category: "autopilot",
    platforms: ["dom"],
    summary: "Scheduled routines list with run history, preset catalog, and live run triggers.",
  },
  {
    id: "personas-panel",
    name: "PersonasPanel",
    category: "autopilot",
    platforms: ["dom"],
    summary: "Custom Autopilot persona manager with default indicator and secret guard.",
  },
  {
    id: "audit-log-panel",
    name: "AuditLogPanel",
    category: "autopilot",
    platforms: ["dom"],
    summary: "Chronological Autopilot activity log with status filtering and refresh control.",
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
}

export interface ErrorBoundaryContractProps {
  readonly scope: string;
  readonly variant?: ErrorBoundaryVariant | undefined;
  readonly resetKeys?: readonly unknown[] | undefined;
  readonly showReload?: boolean | undefined;
  readonly resetLabel?: string | undefined;
  readonly onReset?: (() => void) | undefined;
}

// ---------------------------------------------------------------------------
// Agent & Autopilot domain contracts
// ---------------------------------------------------------------------------

export type SecretStoreWriter = Pick<DesktopBridgeApi, "setSecureItem">;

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
