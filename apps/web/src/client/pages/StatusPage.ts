/**
 * Public `/status` Live Network & Capacity Observatory Page (`openagents#14690`).
 *
 * Darklit v2 (`#000000` ground, `Inter Variable` with `tabular-nums`, `RingGlyph` grammar,
 * `InlinePair`, `InspectorCard <= 35 words`, `Advanced` disclosure, zero boxes-inside-boxes).
 *
 * Supports three synchronized views:
 *   - `3D`: `@openagentsinc/effect-3d` WebGPU / Canvas2D live network grid with animated conduits
 *   - `Vector`: Darklit SVG interactive topology & flow pulses
 *   - `List`: Accessible plane & device directory
 */
import { Effect, Queue, Schema, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Mount, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import {
  Advanced,
  Button,
  InlinePair,
  InspectorCard,
  RingGlyph,
  SegmentedControl,
  UsageTimeChart,
  type RingGlyphOptions,
  type RingGlyphSize
} from "@openagentsinc/ui"
import { LandingFooter, LandingHeader } from "@openagentsinc/ui/showcase"
import { formatUsdCredits } from "@openagentsinc/shared/credits.ts"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import {
  formatCompactTokens,
  readStoredUsageTimeZonePreference,
  resolveActiveUsageTimeZone,
  USAGE_TIME_ZONE_OPTIONS,
  writeStoredUsageTimeZonePreference
} from "@openagentsinc/shared/usage.ts"
import { NetworkUsageQuery } from "../queries/WorkspaceQueries.ts"
import {
  formatCompactTps,
  formatPlaneProvisioningLabel,
  formatPressureLabel,
  StatusSnapshotSchema,
  StatusSurfaceSchema,
  StatusWindowSchema,
  type DevicePressureState,
  type NetworkPosture,
  type PlaneProvisioningState,
  type StatusDeviceNode,
  type StatusSnapshot,
  type StatusWindow
} from "@openagentsinc/shared/status.ts"
import landerContent from "../content/lander.json" with { type: "json" }
import {
  AttachStatusEffect3dCanvas,
  selectStatus3dNode,
  setStatus3dBookmark,
  syncMountedStatus3dScene,
  type Status3dCanvasSignal
} from "../status-viz/mount3d.ts"
import {
  renderStatusVectorGraph,
  renderThroughputSparkline
} from "../status-viz/StatusVectorGraph.ts"

const StatusViewModeSchema = Schema.Literals(["3d", "vector", "list"])
type StatusViewMode = typeof StatusViewModeSchema.Type

const StatusDeviceFilterSchema = Schema.Literals([
  "all",
  "overwhelmed",
  "under_provisioned",
  "balanced",
  "underutilized",
  "offline"
])
type StatusDeviceFilter = typeof StatusDeviceFilterSchema.Type

const StatusBackendLabelSchema = Schema.Literals(["pending", "webgpu", "canvas2d", "headless"])
const StatusUsagePeriodSchema = Schema.Literals(["24h", "7d", "30d", "90d"])
const StatusUsageMetricSchema = Schema.Literals(["tokens", "spend", "requests"])

export const formatRelativeStaleAge = (ageMs: number): string => {
  const secs = Math.max(0, Math.round(ageMs / 1000))
  if (secs < 60) return `${secs}s ago`
  if (secs < 3600) return `${Math.round(secs / 60)}m ago`
  if (secs < 86_400) return `${Math.round(secs / 3600)}h ago`
  return `${Math.round(secs / 86_400)}d ago`
}

const StatusPageModel = Schema.Struct({
  viewMode: StatusViewModeSchema,
  window: StatusWindowSchema,
  deviceFilter: StatusDeviceFilterSchema,
  selectedNodeId: Schema.NullOr(Schema.String),
  activeSurfaceFilter: Schema.NullOr(StatusSurfaceSchema),
  cameraBookmark: Schema.Number,
  frozen: Schema.Boolean,
  streamConnected: Schema.Boolean,
  backendKind: StatusBackendLabelSchema,
  loading: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  snapshot: Schema.NullOr(StatusSnapshotSchema),
  advancedOpen: Schema.Boolean,
  usagePeriod: StatusUsagePeriodSchema,
  usageMetric: StatusUsageMetricSchema,
  selectedUsageBucketMs: Schema.NullOr(Schema.Number),
  timeZonePref: Schema.String,
  usageRefresh: Schema.Number
})

const StatusPageMessage = UiSchema.TaggedEnum({
  SetViewMode: { mode: StatusViewModeSchema },
  SetWindow: { window: StatusWindowSchema },
  SetDeviceFilter: { filter: StatusDeviceFilterSchema },
  SelectDevice: { nodeId: Schema.NullOr(Schema.String) },
  SelectSurface: { surface: Schema.NullOr(StatusSurfaceSchema) },
  SetCameraBookmark: { index: Schema.Number },
  ToggleFrozen: {},
  ToggleAdvanced: {},
  ReceivedSnapshot: { snapshot: StatusSnapshotSchema },
  FailedSnapshot: { message: Schema.String },
  StreamStatusChanged: { connected: Schema.Boolean },
  SceneBackendReady: { backend: Schema.Literals(["webgpu", "canvas2d", "headless"]) },
  SceneFallbackToVector: {},
  SetUsagePeriod: { period: StatusUsagePeriodSchema },
  SetUsageMetric: { metric: StatusUsageMetricSchema },
  SelectUsageBucket: { bucketStartMs: Schema.NullOr(Schema.Number) },
  ChangeTimeZone: { timeZone: Schema.String }
})
type StatusPageMessage = typeof StatusPageMessage.Type

const decodeSnapshot = (payload: unknown): StatusSnapshot | null => {
  const decoded = Schema.decodeUnknownOption(StatusSnapshotSchema)(payload)
  return decoded._tag === "Some" ? decoded.value : null
}

const fetchStatusSnapshot = (window: StatusWindow) =>
  Effect.tryPromise({
    try: async (signal) => {
      if (typeof fetch !== "function") return null
      const res = await fetch(`/api/status/snapshot?window=${encodeURIComponent(window)}`, {
        headers: { accept: "application/json" },
        signal
      })
      if (!res.ok) return null
      const body: unknown = await res.json()
      return decodeSnapshot(body)
    },
    catch: () => null
  }).pipe(Effect.orElseSucceed(() => null))

const subscribeStatusSse = (window: StatusWindow) =>
  Subscription.make(
    `status-page/sse:${window}`,
    Stream.callback<StatusPageMessage>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          if (typeof EventSource !== "function") {
            return () => {}
          }
          const es = new EventSource(`/api/status/stream?window=${encodeURIComponent(window)}`)
          const onOpen = () => {
            Queue.offerUnsafe(queue, StatusPageMessage.StreamStatusChanged({ connected: true }))
          }
          const onError = () => {
            Queue.offerUnsafe(queue, StatusPageMessage.StreamStatusChanged({ connected: false }))
          }
          const onSnapshot = (ev: MessageEvent) => {
            try {
              const parsed: unknown = JSON.parse(String(ev.data))
              const decoded = decodeSnapshot(parsed)
              if (decoded !== null) {
                Queue.offerUnsafe(queue, StatusPageMessage.ReceivedSnapshot({ snapshot: decoded }))
                Queue.offerUnsafe(queue, StatusPageMessage.StreamStatusChanged({ connected: true }))
              }
            } catch (err) {
              recordNonFatalError("web/status-page", err, "parse SSE snapshot")
            }
          }
          es.addEventListener("open", onOpen)
          es.addEventListener("error", onError)
          es.addEventListener("snapshot", onSnapshot as EventListener)
          return () => {
            es.removeEventListener("open", onOpen)
            es.removeEventListener("error", onError)
            es.removeEventListener("snapshot", onSnapshot as EventListener)
            es.close()
          }
        }),
        (close) => Effect.sync(close)
      )
    )
  )

const postureRing = (posture: NetworkPosture): RingGlyphOptions => {
  switch (posture) {
    case "operational":
      return { state: "semantic", tone: "ok", size: 14, decorative: true }
    case "elevated_pressure":
    case "stale":
      return { state: "semantic", tone: "warn", size: 14, decorative: true }
    case "capacity_constrained":
    case "degraded":
      return { state: "semantic", tone: "alert", size: 14, decorative: true }
  }
}

const pressureRing = (
  pressure: DevicePressureState,
  size: RingGlyphSize = 12
): RingGlyphOptions => {
  switch (pressure) {
    case "overwhelmed":
    case "degraded":
      return { state: "semantic", tone: "alert", size, decorative: true }
    case "under_provisioned":
      return { state: "semantic", tone: "warn", size, decorative: true }
    case "warming":
      return { state: "working", size, decorative: true }
    case "balanced":
      return { state: "semantic", tone: "ok", size, decorative: true }
    case "underutilized":
      return { state: "semantic", tone: "info", size, decorative: true }
    case "offline":
      return { state: "idle", size, decorative: true }
  }
}

const planeRing = (
  state: PlaneProvisioningState,
  size: RingGlyphSize = 12
): RingGlyphOptions => {
  switch (state) {
    case "overwhelmed":
      return { state: "semantic", tone: "alert", size, decorative: true }
    case "under_provisioned":
      return { state: "semantic", tone: "warn", size, decorative: true }
    case "scaling_up":
      return { state: "working", size, decorative: true }
    case "balanced":
      return { state: "semantic", tone: "ok", size, decorative: true }
    case "over_provisioned":
      return { state: "semantic", tone: "info", size, decorative: true }
    case "offline":
      return { state: "idle", size, decorative: true }
  }
}

const defaultViewMode = (): StatusViewMode => {
  if (typeof window === "undefined") return "vector"
  const narrow = typeof window.innerWidth === "number" && window.innerWidth < 768
  const reduced =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  return narrow || reduced ? "vector" : "3d"
}

const filterDevices = (
  devices: ReadonlyArray<StatusDeviceNode>,
  filter: StatusDeviceFilter
): ReadonlyArray<StatusDeviceNode> => {
  if (filter === "all") return devices
  if (filter === "overwhelmed") {
    return devices.filter((d) => d.pressure === "overwhelmed" || d.pressure === "degraded")
  }
  if (filter === "under_provisioned") {
    return devices.filter((d) => d.pressure === "under_provisioned" || d.pressure === "warming")
  }
  return devices.filter((d) => d.pressure === filter)
}

const pressureSortRank = (pressure: DevicePressureState): number => {
  switch (pressure) {
    case "overwhelmed":
      return 0
    case "degraded":
      return 1
    case "under_provisioned":
      return 2
    case "warming":
      return 3
    case "balanced":
      return 4
    case "underutilized":
      return 5
    case "offline":
      return 6
  }
}

const map3dSignal = (signal: Status3dCanvasSignal): StatusPageMessage => {
  if (signal.kind === "select") {
    return StatusPageMessage.SelectDevice({ nodeId: signal.nodeId })
  }
  if (signal.kind === "backend") {
    return StatusPageMessage.SceneBackendReady({ backend: signal.backend })
  }
  return StatusPageMessage.SceneFallbackToVector()
}

export const StatusPage = Html.component({
  name: "StatusPage",
  props: Schema.Struct({}),
  model: StatusPageModel,
  message: StatusPageMessage,
  queries: {
    networkUsage: {
      query: NetworkUsageQuery,
      args: ({ model }) => ({
        refresh: model.usageRefresh,
        timeZone: resolveActiveUsageTimeZone(model.timeZonePref)
      })
    }
  }
}).make({
  init: () => ({
    viewMode: defaultViewMode(),
    window: "live" as const,
    deviceFilter: "all" as const,
    selectedNodeId: null,
    activeSurfaceFilter: null,
    cameraBookmark: 0,
    frozen: false,
    streamConnected: false,
    backendKind: "pending" as const,
    loading: true,
    error: null,
    snapshot: null,
    advancedOpen: false,
    usagePeriod: "7d" as const,
    usageMetric: "tokens" as const,
    selectedUsageBucketMs: null,
    timeZonePref: readStoredUsageTimeZonePreference(),
    usageRefresh: 0
  }),

  subscriptions: ({ model }) => {
    if (typeof window === "undefined") return []
    const subs: Array<Subscription.Subscription<StatusPageMessage>> = []
    subs.push(
      Subscription.make(
        `status-page/fetch:${model.window}`,
        Stream.fromEffect(fetchStatusSnapshot(model.window)).pipe(
          Stream.map((snap) =>
            snap !== null
              ? StatusPageMessage.ReceivedSnapshot({ snapshot: snap })
              : StatusPageMessage.FailedSnapshot({ message: "Status telemetry unavailable." })
          )
        )
      )
    )
    if (!model.frozen) {
      subs.push(subscribeStatusSse(model.window))
    }
    return subs
  },

  update: {
    SetViewMode: ($, { mode }) => $.evolve({ viewMode: mode }),

    SetWindow: ($, { window }) =>
      $.evolve({
        window,
        loading: $.model.snapshot === null
      }),

    SetDeviceFilter: ($, { filter }) => $.evolve({ deviceFilter: filter }),

    SelectDevice: ($, { nodeId }) => {
      selectStatus3dNode(nodeId)
      return $.evolve({
        selectedNodeId: nodeId,
        advancedOpen: false
      })
    },

    SelectSurface: ($, { surface }) => $.evolve({ activeSurfaceFilter: surface }),

    SetCameraBookmark: ($, { index }) => {
      setStatus3dBookmark(index)
      return $.evolve({ cameraBookmark: index })
    },

    ToggleFrozen: ($) => {
      const nextFrozen = !$.model.frozen
      if ($.model.snapshot) {
        syncMountedStatus3dScene({
          snapshot: $.model.snapshot,
          selectedNodeId: $.model.selectedNodeId,
          bookmarkIndex: $.model.cameraBookmark,
          frozen: nextFrozen
        })
      }
      return $.evolve({ frozen: nextFrozen })
    },

    ToggleAdvanced: ($) => $.evolve({ advancedOpen: !$.model.advancedOpen }),

    ReceivedSnapshot: ($, { snapshot }) => {
      if ($.model.frozen && $.model.snapshot !== null) {
        return $.model
      }
      syncMountedStatus3dScene({
        snapshot,
        selectedNodeId: $.model.selectedNodeId,
        bookmarkIndex: $.model.cameraBookmark,
        frozen: $.model.frozen
      })
      return $.evolve({
        loading: false,
        error: null,
        snapshot
      })
    },

    FailedSnapshot: ($, { message }) =>
      $.evolve({
        loading: false,
        error: $.model.snapshot === null ? message : null
      }),

    StreamStatusChanged: ($, { connected }) => $.evolve({ streamConnected: connected }),

    SceneBackendReady: ($, { backend }) => $.evolve({ backendKind: backend }),

    SceneFallbackToVector: ($) =>
      $.evolve({
        viewMode: "vector" as const,
        backendKind: "pending" as const
      }),

    SetUsagePeriod: ($, { period }) =>
      $.evolve({ usagePeriod: period, selectedUsageBucketMs: null }),

    SetUsageMetric: ($, { metric }) => $.evolve({ usageMetric: metric }),

    SelectUsageBucket: ($, { bucketStartMs }) =>
      $.evolve({ selectedUsageBucketMs: bucketStartMs }),

    ChangeTimeZone: ($, { timeZone }) => {
      const stored = writeStoredUsageTimeZonePreference(timeZone)
      return $.evolve({
        timeZonePref: stored,
        selectedUsageBucketMs: null,
        usageRefresh: $.model.usageRefresh + 1
      })
    }
  },

  view: (h, model) => {
    const snap = model.snapshot
    const netUsage = AsyncResult.isSuccess(h.queries.networkUsage)
      ? h.queries.networkUsage.value
      : null
    const activeTimeZone = resolveActiveUsageTimeZone(model.timeZonePref)
    const timeZoneSelectOptions = USAGE_TIME_ZONE_OPTIONS.some(
      (opt) => opt.value === model.timeZonePref
    )
      ? USAGE_TIME_ZONE_OPTIONS
      : [...USAGE_TIME_ZONE_OPTIONS, { value: model.timeZonePref, label: model.timeZonePref }]
    const selectedDevice =
      snap !== null && model.selectedNodeId !== null
        ? (snap.devices.find((d) => d.nodeId === model.selectedNodeId) ?? null)
        : null

    const hotspots = snap
      ? [...snap.devices]
          .filter(
            (d) =>
              d.pressure === "overwhelmed" ||
              d.pressure === "degraded" ||
              d.pressure === "under_provisioned" ||
              d.pressure === "warming"
          )
          .sort((a, b) => pressureSortRank(a.pressure) - pressureSortRank(b.pressure))
      : []

    const filteredDevices = snap
      ? [...filterDevices(snap.devices, model.deviceFilter)].sort(
          (a, b) => pressureSortRank(a.pressure) - pressureSortRank(b.pressure)
        )
      : []

    return h.div
      .class("oa-landing-page oa-status-page")
      .attrs({ "data-testid": "status-page" })
      .children(
        LandingHeader(h, {
          brandName: landerContent.brandName,
          navLinks: landerContent.navLinks,
          navAriaLabel: landerContent.navAriaLabel,
          loginLabel: landerContent.loginLabel,
          loginHref: landerContent.loginHref,
          currentPath: "/status"
        }),

        h.main.class("oa-dl-main oa-status-main").children(
          h.div.class("oa-landing-container oa-status-container").children(
            // Header & Live KPI strip (Layer 0)
            h.section.class("oa-status-hero").children(
              h.div.class("oa-status-hero-top").children(
                h.div.class("oa-status-title-group").children(
                  RingGlyph(
                    h,
                    snap
                      ? postureRing(snap.posture)
                      : { state: "working", size: 14, decorative: true }
                  ),
                  h.h1
                    .class("oa-status-title")
                    .attrs({ "data-testid": "status-headline" })
                    .children(snap ? snap.postureHeadline : "Network status")
                ),
                h.div.class("oa-status-toolbar").children(
                  SegmentedControl(h, {
                    key: "status-view-mode",
                    value: model.viewMode,
                    ariaLabel: "Visualization mode",
                    size: "sm",
                    pill: true,
                    testId: "status-view-mode",
                    options: [
                      { value: "3d", label: "3D" },
                      { value: "vector", label: "Vector" },
                      { value: "list", label: "List" }
                    ],
                    onChange: (value) =>
                      StatusPageMessage.SetViewMode({ mode: value as StatusViewMode })
                  }),
                  SegmentedControl(h, {
                    key: "status-window",
                    value: model.window,
                    ariaLabel: "Time window",
                    size: "sm",
                    pill: true,
                    testId: "status-window",
                    options: [
                      { value: "live", label: "Live" },
                      { value: "15m", label: "15m" },
                      { value: "1h", label: "1h" },
                      { value: "24h", label: "24h" }
                    ],
                    onChange: (value) =>
                      StatusPageMessage.SetWindow({ window: value as StatusWindow })
                  }),
                  Button(h, {
                    variant: "ghost",
                    size: "sm",
                    attrs: { "data-testid": "status-freeze-toggle" },
                    onClick: StatusPageMessage.ToggleFrozen(),
                    children: model.frozen ? "Resume" : "Freeze"
                  })
                )
              ),

              snap !== null
                ? h.div
                    .class("oa-status-kpi-strip")
                    .attrs({ "data-testid": "status-kpi-strip" })
                    .children(
                      InlinePair(h, {
                        primary: formatCompactTps(snap.totals.totalTps),
                        muted: `API ${formatCompactTps(snap.totals.apiTps)}`
                      }),
                      InlinePair(h, {
                        primary: `${snap.totals.devicesOnline}/${snap.totals.devicesTotal} online`,
                        muted:
                          snap.totals.devicesOverwhelmed > 0
                            ? `${snap.totals.devicesOverwhelmed} overwhelmed`
                            : snap.totals.devicesUnderProvisioned > 0
                              ? `${snap.totals.devicesUnderProvisioned} tight`
                              : "Balanced"
                      }),
                      InlinePair(h, {
                        primary: `${snap.totals.activeSlots}/${snap.totals.maxSlots} slots`,
                        muted:
                          snap.totals.queueDepth > 0
                            ? `${snap.totals.queueDepth} queued`
                            : "No queue"
                      }),
                      InlinePair(h, {
                        primary:
                          snap.totals.medianTtftMs !== null
                            ? `${snap.totals.medianTtftMs} ms`
                            : "—",
                        muted: "Median TTFT"
                      }),
                      snap.dataSource === "dev_fixture"
                        ? InlinePair(h, {
                            primary: "Dev fixture",
                            muted: "Local preview"
                          })
                        : snap.dataFreshness.stale
                          ? InlinePair(h, {
                              primary: "Stale",
                              muted: formatRelativeStaleAge(snap.dataFreshness.oldestSourceAgeMs)
                            })
                          : InlinePair(h, {
                              primary: model.frozen
                                ? "Paused"
                                : model.streamConnected
                                  ? "Live"
                                  : "Polling",
                              muted: snap.wakeup.armed
                                ? `Overflow ${snap.wakeup.tpuOverflowPct}%`
                                : "Nominal"
                            })
                    )
                : model.error !== null
                  ? h.div.class("oa-status-empty").children(
                      RingGlyph(h, { state: "semantic", tone: "alert", size: 14, decorative: true }),
                      h.span(model.error)
                    )
                  : h.div.class("oa-status-skeleton").attrs({ "aria-label": "Loading status" })
            ),

            // Hero Visualization Stage (3D / Vector / List) + Layer-1 Inspector
            // Always reserve full stage height while loading so below-the-fold sections
            // (Throughput, Network usage, Devices) never jump when the snapshot arrives.
            h.section
              .class("oa-status-stage-section")
              .attrs({ "data-testid": "status-stage" })
              .children(
                snap !== null
                  ? h.div.class("oa-status-stage-layout").children(
                      h.div.class("oa-status-stage-surface").children(
                        model.viewMode === "3d"
                          ? h.div.class("oa-status-3d-wrap").children(
                              h.div
                                .key("status-3d-canvas-host")
                                .class("oa-status-3d-host")
                                .attrs({ "data-testid": "status-3d-host" })
                                .onMount(
                                  AttachStatusEffect3dCanvas({}).pipe(Mount.map(map3dSignal))
                                ),
                              h.div.class("oa-status-3d-bar").children(
                                ...(["Overview", "Planes", "Hotspots", "Flow"] as const).map(
                                  (label, index) =>
                                    Button(h, {
                                      key: `cam-${label}`,
                                      variant: "ghost",
                                      size: "sm",
                                      selected: model.cameraBookmark === index,
                                      className:
                                        model.cameraBookmark === index
                                          ? "oa-status-cam-btn oa-status-cam-btn-active"
                                          : "oa-status-cam-btn",
                                      attrs: {
                                        "data-testid": `status-camera-${label.toLowerCase()}`
                                      },
                                      onClick: StatusPageMessage.SetCameraBookmark({ index }),
                                      children: label
                                    })
                                ),
                                h.span
                                  .class("oa-status-backend-meta")
                                  .children(
                                    model.backendKind === "webgpu"
                                      ? "WebGPU"
                                      : model.backendKind === "canvas2d"
                                        ? "Canvas"
                                        : "3D"
                                  )
                              )
                            )
                          : model.viewMode === "vector"
                            ? h.div.class("oa-status-vector-wrap").children(
                                renderStatusVectorGraph(h, {
                                  snapshot: snap,
                                  selectedNodeId: model.selectedNodeId,
                                  activeSurfaceFilter: model.activeSurfaceFilter,
                                  onSelectDevice: (nodeId) =>
                                    StatusPageMessage.SelectDevice({ nodeId }),
                                  onSelectSurface: (surface) =>
                                    StatusPageMessage.SelectSurface({ surface })
                                })
                              )
                            : h.div
                                .class("oa-status-list-stage")
                                .attrs({ "data-testid": "status-list-stage" })
                                .children(
                                  ...snap.planes.map((plane) => {
                                    const members = snap.devices.filter(
                                      (d) => d.plane === plane.plane
                                    )
                                    return h.div
                                      .key(`stage-plane-${plane.plane}`)
                                      .class("oa-status-list-plane")
                                      .children(
                                        h.div.class("oa-status-list-plane-head").children(
                                          RingGlyph(h, planeRing(plane.provisioning, 12)),
                                          h.span.class("oa-status-ink-primary").children(plane.name),
                                          h.span
                                            .class("oa-status-ink-muted")
                                            .children(
                                              `${plane.onlineDevices}/${plane.totalDevices} online`
                                            )
                                        ),
                                        h.div.class("oa-status-list-devices").children(
                                          ...members.map((dev) =>
                                            Button(h, {
                                              key: dev.nodeId,
                                              variant: "ghost",
                                              size: "sm",
                                              selected: model.selectedNodeId === dev.nodeId,
                                              className:
                                                model.selectedNodeId === dev.nodeId
                                                  ? "oa-status-row-btn oa-status-row-btn-active"
                                                  : "oa-status-row-btn",
                                              attrs: {
                                                "data-testid": `status-list-device-${dev.nodeId}`
                                              },
                                              onClick: StatusPageMessage.SelectDevice({
                                                nodeId: dev.nodeId
                                              }),
                                              children: [
                                                RingGlyph(h, pressureRing(dev.pressure, 10)),
                                                h.span
                                                  .class("oa-status-ink-primary")
                                                  .children(dev.label),
                                                h.span
                                                  .class("oa-status-ink-muted")
                                                  .children(formatCompactTps(dev.totalTps)),
                                                h.span
                                                  .class("oa-status-ink-muted")
                                                  .children(formatPressureLabel(dev.pressure))
                                              ]
                                            })
                                          )
                                        )
                                      )
                                  })
                                )
                      ),

                      // Layer-1 InspectorCard (<= 35 words)
                      selectedDevice !== null
                        ? h.aside
                            .class("oa-status-inspector-rail")
                            .attrs({ "data-testid": "status-inspector" })
                            .children(
                              InspectorCard(h, {
                                name: selectedDevice.label,
                                ring: pressureRing(selectedDevice.pressure, 14),
                                bullets: [
                                  `Slots ${selectedDevice.activeSlots}/${selectedDevice.maxSlots}`,
                                  formatCompactTps(selectedDevice.totalTps),
                                  selectedDevice.p95TtftMs !== null
                                    ? `TTFT ${selectedDevice.p95TtftMs} ms`
                                    : "TTFT idle",
                                  formatPressureLabel(selectedDevice.pressure)
                                ],
                                summary: selectedDevice.pressureReason,
                                action: {
                                  label: "Close",
                                  onPress: StatusPageMessage.SelectDevice({ nodeId: null })
                                }
                              }),
                              Advanced(h, {
                                open: model.advancedOpen,
                                label: "Advanced",
                                onOpenChange: () => StatusPageMessage.ToggleAdvanced(),
                                children: [
                                  h.div.class("oa-status-adv-pairs").children(
                                    InlinePair(h, {
                                      primary: "Hardware",
                                      muted: selectedDevice.hardwareClass
                                    }),
                                    InlinePair(h, {
                                      primary: "Region",
                                      muted: selectedDevice.region
                                    }),
                                    InlinePair(h, {
                                      primary: "Privacy",
                                      muted: selectedDevice.privacyTier
                                    }),
                                    InlinePair(h, {
                                      primary: "Queue",
                                      muted: String(selectedDevice.queueDepth)
                                    }),
                                    InlinePair(h, {
                                      primary: "Prefill",
                                      muted: formatCompactTps(selectedDevice.prefillTps)
                                    }),
                                    InlinePair(h, {
                                      primary: "Decode",
                                      muted: formatCompactTps(selectedDevice.decodeTps)
                                    }),
                                    selectedDevice.gpuUtilPct !== null
                                      ? InlinePair(h, {
                                          primary: "GPU",
                                          muted: `${selectedDevice.gpuUtilPct}%`
                                        })
                                      : null,
                                    selectedDevice.memFreePct !== null
                                      ? InlinePair(h, {
                                          primary: "Memory free",
                                          muted: `${selectedDevice.memFreePct}%`
                                        })
                                      : null,
                                    selectedDevice.diskFreeGb !== null
                                      ? InlinePair(h, {
                                          primary: "Disk free",
                                          muted: `${selectedDevice.diskFreeGb} GB`
                                        })
                                      : null
                                  )
                                ]
                              })
                            )
                        : null
                    )
                  : h.div.class("oa-status-stage-layout").children(
                      h.div
                        .class("oa-status-stage-surface oa-status-stage-loading")
                        .attrs({
                          "data-testid": "status-stage-loading",
                          "aria-label": "Loading network topology"
                        })
                        .children(
                          RingGlyph(h, { state: "working", size: 16, decorative: true }),
                          h.span.class("oa-status-ink-muted").children("Loading topology")
                        )
                    )
              ),

            // Section 2: Tokens/sec Across API & Products
            snap !== null
              ? h.section
                  .class("oa-status-grid-two")
                  .attrs({ "data-testid": "status-throughput-section" })
                  .children(
                    h.div.class("oa-status-col").children(
                      h.div.class("oa-status-section-head").children(
                        h.h2.class("oa-status-heading").children("Throughput"),
                        InlinePair(h, {
                          primary: `Prefill ${formatCompactTps(snap.totals.prefillTps)}`,
                          muted: `Decode ${formatCompactTps(snap.totals.decodeTps)}`
                        })
                      ),
                      renderThroughputSparkline(h, snap),
                      h.div.class("oa-status-legend").children(
                        InlinePair(h, {
                          primary: "Total",
                          muted: formatCompactTps(snap.totals.totalTps)
                        }),
                        InlinePair(h, {
                          primary: "API",
                          muted: formatCompactTps(snap.totals.apiTps)
                        }),
                        InlinePair(h, {
                          primary: "Products",
                          muted: formatCompactTps(snap.totals.productTps)
                        })
                      )
                    ),

                    h.div.class("oa-status-col").children(
                      h.div.class("oa-status-section-head").children(
                        h.h2.class("oa-status-heading").children("API and products"),
                        model.activeSurfaceFilter !== null
                          ? Button(h, {
                              variant: "ghost",
                              size: "sm",
                              attrs: { "data-testid": "status-clear-surface-filter" },
                              onClick: StatusPageMessage.SelectSurface({ surface: null }),
                              children: "Clear"
                            })
                          : null
                      ),
                      h.div.class("oa-status-rows").children(
                        ...snap.surfaces.map((surface) => {
                          const selected = model.activeSurfaceFilter === surface.surface
                          return Button(h, {
                            key: surface.surface,
                            variant: "ghost",
                            size: "sm",
                            selected,
                            className: selected
                              ? "oa-status-flat-row oa-status-flat-row-active"
                              : "oa-status-flat-row",
                            attrs: {
                              "data-testid": `status-surface-${surface.surface}`
                            },
                            onClick: StatusPageMessage.SelectSurface({
                              surface: selected ? null : surface.surface
                            }),
                            children: [
                              h.span.class("oa-status-row-lead").children(
                                RingGlyph(
                                  h,
                                  surface.totalTps > 0
                                    ? {
                                        state: "semantic",
                                        tone: surface.surface === "api" ? "info" : "ok",
                                        size: 10,
                                        decorative: true
                                      }
                                    : { state: "idle", size: 10, decorative: true }
                                ),
                                h.span.class("oa-status-ink-primary").children(surface.label)
                              ),
                              h.span
                                .class("oa-status-row-val")
                                .children(formatCompactTps(surface.totalTps)),
                              h.span
                                .class("oa-status-row-meta")
                                .children(`${Math.round(surface.shareBps / 100)}%`)
                            ]
                          })
                        })
                      )
                    )
                  )
              : h.section
                  .class("oa-status-grid-two oa-status-grid-two-loading")
                  .attrs({
                    "data-testid": "status-throughput-loading",
                    "aria-hidden": "true"
                  })
                  .children(
                    h.div.class("oa-status-col").children(
                      h.div.class("oa-status-section-head").children(
                        h.h2.class("oa-status-heading").children("Throughput")
                      ),
                      h.div.class("oa-status-block-skeleton")
                    ),
                    h.div.class("oa-status-col").children(
                      h.div.class("oa-status-section-head").children(
                        h.h2.class("oa-status-heading").children("API and products")
                      ),
                      h.div.class("oa-status-block-skeleton")
                    )
                  ),

            // Section 2b: Network-Wide Usage Over Time (24h / 7d / 30d / 90d, live reactive)
            h.section
              .class("oa-status-col")
              .attrs({ "data-testid": "status-network-usage-section" })
              .children(
                h.div.class("oa-status-section-head").children(
                  h.h2.class("oa-status-heading").children("Network usage"),
                  h.select
                    .class("oa-usage-tz-select")
                    .attrs({
                      "aria-label": "Timezone",
                      "data-testid": "status-usage-tz-select",
                      value: model.timeZonePref
                    })
                    .on("change", (ev) =>
                      StatusPageMessage.ChangeTimeZone({ timeZone: ev.value || "auto" })
                    )
                    .children(
                      ...timeZoneSelectOptions.map((opt) =>
                        h.option
                          .key(opt.value)
                          .attrs({
                            value: opt.value,
                            selected: model.timeZonePref === opt.value ? "true" : undefined
                          })
                          .children(
                            opt.value === "auto" ? `Auto (${activeTimeZone})` : opt.label
                          )
                      )
                    )
                ),
                h.div.class("oa-usage-stats").children(
                  h.div.class("oa-usage-stat-card").children(
                    h.span.class("oa-usage-stat-label").children("Network tokens"),
                    h.span
                      .class("oa-usage-stat-value")
                      .attrs({ "data-testid": "status-usage-lifetime-tokens" })
                      .children((netUsage?.lifetimeTokens ?? 0).toLocaleString()),
                    h.span
                      .class("oa-usage-stat-sub")
                      .children(
                        `${formatCompactTokens(netUsage?.lifetimeInputTokens ?? 0)} in · ${formatCompactTokens(netUsage?.lifetimeOutputTokens ?? 0)} out`
                      )
                  ),
                  h.div.class("oa-usage-stat-card").children(
                    h.span.class("oa-usage-stat-label").children("Today"),
                    h.span
                      .class("oa-usage-stat-value")
                      .attrs({ "data-testid": "status-usage-today-tokens" })
                      .children((netUsage?.todayTokens ?? 0).toLocaleString()),
                    h.span
                      .class("oa-usage-stat-sub")
                      .children(`${formatUsdCredits(netUsage?.todayUsdMicros ?? 0)} billed`)
                  ),
                  h.div.class("oa-usage-stat-card").children(
                    h.span.class("oa-usage-stat-label").children("Requests"),
                    h.span
                      .class("oa-usage-stat-value")
                      .attrs({ "data-testid": "status-usage-lifetime-requests" })
                      .children((netUsage?.lifetimeRequests ?? 0).toLocaleString()),
                    h.span
                      .class("oa-usage-stat-sub")
                      .children(
                        `${formatUsdCredits(netUsage?.monthUsdMicros ?? 0)} this month`
                      )
                  )
                ),
                UsageTimeChart(h, {
                  hourlySeries: netUsage?.hourlySeries ?? [],
                  dailySeries: netUsage?.dailySeries ?? [],
                  period: model.usagePeriod,
                  metric: model.usageMetric,
                  timeZone: activeTimeZone,
                  selectedBucketMs: model.selectedUsageBucketMs,
                  onSelectPeriod: (period) => StatusPageMessage.SetUsagePeriod({ period }),
                  onSelectMetric: (metric) => StatusPageMessage.SetUsageMetric({ metric }),
                  onSelectBucket: (bucketStartMs) =>
                    StatusPageMessage.SelectUsageBucket({ bucketStartMs }),
                  testId: "status-usage-time-chart"
                })
              ),

            // Section 3: Capacity & Provisioning (Planes + Overwhelmed/Under-Provisioned Hotspots)
            snap !== null
              ? h.section
                  .class("oa-status-grid-two")
                  .attrs({ "data-testid": "status-capacity-section" })
                  .children(
                    h.div.class("oa-status-col").children(
                      h.div.class("oa-status-section-head").children(
                        h.h2.class("oa-status-heading").children("Compute planes"),
                        snap.wakeup.armed
                          ? InlinePair(h, {
                              primary: "Wakeup armed",
                              muted: `${snap.wakeup.verifiedWarmPylons} warm pylons`
                            })
                          : null
                      ),
                      h.div.class("oa-status-rows").children(
                        ...snap.planes.map((plane) =>
                          h.div
                            .key(`plane-row-${plane.plane}`)
                            .class("oa-status-flat-row")
                            .attrs({ "data-testid": `status-plane-${plane.plane}` })
                            .children(
                              h.span.class("oa-status-row-lead").children(
                                RingGlyph(h, planeRing(plane.provisioning, 10)),
                                h.span.class("oa-status-ink-primary").children(plane.name)
                              ),
                              h.span
                                .class("oa-status-row-val")
                                .children(
                                  `${plane.activeSlots}/${plane.maxSlots} · ${Math.round(plane.utilizationBps / 100)}%`
                                ),
                              h.span
                                .class("oa-status-row-meta")
                                .children(
                                  plane.recommendedDeltaSlots > 0
                                    ? `+${plane.recommendedDeltaSlots} slots`
                                    : formatPlaneProvisioningLabel(plane.provisioning)
                                )
                            )
                        )
                      )
                    ),

                    h.div.class("oa-status-col").children(
                      h.div.class("oa-status-section-head").children(
                        h.h2.class("oa-status-heading").children("Pressure hotspots"),
                        InlinePair(h, {
                          primary: `${hotspots.length}`,
                          muted: hotspots.length === 1 ? "device" : "devices"
                        })
                      ),
                      hotspots.length === 0
                        ? h.div.class("oa-status-empty").children(
                            RingGlyph(h, {
                              state: "semantic",
                              tone: "ok",
                              size: 12,
                              decorative: true
                            }),
                            h.span("All devices within headroom")
                          )
                        : h.div.class("oa-status-rows").children(
                            ...hotspots.slice(0, 6).map((dev) =>
                              Button(h, {
                                key: `hotspot-${dev.nodeId}`,
                                variant: "ghost",
                                size: "sm",
                                selected: model.selectedNodeId === dev.nodeId,
                                className:
                                  model.selectedNodeId === dev.nodeId
                                    ? "oa-status-flat-row oa-status-flat-row-active"
                                    : "oa-status-flat-row",
                                attrs: {
                                  "data-testid": `status-hotspot-${dev.nodeId}`
                                },
                                onClick: StatusPageMessage.SelectDevice({ nodeId: dev.nodeId }),
                                children: [
                                  h.span.class("oa-status-row-lead").children(
                                    RingGlyph(h, pressureRing(dev.pressure, 10)),
                                    h.span.class("oa-status-ink-primary").children(dev.label)
                                  ),
                                  h.span.class("oa-status-row-val").children(dev.pressureReason),
                                  h.span
                                    .class("oa-status-row-meta")
                                    .children(formatPressureLabel(dev.pressure))
                                ]
                              })
                            )
                          )
                    )
                  )
              : null,

            // Section 4: Online Devices Directory (max 4 columns, filterable)
            snap !== null
              ? h.section
                  .class("oa-status-devices-section")
                  .attrs({ "data-testid": "status-devices-section" })
                  .children(
                    h.div.class("oa-status-section-head").children(
                      h.h2.class("oa-status-heading").children("Devices"),
                      SegmentedControl(h, {
                        key: "status-device-filter",
                        value: model.deviceFilter,
                        ariaLabel: "Filter devices",
                        size: "sm",
                        pill: true,
                        testId: "status-device-filter",
                        options: [
                          { value: "all", label: "All" },
                          { value: "overwhelmed", label: "Overwhelmed" },
                          { value: "under_provisioned", label: "Tight" },
                          { value: "balanced", label: "Balanced" },
                          { value: "underutilized", label: "Standby" },
                          { value: "offline", label: "Offline" }
                        ],
                        onChange: (value) =>
                          StatusPageMessage.SetDeviceFilter({
                            filter: value as StatusDeviceFilter
                          })
                      })
                    ),
                    filteredDevices.length === 0
                      ? h.div.class("oa-status-empty").children(
                          RingGlyph(h, { state: "idle", size: 12, decorative: true }),
                          h.span("No matching devices")
                        )
                      : h.div.class("oa-status-device-table").children(
                          ...filteredDevices.map((dev) =>
                            Button(h, {
                              key: `dir-${dev.nodeId}`,
                              variant: "ghost",
                              size: "sm",
                              selected: model.selectedNodeId === dev.nodeId,
                              className:
                                model.selectedNodeId === dev.nodeId
                                  ? "oa-status-device-row oa-status-flat-row-active"
                                  : "oa-status-device-row",
                              attrs: {
                                "data-testid": `status-device-${dev.nodeId}`
                              },
                              onClick: StatusPageMessage.SelectDevice({ nodeId: dev.nodeId }),
                              children: [
                                h.span.class("oa-status-row-lead").children(
                                  RingGlyph(h, pressureRing(dev.pressure, 10)),
                                  h.span.class("oa-status-ink-primary").children(dev.label)
                                ),
                                h.span
                                  .class("oa-status-ink-muted")
                                  .children(`${dev.hardwareClass} · ${dev.region}`),
                                h.span
                                  .class("oa-status-ink-muted")
                                  .children(
                                    `${dev.activeSlots}/${dev.maxSlots} · ${formatCompactTps(dev.totalTps)}`
                                  ),
                                h.span
                                  .class("oa-status-ink-muted oa-status-align-end")
                                  .children(formatPressureLabel(dev.pressure))
                              ]
                            })
                          )
                        )
                  )
              : null
          )
        ),

        LandingFooter(h, {
          brandName: landerContent.brandName,
          footerMission: landerContent.footerMission,
          footerBottomNote: landerContent.footerBottomNote,
          footerColumns: landerContent.footerColumns,
          footerCopy: landerContent.footerCopy,
          footerLinks: landerContent.footerLinks,
          footerAriaLabel: landerContent.footerAriaLabel,
          currentPath: "/status"
        })
      )
  }
})
