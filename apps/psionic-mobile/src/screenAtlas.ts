/**
 * Psionic Code Mobile — All Screens & Major States Wallboard (`/?atlas=1`).
 *
 * Renders every screen, tab, approval card, handoff banner, and bottom sheet of
 * `PsionicMobileApp` simultaneously on a single dark wallboard using isolated
 * `390×844` `/?preset=<id>` iPhone viewports backed by the live `PsionicMobileApp`
 * component (zero mock HTML drift; edits hot-reload across all 16 phones at once).
 */
import { Effect, Exit, Schema, Scope, Stream } from "effect"
import { Mount, UiSchema } from "effect/ui"
import { BrowserHost, Html } from "effect/ui/html"
import {
  ArcadeButton,
  ArcadeFrame,
  InlinePair,
  ThemeSwitcher,
  UiColorThemeId,
  WordSwitcher
} from "@openagentsinc/ui"
import {
  createInitialMobileOnboardingState
} from "./coalesceMobileOnboarding.ts"
import {
  type CatalogSessionRowView,
  type LiveApprovalView,
  type LiveSessionRowView,
  type MobileModel,
  PsionicMobileApp,
  type TranscriptItemView
} from "./App.ts"
import type {
  DiscoveredLanHost,
  HostDoctorReport,
  PairedHostSummary,
  PendingPairPreview
} from "./bridge.ts"
import type {
  CloudAccountSummaryView,
  DecryptedMirroredSessionView
} from "./cloudSource.ts"
import type { MobileFileDiff } from "./workbenchHelpers.ts"
import {
  DEFAULT_MOBILE_MODEL_ID,
  type ComposerAutocompleteItem,
  type MobileFsItem,
  type MobileGitStatusView,
  type MobileWorkspaceSummary
} from "./workspaceControls.ts"
import {
  buildBrowserZealotBenchReceipt,
  buildBrowserZealotProbe,
  ZEALOT_CONFIG_SHA256,
  ZEALOT_GATE_MODEL_ID,
  ZEALOT_TOTAL_BUNDLE_BYTES,
  ZEALOT_ZBPE_SHA256,
  ZEALOT_ZQ8_BYTES,
  ZEALOT_ZQ8_SHA256
} from "./zealotBrowserFallback.ts"
import {
  createInitialZealotGymState,
  ZEALOT_PLAYGROUND_PRESETS,
  ZEALOT_REDACT_PRESETS
} from "./zealotGym.ts"

export type AtlasGroup =
  | "all"
  | "pairing"
  | "inbox"
  | "thread"
  | "sheets"
  | "hosts"
  | "gym"
export type AtlasScale = "55" | "75" | "100"

const AtlasGroupSchema = Schema.Literals([
  "all",
  "pairing",
  "inbox",
  "thread",
  "sheets",
  "hosts",
  "gym"
])
const AtlasScaleSchema = Schema.Literals(["55", "75", "100"])

export interface MobileScreenPreset {
  readonly id: string
  readonly group: Exclude<AtlasGroup, "all">
  readonly title: string
  readonly stateLabel: string
  readonly model: MobileModel
}

const STUDIO_HOST: PairedHostSummary = {
  hostId: "host_studio",
  displayName: "Studio Mac",
  authority: "192.168.1.42:4096",
  platform: "darwin-arm64",
  version: "0.7.0",
  deviceId: "dev_iphone_1",
  expiresAt: "2028-01-01T00:00:00Z",
  activeUrl: "http://192.168.1.42:4096",
  activeRouteKind: "lan",
  rttMs: 3,
  reachability: "connected",
  candidateUrls: [
    { kind: "lan", url: "http://192.168.1.42:4096" },
    { kind: "tailscale", url: "http://100.88.14.9:4096" }
  ]
}

const WORKSTATION_HOST: PairedHostSummary = {
  hostId: "host_workstation",
  displayName: "Workstation",
  authority: "100.88.14.22:4096",
  platform: "linux-x64",
  version: "0.7.0",
  deviceId: "dev_iphone_1",
  expiresAt: "2028-01-01T00:00:00Z",
  activeUrl: "http://100.88.14.22:4096",
  activeRouteKind: "tailscale",
  rttMs: 18,
  reachability: "connected",
  candidateUrls: [{ kind: "tailscale", url: "http://100.88.14.22:4096" }]
}

const OFFLINE_HOST: PairedHostSummary = {
  hostId: "host_air",
  displayName: "Travel Air",
  authority: "192.168.1.91:4096",
  platform: "darwin-arm64",
  version: "0.7.0",
  deviceId: "dev_iphone_1",
  expiresAt: "2028-01-01T00:00:00Z",
  reachability: "offline",
  candidateUrls: [{ kind: "lan", url: "http://192.168.1.91:4096" }]
}

const SAMPLE_DIFF: MobileFileDiff = {
  file: "packages/ui/src/arcade/ArcadeFrame.ts",
  before: [
    "svg.append(",
    "  bgRect,",
    "  glowRect,",
    "  ...corners.map((c) => c.group),",
    "  ...edges.map((e) => e.group)",
    ")"
  ].join("\n"),
  after: [
    "svg.append(",
    "  ...corners.map((c) => c.group),",
    "  ...edges.map((e) => e.group),",
    "  bgRect,",
    "  glowRect",
    ")"
  ].join("\n"),
  additions: 4,
  deletions: 4,
  status: "modified"
}

const SAMPLE_PERMISSION_APPROVAL: LiveApprovalView = {
  approvalID: "appr_perm_1",
  sessionID: "ses_live_1",
  toolName: "Bash",
  summary: "pnpm --dir packages/ui test",
  rawArgs: JSON.stringify({
    command: "pnpm --dir packages/ui test -- --maxWorkers=4"
  }),
  reason: "Run unit and story verification suite",
  kind: "permission"
}

const SAMPLE_QUESTION_APPROVAL: LiveApprovalView = {
  approvalID: "appr_q_1",
  sessionID: "ses_live_2",
  toolName: "ask_question",
  summary: "Select deployment target",
  rawArgs: JSON.stringify({
    questions: [
      {
        header: "Target",
        question: "Which environment should receive build 6?",
        multiSelect: false,
        options: [
          { label: "TestFlight Internal", description: "Immediate team install" },
          { label: "Staging Simulator", description: "Local QA verification" }
        ]
      }
    ]
  }),
  kind: "question"
}

const SAMPLE_PLAN_APPROVAL: LiveApprovalView = {
  approvalID: "appr_plan_1",
  sessionID: "ses_live_3",
  toolName: "ExitPlanMode",
  summary: "Review implementation plan",
  rawArgs: JSON.stringify({
    plan: [
      "### Coalesce OTA Rollout",
      "- Verify Ed25519 signature in `#authority` Coax core",
      "- Stage content-addressed `zstd` delta blobs",
      "- Arm 2-strike rollback watchdog before swap"
    ].join("\n")
  }),
  kind: "plan"
}

const SAMPLE_LIVE_SESSIONS: ReadonlyArray<LiveSessionRowView> = [
  {
    hostId: "host_studio",
    hostName: "Studio Mac",
    sessionId: "ses_live_1",
    title: "Arcade frame z-order",
    status: "waiting_approval",
    model: "google/gemini-4-carbon",
    cwd: "~/work/openagents",
    updatedAt: "Just now",
    turns: 6,
    latestSeq: 42,
    pendingApprovals: [SAMPLE_PERMISSION_APPROVAL]
  },
  {
    hostId: "host_studio",
    hostName: "Studio Mac",
    sessionId: "ses_live_2",
    title: "Coax FTS5 catalog",
    status: "running",
    model: "google/gemini-4-carbon",
    cwd: "~/work/openagents",
    updatedAt: "1m",
    turns: 4,
    latestSeq: 28,
    pendingApprovals: []
  },
  {
    hostId: "host_workstation",
    hostName: "Workstation",
    sessionId: "ses_live_3",
    title: "PQ4A Metal bench",
    status: "idle",
    model: "google/gemini-4-neon",
    cwd: "~/work/psionic",
    updatedAt: "12m",
    turns: 9,
    latestSeq: 64,
    pendingApprovals: []
  }
]

const SAMPLE_CATALOG_SESSIONS: ReadonlyArray<CatalogSessionRowView> = [
  {
    hostId: "host_studio",
    hostName: "Studio Mac",
    catalogId: "cat_cc_1",
    harness: "claude-code",
    title: "ServerLink SSE reconnect",
    cwd: "~/work/openagents",
    model: "google/gemini-4-carbon",
    updatedAt: "8m",
    updatedAtMs: 1_766_000_000_000,
    turnCount: 5,
    messageCount: 12
  },
  {
    hostId: "host_studio",
    hostName: "Studio Mac",
    catalogId: "cat_cx_2",
    harness: "codex",
    title: "Wordiness lint baseline",
    cwd: "~/work/openagents",
    model: "google/gemini-helium",
    updatedAt: "34m",
    updatedAtMs: 1_765_998_000_000,
    turnCount: 3,
    messageCount: 7
  }
]

const SAMPLE_CLOUD_ACCOUNT: CloudAccountSummaryView = {
  loggedIn: true,
  accountId: "acct_oa_1",
  email: "chris@openagents.com",
  label: "chris@openagents.com",
  origin: "https://openagents.com",
  usdCreditsFormatted: "$48.50",
  balanceUsdMicros: 48_500_000,
  e2eeVaultUnlocked: true,
  keyEpoch: 3
}

const SAMPLE_MIRRORED_SESSION: DecryptedMirroredSessionView = {
  originHostId: "host_air",
  originSessionId: "ses_mirror_1",
  hostName: "Travel Air",
  platform: "darwin-arm64",
  harness: "psionic",
  title: "Flight sync checkpoint",
  cwd: "~/work/openagents",
  gitBranch: "main",
  model: "google/gemini-4-carbon",
  status: "idle",
  turns: 4,
  latestSeq: 19,
  updatedAt: "22m",
  updatedAtMs: 1_765_999_000_000,
  items: [
    { id: "m1", kind: "user", text: "Checkpoint mobile pairing spec before landing" },
    {
      id: "m2",
      kind: "assistant",
      text: "Saved encrypted OA3E v3 checkpoint. Tap **Continue in Cloud** while Travel Air is asleep."
    }
  ]
}

const SAMPLE_TRANSCRIPT: ReadonlyArray<TranscriptItemView> = [
  {
    id: "u_1",
    kind: "user",
    text: "Fix ArcadeFrame painter z-order and start the preview server",
    attachments: [
      {
        id: "att_1",
        kind: "image",
        fileName: "arwes-btn.png",
        mediaType: "image/png"
      }
    ]
  },
  {
    id: "t_1",
    kind: "tool",
    text: "Edit packages/ui/src/arcade/ArcadeFrame.ts",
    toolName: "Edit",
    toolStatus: "ok",
    fileDiff: SAMPLE_DIFF,
    toolOutput: "Updated painter order; dev server ready at http://localhost:5179/library"
  },
  {
    id: "a_1",
    kind: "assistant",
    streaming: true,
    text: [
      "Moved `bgRect` after `corners` and `edges` so the `surface950` interior masks the inner square edges into outer `cyan400` L-brackets:",
      "",
      "```ts",
      "svg.append(...corners, ...edges, bgRect, glowRect)",
      "```"
    ].join("\n")
  }
]

const SAMPLE_WORKSPACES: ReadonlyArray<MobileWorkspaceSummary> = [
  {
    path: "~/work/openagents",
    name: "openagents",
    branch: "main",
    isWorktree: false,
    updatedAt: "Now"
  },
  {
    path: "~/work/psionic",
    name: "psionic",
    branch: "main",
    isWorktree: false,
    updatedAt: "14m"
  }
]

const SAMPLE_FS_ENTRIES: ReadonlyArray<MobileFsItem> = [
  { name: "apps", path: "apps", kind: "dir" },
  { name: "packages", path: "packages", kind: "dir" },
  { name: "runtime", path: "runtime", kind: "dir" },
  { name: "AGENTS.md", path: "AGENTS.md", kind: "file", size: 12_480 },
  { name: "INVARIANTS.md", path: "INVARIANTS.md", kind: "file", size: 8_920 }
]

const SAMPLE_GIT_STATUS: MobileGitStatusView = {
  isRepo: true,
  branch: "main",
  ahead: 1,
  behind: 0,
  entries: [
    { path: "packages/ui/src/arcade/ArcadeFrame.ts", indexStatus: "M", worktreeStatus: " " },
    { path: "apps/psionic-mobile/src/App.ts", indexStatus: "M", worktreeStatus: " " }
  ]
}

const SAMPLE_AUTOCOMPLETE: ReadonlyArray<ComposerAutocompleteItem> = [
  {
    kind: "file",
    value: "packages/ui/src/arcade/ArcadeFrame.ts",
    label: "@ArcadeFrame.ts",
    muted: "packages/ui/src/arcade"
  },
  {
    kind: "file",
    value: "apps/psionic-mobile/src/App.ts",
    label: "@App.ts",
    muted: "apps/psionic-mobile/src"
  }
]

const SAMPLE_DOCTOR: HostDoctorReport = {
  hostId: "host_studio",
  stage1Issues: [],
  vpnActive: true,
  networkType: "Wi-Fi + Tailscale",
  probes: [
    {
      url: "http://192.168.1.42:4096",
      kind: "lan",
      status: "ok",
      rttMs: 3,
      detail: "Direct Wi-Fi socket verified"
    },
    {
      url: "http://100.88.14.9:4096",
      kind: "tailscale",
      status: "ok",
      rttMs: 18,
      detail: "MagicDNS peer reachable"
    }
  ]
}

const SAMPLE_LAN_HOSTS: ReadonlyArray<DiscoveredLanHost> = [
  {
    serverId: "srv_studio",
    hostName: "Studio Mac",
    version: "0.7.0",
    host: "192.168.1.42",
    port: 4096,
    url: "http://192.168.1.42:4096"
  },
  {
    serverId: "srv_mbp",
    hostName: "MacBook Pro",
    version: "0.7.0",
    host: "192.168.1.88",
    port: 4096,
    url: "http://192.168.1.88:4096"
  }
]

const SAMPLE_PAIR_PREVIEW: PendingPairPreview = {
  rawInput: "psioniccode://pair?c=code777&cc=ZX9012",
  authority: "192.168.1.42:4096",
  sanitizedName: "Studio Mac",
  code: "code777",
  confirmationCode: "ZX9012",
  redeemUrl: "http://192.168.1.42:4096/api/pair/redeem",
  candidateUrls: [
    { kind: "lan", url: "http://192.168.1.42:4096" },
    { kind: "tailscale", url: "http://100.88.14.9:4096" }
  ]
}

const SAMPLE_ZEALOT_STATUS = {
  modelId: ZEALOT_GATE_MODEL_ID,
  state: "loaded" as const,
  downloadedBytes: ZEALOT_TOTAL_BUNDLE_BYTES,
  totalBytes: ZEALOT_TOTAL_BUNDLE_BYTES,
  speedMbps: 74.2,
  sha256Verified: true,
  zq8Sha256: ZEALOT_ZQ8_SHA256,
  zbpeSha256: ZEALOT_ZBPE_SHA256,
  configSha256: ZEALOT_CONFIG_SHA256,
  storagePath: "Application Support/PsionicModels/zealot-gate-96m-q8-v1",
  excludedFromBackup: true,
  loaded: true,
  loadMs: 60.1,
  preferredBackend: "auto" as const,
  activeBackend: "metal-w8a8",
  device: "Apple A18 Pro GPU (Metal 4 W8A8)",
  metalAvailable: true,
  cleanMmapBytes: ZEALOT_ZQ8_BYTES,
  dirtyRssBytes: 108_422_144,
  gpuScratchBytes: 18_874_368,
  availHeadroomBytes: 2_684_354_560,
  thermalState: "nominal" as const,
  bgDrainCount: 1,
  gpuGateOpen: true,
  tCalComplete: 0.25,
  tCalDestructive: 0.25,
  tCalGate: 0.25
}

const SAMPLE_PLAYGROUND_INPUT =
  ZEALOT_PLAYGROUND_PRESETS.find((p) => p.id === "strided_5k")?.sampleInput ?? ""
const SAMPLE_PLAYGROUND_PROBE = buildBrowserZealotProbe({
  text: SAMPLE_PLAYGROUND_INPUT,
  preset: "strided_5k"
})

const SAMPLE_REDACT_INPUT = [
  ZEALOT_REDACT_PRESETS[0]!.sampleInput,
  ZEALOT_REDACT_PRESETS[3]!.sampleInput
].join("\n")
const SAMPLE_REDACT_PROBE = buildBrowserZealotProbe({
  text: SAMPLE_REDACT_INPUT,
  preset: "redact_secrets"
})

const SAMPLE_BENCH_RECEIPT = buildBrowserZealotBenchReceipt(true, false)

function basePresetModel(overrides: Partial<MobileModel>): MobileModel {
  return {
    uiMode: "full",
    activeTab: "inbox",
    interactiveMarked: true,
    fontsReady: true,
    loadingInbox: false,
    pairingBusy: false,
    sendingPrompt: false,
    continuingCatalog: false,
    statusNotice: undefined,
    errorNotice: undefined,
    hosts: [],
    selectedHostFilter: "all",
    inspectedHostId: undefined,
    pendingPairPreview: undefined,
    doctorReport: undefined,
    liveSessions: [],
    catalogSessions: [],
    cloudAccount: undefined,
    cloudAuthBusy: false,
    cloudAdvancedOpen: false,
    mirroredSessions: [],
    cloudSandboxSessions: [],
    continuingInCloud: false,
    activeSelectionKind: "none",
    activeHostId: undefined,
    activeSessionId: undefined,
    activeCatalogId: undefined,
    activeOriginHostId: undefined,
    activeOriginSessionId: undefined,
    activeContinuedConversationId: undefined,
    activeCloudConversationId: undefined,
    activeCloudCwd: undefined,
    activeCatalogControlMode: undefined,
    activeCatalogHarnessLabel: undefined,
    activeTitle: "Thread",
    activeSubtitle: "Studio Mac",
    activeStatus: "idle",
    activeLastSeq: 42,
    activeStreamId: undefined,
    transcriptItems: [],
    activeApprovals: [],
    followingTail: true,
    outboxTick: 0,
    viewportWidth: 390,
    diffDrawerOpen: false,
    diffDrawerLoading: false,
    diffScope: "all",
    diffFocusFile: undefined,
    diffBranch: "main",
    sessionDiffs: [SAMPLE_DIFF],
    questionSelections: {},
    settlingApprovalId: undefined,
    newThreadDrawerOpen: false,
    newThreadLoading: false,
    newThreadCreating: false,
    newThreadHostId: "host_studio",
    newThreadWorkspaces: [...SAMPLE_WORKSPACES],
    newThreadWorkspacePath: "~/work/openagents",
    newThreadUseWorktree: true,
    newThreadModel: DEFAULT_MOBILE_MODEL_ID,
    threadControlsOpen: false,
    threadControlsPanel: "config",
    activeModel: DEFAULT_MOBILE_MODEL_ID,
    availableModels: [
      "google/gemini-4-carbon",
      "google/gemini-4-neon",
      "google/gemini-helium"
    ],
    favoriteModels: ["google/gemini-4-carbon"],
    recentModels: ["google/gemini-4-neon"],
    modelPickerOpen: false,
    activeReasoningEffort: "high",
    activePermissionMode: "allow-all",
    fsPath: "",
    fsLoading: false,
    fsEntries: [...SAMPLE_FS_ENTRIES],
    activeFileRead: undefined,
    workspaceFilesCache: [
      "packages/ui/src/arcade/ArcadeFrame.ts",
      "apps/psionic-mobile/src/App.ts"
    ],
    workspaceFilesSessionId: "ses_live_1",
    gitLoading: false,
    gitStatus: SAMPLE_GIT_STATUS,
    ptyRunning: false,
    ptyOutput: "$ git status -sb\n## main...origin/main [ahead 1]\n M packages/ui/src/arcade/ArcadeFrame.ts",
    ptyNextOffset: 88,
    ptyExitCode: 0,
    autocompleteItems: [],
    autocompleteIndex: 0,
    draftAttachments: [],
    attachSourceDrawerOpen: false,
    lanDiscoveredHosts: [],
    lanScanning: false,
    lanSelectedServerId: undefined,
    openingPreviewPort: undefined,
    voiceSheetOpen: false,
    voiceState: {
      orbState: "idle",
      active: false,
      muted: false,
      aecEnabled: false,
      level: 0,
      bargeInCount: 0
    },
    clientMcpPrompt: undefined,
    clientMcpBusy: false,
    unpairedGymOpen: false,
    zealotGym: createInitialZealotGymState({ status: SAMPLE_ZEALOT_STATUS }),
    ...overrides
  }
}

export const MOBILE_SCREEN_PRESETS: ReadonlyArray<MobileScreenPreset> = [
  // 1. PAIRING GATE (4 states)
  {
    id: "pair-default",
    group: "pairing",
    title: "Pair landing",
    stateLabel: "Unpaired default",
    model: basePresetModel({})
  },
  {
    id: "pair-lan",
    group: "pairing",
    title: "LAN discovery",
    stateLabel: "mDNS hosts + code",
    model: basePresetModel({
      lanDiscoveredHosts: [...SAMPLE_LAN_HOSTS],
      lanSelectedServerId: "srv_studio"
    })
  },
  {
    id: "pair-confirm",
    group: "pairing",
    title: "Confirm host",
    stateLabel: "Code verification",
    model: basePresetModel({
      pendingPairPreview: SAMPLE_PAIR_PREVIEW
    })
  },
  {
    id: "pair-error",
    group: "pairing",
    title: "Pair error",
    stateLabel: "Expired code",
    model: basePresetModel({
      errorNotice: "Pairing code expired. Run psi pair again."
    })
  },

  // 2. INBOX (3 states)
  {
    id: "inbox-empty",
    group: "inbox",
    title: "Inbox empty",
    stateLabel: "Freshly paired",
    model: basePresetModel({
      activeTab: "inbox",
      hosts: [STUDIO_HOST],
      inspectedHostId: "host_studio"
    })
  },
  {
    id: "inbox-populated",
    group: "inbox",
    title: "Inbox active",
    stateLabel: "Approvals + harnesses",
    model: basePresetModel({
      activeTab: "inbox",
      hosts: [STUDIO_HOST, WORKSTATION_HOST, OFFLINE_HOST],
      inspectedHostId: "host_studio",
      liveSessions: [...SAMPLE_LIVE_SESSIONS],
      catalogSessions: [...SAMPLE_CATALOG_SESSIONS],
      cloudAccount: SAMPLE_CLOUD_ACCOUNT,
      mirroredSessions: [SAMPLE_MIRRORED_SESSION]
    })
  },
  {
    id: "inbox-new-thread",
    group: "inbox",
    title: "New thread sheet",
    stateLabel: "Workspace + worktree",
    model: basePresetModel({
      activeTab: "inbox",
      hosts: [STUDIO_HOST, WORKSTATION_HOST],
      liveSessions: [...SAMPLE_LIVE_SESSIONS],
      newThreadDrawerOpen: true
    })
  },

  // 3. THREAD & APPROVALS (5 states)
  {
    id: "thread-streaming",
    group: "thread",
    title: "Live streaming",
    stateLabel: "Diff + Preview + @file",
    model: basePresetModel({
      activeTab: "thread",
      hosts: [STUDIO_HOST],
      liveSessions: [...SAMPLE_LIVE_SESSIONS],
      activeSelectionKind: "live",
      activeHostId: "host_studio",
      activeSessionId: "ses_live_2",
      activeTitle: "Arcade frame z-order",
      activeSubtitle: "Studio Mac · main",
      activeStatus: "running",
      transcriptItems: [...SAMPLE_TRANSCRIPT],
      autocompleteItems: [...SAMPLE_AUTOCOMPLETE]
    })
  },
  {
    id: "thread-permission",
    group: "thread",
    title: "Tool permission",
    stateLabel: "Allow / Allow session",
    model: basePresetModel({
      activeTab: "thread",
      hosts: [STUDIO_HOST],
      liveSessions: [...SAMPLE_LIVE_SESSIONS],
      activeSelectionKind: "live",
      activeHostId: "host_studio",
      activeSessionId: "ses_live_1",
      activeTitle: "Arcade frame z-order",
      activeSubtitle: "Studio Mac · waiting",
      activeStatus: "waiting_approval",
      transcriptItems: SAMPLE_TRANSCRIPT.slice(0, 2),
      activeApprovals: [SAMPLE_PERMISSION_APPROVAL]
    })
  },
  {
    id: "thread-question",
    group: "thread",
    title: "Ask question",
    stateLabel: "Structured options",
    model: basePresetModel({
      activeTab: "thread",
      hosts: [STUDIO_HOST],
      activeSelectionKind: "live",
      activeHostId: "host_studio",
      activeSessionId: "ses_live_2",
      activeTitle: "TestFlight release",
      activeSubtitle: "Studio Mac · input needed",
      activeStatus: "waiting_approval",
      transcriptItems: [
        { id: "uq1", kind: "user", text: "Prepare 0.7.0 build 7 release" }
      ],
      activeApprovals: [SAMPLE_QUESTION_APPROVAL],
      questionSelections: {
        "appr_q_1:0": ["TestFlight Internal"]
      }
    })
  },
  {
    id: "thread-plan",
    group: "thread",
    title: "Plan approval",
    stateLabel: "Approve or revise",
    model: basePresetModel({
      activeTab: "thread",
      hosts: [STUDIO_HOST],
      activeSelectionKind: "live",
      activeHostId: "host_studio",
      activeSessionId: "ses_live_3",
      activeTitle: "Coalesce OTA rollout",
      activeSubtitle: "Studio Mac · plan review",
      activeStatus: "waiting_approval",
      transcriptItems: [
        { id: "up1", kind: "user", text: "Plan the PMU1 Ed25519 OTA rollout" }
      ],
      activeApprovals: [SAMPLE_PLAN_APPROVAL]
    })
  },
  {
    id: "thread-cloud-mirror",
    group: "thread",
    title: "Sleeping host",
    stateLabel: "Continue in Cloud",
    model: basePresetModel({
      activeTab: "thread",
      hosts: [STUDIO_HOST, OFFLINE_HOST],
      cloudAccount: SAMPLE_CLOUD_ACCOUNT,
      mirroredSessions: [SAMPLE_MIRRORED_SESSION],
      activeSelectionKind: "cloud_mirror",
      activeOriginHostId: "host_air",
      activeOriginSessionId: "ses_mirror_1",
      activeTitle: "Flight sync checkpoint",
      activeSubtitle: "Travel Air · Sleeping",
      activeStatus: "idle",
      transcriptItems: [
        { id: "cm1", kind: "user", text: "Checkpoint mobile pairing spec before landing" },
        {
          id: "cm2",
          kind: "assistant",
          text: "Saved encrypted OA3E v3 checkpoint. Tap **Continue in Cloud** while Travel Air is asleep."
        }
      ]
    })
  },

  // 4. SHEETS & EXTERNAL HANDOFF (3 states)
  {
    id: "sheet-external-cli",
    group: "sheets",
    title: "External CLI tail",
    stateLabel: "Resume or Fork",
    model: basePresetModel({
      activeTab: "thread",
      hosts: [STUDIO_HOST],
      catalogSessions: [...SAMPLE_CATALOG_SESSIONS],
      activeSelectionKind: "catalog",
      activeHostId: "host_studio",
      activeCatalogId: "cat_cc_1",
      activeCatalogControlMode: "handoff_ready",
      activeCatalogHarnessLabel: "Claude Code",
      activeTitle: "ServerLink SSE reconnect",
      activeSubtitle: "Studio Mac · Claude Code",
      activeStatus: "idle",
      transcriptItems: [
        { id: "ec1", kind: "user", text: "Audit Last-Event-ID cursor replay" },
        {
          id: "ec2",
          kind: "assistant",
          text: "Verified monotonic SQLite sequence cursor across LAN -> Tailscale handoff."
        }
      ]
    })
  },
  {
    id: "sheet-diff-drawer",
    group: "sheets",
    title: "Changes drawer",
    stateLabel: "Syntax DiffView",
    model: basePresetModel({
      activeTab: "thread",
      hosts: [STUDIO_HOST],
      activeSelectionKind: "live",
      activeHostId: "host_studio",
      activeSessionId: "ses_live_1",
      activeTitle: "Arcade frame z-order",
      activeSubtitle: "Studio Mac · main",
      transcriptItems: [...SAMPLE_TRANSCRIPT],
      diffDrawerOpen: true
    })
  },
  {
    id: "sheet-thread-controls",
    group: "sheets",
    title: "Thread options",
    stateLabel: "Config / Files / Git / PTY",
    model: basePresetModel({
      activeTab: "thread",
      hosts: [STUDIO_HOST],
      activeSelectionKind: "live",
      activeHostId: "host_studio",
      activeSessionId: "ses_live_1",
      activeTitle: "Arcade frame z-order",
      activeSubtitle: "Studio Mac · main",
      transcriptItems: [...SAMPLE_TRANSCRIPT],
      threadControlsOpen: true,
      threadControlsPanel: "files"
    })
  },
  {
    id: "sheet-attach",
    group: "sheets",
    title: "Attach sheet",
    stateLabel: "Photos / Camera / Files",
    model: basePresetModel({
      activeTab: "thread",
      hosts: [STUDIO_HOST],
      activeSelectionKind: "live",
      activeHostId: "host_studio",
      activeSessionId: "ses_live_1",
      activeTitle: "Arcade frame z-order",
      activeSubtitle: "Studio Mac · main",
      transcriptItems: SAMPLE_TRANSCRIPT.slice(0, 2),
      attachSourceDrawerOpen: true
    })
  },

  // 5. HOSTS & ROUTE DOCTOR (2 states)
  {
    id: "hosts-doctor",
    group: "hosts",
    title: "Hosts & Doctor",
    stateLabel: "Routes + Cloud sync",
    model: basePresetModel({
      activeTab: "hosts",
      hosts: [STUDIO_HOST, WORKSTATION_HOST, OFFLINE_HOST],
      inspectedHostId: "host_studio",
      doctorReport: SAMPLE_DOCTOR,
      cloudAccount: SAMPLE_CLOUD_ACCOUNT,
      mirroredSessions: [SAMPLE_MIRRORED_SESSION]
    })
  },
  {
    id: "hosts-health-panel",
    group: "hosts",
    title: "Host Health",
    stateLabel: "Pressure + Quotas + Tasks",
    model: basePresetModel({
      activeTab: "hosts",
      hosts: [STUDIO_HOST, WORKSTATION_HOST],
      inspectedHostId: "host_studio",
      hostResources: {
        level: "WARN",
        footprintBytes: 24_800_000_000,
        totalBytes: 34_359_738_368,
        availableBytes: 4_200_000_000,
        swapUsedBytes: 1_200_000_000,
        processes: [],
        quotas: [
          { label: "Gemini 4", usedPct: 68, resetAtMs: Date.now() + 3_600_000 }
        ]
      },
      hostScheduledTasks: [
        {
          id: "task-nightly-audit",
          expression: "0 3 * * *",
          label: "Nightly audit",
          prompt: "Run nightly audit checks",
          scope: "durable",
          enabled: true,
          gated: true,
          zeroTokenGated: true,
          approvalStatus: "approved",
          nextFireAtMs: Date.now() + 3_600_000
        }
      ],
      hostHealthAdvancedOpen: true
    })
  },

  // 6. UX & WORKBENCH WAVE (GH-15060–GH-15069)
  {
    id: "inbox-shelves-search",
    group: "inbox",
    title: "Inbox Shelves",
    stateLabel: "Search + Undo + Pressure",
    model: basePresetModel({
      activeTab: "inbox",
      hosts: [STUDIO_HOST, WORKSTATION_HOST],
      liveSessions: SAMPLE_LIVE_SESSIONS,
      inboxSearchQuery: "arcade",
      hostResources: {
        level: "WARN",
        footprintBytes: 22_000_000_000,
        totalBytes: 34_359_738_368,
        availableBytes: 5_100_000_000,
        swapUsedBytes: 0,
        processes: [],
        quotas: []
      },
      undoTriage: {
        rowKey: "host_studio::sess_live_1",
        sessionId: "sess_live_1",
        hostId: "host_studio",
        title: "Refine ArcadeFrame glow",
        action: "archive",
        previousTriageState: "active",
        expiresAtMs: Date.now() + 60_000
      }
    })
  },
  {
    id: "thread-tool-batch",
    group: "thread",
    title: "Tool Batch",
    stateLabel: "Grouped reads + 2-row bar",
    model: basePresetModel({
      activeTab: "thread",
      activeSelectionKind: "live",
      activeHostId: "host_studio",
      activeSessionId: "sess_live_1",
      activeTitle: "Refine ArcadeFrame glow",
      activeSubtitle: "Studio Mac · Running",
      activeStatus: "running",
      hosts: [STUDIO_HOST],
      transcriptItems: [
        { id: "u1", kind: "user", text: "Inspect the UI kit and tighten padding." },
        { id: "tc1", kind: "tool", toolName: "Read", toolStatus: "ok", durationMs: 420, text: "packages/ui/src/arcade/ArcadeFrame.ts" },
        { id: "tc2", kind: "tool", toolName: "Grep", toolStatus: "ok", durationMs: 680, text: "glowRect in packages/ui" },
        { id: "tc3", kind: "tool", toolName: "Read", toolStatus: "ok", durationMs: 310, text: "apps/psionic-mobile/src/styles.css" },
        {
          id: "sys_cmp_1",
          kind: "system",
          systemKind: "compaction",
          text: "Context compacted · 128k -> 34k",
          detailText: "Summarized 18 earlier exploration steps to keep prompt cache warm."
        },
        {
          id: "tc4",
          kind: "tool",
          toolName: "Run",
          toolStatus: "running",
          startedAtMs: Date.now() - 14_000,
          text: "pnpm --dir apps/psionic-mobile test"
        }
      ],
      composerDraft: "Also check mobile hit targets"
    })
  },
  {
    id: "diff-review-inline",
    group: "sheets",
    title: "Diff Review",
    stateLabel: "Comments + Hide tests",
    model: basePresetModel({
      activeTab: "thread",
      activeSelectionKind: "live",
      activeHostId: "host_studio",
      activeSessionId: "sess_live_1",
      activeTitle: "Refine ArcadeFrame glow",
      activeSubtitle: "Studio Mac",
      hosts: [STUDIO_HOST],
      diffDrawerOpen: true,
      diffBranch: "feat/arcade-frame",
      sessionDiffs: [SAMPLE_DIFF],
      diffReview: {
        comments: [
          {
            id: "cmt-1",
            path: SAMPLE_DIFF.file,
            side: "new",
            startLine: 2,
            endLine: 3,
            hunkContext: "+ glowRect,",
            body: "Keep stroke width at 1px on OLED.",
            createdAtMs: Date.now()
          }
        ],
        selectedRange: undefined,
        draftText: "",
        editingCommentId: undefined,
        hideTests: true,
        activeFileIndex: 0,
        activeTurnIndex: undefined,
        nextSeq: 2
      }
    })
  },
  {
    id: "sheet-terminal-vt",
    group: "sheets",
    title: "Terminal VT",
    stateLabel: "92dvh sheet + Key bar",
    model: basePresetModel({
      activeTab: "thread",
      activeSelectionKind: "live",
      activeHostId: "host_studio",
      activeSessionId: "sess_live_1",
      activeTitle: "Refine ArcadeFrame glow",
      activeSubtitle: "Studio Mac",
      hosts: [STUDIO_HOST],
      terminalVtOpen: true
    })
  },
  {
    id: "sheet-git-writeback",
    group: "sheets",
    title: "Git Writeback",
    stateLabel: "Commit + Push + PR",
    model: basePresetModel({
      activeTab: "thread",
      activeSelectionKind: "live",
      activeHostId: "host_studio",
      activeSessionId: "sess_live_1",
      activeTitle: "Refine ArcadeFrame glow",
      activeSubtitle: "Studio Mac",
      hosts: [STUDIO_HOST],
      diffDrawerOpen: true,
      diffBranch: "feat/mobile-workbench",
      gitCommitMessage: "Tighten mobile composer bar",
      gitPr: {
        number: 15066,
        title: "Mobile git writeback panel",
        url: "https://github.com/OpenAgentsInc/openagents/pull/15066",
        state: "open",
        ciRollup: "passing"
      }
    })
  },
  {
    id: "sheet-subagents",
    group: "sheets",
    title: "Subagents",
    stateLabel: "Live inspector drawer",
    model: basePresetModel({
      activeTab: "thread",
      activeSelectionKind: "live",
      activeHostId: "host_studio",
      activeSessionId: "sess_live_1",
      activeTitle: "Refine ArcadeFrame glow",
      activeSubtitle: "Studio Mac · Running",
      activeStatus: "running",
      hosts: [STUDIO_HOST],
      subagentDrawerOpen: true,
      subagents: [
        {
          taskId: "sub-1",
          kind: "code",
          role: "Diff Reviewer",
          status: "running",
          startedAtMs: Date.now() - 12_000,
          tailPreview: "Checking token usage in styles.css..."
        },
        {
          taskId: "sub-2",
          kind: "test",
          role: "Typecheck Verifier",
          status: "ok",
          startedAtMs: Date.now() - 45_000,
          endedAtMs: Date.now() - 18_000,
          summary: "0 errors"
        }
      ]
    })
  },

  // 7. ZEALOT GYM (4 states: Control, Playground, Redact, Bench)
  {
    id: "zealot-gym-control",
    group: "gym",
    title: "Zealot Control",
    stateLabel: "Offline lifecycle + RSS",
    model: basePresetModel({
      activeTab: "gym",
      unpairedGymOpen: true,
      hosts: [],
      zealotGym: createInitialZealotGymState({
        subView: "control",
        status: SAMPLE_ZEALOT_STATUS,
        leakDrillReceipt: SAMPLE_BENCH_RECEIPT.leakDrill
      })
    })
  },
  {
    id: "zealot-gym-playground",
    group: "gym",
    title: "Zealot Playground",
    stateLabel: "Dominance + 5K stride",
    model: basePresetModel({
      activeTab: "gym",
      hosts: [STUDIO_HOST],
      zealotGym: createInitialZealotGymState({
        subView: "playground",
        status: SAMPLE_ZEALOT_STATUS,
        playgroundPresetId: "strided_5k",
        playgroundInput: SAMPLE_PLAYGROUND_INPUT,
        shuffleCount: 2,
        liveShuffleMaxDelta: 0,
        probeResult: SAMPLE_PLAYGROUND_PROBE
      })
    })
  },
  {
    id: "zealot-gym-redact",
    group: "gym",
    title: "Zealot Redact",
    stateLabel: "7-tag BIO scrub",
    model: basePresetModel({
      activeTab: "gym",
      hosts: [STUDIO_HOST],
      zealotGym: createInitialZealotGymState({
        subView: "redact",
        status: SAMPLE_ZEALOT_STATUS,
        redactPresetId: "aws_openai",
        redactInput: SAMPLE_REDACT_INPUT,
        redactResult: SAMPLE_REDACT_PROBE
      })
    })
  },
  {
    id: "zealot-gym-bench",
    group: "gym",
    title: "Zealot Bench",
    stateLabel: "Metal vs NEON + Rung -1",
    model: basePresetModel({
      activeTab: "gym",
      hosts: [STUDIO_HOST],
    zealotGym: createInitialZealotGymState({
      subView: "bench",
      status: SAMPLE_ZEALOT_STATUS,
      benchReceipt: SAMPLE_BENCH_RECEIPT,
      leakDrillReceipt: SAMPLE_BENCH_RECEIPT.leakDrill
    })
  })
  },
  // 7. COALESCE 3-PATH ONBOARDING, REMOTE QUICKSTART & OFFLINE WI-FI (#15127 — 6 states)
  {
    id: "onboarding-cloud",
    group: "pairing",
    title: "Cloud setup",
    stateLabel: "$5.00 free credits",
    model: basePresetModel({
      coalesceOnboardingOpen: true,
      coalesceOnboarding: createInitialMobileOnboardingState({ selectedPath: "cloud" })
    })
  },
  {
    id: "onboarding-pair",
    group: "pairing",
    title: "Pair computer",
    stateLabel: "LAN + QR + Quickstart",
    model: basePresetModel({
      coalesceOnboardingOpen: true,
      lanDiscoveredHosts: [...SAMPLE_LAN_HOSTS],
      coalesceOnboarding: createInitialMobileOnboardingState({ selectedPath: "pair" })
    })
  },
  {
    id: "onboarding-remote-quickstart",
    group: "hosts",
    title: "Remote Quickstart",
    stateLabel: "Downloading PQ4A 58%",
    model: basePresetModel({
      activeTab: "hosts",
      hosts: [STUDIO_HOST],
      inspectedHostId: "host_studio",
      coalesceOnboarding: createInitialMobileOnboardingState({
        selectedPath: "pair",
        remoteQuickstart: {
          hostId: "host_studio",
          hostName: "Studio Mac",
          hardwareTier: "pq4a-ready",
          recommendedPackId: "pq4a-1224-zeratul-3tier",
          recommendedPackName: "PQ4A 1224",
          netDownloadGiB: 7.4,
          reusableSavedGiB: 1.2,
          s2Loaded: false,
          activeJobId: "job_qs_1",
          jobStage: "models",
          jobPercent: 58,
          pushArmed: true,
          busy: false,
          error: null
        }
      })
    })
  },
  {
    id: "onboarding-offline-wifi",
    group: "pairing",
    title: "Offline Wi-Fi",
    stateLabel: "Wi-Fi ready (919 MiB)",
    model: basePresetModel({
      coalesceOnboardingOpen: true,
      coalesceOnboarding: createInitialMobileOnboardingState({
        selectedPath: "offline",
        network: "wifi",
        offlineInstalled: false
      })
    })
  },
  {
    id: "onboarding-offline-cellular",
    group: "pairing",
    title: "Cellular guard",
    stateLabel: "Wi-Fi required",
    model: basePresetModel({
      coalesceOnboardingOpen: true,
      coalesceOnboarding: createInitialMobileOnboardingState({
        selectedPath: "offline",
        network: "cellular",
        allowCellularOverride: false,
        offlineInstalled: false
      })
    })
  },
  {
    id: "onboarding-offline-ready",
    group: "pairing",
    title: "Offline ready",
    stateLabel: "Airplane S1+S1.5+S2",
    model: basePresetModel({
      coalesceOnboardingOpen: true,
      coalesceOnboarding: createInitialMobileOnboardingState({
        selectedPath: "offline",
        network: "airplane",
        offlineInstalled: true
      })
    })
  }
]

export function findMobileScreenPreset(id: string): MobileScreenPreset | undefined {
  if (id === "zealot-gym") {
    return MOBILE_SCREEN_PRESETS.find((item) => item.id === "zealot-gym-control")
  }
  return MOBILE_SCREEN_PRESETS.find((item) => item.id === id)
}

const GROUP_HEADINGS: ReadonlyArray<{
  readonly group: Exclude<AtlasGroup, "all">
  readonly label: string
}> = [
  { group: "pairing", label: "Pairing" },
  { group: "inbox", label: "Inbox" },
  { group: "thread", label: "Thread & Approvals" },
  { group: "sheets", label: "Handoffs & Sheets" },
  { group: "hosts", label: "Hosts & Diagnostics" },
  { group: "gym", label: "Zealot Gym" }
]

const AtlasModel = Schema.Struct({
  group: AtlasGroupSchema,
  scale: AtlasScaleSchema,
  theme: UiColorThemeId,
  focusedPresetId: Schema.optional(Schema.String)
})

const AtlasMsg = UiSchema.TaggedEnum({
  SelectGroup: { group: AtlasGroupSchema },
  SelectScale: { scale: AtlasScaleSchema },
  SelectTheme: { theme: UiColorThemeId },
  FocusPreset: { presetId: Schema.optional(Schema.String) }
})

const PHONE_W = 390
const PHONE_H = 844

const ATLAS_IFRAME_SRCDOC =
  '<!doctype html><html lang="en" data-color-theme="arcade"><head><meta charset="utf-8" /></head><body><div id="app"></div></body></html>'

function syncParentHeadStylesIntoIframe(iframeDoc: Document): void {
  if (typeof window === "undefined" || typeof document === "undefined") return
  const head = iframeDoc.head
  if (!head) return
  iframeDoc.documentElement.setAttribute("data-color-theme", "arcade")
  iframeDoc.documentElement.style.cssText = document.documentElement.style.cssText

  let baseEl = head.querySelector("base")
  if (!baseEl) {
    baseEl = iframeDoc.createElement("base")
    baseEl.href = window.location.href
    head.prepend(baseEl)
  }

  for (const prev of Array.from(head.querySelectorAll("[data-atlas-synced-style]"))) {
    prev.remove()
  }
  for (const node of Array.from(document.head.querySelectorAll('style, link[rel="stylesheet"]'))) {
    const clone = node.cloneNode(true) as HTMLElement
    clone.setAttribute("data-atlas-synced-style", "true")
    head.appendChild(clone)
  }
}

const AttachAtlasPhoneViewport = Mount.makeStream(
  "psionic-mobile/AttachAtlasPhoneViewport",
  {
    args: {
      presetId: Schema.String
    }
  },
  (hostEl: HTMLElement, { presetId }) =>
    Stream.callback<never>(() =>
      Effect.acquireRelease(
        Effect.sync(() => {
          if (
            typeof window === "undefined" ||
            typeof document === "undefined" ||
            typeof HTMLIFrameElement === "undefined" ||
            !(hostEl instanceof HTMLIFrameElement)
          ) {
            return () => {}
          }
          const preset = findMobileScreenPreset(presetId)
          if (!preset) return () => {}

          let disposed = false
          let mountedAppEl: HTMLElement | null = null
          let childScope: Scope.Closeable | undefined
          let headObserver: MutationObserver | null = null

          const mountIntoIframe = () => {
            if (disposed) return
            const iframeDoc = hostEl.contentDocument
            if (!iframeDoc) return
            const appEl = iframeDoc.getElementById("app")
            if (!appEl || mountedAppEl === appEl) return
            mountedAppEl = appEl

            syncParentHeadStylesIntoIframe(iframeDoc)

            if (typeof MutationObserver !== "undefined" && headObserver === null) {
              headObserver = new MutationObserver(() => {
                if (!disposed && hostEl.contentDocument) {
                  syncParentHeadStylesIntoIframe(hostEl.contentDocument)
                }
              })
              headObserver.observe(document.head, {
                childList: true,
                subtree: true,
                characterData: true
              })
            }

            if (childScope !== undefined) {
              void Effect.runPromise(Scope.close(childScope, Exit.void))
            }
            const nextScope = Scope.makeUnsafe()
            childScope = nextScope
            void Effect.runPromise(
              BrowserHost.mountEffect(
                PsionicMobileApp,
                { presetModel: preset.model },
                appEl
              ).pipe(Scope.provide(nextScope))
            )
          }

          hostEl.addEventListener("load", mountIntoIframe)
          mountIntoIframe()

          return () => {
            disposed = true
            hostEl.removeEventListener("load", mountIntoIframe)
            headObserver?.disconnect()
            headObserver = null
            if (childScope !== undefined) {
              const closing = childScope
              childScope = undefined
              void Effect.runPromise(Scope.close(closing, Exit.void))
            }
          }
        }),
        (cleanup) => Effect.sync(cleanup)
      )
    )
)

function scaleFactor(scale: AtlasScale): number {
  if (scale === "55") return 0.56
  if (scale === "75") return 0.75
  return 1
}

export const PsionicMobileScreenAtlas = Html.component({
  name: "PsionicMobileScreenAtlas",
  props: Schema.Struct({}),
  model: AtlasModel,
  message: AtlasMsg,
  restore: false
}).make({
  init: ($) =>
    $.set({
      group: "all",
      scale: "55",
      theme: "psionic",
      focusedPresetId: undefined
    }),
  update: {
    SelectGroup: ($, { group }) => $.set({ ...$.model, group, focusedPresetId: undefined }),
    SelectScale: ($, { scale }) => $.set({ ...$.model, scale }),
    SelectTheme: ($, { theme }) => $.set({ ...$.model, theme }),
    FocusPreset: ($, { presetId }) => $.set({ ...$.model, focusedPresetId: presetId })
  },
  view: (h, model) => {
    const focused =
      model.focusedPresetId !== undefined
        ? findMobileScreenPreset(model.focusedPresetId)
        : undefined
    const factor = scaleFactor(model.scale)
    const scaledW = Math.round(PHONE_W * factor)
    const scaledH = Math.round(PHONE_H * factor)

    const visibleGroups =
      model.group === "all"
        ? GROUP_HEADINGS
        : GROUP_HEADINGS.filter((g) => g.group === model.group)

    const renderPhoneCard = (preset: MobileScreenPreset, overrideScale?: number) => {
      const f = overrideScale ?? factor
      const w = Math.round(PHONE_W * f)
      const hPx = Math.round(PHONE_H * f)
      const isFocused = focused?.id === preset.id

      return h.article
        .key(preset.id)
        .class("pm-atlas-card")
        .attrs({
          "data-group": preset.group,
          "data-testid": `atlas-card-${preset.id}`
        })
        .style({ width: `${w}px` })
        .children(
          h.header.class("pm-atlas-card-head").children(
            InlinePair(h, {
              primary: preset.title,
              muted: preset.stateLabel
            }),
            ArcadeButton(h, {
              preset: "hud",
              size: "xs",
              onClick: AtlasMsg.FocusPreset({
                presetId: isFocused ? undefined : preset.id
              }),
              testId: `atlas-focus-${preset.id}`,
              text: isFocused ? "Grid" : "1:1"
            })
          ),
          h.div
            .class("pm-atlas-device")
            .style({ width: `${w}px`, height: `${hPx}px` })
            .children(
              h.iframe
                .class("pm-atlas-iframe")
                .attrs({
                  title: `${preset.title} — ${preset.stateLabel}`,
                  srcdoc: ATLAS_IFRAME_SRCDOC,
                  "data-testid": `atlas-iframe-${preset.id}`
                })
                .style({
                  width: `${PHONE_W}px`,
                  height: `${PHONE_H}px`,
                  transform: `scale(${f.toFixed(4)})`
                })
                .onMount(
                  AttachAtlasPhoneViewport({ presetId: preset.id }).pipe(
                    Mount.map((never) => never)
                  )
                )
            )
        )
    }

    return h.div
      .class("pm-atlas-root")
      .attrs({
        "data-color-theme": model.theme,
        "data-scale": model.scale,
        "data-testid": "psionic-mobile-atlas"
      })
      .children(
        h.header.class("pm-atlas-bar").children(
          h.div.class("pm-atlas-brand").children(
            h.h1
              .class("pm-title oa-arcade-wordmark")
              .attrs({ "data-accent-font": "true" })
              .children("Psionic Code"),
            InlinePair(h, {
              primary: "Screen atlas",
              muted: `${MOBILE_SCREEN_PRESETS.length} states`
            })
          ),
          h.div.class("pm-atlas-controls").children(
            h.div
              .class("pm-atlas-filter-row")
              .attrs({
                role: "group",
                "aria-label": "Surface group",
                "data-testid": "atlas-group-filter"
              })
              .children(
                (
                  [
                    { value: "all", label: "All" },
                    { value: "pairing", label: "Pairing" },
                    { value: "inbox", label: "Inbox" },
                    { value: "thread", label: "Thread" },
                    { value: "sheets", label: "Sheets" },
                    { value: "hosts", label: "Hosts" },
                    { value: "gym", label: "Gym" }
                  ] as const
                ).map((item) =>
                  ArcadeButton(h, {
                    key: item.value,
                    preset: "hud",
                    size: "xs",
                    selected: model.group === item.value,
                    onClick: AtlasMsg.SelectGroup({ group: item.value }),
                    testId: `atlas-group-${item.value}`,
                    text: item.label
                  })
                )
              ),
            WordSwitcher(h, {
              label: "Zoom scale",
              words: [
                { value: "55", word: "55%" },
                { value: "75", word: "75%" },
                { value: "100", word: "100%" }
              ],
              value: model.scale,
              onSelect: (scale) => AtlasMsg.SelectScale({ scale }),
              testId: "atlas-scale-switcher"
            }),
            ThemeSwitcher(h, {
              key: "atlas-theme-switcher",
              value: model.theme,
              size: "sm",
              syncDocument: false,
              persist: false,
              label: "Color theme",
              testId: "atlas-theme-switcher",
              onChange: (theme) => AtlasMsg.SelectTheme({ theme })
            })
          )
        ),
        focused !== undefined
          ? h.section
              .class("pm-atlas-focus-stage")
              .attrs({ "data-testid": "atlas-focus-stage" })
              .children(
                ArcadeFrame(h, {
                  internalSquareSize: 16,
                  className: "pm-arcade-panel",
                  children: renderPhoneCard(focused, 1)
                })
              )
          : h.main
              .class("pm-atlas-sections")
              .style({
                "--atlas-card-w": `${scaledW}px`,
                "--atlas-card-h": `${scaledH}px`
              })
              .children(
                visibleGroups.map((section) => {
                  const items = MOBILE_SCREEN_PRESETS.filter(
                    (p) => p.group === section.group
                  )
                  return h.section
                    .key(section.group)
                    .class("pm-atlas-section")
                    .attrs({ "data-testid": `atlas-section-${section.group}` })
                    .children(
                      h.div.class("pm-atlas-section-head").children(
                        h.h2.class("pm-atlas-section-title").children(section.label),
                        h.span
                          .class("pm-atlas-section-count")
                          .children(`${items.length}`)
                      ),
                      h.div
                        .class("pm-atlas-grid")
                        .children(items.map((preset) => renderPhoneCard(preset)))
                    )
                })
              )
      )
  }
})
