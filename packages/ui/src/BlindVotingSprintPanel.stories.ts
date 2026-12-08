import { Effect } from "effect"
import { BlindVotingSprintPanel } from "./BlindVotingSprintPanel.ts"
import { control, defineStories } from "./library/story.ts"

const SAMPLE_BALLOT = {
  pairId: "pair_001",
  snapshotId: "snap_042",
  channelLabel: "#eng-releases",
  threadSummary: "Deciding whether to ship the cache hotfix before Friday freeze",
  threadMessages: [
    {
      authorLabel: "Teammate 1 (Infra)",
      timestampLabel: "10:12",
      text: "p99 latency on the west cluster is up 140ms since last night's deploy."
    },
    {
      authorLabel: "Teammate 2 (Backend)",
      timestampLabel: "10:15",
      text: "Root cause is missing LRU eviction on session tokens; fix is 18 lines and passes integration tests."
    }
  ],
  optionA: {
    slotToken: "slot_a_9f81a2",
    text: "Ship it now behind the canary ring — west p99 is already user-visible and the diff is tiny. Defer to @infra-lead if you want to hold for full soak."
  },
  optionB: {
    slotToken: "slot_b_3c10d4",
    text: "Great summary of the thread! To recap, Teammate 1 saw 140ms latency and Teammate 2 found an LRU issue. Let's hold off and test further before deciding."
  }
} as const

export default defineStories({
  group: "Patterns",
  title: "BlindVotingSprintPanel",
  status: "stable",
  layout: "fill",
  args: {
    completed: control.boolean(false),
    submitting: control.boolean(false)
  },
  render: (h, args, ctx) =>
    BlindVotingSprintPanel(h, {
      key: `${ctx.key}-blind-voting`,
      props: {
        operatorName: "Nova (Product Eng)",
        ballot: args.completed ? null : SAMPLE_BALLOT,
        progress: {
          runId: "alr_story_01",
          voterVotesCast: args.completed ? 40 : 32,
          voterTargetVotes: 40,
          teamVotesCollected: args.completed ? 400 : 348,
          teamTargetVotes: 400,
          estimatedMinutesRemaining: args.completed ? 0 : 2
        },
        submitting: args.submitting
      },
      onEmit: {
        Voted: ({ pairId, choice }) => ctx.action("Voted", `${pairId}:${choice}`)
      }
    }),
  stories: {
    ActiveSprint: {
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.expect(Locator.testId("blind-option-a")).toExist()
          yield* play.expect(Locator.testId("blind-option-b")).toExist()
          yield* play.keydown(Locator.testId("blind-voting-sprint"), "j")
          yield* play.expect(Locator.testId("last-vote-status")).toHaveText(
            "Last vote: Preferred Option A"
          )
          yield* play
            .expect(Locator.testId("library-story"))
            .toHaveAttribute("data-last-action", "Voted pair_001:prefer_a")
        })
    },
    Completed: {
      args: { completed: true }
    },
    Submitting: {
      args: { submitting: true }
    }
  }
})
