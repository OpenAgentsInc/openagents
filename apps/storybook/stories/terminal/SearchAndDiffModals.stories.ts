import type { Meta, StoryObj } from "@openagentsinc/storybook-effect-ui"
import { makeTuiStoryTarget } from "../../src/tui/TuiSceneStage.ts"
import { baseTuiArgTypes, tuiRowsArgType } from "../../src/tui/storyHelpers.ts"

interface SearchAndDiffModalsStoryArgs {
  readonly theme: string
  readonly cols: number
  readonly rows: number
  readonly modal: "diff" | "rewind" | "export" | "global" | "history"
  readonly query: string
  readonly viewMode: "auto" | "unified" | "split"
  readonly rewindStep: "select-turn" | "select-action"
  readonly exportTab: "options" | "preview"
  readonly category: "all" | "commands" | "files" | "sessions" | "skills" | "mcp"
  readonly historyTab: "all" | "prompt" | "bash" | "command"
}

const meta: Meta<SearchAndDiffModalsStoryArgs> = {
  title: "Terminal/Modals/SearchAndDiffModals",
  tags: ["autodocs"],
  render: () =>
    makeTuiStoryTarget("tui-diff-and-rewind-modals", {
      title: "Search, Diff, Rewind & Export Modals",
      interactive: true
    }),
  args: {
    theme: "darklit",
    cols: 104,
    rows: 28,
    modal: "diff",
    query: "",
    viewMode: "auto",
    rewindStep: "select-turn",
    exportTab: "options",
    category: "all",
    historyTab: "all"
  },
  argTypes: {
    ...baseTuiArgTypes({ min: 68, max: 152, step: 4 }),
    rows: tuiRowsArgType(18, 46, 2),
    modal: {
      control: { type: "select" },
      options: ["diff", "rewind", "export", "global", "history"],
      description:
        "Modal surface (/diff viewer, /rewind checkpoint restore, /export modal, Ctrl+P global search, or Ctrl+R history search)"
    },
    query: {
      control: { type: "text" },
      description: "Fuzzy search query for Global Search or Ctrl+R History Search"
    },
    viewMode: {
      control: { type: "select" },
      options: ["auto", "unified", "split"],
      description: "Diff layout mode when modal is diff"
    },
    rewindStep: {
      control: { type: "select" },
      options: ["select-turn", "select-action"],
      description: "Two-step checkpoint rewind stage when modal is rewind"
    },
    exportTab: {
      control: { type: "select" },
      options: ["options", "preview"],
      description: "Active tab when modal is export"
    },
    category: {
      control: { type: "select" },
      options: ["all", "commands", "files", "sessions", "skills", "mcp"],
      description: "Category filter tab when modal is global"
    },
    historyTab: {
      control: { type: "select" },
      options: ["all", "prompt", "bash", "command"],
      description: "History mode filter tab when modal is history"
    }
  }
}

export default meta
type Story = StoryObj<SearchAndDiffModalsStoryArgs>

export const MultiFileTurnDiffViewer: Story = {
  args: {
    modal: "diff",
    viewMode: "unified"
  }
}

export const SplitSideBySideDiffViewer: Story = {
  args: {
    modal: "diff",
    cols: 128,
    viewMode: "split"
  }
}

export const RewindCheckpointTimeline: Story = {
  args: {
    modal: "rewind",
    rewindStep: "select-turn"
  }
}

export const RewindRestoreModeActions: Story = {
  args: {
    modal: "rewind",
    rewindStep: "select-action"
  }
}

export const ExportConversationOptions: Story = {
  args: {
    modal: "export",
    exportTab: "options"
  }
}

export const ExportConversationMarkdownPreview: Story = {
  args: {
    modal: "export",
    exportTab: "preview"
  }
}

export const GlobalSearchAllCategories: Story = {
  render: () =>
    makeTuiStoryTarget("tui-global-and-history-search-modals", {
      title: "Global Fuzzy Search Palette (Ctrl+P)",
      interactive: true,
      showCursor: true
    }),
  args: {
    modal: "global",
    category: "all",
    query: ""
  }
}

export const GlobalSearchWorkspaceFiles: Story = {
  render: () =>
    makeTuiStoryTarget("tui-global-and-history-search-modals", {
      title: "Global Search · Workspace Files",
      interactive: true,
      showCursor: true
    }),
  args: {
    modal: "global",
    category: "files",
    query: "Modal"
  }
}

export const GlobalSearchSkillsAndMcp: Story = {
  render: () =>
    makeTuiStoryTarget("tui-global-and-history-search-modals", {
      title: "Global Search · Skills",
      interactive: true,
      showCursor: true
    }),
  args: {
    modal: "global",
    category: "skills",
    query: ""
  }
}

export const HistorySearchCtrlR: Story = {
  render: () =>
    makeTuiStoryTarget("tui-global-and-history-search-modals", {
      title: "Deduplicated History Search (Ctrl+R)",
      interactive: true,
      showCursor: true
    }),
  args: {
    modal: "history",
    historyTab: "all",
    query: ""
  }
}

export const HistorySearchBashCommands: Story = {
  render: () =>
    makeTuiStoryTarget("tui-global-and-history-search-modals", {
      title: "History Search · !Bash Commands",
      interactive: true,
      showCursor: true
    }),
  args: {
    modal: "history",
    historyTab: "bash",
    query: "test"
  }
}
