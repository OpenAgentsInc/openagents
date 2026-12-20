import type { Meta, StoryObj } from "@openagentsinc/storybook-effect-ui"
import { makeTuiStoryTarget } from "../../src/tui/TuiSceneStage.ts"
import { baseTuiArgTypes, tuiRowsArgType } from "../../src/tui/storyHelpers.ts"

type WorkspaceModalOption =
  | "agents"
  | "skills"
  | "hooks"
  | "mcp"
  | "models_manager"
  | "model_upgrade"

type WorkspaceModalsStoryArgs = {
  theme: string
  cols: number
  rows: number
  modal: WorkspaceModalOption
}

const WORKSPACE_MODAL_OPTIONS: ReadonlyArray<WorkspaceModalOption> = [
  "agents",
  "skills",
  "hooks",
  "mcp",
  "models_manager",
  "model_upgrade"
]

const meta: Meta<WorkspaceModalsStoryArgs> = {
  title: "Terminal/Modals/WorkspaceModals",
  tags: ["autodocs"],
  parameters: {
    layout: "fullscreen"
  },
  argTypes: {
    ...baseTuiArgTypes({ min: 72, max: 140, step: 4 }),
    rows: tuiRowsArgType(22, 48, 2),
    modal: {
      control: { type: "select" },
      options: [...WORKSPACE_MODAL_OPTIONS],
      description: "Active Psionic Code workspace management modal"
    }
  },
  args: {
    theme: "darklit",
    cols: 108,
    rows: 34,
    modal: "agents"
  },
  render: () =>
    makeTuiStoryTarget("tui-workspace-modals", {
      title: "Psionic Code — Workspace Management Modals",
      interactive: true
    })
}

export default meta
type Story = StoryObj<WorkspaceModalsStoryArgs>

export const AgentsModal: Story = {
  args: {
    modal: "agents"
  },
  render: () =>
    makeTuiStoryTarget("tui-workspace-modals", {
      title: "/agents — Subagent Browser & Create Wizard",
      interactive: true
    })
}

export const SkillsModal: Story = {
  args: {
    modal: "skills"
  },
  render: () =>
    makeTuiStoryTarget("tui-workspace-modals", {
      title: "/skills — Scoped Skill Browser & Preview",
      interactive: true
    })
}

export const HooksModal: Story = {
  args: {
    modal: "hooks"
  },
  render: () =>
    makeTuiStoryTarget("tui-workspace-modals", {
      title: "/hooks — Lifecycle Hooks & Dry-Run Inspector",
      interactive: true
    })
}

export const McpManagerModal: Story = {
  args: {
    modal: "mcp"
  },
  render: () =>
    makeTuiStoryTarget("tui-workspace-modals", {
      title: "/mcp — Multi-Level MCP Server Manager",
      interactive: true
    })
}

export const ModelsManagerModal: Story = {
  args: {
    modal: "models_manager"
  },
  render: () =>
    makeTuiStoryTarget("tui-workspace-modals", {
      title: "/models — Local Psionic Models Manager",
      interactive: true
    })
}

export const ModelUpgradeModal: Story = {
  args: {
    modal: "model_upgrade"
  },
  render: () =>
    makeTuiStoryTarget("tui-workspace-modals", {
      title: "/upgrade-model — Surgical LoRA Checkpoint Upgrade",
      interactive: true
    })
}
