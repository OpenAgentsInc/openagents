import { Schema } from "effect"
import type { Html } from "effect/ui/html"
import {
  CANONICAL_ZEALOT_TRAINING_RUN,
  type ZealotCheckpointReceipt,
  type ZealotTrainingRunSnapshot
} from "@openagentsinc/shared/zealot-training-run.ts"
import { Button } from "../Button.ts"
import {
  DATAFLOW_GRAPH_INITIAL_STATE,
  DATAFLOW_GRAPH_SCHEMA_VERSION,
  DataflowGraph,
  DataflowGraphInspector,
  DataflowGraphState,
  dataflowInspectorRing,
  type DataflowGraphSpec,
  type DataflowUnit
} from "../DataflowGraph.ts"
import { InlinePair } from "../InlinePair.ts"
import { InspectorCard, type InspectorCardOptions } from "../InspectorCard.ts"
import { RingGlyph, type RingGlyphOptions } from "../RingGlyph.ts"
import { Row, RowList } from "../Row.ts"
import { Slider } from "../Slider.ts"
import type { UiSlot } from "../types.ts"
import { WordSwitcher } from "../WordSwitcher.ts"

const toInspectorBullets = (
  items: ReadonlyArray<string>
): InspectorCardOptions<never>["bullets"] => {
  const b0 = items[0]
  const b1 = items[1]
  const b2 = items[2]
  const b3 = items[3]
  if (b0 !== undefined && b1 !== undefined && b2 !== undefined && b3 !== undefined) {
    return [b0, b1, b2, b3]
  }
  if (b0 !== undefined && b1 !== undefined && b2 !== undefined) return [b0, b1, b2]
  if (b0 !== undefined && b1 !== undefined) return [b0, b1]
  if (b0 !== undefined) return [b0]
  return []
}

export const ZealotTrainingExplorerView = Schema.Literals(["dataflow", "curves", "receipts"])
export type ZealotTrainingExplorerView = typeof ZealotTrainingExplorerView.Type

export const ZealotTrainingCurveScope = Schema.Literals(["stage2", "stage1", "combined"])
export type ZealotTrainingCurveScope = typeof ZealotTrainingCurveScope.Type

export const ZealotTrainingExplorerState = Schema.Struct({
  view: ZealotTrainingExplorerView,
  dataflow: DataflowGraphState,
  curveScope: ZealotTrainingCurveScope,
  stepIndex: Schema.Number,
  selectedCheckpointId: Schema.String,
  receiptAdvancedOpen: Schema.Boolean
})
export type ZealotTrainingExplorerState = typeof ZealotTrainingExplorerState.Type

export const ZEALOT_TRAINING_EXPLORER_INITIAL_STATE: ZealotTrainingExplorerState = {
  view: "dataflow",
  dataflow: DATAFLOW_GRAPH_INITIAL_STATE,
  curveScope: "stage2",
  stepIndex: 20,
  selectedCheckpointId: "stage2-latest",
  receiptAdvancedOpen: false
}

export interface ZealotTrainingExplorerOptions<Msg> {
  readonly state: ZealotTrainingExplorerState
  readonly onState: (next: ZealotTrainingExplorerState) => Msg
  readonly run?: ZealotTrainingRunSnapshot | undefined
  readonly testId?: string | undefined
  /** Harness-only Tear planted-bug hook; never set in production callers. */
  readonly _tearFakeUnrunLight?: boolean | undefined
}

export const projectZealotTrainingToDataflowGraph = (
  run: ZealotTrainingRunSnapshot,
  opts?: { readonly fakeUnrunLight?: boolean | undefined }
): DataflowGraphSpec => {
  const trunkFrozen = run.status === "trunk_frozen"
  const stage2LatestCp = run.checkpoints.find((c) => c.id === "stage2-latest")
  const stage2Sha =
    stage2LatestCp?.sha256 ?? "ce09f644045fe51a581db85d38625cc97aa7d9aca5e7b1abb5e3719c7e3016fe"
  const fakeLight = opts?.fakeUnrunLight === true

  return {
    schemaVersion: DATAFLOW_GRAPH_SCHEMA_VERSION,
    id: "zealot-midtrain-pipeline",
    title: "Zealot training pipeline",
    units: [
      {
        id: "corpus-1k",
        label: "Stage-1 1K",
        subtitle: "100B · 0 leaks",
        kind: "source",
        ring: "ok",
        column: 0,
        outputs: [{ id: "zbin1k", name: "1K ZBIN", type: "tokens" }]
      },
      {
        id: "corpus-4k",
        label: "4K Harness Mix",
        subtitle: "15B · 84.5k docs",
        kind: "source",
        ring: trunkFrozen ? "ok" : "working",
        column: 0,
        outputs: [{ id: "zbin4k", name: "4K ZBIN", type: "tokens" }]
      },
      {
        id: "bep52-earn",
        label: "Earn Swarm",
        subtitle: "W4 · BEP-52",
        kind: "source",
        ring: "info",
        column: 0,
        inputs: [{ id: "seed", name: "Seed", type: "manifest" }],
        outputs: [{ id: "rollout", name: "Shards", type: "rollout" }]
      },
      {
        id: "stage1-pretrain",
        label: "Stage-1 100B",
        subtitle: "47,684/47,684",
        kind: "process",
        ring: "ok",
        column: 1,
        inputs: [{ id: "in1k", name: "1K ZBIN", type: "tokens" }],
        outputs: [
          { id: "branch40k", name: "step-40k", type: "ckpt" },
          { id: "done47k", name: "0.099 BPC", type: "receipt" }
        ]
      },
      {
        id: "stage2-midtrain",
        label: "4K Mid-Train",
        subtitle: `${run.stage2CurrentStep.toLocaleString()}/${run.stage2TotalSteps.toLocaleString()}`,
        kind: "process",
        ring: trunkFrozen ? "ok" : "working",
        column: 1,
        inputs: [
          { id: "ckpt40k", name: "step-40k", type: "ckpt" },
          { id: "in4k", name: "4K ZBIN", type: "tokens" }
        ],
        outputs: [
          { id: "trunk", name: "v1 BF16", type: "weights" },
          { id: "eval4k", name: "4K Eval", type: "receipt" }
        ]
      },
      {
        id: "tassadar-diloco",
        label: "Tassadar DiLoCo",
        subtitle: "W5 Outer Step",
        kind: "gate",
        ring: "info",
        column: 1,
        inputs: [
          { id: "rollout", name: "Shards", type: "rollout" },
          { id: "base", name: "Trunk", type: "weights" }
        ],
        outputs: [{ id: "delta", name: "SparseLoCo", type: "delta" }]
      },
      {
        id: "zealot-castes",
        label: "Zealot v1",
        kind: "composite",
        ring: trunkFrozen ? "ok" : "working",
        column: 2,
        datum: [{ label: "94.6M", value: "95.2 MB" }],
        outputs: [{ id: "bep52", name: "BEP-52", type: "manifest" }]
      },
      {
        id: "zealot-base-v1",
        label: "zealot-base-96m",
        subtitle: "189 MB BF16",
        parent: "zealot-castes",
        kind: "sink",
        ring: trunkFrozen ? "ok" : "working",
        inputs: [
          { id: "trunk", name: "v1 BF16", type: "weights" },
          { id: "diloco", name: "SparseLoCo", type: "delta" }
        ],
        outputs: [{ id: "baseOut", name: "Trunk", type: "weights" }]
      },
      {
        id: "zealot-gate-q8",
        label: "zealot-gate-q8",
        subtitle: "< 2.5 ms FeQ8",
        parent: "zealot-castes",
        kind: "sink",
        ring: "info",
        inputs: [
          { id: "eval4k", name: "4K Eval", type: "receipt" },
          { id: "s1", name: "0.099 BPC", type: "receipt" }
        ]
      }
    ],
    links: [
      {
        id: "l-c1k-s1",
        from: { unitId: "corpus-1k", pinId: "zbin1k" },
        to: { unitId: "stage1-pretrain", pinId: "in1k" },
        flowRate: 3_415_000,
        evidenceRefs: [
          "sha256:b1a537783e6a6ad5c13fd69491d04396b99d72a3899eaef132f60495d5f4341f",
          "gh:OpenAgentsInc/openagents#14998"
        ]
      },
      {
        id: "l-s1-s2",
        from: { unitId: "stage1-pretrain", pinId: "branch40k" },
        to: { unitId: "stage2-midtrain", pinId: "ckpt40k" },
        flowRate: 1,
        evidenceRefs: [
          "sha256:e6c2043a4d459f13c3fbb354c3c09b93dd1964f80704bd32d76ad5ded29bde6d",
          "gh:OpenAgentsInc/psionic#1293"
        ]
      },
      {
        id: "l-c4k-s2",
        from: { unitId: "corpus-4k", pinId: "zbin4k" },
        to: { unitId: "stage2-midtrain", pinId: "in4k" },
        flowRate: Math.max(1, run.stage2TokensPerSec),
        evidenceRefs: [
          "sha256:2dc867445a8bc36b0731bf8e389c6f39ad7fb258180f86fe18a8bcd866bc2605",
          "gh:OpenAgentsInc/psionic#1294"
        ]
      },
      {
        id: "l-s2-base",
        from: { unitId: "stage2-midtrain", pinId: "trunk" },
        to: { unitId: "zealot-base-v1", pinId: "trunk" },
        flowRate: Math.max(1, run.stage2TokensPerSec),
        evidenceRefs: [`sha256:${stage2Sha}`, "gh:OpenAgentsInc/psionic#1294"]
      },
      {
        id: "l-s1-gate",
        from: { unitId: "stage1-pretrain", pinId: "done47k" },
        to: { unitId: "zealot-gate-q8", pinId: "s1" },
        flowRate: 1,
        evidenceRefs: ["sha256:ad83c515844e8ec351d91d29907757120e5be1205f10febbd1b8b729163fe066"]
      },
      {
        id: "l-s2-gate",
        from: { unitId: "stage2-midtrain", pinId: "eval4k" },
        to: { unitId: "zealot-gate-q8", pinId: "eval4k" },
        flowRate: trunkFrozen || fakeLight ? 1 : 0,
        evidenceRefs: trunkFrozen || fakeLight ? [`sha256:${stage2Sha}`] : []
      },
      {
        id: "l-earn-diloco",
        from: { unitId: "bep52-earn", pinId: "rollout" },
        to: { unitId: "tassadar-diloco", pinId: "rollout" },
        flowRate: fakeLight ? 50_000 : 0,
        evidenceRefs: fakeLight ? ["fake:unverified-earn-light"] : []
      },
      {
        id: "l-diloco-base",
        from: { unitId: "tassadar-diloco", pinId: "delta" },
        to: { unitId: "zealot-base-v1", pinId: "diloco" },
        flowRate: fakeLight ? 50_000 : 0,
        evidenceRefs: fakeLight ? ["fake:unverified-diloco-light"] : []
      },
      {
        id: "l-castes-earn-feedback",
        from: { unitId: "zealot-castes", pinId: "bep52" },
        to: { unitId: "bep52-earn", pinId: "seed" },
        feedback: true,
        flowRate: 0,
        evidenceRefs: []
      }
    ]
  }
}

interface CombinedPoint {
  readonly stepLabel: string
  readonly step: number
  readonly tokensBillion: number
  readonly loss: number
  readonly emaLoss: number
  readonly gradNorm: number
  readonly lrMuon: number
  readonly tokensPerSec: number
  readonly skippedSteps: number
  readonly phaseLabel: string
}

const buildCurvePoints = (
  run: ZealotTrainingRunSnapshot,
  scope: ZealotTrainingCurveScope
): ReadonlyArray<CombinedPoint> => {
  if (scope === "stage1") {
    return run.stage1Steps.map((pt) => ({
      stepLabel: `S1 #${pt.step.toLocaleString()}`,
      step: pt.step,
      tokensBillion: pt.tokensBillion,
      loss: pt.loss,
      emaLoss: pt.emaLoss,
      gradNorm: pt.gradNorm,
      lrMuon: pt.lrMuon,
      tokensPerSec: pt.tokensPerSec,
      skippedSteps: pt.skippedSteps,
      phaseLabel: pt.step <= 2000 ? "Warmup 1K" : pt.step <= 40000 ? "Stable 1K" : "WSD decay 1K"
    }))
  }
  if (scope === "combined") {
    const preBranch = run.stage1Steps
      .filter((pt) => pt.step <= 40000)
      .map((pt) => ({
        stepLabel: `S1 #${pt.step.toLocaleString()}`,
        step: pt.step,
        tokensBillion: pt.tokensBillion,
        loss: pt.loss,
        emaLoss: pt.emaLoss,
        gradNorm: pt.gradNorm,
        lrMuon: pt.lrMuon,
        tokensPerSec: pt.tokensPerSec,
        skippedSteps: pt.skippedSteps,
        phaseLabel: "Stage-1 1K trunk"
      }))
    const midBranch = run.stage2Steps.map((pt) => ({
      stepLabel: `S2 #${pt.step.toLocaleString()}`,
      step: 40000 + pt.step,
      tokensBillion: 83.8861 + pt.tokensBillion,
      loss: pt.loss,
      emaLoss: pt.emaLoss,
      gradNorm: pt.gradNorm,
      lrMuon: pt.lrMuon,
      tokensPerSec: pt.tokensPerSec,
      skippedSteps: pt.skippedSteps,
      phaseLabel: "Stage-2 4K mid-train"
    }))
    return [...preBranch, ...midBranch]
  }
  return run.stage2Steps.map((pt) => ({
    stepLabel: `S2 #${pt.step.toLocaleString()}`,
    step: pt.step,
    tokensBillion: pt.tokensBillion,
    loss: pt.loss,
    emaLoss: pt.emaLoss,
    gradNorm: pt.gradNorm,
    lrMuon: pt.lrMuon,
    tokensPerSec: pt.tokensPerSec,
    skippedSteps: pt.skippedSteps,
    phaseLabel: "4K WSD 1-sqrt decay"
  }))
}

const ringForStatus = (status: ZealotCheckpointReceipt["status"]): RingGlyphOptions =>
  status === "completed"
    ? { state: "semantic", tone: "ok" }
    : status === "active"
      ? { state: "working" }
      : { state: "idle" }

const ringForTone = (tone: "ok" | "info" | "warn" | "muted"): RingGlyphOptions =>
  tone === "muted" ? { state: "idle" } : { state: "semantic", tone }

const renderLossCurveSvg = <Msg>(
  h: Html.H<Msg>,
  points: ReadonlyArray<CombinedPoint>,
  activeIdx: number,
  scope: ZealotTrainingCurveScope
) => {
  const width = 440
  const height = 168
  const padL = 38
  const padR = 14
  const padT = 16
  const padB = 26
  const plotW = width - padL - padR
  const plotH = height - padT - padB

  const rawLosses = points.map((p) => p.loss)
  const emaLosses = points.map((p) => p.emaLoss)
  const maxLoss = Math.max(0.7, ...rawLosses, ...emaLosses)
  const minLoss = Math.max(0, Math.min(...rawLosses, ...emaLosses) * 0.9)
  const spanLoss = Math.max(0.05, maxLoss - minLoss)
  const maxLr = Math.max(0.02, ...points.map((p) => p.lrMuon))

  const xOf = (idx: number): number =>
    points.length <= 1 ? padL : padL + (idx / (points.length - 1)) * plotW
  const yLoss = (val: number): number => {
    const norm = Math.min(1, Math.max(0, (val - minLoss) / spanLoss))
    return padT + (1 - norm) * plotH
  }
  const yLr = (lr: number): number => {
    const norm = Math.min(1, Math.max(0, lr / maxLr))
    return padT + (1 - norm * 0.85) * plotH
  }

  const rawPoly = points.map((p, i) => `${xOf(i).toFixed(1)},${yLoss(p.loss).toFixed(1)}`).join(" ")
  const emaPoly = points
    .map((p, i) => `${xOf(i).toFixed(1)},${yLoss(p.emaLoss).toFixed(1)}`)
    .join(" ")
  const lrPoly = points.map((p, i) => `${xOf(i).toFixed(1)},${yLr(p.lrMuon).toFixed(1)}`).join(" ")

  const safeIdx = Math.max(0, Math.min(points.length - 1, activeIdx))
  const sel = points[safeIdx] ?? points[0]!
  const selX = xOf(safeIdx)
  const selY = yLoss(sel.emaLoss)
  const firstPt = points[0]
  const lastPt = points[points.length - 1]

  return h.div.class("oa-zealot-curve-wrap").children(
    h.svg
      .class("oa-zealot-sprt-svg")
      .attrs({
        viewBox: `0 0 ${width} ${height}`,
        role: "img",
        "aria-label": "Zealot masked-span loss and learning rate trajectory",
        "data-testid": "zealot-train-curve-svg"
      })
      .children(
        h.line.attrs({
          x1: String(padL),
          y1: String(padT),
          x2: String(width - padR),
          y2: String(padT),
          class: "oa-zealot-sprt-axis"
        }),
        h.line.attrs({
          x1: String(padL),
          y1: String(padT + plotH / 2),
          x2: String(width - padR),
          y2: String(padT + plotH / 2),
          class: "oa-zealot-sprt-axis"
        }),
        h.line.attrs({
          x1: String(padL),
          y1: String(padT + plotH),
          x2: String(width - padR),
          y2: String(padT + plotH),
          class: "oa-zealot-sprt-axis"
        }),
        h.polyline.attrs({
          fill: "none",
          points: lrPoly,
          class: "oa-zealot-curve-lr"
        }),
        h.polyline.attrs({
          fill: "none",
          points: rawPoly,
          class: "oa-zealot-curve-raw"
        }),
        h.polyline.attrs({
          fill: "none",
          points: emaPoly,
          class:
            scope === "stage1"
              ? "oa-zealot-sprt-line"
              : "oa-zealot-sprt-line oa-zealot-curve-ema--mid"
        }),
        h.line.attrs({
          x1: selX.toFixed(1),
          y1: String(padT),
          x2: selX.toFixed(1),
          y2: String(padT + plotH),
          class: "oa-zealot-curve-cursor"
        }),
        h.circle.attrs({
          cx: selX.toFixed(1),
          cy: selY.toFixed(1),
          r: "4",
          class: "oa-zealot-curve-dot"
        }),
        h.svgText
          .class("oa-zealot-curve-label")
          .attrs({ x: "4", y: String(padT + 4) })
          .children(maxLoss.toFixed(2)),
        h.svgText
          .class("oa-zealot-curve-label")
          .attrs({ x: "4", y: String(padT + plotH) })
          .children(minLoss.toFixed(2)),
        firstPt
          ? h.svgText
              .class("oa-zealot-curve-label")
              .attrs({ x: String(padL), y: String(height - 6) })
              .children(firstPt.stepLabel)
          : null,
        lastPt
          ? h.svgText
              .class("oa-zealot-curve-label")
              .attrs({ x: String(width - padR), y: String(height - 6), "text-anchor": "end" })
              .children(lastPt.stepLabel)
          : null
      ),
    h.ul
      .class("oa-sr-only")
      .attrs({ "aria-label": "Sampled loss points" })
      .children(
        ...points.slice(0, 12).map((pt) =>
          h.li
            .key(`sr-${pt.stepLabel}`)
            .children(`${pt.stepLabel} (${pt.emaLoss.toFixed(4)})`)
        )
      )
  )
}

export const ZealotTrainingExplorer = <Msg>(
  h: Html.H<Msg>,
  options: ZealotTrainingExplorerOptions<Msg>
) => {
  const { state, onState } = options
  const run = options.run ?? CANONICAL_ZEALOT_TRAINING_RUN
  const rootId = options.testId ?? "zealot-training-explorer"
  const evolve = (patch: Partial<ZealotTrainingExplorerState>): Msg =>
    onState({ ...state, ...patch })

  const renderDataflowView = () => {
    const spec = projectZealotTrainingToDataflowGraph(run, {
      fakeUnrunLight: options._tearFakeUnrunLight
    })
    const selectedUnit: DataflowUnit | undefined =
      state.dataflow.selectedId !== null
        ? spec.units.find((u) => u.id === state.dataflow.selectedId)
        : undefined
    const nodeDetail = selectedUnit
      ? run.nodeDetails.find((d) => d.unitId === selectedUnit.id)
      : undefined

    const inspector =
      selectedUnit && nodeDetail
        ? (DataflowGraphInspector(h, {
            key: `zealot-df-insp-${selectedUnit.id}`,
            card: {
              name: nodeDetail.inspectorName,
              ring: dataflowInspectorRing(selectedUnit),
              bullets: toInspectorBullets(nodeDetail.bullets),
              summary: nodeDetail.summary
            },
            details: nodeDetail.details.map((d) => ({
              label: d.label,
              value: d.value
            })),
            detailsOpen: state.receiptAdvancedOpen,
            onDetailsOpen: (open) => evolve({ receiptAdvancedOpen: open }),
            link: {
              label: nodeDetail.hrefLabel,
              href: nodeDetail.href,
              testId: `zealot-df-link-${selectedUnit.id}`
            },
            testId: "zealot-df-inspector"
          }) as unknown as UiSlot<Msg, never>)
        : undefined

    const totalTok = run.stage1TokensBillion + run.stage2TokensBillion

    return h.div
      .class("oa-zealot-pane")
      .attrs({ "data-testid": `${rootId}-dataflow` })
      .children(
        h.div
          .class("oa-zealot-toolbar")
          .attrs({ "data-testid": "zealot-train-pulse" })
          .children(
            h.p.class("oa-zealot-status").children(
              RingGlyph(h, {
                state: run.status === "trunk_frozen" ? "semantic" : "working",
                ...(run.status === "trunk_frozen" ? { tone: "ok" as const } : {}),
                decorative: true
              }),
              InlinePair(h, {
                primary:
                  run.status === "trunk_frozen" ? "zealot-base-96m-v1 frozen" : "4K mid-training live",
                muted: `${totalTok.toFixed(1)}B / 115.0B tok`
              })
            ),
            InlinePair(h, {
              primary: "v5p-64 Spot",
              muted: `${(run.stage2TokensPerSec / 1_000_000).toFixed(2)}M tok/s`
            })
          ),
        DataflowGraph(h, {
          spec,
          state: state.dataflow,
          label: "Zealot pretraining and mid-training dataflow",
          onState: (dataflow) =>
            evolve({
              dataflow,
              receiptAdvancedOpen:
                dataflow.selectedId !== state.dataflow.selectedId ? false : state.receiptAdvancedOpen
            }),
          inspector,
          testId: "zealot-train-df"
        })
      )
  }

  const renderCurvesView = () => {
    const points = buildCurvePoints(run, state.curveScope)
    const maxIdx = Math.max(0, points.length - 1)
    const safeIdx = Math.max(0, Math.min(maxIdx, state.stepIndex))
    const activePt = points[safeIdx] ?? points[maxIdx]!
    const presets: ReadonlyArray<{ readonly label: string; readonly idx: number; readonly id: string }> =
      state.curveScope === "stage1"
        ? [
            { id: "start", label: "Step 1", idx: 0 },
            { id: "warmup", label: "Step 2k", idx: Math.min(maxIdx, 8) },
            { id: "branch", label: "Step 40k", idx: Math.min(maxIdx, 24) },
            { id: "end", label: "Step 47.7k", idx: maxIdx }
          ]
        : [
            { id: "start", label: "Step 1", idx: 0 },
            { id: "adapt", label: "Step 250", idx: Math.min(maxIdx, 5) },
            { id: "mid", label: "Step 500", idx: Math.min(maxIdx, 10) },
            { id: "latest", label: "Latest", idx: maxIdx }
          ]

    return h.div
      .class("oa-zealot-pane")
      .attrs({
        "data-testid": `${rootId}-curves`,
        "data-curve-scope": state.curveScope
      })
      .children(
        h.div.class("oa-zealot-toolbar").children(
          WordSwitcher(h, {
            key: "zealot-curve-scope",
            label: "Curve stage",
            value: state.curveScope,
            words: [
              { value: "stage2", word: "Mid-train 4K" },
              { value: "stage1", word: "Stage-1 1K" },
              { value: "combined", word: "Full 115B" }
            ],
            onSelect: (scope) => {
              const nextPts = buildCurvePoints(run, scope as ZealotTrainingCurveScope)
              return evolve({
                curveScope: scope as ZealotTrainingCurveScope,
                stepIndex: Math.max(0, nextPts.length - 1)
              })
            },
            testId: "zealot-curve-scope"
          }),
          h.div
            .class("oa-zealot-pills")
            .attrs({ role: "group", "aria-label": "Step presets" })
            .children(
              ...presets.map((p) =>
                Button(h, {
                  key: p.id,
                  variant: p.idx === safeIdx ? "soft" : "ghost",
                  size: "sm",
                  selected: p.idx === safeIdx,
                  attrs: { "data-testid": `zealot-step-preset-${p.id}` },
                  onClick: evolve({ stepIndex: p.idx }),
                  children: p.label
                })
              )
            )
        ),
        h.div.class("oa-zealot-split").children(
          h.div.class("oa-zealot-detail").children(
            renderLossCurveSvg(h, points, safeIdx, state.curveScope),
            Slider(h, {
              key: `sl-step-${state.curveScope}`,
              label: "Logged step",
              value: safeIdx,
              min: 0,
              max: maxIdx,
              step: 1,
              testId: "zealot-train-step-slider",
              onChange: (value) => evolve({ stepIndex: Math.round(value) })
            }),
            RowList(h, {
              label: "Context validation",
              dividers: true,
              testId: "zealot-train-ctx-evals",
              children: run.contextBaselines.map((b) =>
                Row(h, {
                  key: b.id,
                  ring:
                    b.id === "step40k_native_1k"
                      ? { state: "semantic", tone: "ok" }
                      : { state: "semantic", tone: "warn" },
                  pair: {
                    primary: b.label,
                    muted: `4K PPL ${b.h4kPpl.toFixed(2)} · Diag ${(b.diagAcc * 100).toFixed(1)}%`
                  },
                  subtitle: `${b.geometryLabel} (Exit ${(b.exitCodeAcc * 100).toFixed(1)}%)`,
                  size: "settings"
                })
              )
            }),
            RowList(h, {
              label: "Stage-1 code BPC",
              dividers: true,
              testId: "zealot-stage1-evals",
              children: run.stage1Evals
                .filter((ev: { readonly step: number }) =>
                  ev.step === 5000 || ev.step === 20000 || ev.step === 40000 || ev.step === 45000 || ev.step === 47684
                )
                .map((ev) =>
                  Row(h, {
                    key: `ev-${ev.step}`,
                    ring:
                      ev.code1kBpc < 0.1
                        ? { state: "semantic", tone: "ok" }
                        : { state: "semantic", tone: "info" },
                    pair: {
                      primary: `Step ${ev.step.toLocaleString()}`,
                      muted: `${ev.code1kBpc.toFixed(4)} BPC · NLL ${ev.code1kNll.toFixed(4)}`
                    },
                    size: "nav"
                  })
                )
            })
          ),
          InspectorCard(h, {
            name: activePt.stepLabel,
            ring:
              state.curveScope === "stage1" || run.status === "trunk_frozen"
                ? { state: "semantic", tone: "ok" }
                : { state: "working" },
            bullets: [
              `EMA ${activePt.emaLoss.toFixed(4)}`,
              `Raw ${activePt.loss.toFixed(4)} (${activePt.tokensBillion.toFixed(2)}B)`,
              `Grad norm ${activePt.gradNorm.toFixed(4)}`,
              `LR ${activePt.lrMuon.toFixed(5)} (${(activePt.tokensPerSec / 1_000_000).toFixed(2)}M/s)`
            ],
            summary: `${activePt.phaseLabel} (${activePt.skippedSteps} skips).`,
            testId: "zealot-train-step-inspector"
          })
        )
      )
  }

  const renderReceiptsView = () => {
    const activeCp =
      run.checkpoints.find((c) => c.id === state.selectedCheckpointId) ??
      run.checkpoints.find((c) => c.id === "stage2-latest") ??
      run.checkpoints[0]!

    return h.div
      .class("oa-zealot-pane")
      .attrs({ "data-testid": `${rootId}-receipts` })
      .children(
        h.div.class("oa-zealot-split").children(
          h.div.class("oa-zealot-detail").children(
            RowList(h, {
              label: "4K domain mix",
              dividers: true,
              testId: "zealot-train-domain-mix",
              children: run.domainMix.map((slice) =>
                Row(h, {
                  key: slice.id,
                  ring: ringForTone(slice.tone),
                  pair: { primary: slice.label, muted: slice.shareLabel },
                  subtitle: slice.detail,
                  size: "settings"
                })
              )
            }),
            RowList(h, {
              label: "Checkpoints",
              dividers: true,
              testId: "zealot-train-checkpoints",
              children: run.checkpoints.map((cp) =>
                Row(h, {
                  key: cp.id,
                  ring: ringForStatus(cp.status),
                  pair: { primary: cp.title, muted: cp.sizeLabel },
                  selected: cp.id === activeCp.id,
                  onSelect: evolve({
                    selectedCheckpointId: cp.id,
                    receiptAdvancedOpen: false
                  }),
                  testId: `zealot-ckpt-${cp.id}`,
                  size: "nav"
                })
              )
            }),
            RowList(h, {
              label: "Uncensored pretraining",
              dividers: true,
              testId: "zealot-train-uncensored-links",
              children: run.uncensoredArtifacts.map((art) =>
                Row(h, {
                  key: art.id,
                  ring: ringForTone(art.tone),
                  title: art.title,
                  subtitle: art.subtitle,
                  href: art.href,
                  size: "settings",
                  testId: `zealot-uncensored-${art.id}`,
                  mainTestId: `zealot-uncensored-link-${art.id}`
                })
              )
            })
          ),
          DataflowGraphInspector(h, {
            key: `zealot-ckpt-insp-${activeCp.id}`,
            card: {
              name: activeCp.inspectorName,
              ring: ringForStatus(activeCp.status),
              bullets: toInspectorBullets(activeCp.bullets),
              summary: activeCp.summary,
              testId: "zealot-train-ckpt-inspector"
            },
            details: [
              { label: "SHA-256", value: activeCp.sha256 },
              { label: "GCS path", value: activeCp.gcsPath }
            ],
            detailsOpen: state.receiptAdvancedOpen,
            onDetailsOpen: (open) => evolve({ receiptAdvancedOpen: open }),
            link: {
              label: "Issue",
              href: activeCp.issueUrl,
              testId: "zealot-ckpt-issue-link"
            },
            testId: "zealot-ckpt-inspector-wrap"
          }) as unknown as UiSlot<Msg, never>
        )
      )
  }

  return h.section
    .class("oa-zealot-wb")
    .attrs({ "aria-label": "Mid-training explorer", "data-testid": rootId })
    .children(
      h.header.class("oa-zealot-head").children(
        h.h2.class("oa-zealot-title").children("Mid-training explorer"),
        WordSwitcher(h, {
          key: "zealot-train-view-switcher",
          label: "Explorer view",
          value: state.view,
          words: [
            { value: "dataflow", word: "Dataflow" },
            { value: "curves", word: "Curves" },
            { value: "receipts", word: "Receipts" }
          ],
          onSelect: (view) => evolve({ view: view as ZealotTrainingExplorerView }),
          testId: "zealot-train-view"
        })
      ),
      state.view === "dataflow"
        ? renderDataflowView()
        : state.view === "curves"
          ? renderCurvesView()
          : renderReceiptsView()
    )
}
