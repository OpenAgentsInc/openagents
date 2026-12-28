/**
 * Issue `#15127` (`M6`) — Shared Coalesce 3-Path Mobile Onboarding Sheet,
 * Remote Host Quickstart Control Rail, and Offline `LocalOnDevice` Wi-Fi Gate.
 *
 * 100% shared Effect v4 + `@openagentsinc/ui` (`defaultTheme: "psionic"`,
 * runtime switchable `psionic | darklit | arcade`, `0` native UI forks,
 * `0` hex literals, USD credits only, `"Log in"` never `"Sign in"`).
 */
import {
  type CoalesceCapabilityGrant,
  type PsionicExecutionTier,
  verifyCapabilityGrantChain
} from "@openagentsinc/coalesce"
import {
  Advanced,
  ArcadeArwesButton,
  ArcadeCopyButton,
  Button,
  InspectorCard,
  RingGlyph,
  Row,
  RowList,
  ThemeSwitcher,
  type UiColorThemeId,
  type UiSlot,
  WordSwitcher
} from "@openagentsinc/ui"
import type { Html } from "effect/ui/html"
import {
  type DiscoveredLanHost,
  type PairedHostSummary,
  requestHostJson
} from "./bridge.ts"
import {
  EDGE_DECODER_MAX_BG_DRAIN_MS,
  OFFLINE_LOCAL_ON_DEVICE_TOTAL_BYTES,
  type OfflineDownloadNetworkState,
  evaluateOfflineOnDeviceReadiness
} from "./edgeDecoderUi.ts"

export type MobileOnboardingPath = "cloud" | "pair" | "offline"

export const MOBILE_ONBOARDING_TIER_BY_PATH: Readonly<
  Record<MobileOnboardingPath, PsionicExecutionTier>
> = {
  cloud: "OpenAgentsCloud",
  pair: "PairedHost",
  offline: "LocalOnDevice"
}

export const MOBILE_ROOT_CAPABILITY_GRANTS: ReadonlyArray<CoalesceCapabilityGrant> = [
  {
    via: ["ui/pair-sheet"],
    capabilities: ["camera", "gpu.nativeUnderlay"]
  },
  {
    via: ["ui/cloud-sheet"],
    capabilities: ["passkey", "oauth"]
  },
  {
    via: ["session/mcp"],
    capabilities: ["calendar", "reminders", "contacts", "location", "timers"]
  }
]

export interface RemoteHostQuickstartView {
  readonly hostId: string
  readonly hostName: string
  readonly hardwareTier: "pq4a-ready" | "compact-only" | "cloud-only"
  readonly recommendedPackId: string
  readonly recommendedPackName: string
  readonly netDownloadGiB: number
  readonly reusableSavedGiB: number
  readonly s2Loaded: boolean
  readonly activeJobId: string | null
  readonly jobStage:
    | "idle"
    | "engine"
    | "models"
    | "paused"
    | "ready"
    | "completed"
    | "failed"
  readonly jobPercent: number
  readonly pushArmed: boolean
  readonly busy: boolean
  readonly error: string | null
}

export interface CoalesceMobileOnboardingState {
  readonly selectedPath: MobileOnboardingPath
  readonly colorTheme: UiColorThemeId
  readonly network: OfflineDownloadNetworkState
  readonly allowCellularOverride: boolean
  readonly offlineInstalled: boolean
  readonly offlineDownloading: boolean
  readonly offlineDownloadPct: number
  readonly availableJetsamBytes: number
  readonly workingSetBytes: number
  readonly freeDiskBytes: number
  readonly bgDrainMs: number
  readonly advancedOpen: boolean
  readonly remoteQuickstart: RemoteHostQuickstartView | null
}

export function createInitialMobileOnboardingState(
  overrides?: Partial<CoalesceMobileOnboardingState>
): CoalesceMobileOnboardingState {
  return {
    selectedPath: "cloud",
    colorTheme: "psionic",
    network: "wifi",
    allowCellularOverride: false,
    offlineInstalled: false,
    offlineDownloading: false,
    offlineDownloadPct: 0,
    availableJetsamBytes: 2_684_354_560, // 2.5 GiB
    workingSetBytes: 2_147_483_648, // 2.0 GiB
    freeDiskBytes: 8_589_934_592, // 8.0 GiB
    bgDrainMs: 92,
    advancedOpen: false,
    remoteQuickstart: null,
    ...overrides
  }
}

export function coerceMobileOnboardingState(raw: unknown): CoalesceMobileOnboardingState {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return createInitialMobileOnboardingState()
  }
  const r = raw as Partial<CoalesceMobileOnboardingState>
  const selectedPath: MobileOnboardingPath =
    r.selectedPath === "pair" || r.selectedPath === "offline" ? r.selectedPath : "cloud"
  const colorTheme: UiColorThemeId =
    r.colorTheme === "darklit" || r.colorTheme === "arcade" ? r.colorTheme : "psionic"
  const network: OfflineDownloadNetworkState =
    r.network === "cellular" || r.network === "airplane" ? r.network : "wifi"
  return createInitialMobileOnboardingState({
    ...r,
    selectedPath,
    colorTheme,
    network
  })
}

export function canScanQrViaRootGrant(
  grants: ReadonlyArray<CoalesceCapabilityGrant> = MOBILE_ROOT_CAPABILITY_GRANTS
): boolean {
  return verifyCapabilityGrantChain(grants, ["ui/pair-sheet"], "camera")
}

// ---- Remote Host Quickstart Control over CoalesceControlPort (`transport.request`) ----

export interface HostSetupStatusWire {
  readonly local?: {
    readonly hardwareTier?: "pq4a-ready" | "compact-only" | "cloud-only"
    readonly recommendedPackId?: string
    readonly recommendedPackName?: string
    readonly recommendedDownloadBytes?: number
    readonly reusableBlobSavedBytes?: number
    readonly zeratulStack?: { readonly s2Loaded?: boolean }
  }
}

export interface HostJobsWire {
  readonly activeJob?: {
    readonly jobId?: string
    readonly stage?: RemoteHostQuickstartView["jobStage"]
    readonly percent?: number
    readonly error?: string | null
  } | null
}

export async function fetchRemoteHostQuickstartView(
  host: Pick<PairedHostSummary, "hostId" | "displayName">,
  requestFn: typeof requestHostJson = requestHostJson
): Promise<RemoteHostQuickstartView> {
  const [setupRes, jobsRes] = await Promise.all([
    requestFn<HostSetupStatusWire>(host.hostId, "GET", "/api/setup/status"),
    requestFn<HostJobsWire>(host.hostId, "GET", "/api/local-models/jobs")
  ])
  const loc = setupRes.data?.local
  const dlBytes = Math.max(0, loc?.recommendedDownloadBytes ?? 7_945_689_497)
  const savedBytes = Math.max(0, loc?.reusableBlobSavedBytes ?? 0)
  const netGiB = Math.round((Math.max(0, dlBytes - savedBytes) / 1024 ** 3) * 10) / 10
  const savedGiB = Math.round((savedBytes / 1024 ** 3) * 10) / 10
  const job = jobsRes.data?.activeJob ?? null
  return {
    hostId: host.hostId,
    hostName: host.displayName,
    hardwareTier: loc?.hardwareTier ?? "pq4a-ready",
    recommendedPackId: loc?.recommendedPackId ?? "pq4a-1224-zeratul-3tier",
    recommendedPackName: loc?.recommendedPackName ?? "PQ4A 1224",
    netDownloadGiB: netGiB,
    reusableSavedGiB: savedGiB,
    s2Loaded: loc?.zeratulStack?.s2Loaded === true,
    activeJobId: typeof job?.jobId === "string" ? job.jobId : null,
    jobStage: job?.stage ?? "idle",
    jobPercent: typeof job?.percent === "number" ? Math.round(job.percent) : 0,
    pushArmed: true,
    busy: false,
    error:
      setupRes.status >= 400 && setupRes.status !== 404
        ? `Host returned ${setupRes.status}`
        : (job?.error ?? null)
  }
}

export async function triggerRemoteHostQuickstart(
  hostId: string,
  packId?: string,
  requestFn: typeof requestHostJson = requestHostJson
): Promise<{ readonly ok: boolean; readonly jobId: string | null; readonly error: string | null }> {
  const res = await requestFn<{ readonly jobId?: string; readonly error?: string }>(
    hostId,
    "POST",
    "/api/local-models/quickstart",
    { body: packId ? { packId } : {} }
  )
  if (res.status >= 200 && res.status < 300) {
    return {
      ok: true,
      jobId: typeof res.data?.jobId === "string" ? res.data.jobId : null,
      error: null
    }
  }
  return {
    ok: false,
    jobId: null,
    error: res.data?.error ?? `Quickstart failed (${res.status})`
  }
}

export async function controlRemoteHostQuickstartJob(
  hostId: string,
  jobId: string,
  action: "pause" | "resume",
  requestFn: typeof requestHostJson = requestHostJson
): Promise<{ readonly ok: boolean; readonly error: string | null }> {
  const res = await requestFn<{ readonly error?: string }>(
    hostId,
    "POST",
    `/api/local-models/jobs/${encodeURIComponent(jobId)}/${action}`,
    { body: {} }
  )
  return res.status >= 200 && res.status < 300
    ? { ok: true, error: null }
    : { ok: false, error: res.data?.error ?? `Host returned ${res.status}` }
}

export async function ejectRemoteHostModel(
  hostId: string,
  requestFn: typeof requestHostJson = requestHostJson
): Promise<{ readonly ok: boolean; readonly error: string | null }> {
  const res = await requestFn<{ readonly error?: string }>(
    hostId,
    "POST",
    "/api/local-models/eject",
    { body: {} }
  )
  return res.status >= 200 && res.status < 300
    ? { ok: true, error: null }
    : { ok: false, error: res.data?.error ?? `Host returned ${res.status}` }
}

export async function executeRemoteHostQuickstartOp(input: {
  readonly hostId: string
  readonly hostName: string
  readonly op: "status" | "start" | "pause" | "resume" | "eject"
  readonly jobId?: string | undefined
}): Promise<RemoteHostQuickstartView> {
  if (input.op === "start") {
    await triggerRemoteHostQuickstart(input.hostId)
  } else if ((input.op === "pause" || input.op === "resume") && input.jobId) {
    await controlRemoteHostQuickstartJob(input.hostId, input.jobId, input.op)
  } else if (input.op === "eject") {
    await ejectRemoteHostModel(input.hostId)
  }
  return await fetchRemoteHostQuickstartView({
    hostId: input.hostId,
    displayName: input.hostName
  })
}

export function buildRemoteQuickstartRailProps<Msg>(
  view: RemoteHostQuickstartView | null | undefined,
  handlers: {
    readonly onStart: (hostId: string, hostName: string) => Msg
    readonly onJobAction: (hostId: string, hostName: string, jobId: string, action: "pause" | "resume") => Msg
    readonly onEject: (hostId: string, hostName: string) => Msg
  }
): RemoteHostQuickstartRailProps<Msg> | undefined {
  if (!view) return undefined
  return {
    view,
    onStartQuickstart: handlers.onStart(view.hostId, view.hostName),
    onPauseJob: (jobId) => handlers.onJobAction(view.hostId, view.hostName, jobId, "pause"),
    onResumeJob: (jobId) => handlers.onJobAction(view.hostId, view.hostName, jobId, "resume"),
    onEjectModel: handlers.onEject(view.hostId, view.hostName)
  }
}

// ---- Coalesce Shared UI Renderers (iOS + Android + Screen Atlas) ----

export interface RemoteHostQuickstartRailProps<Msg> {
  readonly view: RemoteHostQuickstartView
  readonly onStartQuickstart: Msg
  readonly onPauseJob: (jobId: string) => Msg
  readonly onResumeJob: (jobId: string) => Msg
  readonly onEjectModel: Msg
}

export function renderRemoteHostQuickstartRail<Msg>(
  h: Html.H<Msg>,
  props: RemoteHostQuickstartRailProps<Msg>
) {
  const { view } = props
  const isRunning = view.jobStage === "engine" || view.jobStage === "models"
  const isPaused = view.jobStage === "paused"
  const isReady = view.jobStage === "ready" || view.jobStage === "completed" || view.s2Loaded
  const statusText = isRunning
    ? `${view.jobPercent}%`
    : isPaused
      ? "Paused"
      : isReady
        ? "Ready"
        : `${view.netDownloadGiB} GiB`

  return h.section
    .class("flex flex-col gap-3")
    .attrs({ "data-testid": "pm-remote-quickstart-rail" })
    .children(
      InspectorCard(h, {
        name: view.recommendedPackName,
        ring: isRunning
          ? { state: "working" }
          : view.jobStage === "failed"
            ? { state: "semantic", tone: "alert" }
            : isReady
              ? { state: "semantic", tone: "ok" }
              : { state: "idle" },
        bullets: [
          `Host ${view.hostName}`,
          `Status ${statusText}`,
          view.pushArmed ? "Push alert ready" : "Push off"
        ],
        summary: view.error
          ? view.error
          : isReady
            ? "Local model ready on paired workstation."
            : "Install local models remotely on your computer.",
        action:
          isRunning && view.activeJobId
            ? {
                label: "Pause",
                onPress: props.onPauseJob(view.activeJobId),
                testId: "pm-remote-qs-pause-btn"
              }
            : isPaused && view.activeJobId
              ? {
                  label: "Resume",
                  onPress: props.onResumeJob(view.activeJobId),
                  testId: "pm-remote-qs-resume-btn"
                }
              : isReady
                ? {
                    label: "Eject model",
                    onPress: props.onEjectModel,
                    testId: "pm-remote-qs-eject-btn"
                  }
                : {
                    label: "Start setup",
                    onPress: props.onStartQuickstart,
                    testId: "pm-remote-qs-start-btn"
                  },
        testId: "pm-remote-quickstart-card"
      })
    )
}

export interface CoalesceMobileOnboardingProps<Msg> {
  readonly state: CoalesceMobileOnboardingState
  readonly cloudBusy: boolean
  readonly pairingBusy: boolean
  readonly lanHosts: ReadonlyArray<DiscoveredLanHost>
  readonly errorNotice?: string | undefined
  readonly directLinkSlot?: UiSlot<Msg> | undefined
  readonly lanDiscoverySlot?: UiSlot<Msg> | undefined
  readonly onSelectPath: (path: MobileOnboardingPath) => Msg
  readonly onSelectTheme: (theme: UiColorThemeId) => Msg
  readonly onCloudPasskeyLogin: Msg
  readonly onCloudOAuthLogin: (provider: "google" | "apple") => Msg
  readonly onScanQr: Msg
  readonly onSelectLanHost?: ((serverId: string) => Msg) | undefined
  readonly onOfflineAction: Msg
  readonly onAllowCellularToggle: (allow: boolean) => Msg
  readonly onToggleAdvanced: (open: boolean) => Msg
  readonly onOpenOfflineGym: Msg
  readonly remoteQuickstartProps?: RemoteHostQuickstartRailProps<Msg> | undefined
}

export function renderCoalesceMobileOnboardingSheet<Msg>(
  h: Html.H<Msg>,
  props: CoalesceMobileOnboardingProps<Msg>
) {
  const { state } = props
  const activeTier = MOBILE_ONBOARDING_TIER_BY_PATH[state.selectedPath]
  const offlineEval = evaluateOfflineOnDeviceReadiness({
    network: state.network,
    allowCellularOverride: state.allowCellularOverride,
    installed: state.offlineInstalled,
    downloading: state.offlineDownloading,
    freeDiskBytes: state.freeDiskBytes,
    availableJetsamBytes: state.availableJetsamBytes,
    workingSetBytes: state.workingSetBytes,
    requestedBgDrainMs: state.bgDrainMs
  })
  const bundleMiB = Math.round(OFFLINE_LOCAL_ON_DEVICE_TOTAL_BYTES / (1024 * 1024))

  const offlineSummary =
    offlineEval.state === "offline_ready"
      ? "Ready offline in airplane mode."
      : offlineEval.state === "downloading"
        ? `Downloading bundle (${state.offlineDownloadPct}%).`
        : offlineEval.state === "cellular_blocked"
          ? "Connect Wi-Fi or allow cellular download."
          : offlineEval.state === "disk_blocked"
            ? "Free storage to install offline models."
            : offlineEval.state === "headroom_blocked"
              ? "Close background apps for memory headroom."
              : "Download once over Wi-Fi for offline turns."

  const offlineActionLabel =
    offlineEval.state === "offline_ready"
      ? "Open offline"
      : offlineEval.state === "downloading"
        ? "Pause"
        : offlineEval.state === "cellular_blocked"
          ? "Use cellular"
          : "Download"

  return h.section
    .class("pm-gate-pane")
    .attrs({
      "data-testid": "pairing-gate",
      "data-coalesce-onboarding": state.selectedPath,
      "data-psionic-tier": activeTier
    })
    .children(
      h.div
        .class("pm-gate-center")
        .attrs({ "data-testid": "pairing-gate-frame" })
        .children(
          h.div.class("pm-gate-stack").children(
            h.header
              .class("flex flex-wrap items-center justify-between gap-2")
              .attrs({ "data-testid": "pm-onboarding-header" })
              .children(
                h.div.class("flex items-center gap-2").children(
                  RingGlyph(h, { state: "mark", size: 14, label: "OpenAgents" }),
                  h.h2.class("pm-gate-heading").children("Get started")
                ),
                ThemeSwitcher(h, {
                  key: "pm-onboarding-theme",
                  value: state.colorTheme,
                  size: "sm",
                  syncDocument: false,
                  persist: false,
                  label: "Color theme",
                  testId: "pm-onboarding-theme-switcher",
                  onChange: props.onSelectTheme
                })
              ),
            WordSwitcher(h, {
              key: "pm-onboarding-path-switcher",
              label: "Setup path",
              value: state.selectedPath,
              testId: "pm-onboarding-path-switcher",
              words: [
                { value: "cloud", word: "Cloud" },
                { value: "pair", word: "Computer" },
                { value: "offline", word: "Offline" }
              ],
              onSelect: props.onSelectPath
            }),
            state.selectedPath === "cloud"
              ? h.div
                  .class("flex flex-col gap-3")
                  .attrs({ "data-testid": "pm-onboarding-path-cloud" })
                  .children(
                    InspectorCard(h, {
                      name: "OpenAgents Cloud",
                      ring: { state: "semantic", tone: "ok" },
                      bullets: [
                        "$5.00 free credits",
                        "Cloud agents ready",
                        "Frontier models"
                      ],
                      summary: "Log in with passkey, Google, or Apple.",
                      action: {
                        label: "Log in",
                        onPress: props.onCloudPasskeyLogin,
                        testId: "pm-cloud-passkey-btn"
                      },
                      testId: "pm-cloud-inspector-card"
                    }),
                    h.div.class("flex items-center gap-2").children(
                      Button(h, {
                        variant: "outline",
                        color: "secondary",
                        size: "sm",
                        loading: props.cloudBusy,
                        onClick: props.onCloudOAuthLogin("google"),
                        attrs: { "data-testid": "pm-cloud-google-btn" },
                        children: "Google"
                      }),
                      Button(h, {
                        variant: "outline",
                        color: "secondary",
                        size: "sm",
                        loading: props.cloudBusy,
                        onClick: props.onCloudOAuthLogin("apple"),
                        attrs: { "data-testid": "pm-cloud-apple-btn" },
                        children: "Apple"
                      })
                    )
                  )
              : state.selectedPath === "pair"
                ? h.div
                    .class("flex flex-col gap-3")
                    .attrs({ "data-testid": "pm-onboarding-path-pair" })
                    .children(
                      InspectorCard(h, {
                        name: "Pair your computer",
                        ring: props.pairingBusy ? { state: "working" } : { state: "active" },
                        bullets: [
                          "Local network scan",
                          "Camera QR code",
                          "Remote GPU control"
                        ],
                        summary: "Run psi pair on your computer.",
                        testId: "pm-pair-inspector-card"
                      }),
                      h.div
                        .class("pm-pair-cmd-row")
                        .attrs({ "data-testid": "pair-cmd-block" })
                        .children(
                          h.div.class("pm-pair-cmd-left").children(
                            h.span.class("pm-pair-cmd-prompt").attrs({ "aria-hidden": "true" }).children("$"),
                            h.code.class("pm-pair-cmd-code").children("psi pair")
                          ),
                          ArcadeCopyButton(h, {
                            text: "psi pair",
                            ariaLabel: "Copy command",
                            testId: "copy-pair-cmd-btn"
                          })
                        ),
                      ArcadeArwesButton(h, {
                        block: true,
                        disabled: props.pairingBusy,
                        onClick: props.onScanQr,
                        testId: "scan-qr-btn",
                        attrs: { "data-preset": "hud", "data-variant": "solid" },
                        children: "Scan QR"
                      }),
                      props.directLinkSlot ?? null,
                      props.lanDiscoverySlot ?? null,
                      props.remoteQuickstartProps
                        ? renderRemoteHostQuickstartRail(h, props.remoteQuickstartProps)
                        : null,
                      ArcadeArwesButton(h, {
                        size: "sm",
                        onClick: props.onOpenOfflineGym,
                        testId: "open-zealot-gym-btn",
                        attrs: { "data-preset": "hud", "data-variant": "ghost" },
                        children: "Zealot Gym"
                      })
                    )
                : h.div
                    .class("flex flex-col gap-3")
                    .attrs({ "data-testid": "pm-onboarding-path-offline" })
                    .children(
                      InspectorCard(h, {
                        name: "Run offline",
                        ring:
                          offlineEval.state === "offline_ready"
                            ? { state: "semantic", tone: "ok" }
                            : offlineEval.state === "downloading"
                              ? { state: "working" }
                              : offlineEval.state === "cellular_blocked"
                                ? { state: "semantic", tone: "warn" }
                                : { state: "idle" },
                        bullets: [
                          `${bundleMiB} MiB bundle`,
                          "45% memory cap",
                          "Zero network calls"
                        ],
                        summary: offlineSummary,
                        action: {
                          label: offlineActionLabel,
                          onPress:
                            offlineEval.state === "cellular_blocked"
                              ? props.onAllowCellularToggle(true)
                              : offlineEval.state === "offline_ready"
                                ? props.onOpenOfflineGym
                                : props.onOfflineAction,
                          testId: "pm-offline-primary-btn"
                        },
                        testId: "pm-offline-inspector-card"
                      }),
                      RowList(h, {
                        label: "On-device tiers",
                        dividers: true,
                        testId: "pm-offline-tier-list",
                        children: [
                          Row(h, {
                            key: "s1-zealot",
                            size: "settings",
                            ring: {
                              state: state.offlineInstalled ? "semantic" : "idle",
                              ...(state.offlineInstalled ? { tone: "ok" as const } : {})
                            },
                            pair: { primary: "Zealot 96M", muted: "104 MiB mmap" }
                          }),
                          Row(h, {
                            key: "s15-dragoon",
                            size: "settings",
                            ring: {
                              state: state.offlineInstalled ? "semantic" : "idle",
                              ...(state.offlineInstalled ? { tone: "ok" as const } : {})
                            },
                            pair: { primary: "Dragoon 300M", muted: "291 MiB NEON" }
                          }),
                          Row(h, {
                            key: "s2-pq4a",
                            size: "settings",
                            ring: {
                              state: state.offlineInstalled ? "semantic" : "idle",
                              ...(state.offlineInstalled ? { tone: "ok" as const } : {})
                            },
                            pair: { primary: "Compact PQ4A", muted: "524 MiB CAS" }
                          })
                        ]
                      }),
                      Advanced(h, {
                        open: state.advancedOpen,
                        testId: "pm-offline-advanced",
                        onOpenChange: props.onToggleAdvanced,
                        children: RowList(h, {
                          label: "Hardware limits",
                          dividers: true,
                          children: [
                            Row(h, {
                              key: "jetsam-guard",
                              size: "settings",
                              pair: {
                                primary: "Memory guard",
                                muted: offlineEval.jetsamAdmitted ? "Within 45%" : "Blocked"
                              }
                            }),
                            Row(h, {
                              key: "bg-drain",
                              size: "settings",
                              pair: {
                                primary: "GPU drain",
                                muted: `${offlineEval.clampedBgDrainMs}ms / ${EDGE_DECODER_MAX_BG_DRAIN_MS}ms`
                              }
                            })
                          ]
                        })
                      }),
                      ArcadeArwesButton(h, {
                        size: "sm",
                        onClick: props.onOpenOfflineGym,
                        testId: "open-zealot-gym-btn",
                        attrs: { "data-preset": "hud", "data-variant": "ghost" },
                        children: "Zealot Gym"
                      })
                    ),
            props.errorNotice
              ? h.div
                  .class("pm-status-line pm-status-alert")
                  .attrs({ "data-testid": "error-banner" })
                  .children(props.errorNotice)
              : null
          )
        )
    )
}
