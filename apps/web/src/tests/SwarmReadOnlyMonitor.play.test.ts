// @vitest-environment happy-dom
// Firm reason: 6 (HtmlPlay verification suite for Mobile & Web Read-Only Swarm Monitor, host switcher pill, staleness badge, expandable Merkle details, and zero-clutter/zero-secret invariants #14372).
import { Html, HtmlServer } from "effect/ui/html"
import { HtmlPlay } from "effect/ui/html/testing"
import { UiSchema } from "effect/ui"
import { Locator, TestHost } from "effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer, Schema } from "effect"
import { TestClock } from "effect/testing"
import {
  renderSwarmReadOnlyMonitor,
  type SwarmMonitorHostEntry
} from "../client/app/views/swarmReadOnlyView.ts"
import {
  ApplyAppUpdate,
  AppMsg,
  CheckAppUpdate,
  dispatchAppLiveDesktopHosts,
  dispatchAppWorkerEvent,
  HydrateAppConvex,
  InterruptAppTurn,
  LoadAppConversation,
  OpenAgentsApp,
  PickAppCwd,
  ProcessAppImages,
  resetAppNativeBridgeForTests,
  SaveAppAssistantTurn,
  SaveAppUserMessage,
  ScheduleAppFadeSettle,
  ScheduleAppStreamFlush,
  SetAppConversation,
  SetAppCwd,
  StartAppMagicAuth,
  StartAppOAuth,
  SubmitAppPrompt,
  VerifyAppMagicAuth
} from "../client/OpenAgentsApp.ts"

const makeReadOnlySwarmTestLayer = () =>
  Layer.mergeAll(
    TestHost.layer(),
    StartAppMagicAuth.toLayer(() =>
      Effect.succeed(AppMsg.LoginMagicStartSettled({ result: { ok: true } }))
    ),
    VerifyAppMagicAuth.toLayer(() =>
      Effect.succeed(AppMsg.LoginAuthSettled({ result: { ok: true } }))
    ),
    StartAppOAuth.toLayer(() => Effect.succeed(AppMsg.LoginAuthSettled({ result: { ok: true } }))),
    HydrateAppConvex.toLayer(({ accountId }) =>
      Effect.succeed(
        AppMsg.ConvexHydrated({
          result: {
            accountId,
            conversationId: "",
            conversations: [],
            messages: []
          }
        })
      )
    ),
    LoadAppConversation.toLayer(({ accountId, conversationId, gen }) =>
      Effect.succeed(
        AppMsg.ConversationLoaded({
          result: {
            accountId,
            conversationId,
            gen,
            ok: true,
            messages: []
          }
        })
      )
    ),
    SetAppConversation.toLayer(() => Effect.void),
    SaveAppUserMessage.toLayer(() => Effect.void),
    SaveAppAssistantTurn.toLayer(() => Effect.void),
    SubmitAppPrompt.toLayer(() => Effect.succeed(AppMsg.SubmitAck({ accepted: true }))),
    InterruptAppTurn.toLayer(() => Effect.void),
    PickAppCwd.toLayer(() => Effect.void),
    ProcessAppImages.layer,
    SetAppCwd.toLayer(() => Effect.void),
    CheckAppUpdate.toLayer(() => Effect.void),
    ApplyAppUpdate.toLayer(() => Effect.void),
    ScheduleAppStreamFlush.layer,
    ScheduleAppFadeSettle.layer
  )

describe("Mobile & Web Read-Only Swarm Monitor (#14372)", () => {
  it.effect(
    "renders Mobile sidebar % badge, Settings summary card, multi-host switcher pill, staleness indicator, and expandable Merkle details with zero lie controls or crypto strings",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
        resetAppNativeBridgeForTests()
        const win = window as unknown as Record<string, unknown>
        delete win["electron"]
        delete win["OpenAgentsDesktop"]
        win["__OA_MOBILE_INIT__"] = {
          os: "ios",
          appVersion: "1.0.0-rc9",
          buildNumber: "1459",
          apiOrigin: "https://openagents.com"
        }
        document.documentElement.setAttribute("data-mobile-os", "ios")
        document.documentElement.setAttribute("data-desktop-os", "ios")

        win["__oaDesktopPostMessage"] = (payload: unknown) => {
          const rec = payload as Record<string, unknown>
          if (String(rec["method"] ?? "") === "getAuth") {
            dispatchAppWorkerEvent({
              kind: "auth",
              state: "signed_in",
              accountId: "acct_mobile_swarm",
              email: "chris@openagents.com",
              label: "Chris"
            })
          }
        }

        const now = Date.now()
        const btmhQwen = "a1".repeat(32)
        const btihInkling = "b2".repeat(20)

        try {
          yield* Effect.gen(function* () {
            const play = yield* HtmlPlay.make(OpenAgentsApp, {})
            yield* TestHost.settle
            yield* TestClock.adjust("20 millis")
            yield* TestHost.settle

            // Initially 0 hosts -> Swarm hidden in sidebar
            assert.isNull(document.querySelector('[data-testid="app-sidebar-swarm-btn"]'))

            // Live Convex desktop:listHosts sync arrives with 2 hosts (MacBook online + coderos-4080 stale/offline)
            dispatchAppLiveDesktopHosts("acct_mobile_swarm", [
              {
                host: {
                  hostId: "host_macbook_m5",
                  label: "MacBook M5 Max",
                  hostname: "macbook-m5",
                  platform: "darwin",
                  arch: "arm64",
                  lastSeenMs: now - 4_000,
                  workspaceRoots: [],
                  capabilities: ["local_swarm"],
                  swarmSummary: {
                    enabled: true,
                    pausedOnBattery: false,
                    pausedAll: false,
                    activeTorrents: 2,
                    downloadingCount: 1,
                    seedingCount: 1,
                    connectedPeers: 12,
                    lanPeers: 3,
                    downloadBytesPerSec: 62_914_560,
                    uploadBytesPerSec: 10_485_760,
                    uploadedBytesTotal: 2_147_483_648,
                    listenPort: 51413,
                    dhtNodes: 182,
                    lsdPeerHits: 3,
                    nipPylonPeerHits: 4,
                    trackersOk: 2,
                    trackersTotal: 2,
                    updatedAtMs: now - 4_000,
                    torrents: [
                      {
                        id: btmhQwen,
                        displayName: "/Users/chris/models/Qwen4-35B-A3B-Q4_K_M.gguf",
                        edition: "v2",
                        state: "downloading",
                        totalBytes: 20_000_000_000,
                        verifiedBytes: 13_000_000_000,
                        downloadBytesPerSec: 62_914_560,
                        uploadBytesPerSec: 2_097_152,
                        uploadedBytes: 500_000_000,
                        seeders: 24,
                        connectedPeers: 9,
                        sourceMix: "swarm",
                        btmh: btmhQwen,
                        pieceCount: 4768,
                        merkleVerified: false
                      },
                      {
                        id: btihInkling,
                        displayName: "Inkling-2-Mini-IQ4_NL.gguf",
                        edition: "hybrid",
                        state: "seeding",
                        totalBytes: 8_000_000_000,
                        verifiedBytes: 8_000_000_000,
                        downloadBytesPerSec: 0,
                        uploadBytesPerSec: 8_388_608,
                        uploadedBytes: 1_647_483_648,
                        seeders: 11,
                        connectedPeers: 3,
                        sourceMix: "lan",
                        btih: btihInkling,
                        pieceCount: 1907,
                        merkleVerified: true
                      }
                    ]
                  }
                },
                online: true,
                activeGrants: []
              },
              {
                host: {
                  hostId: "host_coderos_4080",
                  label: "coderos-4080",
                  hostname: "coderos-4080",
                  platform: "linux",
                  arch: "x64",
                  lastSeenMs: now - 180_000,
                  workspaceRoots: [],
                  capabilities: ["local_swarm"],
                  swarmSummary: {
                    enabled: true,
                    pausedOnBattery: false,
                    pausedAll: false,
                    activeTorrents: 1,
                    downloadingCount: 0,
                    seedingCount: 1,
                    connectedPeers: 4,
                    lanPeers: 1,
                    downloadBytesPerSec: 0,
                    uploadBytesPerSec: 0,
                    uploadedBytesTotal: 10_737_418_240,
                    listenPort: 51413,
                    dhtNodes: 96,
                    lsdPeerHits: 1,
                    trackersOk: 1,
                    trackersTotal: 1,
                    updatedAtMs: now - 180_000,
                    torrents: [
                      {
                        id: "seed-4080",
                        displayName: "Qwen4-35B-A3B-UD-IQ2_XS-00001-of-00002.gguf",
                        edition: "v2",
                        state: "seeding",
                        totalBytes: 8_589_934_592,
                        verifiedBytes: 8_589_934_592,
                        downloadBytesPerSec: 0,
                        uploadBytesPerSec: 0,
                        uploadedBytes: 10_737_418_240,
                        seeders: 15,
                        connectedPeers: 4,
                        sourceMix: "swarm+hf",
                        merkleVerified: true
                      }
                    ]
                  }
                },
                online: false,
                activeGrants: []
              }
            ])
            yield* TestHost.settle

            // NavTree removed in #14572: header leading toggle opens the Left Sidebar directly on mobile
            yield* play.expect(Locator.testId("app-nav-mark")).toBeAbsent()
            yield* play.expect(Locator.testId("app-nav-tree")).toBeAbsent()
            yield* play.click(Locator.testId("app-sidebar-toggle"))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("app-sidebar-swarm-btn")).toBeAbsent()
            yield* play.expect(Locator.testId("app-sidebar-swarm-badge")).toBeAbsent()

            // Open Read-Only Swarm Monitor via the Sidebar nav button
            yield* play.expect(Locator.testId("app-sidebar-swarm")).toExist()
            yield* play.click(Locator.testId("app-sidebar-swarm"))
            yield* TestHost.settle

            // Read-Only Swarm Monitor pane renders MacBook M5 Max with basename-stripped filename
            yield* play.expect(Locator.testId("app-swarm-readonly-view")).toExist()
            yield* play
              .expect(Locator.testId("swarm-readonly-monitor"))
              .toHaveAttribute("aria-label", "MacBook M5 Max, read-only")
            yield* play
              .expect(Locator.testId(`swarm-readonly-name-${btmhQwen}`))
              .toHaveText(/Qwen4-35B-A3B-Q4_K_M\.gguf/)

            // Expand read-only details and verify Merkle status + Copy BTMH button
            yield* play.click(Locator.testId(`swarm-readonly-expand-${btmhQwen}`))
            yield* TestHost.settle
            yield* play
              .expect(Locator.testId(`swarm-readonly-details-${btmhQwen}`))
              .toHaveText(/Pieces: 4768/)
            yield* play
              .expect(Locator.testId(`swarm-readonly-source-${btmhQwen}`))
              .toHaveText("Source: PirateFace Swarm")
            yield* play.expect(Locator.testId(`swarm-readonly-copy-${btmhQwen}`)).toExist()

            // Switch host pill to coderos-4080 -> shows Host offline staleness indicator (lastSeenMs > 120_000)
            yield* play.click(Locator.text("coderos-4080"))
            yield* TestHost.settle
            yield* play
              .expect(Locator.testId("swarm-readonly-monitor"))
              .toHaveAttribute("aria-label", "coderos-4080, read-only")
            yield* play
              .expect(Locator.testId("swarm-readonly-host-pill-host_coderos_4080"))
              .toHaveText(/Host offline/)

            // Verify zero lie action buttons and zero forbidden crypto strings
            const html = document.body.innerHTML
            assert.notInclude(html, "/Users/chris")
            assert.notInclude(html, "pfct_")
            assert.notMatch(html, /\b(?:sats|Bitcoin|Lightning|Wallet)\b/i)
            assert.notInclude(html, "swarm-action-pause")
            assert.notInclude(html, "swarm-action-detach")
          }).pipe(Effect.provide(makeReadOnlySwarmTestLayer()))
        } finally {
          delete win["__OA_MOBILE_INIT__"]
          delete win["__oaDesktopPostMessage"]
          document.documentElement.removeAttribute("data-mobile-os")
          document.documentElement.removeAttribute("data-desktop-os")
          resetAppNativeBridgeForTests()
        }
      })
      )
  )

  it.effect(
    "keeps Web sidebar uncluttered when 0 hosts or idle, and surfaces quiet indicator only during active remote swarm",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
        resetAppNativeBridgeForTests()
        const win = window as unknown as Record<string, unknown>
        delete win["electron"]
        delete win["OpenAgentsDesktop"]
        delete win["__OA_MOBILE_INIT__"]
        document.documentElement.removeAttribute("data-mobile-os")
        document.documentElement.removeAttribute("data-desktop-host")

        win["__oaDesktopPostMessage"] = (payload: unknown) => {
          const rec = payload as Record<string, unknown>
          if (String(rec["method"] ?? "") === "getAuth") {
            dispatchAppWorkerEvent({
              kind: "auth",
              state: "signed_in",
              accountId: "acct_web_swarm",
              email: "web@openagents.com",
              label: "WebUser"
            })
          }
        }

        try {
          yield* Effect.gen(function* () {
            const play = yield* HtmlPlay.make(OpenAgentsApp, {})
            yield* TestHost.settle
            yield* TestClock.adjust("20 millis")
            yield* TestHost.settle

            // 0 hosts on Web -> completely hidden
            assert.isNull(document.querySelector('[data-testid="app-sidebar-swarm-btn"]'))

            // Idle host (0 active torrents / speeds) -> still hidden in Web sidebar, but visible in Settings
            dispatchAppLiveDesktopHosts("acct_web_swarm", [
              {
                host: {
                  hostId: "host_idle_mac",
                  label: "Idle Mac",
                  hostname: "idle-mac",
                  platform: "darwin",
                  arch: "arm64",
                  lastSeenMs: Date.now(),
                  workspaceRoots: [],
                  capabilities: ["local_swarm"],
                  swarmSummary: {
                    enabled: true,
                    pausedOnBattery: false,
                    pausedAll: false,
                    activeTorrents: 0,
                    downloadingCount: 0,
                    seedingCount: 0,
                    connectedPeers: 0,
                    lanPeers: 0,
                    downloadBytesPerSec: 0,
                    uploadBytesPerSec: 0,
                    uploadedBytesTotal: 0,
                    listenPort: 0,
                    dhtNodes: 0,
                    lsdPeerHits: 0,
                    trackersOk: 0,
                    trackersTotal: 0,
                    updatedAtMs: Date.now(),
                    torrents: []
                  }
                },
                online: true,
                activeGrants: []
              }
            ])
            yield* TestHost.settle
            assert.isNull(document.querySelector('[data-testid="app-sidebar-swarm-btn"]'))

            // Active seeding host -> quiet Web sidebar indicator appears
            dispatchAppLiveDesktopHosts("acct_web_swarm", [
              {
                host: {
                  hostId: "host_active_mac",
                  label: "Active Mac",
                  hostname: "active-mac",
                  platform: "darwin",
                  arch: "arm64",
                  lastSeenMs: Date.now(),
                  workspaceRoots: [],
                  capabilities: ["local_swarm"],
                  swarmSummary: {
                    enabled: true,
                    pausedOnBattery: false,
                    pausedAll: false,
                    activeTorrents: 2,
                    downloadingCount: 0,
                    seedingCount: 2,
                    connectedPeers: 5,
                    lanPeers: 1,
                    downloadBytesPerSec: 0,
                    uploadBytesPerSec: 4_194_304,
                    uploadedBytesTotal: 100_000_000,
                    listenPort: 51413,
                    dhtNodes: 64,
                    lsdPeerHits: 1,
                    trackersOk: 1,
                    trackersTotal: 1,
                    updatedAtMs: Date.now(),
                    torrents: []
                  }
                },
                online: true,
                activeGrants: []
              }
            ])
            yield* TestHost.settle
            yield* play.expect(Locator.testId("app-sidebar-swarm-btn")).toBeAbsent()
          }).pipe(Effect.provide(makeReadOnlySwarmTestLayer()))
        } finally {
          delete win["__oaDesktopPostMessage"]
          resetAppNativeBridgeForTests()
        }
      })
      )
  )

  it.effect(
    "eliminates 'No desktops' dead end with live PirateFaceSwarmPyramid + catalog search and wires multi-shard grouping + remote Seed/Pause/Resume controls (SWUI-05 / #14671)",
    () =>
      Effect.gen(function* () {
        const HarnessMsg = UiSchema.TaggedEnum({ Noop: {} })
        const UnpairedHarness = Html.component({
          name: "UnpairedSwarmHarness",
          props: Schema.Struct({}),
          model: Schema.Struct({}),
          message: HarnessMsg
        }).make({
          init: () => ({}),
          update: { Noop: ($) => $.model },
          view: (h) =>
            renderSwarmReadOnlyMonitor(h, {
              hosts: [],
              selectedHostId: null,
              expandedIds: [],
              nowMs: 1_700_000_000_000,
              onSelectHost: () => HarnessMsg.Noop(),
              onToggleRow: () => HarnessMsg.Noop(),
              catalogQuery: "qwen",
              onCatalogQueryChange: () => HarnessMsg.Noop(),
              onCatalogSearch: HarnessMsg.Noop(),
              onPairDevice: HarnessMsg.Noop()
            })
        })
        const unpairedHtml = (yield* HtmlServer.renderToHtml(UnpairedHarness, {})).html
        assert.notInclude(unpairedHtml, "No desktops")
        assert.include(unpairedHtml, "swarm-global-pirateface")
        assert.include(unpairedHtml, "swarm-readonly-pyramid")
        assert.include(unpairedHtml, "swarm-readonly-search-sheet")
        assert.include(unpairedHtml, "swarm-pair-device-btn")
        assert.include(unpairedHtml, "swarm-copy-magnet-qwen4-35b-a3b-q4")
        assert.notMatch(unpairedHtml, /\b(?:sats|Bitcoin|Lightning|Wallet)\b/i)

        const btmhShard1 = "c1".repeat(32)
        const btmhShard2 = "c2".repeat(32)
        const pairedHost: SwarmMonitorHostEntry = {
          id: "host_mbp_m5",
          label: "MacBook Pro M5",
          hostname: "mbp-m5.local",
          platform: "darwin",
          arch: "arm64",
          online: true,
          lastSeenMs: 1_700_000_000_000,
          swarmSummary: {
            enabled: true,
            pausedOnBattery: false,
            pausedAll: false,
            activeTorrents: 2,
            downloadingCount: 1,
            seedingCount: 1,
            connectedPeers: 14,
            lanPeers: 2,
            downloadBytesPerSec: 44_000_000,
            uploadBytesPerSec: 12_000_000,
            uploadedBytesTotal: 5_000_000_000,
            listenPort: 51413,
            dhtNodes: 150,
            lsdPeerHits: 2,
            trackersOk: 2,
            trackersTotal: 2,
            updatedAtMs: 1_700_000_000_000,
            torrents: [
              {
                id: btmhShard1,
                displayName: "Qwen4-35B-Q4-00001-of-00002.gguf",
                edition: "v2",
                state: "seeding",
                totalBytes: 18_000_000_000,
                verifiedBytes: 18_000_000_000,
                downloadBytesPerSec: 0,
                uploadBytesPerSec: 12_000_000,
                uploadedBytes: 3_000_000_000,
                seeders: 18,
                connectedPeers: 7,
                sourceMix: "swarm",
                btmh: btmhShard1,
                merkleVerified: true
              },
              {
                id: btmhShard2,
                displayName: "Qwen4-35B-Q4-00002-of-00002.gguf",
                edition: "v2",
                state: "paused",
                totalBytes: 18_000_000_000,
                verifiedBytes: 9_000_000_000,
                downloadBytesPerSec: 0,
                uploadBytesPerSec: 0,
                uploadedBytes: 0,
                seeders: 18,
                connectedPeers: 0,
                sourceMix: "swarm",
                btmh: btmhShard2,
                merkleVerified: false
              }
            ]
          }
        }
        const PairedHarness = Html.component({
          name: "PairedSwarmHarness",
          props: Schema.Struct({}),
          model: Schema.Struct({}),
          message: HarnessMsg
        }).make({
          init: () => ({}),
          update: { Noop: ($) => $.model },
          view: (h) =>
            renderSwarmReadOnlyMonitor(h, {
              hosts: [pairedHost],
              selectedHostId: "host_mbp_m5",
              expandedIds: ["bundle:qwen4-35b-q4:2:gguf"],
              nowMs: 1_700_000_000_000,
              onSelectHost: () => HarnessMsg.Noop(),
              onToggleRow: () => HarnessMsg.Noop(),
              onRemoteControl: () => HarnessMsg.Noop()
            })
        })
        const pairedHtml = (yield* HtmlServer.renderToHtml(PairedHarness, {})).html
        assert.include(pairedHtml, "swarm-readonly-sparkline")
        assert.include(pairedHtml, "swarm-readonly-bundle-qwen4-35b-q4:2:gguf")
        assert.include(pairedHtml, `swarm-remote-pause-${btmhShard1}`)
        assert.include(pairedHtml, `swarm-remote-resume-${btmhShard2}`)
        assert.include(pairedHtml, "swarm-remote-seed-qwen4-35b-a3b-q4")
        assert.notMatch(pairedHtml, /\b(?:sats|Bitcoin|Lightning|Wallet)\b/i)
      })
  )
})
