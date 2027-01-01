import type {
  AcpAgentDescriptor,
  AgentPersonaRecord,
  AgyPromptAttachment,
  AutopilotAuditEntry,
  MemoryRecord,
  RoutineRecord,
  RoutineRunRecord,
} from "@openagentsinc/app-contracts";
import type { AgyModelFamily } from "@openagentsinc/shared/app";
import type {
  AuditLogPanelProps,
  AvatarContractProps,
  BadgeContractProps,
  ButtonContractProps,
  ChatComposerContractProps,
  ChatMarkdownProps,
  CheckboxContractProps,
  ChipContractProps,
  ComposerContextChip,
  ComposerContextStripProps,
  ComposerModelEffortPickerProps,
  ComposerSlashCommand,
  DialogContractProps,
  DiffViewerProps,
  EmptyStateProps,
  ErrorBoundaryContractProps,
  FilterTabsProps,
  HairlineRowContractProps,
  InputContractProps,
  MemoryPanelProps,
  MenuContractProps,
  OfferRoutineCardProps,
  PersonasPanelProps,
  QueuedPromptEntry,
  RoutinesPanelProps,
  SearchInputProps,
  SecretRequestCardProps,
  SectionHeaderProps,
  SelectContractProps,
  SwitchProps,
  TextareaContractProps,
  ThemeScopeContractProps,
  TimelineMessage,
  TimelineMessagesProps,
  ToastContractProps,
  TooltipContractProps,
  UiKitComponentId,
} from "../contracts/index.ts";
import { MEMORY_FILTER_TABS } from "../models/memoryPanelLogic.ts";

// Synthetic credential fixtures constructed dynamically so static secret scanners
// and GitHub Push Protection never trigger on literal token prefixes.
const SYNTHETIC_SECRETS = {
  anthropic: ["sk", "ant", "api03", "AbCdEfGhIjKlMnOpQrStUvWxYz012345"].join("-"),
  github: ["ghp", "a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6q7r8"].join("_"),
  stripe: ["sk", "live", "0123456789abcdefghijklmnop"].join("_"),
  aws: ["AKIA", "0123456789ABCDEF"].join(""),
} as const;

const SAMPLE_IMAGE_DATA_URL =
  "data:image/svg+xml;utf8," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96"><rect width="96" height="96" rx="12" fill="#191919"/><path d="M18 68L38 44L54 60L66 46L78 68H18Z" fill="#ededed" opacity="0.72"/><circle cx="34" cy="30" r="7" fill="#74cfd1"/></svg>',
  );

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
    text: "Desktop saves thread snapshots locally and syncs updates across paired devices.",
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

const SAMPLE_AGENTS: readonly AcpAgentDescriptor[] = [
  {
    id: "antigravity",
    name: "Antigravity",
    installed: true,
    ready: true,
    binaryPath: "/usr/local/bin/agy",
    version: "1.4.0",
    defaultModel: "gemini-4-neon-medium",
    models: [{ id: "gemini-4-neon-medium", label: "Gemini Neon" }],
    statusDetail: "Connected locally",
    supportsEffort: true,
  },
  {
    id: "claude",
    name: "Claude Code",
    installed: true,
    ready: true,
    binaryPath: "/usr/local/bin/claude",
    version: "2.1.0",
    defaultModel: "claude-sonnet-4.5-medium",
    models: [{ id: "claude-sonnet-4.5-medium", label: "Claude Sonnet 4.5" }],
    statusDetail: "Ready",
    supportsEffort: true,
  },
  {
    id: "codex",
    name: "Codex",
    installed: true,
    ready: false,
    binaryPath: "/usr/local/bin/codex",
    version: "1.0.0",
    defaultModel: null,
    models: [],
    statusDetail: "Sign in required",
    supportsEffort: false,
  },
];

const SAMPLE_MODEL_FAMILIES: readonly AgyModelFamily[] = [
  {
    familyId: "gemini-4-neon",
    label: "Gemini Neon",
    efforts: ["low", "medium", "high", "xhigh"],
    defaultEffort: "medium",
    variantByEffort: {
      low: "gemini-4-neon-low",
      medium: "gemini-4-neon-medium",
      high: "gemini-4-neon-high",
      xhigh: "gemini-4-neon-xhigh",
    },
  },
  {
    familyId: "claude-sonnet-4.5",
    label: "Claude Sonnet 4.5",
    efforts: ["low", "medium", "high"],
    defaultEffort: "medium",
    variantByEffort: {
      low: "claude-sonnet-4.5-low",
      medium: "claude-sonnet-4.5-medium",
      high: "claude-sonnet-4.5-high",
    },
  },
  {
    familyId: "claude-opus-4.5",
    label: "Claude Opus 4.5",
    efforts: ["medium", "high"],
    defaultEffort: "high",
    variantByEffort: {
      medium: "claude-opus-4.5-medium",
      high: "claude-opus-4.5-high",
    },
  },
];

const SAMPLE_ATTACHMENTS: readonly AgyPromptAttachment[] = [
  {
    id: "att-img-1",
    kind: "image",
    name: "dashboard-contrast.png",
    mimeType: "image/svg+xml",
    dataUrl: SAMPLE_IMAGE_DATA_URL,
  },
  {
    id: "att-file-1",
    kind: "file",
    name: "packages/ui-kit/src/dom/ChatMarkdown.tsx",
    path: "/workspace/openagents/packages/ui-kit/src/dom/ChatMarkdown.tsx",
  },
  {
    id: "att-file-2",
    kind: "file",
    name: "scripts/verify-ui-kit.mjs",
    path: "/workspace/openagents/scripts/verify-ui-kit.mjs",
  },
];

const SAMPLE_CONTEXT_CHIPS: readonly ComposerContextChip[] = [
  {
    id: "ctx-ws",
    kind: "workspace",
    label: "openagents",
    detail: "Local",
  },
  {
    id: "ctx-branch",
    kind: "branch",
    label: "main",
    detail: "2 modified",
  },
  {
    id: "ctx-file",
    kind: "file",
    label: "ChatComposer.tsx",
    removable: true,
  },
];

const SAMPLE_QUEUED_PROMPTS: readonly QueuedPromptEntry[] = [
  {
    id: "q-1",
    text: "After the build finishes, run the accessibility audit on the Chat stories.",
  },
  {
    id: "q-2",
    text: "Update the Desktop wrapper imports and verify cleanroom rules.",
  },
];

const SAMPLE_SLASH_COMMANDS: readonly ComposerSlashCommand[] = [
  { command: "/compact", description: "Summarize thread context to save tokens" },
  { command: "/changes", description: "Toggle the Git changes drawer" },
  { command: "/new", description: "Start a fresh conversation in this project" },
  { command: "/settings", description: "Open OpenAgents settings" },
];

const SAMPLE_FILE_MENTIONS: readonly string[] = [
  "packages/ui-kit/src/dom/ChatMarkdown.tsx",
  "packages/ui-kit/src/dom/TimelineMessages.tsx",
  "packages/ui-kit/src/dom/ChatComposer.tsx",
  "apps/desktop/src/renderer/App.tsx",
];

const NOOP = () => {};

const SAMPLE_MODEL_PICKER_PROPS: ComposerModelEffortPickerProps = {
  agents: SAMPLE_AGENTS,
  selectedAgentId: "antigravity",
  families: SAMPLE_MODEL_FAMILIES,
  selectedFamilyId: "gemini-4-neon",
  selectedEffort: "medium",
  supportsEffort: true,
  onSelectAgent: NOOP,
  onSelectModel: NOOP,
  onSelectEffort: NOOP,
};

const RICH_MARKDOWN_SAMPLE = [
  "## Streaming Chat Architecture",
  "",
  "All core chat surfaces now render through **`@openagentsinc/ui-kit/dom`** with pure StyleX Coder Noir tokens.",
  "",
  "- Interleaved `work` and `text` timeline parts preserve chronological order",
  "- Incomplete streaming tables buffer cleanly until header separators arrive",
  "- Sensitive credentials are masked inline before display",
  "",
  "> Calm monochrome hierarchy keeps code and prose legible on OLED displays.",
  "",
  "```ts",
  "export function formatLatency(ms: number): string {",
  '  return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`;',
  "}",
  "```",
  "",
  "| Component | Surface | Status |",
  "| :--- | :--- | ---: |",
  "| `ChatMarkdown` | Pure StyleX | Ready |",
  "| `TimelineMessages` | Pure StyleX | Ready |",
  "| `ChatComposer` | Pure StyleX | Ready |",
  "",
  "---",
  "",
  "See [verify-ui-kit.mjs](file:///workspace/openagents/scripts/verify-ui-kit.mjs#L1-L40) for gate details.",
].join("\n");

const STREAMING_PARTIAL_TABLE_SAMPLE = [
  "### Checking workspace package metrics",
  "",
  "| Package | Tests | Duration |",
  "| --- | --- | --- |",
  "| ui-kit | 24 passed | 0.4s |",
  "| desktop | 182 passed | 2.1s |",
  "| storybook | building",
].join("\n");

const SECRET_MASKING_SAMPLE = [
  "Detected credentials in command output — masked locally before rendering:",
  "",
  `- Anthropic: ${SYNTHETIC_SECRETS.anthropic}`,
  `- GitHub: ${SYNTHETIC_SECRETS.github}`,
  `- Stripe: ${SYNTHETIC_SECRETS.stripe}`,
  `- AWS: \`${SYNTHETIC_SECRETS.aws}\``,
  "",
  "```bash",
  `export STRIPE_KEY=${SYNTHETIC_SECRETS.stripe}`,
  'echo "Masked before clipboard copy"',
  "```",
].join("\n");

const FILE_LINKS_SAMPLE = [
  "Updated the StyleX chat components across the workspace:",
  "",
  "1. [ChatMarkdown.tsx](file:///workspace/openagents/packages/ui-kit/src/dom/ChatMarkdown.tsx#L1-L80) — streaming renderer and secret pills",
  "2. [TimelineMessages.tsx](file:///workspace/openagents/packages/ui-kit/src/dom/TimelineMessages.tsx#L42-L120) — interleaved parts and work log",
  "3. [ChatComposer.tsx](file:///workspace/openagents/packages/ui-kit/src/dom/ChatComposer.tsx#L18) — double-framed input card",
].join("\n");

const THINKING_TRACE_SAMPLE = [
  "Checking the existing renderer imports before lifting components:",
  "",
  "- `ChatMarkdown.tsx` is referenced by `TimelineMessages.tsx` and `FileEditorPanel.tsx`",
  "- Keep `onOpenFileLink` as an alias for `onOpenFile` so existing callers remain drop-in compatible",
  "- Verify secondary ink contrast on `#0A0A0A` and `#191919` surfaces",
].join("\n");

const INTERLEAVED_CONVERSATION_MESSAGES: readonly TimelineMessage[] = [
  {
    id: "m-user-1",
    role: "user",
    text: "Audit the chat timeline and lift ChatMarkdown + TimelineMessages into @openagentsinc/ui-kit.",
    attachments: [SAMPLE_ATTACHMENTS[1]!],
  },
  {
    id: "m-asst-1",
    role: "assistant",
    text: "Lifted both components into pure StyleX Coder Noir and wired Desktop wrappers.",
    durationSeconds: 6.4,
    modelLabel: "Gemini Neon",
    parts: [
      {
        kind: "work",
        id: "part-work-1",
        startedAt: UI_KIT_FIXTURE_NOW_MS - 6400,
        completedAt: UI_KIT_FIXTURE_NOW_MS - 3100,
        thought: THINKING_TRACE_SAMPLE,
        toolCalls: [
          {
            id: "tc-read-1",
            name: "read_file",
            title: "Read ChatMarkdown.tsx",
            kind: "read",
            status: "completed",
            target: "apps/desktop/src/renderer/ChatMarkdown.tsx",
          },
          {
            id: "tc-exec-1",
            name: "run_command",
            title: "Run verify:ui-kit",
            kind: "execute",
            status: "completed",
            command: "pnpm run verify:ui-kit",
            outputPreview: "[verify-ui-kit] OK: 18 registry components verified.",
            exitCode: 0,
          },
        ],
      },
      {
        kind: "text",
        id: "part-text-1",
        text: "First I verified the existing AST parser and secret-masking pipeline in `@openagentsinc/shared/app`.",
      },
      {
        kind: "work",
        id: "part-work-2",
        startedAt: UI_KIT_FIXTURE_NOW_MS - 2900,
        completedAt: UI_KIT_FIXTURE_NOW_MS - 1200,
        toolCalls: [
          {
            id: "tc-edit-1",
            name: "write_file",
            title: "Write StyleX TimelineMessages.tsx",
            kind: "edit",
            status: "completed",
            target: "packages/ui-kit/src/dom/TimelineMessages.tsx",
          },
        ],
      },
      {
        kind: "text",
        id: "part-text-2",
        text: "Lifted `ChatMarkdown` and `TimelineMessages` into pure StyleX Coder Noir with full Storybook stories and Desktop re-export shims. See [TimelineMessages.tsx](file:///workspace/openagents/packages/ui-kit/src/dom/TimelineMessages.tsx#L1-L40).",
      },
    ],
  },
];

const LIVE_STREAMING_MESSAGES: readonly TimelineMessage[] = [
  {
    id: "m-stream-u1",
    role: "user",
    text: "Run the test suite and report any contrast warnings.",
  },
  {
    id: "m-stream-a1",
    role: "assistant",
    streaming: true,
    startedAt: UI_KIT_FIXTURE_NOW_MS - 12_000,
    focus: "Running ui-kit verification",
    text: "Running the verification gates and checking secondary text contrast across dark surfaces…",
    parts: [
      {
        kind: "work",
        id: "part-stream-work",
        startedAt: UI_KIT_FIXTURE_NOW_MS - 12_000,
        thought: THINKING_TRACE_SAMPLE,
        toolCalls: [
          {
            id: "tc-stream-1",
            name: "read_file",
            title: "Inspect tokens",
            kind: "read",
            status: "completed",
            target: "packages/design-tokens/src/tokens.stylex.ts",
          },
          {
            id: "tc-stream-2",
            name: "run_command",
            title: "Build Storybook",
            kind: "execute",
            status: "in_progress",
            command: "pnpm run storybook:build",
          },
        ],
      },
      {
        kind: "text",
        id: "part-stream-text",
        text: STREAMING_PARTIAL_TABLE_SAMPLE,
      },
    ],
  },
];

const TODO_PROGRESS_MESSAGES: readonly TimelineMessage[] = [
  {
    id: "m-todo-a1",
    role: "assistant",
    streaming: true,
    startedAt: UI_KIT_FIXTURE_NOW_MS - 8_000,
    text: "Working through the migration checklist now.",
    planSteps: [
      { title: "Add platform-neutral Chat contracts and models", status: "completed" },
      { title: "Implement pure StyleX ChatMarkdown and TimelineMessages", status: "completed" },
      { title: "Wire Desktop renderer wrappers and App.tsx composer", status: "in_progress" },
      { title: "Build Storybook 9 and verify zero a11y violations", status: "pending" },
    ],
  },
];

const ASK_QUESTION_MESSAGES: readonly TimelineMessage[] = [
  {
    id: "m-ask-a1",
    role: "assistant",
    text: "Before running the migration, please confirm how you would like the release build packaged.",
    pendingQuestion: {
      requestId: "req-pkg-1",
      runId: "run-ask-1",
      threadId: "thread-ask-1",
      title: "Packaging preference",
      questions: [
        {
          id: "target",
          prompt: "Which build targets should be validated in this pass?",
          multiSelect: true,
          allowOther: true,
          options: [
            {
              id: "desktop",
              label: "Desktop Electron Renderer",
              description: "Typecheck, unit tests, and production Vite bundle",
            },
            {
              id: "storybook",
              label: "Storybook 9 Static Workbench",
              description: "Compile all StyleX stories and run a11y checks",
            },
            {
              id: "uikit",
              label: "UI Kit Unit Suite",
              description: "Verify registry parity, contracts, and pure models",
            },
          ],
        },
      ],
    },
  },
];

const INTERRUPTED_MESSAGES: readonly TimelineMessage[] = [
  {
    id: "m-int-u1",
    role: "user",
    text: "Refactor the remaining settings panels and run the full test suite.",
  },
  {
    id: "m-int-a1",
    role: "assistant",
    text: "Updated the first two panels before the session restarted.",
    interrupted: true,
    interruptedReason: "Turn interrupted when OpenAgents restarted",
    interruptedLastStep: "pnpm --filter @openagentsinc/desktop run test",
    parts: [
      {
        kind: "text",
        id: "part-int-text",
        text: "Completed `RoutinesPanel` and `MemoryPanel` contrast updates before the local bridge restarted.",
      },
    ],
  },
];

const MID_TURN_ERROR_MESSAGES: readonly TimelineMessage[] = [
  {
    id: "m-err-u1",
    role: "user",
    text: "Deploy the preview bundle to the staging bucket.",
  },
  {
    id: "m-err-a1",
    role: "assistant",
    text: "Built the static bundle cleanly, then hit an upstream network error.",
    error: true,
    errorMessage: "Upload failed: upstream preview endpoint timed out after 30s. Prior build steps are preserved above.",
    durationSeconds: 18.2,
    modelLabel: "Claude Sonnet 4.5",
    parts: [
      {
        kind: "work",
        id: "part-err-work",
        startedAt: UI_KIT_FIXTURE_NOW_MS - 18_200,
        completedAt: UI_KIT_FIXTURE_NOW_MS - 4_000,
        toolCalls: [
          {
            id: "tc-err-1",
            name: "run_command",
            title: "Build static assets",
            kind: "execute",
            status: "completed",
            command: "pnpm run storybook:build",
            outputPreview: "Built storybook-static in 4.2s",
            exitCode: 0,
          },
          {
            id: "tc-err-2",
            name: "fetch_url",
            title: "Upload preview archive",
            kind: "fetch",
            status: "failed",
            target: "https://preview.openagents.internal/upload",
            outputPreview: "ETIMEDOUT after 30000ms",
          },
        ],
      },
      {
        kind: "text",
        id: "part-err-text",
        text: "The static bundle compiled cleanly with zero TypeScript errors before the upload timed out.",
      },
    ],
  },
];

const AUTOPILOT_TURN_MESSAGES: readonly TimelineMessage[] = [
  {
    id: "m-auto-u1",
    role: "user",
    text: "Watch my Linear issues and review-requested PRs on weekdays.",
  },
  {
    id: "m-auto-a1",
    role: "assistant",
    durationSeconds: 3.2,
    modelLabel: "Autopilot",
    text: [
      "I can set that up in two quick steps. First save your Linear API key directly to Keychain, then enable the weekday PR watch routine:",
      "",
      "```openagents-secret-request",
      JSON.stringify({
        key: "linear.api_key",
        label: "Linear API Key",
        description: "Used locally to fetch assigned Linear issues for daily briefs.",
        placeholder: "Enter Linear API key…",
      }),
      "```",
      "",
      "```openagents-routine-offer",
      JSON.stringify({
        name: "PR Review Watch",
        cron: "*/30 9-18 * * 1-5",
        timezone: "America/Chicago",
        prompt: "Summarize open pull requests waiting on my review.",
        gateCommand: "gh pr list --search 'review-requested:@me' --json number",
        description: "Checks review-requested pull requests on weekdays (skips when quiet).",
      }),
      "```",
    ].join("\n"),
  },
];

const SAMPLE_DIFF_TEXT = [
  "diff --git a/packages/design-tokens/src/diffTheme.ts b/packages/design-tokens/src/diffTheme.ts",
  "index 94a21c0..f81b3e2 100644",
  "--- a/packages/design-tokens/src/diffTheme.ts",
  "+++ b/packages/design-tokens/src/diffTheme.ts",
  "@@ -18,9 +18,12 @@ export function buildDiffTokens(seed: ThemeSeed) {",
  "   const canvas = resolveCanvasSurface(seed);",
  "-  const addedBg = 'rgba(34, 197, 94, 0.12)';",
  "-  const removedBg = 'rgba(239, 68, 68, 0.12)';",
  "-  const gutterFg = seed.inkSecondary;",
  "+  const addedBg = compositeOpaque(seed.success, canvas, seed.isDark ? 0.095 : 0.06);",
  "+  const removedBg = compositeOpaque(seed.danger, canvas, seed.isDark ? 0.095 : 0.06);",
  "+  const gutterFg = solveApcaGutterInk(seed.success, addedBg, 38);",
  "+  const findGuard = evaluateFindMatchGuard(canvas, seed.findMatch);",
  "   return {",
  "     addedBg,",
  "     removedBg,",
  "     gutterFg,",
  "+    findGuard,",
  "   };",
  " }",
].join("\n");

export interface ErrorBoundaryFixture extends ErrorBoundaryContractProps {
  readonly simulatedErrorMessage?: string | undefined;
  readonly healthyLabel?: string | undefined;
}

export interface UiKitFixturesCatalog {
  readonly "button": {
    readonly default: ButtonContractProps;
    readonly secondary: ButtonContractProps;
    readonly ghost: ButtonContractProps;
    readonly borderless: ButtonContractProps;
    readonly muted: ButtonContractProps;
    readonly danger: ButtonContractProps;
    readonly dangerBorderless: ButtonContractProps;
    readonly tab: ButtonContractProps;
    readonly circle: ButtonContractProps;
    readonly disabled: ButtonContractProps;
    readonly menuOpen: ButtonContractProps;
  };
  readonly "input": {
    readonly default: InputContractProps;
    readonly small: InputContractProps;
    readonly medium: InputContractProps;
    readonly large: InputContractProps;
    readonly xlarge: InputContractProps;
    readonly monospace: InputContractProps;
    readonly invalid: InputContractProps;
    readonly disabled: InputContractProps;
  };
  readonly "textarea": {
    readonly default: TextareaContractProps;
    readonly filled: TextareaContractProps;
    readonly monospace: TextareaContractProps;
    readonly invalid: TextareaContractProps;
    readonly disabled: TextareaContractProps;
  };
  readonly "menu": {
    readonly default: MenuContractProps;
    readonly withDescriptions: MenuContractProps;
    readonly selectDefault: SelectContractProps;
  };
  readonly "dialog": {
    readonly default: DialogContractProps;
    readonly reduced: DialogContractProps;
    readonly compact: DialogContractProps;
    readonly closed: DialogContractProps;
  };
  readonly "tooltip": {
    readonly default: TooltipContractProps;
    readonly bottom: TooltipContractProps;
    readonly right: TooltipContractProps;
  };
  readonly "badge": {
    readonly default: BadgeContractProps;
    readonly success: BadgeContractProps;
    readonly warning: BadgeContractProps;
    readonly danger: BadgeContractProps;
    readonly info: BadgeContractProps;
    readonly accent: BadgeContractProps;
    readonly inlineChip: ChipContractProps;
    readonly filterChip: ChipContractProps;
  };
  readonly "checkbox": {
    readonly default: CheckboxContractProps;
    readonly checked: CheckboxContractProps;
    readonly indeterminate: CheckboxContractProps;
    readonly small: CheckboxContractProps;
    readonly disabled: CheckboxContractProps;
  };
  readonly "avatar": {
    readonly default: AvatarContractProps;
    readonly micro: AvatarContractProps;
    readonly tiny: AvatarContractProps;
    readonly small: AvatarContractProps;
    readonly large: AvatarContractProps;
    readonly xlarge: AvatarContractProps;
    readonly huge: AvatarContractProps;
    readonly wideInitials: AvatarContractProps;
    readonly threeChars: AvatarContractProps;
    readonly withImage: AvatarContractProps;
  };
  readonly "toast": {
    readonly default: ToastContractProps;
    readonly success: ToastContractProps;
    readonly warning: ToastContractProps;
    readonly danger: ToastContractProps;
    readonly aboveDialog: ToastContractProps;
  };
  readonly "theme-scope": {
    readonly default: ThemeScopeContractProps;
    readonly dark: ThemeScopeContractProps;
    readonly darkHighContrast: ThemeScopeContractProps;
    readonly light: ThemeScopeContractProps;
    readonly lightHighContrast: ThemeScopeContractProps;
    readonly elevated: ThemeScopeContractProps;
    readonly sub: ThemeScopeContractProps;
    readonly sidebar: ThemeScopeContractProps;
    readonly menu: ThemeScopeContractProps;
    readonly selected: ThemeScopeContractProps;
    readonly focus: ThemeScopeContractProps;
    readonly customSeed: ThemeScopeContractProps;
  };
  readonly "switch": {
    readonly default: SwitchProps;
    readonly checked: SwitchProps;
    readonly small: SwitchProps;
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
  readonly "chat-markdown": {
    readonly default: ChatMarkdownProps;
    readonly streamingTable: ChatMarkdownProps;
    readonly secretMasking: ChatMarkdownProps;
    readonly fileLinks: ChatMarkdownProps;
    readonly thinking: ChatMarkdownProps;
  };
  readonly "timeline-messages": {
    readonly default: TimelineMessagesProps;
    readonly streaming: TimelineMessagesProps;
    readonly todoProgress: TimelineMessagesProps;
    readonly askQuestion: TimelineMessagesProps;
    readonly interrupted: TimelineMessagesProps;
    readonly midTurnError: TimelineMessagesProps;
    readonly autopilot: TimelineMessagesProps;
    readonly empty: TimelineMessagesProps;
  };
  readonly "composer-context-strip": {
    readonly default: ComposerContextStripProps;
    readonly filesAndImages: ComposerContextStripProps;
    readonly queuedPrompts: ComposerContextStripProps;
    readonly combined: ComposerContextStripProps;
  };
  readonly "composer-model-effort-picker": {
    readonly default: ComposerModelEffortPickerProps;
    readonly openPicker: ComposerModelEffortPickerProps;
  };
  readonly "chat-composer": {
    readonly default: ChatComposerContractProps;
    readonly multilineWithAttachments: ChatComposerContractProps;
    readonly streamingQueueMode: ChatComposerContractProps;
    readonly slashAndMentions: ChatComposerContractProps;
    readonly autopilot: ChatComposerContractProps;
  };
  readonly "diff-viewer": {
    readonly default: DiffViewerProps;
    readonly split: DiffViewerProps;
    readonly findMatches: DiffViewerProps;
    readonly colorblind: DiffViewerProps;
    readonly differentiateWithoutColor: DiffViewerProps;
    readonly colorblindWithHatch: DiffViewerProps;
    readonly empty: DiffViewerProps;
  };
}

/**
 * Canonical fixture catalog keyed by `UiKitComponentId`.
 * Zero runtime side effects — safe for Storybook 9 (`dom`), Vitest, and Mobile Nitro UI (`native`).
 */
export const UI_KIT_FIXTURES: UiKitFixturesCatalog = {
  "button": {
    default: {
      label: "Create routine",
      kind: "primary",
      size: "normal",
    },
    secondary: {
      label: "Inspect workspace",
      kind: "secondary",
      size: "normal",
    },
    ghost: {
      label: "Add condition",
      kind: "ghost",
      size: "normal",
    },
    borderless: {
      label: "Cancel",
      kind: "borderless",
      size: "normal",
    },
    muted: {
      label: "Secondary action",
      kind: "muted",
      size: "normal",
    },
    danger: {
      label: "Delete thread",
      kind: "danger",
      size: "normal",
    },
    dangerBorderless: {
      label: "Remove",
      kind: "danger-borderless",
      size: "normal",
    },
    tab: {
      label: "Changes",
      kind: "tab",
      size: "medium",
      active: true,
    },
    circle: {
      kind: "circle",
      size: "normal",
      ariaLabel: "Send message",
      label: "↑",
      active: true,
    },
    disabled: {
      label: "Saving…",
      kind: "primary",
      size: "normal",
      disabled: true,
    },
    menuOpen: {
      label: "Workspace",
      kind: "secondary",
      size: "normal",
      menuOpen: true,
    },
  },
  "input": {
    default: {
      value: "",
      placeholder: "Enter workspace name…",
      ariaLabel: "Workspace name",
      size: "normal",
    },
    small: {
      value: "main",
      placeholder: "Branch",
      ariaLabel: "Branch name",
      size: "small",
    },
    medium: {
      value: "openagents",
      placeholder: "Repository",
      ariaLabel: "Repository name",
      size: "medium",
    },
    large: {
      value: "",
      placeholder: "Search files, threads, or commands…",
      ariaLabel: "Search workspace",
      size: "large",
    },
    xlarge: {
      value: "",
      placeholder: "Name your project…",
      ariaLabel: "Project title",
      size: "xlarge",
    },
    monospace: {
      value: "0 9 * * 1-5",
      placeholder: "Cron schedule",
      ariaLabel: "Cron schedule",
      size: "normal",
      monospace: true,
    },
    invalid: {
      value: "invalid cron",
      placeholder: "Cron schedule",
      ariaLabel: "Invalid cron schedule",
      size: "normal",
      invalid: true,
    },
    disabled: {
      value: "/Users/openagents/workspace",
      ariaLabel: "Locked workspace path",
      size: "normal",
      disabled: true,
    },
  },
  "textarea": {
    default: {
      value: "",
      placeholder: "Describe what Autopilot should check on schedule…",
      ariaLabel: "Routine prompt",
      autoGrow: true,
    },
    filled: {
      value:
        "Review open pull requests awaiting my feedback.\nGroup urgent build failures first and keep the summary under six bullets.",
      ariaLabel: "Routine prompt",
      autoGrow: true,
    },
    monospace: {
      value: "git status --porcelain\ngit diff --stat origin/main",
      ariaLabel: "Local check script",
      autoGrow: true,
      monospace: true,
    },
    invalid: {
      value: "",
      placeholder: "Prompt is required…",
      ariaLabel: "Required prompt",
      autoGrow: true,
      invalid: true,
    },
    disabled: {
      value: "Read-only instructions locked by workspace policy.",
      ariaLabel: "Locked instructions",
      autoGrow: true,
      disabled: true,
    },
  },
  "menu": {
    default: {
      triggerLabel: "Actions",
      ariaLabel: "Thread actions",
      defaultOpen: true,
      items: [
        { id: "rename", label: "Rename thread", shortcut: "⌘R" },
        { id: "duplicate", label: "Duplicate thread", shortcut: "⌘D" },
        { id: "pin", label: "Pin to sidebar", selected: true },
        { id: "archive", label: "Archive", disabled: true },
        { id: "delete", label: "Delete thread", danger: true, separatorBefore: true },
      ],
    },
    withDescriptions: {
      triggerLabel: "Execution target",
      ariaLabel: "Execution target menu",
      defaultOpen: true,
      items: [
        {
          id: "auto-hybrid",
          label: "Auto (local + cloud)",
          description: "Runs locally when your Mac is awake, falling back to cloud.",
          selected: true,
        },
        {
          id: "paired-desktop",
          label: "Local Mac",
          description: "Executes strictly inside your local workspace and keychain.",
        },
        {
          id: "cloud-eve",
          label: "Cloud runner",
          description: "Runs on schedule even when your laptop is asleep.",
        },
      ],
    },
    selectDefault: {
      ariaLabel: "Execution target",
      value: "auto-hybrid",
      options: [
        {
          value: "auto-hybrid",
          label: "Auto (local + cloud)",
          description: "Prefers local Mac, falls back to cloud.",
        },
        {
          value: "paired-desktop",
          label: "Local Mac",
          description: "Runs strictly on your desktop.",
        },
        {
          value: "cloud-eve",
          label: "Cloud",
          description: "Runs on schedule in the cloud.",
        },
      ],
    },
  },
  "dialog": {
    default: {
      open: true,
      title: "Delete scheduled routine",
      description:
        "This stops future runs and removes the schedule from Autopilot. Past activity entries remain in the audit log.",
      paddingTier: "standard",
      bodyText: "Morning Brief (0 8 * * 1-5 · America/Chicago) will no longer run automatically.",
    },
    reduced: {
      open: true,
      title: "Workspace permissions",
      description: "Review active workspace boundaries before continuing.",
      paddingTier: "reduced",
      bodyText: "Local filesystem and keychain credentials remain scoped to this repository.",
    },
    compact: {
      open: true,
      title: "Rename thread",
      description: "Choose a concise label for the sidebar.",
      paddingTier: "compact",
      bodyText: "Changes sync immediately across connected clients.",
    },
    closed: {
      open: false,
      title: "Closed dialog",
      description: "Not rendered when closed.",
      paddingTier: "standard",
    },
  },
  "tooltip": {
    default: {
      content: "Runs a local check before waking Autopilot.",
      triggerLabel: "Local check",
      placement: "top",
      defaultOpen: true,
      interactive: true,
    },
    bottom: {
      content: "Press Enter to send or Shift+Enter for a newline.",
      triggerLabel: "Send shortcut",
      placement: "bottom",
      defaultOpen: true,
    },
    right: {
      content: "Saved locally and synced across devices.",
      triggerLabel: "Storage status",
      placement: "right",
      defaultOpen: true,
    },
  },
  "badge": {
    default: {
      label: "Local check",
      tone: "neutral",
    },
    success: {
      label: "Completed",
      tone: "success",
      dot: true,
    },
    warning: {
      label: "Quiet hours",
      tone: "warning",
      dot: true,
    },
    danger: {
      label: "Failed",
      tone: "danger",
      dot: true,
    },
    info: {
      label: "Cloud",
      tone: "info",
    },
    accent: {
      label: "Default",
      tone: "accent",
    },
    inlineChip: {
      label: "@ChatComposer.tsx",
      variant: "inline",
    },
    filterChip: {
      label: "Branch",
      detail: "main",
      variant: "filter",
      active: true,
      removable: true,
      onRemove: NOOP,
    },
  },
  "checkbox": {
    default: {
      checked: false,
      label: "Set as default persona",
      description: "Used automatically when starting new Autopilot conversations.",
    },
    checked: {
      checked: true,
      label: "Include local check command",
    },
    indeterminate: {
      checked: false,
      indeterminate: true,
      label: "Select all workspace repositories",
      description: "2 of 4 repositories currently selected.",
    },
    small: {
      checked: true,
      size: "small",
      label: "Compact density",
    },
    disabled: {
      checked: true,
      disabled: true,
      label: "Managed by workspace policy",
    },
  },
  "avatar": {
    default: {
      name: "Christopher David",
      size: "regular",
      status: "online",
    },
    micro: {
      name: "Alice",
      initials: "A",
      size: "micro",
    },
    tiny: {
      name: "OpenAgents",
      initials: "OA",
      size: "tiny",
    },
    small: {
      name: "Chief of Staff",
      initials: "CS",
      size: "small",
    },
    large: {
      name: "Code Reviewer",
      initials: "CR",
      size: "large",
      status: "online",
    },
    xlarge: {
      name: "Workspace Agent",
      initials: "WA",
      size: "xlarge",
      shape: "rounded",
    },
    huge: {
      name: "Autopilot",
      initials: "AP",
      size: "huge",
      status: "away",
    },
    wideInitials: {
      name: "Walter White",
      initials: "WW",
      size: "large",
    },
    threeChars: {
      name: "Operations",
      initials: "OPS",
      size: "large",
    },
    withImage: {
      name: "OpenAgents Preview",
      src: SAMPLE_IMAGE_DATA_URL,
      size: "xlarge",
      shape: "rounded",
      status: "online",
    },
  },
  "toast": {
    default: {
      title: "Routine saved",
      description: "Morning Brief will run weekdays at 08:00 America/Chicago.",
      tone: "neutral",
      dismissible: true,
      onClose: NOOP,
    },
    success: {
      title: "Secret stored in Keychain",
      description: "Saved stripe.secret_key locally without adding it to chat history.",
      tone: "success",
      dismissible: true,
      onClose: NOOP,
    },
    warning: {
      title: "Local Mac offline",
      description: "Scheduled routines will wait until your desktop reconnects.",
      tone: "warning",
      actionLabel: "Switch to cloud",
      onAction: NOOP,
      dismissible: true,
      onClose: NOOP,
    },
    danger: {
      title: "Routine run failed",
      description: "Nightly Dependency Audit exited with status 1 after 14.2s.",
      tone: "danger",
      actionLabel: "View log",
      onAction: NOOP,
      dismissible: true,
      onClose: NOOP,
    },
    aboveDialog: {
      title: "Copied to clipboard",
      description: "Elevated above active modal dialog.",
      tone: "info",
      aboveDialog: true,
      dismissible: true,
      onClose: NOOP,
    },
  },
  "theme-scope": {
    default: {
      preset: "dark",
    },
    dark: {
      preset: "dark",
    },
    darkHighContrast: {
      preset: "dark-hc",
    },
    light: {
      preset: "light",
    },
    lightHighContrast: {
      preset: "light-hc",
    },
    elevated: {
      scope: "elevated",
    },
    sub: {
      scope: "sub",
    },
    sidebar: {
      scope: "sidebar",
    },
    menu: {
      scope: "menu",
    },
    selected: {
      scope: "selected",
    },
    focus: {
      scope: "focus",
    },
    customSeed: {
      seed: {
        base: [8, 4, 245],
        accent: [76, 36, 198],
        contrast: 36,
      },
      format: "RGB",
    },
  },
  "switch": {
    default: {
      checked: false,
      ariaLabel: "Enable Morning Brief",
    },
    checked: {
      checked: true,
      ariaLabel: "Enable Morning Brief",
    },
    small: {
      checked: false,
      size: "small",
      ariaLabel: "Compact sidebar mode",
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
  "chat-markdown": {
    default: {
      text: RICH_MARKDOWN_SAMPLE,
    },
    streamingTable: {
      text: STREAMING_PARTIAL_TABLE_SAMPLE,
      streaming: true,
    },
    secretMasking: {
      text: SECRET_MASKING_SAMPLE,
    },
    fileLinks: {
      text: FILE_LINKS_SAMPLE,
    },
    thinking: {
      text: THINKING_TRACE_SAMPLE,
      variant: "thinking",
    },
  },
  "timeline-messages": {
    default: {
      messages: INTERLEAVED_CONVERSATION_MESSAGES,
      conversationId: "conv-8f41c9a2-001",
    },
    streaming: {
      messages: LIVE_STREAMING_MESSAGES,
      conversationId: "conv-8f41c9a2-002",
      activeRunId: "run-live-1",
    },
    todoProgress: {
      messages: TODO_PROGRESS_MESSAGES,
      conversationId: "conv-8f41c9a2-003",
      activeRunId: "run-todo-1",
    },
    askQuestion: {
      messages: ASK_QUESTION_MESSAGES,
      conversationId: "conv-8f41c9a2-004",
      onAnswerQuestion: NOOP,
    },
    interrupted: {
      messages: INTERRUPTED_MESSAGES,
      conversationId: "conv-8f41c9a2-005",
      onResumeInterrupted: NOOP,
    },
    midTurnError: {
      messages: MID_TURN_ERROR_MESSAGES,
      conversationId: "conv-8f41c9a2-006",
      onRetryMessage: NOOP,
    },
    autopilot: {
      messages: AUTOPILOT_TURN_MESSAGES,
      conversationId: "conv-autopilot-001",
    },
    empty: {
      messages: [],
      emptyTitle: "openagents",
      emptySubtitle: "Ask anything about this workspace, attach files, or run a command.",
    },
  },
  "composer-context-strip": {
    default: {
      attachments: SAMPLE_ATTACHMENTS,
      contextChips: SAMPLE_CONTEXT_CHIPS,
      queuedPrompts: SAMPLE_QUEUED_PROMPTS,
      onRemoveAttachment: NOOP,
      onRemoveContextChip: NOOP,
      onEditQueued: NOOP,
      onRemoveQueued: NOOP,
      onSendQueuedNow: NOOP,
    },
    filesAndImages: {
      attachments: SAMPLE_ATTACHMENTS,
      contextChips: SAMPLE_CONTEXT_CHIPS,
      onRemoveAttachment: NOOP,
      onRemoveContextChip: NOOP,
    },
    queuedPrompts: {
      queuedPrompts: SAMPLE_QUEUED_PROMPTS,
      onEditQueued: NOOP,
      onRemoveQueued: NOOP,
      onSendQueuedNow: NOOP,
    },
    combined: {
      attachments: SAMPLE_ATTACHMENTS,
      contextChips: SAMPLE_CONTEXT_CHIPS,
      queuedPrompts: SAMPLE_QUEUED_PROMPTS,
      onRemoveAttachment: NOOP,
      onRemoveContextChip: NOOP,
      onEditQueued: NOOP,
      onRemoveQueued: NOOP,
      onSendQueuedNow: NOOP,
    },
  },
  "composer-model-effort-picker": {
    default: SAMPLE_MODEL_PICKER_PROPS,
    openPicker: {
      ...SAMPLE_MODEL_PICKER_PROPS,
      defaultOpen: true,
    },
  },
  "chat-composer": {
    default: {
      value: "",
      placeholder: "Ask anything in openagents, @ to mention, / for actions",
      modelPickerProps: SAMPLE_MODEL_PICKER_PROPS,
      showEnvToggle: true,
      envMode: "local",
      onAttachFiles: NOOP,
      onChangeEnvMode: NOOP,
      onSubmit: NOOP,
    },
    multilineWithAttachments: {
      value:
        "Please audit the contrast ratios across our Coder Noir chat surfaces.\nFocus on secondary labels, metadata rows, and inline code badges.",
      attachments: SAMPLE_ATTACHMENTS,
      contextChips: SAMPLE_CONTEXT_CHIPS,
      modelPickerProps: SAMPLE_MODEL_PICKER_PROPS,
      onAttachFiles: NOOP,
      onRemoveAttachment: NOOP,
      onRemoveContextChip: NOOP,
      onSubmit: NOOP,
    },
    streamingQueueMode: {
      value: "After that finishes, verify the Storybook build output.",
      streaming: true,
      queuedPrompts: SAMPLE_QUEUED_PROMPTS,
      modelPickerProps: { ...SAMPLE_MODEL_PICKER_PROPS, disabled: true },
      onStop: NOOP,
      onQueueSubmit: NOOP,
      onRemoveQueued: NOOP,
      onSendQueuedNow: NOOP,
      onEditQueued: NOOP,
    },
    slashAndMentions: {
      value: "@packages/ui-kit/src/dom/Chat",
      slashCommands: SAMPLE_SLASH_COMMANDS,
      activeSlashIndex: 0,
      fileMentions: SAMPLE_FILE_MENTIONS,
      activeMentionIndex: 0,
      modelPickerProps: SAMPLE_MODEL_PICKER_PROPS,
      onSelectSlashCommand: NOOP,
      onSelectFileMention: NOOP,
      onSubmit: NOOP,
    },
    autopilot: {
      value: "Check my review-requested PRs and prepare a 5-bullet morning brief.",
      autopilotMode: true,
      onAttachFiles: NOOP,
      onSubmit: NOOP,
    },
  },
  "diff-viewer": {
    default: {
      filePath: "packages/design-tokens/src/diffTheme.ts",
      diff: SAMPLE_DIFF_TEXT,
      viewMode: "unified",
      showViewModeToggle: true,
      inlineWordDiff: true,
    },
    split: {
      filePath: "packages/design-tokens/src/diffTheme.ts",
      diff: SAMPLE_DIFF_TEXT,
      viewMode: "split",
      showViewModeToggle: true,
      inlineWordDiff: true,
    },
    findMatches: {
      filePath: "packages/design-tokens/src/diffTheme.ts",
      diff: SAMPLE_DIFF_TEXT,
      viewMode: "unified",
      showViewModeToggle: true,
      findQuery: "addedBg",
      activeMatchIndex: 1,
    },
    colorblind: {
      filePath: "packages/design-tokens/src/diffTheme.ts",
      diff: SAMPLE_DIFF_TEXT,
      viewMode: "unified",
      showViewModeToggle: true,
      colorblind: true,
    },
    differentiateWithoutColor: {
      filePath: "packages/design-tokens/src/diffTheme.ts",
      diff: SAMPLE_DIFF_TEXT,
      viewMode: "unified",
      showViewModeToggle: true,
      differentiateWithoutColor: true,
    },
    colorblindWithHatch: {
      filePath: "packages/design-tokens/src/diffTheme.ts",
      diff: SAMPLE_DIFF_TEXT,
      viewMode: "split",
      showViewModeToggle: true,
      colorblind: true,
      differentiateWithoutColor: true,
    },
    empty: {
      filePath: "packages/design-tokens/src/diffTheme.ts",
      diff: "",
      emptyMessage: "No textual diff preview.",
    },
  },
};

export const UI_KIT_FIXTURE_KEYS: readonly UiKitComponentId[] = Object.keys(
  UI_KIT_FIXTURES,
) as UiKitComponentId[];
