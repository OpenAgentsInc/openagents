/**
 * Tear Browser UI State-Tree & Streaming Model Test (`@anomaly/tear-browser`, `*.tear.tsx`)
 * for Post-Coalesce Psionic Code Mobile (`#15058`).
 *
 * Drives the real `PsionicMobileApp` (`apps/psionic-mobile/src/App.ts`) at `390x844` over a
 * deterministic `window.webkit.messageHandlers.psionicMobile` bridge across:
 *   1. `#15080` `ui-mode-v2` coercion (`loadPersistedUiMode() === "zeratul"`,
 *      `normalizeMobileUiMode("full") === "zeratul"`) + Zeratul Mode (`psionic/zeratul`)
 *   2. Lazy Full Mode (`PsionicMobileApp({ initialUiMode: "full" })`) interactive flows:
 *      - Unpaired Arcade pairing landing (`psi pair` copy, Paste link -> Confirm host -> Redeem)
 *      - Populated Inbox (Needs input / Active / Snoozed / Settled + `_psionic._tcp` + Cloud mirror)
 *      - Live Thread SSE `Delta` streaming (`mendStreamingMarkdown` mid-fence -> settled code block)
 *      - `DiffView` drawer, Thread Controls (`allow-all` / `bypassPermissions` default),
 *        `/` & `@file` composer fuzzy autocomplete, New Thread worktree drawer, and `Hosts` + Doctor
 *   3. Preset matrix (`pair-default`, `pair-lan`, `pair-confirm`, `pair-error`, `inbox-empty`,
 *      `inbox-populated`, `inbox-new-thread`, `thread-streaming`, `thread-permission`,
 *      `thread-question`, `thread-plan`, `thread-cloud-mirror`, `sheet-external-cli`,
 *      `sheet-diff-drawer`, `sheet-thread-controls`, `sheet-attach`, `sheet-terminal-vt`,
 *      `hosts-doctor`, `zealot-gym-control`)
 *
 * Asserts on every step: `0` console errors, `0` page errors, `0` horizontal overflow at `390x844`,
 * `0` forbidden crypto/sats tokens in Cloud UI, intact `ui-mode-v2` coercion, and `allow-all` default.
 *
 * Harness-only planted bug (`--plant-bug`): `overflow-and-drop-allow-all-on-drawer` (strictly inside
 * this test file, NEVER in shipped code) simulates horizontal layout overflow + `ask` permission drift.
 */
import { Effect, Exit, Scope } from "effect"
import { BrowserHost } from "effect/ui/html"
import { assert, choice, expect, test, type Choice } from "@anomaly/tear/mbt"
import { browser, type MountContext } from "@anomaly/tear-browser"
import { applyColorTheme } from "@openagentsinc/ui/tokens"
import { PsionicMobileApp } from "../src/App.ts"
import { findMobileScreenPreset } from "../src/screenAtlas.ts"
import {
  DEFAULT_MOBILE_PERMISSION_MODE,
  uiPermissionToWire,
  wirePermissionToUi
} from "../src/workspaceControls.ts"
import { loadPersistedUiMode, normalizeMobileUiMode } from "../src/zeratulMode.ts"

const BUG_ID = "overflow-and-drop-allow-all-on-drawer"

export const PRESET_MATRIX_IDS = [
  "pair-default",
  "pair-lan",
  "pair-confirm",
  "pair-error",
  "inbox-empty",
  "inbox-populated",
  "inbox-new-thread",
  "thread-streaming",
  "thread-permission",
  "thread-question",
  "thread-plan",
  "thread-cloud-mirror",
  "sheet-external-cli",
  "sheet-diff-drawer",
  "sheet-thread-controls",
  "sheet-attach",
  "sheet-terminal-vt",
  "hosts-doctor",
  "zealot-gym-control"
] as const

export type PresetMatrixId = (typeof PRESET_MATRIX_IDS)[number]

interface TearBridgeWindow extends Window {
  __PSIONIC_MOBILE_INIT__?: Record<string, unknown>
  __psionicMobileRecv?: (frame: unknown) => void
  __psionicMobileSseFrame?: (frame: unknown) => void
  __TEAR_SWITCH_SURFACE__?: (
    surface: "zeratul_live" | "full_live" | "preset",
    presetId?: string
  ) => Promise<void>
  __TEAR_NOTE_DRAWER__?: () => void
  __TEAR_MOBILE_STATE__?: {
    hosts: Array<Record<string, unknown>>
    openStreamIds: Array<string>
    seq: number
    pageErrors: Array<string>
  }
  webkit?: {
    messageHandlers: {
      psionicMobile: {
        postMessage: (msg: Record<string, unknown>) => void
      }
    }
  }
}

function installDeterministicMobileBridge(): void {
  const win = window as TearBridgeWindow
  const bridgeState = {
    hosts: [] as Array<Record<string, unknown>>,
    openStreamIds: [] as Array<string>,
    seq: 2,
    pageErrors: [] as Array<string>
  }
  win.__TEAR_MOBILE_STATE__ = bridgeState

  window.addEventListener("error", (ev) => {
    bridgeState.pageErrors.push(ev.message || "window.error")
  })
  window.addEventListener("unhandledrejection", (ev) => {
    bridgeState.pageErrors.push(String(ev.reason ?? "unhandledrejection"))
  })

  win.__PSIONIC_MOBILE_INIT__ = {
    schema: "oa.psionic.mobile.v1",
    os: "ios",
    appVersion: "0.7.0",
    buildNumber: "26",
    delivery: "embedded",
    initialSeq: 1,
    uiMode: "full" // Must coerce to "zeratul" via loadPersistedUiMode() (#15080)!
  }

  const studioHost = {
    hostId: "srv_studio_1",
    displayName: "Studio Mac",
    authority: "192.168.1.42:49100",
    platform: "darwin-arm64",
    version: "0.7.0",
    deviceId: "dev_tear_1",
    expiresAt: "2028-01-01T00:00:00Z",
    candidateUrls: [
      { kind: "lan", url: "http://192.168.1.42:49100" },
      { kind: "tailscale", url: "https://studio-mac.tailnet.ts.net" }
    ],
    activeUrl: "http://192.168.1.42:49100",
    activeRouteKind: "lan",
    rttMs: 3,
    reachability: "connected",
    lastSeenAt: "2026-12-25T12:00:00Z"
  }

  const sessions = [
    {
      id: "ses_stream_1",
      title: "Zeratul streaming verification",
      status: "running",
      model: "psionic/zeratul",
      cwd: "~/work/openagents",
      gitBranch: "main",
      updatedAt: "Just now",
      updatedAtMs: 1_766_700_000_000,
      turns: 1,
      latestSeq: 2,
      pendingApprovals: []
    },
    {
      id: "ses_settled_1",
      title: "Arcade DiffView & preview audit",
      status: "idle",
      model: "google/gemini-4-carbon",
      cwd: "~/work/openagents",
      gitBranch: "feat/mobile-e2e",
      updatedAt: "4m",
      updatedAtMs: 1_766_699_760_000,
      turns: 2,
      latestSeq: 8,
      pendingApprovals: []
    }
  ]

  const sampleDiff = {
    file: "apps/psionic-mobile/src/zeratulMode.ts",
    before: "export const DEFAULT_MODE = 'ask'\n",
    after: "export const DEFAULT_MODE = 'allow-all'\n",
    additions: 1,
    deletions: 1,
    status: "modified"
  }

  const reply = (id: unknown, ok: boolean, result?: unknown, error?: string) => {
    queueMicrotask(() => {
      win.__psionicMobileRecv?.(ok ? { id, ok: true, result } : { id, ok: false, error })
    })
  }

  win.webkit = {
    messageHandlers: {
      psionicMobile: {
        postMessage(msg) {
          const id = msg["id"]
          const method = String(msg["method"] ?? "")
          const params = (msg["params"] as Record<string, unknown> | undefined) ?? {}

          if (method === "boot.getInitSnapshot") {
            return reply(id, true, { ok: true, seq: 1, source: "embedded" })
          }
          if (method === "hosts.list" || method === "hosts.race") {
            return reply(id, true, { hosts: bridgeState.hosts })
          }
          if (method === "hosts.discoverLan") {
            return reply(id, true, {
              discoveredHosts: [
                {
                  serverId: "srv_lan_1",
                  displayName: "Studio Mac LAN",
                  host: "192.168.1.42",
                  port: 49100,
                  serviceName: "_psionic._tcp"
                }
              ]
            })
          }
          if (method === "hosts.previewPair") {
            return reply(id, true, {
              preview: {
                rawInput: String(params["rawInput"] ?? ""),
                authority: "192.168.1.42:49100",
                sanitizedName: "Studio Mac",
                code: "742-918",
                confirmationCode: "K7M-4QP",
                candidateUrls: [
                  { kind: "lan", url: "http://192.168.1.42:49100" },
                  { kind: "tailscale", url: "https://studio-mac.tailnet.ts.net" }
                ],
                redeemUrl: "http://192.168.1.42:49100",
                hostPublicKeySpki: "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAETearPin"
              }
            })
          }
          if (method === "hosts.redeemPair") {
            bridgeState.hosts = [studioHost]
            return reply(id, true, { host: studioHost })
          }
          if (method === "hosts.diagnose") {
            return reply(id, true, {
              doctor: {
                hostId: String(params["hostId"] ?? "srv_studio_1"),
                stage1Issues: [],
                vpnActive: false,
                networkType: "wifi",
                probes: [
                  {
                    url: "http://192.168.1.42:49100",
                    kind: "lan",
                    status: "ok",
                    rttMs: 3,
                    detail: "HTTP 200 (TLS pinned)"
                  }
                ]
              }
            })
          }
          if (method === "auth.cloudVault") {
            return reply(id, true, {
              ok: true,
              cloudVault: {
                loggedIn: true,
                accountId: "acct_tear_1",
                email: "chris@openagents.com",
                label: "chris@openagents.com",
                origin: "https://openagents.com",
                usdCreditsFormatted: "$48.50",
                balanceUsdMicros: 48_500_000,
                e2eeVaultUnlocked: true,
                keyEpoch: 3
              }
            })
          }
          if (method === "share.drainPending") {
            return reply(id, true, { shares: [] })
          }
          if (method === "media.pickAttachments") {
            return reply(id, true, { attachments: [] })
          }
          if (method === "search.fuzzyRank") {
            const cands = Array.isArray(params["candidates"])
              ? (params["candidates"] as Array<string>)
              : []
            const q = String(params["query"] ?? "").toLowerCase()
            const matches = cands
              .map((value, index) => ({
                value,
                index,
                score: value.toLowerCase().includes(q) ? 100 - index : -1
              }))
              .filter((m) => m.score >= 0)
              .slice(0, 12)
            return reply(id, true, { matches })
          }
          if (method === "ota.getStatus") {
            return reply(id, true, {
              ota: {
                schema: "oa.psionic.mobile.pmu1.v1",
                bootSlot: "embedded",
                embeddedGeneration: 1,
                activeGeneration: 1,
                stagedGeneration: 0,
                stagedStrikes: 0,
                quarantinedGenerations: [],
                runtimeFingerprint: "a".repeat(64)
              }
            })
          }
          if (method === "transport.openSse") {
            const streamId = String(params["streamId"] ?? "sse_tear_1")
            if (!bridgeState.openStreamIds.includes(streamId)) {
              bridgeState.openStreamIds.push(streamId)
            }
            reply(id, true, { streamId })
            queueMicrotask(() => {
              win.__psionicMobileSseFrame?.({
                streamId,
                hostId: "srv_studio_1",
                kind: "open"
              })
            })
            return
          }
          if (method === "transport.closeSse") {
            return reply(id, true, { ok: true })
          }
          if (method === "transport.request") {
            const rawPath = String(params["path"] ?? "/api/health").split("?")[0]!
            const reqMethod = String(params["method"] ?? "GET").toUpperCase()
            if (rawPath === "/api/health") {
              return reply(id, true, { status: 200, body: JSON.stringify({ ok: true, id: "srv_studio_1" }) })
            }
            if (rawPath === "/api/session" && reqMethod === "GET") {
              return reply(id, true, { status: 200, body: JSON.stringify({ sessions }) })
            }
            if (rawPath === "/api/catalog/session") {
              return reply(id, true, {
                status: 200,
                body: JSON.stringify({
                  sessions: [
                    {
                      id: "cat_ext_1",
                      harness: "codex",
                      title: "External CLI session",
                      cwd: "~/work/openagents",
                      model: "google/gemini-4-carbon",
                      updatedAt: "2026-12-25T11:55:00Z",
                      turnCount: 3,
                      messageCount: 6
                    }
                  ]
                })
              })
            }
            if (rawPath === "/api/workspace/recent") {
              return reply(id, true, {
                status: 200,
                body: JSON.stringify({
                  defaultCwd: "~/work/openagents",
                  workspaces: [
                    {
                      path: "~/work/openagents",
                      name: "openagents",
                      branch: "main",
                      isWorktree: false,
                      updatedAt: "2026-12-25T12:00:00Z"
                    }
                  ]
                })
              })
            }
            if (rawPath === "/api/session/ses_stream_1" || rawPath === "/api/session/ses_settled_1") {
              const sid = rawPath.endsWith("ses_stream_1") ? "ses_stream_1" : "ses_settled_1"
              const base = sessions.find((s) => s.id === sid)!
              return reply(id, true, {
                status: 200,
                body: JSON.stringify({
                  ...base,
                  reasoningEffort: "medium",
                  permissionMode: "bypassPermissions",
                  availableModels: ["psionic/zeratul", "google/gemini-4-carbon"]
                })
              })
            }
            if (rawPath === "/api/session/ses_stream_1/log") {
              const body = `id: 1\nevent: turn_start\ndata: ${JSON.stringify({
                seq: 1,
                type: "turn_start",
                turnNumber: 1,
                prompt: "Verify streaming Markdown & allow-all default"
              })}\n\n`
              return reply(id, true, { status: 200, body })
            }
            if (rawPath === "/api/session/ses_settled_1/log") {
              const body =
                [
                  `id: 1\nevent: turn_start\ndata: ${JSON.stringify({
                    seq: 1,
                    type: "turn_start",
                    turnNumber: 1,
                    prompt: "Inspect DiffView & localhost preview"
                  })}`,
                  `id: 2\nevent: turn_event\ndata: ${JSON.stringify({
                    seq: 2,
                    type: "turn_event",
                    turnNumber: 1,
                    event: {
                      _tag: "Delta",
                      turnId: "ses_settled_1:turn_1",
                      text: "Dev server ready at http://localhost:5179/preview and `/api/session/ses_settled_1/file?path=shot.png&ticket=psf1_demo`\n\n```ts\nexport const ok = true\n```"
                    }
                  })}`,
                  `id: 3\nevent: turn_end\ndata: ${JSON.stringify({
                    seq: 3,
                    type: "turn_end",
                    turnNumber: 1,
                    status: "completed"
                  })}`
                ].join("\n\n") + "\n\n"
              return reply(id, true, { status: 200, body })
            }
            if (rawPath.endsWith("/diff")) {
              return reply(id, true, {
                status: 200,
                body: JSON.stringify({
                  sessionID: "ses_settled_1",
                  branch: "feat/mobile-e2e",
                  diffs: [sampleDiff]
                })
              })
            }
            if (rawPath.endsWith("/fs/list")) {
              return reply(id, true, {
                status: 200,
                body: JSON.stringify({
                  sessionID: "ses_settled_1",
                  path: "",
                  entries: [
                    { name: "src", path: "src", kind: "dir" },
                    { name: "App.ts", path: "src/App.ts", kind: "file", size: 4096 }
                  ]
                })
              })
            }
            if (rawPath.endsWith("/fs/search")) {
              return reply(id, true, {
                status: 200,
                body: JSON.stringify({
                  sessionID: "ses_settled_1",
                  files: ["apps/psionic-mobile/src/App.ts", "apps/psionic-mobile/src/zeratulMode.ts"]
                })
              })
            }
            if (rawPath.endsWith("/git/status")) {
              return reply(id, true, {
                status: 200,
                body: JSON.stringify({
                  isRepo: true,
                  branch: "feat/mobile-e2e",
                  ahead: 1,
                  behind: 0,
                  entries: [{ path: "apps/psionic-mobile/src/zeratulMode.ts", indexStatus: "M", worktreeStatus: " " }]
                })
              })
            }
            return reply(id, true, { status: 200, body: "{}" })
          }
          return reply(id, true, { ok: true })
        }
      }
    }
  }
}

export function mount(root: HTMLElement, ctx: MountContext): void {
  const plantedBugActive = ctx.bug === BUG_ID
  applyColorTheme("psionic", { persist: false })
  installDeterministicMobileBridge()

  const persistedUiMode = loadPersistedUiMode()
  const coercedFromFull = normalizeMobileUiMode("full")
  const effectiveDefaultPerm = plantedBugActive ? "ask" : DEFAULT_MOBILE_PERMISSION_MODE
  const effectiveWirePerm = uiPermissionToWire(
    plantedBugActive ? "ask" : wirePermissionToUi(undefined)
  )

  const harnessEl = document.createElement("div")
  harnessEl.setAttribute("data-testid", "tear-mobile-harness")
  harnessEl.setAttribute("data-surface", "zeratul_live")
  harnessEl.setAttribute("data-preset-id", "inbox-populated")
  harnessEl.setAttribute("data-persisted-ui-mode", persistedUiMode)
  harnessEl.setAttribute("data-coerced-full-mode", coercedFromFull)
  harnessEl.setAttribute("data-default-perm", effectiveDefaultPerm)
  harnessEl.setAttribute("data-default-wire-perm", effectiveWirePerm)
  harnessEl.style.cssText = "width:100%;height:100vh;position:relative"

  const overflowProbeEl = document.createElement("div")
  overflowProbeEl.setAttribute("data-testid", "planted-overflow-slot")
  overflowProbeEl.style.cssText = "width:0;height:0;overflow:hidden"
  harnessEl.appendChild(overflowProbeEl)

  const appContainer = document.createElement("div")
  appContainer.setAttribute("id", "app")
  harnessEl.appendChild(appContainer)
  root.replaceChildren(harnessEl)

  let activeScope: Scope.Closeable | undefined

  const applyPlantedOverflow = (drawerTriggered: boolean): void => {
    if (plantedBugActive && drawerTriggered) {
      overflowProbeEl.style.cssText = "width:540px;height:4px"
    } else {
      overflowProbeEl.style.cssText = "width:0;height:0;overflow:hidden"
    }
  }

  const switchSurface = async (
    surface: "zeratul_live" | "full_live" | "preset",
    presetId: string = "inbox-populated"
  ): Promise<void> => {
    if (activeScope !== undefined) {
      await Effect.runPromise(Scope.close(activeScope, Exit.void))
      activeScope = undefined
    }
    appContainer.replaceChildren()
    const scope = Scope.makeUnsafe()
    activeScope = scope
    harnessEl.setAttribute("data-surface", surface)
    harnessEl.setAttribute("data-preset-id", presetId)
    applyPlantedOverflow(surface === "preset" && presetId.startsWith("sheet-"))

    if (surface === "preset") {
      const preset = findMobileScreenPreset(presetId)
      if (preset !== undefined) {
        await Effect.runPromise(
          BrowserHost.mountEffect(
            PsionicMobileApp,
            { presetModel: preset.model },
            appContainer
          ).pipe(Scope.provide(scope))
        )
        return
      }
    }

    await Effect.runPromise(
      BrowserHost.mountEffect(
        PsionicMobileApp,
        surface === "full_live" ? { initialUiMode: "full" } : {},
        appContainer
      ).pipe(Scope.provide(scope))
    )
  }

  const win = window as TearBridgeWindow
  win.__TEAR_SWITCH_SURFACE__ = switchSurface
  win.__TEAR_NOTE_DRAWER__ = () => applyPlantedOverflow(true)

  void switchSurface("zeratul_live", "inbox-populated")
}

export type MobileStatesAction =
  | { readonly op: "switchZeratulLive" }
  | { readonly op: "switchFullLive" }
  | { readonly op: "previewPairUri" }
  | { readonly op: "confirmPairHost" }
  | { readonly op: "openLiveStreamThread" }
  | { readonly op: "pushStreamingMarkdownChunk"; readonly closeFence: boolean }
  | { readonly op: "openThreadControlsDrawer" }
  | { readonly op: "triggerSlashAutocomplete" }
  | { readonly op: "openHostsTab" }
  | { readonly op: "selectPreset"; readonly presetId: PresetMatrixId }

export interface MobileStatesSnapshot {
  readonly surface: string
  readonly presetId: string
  readonly uiModeAttr: string
  readonly persistedUiMode: string
  readonly coercedFullMode: string
  readonly defaultPerm: string
  readonly defaultWirePerm: string
  readonly pairedHostCount: number
  readonly hasPairUriInput: boolean
  readonly hasConfirmPairBtn: boolean
  readonly hasOpenStreamBtn: boolean
  readonly hasThreadPane: boolean
  readonly hasThreadControlsBtn: boolean
  readonly hasComposerInput: boolean
  readonly hasMobileNav: boolean
  readonly overflowX: boolean
  readonly scrollWidth: number
  readonly clientWidth: number
  readonly pageErrorCount: number
  readonly hasCryptoLeakInCloudCard: boolean
  readonly hasRootMount: boolean
}

export interface MobileStatesModel {
  expectedSurface: "zeratul_live" | "full_live" | "preset"
  expectedPresetId: string
  fenceOpen: boolean
}

const resolveCompiledMobileCssPath = async (): Promise<string | undefined> => {
  try {
    const fsMod = await import(/* @vite-ignore */ `${"node"}:fs`)
    const pathMod = await import(/* @vite-ignore */ `${"node"}:path`)
    const urlMod = await import(/* @vite-ignore */ `${"node"}:url`)
    const assetsDir = pathMod.resolve(
      pathMod.dirname(urlMod.fileURLToPath(import.meta.url)),
      "../dist/assets"
    )
    if (!fsMod.existsSync(assetsDir)) return undefined
    const cssFile = fsMod.readdirSync(assetsDir).find((f: string) => f.endsWith(".css"))
    return cssFile ? pathMod.join(assetsDir, cssFile) : undefined
  } catch {
    return undefined
  }
}

const isElementVisibleInDom = (selector: string): boolean => {
  const el = document.querySelector(selector) as HTMLElement | null
  if (!el) return false
  const rect = el.getBoundingClientRect()
  return rect.width > 0 && rect.height > 0
}

const uiHost = browser<{ consoleErrors: string[] }, MobileStatesAction, MobileStatesSnapshot>({
  viewport: { width: 390, height: 844 },
  start: async (page) => {
    const cssPath = await resolveCompiledMobileCssPath()
    if (cssPath) {
      await page.addStyleTag({ path: cssPath })
    } else {
      await page.addStyleTag({
        content:
          "html,body{margin:0;padding:0;max-width:100vw;overflow-x:hidden}*,*::before,*::after{box-sizing:border-box}"
      })
    }
    const consoleErrors: string[] = []
    page.on("console", (msg) => {
      if (msg.type() === "error") {
        consoleErrors.push(msg.text())
      }
    })
    page.on("pageerror", (err) => {
      consoleErrors.push(err.message || String(err))
    })
    return { consoleErrors }
  },
  // Each `act` triggers a single non-blocking UI action and returns immediately so Tear's
  // virtual clock advances timers, Effect fibers, and requestAnimationFrame deterministically!
  act: async (page, action) => {
    if (action.op === "switchZeratulLive") {
      await page.evaluate(() => {
        void (window as TearBridgeWindow).__TEAR_SWITCH_SURFACE__?.("zeratul_live")
      })
      return { ok: true }
    }
    if (action.op === "switchFullLive") {
      await page.evaluate(() => {
        void (window as TearBridgeWindow).__TEAR_SWITCH_SURFACE__?.("full_live")
      })
      return { ok: true }
    }
    if (action.op === "previewPairUri") {
      await page
        .getByTestId("pair-uri-input")
        .fill("psioniccode://pair?c=742-918&u=http://192.168.1.42:49100&n=Studio%20Mac")
      await page.getByTestId("preview-pair-btn").click()
      return { ok: true }
    }
    if (action.op === "confirmPairHost") {
      await page.getByTestId("confirm-pair-btn").click()
      return { ok: true }
    }
    if (action.op === "openLiveStreamThread") {
      await page.getByTestId("open-live-ses_stream_1").click()
      return { ok: true }
    }
    if (action.op === "pushStreamingMarkdownChunk") {
      await page.evaluate((closeFence) => {
        const w = window as TearBridgeWindow
        const st = w.__TEAR_MOBILE_STATE__
        if (!st) return
        const streamId = st.openStreamIds[st.openStreamIds.length - 1] ?? "sse_tear_1"
        const seqNum = ++st.seq
        w.__psionicMobileSseFrame?.({
          streamId,
          hostId: "srv_studio_1",
          kind: "event",
          eventType: "turn_event",
          lastEventId: String(seqNum),
          data: JSON.stringify({
            seq: seqNum,
            type: "turn_event",
            turnNumber: 1,
            event: {
              _tag: "Delta",
              turnId: "ses_stream_1:turn_1",
              text: closeFence
                ? "\n```\n\nSettled cleanly."
                : "### Streaming Check\n\n```ts\nexport const x = 42"
            }
          })
        })
      }, action.closeFence)
      return { ok: true }
    }
    if (action.op === "openThreadControlsDrawer") {
      await page.evaluate(() => (window as TearBridgeWindow).__TEAR_NOTE_DRAWER__?.())
      await page.getByTestId("thread-controls-btn").click()
      return { ok: true }
    }
    if (action.op === "triggerSlashAutocomplete") {
      await page.getByTestId("composer-input").fill("/")
      return { ok: true }
    }
    if (action.op === "openHostsTab") {
      await page.getByTestId("mobile-nav").getByText("Hosts").click()
      return { ok: true }
    }
    await page.evaluate((pid) => {
      void (window as TearBridgeWindow).__TEAR_SWITCH_SURFACE__?.("preset", pid)
    }, action.presetId)
    return { ok: true }
  },
  observe: async (page, _ctx, app) => {
    const domSnap = await page.evaluate(() => {
      const vis = (sel: string): boolean => {
        const el = document.querySelector(sel) as HTMLElement | null
        if (!el) return false
        const r = el.getBoundingClientRect()
        return r.width > 0 && r.height > 0
      }
      const harness = document.querySelector('[data-testid="tear-mobile-harness"]')
      const root = document.querySelector('[data-testid="psionic-mobile-root"]')
      const cloudCard = document.querySelector('[data-testid="pm-cloud-account-card"]')
      const cloudText = (cloudCard?.textContent ?? "").toLowerCase()
      const hasCryptoLeakInCloudCard =
        /\b(sats|satoshis|bitcoin|lightning|wallet)\b/i.test(cloudText)
      const w = window as TearBridgeWindow
      const docEl = document.documentElement
      const modalOpen = Boolean(document.querySelector('[data-testid$="-drawer"], [data-testid="terminal-vt-sheet"]'))
      return {
        surface: harness?.getAttribute("data-surface") ?? "",
        presetId: harness?.getAttribute("data-preset-id") ?? "",
        uiModeAttr: root?.getAttribute("data-ui-mode") ?? "",
        persistedUiMode: harness?.getAttribute("data-persisted-ui-mode") ?? "",
        coercedFullMode: harness?.getAttribute("data-coerced-full-mode") ?? "",
        defaultPerm: harness?.getAttribute("data-default-perm") ?? "",
        defaultWirePerm: harness?.getAttribute("data-default-wire-perm") ?? "",
        pairedHostCount: w.__TEAR_MOBILE_STATE__?.hosts.length ?? 0,
        hasPairUriInput: !modalOpen && vis('[data-testid="pair-uri-input"]'),
        hasConfirmPairBtn: !modalOpen && vis('[data-testid="confirm-pair-btn"]'),
        hasOpenStreamBtn: !modalOpen && vis('[data-testid="open-live-ses_stream_1"]'),
        hasThreadPane: vis('[data-testid="thread-pane"]'),
        hasThreadControlsBtn: !modalOpen && vis('[data-testid="thread-controls-btn"]'),
        hasComposerInput: !modalOpen && vis('[data-testid="composer-input"]'),
        hasMobileNav: !modalOpen && vis('[data-testid="mobile-nav"]'),
        scrollWidth: docEl.scrollWidth,
        clientWidth: docEl.clientWidth,
        overflowX: docEl.scrollWidth > docEl.clientWidth + 1,
        inPageErrors: w.__TEAR_MOBILE_STATE__?.pageErrors.length ?? 0,
        hasCryptoLeakInCloudCard,
        hasRootMount: root !== null
      }
    })
    void isElementVisibleInDom
    return {
      ...domSnap,
      pageErrorCount: domSnap.inPageErrors + app.consoleErrors.length
    }
  }
})

export type MobileStatesSystemAction = { readonly ui: MobileStatesAction }

export default test<MobileStatesSystemAction, MobileStatesModel, { ui: typeof uiHost }>({
  id: "psionic-mobile-states-e2e",
  description:
    "Post-Coalesce Psionic Mobile Zeratul default + Full Mode screen states, streaming Markdown, drawers, allow-all default, and 0 horizontal overflow at 390x844",
  bug: BUG_ID,
  maxSteps: 12,
  hosts: { ui: uiHost },

  state: () => ({
    expectedSurface: "zeratul_live",
    expectedPresetId: "inbox-populated",
    fenceOpen: false
  }),

  choices(w): Choice<MobileStatesSystemAction>[] {
    const snap = w.snapshots.ui
    const s = w.state
    const out: Choice<MobileStatesSystemAction>[] = [
      choice({ ui: { op: "switchZeratulLive" } }, 2),
      choice({ ui: { op: "switchFullLive" } }, 3)
    ]

    if (snap.surface !== "preset") {
      if (snap.hasPairUriInput) {
        out.push(choice({ ui: { op: "previewPairUri" } }, 5))
      }
      if (snap.hasConfirmPairBtn) {
        out.push(choice({ ui: { op: "confirmPairHost" } }, 6))
      }
      if (snap.hasOpenStreamBtn) {
        out.push(choice({ ui: { op: "openLiveStreamThread" } }, 4))
      }
      if (snap.hasThreadPane) {
        out.push(
          choice({ ui: { op: "pushStreamingMarkdownChunk", closeFence: s.fenceOpen } }, 4)
        )
      }
      if (snap.hasThreadControlsBtn) {
        out.push(choice({ ui: { op: "openThreadControlsDrawer" } }, 3))
      }
      if (snap.hasComposerInput) {
        out.push(choice({ ui: { op: "triggerSlashAutocomplete" } }, 2))
      }
      if (snap.hasMobileNav) {
        out.push(choice({ ui: { op: "openHostsTab" } }, 2))
      }
    }

    for (const presetId of PRESET_MATRIX_IDS) {
      out.push(choice({ ui: { op: "selectPreset", presetId } }, 1))
    }
    return out
  },

  reply(w, sent) {
    const raw = sent.action as unknown as MobileStatesAction | MobileStatesSystemAction
    const action = "ui" in raw ? raw.ui : raw
    if (action.op === "switchZeratulLive") {
      w.state.expectedSurface = "zeratul_live"
      w.state.fenceOpen = false
    } else if (action.op === "switchFullLive") {
      w.state.expectedSurface = "full_live"
      w.state.fenceOpen = false
    } else if (action.op === "pushStreamingMarkdownChunk") {
      w.state.fenceOpen = !action.closeFence
    } else if (action.op === "selectPreset") {
      w.state.expectedSurface = "preset"
      w.state.expectedPresetId = action.presetId
      w.state.fenceOpen = false
    }
  },

  check(w) {
    const snap = w.snapshots.ui
    assert(snap.hasRootMount, "psionic-mobile-root-mounted")
    expect(snap.persistedUiMode, "ui-mode-v2-default-zeratul").toEqual("zeratul")
    expect(snap.coercedFullMode, "ui-mode-v2-coerces-full-to-zeratul").toEqual("zeratul")
    expect(snap.defaultPerm, "default-permission-allow-all").toEqual("allow-all")
    expect(snap.defaultWirePerm, "default-wire-permission-bypass").toEqual("bypassPermissions")
    expect(snap.pageErrorCount, "zero-console-and-page-errors").toEqual(0)
    assert(
      !snap.overflowX,
      "zero-horizontal-overflow-390x844",
      `horizontal overflow detected: scrollWidth=${snap.scrollWidth} > clientWidth=${snap.clientWidth} on surface=${snap.surface} preset=${snap.presetId}`
    )
    expect(snap.hasCryptoLeakInCloudCard, "usd-only-cloud-account-chrome").toEqual(false)
    expect(snap.surface, "active-surface-matches-model").toEqual(w.state.expectedSurface)
    if (w.state.expectedSurface === "zeratul_live") {
      expect(snap.uiModeAttr, "zeratul-surface-renders-zeratul-mode").toEqual("zeratul")
    } else {
      expect(snap.uiModeAttr, "full-or-preset-renders-full-mode").toEqual("full")
    }
  }
})
