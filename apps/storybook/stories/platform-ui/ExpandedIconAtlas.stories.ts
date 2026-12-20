import { effectComponent, type Meta, type StoryObj } from "@openagentsinc/storybook-effect-ui"
import {
  ATLAS_CATEGORIES,
  IconAtlasShowcase,
  type IconAtlasProps
} from "../../src/platform-ui/IconAtlas.ts"

const meta: Meta<IconAtlasProps> = {
  title: "Platform UI/Icon Atlas",
  tags: ["autodocs"],
  render: () => effectComponent(IconAtlasShowcase),
  args: {
    initialCategory: "All",
    pairedCategory: "none",
    iconSize: 20,
    strokeWidth: 1.5,
    initialQuery: ""
  },
  argTypes: {
    initialCategory: {
      control: { type: "select" },
      options: [...ATLAS_CATEGORIES]
    },
    pairedCategory: {
      control: { type: "select" },
      options: [
        "none",
        "IDE & Code",
        "Git & Terminal",
        "Connectors & MCP",
        "File Types",
        "Media & Voice",
        "Layout & Chrome",
        "Arrows & Status"
      ]
    },
    iconSize: {
      control: { type: "inline-radio" },
      options: [14, 16, 20, 24]
    },
    strokeWidth: {
      control: { type: "select" },
      options: [1.25, 1.5, 1.75, 2]
    },
    initialQuery: {
      control: { type: "text" }
    }
  }
}

export default meta
type Story = StoryObj<IconAtlasProps>

export const InteractiveIconExplorer: Story = {
  args: {
    initialCategory: "All",
    pairedCategory: "none",
    iconSize: 20,
    strokeWidth: 1.5
  }
}

export const IdeGitAndTerminalGlyphs: Story = {
  args: {
    initialCategory: "IDE & Code",
    pairedCategory: "Git & Terminal",
    iconSize: 20,
    strokeWidth: 1.5
  }
}

export const ConnectorsAndFileTypeGlyphs: Story = {
  args: {
    initialCategory: "Connectors & MCP",
    pairedCategory: "File Types",
    iconSize: 20,
    strokeWidth: 1.5
  }
}

export const MediaVoiceAndWindowChromeGlyphs: Story = {
  args: {
    initialCategory: "Media & Voice",
    pairedCategory: "Layout & Chrome",
    iconSize: 20,
    strokeWidth: 1.5
  }
}
