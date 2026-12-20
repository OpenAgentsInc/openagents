import type { Meta, StoryObj } from "@openagentsinc/storybook-effect-ui"
import {
  CodeReviewAndScrubRail,
  type DiffLayoutMode,
  type ReviewStageMode
} from "../../src/workbench/CodeReviewAndScrubRail.ts"
import { makeWorkbenchStoryTarget } from "../../src/workbench/workbenchStyles.ts"

interface DiffReviewAndScrubStoryArgs extends Record<string, unknown> {
  readonly stageMode: ReviewStageMode
  readonly diffLayout: DiffLayoutMode
  readonly unchangedFoldExpanded: boolean
  readonly initialLspSymbol: "none" | "SessionRunner" | "LayerNode" | "Deferred<SteeringOutcome>"
  readonly initialActiveTurn: number
}

const meta: Meta<DiffReviewAndScrubStoryArgs> = {
  title: "Workbench/Diff Review Comments, LSP Hover & TurnScrubRail",
  tags: ["autodocs"],
  parameters: {
    layout: "fullscreen"
  },
  args: {
    stageMode: "diff-review",
    diffLayout: "unified",
    unchangedFoldExpanded: false,
    initialLspSymbol: "Deferred<SteeringOutcome>",
    initialActiveTurn: 14
  },
  argTypes: {
    stageMode: {
      control: { type: "inline-radio" },
      options: ["diff-review", "turn-scrub-rail"],
      description: "Switch between Interactive Diff Review + LSP Hover vs 18-Turn Scrub Minimap"
    },
    diffLayout: {
      control: { type: "inline-radio" },
      options: ["unified", "split"],
      description: "Unified vs Split side-by-side diff presentation"
    },
    unchangedFoldExpanded: {
      control: { type: "boolean" },
      description: "Expand the 24 hidden unchanged context lines (L18–L41) in-place"
    },
    initialLspSymbol: {
      control: { type: "select" },
      options: ["none", "SessionRunner", "LayerNode", "Deferred<SteeringOutcome>"],
      description: "Highlighted identifier token inspected in the tsserver LSP popover"
    },
    initialActiveTurn: {
      control: { type: "range", min: 1, max: 18, step: 1 },
      description: "Active turn index in the 18-turn right-edge TurnScrubRail minimap"
    }
  },
  render: () =>
    makeWorkbenchStoryTarget<DiffReviewAndScrubStoryArgs>(CodeReviewAndScrubRail, (args) => ({
      stageMode: args.stageMode ?? "diff-review",
      diffLayout: args.diffLayout ?? "unified",
      unchangedFoldExpanded: args.unchangedFoldExpanded ?? false,
      initialLspSymbol: args.initialLspSymbol ?? "Deferred<SteeringOutcome>",
      initialActiveTurn: args.initialActiveTurn ?? 14
    }))
}

export default meta
type Story = StoryObj<DiffReviewAndScrubStoryArgs>

export const InlineDiffReviewCommentsAndLspHover: Story = {
  args: {
    stageMode: "diff-review",
    diffLayout: "unified",
    unchangedFoldExpanded: false,
    initialLspSymbol: "Deferred<SteeringOutcome>"
  }
}

export const ExpandableUnchangedDiffFolds: Story = {
  args: {
    stageMode: "diff-review",
    diffLayout: "split",
    unchangedFoldExpanded: true,
    initialLspSymbol: "SessionRunner"
  }
}

export const RightEdgeTurnScrubMinimap: Story = {
  args: {
    stageMode: "turn-scrub-rail",
    initialActiveTurn: 14
  }
}
