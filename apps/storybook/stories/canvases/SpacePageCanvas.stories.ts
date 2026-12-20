import type { Meta, StoryObj } from "@openagentsinc/storybook-effect-ui"
import {
  makeSpacePageStoryTarget,
  type SpacePageStoryArgs
} from "../../src/canvases/SpacePageCanvas.ts"

const meta: Meta<SpacePageStoryArgs> = {
  title: "Canvases & Viewers/Collaborative Pages Canvas",
  tags: ["autodocs"],
  parameters: {
    layout: "fullscreen"
  },
  render: () => makeSpacePageStoryTarget(),
  args: {
    layoutMode: "split",
    diffMode: false,
    selectedBlockId: "blk-2",
    showMagicToolbar: true
  },
  argTypes: {
    layoutMode: {
      control: { type: "select" },
      options: ["split", "standalone"],
      description: "Side-by-side paired chat + SpacePagePane vs standalone full-width document canvas"
    },
    diffMode: {
      control: { type: "boolean" },
      description: "Toggle inline red/green tracked-changes diff mode (v3 → v4)"
    },
    selectedBlockId: {
      control: { type: "select" },
      options: ["blk-1", "blk-2", "blk-3", "blk-4", "blk-5", "blk-6"],
      description: "Focused document block id"
    },
    showMagicToolbar: {
      control: { type: "boolean" },
      description: "Display floating Magic Edit AI rewrite toolbar on the selected block"
    }
  }
}

export default meta
type Story = StoryObj<SpacePageStoryArgs>

export const LiveCollaborativeCanvasWithMagicEdit: Story = {
  args: {
    layoutMode: "split",
    diffMode: false,
    selectedBlockId: "blk-2",
    showMagicToolbar: true
  }
}

export const CanvasVersionHistoryDiffView: Story = {
  args: {
    layoutMode: "split",
    diffMode: true,
    selectedBlockId: "blk-2",
    showMagicToolbar: false
  }
}

export const StandaloneFullWidthDocumentCanvas: Story = {
  args: {
    layoutMode: "standalone",
    diffMode: false,
    selectedBlockId: "blk-4",
    showMagicToolbar: true
  }
}
