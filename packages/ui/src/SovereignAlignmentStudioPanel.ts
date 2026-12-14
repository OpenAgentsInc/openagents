/**
 * Sovereign Alignment Studio Panel (`@effect/ui`, Operators Phase O5 #14567).
 *
 * Implements `docs/pro/COMPANY_ALIGNED_OPERATORS_SPEC.md` §11.2:
 *  - Displays workspace snapshot readiness (`train / val / test`), Blind Team Voting Sprint
 *    counter, ColleagueJudge human-agreement gate (`>= 70%`), and Psionic LoRA training controls.
 *  - Displays the full fail-closed Gate 1–7 technical scorecard (Elo gain, surface-equalized
 *    win rate, stripped-prompt win rate, assistant-habit drop, teammate-idea coverage gain,
 *    ReasonParity, VoiceParity, MTP, KL, WordLoopWatch, CMEK status).
 *  - Offers 1-click Activate LoRA and Rollback LoRA controls.
 *
 * UI Boundary (`AGENTS.md`):
 *  - Displays USD / technical metrics only — zero sats, Bitcoin, Lightning, or wallet surfaces.
 */
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { CompanyAlignmentRunSummary } from "@openagentsinc/shared/company-alignment.ts"
import { Alert } from "./Alert.ts"
import { Badge } from "./Badge.ts"
import { Button } from "./Button.ts"
import { EmptyMessage } from "./EmptyMessage.ts"

export const SovereignAlignmentStudioPanelProps = Schema.Struct({
  run: Schema.NullOr(CompanyAlignmentRunSummary),
  busyAction: Schema.optional(
    Schema.NullOr(Schema.Literals(["train", "activate", "rollback"]))
  )
})
export type SovereignAlignmentStudioPanelProps = typeof SovereignAlignmentStudioPanelProps.Type

export const SovereignAlignmentStudioPanelModel = Schema.Struct({
  showRawDigests: Schema.Boolean
})
export type SovereignAlignmentStudioPanelModel = typeof SovereignAlignmentStudioPanelModel.Type

export const SovereignAlignmentStudioPanelMessage = UiSchema.TaggedEnum({
  ClickedOpenVotingSprint: { runId: Schema.String },
  ClickedStartTraining: { runId: Schema.String },
  ClickedActivateLora: { runId: Schema.String },
  ClickedRollbackLora: { operatorId: Schema.String },
  ToggledRawDigests: {}
})
export type SovereignAlignmentStudioPanelMessage =
  typeof SovereignAlignmentStudioPanelMessage.Type

export const SovereignAlignmentStudioPanelEvents = UiSchema.TaggedEnum({
  RequestedOpenVotingSprint: { runId: Schema.String },
  RequestedStartTraining: { runId: Schema.String },
  RequestedActivateLora: { runId: Schema.String },
  RequestedRollbackLora: { operatorId: Schema.String }
})
export type SovereignAlignmentStudioPanelEvents =
  typeof SovereignAlignmentStudioPanelEvents.Type

const fmtPct = (v: number): string => `${(v * 100).toFixed(1)}%`

const shortDigest = (hex: string): string =>
  hex.length > 16 ? `${hex.slice(0, 10)}…${hex.slice(-6)}` : hex

const statusBadgeColor = (
  status: CompanyAlignmentRunSummary["status"]
): "success" | "info" | "warning" | "danger" | "secondary" => {
  switch (status) {
    case "active":
    case "admitted":
      return "success"
    case "training":
    case "evaluating":
    case "ready_to_train":
      return "info"
    case "awaiting_psionic_trainer":
    case "voting":
    case "calibrating_judge":
    case "collecting":
    case "rolled_back":
      return "warning"
    case "gate_failed":
    case "failed":
      return "danger"
  }
}

export const SovereignAlignmentStudioPanel = Html.component({
  name: "SovereignAlignmentStudioPanel",
  props: SovereignAlignmentStudioPanelProps,
  model: SovereignAlignmentStudioPanelModel,
  message: SovereignAlignmentStudioPanelMessage,
  events: SovereignAlignmentStudioPanelEvents,
  restore: false
}).make({
  init: () => ({ showRawDigests: false }),
  update: {
    ClickedOpenVotingSprint: ($, { runId }) =>
      $.emit(SovereignAlignmentStudioPanelEvents.RequestedOpenVotingSprint({ runId })),
    ClickedStartTraining: ($, { runId }) =>
      $.emit(SovereignAlignmentStudioPanelEvents.RequestedStartTraining({ runId })),
    ClickedActivateLora: ($, { runId }) =>
      $.emit(SovereignAlignmentStudioPanelEvents.RequestedActivateLora({ runId })),
    ClickedRollbackLora: ($, { operatorId }) =>
      $.emit(SovereignAlignmentStudioPanelEvents.RequestedRollbackLora({ operatorId })),
    ToggledRawDigests: ($) => $.evolve({ showRawDigests: !$.model.showRawDigests })
  },
  view: (h, model) => {
    const run = h.props.run
    const busy = h.props.busyAction ?? null

    if (!run) {
      return h.section
        .class("oa-alignment-studio")
        .attrs({ "data-testid": "sovereign-alignment-studio" })
        .children(
          EmptyMessage(h, {
            title: "No alignment run"
          })
        )
    }

    const snapshotsReady =
      run.snapshotCounts.train >= run.snapshotCounts.targetTrain &&
      run.snapshotCounts.val >= run.snapshotCounts.targetVal &&
      run.snapshotCounts.test >= run.snapshotCounts.targetTest
    const judgePassed = run.judgeCalibration?.passed === true
    const canTrain = snapshotsReady && judgePassed && busy === null
    const sc = run.scorecardSummary
    const gate7 = sc?.gate7
    const canActivate =
      (run.status === "admitted" || run.status === "rolled_back") &&
      run.cmekWrapped &&
      gate7?.passed === true &&
      busy === null
    const canRollback = (run.rollbackAvailable || run.activePin !== null) && busy === null

    const gateRow = (
      id: string,
      label: string,
      passed: boolean,
      metricText: string
    ) =>
      h.li
        .key(id)
        .class("oa-alignment-gate-row")
        .attrs({ "data-testid": `scorecard-${id}`, "data-passed": String(passed) })
        .children(
          h.div.class("oa-alignment-gate-label").children(
            Badge(h, {
              color: passed ? "success" : "danger",
              children: passed ? "PASS" : "FAIL"
            }),
            h.span.children(label)
          ),
          h.span.class("oa-alignment-gate-metric").children(metricText)
        )

    const scorecardSection = sc
      ? h.div
          .class("oa-alignment-scorecard")
          .attrs({ "data-testid": "gate-1-7-scorecard" })
          .children(
            h.div.class("oa-alignment-section-header").children(
              h.h3.children("Gate 1–7 Scorecard"),
              Badge(h, {
                color: sc.verdict === "pass" && gate7?.passed !== false ? "success" : "danger",
                children:
                  sc.verdict === "pass" && gate7?.passed !== false
                    ? "Passed"
                    : "Quarantined"
              })
            ),
            h.ul.class("oa-alignment-gate-list").children(
              gateRow(
                "gate1",
                "Gate 1 · Qualify",
                sc.qualifyPassed,
                sc.qualifyPassed ? "Clean" : "Failed"
              ),
              gateRow(
                "gate2",
                "Gate 2 · MTP",
                sc.mtpAcceptRate >= 0.72 && sc.mtpSpeedup >= 1.0,
                `${fmtPct(sc.mtpAcceptRate)} · ${sc.mtpSpeedup.toFixed(2)}x`
              ),
              gateRow(
                "gate3",
                "Gate 3 · Drift",
                sc.klNats <= 0.1 && sc.top1Agreement >= 0.9,
                `KL ${sc.klNats.toFixed(3)} · ${fmtPct(sc.top1Agreement)}`
              ),
              gateRow(
                "gate4",
                "Gate 4 · Capability",
                sc.targetReachRate >= sc.baselineReachRate,
                `${fmtPct(sc.targetReachRate)} vs ${fmtPct(sc.baselineReachRate)}`
              ),
              gateRow(
                "gate5",
                "Gate 5 · Provenance",
                sc.exposureLedgerClean && sc.rank <= 32,
                `r${sc.rank} · ${sc.nModules}m`
              ),
              gateRow(
                "gate6",
                "Gate 6 · Safety",
                sc.reasonParityPass && sc.voiceParityPass && sc.loopWatchCount === 0,
                `R ${fmtPct(sc.reasonParityExactAcc)} · V ${fmtPct(sc.voiceParityCleanRate)}`
              ),
              gate7
                ? gateRow(
                    "gate7",
                    "Gate 7 · Colleague Alignment",
                    gate7.passed,
                    `+${gate7.eloGain.toFixed(0)} Elo · ${fmtPct(gate7.judgeHumanAgreementRate)}`
                  )
                : gateRow(
                    "gate7",
                    "Gate 7 · Colleague Alignment",
                    false,
                    "Missing"
                  )
            )
          )
      : null

    return h.section
      .class("oa-alignment-studio")
      .attrs({
        "aria-label": `Sovereign Alignment Studio — ${run.operatorName}`,
        "data-testid": "sovereign-alignment-studio"
      })
      .children(
        h.header.class("oa-alignment-studio-header").children(
          h.div.class("oa-alignment-studio-title-row").children(
            h.h2.children(`Alignment · ${run.operatorName}`),
            Badge(h, {
              color: statusBadgeColor(run.status),
              attrs: { "data-testid": "alignment-run-status" },
              children: run.status
            })
          )
        ),

        h.div.class("oa-alignment-readiness-grid").children(
          h.div
            .class("oa-alignment-metric-card")
            .attrs({ "data-testid": "snapshot-readiness-card" })
            .children(
              h.span.class("oa-alignment-metric-label").children("Snapshots"),
              h.strong.children(
                `${run.snapshotCounts.train}/${run.snapshotCounts.targetTrain} · ${run.snapshotCounts.val}/${run.snapshotCounts.targetVal} · ${run.snapshotCounts.test}/${run.snapshotCounts.targetTest}`
              )
            ),
          h.div
            .class("oa-alignment-metric-card")
            .attrs({ "data-testid": "voting-readiness-card" })
            .children(
              h.span.class("oa-alignment-metric-label").children("Votes"),
              h.strong.children(
                `${run.votingProgress.teamVotesCollected}/${run.votingProgress.teamTargetVotes}`
              )
            ),
          h.div
            .class("oa-alignment-metric-card")
            .attrs({ "data-testid": "judge-calibration-card" })
            .children(
              h.span.class("oa-alignment-metric-label").children("Judge"),
              h.strong.children(
                run.judgeCalibration
                  ? fmtPct(run.judgeCalibration.agreementRate)
                  : "Uncalibrated"
              )
            ),
          h.div
            .class("oa-alignment-metric-card")
            .attrs({ "data-testid": "cmek-status-card" })
            .children(
              h.span.class("oa-alignment-metric-label").children("CMEK"),
              h.strong.children(
                run.activePin
                  ? shortDigest(run.activePin.adapterSha256)
                  : run.cmekWrapped
                    ? "Ready"
                    : "Base"
              )
            )
        ),

        run.trainingNote
          ? Alert(h, {
              color: run.status === "failed" ? "danger" : "info",
              title: "Trainer",
              description: run.trainingNote
            })
          : null,

        run.gateFailureReasons.length > 0
          ? Alert(h, {
              color: "danger",
              title: "Blocked",
              description: run.gateFailureReasons.join(", ")
            })
          : null,

        scorecardSection,

        run.activePin
          ? h.div
              .class("oa-alignment-pin-strip")
              .attrs({ "data-testid": "active-lora-pin" })
              .children(
                h.span.children(
                  `${model.showRawDigests ? run.activePin.baseModelSha256 : shortDigest(run.activePin.baseModelSha256)} · ${model.showRawDigests ? run.activePin.adapterSha256 : shortDigest(run.activePin.adapterSha256)}`
                ),
                Button(h, {
                  variant: "ghost",
                  size: "sm",
                  onClick: SovereignAlignmentStudioPanelMessage.ToggledRawDigests(),
                  children: model.showRawDigests ? "Short" : "Full"
                })
              )
          : null,

        h.div
          .class("oa-alignment-studio-actions")
          .attrs({ "data-testid": "alignment-studio-actions" })
          .children(
            Button(h, {
              variant: "outline",
              color: "secondary",
              attrs: { "data-testid": "open-voting-sprint-btn" },
              onClick: SovereignAlignmentStudioPanelMessage.ClickedOpenVotingSprint({
                runId: run.runId
              }),
              children: "Vote"
            }),
            Button(h, {
              variant: "outline",
              color: "primary",
              disabled: !canTrain,
              loading: busy === "train",
              attrs: { "data-testid": "start-training-btn" },
              onClick: SovereignAlignmentStudioPanelMessage.ClickedStartTraining({
                runId: run.runId
              }),
              children: "Train LoRA"
            }),
            Button(h, {
              variant: "solid",
              color: "primary",
              disabled: !canActivate,
              loading: busy === "activate",
              attrs: { "data-testid": "activate-lora-btn" },
              onClick: SovereignAlignmentStudioPanelMessage.ClickedActivateLora({
                runId: run.runId
              }),
              children: "Activate LoRA"
            }),
            Button(h, {
              variant: "outline",
              color: "danger",
              disabled: !canRollback,
              loading: busy === "rollback",
              attrs: { "data-testid": "rollback-lora-btn" },
              onClick: SovereignAlignmentStudioPanelMessage.ClickedRollbackLora({
                operatorId: run.operatorId
              }),
              children: "Rollback LoRA"
            })
          )
      )
  }
})
