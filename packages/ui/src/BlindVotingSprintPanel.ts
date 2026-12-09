/**
 * Keyboard-driven Blind Team Voting Sprint UI (`@effect/ui`, Operators Phase O5 #14567).
 *
 * Implements `docs/pro/COMPANY_ALIGNED_OPERATORS_SPEC.md` §11.3:
 *  - Shows anonymized thread context + two side-by-side candidate replies (`Option A` vs `Option B`)
 *    with zero model names or human-real markers revealed.
 *  - Hotkeys: `j` = Prefer A, `k` = Prefer B, `t` = Tie/Equally Good, `s` = Skip/Bad Question.
 *  - Progress bar (`voterVotesCast / voterTargetVotes votes · ~N min remaining`)
 *    + live team counter (`teamVotesCollected / teamTargetVotes team votes collected`).
 */
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import {
  BlindVoteChoice,
  BlindVotingBallot,
  BlindVotingProgress
} from "@openagentsinc/shared/company-alignment.ts"
import { Badge } from "./Badge.ts"
import { Button } from "./Button.ts"
import { EmptyMessage } from "./EmptyMessage.ts"
import { Kbd } from "./Kbd.ts"

export const BLIND_VOTING_HOTKEYS = {
  j: "prefer_a",
  k: "prefer_b",
  t: "tie",
  s: "skip"
} as const satisfies Record<string, BlindVoteChoice>

/**
 * Maps a keyboard key to a blind pairwise vote choice (`j`, `k`, `t`, `s`).
 * Case-insensitive; returns `null` for unrecognized keys.
 */
export const mapBlindVotingHotkey = (key: string): BlindVoteChoice | null => {
  const lower = key.toLowerCase()
  if (lower === "j") return "prefer_a"
  if (lower === "k") return "prefer_b"
  if (lower === "t") return "tie"
  if (lower === "s") return "skip"
  return null
}

export const BlindVotingSprintPanelProps = Schema.Struct({
  operatorName: Schema.String,
  ballot: Schema.NullOr(BlindVotingBallot),
  progress: BlindVotingProgress,
  submitting: Schema.optional(Schema.Boolean),
  lastSubmittedChoice: Schema.optional(Schema.NullOr(BlindVoteChoice))
})
export type BlindVotingSprintPanelProps = typeof BlindVotingSprintPanelProps.Type

export const BlindVotingSprintPanelModel = Schema.Struct({
  lastChoice: Schema.NullOr(BlindVoteChoice),
  lastPairId: Schema.NullOr(Schema.String)
})
export type BlindVotingSprintPanelModel = typeof BlindVotingSprintPanelModel.Type

export const BlindVotingSprintPanelMessage = UiSchema.TaggedEnum({
  CastVote: { pairId: Schema.String, choice: BlindVoteChoice }
})
export type BlindVotingSprintPanelMessage = typeof BlindVotingSprintPanelMessage.Type

export const BlindVotingSprintPanelEvents = UiSchema.TaggedEnum({
  Voted: { pairId: Schema.String, choice: BlindVoteChoice }
})
export type BlindVotingSprintPanelEvents = typeof BlindVotingSprintPanelEvents.Type

const clampPercent = (num: number, den: number): number => {
  if (den <= 0) return 0
  return Math.max(0, Math.min(100, Math.round((num / den) * 100)))
}

const choiceLabel = (choice: BlindVoteChoice): string => {
  switch (choice) {
    case "prefer_a":
      return "Preferred Option A"
    case "prefer_b":
      return "Preferred Option B"
    case "tie":
      return "Marked Tie"
    case "skip":
      return "Skipped"
  }
}

export const BlindVotingSprintPanel = Html.component({
  name: "BlindVotingSprintPanel",
  props: BlindVotingSprintPanelProps,
  model: BlindVotingSprintPanelModel,
  message: BlindVotingSprintPanelMessage,
  events: BlindVotingSprintPanelEvents,
  restore: false
}).make({
  init: () => ({
    lastChoice: null,
    lastPairId: null
  }),
  update: {
    CastVote: ($, { pairId, choice }) =>
      $.evolve({ lastChoice: choice, lastPairId: pairId }).emit(
        BlindVotingSprintPanelEvents.Voted({ pairId, choice })
      )
  },
  view: (h, model) => {
    const props = h.props
    const ballot = props.ballot
    const progress = props.progress
    const submitting = props.submitting === true
    const voterPct = clampPercent(progress.voterVotesCast, progress.voterTargetVotes)
    const teamPct = clampPercent(progress.teamVotesCollected, progress.teamTargetVotes)
    const lastChoice = props.lastSubmittedChoice ?? model.lastChoice

    const root = h.section
      .class("oa-alignment-voting-sprint")
      .attrs({
        tabindex: "0",
        role: "region",
        "aria-label": `Blind Team Voting Sprint — ${props.operatorName}`,
        "data-testid": "blind-voting-sprint"
      })
      .on(
        "keydown",
        ({ key, alt, ctrl, meta }) => {
          if (submitting || !ballot || alt || ctrl || meta) return undefined
          const mapped = mapBlindVotingHotkey(key)
          return mapped !== null
            ? BlindVotingSprintPanelMessage.CastVote({
                pairId: ballot.pairId,
                choice: mapped
              })
            : undefined
        },
        { preventDefault: true }
      )

    const header = h.header.class("oa-alignment-voting-header").children(
      h.div.class("oa-alignment-voting-title-row").children(
        h.h2.class("oa-alignment-voting-title").children(`Blind Voting Sprint · ${props.operatorName}`),
        Badge(h, {
          color: "info",
          children: "Double-blind · No model names"
        })
      ),
      h.div
        .class("oa-alignment-voting-progress")
        .attrs({ "data-testid": "blind-voting-progress" })
        .children(
          h.div.class("oa-alignment-voting-progress-row").children(
            h.span
              .attrs({ "data-testid": "voter-progress-label" })
              .children(
                `${progress.voterVotesCast} / ${progress.voterTargetVotes} votes · ~${progress.estimatedMinutesRemaining} min remaining`
              ),
            h.span
              .attrs({ "data-testid": "team-progress-label" })
              .children(
                `${progress.teamVotesCollected} / ${progress.teamTargetVotes} team votes collected (${teamPct}%)`
              )
          ),
          h.div
            .class("oa-alignment-progress-track")
            .attrs({
              role: "progressbar",
              "aria-valuenow": String(progress.voterVotesCast),
              "aria-valuemin": "0",
              "aria-valuemax": String(progress.voterTargetVotes),
              "data-testid": "voter-progress-bar"
            })
            .children(
              h.div
                .class("oa-alignment-progress-fill")
                .attrs({ style: `width: ${voterPct}%` })
            )
        ),
      lastChoice !== null
        ? h.p
            .class("oa-alignment-last-vote")
            .attrs({ "data-testid": "last-vote-status" })
            .children(`Last vote: ${choiceLabel(lastChoice)}`)
        : null
    )

    if (!ballot) {
      return root.children(
        header,
        EmptyMessage(h, {
          title: "Voting sprint complete",
          description:
            "All assigned double-blind pairs for this run are complete. Calibrate ColleagueJudge to unlock Sovereign LoRA training."
        })
      )
    }

    const threadContext = h.div
      .class("oa-alignment-thread-card")
      .attrs({ "data-testid": "blind-ballot-thread" })
      .children(
        h.div.class("oa-alignment-thread-meta").children(
          Badge(h, { color: "secondary", children: ballot.channelLabel }),
          h.span.class("oa-alignment-thread-summary").children(ballot.threadSummary)
        ),
        h.ul.class("oa-alignment-thread-messages").children(
          ...ballot.threadMessages.map((msg, idx) =>
            h.li
              .key(`msg-${idx}`)
              .class("oa-alignment-thread-message")
              .children(
                h.span.class("oa-alignment-thread-author").children(msg.authorLabel),
                h.span.class("oa-alignment-thread-time").children(msg.timestampLabel),
                h.p.class("oa-alignment-thread-body").children(msg.text)
              )
          )
        )
      )

    const optionCards = h.div
      .class("oa-alignment-options-grid")
      .attrs({ "data-testid": "blind-ballot-options" })
      .children(
        h.article
          .class("oa-alignment-option-card")
          .attrs({ "data-testid": "blind-option-a", "data-slot": ballot.optionA.slotToken })
          .children(
            h.header.class("oa-alignment-option-header").children(
              h.h3.children("Option A"),
              Kbd(h, "j")
            ),
            h.p.class("oa-alignment-option-body").children(ballot.optionA.text)
          ),
        h.article
          .class("oa-alignment-option-card")
          .attrs({ "data-testid": "blind-option-b", "data-slot": ballot.optionB.slotToken })
          .children(
            h.header.class("oa-alignment-option-header").children(
              h.h3.children("Option B"),
              Kbd(h, "k")
            ),
            h.p.class("oa-alignment-option-body").children(ballot.optionB.text)
          )
      )

    const actionBar = h.div
      .class("oa-alignment-vote-actions")
      .attrs({ "data-testid": "blind-vote-actions" })
      .children(
        Button(h, {
          variant: "solid",
          color: "primary",
          disabled: submitting,
          loading: submitting && (lastChoice === "prefer_a" || lastChoice === null),
          attrs: { "data-testid": "vote-prefer-a" },
          onClick: BlindVotingSprintPanelMessage.CastVote({
            pairId: ballot.pairId,
            choice: "prefer_a"
          }),
          children: h.span.children("Prefer A ", Kbd(h, "j"))
        }),
        Button(h, {
          variant: "solid",
          color: "primary",
          disabled: submitting,
          loading: submitting && lastChoice === "prefer_b",
          attrs: { "data-testid": "vote-prefer-b" },
          onClick: BlindVotingSprintPanelMessage.CastVote({
            pairId: ballot.pairId,
            choice: "prefer_b"
          }),
          children: h.span.children("Prefer B ", Kbd(h, "k"))
        }),
        Button(h, {
          variant: "outline",
          color: "secondary",
          disabled: submitting,
          attrs: { "data-testid": "vote-tie" },
          onClick: BlindVotingSprintPanelMessage.CastVote({
            pairId: ballot.pairId,
            choice: "tie"
          }),
          children: h.span.children("Tie ", Kbd(h, "t"))
        }),
        Button(h, {
          variant: "ghost",
          color: "secondary",
          disabled: submitting,
          attrs: { "data-testid": "vote-skip" },
          onClick: BlindVotingSprintPanelMessage.CastVote({
            pairId: ballot.pairId,
            choice: "skip"
          }),
          children: h.span.children("Skip ", Kbd(h, "s"))
        })
      )

    return root.children(header, threadContext, optionCards, actionBar)
  }
})
