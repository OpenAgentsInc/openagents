import { effectComponent, type Meta, type StoryObj } from "@openagentsinc/storybook-effect-ui"
import {
  StreamingMarkdownDirectivesShowcase,
  type StreamingMarkdownDirectivesProps
} from "../../src/platform-ui/StreamingMarkdownDirectives.ts"

const meta: Meta<StreamingMarkdownDirectivesProps> = {
  title: "Platform UI/Streaming Markdown Directives",
  tags: ["autodocs"],
  render: () => effectComponent(StreamingMarkdownDirectivesShowcase),
  args: {
    initialProgressPct: 100,
    initialHighlightedCite: null,
    selectedFileRef: null,
    benchmarkMetric: "throughput"
  },
  argTypes: {
    initialProgressPct: {
      control: { type: "range", min: 0, max: 100, step: 1 },
      description: "Stream cursor percentage through markdown + directive source"
    },
    initialHighlightedCite: {
      control: { type: "select" },
      options: [null, 1, 2, 3]
    },
    selectedFileRef: {
      control: { type: "select" },
      options: [
        null,
        "packages/ui/src/DiffView.ts#L42-L88",
        "packages/ui/src/streamingMarkdown.ts#L19-L64"
      ]
    },
    benchmarkMetric: {
      control: { type: "inline-radio" },
      options: ["throughput", "latency"]
    }
  }
}

export default meta
type Story = StoryObj<StreamingMarkdownDirectivesProps>

export const CompletedRichDirectivesAndBlocks: Story = {
  args: {
    initialProgressPct: 100,
    benchmarkMetric: "throughput"
  }
}

export const MidStreamDirectiveHoldback: Story = {
  args: {
    initialProgressPct: 72
  }
}

export const InteractiveCitationsAndFileChips: Story = {
  args: {
    initialProgressPct: 100,
    initialHighlightedCite: 1,
    selectedFileRef: "packages/ui/src/DiffView.ts#L42-L88"
  }
}
