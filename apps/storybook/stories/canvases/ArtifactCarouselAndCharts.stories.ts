import type { Meta, StoryObj } from "@openagentsinc/storybook-effect-ui"
import {
  type CarouselAndChartsStoryArgs,
  makeCarouselAndChartsStoryTarget
} from "../../src/canvases/CarouselAndCharts.ts"

const meta: Meta<CarouselAndChartsStoryArgs> = {
  title: "Canvases & Viewers/Artifact Carousel & Interactive Charts",
  tags: ["autodocs"],
  parameters: {
    layout: "fullscreen"
  },
  render: () => makeCarouselAndChartsStoryTarget(),
  args: {
    focusSection: "both",
    activeCardIndex: 0,
    sidePaneOpen: true,
    chartMode: "line",
    timeWindow: "24h",
    exportFormat: "none"
  },
  argTypes: {
    focusSection: {
      control: { type: "select" },
      options: ["both", "carousel", "chart"],
      description: "Display both the Artifact Card Carousel and Visualize Chart or isolate either"
    },
    activeCardIndex: {
      control: { type: "range", min: 0, max: 4, step: 1 },
      description: "Selected artifact card index (0..4)"
    },
    sidePaneOpen: {
      control: { type: "boolean" },
      description: "Open the live Side-Pane Artifact Preview drawer"
    },
    chartMode: {
      control: { type: "select" },
      options: ["line", "stacked_bar", "latency_quantiles"],
      description: "Active Visualize SVG chart mode"
    },
    timeWindow: {
      control: { type: "select" },
      options: ["24h", "7d", "30d"],
      description: "Aggregation time window"
    },
    exportFormat: {
      control: { type: "select" },
      options: ["none", "csv", "svg"],
      description: "Toggle inline CSV or SVG export payload drawer"
    }
  }
}

export default meta
type Story = StoryObj<CarouselAndChartsStoryArgs>

export const ArtifactCardCarouselDeck: Story = {
  args: {
    focusSection: "carousel",
    activeCardIndex: 0,
    sidePaneOpen: true,
    chartMode: "line",
    timeWindow: "24h",
    exportFormat: "none"
  }
}

export const InteractiveVisualizeMultiSeriesChart: Story = {
  args: {
    focusSection: "chart",
    activeCardIndex: 2,
    sidePaneOpen: false,
    chartMode: "line",
    timeWindow: "24h",
    exportFormat: "none"
  }
}

export const StackedLatencyAndThroughputChart: Story = {
  args: {
    focusSection: "both",
    activeCardIndex: 2,
    sidePaneOpen: false,
    chartMode: "stacked_bar",
    timeWindow: "7d",
    exportFormat: "csv"
  }
}
