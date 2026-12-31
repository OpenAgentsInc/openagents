import type {
  AgentPersonaRecord,
  AutopilotAuditEntry,
  MemoryRecord,
  RoutineRecord,
  RoutineRunRecord,
} from "@openagentsinc/app-contracts";
import type {
  AuditLogPanelProps,
  EmptyStateProps,
  ErrorBoundaryContractProps,
  FilterTabsProps,
  HairlineRowContractProps,
  MemoryPanelProps,
  OfferRoutineCardProps,
  PersonasPanelProps,
  RoutinesPanelProps,
  SearchInputProps,
  SecretRequestCardProps,
  SectionHeaderProps,
  SwitchProps,
  UiKitComponentId,
} from "../contracts/index.ts";
import { MEMORY_FILTER_TABS } from "../models/memoryPanelLogic.ts";

/** Fixed deterministic anchor for reproducible Storybook & Mobile Nitro fixtures. */
export const UI_KIT_FIXTURE_NOW_MS = Date.UTC(2026, 11, 31, 12, 0, 0);

const SAMPLE_MEMORIES: readonly MemoryRecord[] = [
  {
    id: "mem-pref-1",
    text: "Keep morning briefs under six concise bullets and lead with review-requested PRs.",
    category: "preference",
    scope: "global",
    source: "desktop-settings",
    updatedAt: UI_KIT_FIXTURE_NOW_MS - 12 * 60_000,
  },
  {
    id: "mem-proj-1",
    text: "Desktop stores thread snapshots in local WAL SQLite and syncs deltas over loopback.",
    category: "project",
    scope: "project:openagents",
    source: "desktop-settings",
    updatedAt: UI_KIT_FIXTURE_NOW_MS - 2 * 60 * 60_000,
  },
  {
    id: "mem-work-1",
    text: "Flag flaky release checks before weekly TestFlight archive builds.",
    category: "work",
    scope: "agent:autopilot",
    source: "desktop-settings",
    updatedAt: UI_KIT_FIXTURE_NOW_MS - 26 * 60 * 60_000,
  },
  {
    id: "mem-fact-1",
    text: "Primary timezone is America/Chicago with quiet hours from 22:00 to 07:00.",
    category: "fact",
    scope: "global",
    source: "desktop-settings",
    updatedAt: UI_KIT_FIXTURE_NOW_MS - 3 * 24 * 60 * 60_000,
  },
];

const LONG_MEMORIES: readonly MemoryRecord[] = [
  {
    id: "mem-long-1",
    text:
      "When preparing weekly release notes across Desktop, Mobile, and CLI packages, group highlights by user-visible reliability improvements, exclude internal build script churn, keep each line under 110 characters, and surface any breaking schema migrations at the top of the changelog.",
    category: "project",
    scope: "project:openagents-monorepo-consolidation",
    source: "desktop-settings",
    updatedAt: UI_KIT_FIXTURE_NOW_MS - 5 * 60_000,
  },
  ...SAMPLE_MEMORIES,
];

const SAMPLE_ROUTINES: readonly RoutineRecord[] = [
  {
    id: "routine-brief",
    title: "Morning Brief",
    cronExpression: "0 8 * * 1-5",
    timezone: "America/Chicago",
    prompt: "Summarize urgent inbox items, review-requested PRs, and today's meetings.",
    target: { kind: "auto-hybrid" },
    enabled: true,
    approvalPolicy: "auto",
    lastRunStatus: "succeeded",
    lastRunAt: UI_KIT_FIXTURE_NOW_MS - 4 * 60 * 60_000,
    nextRunAt: UI_KIT_FIXTURE_NOW_MS + 20 * 60 * 60_000,
    updatedAt: UI_KIT_FIXTURE_NOW_MS - 4 * 60 * 60_000,
  },
  {
    id: "routine-pr-watch",
    title: "PR Review Watch",
    cronExpression: "*/30 9-18 * * 1-5",
    timezone: "America/Chicago",
    prompt: "Check review-requested pull requests and flag urgent CI failures.",
    gateCommand: "gh pr list --search 'review-requested:@me' --json number",
    target: { kind: "paired-desktop" },
    enabled: true,
    approvalPolicy: "auto",
    lastRunStatus: "skipped-gate",
    lastRunAt: UI_KIT_FIXTURE_NOW_MS - 18 * 60_000,
    nextRunAt: UI_KIT_FIXTURE_NOW_MS + 12 * 60_000,
    updatedAt: UI_KIT_FIXTURE_NOW_MS - 18 * 60_000,
  },
  {
    id: "routine-nightly",
    title: "Nightly Dependency Audit",
    cronExpression: "0 2 * * *",
    timezone: "UTC",
    prompt: "Audit outdated packages and summarize critical advisories.",
    target: { kind: "cloud-eve" },
    enabled: false,
    approvalPolicy: "auto",
    lastRunStatus: "failed",
    lastRunAt: UI_KIT_FIXTURE_NOW_MS - 10 * 60 * 60_000,
    updatedAt: UI_KIT_FIXTURE_NOW_MS - 10 * 60 * 60_000,
  },
];

const SAMPLE_ROUTINE_RUNS: Readonly<Record<string, readonly RoutineRunRecord[]>> = {
  "routine-brief": [
    {
      id: "run-brief-1",
      routineId: "routine-brief",
      status: "succeeded",
      startedAt: UI_KIT_FIXTURE_NOW_MS - 4 * 60 * 60_000,
      finishedAt: UI_KIT_FIXTURE_NOW_MS - 4 * 60 * 60_000 + 8_400,
      summary: "Delivered 4-bullet morning brief covering 2 open PRs and 3 calendar items.",
    },
  ],
  "routine-pr-watch": [
    {
      id: "run-pr-1",
      routineId: "routine-pr-watch",
      status: "skipped-gate",
      startedAt: UI_KIT_FIXTURE_NOW_MS - 18 * 60_000,
      finishedAt: UI_KIT_FIXTURE_NOW_MS - 18 * 60_000 + 340,
      summary: "Local check returned zero new review requests.",
    },
  ],
  "routine-nightly": [
    {
      id: "run-nightly-1",
      routineId: "routine-nightly",
      status: "failed",
      startedAt: UI_KIT_FIXTURE_NOW_MS - 10 * 60 * 60_000,
      finishedAt: UI_KIT_FIXTURE_NOW_MS - 10 * 60 * 60_000 + 14_200,
      summary: "Registry request timed out after 14s.",
    },
  ],
};

const SAMPLE_PERSONAS: readonly AgentPersonaRecord[] = [
  {
    id: "persona-cos",
    name: "Chief of Staff",
    role: "Daily briefings and inbox triage",
    instructions: "Keep briefs under six bullets and highlight blockers first.",
    icon: "sparkles",
    accentColor: "#ededed",
    allowedConnectors: [],
    skillIds: [],
    pinned: true,
    updatedAt: UI_KIT_FIXTURE_NOW_MS - 60 * 60_000,
  },
  {
    id: "persona-reviewer",
    name: "Code Reviewer",
    role: "Security and concurrency review",
    instructions: "Flag race conditions, missing tests, and unvalidated boundary inputs.",
    icon: "sparkles",
    accentColor: "#ededed",
    allowedConnectors: [],
    skillIds: [],
    pinned: false,
    updatedAt: UI_KIT_FIXTURE_NOW_MS - 20 * 60_000,
  },
];

const SAMPLE_AUDIT_ENTRIES: readonly AutopilotAuditEntry[] = [
  {
    id: "audit-1",
    timestamp: new Date(UI_KIT_FIXTURE_NOW_MS - 5 * 60_000).toISOString(),
    action: "routine.run",
    summary: "Completed Morning Brief in 8.4s.",
    status: "ok",
  },
  {
    id: "audit-2",
    timestamp: new Date(UI_KIT_FIXTURE_NOW_MS - 18 * 60_000).toISOString(),
    action: "routine.skipped_gate",
    summary: "Skipped PR Review Watch: local check found no new items.",
    status: "skipped",
  },
  {
    id: "audit-3",
    timestamp: new Date(UI_KIT_FIXTURE_NOW_MS - 45 * 60_000).toISOString(),
    action: "secret.saved",
    summary: "Stored stripe.secret_key in OS Keychain (value redacted).",
    status: "ok",
  },
  {
    id: "audit-4",
    timestamp: new Date(UI_KIT_FIXTURE_NOW_MS - 2 * 60 * 60_000).toISOString(),
    action: "routine.failed",
    summary: "Nightly Dependency Audit exited with status 1.",
    status: "error",
  },
];

export interface ErrorBoundaryFixture extends ErrorBoundaryContractProps {
  readonly simulatedErrorMessage?: string | undefined;
  readonly healthyLabel?: string | undefined;
}

export interface UiKitFixturesCatalog {
  readonly "switch": {
    readonly default: SwitchProps;
    readonly checked: SwitchProps;
    readonly disabled: SwitchProps;
  };
  readonly "hairline-row": {
    readonly default: HairlineRowContractProps;
    readonly interactive: HairlineRowContractProps;
    readonly longText: HairlineRowContractProps;
  };
  readonly "section-header": {
    readonly default: SectionHeaderProps;
    readonly empty: SectionHeaderProps;
    readonly loading: SectionHeaderProps;
  };
  readonly "empty-state": {
    readonly default: EmptyStateProps;
    readonly inline: EmptyStateProps;
    readonly withAction: EmptyStateProps;
  };
  readonly "filter-tabs": {
    readonly default: FilterTabsProps;
    readonly filtered: FilterTabsProps;
    readonly empty: FilterTabsProps;
  };
  readonly "search-input": {
    readonly default: SearchInputProps;
    readonly empty: SearchInputProps;
    readonly longText: SearchInputProps;
  };
  readonly "error-boundary": {
    readonly default: ErrorBoundaryFixture;
    readonly error: ErrorBoundaryFixture;
    readonly redacted: ErrorBoundaryFixture;
    readonly fullReload: ErrorBoundaryFixture;
  };
  readonly "secret-request-card": {
    readonly default: SecretRequestCardProps;
    readonly saved: SecretRequestCardProps;
    readonly error: SecretRequestCardProps;
    readonly redacted: SecretRequestCardProps;
  };
  readonly "offer-routine-card": {
    readonly default: OfferRoutineCardProps;
    readonly simple: OfferRoutineCardProps;
    readonly loading: OfferRoutineCardProps;
    readonly error: OfferRoutineCardProps;
    readonly enabled: OfferRoutineCardProps;
  };
  readonly "memory-panel": {
    readonly default: MemoryPanelProps;
    readonly empty: MemoryPanelProps;
    readonly filteredEmpty: MemoryPanelProps;
    readonly longText: MemoryPanelProps;
  };
  readonly "routines-panel": {
    readonly default: RoutinesPanelProps;
    readonly empty: RoutinesPanelProps;
    readonly expanded: RoutinesPanelProps;
    readonly error: RoutinesPanelProps;
  };
  readonly "personas-panel": {
    readonly default: PersonasPanelProps;
    readonly empty: PersonasPanelProps;
    readonly longText: PersonasPanelProps;
  };
  readonly "audit-log-panel": {
    readonly default: AuditLogPanelProps;
    readonly empty: AuditLogPanelProps;
    readonly error: AuditLogPanelProps;
    readonly redacted: AuditLogPanelProps;
  };
}

/**
 * Canonical fixture catalog keyed by `UiKitComponentId`.
 * Zero runtime side effects — safe for Storybook 9 (`dom`), Vitest, and Mobile Nitro UI (`native`).
 */
export const UI_KIT_FIXTURES: UiKitFixturesCatalog = {
  "switch": {
    default: {
      checked: false,
      ariaLabel: "Enable Morning Brief",
    },
    checked: {
      checked: true,
      ariaLabel: "Enable Morning Brief",
    },
    disabled: {
      checked: true,
      disabled: true,
      ariaLabel: "Automatic restart recovery",
    },
  },
  "hairline-row": {
    default: {
      title: "Morning Brief",
      badge: "Completed",
      meta: "0 8 * * 1-5 · Auto",
    },
    interactive: {
      title: "PR Review Watch",
      badge: "Active",
      subtitle: "Checks open pull requests requesting your review on weekdays.",
      meta: "*/30 9-18 * * 1-5 · Local Mac",
      ariaExpanded: false,
    },
    longText: {
      title:
        "Weekly Monorepo Release Notes and Dependency Health Digest Across Desktop and Mobile",
      badge: "Default",
      subtitle:
        "Collects merged PR titles, test pass metrics, and schema changes into a concise six-bullet release checklist.",
      meta: "0 17 * * 5 · America/Chicago · Local check",
    },
  },
  "section-header": {
    default: {
      title: "Memory",
      count: 4,
      actionLabel: "Add memory",
      actionVariant: "primary",
    },
    empty: {
      title: "Personas",
      actionLabel: "New persona",
      actionVariant: "primary",
    },
    loading: {
      title: "Activity",
      actionLabel: "Refreshing…",
      actionVariant: "text",
      actionDisabled: true,
    },
  },
  "empty-state": {
    default: {
      title: "No saved memories yet.",
      hint: "Autopilot remembers preferences, ongoing projects, and key facts you save here.",
    },
    inline: {
      title: "No matching memories.",
      actionLabel: "Clear filter",
      layout: "inline",
    },
    withAction: {
      title: "No scheduled routines yet.",
      hint: "Create a routine or add a preset below to automate recurring checks.",
      actionLabel: "New routine",
      layout: "stacked",
    },
  },
  "filter-tabs": {
    default: {
      tabs: MEMORY_FILTER_TABS,
      activeId: "all",
      ariaLabel: "Filter memories by category",
    },
    filtered: {
      tabs: MEMORY_FILTER_TABS,
      activeId: "project",
      ariaLabel: "Filter memories by category",
    },
    empty: {
      tabs: [
        { id: "all", label: "All" },
        { id: "ok", label: "Healthy" },
        { id: "error", label: "Errors" },
      ],
      activeId: "error",
      ariaLabel: "Filter activity by status",
    },
  },
  "search-input": {
    default: {
      value: "sqlite",
      placeholder: "Search memories…",
      ariaLabel: "Search memories",
      clearAriaLabel: "Clear memory search",
    },
    empty: {
      value: "",
      placeholder: "Search memories…",
      ariaLabel: "Search memories",
      clearAriaLabel: "Clear memory search",
    },
    longText: {
      value: "weekly monorepo consolidation release checklist and schema validation",
      placeholder: "Search memories…",
      ariaLabel: "Search memories",
      clearAriaLabel: "Clear memory search",
    },
  },
  "error-boundary": {
    default: {
      scope: "Conversation",
      variant: "panel",
      healthyLabel: "Conversation stream healthy — no fallback rendered.",
    },
    error: {
      scope: "Conversation",
      variant: "panel",
      simulatedErrorMessage: "Renderer lost connection while hydrating active thread.",
    },
    redacted: {
      scope: "Settings",
      variant: "panel",
      simulatedErrorMessage:
        "Credential check failed with [Redacted GitHub token] and [Redacted AWS key].",
    },
    fullReload: {
      scope: "Application",
      variant: "full",
      showReload: true,
      simulatedErrorMessage: "Fatal initialization failure while opening local session store.",
    },
  },
  "secret-request-card": {
    default: {
      directive: {
        key: "stripe.secret_key",
        label: "Stripe API Key",
        description: "Used to list overdue invoices in Autopilot.",
        placeholder: "Enter secret key…",
      },
    },
    saved: {
      directive: {
        key: "linear.api_key",
        label: "Linear API Key",
        description: "Read assigned issues for daily briefings.",
      },
      initialSaved: true,
    },
    error: {
      directive: {
        key: "github.pat",
        label: "GitHub Token",
        description: "Check review-requested pull requests.",
      },
      initialError: "Keychain storage is unavailable in this environment.",
    },
    redacted: {
      directive: {
        key: "openagents.webhook_signing_secret_production_primary",
        label: "Production Webhook Signing Secret",
        description:
          "Stored directly in OS Keychain under oa.secret.* and never written to transcript logs.",
        placeholder: "Masked credential value…",
      },
    },
  },
  "offer-routine-card": {
    default: {
      offer: {
        name: "PR Review Watch",
        cron: "*/30 9-18 * * 1-5",
        timezone: "America/Chicago",
        prompt: "Summarize review-requested pull requests.",
        gateCommand: "gh pr list --search 'review-requested:@me' --json number",
        description: "Checks review-requested pull requests during weekday work hours.",
      },
    },
    simple: {
      offer: {
        name: "Morning Brief",
        cron: "0 8 * * *",
        prompt: "Deliver my daily morning brief.",
        description: "Six-bullet summary of inbox priorities and calendar events.",
      },
    },
    loading: {
      offer: {
        name: "EOD Repo Wrap",
        cron: "30 17 * * 1-5",
        timezone: "America/Chicago",
        prompt: "Summarize dirty repositories and unpushed commits.",
        gateCommand: "git status --porcelain",
      },
      initialStatus: "saving",
    },
    error: {
      offer: {
        name: "Nightly Audit",
        cron: "0 2 * * *",
        prompt: "Run nightly dependency health audit.",
      },
      initialError: "Routines are unavailable in this environment.",
    },
    enabled: {
      offer: {
        name: "Morning Brief",
        cron: "0 8 * * 1-5",
        timezone: "America/Chicago",
        prompt: "Deliver my weekday morning brief.",
      },
      initialStatus: "enabled",
    },
  },
  "memory-panel": {
    default: {
      initialItems: SAMPLE_MEMORIES,
    },
    empty: {
      initialItems: [],
    },
    filteredEmpty: {
      initialItems: SAMPLE_MEMORIES,
      initialCategoryFilter: "fact",
      initialSearchQuery: "nonexistent-keyword",
    },
    longText: {
      initialItems: LONG_MEMORIES,
    },
  },
  "routines-panel": {
    default: {
      initialRoutines: SAMPLE_ROUTINES,
      initialRunsByRoutine: SAMPLE_ROUTINE_RUNS,
    },
    empty: {
      initialRoutines: [],
    },
    expanded: {
      initialRoutines: SAMPLE_ROUTINES,
      initialRunsByRoutine: SAMPLE_ROUTINE_RUNS,
      initialExpandedId: "routine-brief",
    },
    error: {
      initialRoutines: [SAMPLE_ROUTINES[2]!],
      initialRunsByRoutine: SAMPLE_ROUTINE_RUNS,
      initialExpandedId: "routine-nightly",
    },
  },
  "personas-panel": {
    default: {
      initialItems: SAMPLE_PERSONAS,
    },
    empty: {
      initialItems: [],
    },
    longText: {
      initialItems: [
        {
          ...SAMPLE_PERSONAS[0]!,
          id: "persona-long",
          name: "Principal Systems Architect and Release Reliability Reviewer",
          role: "Cross-platform Desktop, Mobile, and Cloud runtime governance",
          instructions:
            "Inspect every architecture change for clean-room compliance, StyleX adherence, fail-closed storage, and deterministic state transitions before approving release candidates.",
        },
        ...SAMPLE_PERSONAS,
      ],
    },
  },
  "audit-log-panel": {
    default: {
      initialEntries: SAMPLE_AUDIT_ENTRIES,
    },
    empty: {
      initialEntries: [],
    },
    error: {
      initialEntries: SAMPLE_AUDIT_ENTRIES,
      statusFilter: "error",
    },
    redacted: {
      initialEntries: [
        {
          id: "audit-redacted-1",
          timestamp: new Date(UI_KIT_FIXTURE_NOW_MS - 2 * 60_000).toISOString(),
          action: "secret.saved",
          summary: "Stored stripe.secret_key ([Redacted secret] never logged).",
          status: "ok",
        },
        {
          id: "audit-redacted-2",
          timestamp: new Date(UI_KIT_FIXTURE_NOW_MS - 9 * 60_000).toISOString(),
          action: "storage.recovered",
          summary: "Recovered WAL checkpoint cleanly after unexpected shutdown.",
          status: "ok",
        },
      ],
    },
  },
};

export const UI_KIT_FIXTURE_KEYS: readonly UiKitComponentId[] = Object.keys(
  UI_KIT_FIXTURES,
) as UiKitComponentId[];
