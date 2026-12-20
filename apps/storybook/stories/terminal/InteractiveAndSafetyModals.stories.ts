import type { Meta, StoryObj } from "@openagentsinc/storybook-effect-ui"
import { makeTuiStoryTarget } from "../../src/tui/TuiSceneStage.ts"
import { baseTuiArgTypes, tuiRowsArgType } from "../../src/tui/storyHelpers.ts"

type InteractiveModalOption =
  | "question"
  | "elicitation"
  | "btw"
  | "help"
  | "shortcuts"
  | "permissions"
  | "terminal_setup"

type SafetyDialogOption =
  | "trust"
  | "bypass_permissions"
  | "invalid_settings"
  | "mcp_multiselect"
  | "worktree_exit"

type InteractiveAndSafetyStoryArgs = {
  theme: string
  cols: number
  rows: number
  modal: InteractiveModalOption
  dialog: SafetyDialogOption
}

const INTERACTIVE_MODAL_OPTIONS: ReadonlyArray<InteractiveModalOption> = [
  "question",
  "elicitation",
  "btw",
  "help",
  "shortcuts",
  "permissions",
  "terminal_setup"
]

const SAFETY_DIALOG_OPTIONS: ReadonlyArray<SafetyDialogOption> = [
  "trust",
  "bypass_permissions",
  "invalid_settings",
  "mcp_multiselect",
  "worktree_exit"
]

const meta: Meta<InteractiveAndSafetyStoryArgs> = {
  title: "Terminal/Modals/InteractiveAndSafetyModals",
  tags: ["autodocs"],
  parameters: {
    layout: "fullscreen"
  },
  argTypes: {
    ...baseTuiArgTypes({ min: 72, max: 140, step: 4 }),
    rows: tuiRowsArgType(22, 48, 2),
    modal: {
      control: { type: "select" },
      options: [...INTERACTIVE_MODAL_OPTIONS],
      description: "Active interactive Q&A, help, permissions, or terminal setup modal"
    },
    dialog: {
      control: { type: "select" },
      options: [...SAFETY_DIALOG_OPTIONS],
      description: "Active blocking workspace trust or safety guard dialog"
    }
  },
  args: {
    theme: "darklit",
    cols: 108,
    rows: 34,
    modal: "question",
    dialog: "trust"
  },
  render: () =>
    makeTuiStoryTarget("tui-interactive-and-help-modals", {
      title: "Psionic Code — Interactive Q&A, Help & Safety Modals",
      interactive: true
    })
}

export default meta
type Story = StoryObj<InteractiveAndSafetyStoryArgs>

export const QuestionModal: Story = {
  args: {
    modal: "question"
  },
  render: () =>
    makeTuiStoryTarget("tui-interactive-and-help-modals", {
      title: "ask_user_question — Tabbed Q&A & Markdown Preview",
      interactive: true
    })
}

export const McpElicitationModal: Story = {
  args: {
    modal: "elicitation"
  },
  render: () =>
    makeTuiStoryTarget("tui-interactive-and-help-modals", {
      title: "MCP Elicitation — Schema-Validated Form Input",
      interactive: true
    })
}

export const BtwSideThreadModal: Story = {
  args: {
    modal: "btw"
  },
  render: () =>
    makeTuiStoryTarget("tui-interactive-and-help-modals", {
      title: "/btw — Ephemeral Side-Question Overlay",
      interactive: true
    })
}

export const HelpModal: Story = {
  args: {
    modal: "help"
  },
  render: () =>
    makeTuiStoryTarget("tui-interactive-and-help-modals", {
      title: "/help — General, Slash Commands & Custom Skills",
      interactive: true
    })
}

export const ShortcutOverlay: Story = {
  args: {
    modal: "shortcuts"
  },
  render: () =>
    makeTuiStoryTarget("tui-interactive-and-help-modals", {
      title: "? — Multi-Column Instant Keyboard Shortcuts",
      interactive: true
    })
}

export const PermissionsModal: Story = {
  args: {
    modal: "permissions"
  },
  render: () =>
    makeTuiStoryTarget("tui-interactive-and-help-modals", {
      title: "/permissions — Allow / Ask / Deny Rules & Mode Gate",
      interactive: true
    })
}

export const TerminalSetupModal: Story = {
  args: {
    modal: "terminal_setup"
  },
  render: () =>
    makeTuiStoryTarget("tui-interactive-and-help-modals", {
      title: "/terminal-setup — Terminal Capability & Keybinding Wizard",
      interactive: true
    })
}

export const WorkspaceTrustDialog: Story = {
  args: {
    cols: 96,
    rows: 28,
    dialog: "trust"
  },
  render: () =>
    makeTuiStoryTarget("tui-safety-and-trust-dialogs", {
      title: "Workspace Trust Gate — Untrusted Repo Risk Inspection",
      interactive: true
    })
}

export const BypassPermissionsGuard: Story = {
  args: {
    cols: 96,
    rows: 24,
    dialog: "bypass_permissions"
  },
  render: () =>
    makeTuiStoryTarget("tui-safety-and-trust-dialogs", {
      title: "Safety Guard — Enter bypassPermissions Confirmation",
      interactive: true
    })
}

export const InvalidSettingsGuard: Story = {
  args: {
    cols: 96,
    rows: 28,
    dialog: "invalid_settings"
  },
  render: () =>
    makeTuiStoryTarget("tui-safety-and-trust-dialogs", {
      title: "Safety Guard — Malformed & Rejected Settings Recovery",
      interactive: true
    })
}

export const McpMultiselectGuard: Story = {
  args: {
    cols: 96,
    rows: 26,
    dialog: "mcp_multiselect"
  },
  render: () =>
    makeTuiStoryTarget("tui-safety-and-trust-dialogs", {
      title: "Safety Guard — Discovered Project MCP Server Approval",
      interactive: true
    })
}

export const WorktreeExitGuard: Story = {
  args: {
    cols: 96,
    rows: 28,
    dialog: "worktree_exit"
  },
  render: () =>
    makeTuiStoryTarget("tui-safety-and-trust-dialogs", {
      title: "Safety Guard — Dirty Git Worktree Exit Prompt",
      interactive: true
    })
}
