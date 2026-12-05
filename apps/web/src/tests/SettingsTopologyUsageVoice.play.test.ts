// @vitest-environment happy-dom
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, expect, it } from "@effect/vitest"
import { afterEach, beforeEach } from "vitest"
import { setWebExtendedWorkspaceUiForTests } from "@openagentsinc/shared/workspace-flags.ts"
import { Effect, Layer, Redacted, Schema } from "effect"
import { TestClock } from "effect/testing"
import { DiagnosticsSettingsPanel } from "../client/components/DiagnosticsSettingsPanel.ts"
import { EnvironmentsPage } from "../client/pages/EnvironmentsPage.ts"
import { SettingsPage, type SettingsSection } from "../client/pages/SettingsPage.ts"
import {
  DiagnosticsQuery,
  UpdateOtlpConfigCommand
} from "../client/queries/DiagnosticsQueries.ts"
import { MobilePushQueriesSsr } from "../client/queries/MobilePushQueries.ts"
import { ProviderAccountQueriesSsr } from "../client/queries/ProviderAccountQueries.ts"
import { BriefingsQueriesSsr } from "../client/queries/BriefingQueries.ts"
import { BrowserSessionQueriesSsr } from "../client/queries/BrowserSessionQueries.ts"
import { ConsumerAppsQueriesSsr } from "../client/queries/ConsumerAppQueries.ts"
import { SovereignIdentityQueriesSsr } from "../client/queries/SovereignIdentityQueries.ts"
import { RuntimeQueriesSsr } from "../client/queries/RuntimeQueries.ts"
import { DesktopHostsQuery } from "../client/queries/WorkspaceQueries.ts"
import { SessionCommandsNoop } from "../client/commands/SessionCommands.ts"
import { voiceService } from "../client/services/VoiceService.ts"
import { ProviderAccountService } from "../server/ProviderAccountService.ts"
import { buildProviderVaultKeyRingFromEnv } from "../server/ProviderVaultCrypto.ts"
import {
  type DiagnosticsSnapshot,
  EMPTY_DIAGNOSTICS_SNAPSHOT
} from "@openagentsinc/shared/diagnostics.ts"
import type { DesktopHostPresence } from "@openagentsinc/shared/desktop-host.ts"
import {
  DEFAULT_ENV_ID,
  DEFAULT_PREBAKED_REPOS,
  DEFAULT_SANDBOX_IMAGE,
  type SandboxEnvironment
} from "@openagentsinc/shared/environments.ts"
import type { UsageSummary } from "@openagentsinc/shared/usage.ts"
import {
  cleanVoiceTranscript,
  DEFAULT_VOICE_SETTINGS,
  normalizeVoiceSettings,
  parseCustomDictionaryInput
} from "@openagentsinc/shared/voice.ts"
import { UiThemeMode } from "@openagentsinc/ui/contracts"

const TEST_VAULT_KEY_HEX = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"

const liveDiagnosticsSnapshot: DiagnosticsSnapshot = {
  checkedAtMs: 1_795_900_000_000,
  connections: [
    {
      id: "convex",
      status: "healthy",
      detail: "Convex real-time sync connected",
      latencyMs: 14
    },
    {
      id: "sandbox",
      status: "healthy",
      detail: "cloud · oa-worker (2 active)",
      latencyMs: 22
    },
    {
      id: "desktop",
      status: "healthy",
      detail: "2 of 3 online",
      latencyMs: null,
      onlineCount: 2,
      totalCount: 3
    }
  ],
  recentTraces: [
    {
      traceId: "trc_01JAUTO9988776655443322",
      source: "oa-worker",
      model: "claude-sonnet-4-6",
      stepCount: 5,
      hasError: false,
      createdAtMs: 1_795_899_900_000
    }
  ],
  resources: {
    cpuCount: 8,
    loadAvg1m: 1.42,
    loadAvg5m: 1.18,
    loadPerCore: 0.18,
    totalMemoryBytes: 32 * 1024 ** 3,
    freeMemoryBytes: 14.7 * 1024 ** 3,
    usedMemoryPct: 54,
    processRssBytes: 128 * 1024 ** 2,
    uptimeSeconds: 8_100,
    pressureLevel: "normal",
    pressureReasons: []
  },
  otlp: {
    enabled: false,
    endpoint: "",
    protocol: "http/protobuf",
    serviceName: "openagents-control-plane",
    sampleRate: 1,
    hasAuthHeaders: false,
    lockedByPolicy: false
  },
  policy: {
    managed: true,
    organization: "Acme Corp",
    source: "env",
    fingerprint: "pol_a1b2c3d4",
    maxRuntimeMode: "ask",
    allowedProviders: ["anthropic", "openai", "google"],
    disableWebhooks: false,
    disablePreviewTunnel: false,
    lockedSettings: []
  }
}

const sampleEnvironments: ReadonlyArray<SandboxEnvironment> = [
  {
    id: DEFAULT_ENV_ID,
    name: "OpenAgents Default",
    description: "Default OpenAgents sandbox environment",
    image: DEFAULT_SANDBOX_IMAGE,
    repos: [...DEFAULT_PREBAKED_REPOS],
    setupCommand: "",
    isDefault: true,
    builtIn: true,
    updatedAtMs: 1_795_900_000_000
  },
  {
    id: "env_fullstack",
    name: "OpenAgents Fullstack",
    description: "Fullstack workspace with web and worker repos",
    image: DEFAULT_SANDBOX_IMAGE,
    repos: [
      { slug: "OpenAgentsInc/openagents.com", ref: "main" },
      { slug: "OpenAgentsInc/openagents", ref: "main" }
    ],
    setupCommand: "pnpm install --frozen-lockfile",
    isDefault: false,
    builtIn: false,
    updatedAtMs: 1_795_900_000_000
  }
]

const sampleHosts: ReadonlyArray<DesktopHostPresence> = [
  {
    id: "host_studio",
    accountId: "acct_test",
    label: "Mac Studio M4 Max",
    hostname: "studio.local",
    platform: "darwin",
    arch: "arm64",
    generation: 2,
    epoch: 1,
    workspaceRoots: ["/Users/dev/work/openagents.com", "/Users/dev/work/openagents"],
    capabilities: ["pty", "preview", "git", "repo:OpenAgentsInc/openagents.com"],
    online: true,
    activeRuns: 1,
    maxRuns: 4,
    lastSeenMs: 1_795_900_000_000,
    updatedAtMs: 1_795_900_000_000,
    activeGrants: [
      {
        id: "grant_1",
        accountId: "acct_test",
        hostId: "host_studio",
        rights: ["observe", "operate", "terminal"],
        workspaceRoots: ["/Users/dev/work/openagents.com"],
        epoch: 1,
        issuedAtMs: 1_795_800_000_000,
        expiresAtMs: 1_796_400_000_000,
        revokedAtMs: null
      }
    ]
  },
  {
    id: "host_mini",
    accountId: "acct_test",
    label: "Mac mini Build Box",
    hostname: "mini.local",
    platform: "darwin",
    arch: "arm64",
    generation: 1,
    epoch: 1,
    workspaceRoots: ["/Users/ci/work"],
    capabilities: ["pty", "git"],
    online: true,
    activeRuns: 0,
    maxRuns: 2,
    lastSeenMs: 1_795_900_000_000,
    updatedAtMs: 1_795_900_000_000,
    activeGrants: []
  },
  {
    id: "host_linux",
    accountId: "acct_test",
    label: "Linux GPU Box",
    hostname: "gpu01.internal",
    platform: "linux",
    arch: "x86_64",
    generation: 1,
    epoch: 1,
    workspaceRoots: ["/srv/repos"],
    capabilities: ["pty", "preview", "git"],
    online: false,
    activeRuns: 0,
    maxRuns: 4,
    lastSeenMs: 1_795_800_000_000,
    updatedAtMs: 1_795_800_000_000,
    activeGrants: []
  }
]

const sampleUsageSummary: UsageSummary = {
  updatedAtMs: 1_795_900_000_000,
  source: "cloud",
  todayTokens: 142_500,
  todayInputTokens: 98_000,
  todayOutputTokens: 44_500,
  todayCachedTokens: 62_000,
  todayUsdMicros: 1_850_000,
  monthUsdMicros: 24_400_000,
  usdCreditsMicros: 50_000_000,
  activeRuns: 1,
  activeSessionContextPct: 38,
  providers: [
    {
      id: "prov_anthropic",
      provider: "Claude",
      profile: "Work",
      plan: "Max",
      status: "observed",
      limited: false,
      limitResetSec: 0,
      windows: [{ label: "5-hour window", usedPct: 42, resetAtSec: 0 }],
      note: ""
    },
    {
      id: "prov_openai",
      provider: "OpenAI / Codex",
      profile: "Default",
      plan: "Pro",
      status: "observed",
      limited: false,
      limitResetSec: 0,
      windows: [{ label: "Weekly Codex quota", usedPct: 28, resetAtSec: 0 }],
      note: ""
    }
  ]
}

describe("Stream D: Diagnostics auto-fetch, account dedupe, topology map, usage & voice", () => {
  beforeEach(() => setWebExtendedWorkspaceUiForTests(true))
  afterEach(() => setWebExtendedWorkspaceUiForTests(null))
  it.effect(
    "auto-fetches live diagnostics on mount when hydrated with uninitialized placeholder snapshot (without clicking Refresh)",
    () =>
      Effect.gen(function*() {
        const seenRefreshArgs: Array<number> = []
        const testLayer = Layer.mergeAll(
          TestHost.layer(),
          DiagnosticsQuery.toLayer(({ refresh }) =>
            Effect.sync(() => {
              seenRefreshArgs.push(refresh)
              // First request simulates SSR-hydrated placeholder (checkedAtMs === 0);
              // auto-refresh bumps refresh and receives live diagnostics immediately.
              return seenRefreshArgs.length === 1
                ? EMPTY_DIAGNOSTICS_SNAPSHOT
                : liveDiagnosticsSnapshot
            })
          ),
          UpdateOtlpConfigCommand.layerNoop
        )

        yield* Effect.gen(function*() {
          const play = yield* HtmlPlay.make(DiagnosticsSettingsPanel, {
            signedIn: true,
            workosEnabled: true,
            authChecked: true
          })
          yield* TestClock.adjust("50 millis")

          // Auto-fetch triggered once and hydrated live data without any manual Refresh click
          expect(seenRefreshArgs.length).toBe(2)
          yield* play.expect(Locator.testId("diagnostics-conn-convex")).toHaveAttribute(
            "data-status",
            "healthy"
          )
          yield* play.expect(Locator.testId("diagnostics-conn-sandbox")).toHaveAttribute(
            "data-status",
            "healthy"
          )
          yield* play.expect(Locator.testId("diagnostics-conn-desktop")).toHaveAttribute(
            "data-status",
            "healthy"
          )
          yield* play.expect(Locator.testId("diagnostics-cpu-load")).toHaveText("1.42 (8c)")
          yield* play.expect(Locator.testId("diagnostics-mem-pct")).toHaveText("54%")
          yield* play.expect(Locator.testId("diagnostics-policy-section")).toHaveAttribute(
            "data-managed",
            "true"
          )
        }).pipe(Effect.provide(testLayer))
      })
  )

  it.effect(
    "deduplicates ProviderAccountService API-key upserts by normalized (accountId/teamId, provider, label) while preserving AAD decryption",
    () =>
      Effect.gen(function*() {
        const keyRing = buildProviderVaultKeyRingFromEnv({
          OA_PROVIDER_VAULT_KEY: TEST_VAULT_KEY_HEX
        })
        const svc = ProviderAccountService.makeMemory({ keyRing })

        // 1. Save initial API key
        const first = yield* svc.saveCredential("acct_alice", {
          provider: "anthropic",
          authKind: "api_key",
          label: "Anthropic Work",
          apiKey: "sk-ant-api03-initial-secret-11112222"
        })

        // 2. Save again with equivalent normalized label (different casing & extra spaces) -> updates in place!
        const updated = yield* svc.saveCredential("acct_alice", {
          provider: "anthropic",
          authKind: "api_key",
          label: "  anthropic   work  ",
          apiKey: "sk-ant-api03-rotated-secret-99998888"
        })
        expect(updated.providerAccountId).toBe(first.providerAccountId)

        const listed = yield* svc.listAccounts("acct_alice", {
          includeManagedDefault: false
        })
        expect(listed.length).toBe(1)
        expect(listed[0]?.providerAccountId).toBe(first.providerAccountId)

        // Verify encrypted secret decrypts cleanly with rotated key
        const resolved = yield* svc.resolveCredentialsForExecution(
          "acct_alice",
          updated.providerAccountId,
          { target: "cloud" }
        )
        expect(resolved.kind).toBe("api_key")
        if (resolved.kind === "api_key") {
          expect(Redacted.value(resolved.apiKey)).toBe("sk-ant-api03-rotated-secret-99998888")
        }

        // 3. Different label creates a distinct second account
        const second = yield* svc.saveCredential("acct_alice", {
          provider: "anthropic",
          authKind: "api_key",
          label: "Anthropic Personal",
          apiKey: "sk-ant-api03-personal-secret-55556666"
        })
        expect(second.providerAccountId).not.toBe(first.providerAccountId)

        // 4. Team-scoped account with same label does not collide with personal, and dedupes within its own team
        const teamFirst = yield* svc.saveCredential("acct_alice", {
          teamId: "team_eng",
          provider: "anthropic",
          authKind: "api_key",
          label: "Anthropic Work",
          apiKey: "sk-ant-api03-team-secret-11112222"
        })
        expect(teamFirst.providerAccountId).not.toBe(first.providerAccountId)
        const teamSecond = yield* svc.saveCredential("acct_alice", {
          teamId: "team_eng",
          provider: "anthropic",
          authKind: "api_key",
          label: "anthropic work",
          apiKey: "sk-ant-api03-team-secret-33334444"
        })
        expect(teamSecond.providerAccountId).toBe(teamFirst.providerAccountId)

        const allAlice = yield* svc.listAccounts("acct_alice", {
          includeManagedDefault: false
        })
        expect(allAlice.length).toBe(3)
      })
  )

  it.effect(
    "renders monochrome Environments Topology Map with client, Cloud Run, paired Desktop Hosts, zoom, search filter, click details, and Map|List toggle",
    () =>
      Effect.gen(function*() {
        const testLayer = Layer.mergeAll(
          TestHost.layer(),
          SessionCommandsNoop,
          DesktopHostsQuery.toLayer(() =>
            Effect.succeed({ hosts: [...sampleHosts], audit: [] })
          )
        )

        yield* Effect.gen(function*() {
          const play = yield* HtmlPlay.make(EnvironmentsPage, {
            activeEnvId: DEFAULT_ENV_ID,
            environments: [...sampleEnvironments],
            cachedRepos: DEFAULT_PREBAKED_REPOS.map((r) => r.slug),
            signedIn: true,
            workosEnabled: true,
            authChecked: true,
            isDesktop: false
          })
          yield* TestClock.adjust("50 millis")

          // Topology map renders by default with This browser + Cloud Run + 3 paired Desktop Hosts
          yield* play.expect(Locator.testId("environments-page")).toHaveAttribute(
            "data-view-mode",
            "map"
          )
          yield* play.expect(Locator.testId("environments-topology-map")).toExist()
          yield* play.expect(
            Locator.inside(Locator.testId("topology-node-client"), Locator.text("This browser"))
          ).toExist()
          yield* play.expect(Locator.testId("topology-node-cloud-run")).toHaveAttribute(
            "data-status",
            "in_use"
          )
          yield* play.expect(
            Locator.inside(
              Locator.testId("topology-node-cloud-run"),
              Locator.text("OpenAgents Cloud Run")
            )
          ).toExist()
          yield* play.expect(Locator.testId("topology-node-host_studio")).toHaveAttribute(
            "data-status",
            "in_use"
          )
          yield* play.expect(Locator.testId("topology-node-host_mini")).toHaveAttribute(
            "data-status",
            "standby"
          )
          yield* play.expect(Locator.testId("topology-node-host_linux")).toHaveAttribute(
            "data-status",
            "offline"
          )
          yield* play.expect(
            Locator.inside(Locator.testId("topology-legend"), Locator.text("In use"))
          ).toExist()
          yield* play.expect(
            Locator.inside(Locator.testId("topology-legend"), Locator.text("Standby"))
          ).toExist()
          yield* play.expect(
            Locator.inside(Locator.testId("topology-legend"), Locator.text("Offline"))
          ).toExist()

          // Click a Desktop Host node -> shows click-to-select details with hostname & capabilities
          yield* play.click(Locator.testId("topology-node-host_studio"))
          yield* TestClock.adjust("20 millis")
          yield* play.expect(
            Locator.inside(
              Locator.testId("topology-selected-details"),
              Locator.text("studio.local")
            )
          ).toExist()
          yield* play.expect(
            Locator.inside(Locator.testId("topology-selected-details"), Locator.text("PTY"))
          ).toExist()
          yield* play.expect(
            Locator.inside(Locator.testId("topology-selected-details"), Locator.text("Preview"))
          ).toExist()

          // Zoom controls adjust zoom level cleanly
          yield* play.expect(Locator.testId("topology-zoom-value")).toHaveText("100%")
          yield* play.click(Locator.testId("topology-zoom-in-btn"))
          yield* play.expect(Locator.testId("topology-zoom-value")).toHaveText("110%")
          yield* play.click(Locator.testId("topology-zoom-reset-btn"))
          yield* play.expect(Locator.testId("topology-zoom-value")).toHaveText("100%")
          yield* play.click(Locator.testId("topology-zoom-out-btn"))
          yield* play.expect(Locator.testId("topology-zoom-value")).toHaveText("90%")

          // Search filter narrows visible nodes
          yield* play.type(Locator.testId("topology-search-input"), "studio")
          yield* TestClock.adjust("20 millis")
          yield* play.expect(Locator.testId("topology-node-host_studio")).toExist()
          yield* play.expect(Locator.testId("topology-node-host_linux")).toBeAbsent()

          // Map | List toggle switches to List view and back to Map view
          yield* play.click(
            Locator.inside(Locator.testId("environments-view-toggle"), Locator.text("List"))
          )
          yield* TestClock.adjust("20 millis")
          yield* play.expect(Locator.testId("environments-page")).toHaveAttribute(
            "data-view-mode",
            "list"
          )
          yield* play.expect(Locator.testId("environments-topology-map")).toBeAbsent()
          yield* play.expect(Locator.testId("environments-list-search-input")).toExist()

          yield* play.click(
            Locator.inside(Locator.testId("environments-view-toggle"), Locator.text("Map"))
          )
          yield* TestClock.adjust("20 millis")
          yield* play.expect(Locator.testId("environments-topology-map")).toExist()
        }).pipe(Effect.provide(testLayer))
      })
  )

  it.effect(
    "supports System appearance, Settings nav search, Usage Cost|Tokens|Limits tabs, and Voice preferences persistence",
    () =>
      Effect.gen(function*() {
        // Pure unit tests for VoiceSettings normalization & transcript cleanup
        const normalized = normalizeVoiceSettings({
          silenceFiltering: false,
          removeFillerWords: true,
          microphoneDeviceId: "mic_usb_1",
          customDictionary: [" Effect ", "effect", "Confect", "oa-worker", "libghostty", ""]
        })
        expect(normalized.silenceFiltering).toBe(false)
        expect(normalized.removeFillerWords).toBe(true)
        expect(normalized.microphoneDeviceId).toBe("mic_usb_1")
        expect(normalized.customDictionary).toEqual(["Effect", "Confect", "oa-worker", "libghostty"])

        const parsedDict = parseCustomDictionaryInput("Confect, libghostty, effect", ["Effect"])
        expect(parsedDict).toEqual(["Effect", "Confect", "libghostty"])

        const cleaned = cleanVoiceTranscript(
          "Um, please refactor confect and uh libghostty inside oa-worker.",
          { removeFillerWords: true, customDictionary: ["Confect", "libghostty", "oa-worker"] }
        )
        expect(cleaned).toBe("please refactor Confect and libghostty inside oa-worker.")

        // Reset voiceService test adapter so persistence writes are captured deterministically
        const persistedSnapshots: Array<ReturnType<typeof voiceService.getSettings>> = []
        voiceService.setTestAdapter({
          host: "web",
          supported: true,
          saveSettings: (settings) => {
            persistedSnapshots.push(settings)
          }
        })
        yield* Effect.promise(() => voiceService.saveSettings(DEFAULT_VOICE_SETTINGS))

        const HarnessModel = Schema.Struct({
          section: Schema.Literals([
            "general",
            "keybindings",
            "accounts",
            "notifications",
            "voice",
            "usage",
            "diagnostics"
          ]),
          theme: UiThemeMode,
          voiceAutoSpeak: Schema.Boolean,
          voiceSpeechRate: Schema.Number,
          voiceVadSilenceMs: Schema.Number,
          voiceMicrophoneDeviceId: Schema.String,
          voiceSilenceFiltering: Schema.Boolean,
          voiceRemoveFillerWords: Schema.Boolean,
          voiceCustomDictionary: Schema.Array(Schema.String)
        })
        const HarnessMessage = UiSchema.TaggedEnum({
          SelectedSection: { section: Schema.String },
          SelectedTheme: { theme: UiThemeMode },
          ChangedVoice: {
            autoSpeak: Schema.optional(Schema.Boolean),
            speechRate: Schema.optional(Schema.Number),
            vadSilenceCommitMs: Schema.optional(Schema.Number),
            microphoneDeviceId: Schema.optional(Schema.String),
            silenceFiltering: Schema.optional(Schema.Boolean),
            removeFillerWords: Schema.optional(Schema.Boolean),
            customDictionary: Schema.optional(Schema.Array(Schema.String))
          }
        })

        const SettingsHarness = Html.component({
          name: "SettingsStreamDHarness",
          props: Schema.Struct({}),
          model: HarnessModel,
          message: HarnessMessage
        }).make({
          init: () => ({
            section: "general" as const,
            theme: "dark" as const,
            voiceAutoSpeak: false,
            voiceSpeechRate: 1,
            voiceVadSilenceMs: 1200,
            voiceMicrophoneDeviceId: "default",
            voiceSilenceFiltering: true,
            voiceRemoveFillerWords: false,
            voiceCustomDictionary: []
          }),
          update: {
            SelectedSection: ($, { section }) =>
              $.evolve({ section: section as SettingsSection }),
            SelectedTheme: ($, { theme }) => $.evolve({ theme }),
            ChangedVoice: ($, patch) => {
              void voiceService.saveSettings({
                ...(patch.autoSpeak !== undefined ? { autoSpeak: patch.autoSpeak } : {}),
                ...(patch.speechRate !== undefined ? { speechRate: patch.speechRate } : {}),
                ...(patch.vadSilenceCommitMs !== undefined
                  ? { vadSilenceCommitMs: patch.vadSilenceCommitMs }
                  : {}),
                ...(patch.microphoneDeviceId !== undefined
                  ? { microphoneDeviceId: patch.microphoneDeviceId }
                  : {}),
                ...(patch.silenceFiltering !== undefined
                  ? { silenceFiltering: patch.silenceFiltering }
                  : {}),
                ...(patch.removeFillerWords !== undefined
                  ? { removeFillerWords: patch.removeFillerWords }
                  : {}),
                ...(patch.customDictionary !== undefined
                  ? { customDictionary: [...patch.customDictionary] }
                  : {})
              })
              return $.evolve({
                ...(patch.autoSpeak !== undefined ? { voiceAutoSpeak: patch.autoSpeak } : {}),
                ...(patch.speechRate !== undefined ? { voiceSpeechRate: patch.speechRate } : {}),
                ...(patch.vadSilenceCommitMs !== undefined
                  ? { voiceVadSilenceMs: patch.vadSilenceCommitMs }
                  : {}),
                ...(patch.microphoneDeviceId !== undefined
                  ? { voiceMicrophoneDeviceId: patch.microphoneDeviceId }
                  : {}),
                ...(patch.silenceFiltering !== undefined
                  ? { voiceSilenceFiltering: patch.silenceFiltering }
                  : {}),
                ...(patch.removeFillerWords !== undefined
                  ? { voiceRemoveFillerWords: patch.removeFillerWords }
                  : {}),
                ...(patch.customDictionary !== undefined
                  ? { voiceCustomDictionary: [...patch.customDictionary] }
                  : {})
              })
            }
          },
          view: (h, model) =>
            h.div
              .attrs({
                "data-testid": "harness-root",
                "data-theme-selected": model.theme
              })
              .children(
                SettingsPage(h, {
                  key: "settings-page",
                  props: {
                    section: model.section,
                    theme: model.theme,
                    executionMode: "auto",
                    sessionId: "ses_test",
                    userLabel: "Alice Dev",
                    userEmail: "alice@openagents.com",
                    initials: "AD",
                    signedIn: true,
                    workosEnabled: true,
                    githubConnected: true,
                    githubNeedsReauth: false,
                    balance: {
                      accountId: "acct_test",
                      paidMsat: 0,
                      promoMicros: 50_000_000,
                      promoNearestExpiryMs: null,
                      updatedAtMs: 1_795_900_000_000
                    },
                    usageSummary: sampleUsageSummary,
                    sessionContextPct: 38,
                    voiceAutoSpeak: model.voiceAutoSpeak,
                    voiceSpeechRate: model.voiceSpeechRate,
                    voiceVadSilenceMs: model.voiceVadSilenceMs,
                    voiceMicrophoneDeviceId: model.voiceMicrophoneDeviceId,
                    voiceSilenceFiltering: model.voiceSilenceFiltering,
                    voiceRemoveFillerWords: model.voiceRemoveFillerWords,
                    voiceCustomDictionary: [...model.voiceCustomDictionary],
                    authChecked: true
                  },
                  onEmit: {
                    SelectedSection: ({ section }) =>
                      HarnessMessage.SelectedSection({ section }),
                    SelectedTheme: ({ theme }) => HarnessMessage.SelectedTheme({ theme }),
                    SelectedMode: () => undefined,
                    ChangedActivityLogMode: () => undefined,
                    ChangedMinimapEnabled: () => undefined,
                    ChangedAdvancedProjectView: () => undefined,
                    ChangedAutoSettleDays: () => undefined,
                    ChangedAnnouncerLevel: () => undefined,
                    RequestedRunAutoSettle: () => undefined,
                    UpdatedKeybindingOverride: () => undefined,
                    ResetKeybindingCommand: () => undefined,
                    ResetAllKeybindings: () => undefined,
                    ChangedVoiceSettings: (patch) => HarnessMessage.ChangedVoice(patch),
                    RequestedOpenEnvironments: () => undefined,
                    RequestedOpenTeams: () => undefined,
                    ChangedAuth: () => undefined,
                    RequestedRefreshBalance: () => undefined,
                    RequestedSignIn: () => undefined,
                    RequestedSignOut: () => undefined,
                    RequestedConnectRuntime: () => undefined
                  }
                })
              )
        })

        const testLayer = Layer.mergeAll(
          TestHost.layer(),
          SessionCommandsNoop,
          MobilePushQueriesSsr,
          ProviderAccountQueriesSsr,
          RuntimeQueriesSsr,
          BrowserSessionQueriesSsr,
          ConsumerAppsQueriesSsr,
          BriefingsQueriesSsr,
          SovereignIdentityQueriesSsr,
          DiagnosticsQuery.toLayer(() => Effect.succeed(liveDiagnosticsSnapshot)),
          UpdateOtlpConfigCommand.layerNoop
        )

        try {
          yield* Effect.gen(function*() {
            const play = yield* HtmlPlay.make(SettingsHarness, {})
            yield* TestClock.adjust("20 millis")

            // 1. Appearance: System | Dark | Light
            yield* play.expect(Locator.testId("account-theme-control")).toExist()
            yield* play.click(Locator.text("System"))
            yield* TestClock.adjust("20 millis")
            yield* play.expect(Locator.testId("harness-root")).toHaveAttribute(
              "data-theme-selected",
              "system"
            )

            // 2. Settings rail search filters sections cleanly
            yield* play.type(Locator.testId("settings-nav-search"), "dictionary")
            yield* TestClock.adjust("20 millis")
            yield* play.expect(Locator.testId("settings-nav-voice")).toExist()
            yield* play.expect(Locator.testId("settings-nav-diagnostics")).toBeAbsent()

            // Navigate to Voice from filtered nav
            yield* play.click(Locator.testId("settings-nav-voice"))
            yield* TestClock.adjust("20 millis")
            yield* play.expect(Locator.testId("account-voice-panel")).toExist()

            // 3. Voice Settings: Microphone Input, Test Microphone, Cleanup Toggles, Custom Dictionary
            yield* play.expect(Locator.testId("voice-mic-section")).toExist()
            yield* play.expect(Locator.testId("voice-mic-select")).toHaveText("System default")
            yield* play.click(Locator.testId("voice-mic-test-btn"))
            yield* TestClock.adjust("20 millis")
            yield* play.expect(Locator.testId("voice-mic-test-status")).toExist()

            // Toggle Silence filtering OFF and Remove filler words ON
            yield* play.click(Locator.testId("voice-silence-filtering-switch"))
            yield* play.click(Locator.testId("voice-remove-filler-words-switch"))
            yield* TestClock.adjust("20 millis")
            expect(voiceService.getSettings().silenceFiltering).toBe(false)
            expect(voiceService.getSettings().removeFillerWords).toBe(true)

            // Add Custom Dictionary entries & remove one
            yield* play.type(
              Locator.testId("voice-dictionary-input"),
              "Effect, Confect, oa-worker, libghostty"
            )
            yield* play.click(Locator.testId("voice-dictionary-add-btn"))
            yield* TestClock.adjust("20 millis")
            yield* play.expect(Locator.testId("voice-dictionary-term-Effect")).toExist()
            yield* play.expect(Locator.testId("voice-dictionary-term-Confect")).toExist()
            yield* play.expect(Locator.testId("voice-dictionary-term-oa-worker")).toExist()
            yield* play.expect(Locator.testId("voice-dictionary-term-libghostty")).toExist()
            expect(voiceService.getSettings().customDictionary).toEqual([
              "Effect",
              "Confect",
              "oa-worker",
              "libghostty"
            ])

            yield* play.click(Locator.testId("voice-dictionary-remove-oa-worker"))
            yield* TestClock.adjust("20 millis")
            yield* play.expect(Locator.testId("voice-dictionary-term-oa-worker")).toBeAbsent()
            expect(voiceService.getSettings().customDictionary).toEqual([
              "Effect",
              "Confect",
              "libghostty"
            ])

            // 4. Clear nav search and switch to Usage -> verify Cost | Tokens | Limits tabs
            yield* play.type(Locator.testId("settings-nav-search"), "")
            yield* play.click(Locator.testId("settings-nav-usage"))
            yield* TestClock.adjust("20 millis")
            yield* play.expect(Locator.testId("account-credits-panel")).toHaveAttribute(
              "data-usage-tab",
              "cost"
            )
            yield* play.expect(Locator.testId("usage-tab-panel-cost")).toExist()
            yield* play.expect(Locator.testId("usage-model-breakdown-table")).toExist()

            // Switch to Tokens tab
            yield* play.click(
              Locator.inside(Locator.testId("usage-view-tabs"), Locator.text("Tokens"))
            )
            yield* TestClock.adjust("20 millis")
            yield* play.expect(Locator.testId("account-credits-panel")).toHaveAttribute(
              "data-usage-tab",
              "tokens"
            )
            yield* play.expect(Locator.testId("usage-tab-panel-tokens")).toExist()

            // Switch to Limits tab & filter by Claude provider pill
            yield* play.click(
              Locator.inside(Locator.testId("usage-view-tabs"), Locator.text("Limits"))
            )
            yield* TestClock.adjust("20 millis")
            yield* play.expect(Locator.testId("account-credits-panel")).toHaveAttribute(
              "data-usage-tab",
              "limits"
            )
            yield* play.expect(Locator.testId("usage-tab-panel-limits")).toExist()
            yield* play.expect(Locator.testId("usage-quota-card-openagents-managed")).toExist()
            yield* play.expect(Locator.testId("usage-quota-card-prov_anthropic")).toExist()
            yield* play.expect(Locator.testId("usage-quota-card-prov_openai")).toExist()
            yield* play.expect(Locator.testId("usage-quota-card-canonical-google")).toExist()

            yield* play.click(Locator.testId("usage-provider-filter-anthropic"))
            yield* TestClock.adjust("20 millis")
            yield* play.expect(Locator.testId("usage-quota-card-prov_anthropic")).toExist()
            yield* play.expect(Locator.testId("usage-quota-card-prov_openai")).toBeAbsent()
          }).pipe(Effect.provide(testLayer))
        } finally {
          voiceService.setTestAdapter(null)
        }
      })
  )
})
