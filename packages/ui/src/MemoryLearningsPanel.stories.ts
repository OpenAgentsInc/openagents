import { Effect } from "effect"
import { control, defineStories } from "./library/story.ts"
import {
  MemoryLearningsPanel,
  type MemoryLearningRuleItem
} from "./MemoryLearningsPanel.ts"

const SAMPLE_RULES: ReadonlyArray<MemoryLearningRuleItem> = [
  {
    factId: "mem_exec_concise_01",
    scope: "user",
    ownerKey: "op_nova",
    key: "exec_update_format",
    text: "Lead executive Slack updates with a 3-bullet delta summary before attaching trace links.",
    state: "current",
    predicate: {
      audiences: ["exec"],
      surfaces: ["slack_channel"],
      taskKinds: ["status_update"],
      channelIds: ["#leadership-weekly"],
      confidence: 0.92,
      inferredWhy: "Exec readers skimmed past full stack traces in #leadership-weekly.",
      evidenceEventIds: ["ev_edit_101", "ev_react_104"],
      feedbackKind: "implicit_draft_diff",
      generalizationScope: "predicate_scoped"
    },
    evidenceLinks: [
      {
        id: "ev_edit_101",
        label: "Diff #101",
        href: "/chat?evidence=ev_edit_101"
      },
      {
        id: "ev_react_104",
        label: "Thread #104"
      }
    ],
    updatedMs: 1_765_200_000_000
  },
  {
    factId: "mem_incident_timeline_02",
    scope: "team",
    ownerKey: "team_core",
    key: "incident_utc_timestamps",
    text: "Always format incident postmortem timestamps in UTC with commit SHA links.",
    state: "conflict",
    predicate: {
      audiences: ["ic_peer", "cross_functional"],
      surfaces: ["incident_war_room", "team_doc"],
      taskKinds: ["incident_response"],
      channelIds: ["#inc-prod"],
      confidence: 0.74,
      inferredWhy: "Two regional responders edited UTC back to local PT during handoff.",
      evidenceEventIds: ["ev_doc_208"],
      feedbackKind: "explicit_correction",
      generalizationScope: "team_wide"
    },
    updatedMs: 1_765_200_500_000
  },
  {
    factId: "mem_unscoped_note_03",
    scope: "project",
    ownerKey: "prj_core",
    key: "pnpm_filter_preference",
    text: "Prefer targeted vitest runs over full workspace rebuilds during inner-loop iteration.",
    state: "current",
    updatedMs: 1_765_201_000_000
  }
]

export default defineStories({
  group: "Patterns",
  title: "MemoryLearningsPanel",
  covers: ["MemoryLearningsPanel"],
  status: "stable",
  layout: "fill",
  args: {
    empty: control.boolean(false),
    busy: control.boolean(false)
  },
  render: (h, args, ctx) =>
    MemoryLearningsPanel(h, {
      key: `${ctx.key}-memory-learnings`,
      props: {
        operatorName: "Nova (Product Eng)",
        rules: args.empty ? [] : SAMPLE_RULES,
        busyFactId: args.busy ? "mem_exec_concise_01" : null,
        nowMs: 1_765_202_000_000
      },
      onEmit: {
        RequestedNarrowScope: ({ factId }) => ctx.action("Narrow", factId),
        RequestedBroadenScope: ({ factId }) => ctx.action("Broaden", factId),
        RequestedForgetRule: ({ factId }) => ctx.action("Forget", factId),
        RequestedOpenEvidence: ({ evidenceId }) => ctx.action("OpenEvidence", evidenceId)
      }
    }),
  stories: {
    Default: {
      play: ({ play, Locator }) =>
        Effect.gen(function* () {
          yield* play.expect(Locator.testId("memory-learnings-panel")).toExist()
          yield* play.expect(Locator.testId("memory-learning-card-mem_exec_concise_01")).toExist()
          yield* play.expect(Locator.testId("memory-learning-card-mem_incident_timeline_02")).toExist()
          yield* play.click(Locator.testId("memory-narrow-mem_exec_concise_01"))
          yield* play
            .expect(Locator.testId("library-story"))
            .toHaveAttribute("data-last-action", "Narrow mem_exec_concise_01")
        })
    },
    BusyRule: {
      args: { busy: true }
    },
    Empty: {
      args: { empty: true }
    }
  }
})
