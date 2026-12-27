/**
 * Darklit v2 `effect/ui/html` SSR Views for the Effuse Tokens/sec Observatory (`/effuse/tps/*`).
 *
 * Ports all previous tokens-per-second & usage dashboards onto `@openagentsinc/effuse`:
 *   1. `/effuse/tps`         — 4-Plane Live Tokens/sec Observatory (KPI strip, SVG Dataflow topology,
 *                              throughput sparkline, API & Products surfaces, Model family tok/s)
 *   2. `/effuse/tps/devices` — Compute Planes (`Plane 0..3`), Pressure Hotspots, Filterable Device
 *                              Directory, Layer-1 `InspectorCard` (<= 35 words) & `Advanced` details
 *   3. `/effuse/tps/usage`   — Network & Account Token / USD Spend / Request Usage Charts,
 *                              timezone picker, per-model breakdown, and CSV export
 *   4. `/effuse/tps/fleet`   — Hardware Fleet Throughput Benchmarks (Cloud TPU, H100 CC TEE,
 *                              Apple Silicon Metal 4) paired with live measured model tok/s & Swarm
 *
 * Strictly Darklit v2 (`#000000` ground, `Psionic Sans` tabular-nums, `Psionic Mono` for raw IDs,
 * `RingGlyph`, `InlinePair`, `InspectorCard <= 35w`, zero descriptions at rest, USD credits only).
 */
import type { Html } from "effect/ui/html"
import { formatUsdCredits } from "@openagentsinc/shared/credits.ts"
import {
  formatCompactTps,
  formatPlaneProvisioningLabel,
  formatPressureLabel,
  type DevicePressureState,
  type NetworkPosture,
  type PlaneProvisioningState,
  type StatusDeviceNode,
  type StatusWindow
} from "@openagentsinc/shared/status.ts"
import {
  formatCompactTokens,
  USAGE_TIME_ZONE_OPTIONS
} from "@openagentsinc/shared/usage.ts"
import {
  InlinePair,
  InspectorCard,
  RingGlyph,
  UsageTimeChart,
  type RingGlyphOptions,
  type RingGlyphSize
} from "@openagentsinc/ui"
import {
  renderStatusVectorGraph,
  renderThroughputSparkline
} from "../../client/pages/StatusVectorGraph.ts"
import type {
  EffuseTpsDeviceFilter,
  EffuseTpsPageProps,
  EffuseTpsTab,
  EffuseTpsUsageMetric,
  EffuseTpsUsagePeriod
} from "./effuseTpsTypes.ts"

const postureRing = (posture: NetworkPosture, size: RingGlyphSize = 14): RingGlyphOptions => {
  switch (posture) {
    case "operational":
      return { state: "semantic", tone: "ok", size, decorative: true }
    case "elevated_pressure":
    case "stale":
      return { state: "semantic", tone: "warn", size, decorative: true }
    case "capacity_constrained":
    case "degraded":
      return { state: "semantic", tone: "alert", size, decorative: true }
  }
}

const pressureRing = (
  pressure: DevicePressureState,
  size: RingGlyphSize = 10
): RingGlyphOptions => {
  switch (pressure) {
    case "overwhelmed":
    case "degraded":
      return { state: "semantic", tone: "alert", size, decorative: true }
    case "under_provisioned":
    case "warming":
      return { state: "semantic", tone: "warn", size, decorative: true }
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
  size: RingGlyphSize = 10
): RingGlyphOptions => {
  switch (state) {
    case "overwhelmed":
      return { state: "semantic", tone: "alert", size, decorative: true }
    case "under_provisioned":
    case "scaling_up":
      return { state: "semantic", tone: "warn", size, decorative: true }
    case "balanced":
      return { state: "semantic", tone: "ok", size, decorative: true }
    case "over_provisioned":
      return { state: "semantic", tone: "info", size, decorative: true }
    case "offline":
      return { state: "idle", size, decorative: true }
  }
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

const filterDevices = (
  devices: ReadonlyArray<StatusDeviceNode>,
  filter: EffuseTpsDeviceFilter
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

const buildTabHref = (
  tab: EffuseTpsTab,
  params: Readonly<Record<string, string | null | undefined>> = {}
): string => {
  const basePath =
    tab === "overview"
      ? "/effuse/tps"
      : tab === "devices"
        ? "/effuse/tps/devices"
        : tab === "usage"
          ? "/effuse/tps/usage"
          : "/effuse/tps/fleet"
  const qs = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v.length > 0) {
      qs.set(k, v)
    }
  }
  const encoded = qs.toString()
  return encoded.length > 0 ? `${basePath}?${encoded}` : basePath
}

const renderNavHeader = <Msg>(h: Html.H<Msg>, props: EffuseTpsPageProps) => {
  const tabs: ReadonlyArray<{ readonly id: EffuseTpsTab; readonly label: string }> = [
    { id: "overview", label: "Overview" },
    { id: "devices", label: "Devices" },
    { id: "usage", label: "Usage" },
    { id: "fleet", label: "Fleet" }
  ]

  return h.header.class("etps-header").children(
    h.div.class("etps-header-inner").children(
      h.div.class("etps-brand-group").children(
        h.a
          .class("etps-brand")
          .attrs({ href: "/effuse/tps", "data-effuse-link": "true" })
          .children(
            RingGlyph(h, postureRing(props.snapshot.posture, 14)),
            h.span("OpenAgents"),
            h.span.class("etps-muted").children("Effuse")
          ),
        h.nav.class("etps-nav").attrs({ "aria-label": "Telemetry sections" }).children(
          ...tabs.map((t) =>
            h.a
              .key(t.id)
              .class(props.activeTab === t.id ? "etps-nav-link etps-nav-link-active" : "etps-nav-link")
              .attrs({
                href: buildTabHref(t.id, { window: props.window }),
                "data-effuse-link": "true",
                "data-testid": `effuse-tps-tab-${t.id}`
              })
              .children(t.label)
          )
        )
      ),
      h.div.class("etps-header-actions").children(
        h.a
          .class("etps-pill-link")
          .attrs({ href: "/status" })
          .children("Main status"),
        props.authenticated
          ? h.span.class("etps-muted").children("Signed in")
          : h.a
              .class("etps-pill-link etps-pill-primary")
              .attrs({ href: `/login?next=${encodeURIComponent(buildTabHref(props.activeTab))}` })
              .children("Log in")
      )
    )
  )
}

const renderHeroBar = <Msg>(h: Html.H<Msg>, props: EffuseTpsPageProps) => {
  const snap = props.snapshot
  const windows: ReadonlyArray<{ readonly id: StatusWindow; readonly label: string }> = [
    { id: "live", label: "Live" },
    { id: "15m", label: "15m" },
    { id: "1h", label: "1h" },
    { id: "24h", label: "24h" }
  ]

  return h.section.class("etps-hero").attrs({ "data-testid": "effuse-tps-hero" }).children(
    h.div.class("etps-hero-top").children(
      h.div.class("etps-title-group").children(
        RingGlyph(h, postureRing(snap.posture, 14)),
        h.h1
          .class("etps-title")
          .attrs({ "data-testid": "effuse-tps-headline" })
          .children(snap.postureHeadline)
      ),
      h.div.class("etps-toolbar").children(
        props.activeTab === "overview"
          ? h.div.class("etps-seg").attrs({ role: "group", "aria-label": "View mode" }).children(
              h.a
                .class(props.viewMode === "vector" ? "etps-seg-item etps-seg-active" : "etps-seg-item")
                .attrs({
                  href: buildTabHref("overview", { window: props.window, view: "vector" }),
                  "data-effuse-link": "true",
                  "data-testid": "effuse-tps-mode-vector"
                })
                .children("Vector"),
              h.a
                .class(props.viewMode === "list" ? "etps-seg-item etps-seg-active" : "etps-seg-item")
                .attrs({
                  href: buildTabHref("overview", { window: props.window, view: "list" }),
                  "data-effuse-link": "true",
                  "data-testid": "effuse-tps-mode-list"
                })
                .children("List")
            )
          : null,
        h.div.class("etps-seg").attrs({ role: "group", "aria-label": "Time window" }).children(
          ...windows.map((w) =>
            h.a
              .key(w.id)
              .class(props.window === w.id ? "etps-seg-item etps-seg-active" : "etps-seg-item")
              .attrs({
                href: buildTabHref(props.activeTab, {
                  window: w.id,
                  ...(props.activeTab === "overview" ? { view: props.viewMode } : {}),
                  ...(props.activeTab === "devices" ? { filter: props.deviceFilter } : {})
                }),
                "data-effuse-link": "true",
                "data-testid": `effuse-tps-window-${w.id}`
              })
              .children(w.label)
          )
        ),
        h.button
          .class("etps-btn-ghost")
          .attrs({
            type: "button",
            id: "etps-freeze-btn",
            "data-testid": "effuse-tps-freeze"
          })
          .children("Freeze")
      )
    ),

    h.div.class("etps-kpi-strip").attrs({ "data-testid": "effuse-tps-kpis" }).children(
      h.div.attrs({ "data-kpi": "total-tps" }).children(
        InlinePair(h, {
          primary: formatCompactTps(snap.totals.totalTps),
          muted: `API ${formatCompactTps(snap.totals.apiTps)}`
        })
      ),
      h.div.attrs({ "data-kpi": "online-devices" }).children(
        InlinePair(h, {
          primary: `${snap.totals.devicesOnline}/${snap.totals.devicesTotal} online`,
          muted:
            snap.totals.devicesOverwhelmed > 0
              ? `${snap.totals.devicesOverwhelmed} overwhelmed`
              : snap.totals.devicesUnderProvisioned > 0
                ? `${snap.totals.devicesUnderProvisioned} tight`
                : "Balanced"
        })
      ),
      h.div.attrs({ "data-kpi": "slots" }).children(
        InlinePair(h, {
          primary: `${snap.totals.activeSlots}/${snap.totals.maxSlots} slots`,
          muted:
            snap.totals.queueDepth > 0
              ? `${snap.totals.queueDepth} queued`
              : "No queue"
        })
      ),
      h.div.attrs({ "data-kpi": "ttft" }).children(
        InlinePair(h, {
          primary:
            snap.totals.medianTtftMs !== null ? `${snap.totals.medianTtftMs} ms` : "—",
          muted: "Median TTFT"
        })
      ),
      h.div.attrs({ "data-kpi": "stream-state" }).children(
        InlinePair(h, {
          primary:
            snap.dataSource === "dev_fixture"
              ? "Dev fixture"
              : snap.dataFreshness.stale
                ? "Stale"
                : "Live",
          muted: snap.wakeup.armed ? `Overflow ${snap.wakeup.tpuOverflowPct}%` : "Nominal"
        })
      )
    )
  )
}

const renderDeviceInspector = <Msg>(h: Html.H<Msg>, device: StatusDeviceNode, closeHref: string) =>
  h.aside.class("etps-inspector").attrs({ "data-testid": "effuse-tps-inspector" }).children(
    InspectorCard(h, {
      name: device.label,
      ring: pressureRing(device.pressure, 14),
      bullets: [
        `Slots ${device.activeSlots}/${device.maxSlots}`,
        formatCompactTps(device.totalTps),
        device.p95TtftMs !== null ? `TTFT ${device.p95TtftMs} ms` : "TTFT idle",
        formatPressureLabel(device.pressure)
      ],
      summary: device.pressureReason
    }),
    h.div.class("etps-inspector-actions").children(
      h.a
        .class("etps-btn-ghost")
        .attrs({ href: closeHref, "data-effuse-link": "true" })
        .children("Close")
    ),
    h.details.class("etps-advanced").children(
      h.summary.class("etps-advanced-summary").children("Advanced"),
      h.div.class("etps-adv-grid").children(
        InlinePair(h, { primary: "Hardware", muted: device.hardwareClass }),
        InlinePair(h, { primary: "Region", muted: device.region }),
        InlinePair(h, { primary: "Privacy", muted: device.privacyTier }),
        InlinePair(h, { primary: "Queue", muted: String(device.queueDepth) }),
        InlinePair(h, { primary: "Prefill", muted: formatCompactTps(device.prefillTps) }),
        InlinePair(h, { primary: "Decode", muted: formatCompactTps(device.decodeTps) }),
        device.gpuUtilPct !== null
          ? InlinePair(h, { primary: "GPU", muted: `${device.gpuUtilPct}%` })
          : null,
        device.memFreePct !== null
          ? InlinePair(h, { primary: "Memory free", muted: `${device.memFreePct}%` })
          : null,
        device.p99ItlMs !== null
          ? InlinePair(h, { primary: "ITL p99", muted: `${device.p99ItlMs} ms` })
          : null
      )
    )
  )

const renderOverviewTab = <Msg>(h: Html.H<Msg>, props: EffuseTpsPageProps) => {
  const snap = props.snapshot
  const selectedDevice =
    props.selectedNodeId !== null
      ? (snap.devices.find((d) => d.nodeId === props.selectedNodeId) ?? null)
      : null

  return h.div.class("etps-stack").attrs({ "data-testid": "effuse-tps-overview" }).children(
    // 1. Topology Stage (Vector SVG DataflowGraph or List view) + Inspector
    h.section.class("etps-stage-layout").attrs({ "data-testid": "effuse-tps-stage" }).children(
      h.div.class("etps-stage-surface").children(
        props.viewMode === "vector"
          ? h.div.class("etps-vector-wrap").children(
              renderStatusVectorGraph(h, {
                snapshot: snap,
                selectedNodeId: props.selectedNodeId,
                activeSurfaceFilter: props.activeSurface,
                onSelectDevice: () => undefined as unknown as Msg,
                onSelectSurface: () => undefined as unknown as Msg
              })
            )
          : h.div.class("etps-list-stage").attrs({ "data-testid": "effuse-tps-list-stage" }).children(
              ...snap.planes.map((plane) => {
                const members = snap.devices.filter((d) => d.plane === plane.plane)
                return h.div.key(`plane-${plane.plane}`).class("etps-plane-card").children(
                  h.div.class("etps-plane-head").children(
                    RingGlyph(h, planeRing(plane.provisioning, 12)),
                    h.span.class("etps-primary").children(plane.name),
                    h.span.class("etps-muted").children(`${plane.onlineDevices}/${plane.totalDevices} online`)
                  ),
                  h.div.class("etps-rows").children(
                    ...members.map((dev) =>
                      h.a
                        .key(dev.nodeId)
                        .class(
                          props.selectedNodeId === dev.nodeId
                            ? "etps-flat-row etps-flat-row-active"
                            : "etps-flat-row"
                        )
                        .attrs({
                          href: buildTabHref("overview", {
                            window: props.window,
                            view: "list",
                            device: dev.nodeId
                          }),
                          "data-effuse-link": "true"
                        })
                        .children(
                          h.span.class("etps-row-lead").children(
                            RingGlyph(h, pressureRing(dev.pressure, 10)),
                            h.span.class("etps-primary").children(dev.label)
                          ),
                          h.span.class("etps-muted etps-num").children(formatCompactTps(dev.totalTps)),
                          h.span.class("etps-muted").children(formatPressureLabel(dev.pressure))
                        )
                    )
                  )
                )
              })
            )
      ),
      selectedDevice !== null
        ? renderDeviceInspector(
            h,
            selectedDevice,
            buildTabHref("overview", { window: props.window, view: props.viewMode })
          )
        : null
    ),

    // 2. Throughput Sparkline + API & Products Breakdown
    h.section.class("etps-grid-two").attrs({ "data-testid": "effuse-tps-throughput" }).children(
      h.div.class("etps-col").children(
        h.div.class("etps-section-head").children(
          h.h2.class("etps-heading").children("Throughput"),
          InlinePair(h, {
            primary: `Prefill ${formatCompactTps(snap.totals.prefillTps)}`,
            muted: `Decode ${formatCompactTps(snap.totals.decodeTps)}`
          })
        ),
        renderThroughputSparkline(h, snap),
        h.div.class("etps-legend").children(
          InlinePair(h, { primary: "Total", muted: formatCompactTps(snap.totals.totalTps) }),
          InlinePair(h, { primary: "API", muted: formatCompactTps(snap.totals.apiTps) }),
          InlinePair(h, { primary: "Products", muted: formatCompactTps(snap.totals.productTps) })
        )
      ),

      h.div.class("etps-col").children(
        h.div.class("etps-section-head").children(
          h.h2.class("etps-heading").children("API and products"),
          props.activeSurface !== null
            ? h.a
                .class("etps-btn-ghost")
                .attrs({
                  href: buildTabHref("overview", { window: props.window, view: props.viewMode }),
                  "data-effuse-link": "true"
                })
                .children("Clear")
            : null
        ),
        h.div.class("etps-rows").children(
          ...snap.surfaces.map((surface) => {
            const selected = props.activeSurface === surface.surface
            return h.a
              .key(surface.surface)
              .class(selected ? "etps-flat-row etps-flat-row-active" : "etps-flat-row")
              .attrs({
                href: buildTabHref("overview", {
                  window: props.window,
                  view: props.viewMode,
                  surface: selected ? null : surface.surface
                }),
                "data-effuse-link": "true",
                "data-testid": `effuse-tps-surface-${surface.surface}`
              })
              .children(
                h.span.class("etps-row-lead").children(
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
                  h.span.class("etps-primary").children(surface.label)
                ),
                h.span.class("etps-muted etps-num").children(formatCompactTps(surface.totalTps)),
                h.span
                  .class("etps-muted etps-num")
                  .children(`${Math.round(surface.shareBps / 100)}%`)
              )
          })
        )
      )
    ),

    // 3. Model Family Live Throughput Strip
    h.section.class("etps-col").attrs({ "data-testid": "effuse-tps-models" }).children(
      h.div.class("etps-section-head").children(
        h.h2.class("etps-heading").children("Model families"),
        h.a
          .class("etps-btn-ghost")
          .attrs({
            href: buildTabHref("fleet", { window: props.window }),
            "data-effuse-link": "true"
          })
          .children("Fleet benchmarks")
      ),
      h.div.class("etps-rows").children(
        ...snap.models.map((mf) =>
          h.div.key(mf.modelFamily).class("etps-flat-row").children(
            h.span.class("etps-row-lead").children(
              RingGlyph(
                h,
                mf.totalTps > 0
                  ? { state: "semantic", tone: "ok", size: 10, decorative: true }
                  : { state: "idle", size: 10, decorative: true }
              ),
              h.span.class("etps-primary").children(mf.label)
            ),
            h.span.class("etps-muted etps-num").children(formatCompactTps(mf.totalTps)),
            h.span
              .class("etps-muted etps-num")
              .children(
                mf.maxSlots > 0
                  ? `${mf.activeSlots}/${mf.maxSlots} slots`
                  : mf.medianTtftMs !== null
                    ? `${mf.medianTtftMs} ms`
                    : "—"
              )
          )
        )
      )
    )
  )
}

const renderDevicesTab = <Msg>(h: Html.H<Msg>, props: EffuseTpsPageProps) => {
  const snap = props.snapshot
  const selectedDevice =
    props.selectedNodeId !== null
      ? (snap.devices.find((d) => d.nodeId === props.selectedNodeId) ?? null)
      : null

  const hotspots = [...snap.devices]
    .filter(
      (d) =>
        d.pressure === "overwhelmed" ||
        d.pressure === "degraded" ||
        d.pressure === "under_provisioned" ||
        d.pressure === "warming"
    )
    .sort((a, b) => pressureSortRank(a.pressure) - pressureSortRank(b.pressure))

  const filteredDevices = [...filterDevices(snap.devices, props.deviceFilter)].sort(
    (a, b) => pressureSortRank(a.pressure) - pressureSortRank(b.pressure)
  )

  const filters: ReadonlyArray<{ readonly id: EffuseTpsDeviceFilter; readonly label: string }> = [
    { id: "all", label: "All" },
    { id: "overwhelmed", label: "Overwhelmed" },
    { id: "under_provisioned", label: "Tight" },
    { id: "balanced", label: "Balanced" },
    { id: "underutilized", label: "Standby" },
    { id: "offline", label: "Offline" }
  ]

  return h.div.class("etps-stack").attrs({ "data-testid": "effuse-tps-devices" }).children(
    // Compute Planes + Hotspots
    h.section.class("etps-grid-two").children(
      h.div.class("etps-col").children(
        h.div.class("etps-section-head").children(
          h.h2.class("etps-heading").children("Compute planes"),
          snap.wakeup.armed
            ? InlinePair(h, {
                primary: "Wakeup armed",
                muted: `${snap.wakeup.verifiedWarmPylons} warm pylons`
              })
            : null
        ),
        h.div.class("etps-rows").children(
          ...snap.planes.map((plane) =>
            h.div
              .key(`plane-${plane.plane}`)
              .class("etps-flat-row")
              .attrs({ "data-testid": `effuse-tps-plane-${plane.plane}` })
              .children(
                h.span.class("etps-row-lead").children(
                  RingGlyph(h, planeRing(plane.provisioning, 10)),
                  h.span.class("etps-primary").children(plane.name)
                ),
                h.span
                  .class("etps-muted etps-num")
                  .children(`${plane.activeSlots}/${plane.maxSlots} (${Math.round(plane.utilizationBps / 100)}%)`),
                h.span
                  .class("etps-muted")
                  .children(
                    plane.recommendedDeltaSlots > 0
                      ? `+${plane.recommendedDeltaSlots} slots`
                      : formatPlaneProvisioningLabel(plane.provisioning)
                  )
              )
          )
        )
      ),

      h.div.class("etps-col").children(
        h.div.class("etps-section-head").children(
          h.h2.class("etps-heading").children("Pressure hotspots"),
          InlinePair(h, {
            primary: String(hotspots.length),
            muted: hotspots.length === 1 ? "device" : "devices"
          })
        ),
        hotspots.length === 0
          ? h.div.class("etps-empty").children(
              RingGlyph(h, { state: "semantic", tone: "ok", size: 12, decorative: true }),
              h.span("All devices within headroom")
            )
          : h.div.class("etps-rows").children(
              ...hotspots.slice(0, 6).map((dev) =>
                h.a
                  .key(`hot-${dev.nodeId}`)
                  .class(
                    props.selectedNodeId === dev.nodeId
                      ? "etps-flat-row etps-flat-row-active"
                      : "etps-flat-row"
                  )
                  .attrs({
                    href: buildTabHref("devices", {
                      window: props.window,
                      filter: props.deviceFilter,
                      device: dev.nodeId
                    }),
                    "data-effuse-link": "true"
                  })
                  .children(
                    h.span.class("etps-row-lead").children(
                      RingGlyph(h, pressureRing(dev.pressure, 10)),
                      h.span.class("etps-primary").children(dev.label)
                    ),
                    h.span.class("etps-muted").children(dev.pressureReason),
                    h.span.class("etps-muted").children(formatPressureLabel(dev.pressure))
                  )
              )
            )
      )
    ),

    // Directory + Inspector
    h.section.class("etps-stage-layout").children(
      h.div.class("etps-col").children(
        h.div.class("etps-section-head").children(
          h.h2.class("etps-heading").children("Devices"),
          h.div.class("etps-seg").attrs({ role: "group", "aria-label": "Filter devices" }).children(
            ...filters.map((f) =>
              h.a
                .key(f.id)
                .class(
                  props.deviceFilter === f.id ? "etps-seg-item etps-seg-active" : "etps-seg-item"
                )
                .attrs({
                  href: buildTabHref("devices", { window: props.window, filter: f.id }),
                  "data-effuse-link": "true",
                  "data-testid": `effuse-tps-filter-${f.id}`
                })
                .children(f.label)
            )
          )
        ),
        filteredDevices.length === 0
          ? h.div.class("etps-empty").children(
              RingGlyph(h, { state: "idle", size: 12, decorative: true }),
              h.span("No matching devices")
            )
          : h.div.class("etps-rows").children(
              ...filteredDevices.map((dev) =>
                h.a
                  .key(dev.nodeId)
                  .class(
                    props.selectedNodeId === dev.nodeId
                      ? "etps-device-row etps-flat-row-active"
                      : "etps-device-row"
                  )
                  .attrs({
                    href: buildTabHref("devices", {
                      window: props.window,
                      filter: props.deviceFilter,
                      device: dev.nodeId
                    }),
                    "data-effuse-link": "true",
                    "data-testid": `effuse-tps-device-${dev.nodeId}`
                  })
                  .children(
                    h.span.class("etps-row-lead").children(
                      RingGlyph(h, pressureRing(dev.pressure, 10)),
                      h.span.class("etps-primary").children(dev.label)
                    ),
                    h.span.class("etps-muted").children(`${dev.hardwareClass}, ${dev.region}`),
                    h.span
                      .class("etps-muted etps-num")
                      .children(`${dev.activeSlots}/${dev.maxSlots} slots`),
                    h.span.class("etps-muted etps-num").children(formatCompactTps(dev.totalTps)),
                    h.span.class("etps-muted etps-end").children(formatPressureLabel(dev.pressure))
                  )
              )
            )
      ),
      selectedDevice !== null
        ? renderDeviceInspector(
            h,
            selectedDevice,
            buildTabHref("devices", { window: props.window, filter: props.deviceFilter })
          )
        : null
    )
  )
}

const renderUsageTab = <Msg>(h: Html.H<Msg>, props: EffuseTpsPageProps) => {
  const net = props.networkUsage
  const acct = props.accountUsage
  const periods: ReadonlyArray<EffuseTpsUsagePeriod> = ["24h", "7d", "30d", "90d"]
  const metrics: ReadonlyArray<{ readonly id: EffuseTpsUsageMetric; readonly label: string }> = [
    { id: "tokens", label: "Tokens" },
    { id: "spend", label: "Spend" },
    { id: "requests", label: "Requests" }
  ]

  return h.div.class("etps-stack").attrs({ "data-testid": "effuse-tps-usage" }).children(
    // Network Usage Section (ported from StatusPage + UsageTimeChart)
    h.section.class("etps-col").children(
      h.div.class("etps-section-head").children(
        h.h2.class("etps-heading").children("Network usage"),
        h.div.class("etps-toolbar").children(
          h.div.class("etps-seg").attrs({ role: "group", "aria-label": "Usage period" }).children(
            ...periods.map((p) =>
              h.a
                .key(p)
                .class(props.usagePeriod === p ? "etps-seg-item etps-seg-active" : "etps-seg-item")
                .attrs({
                  href: buildTabHref("usage", {
                    period: p,
                    metric: props.usageMetric,
                    tz: props.timeZone
                  }),
                  "data-effuse-link": "true"
                })
                .children(p)
            )
          ),
          h.div.class("etps-seg").attrs({ role: "group", "aria-label": "Usage metric" }).children(
            ...metrics.map((m) =>
              h.a
                .key(m.id)
                .class(
                  props.usageMetric === m.id ? "etps-seg-item etps-seg-active" : "etps-seg-item"
                )
                .attrs({
                  href: buildTabHref("usage", {
                    period: props.usagePeriod,
                    metric: m.id,
                    tz: props.timeZone
                  }),
                  "data-effuse-link": "true"
                })
                .children(m.label)
            )
          ),
          h.a
            .class("etps-btn-ghost")
            .attrs({
              href: `/api/effuse/tps/usage.csv?tz=${encodeURIComponent(props.timeZone)}`,
              download: "openagents-usage.csv"
            })
            .children("Export CSV")
        )
      ),

      h.div.class("etps-kpi-strip").children(
        InlinePair(h, {
          primary: `${formatCompactTokens(net.todayTokens)} today`,
          muted: `${formatCompactTokens(net.todayInputTokens)} in`
        }),
        InlinePair(h, {
          primary: `${formatCompactTokens(net.lifetimeTokens)} total`,
          muted: `${net.lifetimeRequests.toLocaleString()} requests`
        }),
        InlinePair(h, {
          primary: `${net.activeAccounts.toLocaleString()} accounts`,
          muted: `${formatUsdCredits(net.monthUsdMicros)} month`
        }),
        InlinePair(h, {
          primary: props.timeZone,
          muted: "Time zone"
        })
      ),

      UsageTimeChart(h, {
        hourlySeries: net.hourlySeries,
        dailySeries: net.dailySeries,
        period: props.usagePeriod,
        metric: props.usageMetric,
        timeZone: props.timeZone,
        testId: "effuse-tps-usage-chart"
      }),

      h.div.class("etps-tz-row").children(
        ...USAGE_TIME_ZONE_OPTIONS.slice(1, 7).map((opt) =>
          h.a
            .key(opt.value)
            .class(
              props.timeZone === opt.value ? "etps-seg-item etps-seg-active" : "etps-seg-item"
            )
            .attrs({
              href: buildTabHref("usage", {
                period: props.usagePeriod,
                metric: props.usageMetric,
                tz: opt.value
              }),
              "data-effuse-link": "true"
            })
            .children(opt.label)
        )
      )
    ),

    // Account Usage & Per-Model Breakdown (ported from ConsoleUsagePanel / SettingsUsage)
    h.section.class("etps-col").attrs({ "data-testid": "effuse-tps-account-usage" }).children(
      h.div.class("etps-section-head").children(
        h.h2.class("etps-heading").children("Account usage"),
        acct !== null
          ? InlinePair(h, {
              primary: formatUsdCredits(acct.monthUsdMicros),
              muted: `${formatCompactTokens(acct.lifetimeTokens)} tokens`
            })
          : h.a
              .class("etps-btn-ghost")
              .attrs({ href: "/login?next=%2Feffuse%2Ftps%2Fusage" })
              .children("Log in")
      ),
      acct === null
        ? h.div.class("etps-empty").children(
            RingGlyph(h, { state: "idle", size: 12, decorative: true }),
            h.span("Log in to view account usage")
          )
        : acct.byModel.length === 0
          ? h.div.class("etps-empty").children(
              RingGlyph(h, { state: "idle", size: 12, decorative: true }),
              h.span("No model usage recorded")
            )
          : h.div.class("etps-rows").children(
              ...acct.byModel.map((row) =>
                h.div.key(row.model).class("etps-device-row").children(
                  h.span.class("etps-primary").children(row.model),
                  h.span.class("etps-muted etps-num").children(`${formatCompactTokens(row.inputTokens)} in`),
                  h.span.class("etps-muted etps-num").children(`${formatCompactTokens(row.outputTokens)} out`),
                  h.span.class("etps-muted etps-num").children(`${row.requests.toLocaleString()} req`),
                  h.span.class("etps-muted etps-num etps-end").children(formatUsdCredits(row.usdMicros))
                )
              )
            )
    )
  )
}

const renderFleetTab = <Msg>(h: Html.H<Msg>, props: EffuseTpsPageProps) => {
  const snap = props.snapshot
  const maxBench = Math.max(1, ...props.fleetBenchmarks.map((b) => b.tokPerSec))
  const liveByFamily = new Map(snap.models.map((mf) => [mf.modelFamily, mf]))
  const plane3 = snap.planes.find((p) => p.plane === 3) ?? null

  return h.div.class("etps-stack").attrs({ "data-testid": "effuse-tps-fleet" }).children(
    // Hardware Fleet Throughput Comparison (ported from models.json + psionicQwen4Visuals)
    h.section.class("etps-col").children(
      h.div.class("etps-section-head").children(
        h.h2.class("etps-heading").children("Fleet throughput"),
        InlinePair(h, {
          primary: formatCompactTps(snap.totals.totalTps),
          muted: "Live network"
        })
      ),
      h.div.class("etps-rows").children(
        ...props.fleetBenchmarks.map((bench) => {
          const pct = Math.max(4, Math.round((bench.tokPerSec / maxBench) * 100))
          const liveMf = liveByFamily.get(bench.modelFamily as typeof snap.models[number]["modelFamily"])
          return h.div
            .key(bench.id)
            .class("etps-bench-row")
            .attrs({ "data-testid": `effuse-tps-bench-${bench.id}` })
            .children(
              h.div.class("etps-bench-meta").children(
                h.span.class("etps-primary").children(bench.model),
                h.span.class("etps-muted").children(`${bench.hardware}, ${bench.contextLabel}`)
              ),
              h.div.class("etps-bar-track").attrs({ "aria-hidden": "true" }).children(
                h.div.class("etps-bar-fill").attrs({ style: `width:${pct}%` })
              ),
              h.div.class("etps-bench-vals").children(
                h.span.class("etps-primary etps-num").children(bench.speedLabel),
                h.span
                  .class("etps-muted etps-num")
                  .children(
                    liveMf && liveMf.totalTps > 0
                      ? `Live ${formatCompactTps(liveMf.totalTps)}`
                      : bench.planeLabel
                  )
              )
            )
        })
      )
    ),

    // Pylon Swarm Throughput Strip (ported from SwarmThroughputSparkline + Plane 3)
    h.section.class("etps-grid-two").children(
      h.div.class("etps-col").children(
        h.div.class("etps-section-head").children(
          h.h2.class("etps-heading").children("Pylon swarm"),
          InlinePair(h, {
            primary: plane3 ? `${plane3.onlineDevices}/${plane3.totalDevices} online` : "0 online",
            muted: `${snap.wakeup.verifiedWarmPylons} warm`
          })
        ),
        renderThroughputSparkline(h, snap)
      ),
      h.div.class("etps-col").children(
        h.div.class("etps-section-head").children(
          h.h2.class("etps-heading").children("Live model families"),
          InlinePair(h, {
            primary: `${snap.models.length}`,
            muted: "families"
          })
        ),
        h.div.class("etps-rows").children(
          ...snap.models.map((mf) =>
            h.div.key(mf.modelFamily).class("etps-flat-row").children(
              h.span.class("etps-row-lead").children(
                RingGlyph(
                  h,
                  mf.totalTps > 0
                    ? { state: "semantic", tone: "ok", size: 10, decorative: true }
                    : { state: "idle", size: 10, decorative: true }
                ),
                h.span.class("etps-primary").children(mf.label)
              ),
              h.span.class("etps-muted etps-num").children(formatCompactTps(mf.totalTps)),
              h.span
                .class("etps-muted etps-num")
                .children(
                  mf.maxSlots > 0
                    ? `${mf.activeSlots}/${mf.maxSlots} slots`
                    : mf.medianTtftMs !== null
                      ? `${mf.medianTtftMs} ms`
                      : "—"
                )
            )
          )
        )
      )
    )
  )
}

export const renderEffuseTpsPageView = <Msg>(
  h: Html.H<Msg>,
  props: EffuseTpsPageProps
) =>
  h.div
    .class("etps-shell")
    .attrs({ "data-testid": "effuse-tps-page", "data-tab": props.activeTab })
    .children(
      renderNavHeader(h, props),
      h.main.class("etps-main").children(
        renderHeroBar(h, props),
        props.activeTab === "overview"
          ? renderOverviewTab(h, props)
          : props.activeTab === "devices"
            ? renderDevicesTab(h, props)
            : props.activeTab === "usage"
              ? renderUsageTab(h, props)
              : renderFleetTab(h, props)
      ),
      h.footer.class("etps-footer").children(
        h.span.class("etps-muted").children("OpenAgents Effuse Telemetry Preview"),
        h.span.class("etps-muted").attrs({ id: "etps-live-status" }).children("Connected")
      )
    )

export const EFFUSE_TPS_DARKLIT_CSS = `
@font-face {
  font-family: "Psionic Sans";
  src: url("/fonts/PsionicSans-Variable.woff2") format("woff2");
  font-weight: 100 900;
  font-style: normal;
  font-display: swap;
}
@font-face {
  font-family: "Psionic Mono";
  src: url("/fonts/PsionicMono-Variable.woff2") format("woff2");
  font-weight: 100 900;
  font-style: normal;
  font-display: swap;
}
:root {
  --oa-void: rgb(0, 0, 0);
  --oa-surface-0: rgb(9, 9, 11);
  --oa-surface-1: rgb(14, 14, 17);
  --oa-surface-2: rgb(20, 20, 24);
  --oa-surface-3: rgb(28, 28, 33);
  --oa-hairline-subtle: rgba(255, 255, 255, 0.05);
  --oa-hairline: rgba(255, 255, 255, 0.08);
  --oa-hairline-strong: rgba(255, 255, 255, 0.16);
  --oa-ink-primary: rgb(245, 245, 247);
  --oa-ink-body: rgb(161, 161, 166);
  --oa-ink-muted: rgb(120, 120, 126);
  --oa-ink-faint: rgb(72, 72, 77);
  --oa-ink-inverse: rgb(0, 0, 0);
  --oa-sem-ok: rgb(74, 222, 128);
  --oa-sem-alert: rgb(240, 100, 88);
  --oa-sem-info: rgb(122, 162, 196);
  --oa-sem-warn: rgb(245, 158, 11);
  --_void: var(--oa-void);
  --_surface-0: var(--oa-surface-0);
  --_surface-1: var(--oa-surface-1);
  --_surface-2: var(--oa-surface-2);
  --_hairline-subtle: var(--oa-hairline-subtle);
  --_hairline: var(--oa-hairline);
  --_hairline-strong: var(--oa-hairline-strong);
  --_ink-primary: var(--oa-ink-primary);
  --_ink-body: var(--oa-ink-body);
  --_ink-muted: var(--oa-ink-muted);
  --_ink-faint: var(--oa-ink-faint);
  --_sem-ok: var(--oa-sem-ok);
  --_sem-alert: var(--oa-sem-alert);
  --_sem-info: var(--oa-sem-info);
  --_sem-warn: var(--oa-sem-warn);
  --_font: "Psionic Sans", -apple-system, BlinkMacSystemFont, sans-serif;
  --_text-micro: 12px;
  --_text-ui: 13px;
  --_radius-full: 9999px;
  --_radius-card: 12px;
  --_dur-fast: 140ms;
  --_dur-base: 220ms;
  --_dur-ring: 1100ms;
  --_ease: cubic-bezier(0.22, 1, 0.36, 1);
}
* { box-sizing: border-box; }
html, body {
  margin: 0;
  background: var(--oa-void);
  color: var(--oa-ink-primary);
  font-family: "Psionic Sans", -apple-system, BlinkMacSystemFont, sans-serif;
  font-feature-settings: "kern" 1;
  -webkit-font-smoothing: antialiased;
}
a { color: inherit; text-decoration: none; }
.etps-num { font-variant-numeric: tabular-nums; }
.etps-primary { color: var(--oa-ink-primary); font-size: 13px; }
.etps-muted { color: var(--oa-ink-muted); font-size: 13px; }
.etps-end { text-align: right; }
.etps-shell { min-height: 100dvh; display: flex; flex-direction: column; background: var(--oa-void); }
.etps-header {
  border-bottom: 1px solid var(--oa-hairline);
  background: var(--oa-void);
  position: sticky; top: 0; z-index: 20;
}
.etps-header-inner {
  max-width: 1200px; margin: 0 auto; padding: 12px 24px;
  display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap;
}
.etps-brand-group { display: flex; align-items: center; gap: 24px; flex-wrap: wrap; }
.etps-brand { display: inline-flex; align-items: center; gap: 8px; font-size: 14px; font-weight: 500; }
.etps-nav { display: inline-flex; align-items: center; gap: 4px; }
.etps-nav-link {
  padding: 6px 12px; border-radius: 8px; font-size: 13px; color: var(--oa-ink-muted);
  transition: color 140ms cubic-bezier(0.22,1,0.36,1), background 140ms cubic-bezier(0.22,1,0.36,1);
}
.etps-nav-link:hover { color: var(--oa-ink-primary); background: var(--oa-surface-2); }
.etps-nav-link-active { color: var(--oa-ink-primary); background: var(--oa-surface-1); border: 1px solid var(--oa-hairline); }
.etps-header-actions { display: inline-flex; align-items: center; gap: 10px; }
.etps-pill-link {
  padding: 6px 12px; border-radius: 8px; font-size: 13px;
  border: 1px solid var(--oa-hairline); color: var(--oa-ink-body);
}
.etps-pill-link:hover { border-color: var(--oa-hairline-strong); color: var(--oa-ink-primary); }
.etps-pill-primary {
  background: var(--oa-ink-primary); color: var(--oa-ink-inverse); border-color: var(--oa-ink-primary); font-weight: 500;
}
.etps-main {
  width: 100%; max-width: 1200px; margin: 0 auto; padding: 28px 24px 48px;
  display: flex; flex-direction: column; gap: 28px; flex: 1;
}
.etps-hero { display: flex; flex-direction: column; gap: 16px; }
.etps-hero-top { display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
.etps-title-group { display: inline-flex; align-items: center; gap: 10px; }
.etps-title { margin: 0; font-size: 20px; line-height: 26px; font-weight: 500; color: var(--oa-ink-primary); }
.etps-heading { margin: 0; font-size: 15px; line-height: 21px; font-weight: 500; color: var(--oa-ink-primary); }
.etps-toolbar { display: inline-flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.etps-seg {
  display: inline-flex; align-items: center; gap: 2px; padding: 2px;
  background: var(--oa-surface-0); border: 1px solid var(--oa-hairline); border-radius: 9999px;
}
.etps-seg-item {
  padding: 5px 10px; border-radius: 9999px; font-size: 12px; color: var(--oa-ink-muted);
}
.etps-seg-item:hover { color: var(--oa-ink-primary); }
.etps-seg-active { background: var(--oa-surface-2); color: var(--oa-ink-primary); }
.etps-btn-ghost {
  background: transparent; color: var(--oa-ink-body); border: 1px solid var(--oa-hairline);
  border-radius: 8px; padding: 6px 12px; font-size: 13px; font-family: inherit; cursor: pointer;
}
.etps-btn-ghost:hover { border-color: var(--oa-hairline-strong); color: var(--oa-ink-primary); }
.etps-kpi-strip {
  display: flex; align-items: center; gap: 28px; flex-wrap: wrap;
  padding: 14px 0; border-top: 1px solid var(--oa-hairline-subtle); border-bottom: 1px solid var(--oa-hairline-subtle);
  font-variant-numeric: tabular-nums;
}
.etps-stack { display: flex; flex-direction: column; gap: 28px; }
.etps-stage-layout { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 20px; align-items: start; }
.etps-stage-surface {
  border: 1px solid var(--oa-hairline); border-radius: 12px; background: var(--oa-surface-0); padding: 16px; overflow-x: auto;
}
.etps-vector-wrap svg, .oa-status-sparkline { width: 100%; height: auto; display: block; }
.etps-list-stage { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 16px; }
.etps-plane-card { border: 1px solid var(--oa-hairline); border-radius: 10px; padding: 12px; background: var(--oa-surface-1); }
.etps-plane-head { display: flex; align-items: center; gap: 8px; margin-bottom: 10px; }
.etps-grid-two { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 24px; }
@media (max-width: 860px) {
  .etps-grid-two, .etps-stage-layout { grid-template-columns: minmax(0, 1fr); }
}
.etps-col { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
.etps-section-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.etps-legend { display: flex; align-items: center; gap: 20px; flex-wrap: wrap; font-variant-numeric: tabular-nums; }
.etps-rows { display: flex; flex-direction: column; border-top: 1px solid var(--oa-hairline-subtle); }
.etps-flat-row {
  display: grid; grid-template-columns: minmax(0, 1fr) auto auto; align-items: center; gap: 16px;
  padding: 10px 8px; border-bottom: 1px solid var(--oa-hairline-subtle); border-radius: 6px;
}
.etps-device-row {
  display: grid; grid-template-columns: minmax(140px, 1.3fr) minmax(120px, 1fr) auto auto auto;
  align-items: center; gap: 14px; padding: 10px 8px; border-bottom: 1px solid var(--oa-hairline-subtle); border-radius: 6px;
}
.etps-flat-row:hover, .etps-device-row:hover { background: var(--oa-surface-1); }
.etps-flat-row-active { background: var(--oa-surface-2); }
.etps-row-lead { display: inline-flex; align-items: center; gap: 8px; min-width: 0; }
.etps-inspector {
  width: 300px; border: 1px solid var(--oa-hairline); border-radius: 12px;
  background: var(--oa-surface-1); padding: 16px; display: flex; flex-direction: column; gap: 12px;
}
.etps-inspector-actions { display: flex; justify-content: flex-end; }
.etps-advanced { border-top: 1px solid var(--oa-hairline-subtle); padding-top: 10px; }
.etps-advanced-summary { cursor: pointer; font-size: 13px; color: var(--oa-ink-muted); }
.etps-adv-grid { display: flex; flex-direction: column; gap: 8px; margin-top: 10px; font-variant-numeric: tabular-nums; }
.etps-empty {
  display: inline-flex; align-items: center; gap: 8px; padding: 16px 8px;
  color: var(--oa-ink-muted); font-size: 13px;
}
.etps-tz-row { display: flex; flex-wrap: wrap; gap: 6px; }
.etps-bench-row {
  display: grid; grid-template-columns: minmax(200px, 1.2fr) minmax(140px, 1.5fr) minmax(140px, 0.9fr);
  align-items: center; gap: 16px; padding: 12px 8px; border-bottom: 1px solid var(--oa-hairline-subtle);
}
.etps-bench-meta, .etps-bench-vals { display: flex; flex-direction: column; gap: 2px; }
.etps-bench-vals { text-align: right; }
.etps-bar-track { height: 6px; border-radius: 9999px; background: var(--oa-surface-2); overflow: hidden; }
.etps-bar-fill { height: 100%; border-radius: 9999px; background: var(--oa-ink-primary); }
.etps-footer {
  max-width: 1200px; width: 100%; margin: 0 auto; padding: 20px 24px 32px;
  border-top: 1px solid var(--oa-hairline-subtle); display: flex; justify-content: space-between; gap: 12px;
}
/* @openagentsinc/ui Darklit v2 component primitives */
.sr-only, .oa-sr-only, .oa-usage-chart-sr {
  position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px;
  overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0;
}
.oa-inline-pair { display: inline-flex; align-items: baseline; gap: 8px; font-variant-numeric: tabular-nums; }
.oa-inline-pair-primary { color: var(--oa-ink-primary); font-size: 13px; font-weight: 500; }
.oa-inline-pair-muted { color: var(--oa-ink-muted); font-size: 12px; }
.oa-ring {
  --_ring-size: 10px; --_ring-stroke: 1.25px;
  position: relative; display: inline-block; flex: none; box-sizing: border-box;
  width: var(--_ring-size); height: var(--_ring-size);
  border: var(--_ring-stroke) solid var(--_ink-faint); border-radius: var(--_radius-full); vertical-align: middle;
}
.oa-ring[data-size="12"] { --_ring-size: 12px; }
.oa-ring[data-size="14"] { --_ring-size: 14px; }
.oa-ring[data-state="working"] {
  border-color: var(--_ink-primary); border-top-color: transparent;
  animation: oa-ring-spin var(--_dur-ring) linear infinite;
}
.oa-ring[data-state="active"] { border-color: var(--_ink-primary); background: var(--_ink-primary); }
.oa-ring[data-state="semantic"] { border-color: var(--_sem-ok); }
.oa-ring[data-state="semantic"][data-tone="alert"] { border-color: var(--_sem-alert); }
.oa-ring[data-state="semantic"][data-tone="info"] { border-color: var(--_sem-info); }
.oa-ring[data-state="semantic"][data-tone="warn"] { border-color: var(--_sem-warn); }
@keyframes oa-ring-spin { to { transform: rotate(360deg); } }
.oa-status-svg-meta { fill: var(--oa-ink-muted); font-size: 12px; font-variant-numeric: tabular-nums; }
.oa-dataflow-graph { position: relative; display: flex; flex-direction: column; width: 100%; background: var(--_void); color: var(--_ink-body); font-family: var(--_font); font-variant-numeric: tabular-nums; }
.oa-dataflow-stage { position: relative; display: flex; flex: 1; min-width: 0; }
.oa-dataflow-canvas { position: relative; flex: 1; min-width: 0; overflow: auto; background: var(--_void); }
.oa-dataflow-svg { display: block; width: 100%; height: auto; max-width: 100%; }
.oa-dataflow-container-box { fill: var(--_surface-0); stroke: var(--_hairline); stroke-width: 1; }
.oa-dataflow-container-label { fill: var(--_ink-primary); font-family: var(--_font); font-size: var(--_text-micro); font-weight: 500; }
.oa-dataflow-container-datum { fill: var(--_ink-muted); font-family: var(--_font); font-size: var(--_text-micro); font-variant-numeric: tabular-nums; }
.oa-dataflow-unit-box { fill: var(--_surface-1); stroke: var(--_hairline); stroke-width: 1; }
.oa-dataflow-unit[data-selected="true"] > .oa-dataflow-unit-box { fill: var(--_surface-2); stroke: var(--_hairline-strong); }
.oa-dataflow-unit-label { fill: var(--_ink-primary); font-family: var(--_font); font-size: var(--_text-micro); font-weight: 500; }
.oa-dataflow-unit-sub, .oa-dataflow-unit-datum { fill: var(--_ink-muted); font-family: var(--_font); font-size: var(--_text-micro); font-variant-numeric: tabular-nums; }
.oa-dataflow-link[data-status="inactive"] { opacity: 0.35; }
.oa-dataflow-link[data-status="active"], .oa-dataflow-link[data-status="evidence_backed"], .oa-dataflow-link[data-status="warn"], .oa-dataflow-link[data-status="blocked"] { opacity: 0.85; }
.oa-dataflow-link-flowing { animation: oa-dataflow-dash 1.1s linear infinite; }
@keyframes oa-dataflow-dash { to { stroke-dashoffset: -24; } }
.oa-dataflow-corner { display: none; }
.oa-inspector-card { display: flex; flex-direction: column; gap: 12px; color: var(--_ink-body); font-size: var(--_text-micro); line-height: 16px; }
.oa-inspector-card-header { display: flex; align-items: center; gap: 10px; padding-bottom: 10px; border-bottom: 1px solid var(--_hairline-subtle); }
.oa-inspector-card-name { margin: 0; color: var(--_ink-primary); font-size: var(--_text-ui); font-weight: 500; }
.oa-inspector-card-bullets { display: flex; flex-direction: column; gap: 6px; margin: 0; padding: 0; list-style: none; }
.oa-inspector-card-bullets > li { position: relative; padding-left: 12px; }
.oa-inspector-card-bullets > li::before { content: ""; position: absolute; left: 0; top: 6px; width: 4px; height: 4px; border-radius: 9999px; background: var(--_ink-faint); }
.oa-inspector-card-summary { margin: 0; color: var(--_ink-muted); }
.oa-usage-chart-card { border: 1px solid var(--oa-hairline); border-radius: 12px; padding: 18px; background: var(--oa-surface-0); display: flex; flex-direction: column; gap: 12px; }
.oa-usage-chart-head { display: none; }
.oa-usage-chart-summary { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.oa-usage-chart-summary > * { display: inline-flex; align-items: baseline; gap: 10px; flex-wrap: wrap; }
.oa-usage-chart-headline { font-size: 20px; font-weight: 500; color: var(--oa-ink-primary); font-variant-numeric: tabular-nums; }
.oa-usage-chart-sub { font-size: 12px; color: var(--oa-ink-muted); }
.oa-usage-chart-breakdown { display: flex; align-items: center; gap: 16px; flex-wrap: wrap; font-size: 12px; color: var(--oa-ink-muted); font-variant-numeric: tabular-nums; }
.oa-usage-chart-svg { width: 100%; height: auto; display: block; }
.oa-usage-chart-svg text { fill: var(--oa-ink-muted); font-size: 12px; font-family: var(--_font); font-variant-numeric: tabular-nums; }
.oa-usage-chart-sr-list { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }
`

export const EFFUSE_TPS_CLIENT_RUNTIME_JS = `
(function() {
  var frozen = false;
  var es = null;
  var freezeBtn = document.getElementById("etps-freeze-btn");
  var liveStatus = document.getElementById("etps-live-status");

  function fmtTps(n) {
    var safe = (typeof n === "number" && isFinite(n) && n > 0) ? n : 0;
    if (safe >= 1000) return (safe / 1000).toFixed(1) + "k tok/s";
    return Math.round(safe) + " tok/s";
  }

  function patchKpis(snap) {
    if (!snap || !snap.totals) return;
    var t = snap.totals;
    var totalEl = document.querySelector('[data-kpi="total-tps"]');
    if (totalEl) {
      var p = totalEl.querySelector(".oa-inline-pair-primary");
      var m = totalEl.querySelector(".oa-inline-pair-muted");
      if (p) p.textContent = fmtTps(t.totalTps);
      if (m) m.textContent = "API " + fmtTps(t.apiTps);
    }
    var onlineEl = document.querySelector('[data-kpi="online-devices"]');
    if (onlineEl) {
      var op = onlineEl.querySelector(".oa-inline-pair-primary");
      if (op) op.textContent = t.devicesOnline + "/" + t.devicesTotal + " online";
    }
    var slotsEl = document.querySelector('[data-kpi="slots"]');
    if (slotsEl) {
      var sp = slotsEl.querySelector(".oa-inline-pair-primary");
      if (sp) sp.textContent = t.activeSlots + "/" + t.maxSlots + " slots";
    }
    var ttftEl = document.querySelector('[data-kpi="ttft"]');
    if (ttftEl) {
      var tp = ttftEl.querySelector(".oa-inline-pair-primary");
      if (tp) tp.textContent = (typeof t.medianTtftMs === "number") ? (t.medianTtftMs + " ms") : "\\u2014";
    }
    var headline = document.querySelector('[data-testid="effuse-tps-headline"]');
    if (headline && typeof snap.postureHeadline === "string") {
      headline.textContent = snap.postureHeadline;
    }
    if (liveStatus) {
      liveStatus.textContent = frozen ? "Paused" : ("Live " + new Date().toLocaleTimeString());
    }
  }

  function connectStream() {
    var payloadEl = document.getElementById("__EFFUSE_PAGE__");
    if (!payloadEl) return;
    var page = null;
    try { page = JSON.parse(payloadEl.textContent || "{}"); } catch (_) { return; }
    var streamUrl = page && page.props && page.props.streamUrl;
    if (!streamUrl || typeof EventSource !== "function") return;
    if (es) { try { es.close(); } catch (_) {} }
    es = new EventSource(streamUrl);
    es.addEventListener("snapshot", function(ev) {
      if (frozen) return;
      try {
        var snap = JSON.parse(ev.data);
        patchKpis(snap);
      } catch (_) {}
    });
    es.addEventListener("error", function() {
      if (liveStatus && !frozen) liveStatus.textContent = "Reconnecting";
    });
  }

  if (freezeBtn) {
    freezeBtn.addEventListener("click", function() {
      frozen = !frozen;
      freezeBtn.textContent = frozen ? "Resume" : "Freeze";
      if (liveStatus) liveStatus.textContent = frozen ? "Paused" : "Live";
    });
  }

  connectStream();
})();
`
