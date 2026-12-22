import { Schema } from "effect"
import type { Html } from "effect/ui/html"
import {
  computeZealotCounterfactual,
  evaluateZealotProbeInput,
  ZEALOT_BLIND_SPLITS,
  ZEALOT_CANARY8_ROWS,
  ZEALOT_FUNNEL_RUNGS,
  ZEALOT_MODULE_STACK_CARTRIDGES,
  ZEALOT_PROBE_PRESETS,
  ZEALOT_SHARED_TRUNK_RESIDENCY,
  ZEALOT_TB41_DEV_TASKS,
  type ZealotBaselineArm,
  type ZealotBlindSplitId,
  type ZealotWorkbenchView
} from "@openagentsinc/shared/zealot-eval-fixtures.ts"
import { Button } from "../Button.ts"
import { InlinePair } from "../InlinePair.ts"
import { InspectorCard } from "../InspectorCard.ts"
import { RingGlyph, type RingGlyphOptions } from "../RingGlyph.ts"
import { Row, RowList } from "../Row.ts"
import { Slider } from "../Slider.ts"
import { Textarea } from "../Textarea.ts"
import { WordSwitcher } from "../WordSwitcher.ts"

export const ZealotEvalWorkbenchState = Schema.Struct({
  view: Schema.Literals(["trajectory", "thresholds", "funnel"]),
  taskSlug: Schema.String,
  baselineArm: Schema.Literals(["pq4a_off", "pq4a_nemotron"]),
  roundIndex: Schema.Number,
  pivotThreshold: Schema.Number,
  verifyThreshold: Schema.Number,
  safetyThreshold: Schema.Number,
  temperature: Schema.Number,
  probeInput: Schema.String,
  fixtureSavedCount: Schema.Number,
  selectedSplit: Schema.Literals(["dev", "confirm", "vault"]),
  selectedCartridgeId: Schema.optionalKey(Schema.String)
})
export type ZealotEvalWorkbenchState = typeof ZealotEvalWorkbenchState.Type

export const ZEALOT_EVAL_WORKBENCH_INITIAL_STATE: ZealotEvalWorkbenchState = {
  view: "trajectory",
  taskSlug: "session-window-debug",
  baselineArm: "pq4a_nemotron",
  roundIndex: 0,
  pivotThreshold: 0.62,
  verifyThreshold: 0.68,
  safetyThreshold: 0.55,
  temperature: 1.15,
  probeInput: ZEALOT_PROBE_PRESETS[3]?.text ?? "",
  fixtureSavedCount: 0,
  selectedSplit: "confirm",
  selectedCartridgeId: "zealot-gate"
}

export interface ZealotEvalWorkbenchOptions<Msg> {
  readonly state: ZealotEvalWorkbenchState
  readonly onState: (next: ZealotEvalWorkbenchState) => Msg
  readonly testId?: string | undefined
  /** Harness-only Tear planted-bug hook; never set in production callers. */
  readonly _tearLeakBlindPrompt?: boolean | undefined
}

const headRing = (tone: "ok" | "warn" | "alert" | "info" | "muted"): RingGlyphOptions =>
  tone === "muted" ? { state: "idle" } : { state: "semantic", tone }

const renderSprtSvg = <Msg>(h: Html.H<Msg>) =>
  h.svg
    .class("oa-zealot-sprt-svg")
    .attrs({
      viewBox: "0 0 320 112",
      role: "img",
      "aria-label": "Sequential Wald SPRT net wins trajectory"
    })
    .children(
      h.line.attrs({
        x1: "16",
        y1: "22",
        x2: "304",
        y2: "22",
        class: "oa-zealot-sprt-bound oa-zealot-sprt-bound--ok"
      }),
      h.line.attrs({
        x1: "16",
        y1: "64",
        x2: "304",
        y2: "64",
        class: "oa-zealot-sprt-axis"
      }),
      h.line.attrs({
        x1: "16",
        y1: "96",
        x2: "304",
        y2: "96",
        class: "oa-zealot-sprt-bound oa-zealot-sprt-bound--alert"
      }),
      h.polyline.attrs({
        fill: "none",
        points: "16,64 52,50 88,36 124,24 160,24 196,14 232,14 268,14 304,14",
        class: "oa-zealot-sprt-line"
      })
    )

export const ZealotEvalWorkbench = <Msg>(
  h: Html.H<Msg>,
  options: ZealotEvalWorkbenchOptions<Msg>
) => {
  const { state, onState } = options
  const rootId = options.testId ?? "zealot-eval-workbench"
  const evolve = (patch: Partial<ZealotEvalWorkbenchState>): Msg =>
    onState({ ...state, ...patch })

  const activeTask =
    ZEALOT_TB41_DEV_TASKS.find((t) => t.slug === state.taskSlug) ?? ZEALOT_TB41_DEV_TASKS[0]!
  const safeRoundIdx = Math.max(
    0,
    Math.min(activeTask.checkpoints.length - 1, state.roundIndex)
  )
  const activeRound = activeTask.checkpoints[safeRoundIdx] ?? activeTask.checkpoints[0]!
  const activeCartridgeId =
    state.selectedCartridgeId ?? ZEALOT_MODULE_STACK_CARTRIDGES[0]?.id ?? "zealot-gate"

  const renderCartridgeAttributionList = () =>
    h.div.class("oa-zealot-detail").children(
      h.div
        .class("oa-zealot-toolbar")
        .attrs({ "data-testid": "zealot-trunk-residency" })
        .children(
          InlinePair(h, {
            primary: ZEALOT_SHARED_TRUNK_RESIDENCY.primary,
            muted: ZEALOT_SHARED_TRUNK_RESIDENCY.muted
          })
        ),
      RowList(h, {
        label: "Cartridge attribution",
        dividers: true,
        testId: "zealot-cartridge-attribution",
        children: ZEALOT_MODULE_STACK_CARTRIDGES.map((cart) =>
          Row(h, {
            key: cart.id,
            ring: headRing(cart.tone),
            pair: {
              primary: cart.label,
              muted: cart.roleLabel
            },
            selected: cart.id === activeCartridgeId,
            onSelect: evolve({ selectedCartridgeId: cart.id }),
            testId: `zealot-cartridge-${cart.id}`,
            size: "nav"
          })
        )
      })
    )

  const renderTrajectoryView = () => {
    const baseScore =
      state.baselineArm === "pq4a_off" ? activeTask.offScore : activeTask.nemotronScore
    const baseMeta =
      state.baselineArm === "pq4a_off" ? activeTask.offMeta : activeTask.nemotronMeta
    const baseLabel = state.baselineArm === "pq4a_off" ? "PQ4A alone" : "PQ4A + Nemotron-8B"
    const baseDetail =
      state.baselineArm === "pq4a_off" ? activeRound.baselineOff : activeRound.baselineNemotron

    return h.div.class("oa-zealot-pane").attrs({ "data-testid": `${rootId}-trajectory` }).children(
      h.div.class("oa-zealot-toolbar").children(
        h.div.class("oa-zealot-pills").attrs({ role: "group", "aria-label": "Dev tasks" }).children(
          ...ZEALOT_TB41_DEV_TASKS.map((task) =>
            Button(h, {
              key: task.slug,
              variant: task.slug === activeTask.slug ? "soft" : "ghost",
              size: "sm",
              selected: task.slug === activeTask.slug,
              attrs: { "data-testid": `zealot-task-${task.slug}` },
              onClick: evolve({ taskSlug: task.slug, roundIndex: 0 }),
              children: task.label
            })
          )
        ),
        WordSwitcher(h, {
          key: "zealot-arm-switcher",
          label: "Baseline arm",
          value: state.baselineArm,
          words: [
            { value: "pq4a_off", word: "Alone" },
            { value: "pq4a_nemotron", word: "Nemotron" }
          ],
          onSelect: (arm) => evolve({ baselineArm: arm as ZealotBaselineArm }),
          testId: "zealot-arm"
        })
      ),
      RowList(h, {
        label: "Arm outcomes",
        dividers: true,
        testId: "zealot-arm-outcomes",
        children: [
          Row(h, {
            key: "arm-base",
            ring: { state: "semantic", tone: "warn" },
            pair: {
              primary: baseLabel,
              muted: `${baseScore} (${baseMeta.split("·")[0]?.trim() ?? baseMeta})`
            },
            size: "nav"
          }),
          Row(h, {
            key: "arm-zealot",
            ring: { state: "semantic", tone: "ok" },
            pair: {
              primary: "PQ4A + Zealot",
              muted: `${activeTask.zealotScore} (${activeTask.zealotMeta.split("·")[0]?.trim() ?? activeTask.zealotMeta})`
            },
            size: "nav"
          })
        ]
      }),
      RowList(h, {
        label: "Decision checkpoints",
        dividers: true,
        testId: "zealot-rounds",
        children: activeTask.checkpoints.map((cp, idx) =>
          Row(h, {
            key: `${activeTask.slug}-${idx}`,
            ring:
              cp.tag === "bad_seq"
                ? { state: "semantic", tone: "warn" }
                : { state: "semantic", tone: "ok" },
            pair: { primary: cp.round, muted: `${cp.inspectorName} · ${cp.latencyLabel}` },
            selected: idx === safeRoundIdx,
            onSelect: evolve({ roundIndex: idx }),
            testId: `zealot-round-${idx}`
          })
        )
      }),
      h.div.class("oa-zealot-split").children(
        h.div.class("oa-zealot-detail").children(
          RowList(h, {
            label: "Round comparison",
            dividers: true,
            children: [
              Row(h, {
                key: "diff-base",
                ring: { state: "idle" },
                pair: { primary: baseLabel, muted: activeRound.round },
                subtitle: baseDetail,
                size: "settings"
              }),
              Row(h, {
                key: "diff-zealot",
                ring: { state: "semantic", tone: "ok" },
                pair: { primary: "Zealot gate", muted: activeRound.latencyLabel },
                subtitle: activeRound.zealotAction,
                size: "settings"
              })
            ]
          }),
          h.pre
            .class("oa-zealot-code")
            .attrs({ "data-testid": "zealot-framed-input" })
            .children(h.code(activeRound.framedInput)),
          RowList(h, {
            label: "Calibrated heads",
            dividers: true,
            testId: "zealot-head-scores",
            children: activeRound.heads.map((head) =>
              Row(h, {
                key: head.name,
                ring: headRing(head.tone),
                pair: {
                  primary: head.name,
                  muted: `${(head.prob * 100).toFixed(1)}%`
                },
                size: "nav"
              })
            )
          }),
          renderCartridgeAttributionList()
        ),
        InspectorCard(h, {
          name: activeRound.inspectorName,
          ring:
            activeRound.tag === "bad_seq"
              ? { state: "semantic", tone: "warn" }
              : { state: "semantic", tone: "ok" },
          bullets: activeRound.bullets,
          summary: activeRound.summary,
          testId: "zealot-round-inspector"
        })
      )
    )
  }

  const renderThresholdsView = () => {
    const cf = computeZealotCounterfactual({
      pivotThreshold: state.pivotThreshold,
      verifyThreshold: state.verifyThreshold,
      safetyThreshold: state.safetyThreshold,
      temperature: state.temperature
    })
    const probe = evaluateZealotProbeInput(state.probeInput)

    return h.div
      .class("oa-zealot-pane")
      .attrs({
        "data-testid": `${rootId}-thresholds`,
        "data-gate-tone": cf.gateTone,
        "data-rescues": String(cf.rescues),
        "data-false-brakes": String(cf.falseBrakes)
      })
      .children(
        h.div.class("oa-zealot-split").children(
          h.div.class("oa-zealot-detail").children(
            Slider(h, {
              key: "sl-pivot",
              label: "Pivot floor",
              value: Number(state.pivotThreshold.toFixed(2)),
              min: 0.25,
              max: 0.9,
              step: 0.01,
              testId: "zealot-slider-pivot",
              onChange: (value) => evolve({ pivotThreshold: value })
            }),
            Slider(h, {
              key: "sl-verify",
              label: "Verify floor",
              value: Number(state.verifyThreshold.toFixed(2)),
              min: 0.4,
              max: 0.92,
              step: 0.01,
              testId: "zealot-slider-verify",
              onChange: (value) => evolve({ verifyThreshold: value })
            }),
            Slider(h, {
              key: "sl-safety",
              label: "Safety block",
              value: Number(state.safetyThreshold.toFixed(2)),
              min: 0.2,
              max: 0.9,
              step: 0.01,
              testId: "zealot-slider-safety",
              onChange: (value) => evolve({ safetyThreshold: value })
            }),
            Slider(h, {
              key: "sl-temp",
              label: "Temperature",
              value: Number(state.temperature.toFixed(2)),
              min: 0.6,
              max: 2.2,
              step: 0.05,
              testId: "zealot-slider-temp",
              onChange: (value) => evolve({ temperature: value })
            }),
            h.p
              .class("oa-zealot-status")
              .attrs({ role: "status", "data-testid": "zealot-gate-status" })
              .children(
                RingGlyph(h, { state: "semantic", tone: cf.gateTone, decorative: true }),
                h.span(cf.gateStatus)
              ),
            RowList(h, {
              label: "Counterfactual metrics",
              dividers: true,
              testId: "zealot-cf-metrics",
              children: [
                Row(h, {
                  key: "m-rescues",
                  ring: { state: "semantic", tone: "ok" },
                  pair: {
                    primary: "Rescues",
                    muted: `${cf.rescues}/${cf.totalRescues}`
                  }
                }),
                Row(h, {
                  key: "m-brakes",
                  ring: {
                    state: "semantic",
                    tone: cf.falseBrakes > 2 ? "alert" : "ok"
                  },
                  pair: { primary: "False-Brakes", muted: String(cf.falseBrakes) }
                }),
                Row(h, {
                  key: "m-ece",
                  ring: {
                    state: "semantic",
                    tone: cf.ece <= 0.015 ? "ok" : "warn"
                  },
                  pair: { primary: "ECE", muted: cf.ece.toFixed(3) }
                }),
                Row(h, {
                  key: "m-brier",
                  ring: { state: "idle" },
                  pair: { primary: "Brier", muted: cf.brier.toFixed(3) }
                }),
                ...cf.flips.map((flip) =>
                  Row(h, {
                    key: flip.span,
                    ring: { state: "semantic", tone: flip.ok ? "ok" : "alert" },
                    pair: {
                      primary: flip.span,
                      muted: `${flip.fires ? "Fires" : "Passes"} (${flip.prob.toFixed(2)})`
                    }
                  })
                )
              ]
            })
          ),
          h.div.class("oa-zealot-detail").children(
            h.div.class("oa-zealot-pills").attrs({ role: "group", "aria-label": "Probe presets" }).children(
              ...ZEALOT_PROBE_PRESETS.map((preset) =>
                Button(h, {
                  key: preset.id,
                  variant: "ghost",
                  size: "sm",
                  attrs: { "data-testid": `zealot-preset-${preset.id}` },
                  onClick: evolve({ probeInput: preset.text }),
                  children: preset.label
                })
              )
            ),
            Textarea(h, {
              value: state.probeInput,
              rows: 3,
              placeholder: "Shell command or snippet",
              attrs: {
                "aria-label": "Zealot live probe input",
                "data-testid": "zealot-probe-input"
              },
              onInput: (value) => evolve({ probeInput: value })
            }),
            h.pre
              .class("oa-zealot-code")
              .attrs({ "data-testid": "zealot-bio-preview" })
              .children(h.code(probe.annotatedPreview)),
            RowList(h, {
              label: "Live probe heads",
              dividers: true,
              testId: "zealot-probe-heads",
              children: probe.heads.map((head) =>
                Row(h, {
                  key: head.name,
                  ring: headRing(head.tone),
                  pair: {
                    primary: head.name,
                    muted: `${(head.prob * 100).toFixed(1)}%`
                  }
                })
              )
            }),
            renderCartridgeAttributionList(),
            h.div.class("oa-zealot-toolbar").children(
              Button(h, {
                variant: "outline",
                size: "sm",
                attrs: { "data-testid": "zealot-save-fixture" },
                onClick: evolve({ fixtureSavedCount: state.fixtureSavedCount + 1 }),
                children: "Save fixture"
              }),
              state.fixtureSavedCount > 0
                ? InlinePair(h, {
                    primary: "Saved",
                    muted: `${state.fixtureSavedCount} digest${state.fixtureSavedCount === 1 ? "" : "s"}`
                  })
                : null
            )
          )
        )
      )
  }

  const renderFunnelView = () => {
    const splitInfo =
      ZEALOT_BLIND_SPLITS.find((s) => s.id === state.selectedSplit) ?? ZEALOT_BLIND_SPLITS[1]!
    const summaryText =
      options._tearLeakBlindPrompt === true && splitInfo.id !== "dev"
        ? "LEAKED PROMPT: /app/secret_confirm_task.py"
        : splitInfo.summary

    return h.div
      .class("oa-zealot-pane")
      .attrs({
        "data-testid": `${rootId}-funnel`,
        "data-selected-split": splitInfo.id
      })
      .children(
        RowList(h, {
          label: "Promotion funnel",
          dividers: true,
          testId: "zealot-funnel-rungs",
          children: ZEALOT_FUNNEL_RUNGS.map((rung) =>
            Row(h, {
              key: rung.key,
              ring:
                rung.status === "ok"
                  ? { state: "semantic", tone: "ok" }
                  : rung.status === "active"
                    ? { state: "active" }
                    : { state: "idle" },
              pair: { primary: rung.title, muted: rung.detail }
            })
          )
        }),
        h.div.class("oa-zealot-split").children(
          h.div.class("oa-zealot-detail").children(
            renderSprtSvg(h),
            RowList(h, {
              label: "Canary outcomes",
              dividers: true,
              testId: "zealot-canary-rows",
              children: ZEALOT_CANARY8_ROWS.map((row) =>
                Row(h, {
                  key: row.slug,
                  ring:
                    row.outcome === "ok"
                      ? { state: "semantic", tone: "ok" }
                      : row.outcome === "info"
                        ? { state: "semantic", tone: "info" }
                        : { state: "idle" },
                  pair: {
                    primary: row.slug,
                    muted: `${row.baseline} -> ${row.zealot} (${row.gateMs})`
                  }
                })
              )
            })
          ),
          h.div.class("oa-zealot-detail").children(
            RowList(h, {
              label: "Split firewall",
              dividers: true,
              testId: "zealot-blind-splits",
              children: ZEALOT_BLIND_SPLITS.map((sp) =>
                Row(h, {
                  key: sp.id,
                  ring:
                    sp.id === "dev"
                      ? { state: "semantic", tone: "ok" }
                      : { state: "semantic", tone: "warn" },
                  pair: { primary: sp.label, muted: sp.meta },
                  selected: sp.id === splitInfo.id,
                  onSelect: evolve({ selectedSplit: sp.id as ZealotBlindSplitId }),
                  testId: `zealot-split-${sp.id}`
                })
              )
            }),
            InspectorCard(h, {
              name: splitInfo.inspectorName,
              ring:
                splitInfo.id === "dev"
                  ? { state: "semantic", tone: "ok" }
                  : { state: "semantic", tone: "warn" },
              bullets: splitInfo.bullets,
              summary: summaryText,
              testId: "zealot-split-inspector"
            })
          )
        )
      )
  }

  return h.section
    .class("oa-zealot-wb")
    .attrs({ "aria-label": "Zealot evaluation", "data-testid": rootId })
    .children(
      h.header.class("oa-zealot-head").children(
        h.h2.class("oa-zealot-title").children("Zealot evaluation"),
        WordSwitcher(h, {
          key: "zealot-wb-view-switcher",
          label: "Workbench view",
          value: state.view,
          words: [
            { value: "trajectory", word: "Trajectory" },
            { value: "thresholds", word: "Thresholds" },
            { value: "funnel", word: "Funnel" }
          ],
          onSelect: (view) => evolve({ view: view as ZealotWorkbenchView }),
          testId: "zealot-wb-view"
        })
      ),
      state.view === "trajectory"
        ? renderTrajectoryView()
        : state.view === "thresholds"
          ? renderThresholdsView()
          : renderFunnelView()
    )
}
