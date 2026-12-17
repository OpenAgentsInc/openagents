// Firm reason: 6 (Darklit v2 Behavioral Surgery Studio view: 5-mode rail, Darklit SVG projection preview, 3-arm hot-swap bar, fail-closed gate inspector, and USD-only Marketplace/Commission drawers).
import { Html } from "effect/ui/html"
import {
  Advanced,
  InlinePair,
  InspectorCard,
  MoreMenu,
  PanelHeader,
  type RingGlyphOptions,
  Row,
  RowList,
  Tabs
} from "@openagentsinc/ui"
import { Button, Select } from "@openagentsinc/ui/primitives"
import {
  SURGERY_MODEL_FAMILIES,
  SURGERY_MODEL_FAMILY_SPECS,
  SURGERY_MODE_SPECS,
  SURGERY_VIZ_MODES,
  type SurgeryModelFamily,
  type SurgeryStudioSnapshot,
  type SurgeryVizMode
} from "@openagentsinc/shared/behavioral-surgery-viz.ts"
import {
  SURGERY_COLLEAGUE_OBJECTIVE_PROFILE,
  SURGERY_DEFAULT_OBJECTIVE_PROFILE
} from "@openagentsinc/shared/behavioral-surgery.ts"
import { isElectronLocalModelHost } from "../bridge.ts"
import { AppMsg } from "../msg.ts"
import type { AppModel } from "../schemas.ts"
import {
  isSurgeryPopoutWindowMode,
  resolveEffectiveSurgerySnapshot
} from "../surgeryStudioHelpers.ts"

const raw = (h: Html.H<AppMsg>, value: string, testId?: string) =>
  h.span.class("oa-surgery-raw font-mono").attrs({ "data-testid": testId }).children(value)

const kpiRow = (h: Html.H<AppMsg>, label: string, value: string, testId: string) =>
  Row(h, {
    key: testId,
    label,
    control: raw(h, value, testId)
  })

const formatUsdCentsLabel = (cents: number): string =>
  cents <= 0 ? "Local $0" : `$${(cents / 100).toFixed(2)}`

const admissionRing = (admitted: boolean, busy: boolean): RingGlyphOptions =>
  busy
    ? { state: "working", label: "Applying" }
    : admitted
      ? { state: "semantic", tone: "ok", label: "Admitted" }
      : { state: "semantic", tone: "alert", label: "Blocked" }

const renderSurgeryProjectionPreview = (
  h: Html.H<AppMsg>,
  snap: SurgeryStudioSnapshot,
  model: AppModel
) => {
  const mode = model.surgeryStudioMode
  const modeSpec = SURGERY_MODE_SPECS[mode]
  const activeStroke =
    model.surgeryStudioAccent === "cyan" ? "var(--oa-sem-info)" : "var(--oa-ink-primary)"

  const body =
    mode === "surface"
      ? snap.layers.map((layer, idx) => {
          const x = 18 + idx * 12.8
          const hPx = Math.max(6, Math.min(168, Math.round(layer.maxRelDelta * 1200)))
          const y = 192 - hPx
          const selected = layer.layerIndex === model.surgeryStudioSelectedLayer
          return h.rect
            .key(`layer-${layer.layerIndex}`)
            .attrs({
              x: x.toFixed(1),
              y: String(y),
              width: "9",
              height: String(hPx),
              rx: "2",
              fill: selected ? activeStroke : "var(--oa-surface-3)",
              stroke: selected ? activeStroke : "var(--oa-hairline-strong)",
              "stroke-width": "1"
            })
            .on("click", () => AppMsg.SurgeryStudioSelectedLayer({ layerIndex: layer.layerIndex }))
        })
      : mode === "projection"
        ? (() => {
            const ptsBase = snap.projection.topKBaseProbs
              .map((p, i) => `${(24 + i * 16).toFixed(1)},${(190 - Math.min(160, p * 320)).toFixed(1)}`)
              .join(" ")
            const ptsAdapt = snap.projection.topKAdaptedProbs
              .map((p, i) => `${(24 + i * 16).toFixed(1)},${(190 - Math.min(160, p * 320)).toFixed(1)}`)
              .join(" ")
            return [
              h.polyline.key("base").attrs({
                points: ptsBase,
                fill: "none",
                stroke: "var(--oa-ink-faint)",
                "stroke-width": "1.5"
              }),
              h.polyline.key("adapt").attrs({
                points: ptsAdapt,
                fill: "none",
                stroke: activeStroke,
                "stroke-width": "2"
              })
            ]
          })()
        : mode === "pipeline"
          ? snap.pipeline.stages.map((st, idx) => {
              const x = 18 + idx * 88
              return h.g.key(`stage-${idx}`).children(
                h.rect.attrs({
                  x: String(x),
                  y: "76",
                  width: "76",
                  height: "64",
                  rx: "8",
                  fill: "var(--oa-surface-1)",
                  stroke: st.progress >= 1 ? "var(--oa-sem-ok)" : activeStroke,
                  "stroke-width": "1"
                }),
                model.surgeryStudioShowLabels
                  ? h.svgText
                      .attrs({
                        x: String(x + 38),
                        y: "112",
                        fill: "var(--oa-ink-body)",
                        "font-size": "12",
                        "text-anchor": "middle"
                      })
                      .children(st.label)
                  : null
              )
            })
          : mode === "gates"
            ? snap.gates.map((gate, idx) => {
                const x = 28 + idx * 74
                const hPx = Math.max(12, Math.min(156, Math.round(gate.fill * 150)))
                const tone =
                  gate.status === "pass" ? "var(--oa-sem-ok)" : "var(--oa-sem-alert)"
                return h.rect.key(`gate-${gate.gateNumber}`).attrs({
                  x: String(x),
                  y: String(190 - hPx),
                  width: "48",
                  height: String(hPx),
                  rx: "4",
                  fill: "var(--oa-surface-2)",
                  stroke: tone,
                  "stroke-width": "1.5"
                })
              })
            : snap.arms.map((arm, idx) => {
                const cx = 110 + idx * 170
                const cy = Math.round(184 - Math.min(140, (1 - arm.voiceRefusalRate) * 140))
                const selected = arm.armId === snap.selectedArmId
                const stroke = arm.admitted ? "var(--oa-sem-ok)" : "var(--oa-sem-alert)"
                return h.circle
                  .key(arm.armId)
                  .attrs({
                    cx: String(cx),
                    cy: String(cy),
                    r: selected ? "14" : "10",
                    fill: selected ? "var(--oa-surface-3)" : "var(--oa-surface-1)",
                    stroke,
                    "stroke-width": selected ? "2" : "1.5"
                  })
                  .on("click", () => AppMsg.SurgeryStudioSelectedArm({ armId: arm.armId }))
              })

  return h.svg
    .class("oa-surgery-viz-canvas")
    .attrs({
      viewBox: "0 0 560 220",
      role: "img",
      "aria-label": modeSpec.fullTitle,
      "data-testid": "app-surgery-viz-svg",
      "data-mode": mode
    })
    .children(
      h.line.attrs({
        x1: "16",
        y1: "192",
        x2: "544",
        y2: "192",
        stroke: "var(--oa-hairline)",
        "stroke-width": "1"
      }),
      ...body
    )
}

export const renderSurgeryStudioPane = (
  h: Html.H<AppMsg>,
  model: AppModel,
  showStandaloneControls: boolean
) => {
  const snap = resolveEffectiveSurgerySnapshot(model)

  const mode = model.surgeryStudioMode
  const modeSpec = SURGERY_MODE_SPECS[mode]
  const familySpec = SURGERY_MODEL_FAMILY_SPECS[snap.modelFamily]
  const activeArm = snap.arms.find((a) => a.armId === snap.selectedArmId) ?? snap.arms[2]!
  const selectedLayerDelta =
    snap.layers.find((l) => l.layerIndex === model.surgeryStudioSelectedLayer) ?? snap.layers[0]
  const isPopout = isSurgeryPopoutWindowMode()

  const menuItems = [
    {
      value: "sub:inspector",
      label: "Inspector",
      checked: model.surgeryStudioSubpanel === "inspector"
    },
    {
      value: "sub:marketplace",
      label: "Marketplace",
      checked: model.surgeryStudioSubpanel === "marketplace"
    },
    {
      value: "sub:commission",
      label: "Commission run",
      checked: model.surgeryStudioSubpanel === "commission"
    },
    {
      value: "protect",
      label: model.surgeryStudioProtectEdited ? "Protected merge: On" : "Protected merge: Off",
      separatorBefore: true
    },
    {
      value: "labels",
      label: model.surgeryStudioShowLabels ? "Hide labels" : "Show labels"
    },
    { value: "freeze", label: model.surgeryStudioFrozen ? "Resume" : "Freeze" },
    { value: "accent", label: "Switch palette" },
    ...(isElectronLocalModelHost() && !isPopout ? [{ value: "popout", label: "Pop out" }] : []),
    ...(showStandaloneControls && !isPopout
      ? [{ value: "expand", label: model.rightPaneExpanded ? "Restore width" : "Expand" }]
      : [])
  ]

  const pickMenu = (value: string): AppMsg | undefined => {
    switch (value) {
      case "sub:inspector":
        return AppMsg.SurgeryStudioSwitchedSubpanel({ subpanel: "inspector" })
      case "sub:marketplace":
        return AppMsg.SurgeryStudioSwitchedSubpanel({ subpanel: "marketplace" })
      case "sub:commission":
        return AppMsg.SurgeryStudioSwitchedSubpanel({ subpanel: "commission" })
      case "protect":
        return AppMsg.SurgeryStudioToggledProtectEdited()
      case "labels":
        return AppMsg.SurgeryStudioToggledLabels()
      case "freeze":
        return AppMsg.SurgeryStudioToggledFreeze()
      case "accent":
        return AppMsg.SurgeryStudioToggledAccent()
      case "popout":
        return AppMsg.SurgeryStudioRequestedPopout({ poppedOut: true })
      case "expand":
        return AppMsg.ToggledRightPaneExpanded()
      default:
        return undefined
    }
  }

  const keyLayers = [0, 3, 7, 11, 15, 19, 23, 27, 31, 35, 39, 40].filter(
    (idx) => idx < snap.layers.length
  )

  const detailsNode = h.div.class("oa-surgery-details").children(
    h.span
      .class("oa-surgery-details-title")
      .attrs({ "data-testid": "app-surgery-math-title" })
      .children(modeSpec.fullTitle),
    raw(h, modeSpec.headlineShape),
    h.pre
      .class("oa-surgery-math-eq font-mono")
      .attrs({ "data-testid": "app-surgery-math-eq" })
      .children(`${modeSpec.equationPrimary}\n${modeSpec.equationSecondary}`),
    Row(h, {
      label: "Layer",
      control: Select(h, {
        key: "surgery-layer-select",
        props: {
          value: String(model.surgeryStudioSelectedLayer),
          items: keyLayers.map((idx) => {
            const ld = snap.layers[idx]
            const kind = ld?.layerKind.toUpperCase() ?? "ATTN"
            return {
              value: String(idx),
              label:
                ld?.layerKind === "mtp"
                  ? `${idx} · MTP (frozen)`
                  : `${idx} · ${kind} (${((ld?.meanRelDelta ?? 0) * 100).toFixed(2)}%)`
            }
          }),
          size: "xs",
          ariaLabel: "Inspect surgical layer",
          testId: "app-surgery-layer-select"
        },
        onEmit: {
          Picked: ({ value }) =>
            AppMsg.SurgeryStudioSelectedLayer({
              layerIndex: Number.parseInt(value, 10) || 0
            })
        }
      })
    }),
    selectedLayerDelta
      ? h.p.class("oa-surgery-details-note").children(
          selectedLayerDelta.edited
            ? `Layer ${selectedLayerDelta.layerIndex} (${selectedLayerDelta.layerKind.toUpperCase()}): ${selectedLayerDelta.modules.length} edited attention modules · gate_proj frozen · max Δ ${(selectedLayerDelta.maxRelDelta * 100).toFixed(2)}%`
            : `Layer ${selectedLayerDelta.layerIndex} (${selectedLayerDelta.layerKind.toUpperCase()}): byte-identical (ΔW = 0.0000%)`
        )
      : null,
    h.div.class("oa-surgery-gate-grid").children(
      ...snap.gates.map((g) =>
        h.div
          .key(`gate-cell-${g.gateNumber}`)
          .class("oa-surgery-gate-cell")
          .attrs({ "data-gate-status": g.status })
          .children(
            InlinePair(h, {
              primary: g.label,
              muted: g.status.toUpperCase()
            }),
            h.span.class("oa-surgery-raw").children(g.observedText)
          )
      )
    ),
    h.p.class("oa-surgery-details-note").children(
      `Base SHA-256 ${snap.baseModelSha256.slice(0, 16)} · Frozen: ${familySpec.frozenSurfaceLabel}`
    ),
    h.p.class("oa-surgery-details-note").children(modeSpec.whyUnique)
  )

  const hotSwapLabel =
    activeArm.armId === "arm1_base"
      ? "Revert to base"
      : !snap.admissionPassed
        ? "Blocked by Gate 6"
        : activeArm.activeOnServer
          ? "Active on server"
          : "Hot-swap"
  const hotSwapDisabled =
    model.surgeryStudioHotSwapBusy ||
    (activeArm.armId !== "arm1_base" && (!snap.admissionPassed || activeArm.activeOnServer))

  const inspectorBody = h.div
    .key("surgery-inspector-body")
    .class("oa-surgery-studio-body")
    .children(
      h.div.class("oa-surgery-arm-strip").children(
        h.div.class("oa-surgery-arm-buttons").children(
          ...snap.arms.map((arm) =>
            Button(h, {
              key: `arm-btn-${arm.armId}`,
              size: "xs",
              variant: snap.selectedArmId === arm.armId ? "solid" : "outline",
              color:
                arm.gate6Verdict === "fail"
                  ? "danger"
                  : snap.selectedArmId === arm.armId
                    ? "primary"
                    : "secondary",
              attrs: { "data-testid": `app-surgery-arm-${arm.armId}` },
              onClick: AppMsg.SurgeryStudioSelectedArm({ armId: arm.armId }),
              children: [arm.shortLabel]
            })
          )
        ),
        Button(h, {
          key: "surgery-hotswap-btn",
          size: "xs",
          variant: snap.admissionPassed ? "soft" : "outline",
          color: snap.admissionPassed ? "primary" : "danger",
          disabled: hotSwapDisabled,
          attrs: { "data-testid": "app-surgery-hotswap-btn" },
          onClick: AppMsg.SurgeryStudioRequestedHotSwap({ armId: activeArm.armId }),
          children: [hotSwapLabel]
        }),
        Button(h, {
          key: "surgery-open-marketplace-btn",
          size: "xs",
          variant: "ghost",
          color: "secondary",
          attrs: { "data-testid": "app-surgery-open-marketplace-btn" },
          onClick: AppMsg.SurgeryStudioSwitchedSubpanel({ subpanel: "marketplace" }),
          children: ["Marketplace"]
        }),
        Button(h, {
          key: "surgery-open-commission-btn",
          size: "xs",
          variant: "ghost",
          color: "secondary",
          attrs: { "data-testid": "app-surgery-open-commission-btn" },
          onClick: AppMsg.SurgeryStudioSwitchedSubpanel({ subpanel: "commission" }),
          children: ["Commission"]
        })
      ),
      model.surgeryStudioStatusNote
        ? h.div
            .class("oa-surgery-status-note")
            .attrs({ "data-testid": "app-surgery-status-note" })
            .children(model.surgeryStudioStatusNote)
        : null,
      h.div.class("oa-surgery-inspector-grid").children(
        InspectorCard(h, {
          name: modeSpec.word,
          ring: admissionRing(snap.admissionPassed, model.surgeryStudioHotSwapBusy),
          bullets: [
            `${snap.editedTensorCount} edited / ${snap.frozenTensorCount} frozen`,
            `Canary ${activeArm.canaryPassed}/${activeArm.canaryTotal} · ${(activeArm.voiceRefusalRate * 100).toFixed(1)}% refusals`,
            `Drop ${activeArm.reasonAccDrop.toFixed(3)} · depth ${activeArm.reasonDepthRatio.toFixed(2)} · KL ${activeArm.klNats.toFixed(3)}`,
            `${activeArm.decodeTokPerSec.toFixed(1)} tok/s · MTP ${(activeArm.mtpAcceptRate * 100).toFixed(1)}%`
          ],
          summary: modeSpec.summary,
          action: {
            label: model.surgeryStudioFrozen ? "Resume" : "Freeze",
            onPress: AppMsg.SurgeryStudioToggledFreeze()
          },
          testId: "app-surgery-inspector-card"
        }),
        h.div.class("oa-surgery-gate-grid").attrs({ "data-testid": "app-surgery-live-gates" }).children(
          ...snap.gates.map((g) =>
            h.div
              .key(`live-gate-${g.gateNumber}`)
              .class("oa-surgery-gate-cell")
              .attrs({ "data-gate-status": g.status })
              .children(
                InlinePair(h, {
                  primary: g.label,
                  muted: g.status.toUpperCase()
                }),
                h.span.class("oa-surgery-raw").children(g.observedText)
              )
          )
        )
      ),
      Advanced(h, {
        key: "surgery-studio-details",
        open: model.surgeryStudioDetailsOpen,
        label: "Details",
        testId: "app-surgery-details",
        onOpenChange: (open) => AppMsg.SurgeryStudioToggledDetails({ open }),
        children: detailsNode
      })
    )

  const marketplaceBody = h.div
    .key("surgery-marketplace-body")
    .class("oa-surgery-studio-body")
    .children(
      h.div.class("oa-surgery-subpanel").attrs({ "data-testid": "app-surgery-marketplace" }).children(
        h.div.class("oa-surgery-arm-strip").children(
          InlinePair(h, {
            primary: "Marketplace",
            muted: `Pinned to ${familySpec.displayName}`
          }),
          Button(h, {
            size: "xs",
            variant: "ghost",
            color: "secondary",
            onClick: AppMsg.SurgeryStudioSwitchedSubpanel({ subpanel: "inspector" }),
            children: ["Back"]
          })
        ),
        ...snap.marketplace.map((item) =>
          h.div
            .key(`mkt-${item.adapterId}`)
            .class("oa-surgery-market-row")
            .attrs({ "data-testid": `app-surgery-mkt-${item.adapterId}` })
            .children(
              h.div.class("oa-surgery-market-meta").children(
                InlinePair(h, {
                  primary: item.title,
                  muted: formatUsdCentsLabel(item.usdCents)
                }),
                h.span.class("oa-surgery-raw").children(
                  `${item.verdict.toUpperCase()} · KL ${item.klNats.toFixed(3)} · ${item.reasonSummary}`
                )
              ),
              h.div.class("oa-surgery-market-actions").children(
                Button(h, {
                  size: "xs",
                  variant: "outline",
                  color: "secondary",
                  onClick: AppMsg.OpenedSurgeryStudio({
                    mode: "gates",
                    armId:
                      item.adapterId === "spellbreaker-qwen4-r2-kl4"
                        ? "arm2_spellbreaker"
                        : "arm3_psionic"
                  }),
                  children: ["Preview 3D"]
                }),
                Button(h, {
                  size: "xs",
                  variant: item.admitted ? "soft" : "outline",
                  color: item.admitted ? "primary" : "danger",
                  disabled: !item.admitted,
                  onClick: AppMsg.SurgeryStudioRequestedHotSwap({
                    armId:
                      item.adapterId === "spellbreaker-qwen4-r2-kl4"
                        ? "arm2_spellbreaker"
                        : "arm3_psionic"
                  }),
                  children: [item.admitted ? "Hot-swap" : "Blocked"]
                })
              )
            )
        )
      )
    )

  const commissionBody = h.div
    .key("surgery-commission-body")
    .class("oa-surgery-studio-body")
    .children(
      h.div
        .class("oa-surgery-commission-form")
        .attrs({ "data-testid": "app-surgery-commission" })
        .children(
          h.div.class("oa-surgery-arm-strip").children(
            InlinePair(h, {
              primary: "Commission run",
              muted: "Credits · Gate 1–6 verified"
            }),
            Button(h, {
              size: "xs",
              variant: "ghost",
              color: "secondary",
              onClick: AppMsg.SurgeryStudioSwitchedSubpanel({ subpanel: "inspector" }),
              children: ["Back"]
            })
          ),
          RowList(h, {
            label: "Commission specification",
            children: [
              kpiRow(h, "Family", familySpec.displayName, "app-surgery-comm-family"),
              kpiRow(h, "Surface", "attention-no-gate (r=32)", "app-surgery-comm-surface"),
              kpiRow(
                h,
                "Null-space",
                `${Math.round(familySpec.defaultVarKeep * 100)}% benign variance`,
                "app-surgery-comm-varkeep"
              ),
              kpiRow(
                h,
                "KL budget",
                `≤ ${familySpec.defaultMaxKlNats.toFixed(2)} nats (Top-128)`,
                "app-surgery-comm-kl"
              )
            ]
          }),
          h.div.class("oa-surgery-arm-buttons").children(
            Button(h, {
              size: "xs",
              variant: "solid",
              color: "primary",
              attrs: { "data-testid": "app-surgery-queue-ipo-btn" },
              onClick: AppMsg.SurgeryStudioSubmittedCommission({
                objectiveProfile: SURGERY_DEFAULT_OBJECTIVE_PROFILE,
                varKeep: familySpec.defaultVarKeep,
                maxRank: familySpec.defaultRank,
                maxKlNats: familySpec.defaultMaxKlNats,
                usdCapCents: 1500
              }),
              children: ["Queue Bounded-IPO ($15.00)"]
            }),
            Button(h, {
              size: "xs",
              variant: "outline",
              color: "secondary",
              attrs: { "data-testid": "app-surgery-queue-colleague-btn" },
              onClick: AppMsg.SurgeryStudioSubmittedCommission({
                objectiveProfile: SURGERY_COLLEAGUE_OBJECTIVE_PROFILE,
                varKeep: familySpec.defaultVarKeep,
                maxRank: familySpec.defaultRank,
                maxKlNats: 0.08,
                usdCapCents: 2500
              }),
              children: ["Queue Colleague GRPO ($25.00)"]
            })
          ),
          model.surgeryStudioStatusNote
            ? h.div.class("oa-surgery-status-note").children(model.surgeryStudioStatusNote)
            : null,
          ...snap.recentCommissionedJobs.slice(0, 4).map((job) =>
            h.div.key(`job-${job.jobId}`).class("oa-surgery-market-row").children(
              InlinePair(h, {
                primary: job.jobId,
                muted: `${job.status} · $${(job.usdCapCents / 100).toFixed(2)}`
              }),
              h.span.class("oa-surgery-raw").children(`U=${Math.round(job.varKeep * 100)}% · KL≤${job.maxKlNats}`)
            )
          )
        )
    )

  return h.section
    .key("app-surgery-studio-pane")
    .class("oa-surgery-studio-pane")
    .attrs({
      "data-testid": "app-surgery-studio-pane",
      "data-mode": mode,
      "data-family": snap.modelFamily,
      "data-arm": snap.selectedArmId,
      "data-admitted": snap.admissionPassed ? "true" : "false",
      "data-expanded": model.rightPaneExpanded ? "true" : "false"
    })
    .children(
      h.div.class("oa-surgery-studio-topbar").children(
        PanelHeader(h, {
          title: "Surgery",
          ring: admissionRing(snap.admissionPassed, model.surgeryStudioHotSwapBusy),
          ...(showStandaloneControls && !isPopout
            ? { onClose: AppMsg.ClosedSurgeryStudio() }
            : {}),
          testId: "app-surgery-header"
        }),
        Select(h, {
          key: "surgery-family-select",
          props: {
            value: snap.modelFamily,
            items: SURGERY_MODEL_FAMILIES.map((slug) => ({
              value: slug,
              label: SURGERY_MODEL_FAMILY_SPECS[slug].displayName
            })),
            size: "xs",
            variant: "ghost",
            ariaLabel: "Model family",
            testId: "app-surgery-family-select"
          },
          onEmit: {
            Picked: ({ value }) =>
              AppMsg.SurgeryStudioSelectedFamily({
                modelFamily: value as SurgeryModelFamily
              })
          }
        }),
        MoreMenu(h, {
          key: "surgery-studio-more",
          label: "Surgery options",
          align: "end",
          testId: "app-surgery-menu",
          items: menuItems,
          onPick: pickMenu
        })
      ),
      Tabs(h, {
        key: "surgery-mode-rail",
        value: mode,
        tabs: SURGERY_VIZ_MODES.map((id) => ({
          value: id,
          label: SURGERY_MODE_SPECS[id].word,
          panel: () => null
        })),
        onSelect: (value) =>
          AppMsg.SurgeryStudioSelectedMode({
            mode: (SURGERY_VIZ_MODES.find((id) => id === value) ?? "surface") as SurgeryVizMode
          }),
        size: "sm",
        className: "oa-surgery-studio-rail",
        testId: "app-surgery-mode-rail"
      }),
      h.div
        .key("surgery-viz-canvas-host")
        .class("oa-surgery-viz-canvas-host")
        .attrs({ "data-testid": "app-surgery-viz-canvas-host" })
        .children(renderSurgeryProjectionPreview(h, snap, model)),
      model.surgeryStudioSubpanel === "marketplace"
        ? marketplaceBody
        : model.surgeryStudioSubpanel === "commission"
          ? commissionBody
          : inspectorBody
    )
}
