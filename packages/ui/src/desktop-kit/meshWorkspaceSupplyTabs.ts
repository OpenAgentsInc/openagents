import type { Html } from "effect/ui/html"
import { ExecutionRail, type RailStep } from "../ExecutionRail.ts"
import {
  Button,
  ButtonLink,
  InlinePair,
  RingGlyph,
  Row,
  SegmentedControl,
  Switch
} from "../primitives/index.ts"
import { SplineGraph, SplineGraphInspector } from "../SplineGraph.ts"
import { SettingsSection } from "../workbench/SettingsSection.ts"
import {
  clampBullets,
  emptyRow,
  formatMeshUsd,
  joinSummaryAge,
  pairingCodeBanner,
  type MeshNetworkSubView,
  type MeshPublicOverview,
  type MeshWorkspaceViewOptions
} from "./meshWorkspaceTypes.ts"

export const renderUnauthenticatedOverview = <Msg>(
  h: Html.H<Msg>,
  options: MeshWorkspaceViewOptions<Msg>
) => {
  const overview: MeshPublicOverview = options.overview ?? {
    onlineNodes: options.onlineNodes,
    seededModels: 0,
    supportedModels: []
  }

  const loginCta =
    options.onLogin !== undefined
      ? Button(h, {
          size: "sm",
          variant: "solid",
          color: "primary",
          onClick: options.onLogin,
          attrs: { "data-testid": "mesh-login-cta" },
          children: "Log in"
        })
      : ButtonLink(h, {
          href: options.loginHref ?? "/login?next=/mesh",
          size: "sm",
          variant: "solid",
          color: "primary",
          attrs: { "data-testid": "mesh-login-cta" },
          children: "Log in"
        })

  return h.div
    .attrs({ "data-testid": "mesh-unauthenticated-overview" })
    .style({
      maxWidth: "640px",
      width: "100%",
      margin: "0 auto",
      padding: "32px 24px 64px",
      display: "flex",
      flexDirection: "column",
      gap: "28px"
    })
    .children(
      h.div
        .style({
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "16px",
          flexWrap: "wrap",
          paddingBottom: "20px",
          borderBottom: "1px solid var(--oa-hairline, rgba(255,255,255,0.08))"
        })
        .children(
          h.div
            .style({ display: "flex", alignItems: "center", gap: "12px", minWidth: "0" })
            .children(
              RingGlyph(h, {
                state: overview.onlineNodes > 0 ? "semantic" : "idle",
                tone: "ok",
                size: 14,
                label: `${overview.onlineNodes} nodes online`
              }),
              InlinePair(h, {
                primary: "Model Mesh",
                muted: `${overview.onlineNodes} nodes online`,
                separator: "·",
                size: "body"
              })
            ),
          loginCta
        ),
      h.div
        .attrs({ "data-testid": "mesh-public-kpi-strip" })
        .style({
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))",
          gap: "12px"
        })
        .children(
          ...[
            { label: "Nodes", value: String(overview.onlineNodes), sub: "Online now" },
            { label: "Swarm", value: `${overview.seededModels} models`, sub: "Verified weights" },
            {
              label: "Catalog",
              value: `${overview.supportedModels.length} models`,
              sub: "Private inference"
            }
          ].map((tile) =>
            h.div
              .key(tile.label)
              .style({
                background: "var(--oa-surface-1, #0e0e11)",
                border: "1px solid var(--oa-hairline, rgba(255,255,255,0.08))",
                borderRadius: "12px",
                padding: "14px 16px",
                display: "flex",
                flexDirection: "column",
                gap: "4px"
              })
              .children(
                h.span
                  .style({ fontSize: "12px", color: "var(--oa-ink-muted, #78787e)" })
                  .children(tile.label),
                h.span
                  .style({
                    fontSize: "20px",
                    fontWeight: "500",
                    fontVariantNumeric: "tabular-nums",
                    color: "var(--oa-ink-primary, #f5f5f7)"
                  })
                  .children(tile.value),
                h.span
                  .style({ fontSize: "12px", color: "var(--oa-ink-muted, #78787e)" })
                  .children(tile.sub)
              )
          )
        ),
      SettingsSection(h, {
        title: "Available models",
        rows: overview.supportedModels.map((item) =>
          Row(h, {
            key: item.id,
            size: "settings",
            ring: { state: "semantic", tone: "ok", size: 10, decorative: true },
            pair: {
              primary: item.name,
              muted: item.detail,
              separator: "·"
            },
            ...(item.hint !== undefined
              ? { hint: { id: `hint-overview-${item.id}`, sentence: item.hint } }
              : {})
          })
        ),
        after:
          overview.supportedModels.length === 0
            ? [emptyRow(h, "mesh-overview-models-empty", "No models listed")]
            : undefined
      })
    )
}

export const renderEarnView = <Msg>(
  h: Html.H<Msg>,
  options: MeshWorkspaceViewOptions<Msg>
) => {
  const earn = options.earn
  if (earn === undefined) {
    return h.div
      .style({ maxWidth: "640px", width: "100%", margin: "0 auto", padding: "32px 24px" })
      .children(emptyRow(h, "mesh-earn-empty", "No earn state"))
  }

  const activeClasses = earn.classes.filter((c) => c.enabled).length
  const items: ReadonlyArray<RailStep<Msg>> = earn.activity.map((tick) => ({
    id: tick.id,
    title: tick.title,
    state: tick.state,
    summary: joinSummaryAge(tick.summary, tick.age),
    expanded: tick.receipt !== undefined ? earn.expandedActivityId === tick.id : undefined,
    details:
      tick.receipt !== undefined
        ? h.div
            .style({
              fontFamily: "var(--font-mono, ui-monospace, monospace)",
              fontSize: "12px",
              color: "var(--oa-ink-muted, #78787e)",
              padding: "6px 0"
            })
            .children(tick.receipt)
        : undefined
  }))

  return h.div
    .attrs({ "data-testid": "mesh-tab-earn" })
    .style({
      maxWidth: "640px",
      width: "100%",
      margin: "0 auto",
      padding: "32px 24px 64px",
      display: "flex",
      flexDirection: "column",
      gap: "28px"
    })
    .children(
      h.div
        .style({
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "16px",
          flexWrap: "wrap",
          paddingBottom: "20px",
          borderBottom: "1px solid var(--oa-hairline, rgba(255,255,255,0.08))"
        })
        .children(
          h.div
            .style({ display: "flex", alignItems: "center", gap: "12px", minWidth: "0" })
            .children(
              RingGlyph(h, {
                state: earn.earning ? "working" : "idle",
                size: 14,
                label: earn.earning ? "Earning" : "Paused"
              }),
              InlinePair(h, {
                primary: earn.earning ? "Earning" : "Paused",
                muted: earn.modeSummary ?? `Owner-first, ${activeClasses} classes`,
                separator: "·",
                size: "body"
              })
            ),
          h.div.style({ display: "flex", alignItems: "center", gap: "8px" }).children(
            earn.claimableCents > 0
              ? Button(h, {
                  size: "sm",
                  variant: "outline",
                  color: "secondary",
                  loading: earn.claiming === true,
                  onClick: earn.onClaimRewards,
                  attrs: { "data-testid": "mesh-earn-claim" },
                  children: `Claim ${formatMeshUsd(earn.claimableCents)}`
                })
              : null,
            Button(h, {
              size: "sm",
              variant: "solid",
              color: "primary",
              loading: earn.togglingEarning === true,
              onClick: earn.onToggleEarning,
              attrs: { "data-testid": "mesh-earn-toggle" },
              children: earn.earning ? "Pause" : "Start earning"
            })
          )
        ),
      h.div
        .attrs({ "data-testid": "mesh-earn-kpi-strip" })
        .style({
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))",
          gap: "12px"
        })
        .children(
          ...[
            { label: "Today", value: formatMeshUsd(earn.todayCents), sub: earn.tierLabel },
            { label: "Level", value: `Lv ${earn.overallLevel}`, sub: `${earn.totalXp} XP` },
            {
              label: "Swarm",
              value: `${earn.seedingModelsCount} models`,
              sub: `${earn.onlineNodes} online`
            }
          ].map((tile) =>
            h.div
              .key(tile.label)
              .style({
                background: "var(--oa-surface-1, #0e0e11)",
                border: "1px solid var(--oa-hairline, rgba(255,255,255,0.08))",
                borderRadius: "12px",
                padding: "14px 16px",
                display: "flex",
                flexDirection: "column",
                gap: "4px"
              })
              .children(
                h.span
                  .style({ fontSize: "12px", color: "var(--oa-ink-muted, #78787e)" })
                  .children(tile.label),
                h.span
                  .style({
                    fontSize: "20px",
                    fontWeight: "500",
                    fontVariantNumeric: "tabular-nums",
                    color: "var(--oa-ink-primary, #f5f5f7)"
                  })
                  .children(tile.value),
                h.span
                  .style({ fontSize: "12px", color: "var(--oa-ink-muted, #78787e)" })
                  .children(tile.sub)
              )
          )
        ),
      SettingsSection(h, {
        title: "Workloads",
        rows: earn.classes.map((item) =>
          Row(h, {
            key: item.id,
            size: "settings",
            ring: {
              state: item.enabled && earn.earning ? "semantic" : "idle",
              tone: "ok",
              size: 10,
              decorative: true
            },
            pair: {
              primary: item.label,
              muted: `Lv ${item.level}, ${item.metric}`,
              separator: "·"
            },
            hint: { id: `hint-mesh-earn-${item.id}`, sentence: item.hint },
            control: Switch(h, {
              checked: item.enabled,
              disabled: item.disabled,
              ariaLabel: item.label,
              testId: `mesh-earn-class-${item.id}`,
              onCheckedChange: (checked) => earn.onToggleClass?.(item.id, checked)
            })
          })
        ),
        after:
          earn.classes.length === 0
            ? [emptyRow(h, "mesh-earn-workloads-empty", "No workloads")]
            : undefined
      }),
      SettingsSection(h, {
        title: "Activity",
        rows: [],
        after:
          items.length > 0
            ? [
                ExecutionRail(h, {
                  items,
                  label: "Recent payouts",
                  testId: "mesh-earn-activity-rail",
                  onToggle: earn.onToggleActivity ? (id) => earn.onToggleActivity!(id) : undefined
                })
              ]
            : [emptyRow(h, "mesh-earn-activity-empty", "No activity yet")]
      })
    )
}

export const renderNetworkView = <Msg>(
  h: Html.H<Msg>,
  options: MeshWorkspaceViewOptions<Msg>
) => {
  const network = options.network
  if (network === undefined) {
    return h.div
      .style({ maxWidth: "640px", width: "100%", margin: "0 auto", padding: "32px 24px" })
      .children(emptyRow(h, "mesh-network-empty", "No network data"))
  }

  const selectedId = network.graphState.selectedId
  const selectedMeta = selectedId !== null ? network.nodeMeta[selectedId] : undefined

  return h.div
    .attrs({ "data-testid": "mesh-tab-network" })
    .style({
      width: "100%",
      height: "100%",
      display: "flex",
      flexDirection: "column"
    })
    .children(
      h.div
        .style({
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: "12px",
          padding: "14px 24px",
          borderBottom: "1px solid var(--oa-hairline-subtle, rgba(255,255,255,0.05))"
        })
        .children(
          SegmentedControl(h, {
            key: "mesh-network-subview",
            value: network.subView,
            size: "sm",
            ariaLabel: "Network view",
            testId: "mesh-network-subview",
            options: [
              { value: "graph", label: "Graph" },
              { value: "swarm", label: "Swarm" },
              { value: "fleets", label: "Fleets" }
            ],
            onChange: (value) => network.onSubViewChange?.(value as MeshNetworkSubView)
          }),
          InlinePair(h, {
            primary: network.summaryPrimary,
            muted: network.summaryMuted,
            separator: "·"
          })
        ),
      network.subView === "graph"
        ? network.nodes.length === 0
          ? h.div
              .style({
                maxWidth: "640px",
                width: "100%",
                margin: "0 auto",
                padding: "32px 24px 64px",
                display: "flex",
                flexDirection: "column",
                gap: "20px"
              })
              .children(
                emptyRow(
                  h,
                  "mesh-network-graph-empty",
                  "No paired workstations",
                  "Pair Desktop to join",
                  Button(h, {
                    size: "sm",
                    variant: "solid",
                    color: "primary",
                    loading: network.pairing === true,
                    onClick: network.onPairDevice,
                    attrs: { "data-testid": "mesh-pair-device-cta" },
                    children: "Pair device"
                  })
                ),
                network.pairingCode
                  ? pairingCodeBanner(h, network.pairingCode, network.onDismissPairingCode)
                  : null
              )
          : h.div
              .style({
                flex: "1",
                minHeight: "480px",
                padding: "16px 24px",
                display: "flex",
                flexDirection: "column",
                gap: "12px"
              })
              .children(
                network.pairingCode
                  ? h.div
                      .style({ maxWidth: "640px", width: "100%", margin: "0 auto" })
                      .children(
                        pairingCodeBanner(h, network.pairingCode, network.onDismissPairingCode)
                      )
                  : null,
                h.div.style({ flex: "1", minHeight: "420px", display: "flex" }).children(
                  SplineGraph(h, {
                    label: "Model Mesh",
                    nodes: network.nodes,
                    edges: network.edges,
                    rootId: network.rootId ?? network.nodes[0]?.id ?? null,
                    layout: "radial",
                    running: network.running ?? options.earning,
                    state: network.graphState,
                    onState: network.onGraphStateChange,
                    inspector:
                      selectedId !== null && selectedMeta !== undefined
                        ? SplineGraphInspector(h, {
                            key: `inspect-${selectedId}`,
                            card: {
                              name: selectedMeta.name,
                              ring: {
                                state:
                                  selectedMeta.ringState ??
                                  (selectedId === network.rootId ? "person" : "semantic"),
                                tone: selectedMeta.ringTone ?? "ok",
                                size: 12
                              },
                              bullets: clampBullets(selectedMeta.bullets),
                              summary: selectedMeta.summary,
                              ...(selectedMeta.actionLabel !== undefined
                                ? {
                                    action: {
                                      label: selectedMeta.actionLabel,
                                      onPress: network.onNodeAction?.(selectedId)
                                    }
                                  }
                                : {})
                            },
                            details: selectedMeta.details,
                            detailsOpen: network.graphDetailsOpen,
                            onDetailsOpen: network.onGraphDetailsOpenChange
                          })
                        : undefined
                  })
                )
              )
        : network.subView === "swarm"
          ? h.div
              .style({
                maxWidth: "640px",
                width: "100%",
                margin: "0 auto",
                padding: "28px 24px 64px",
                display: "flex",
                flexDirection: "column",
                gap: "24px"
              })
              .children(
                network.swarmCanSeed === false
                  ? h.div
                      .attrs({ "data-testid": "mesh-swarm-desktop-cta" })
                      .style({
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: "16px",
                        flexWrap: "wrap",
                        paddingBottom: "16px",
                        borderBottom: "1px solid var(--oa-hairline, rgba(255,255,255,0.08))"
                      })
                      .children(
                        InlinePair(h, {
                          primary: "Desktop seeder",
                          muted: "Install Desktop to seed",
                          separator: "·",
                          size: "body"
                        }),
                        network.onInstallDesktop !== undefined
                          ? Button(h, {
                              size: "sm",
                              variant: "solid",
                              color: "primary",
                              onClick: network.onInstallDesktop,
                              attrs: { "data-testid": "mesh-install-desktop-btn" },
                              children: "Install Desktop"
                            })
                          : ButtonLink(h, {
                              href: network.installDesktopHref ?? "/download",
                              size: "sm",
                              variant: "solid",
                              color: "primary",
                              attrs: { "data-testid": "mesh-install-desktop-link" },
                              children: "Install Desktop"
                            })
                      )
                  : null,
                SettingsSection(h, {
                  title: "Pinned models",
                  rows: network.swarm.map((item) =>
                    Row(h, {
                      key: item.id,
                      size: "settings",
                      ring: {
                        state: item.seeding ? "semantic" : "idle",
                        tone: "ok",
                        size: 10,
                        decorative: true
                      },
                      pair: {
                        primary: item.name,
                        muted: `${item.size}, ${item.seeders} seeders`,
                        separator: "·"
                      },
                      control:
                        network.swarmCanSeed === false
                          ? undefined
                          : Button(h, {
                              size: "xs",
                              variant: "ghost",
                              color: "secondary",
                              loading: item.busy === true,
                              attrs: { "data-testid": `mesh-swarm-seed-${item.id}` },
                              onClick: network.onToggleSwarmSeed
                                ? () => network.onToggleSwarmSeed!(item.id)
                                : undefined,
                              children: item.seeding ? "Seeding" : "Seed"
                            })
                    })
                  ),
                  after:
                    network.swarm.length === 0
                      ? [emptyRow(h, "mesh-network-swarm-empty", "No swarm models")]
                      : undefined
                })
              )
          : h.div
              .style({
                maxWidth: "640px",
                width: "100%",
                margin: "0 auto",
                padding: "28px 24px 64px",
                display: "flex",
                flexDirection: "column",
                gap: "24px"
              })
              .children(
                network.fleetDevices.length === 0
                  ? emptyRow(
                      h,
                      "mesh-network-fleets-empty",
                      "No paired workstations",
                      "Pair Desktop to sync",
                      Button(h, {
                        size: "sm",
                        variant: "solid",
                        color: "primary",
                        loading: network.pairing === true,
                        onClick: network.onPairDevice,
                        attrs: { "data-testid": "mesh-fleets-pair-cta" },
                        children: "Pair device"
                      })
                    )
                  : h.div
                      .style({
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: "16px",
                        flexWrap: "wrap",
                        paddingBottom: "16px",
                        borderBottom: "1px solid var(--oa-hairline, rgba(255,255,255,0.08))"
                      })
                      .children(
                        InlinePair(h, {
                          primary: network.fleetTitle ?? "Private fleet",
                          muted:
                            network.fleetStatusMuted ??
                            (network.fleetSynced
                              ? "Up to date"
                              : `${network.fleetDevices.length} online`),
                          separator: "·",
                          size: "body"
                        }),
                        h.div.style({ display: "flex", alignItems: "center", gap: "8px" }).children(
                          network.onPairDevice !== undefined
                            ? Button(h, {
                                size: "sm",
                                variant: "ghost",
                                color: "secondary",
                                loading: network.pairing === true,
                                onClick: network.onPairDevice,
                                attrs: { "data-testid": "mesh-fleets-pair-secondary" },
                                children: "Pair device"
                              })
                            : null,
                          Button(h, {
                            size: "sm",
                            variant: "solid",
                            color: "primary",
                            loading: network.syncingFleet === true,
                            onClick: network.onSyncFleet,
                            attrs: { "data-testid": "mesh-fleet-sync-cta" },
                            children: network.fleetSynced ? "Verified" : "Sync delta"
                          })
                        )
                      ),
                network.pairingCode
                  ? pairingCodeBanner(h, network.pairingCode, network.onDismissPairingCode)
                  : null,
                network.fleetDevices.length > 0
                  ? SettingsSection(h, {
                      title: "Private fleet",
                      rows: network.fleetDevices.map((device) =>
                        Row(h, {
                          key: device.id,
                          size: "settings",
                          ring: {
                            state: device.state ?? "semantic",
                            tone: device.tone ?? "ok",
                            size: 10,
                            decorative: true
                          },
                          pair: {
                            primary: device.name,
                            muted: device.detail,
                            separator: "·"
                          },
                          ...(device.hint !== undefined
                            ? { hint: { id: `hint-fleet-${device.id}`, sentence: device.hint } }
                            : {})
                        })
                      )
                    })
                  : null
              )
    )
}
