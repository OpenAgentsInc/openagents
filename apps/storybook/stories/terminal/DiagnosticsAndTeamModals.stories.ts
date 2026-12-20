import type { Meta, StoryObj } from "@openagentsinc/storybook-effect-ui"
import { makeTuiStoryTarget } from "../../src/tui/TuiSceneStage.ts"
import { baseTuiArgTypes, tuiRowsArgType } from "../../src/tui/storyHelpers.ts"

type DiagnosticsModalOption =
  | "context"
  | "stats"
  | "doctor"
  | "tasks"
  | "team"
  | "memory"
  | "todos"

type DiagnosticsModalsStoryArgs = {
  theme: string
  cols: number
  rows: number
  modal: DiagnosticsModalOption
}

const DIAGNOSTICS_MODAL_OPTIONS: ReadonlyArray<DiagnosticsModalOption> = [
  "context",
  "stats",
  "doctor",
  "tasks",
  "team",
  "memory",
  "todos"
]

const meta: Meta<DiagnosticsModalsStoryArgs> = {
  title: "Terminal/Modals/DiagnosticsAndTeamModals",
  tags: ["autodocs"],
  parameters: {
    layout: "fullscreen"
  },
  argTypes: {
    ...baseTuiArgTypes({ min: 72, max: 140, step: 4 }),
    rows: tuiRowsArgType(24, 50, 2),
    modal: {
      control: { type: "select" },
      options: [...DIAGNOSTICS_MODAL_OPTIONS],
      description: "Active Psionic Code diagnostics, telemetry, or team modal"
    }
  },
  args: {
    theme: "darklit",
    cols: 108,
    rows: 36,
    modal: "context"
  },
  render: () =>
    makeTuiStoryTarget("tui-diagnostics-and-team-modals", {
      title: "Psionic Code — Diagnostics, Context & Team Modals",
      interactive: true
    })
}

export default meta
type Story = StoryObj<DiagnosticsModalsStoryArgs>

export const ContextBreakdownModal: Story = {
  args: {
    modal: "context"
  },
  render: () =>
    makeTuiStoryTarget("tui-diagnostics-and-team-modals", {
      title: "/context — 10x10 Token Budget Grid & Attribution",
      interactive: true
    })
}

export const UsageStatsModal: Story = {
  args: {
    modal: "stats"
  },
  render: () =>
    makeTuiStoryTarget("tui-diagnostics-and-team-modals", {
      title: "/stats — Activity Heatmap, Sparklines & Model Throughput",
      interactive: true
    })
}

export const DoctorHealthModal: Story = {
  args: {
    modal: "doctor"
  },
  render: () =>
    makeTuiStoryTarget("tui-diagnostics-and-team-modals", {
      title: "/doctor — Pass / Warn / Fail Diagnostics & Remediation",
      interactive: true
    })
}

export const BackgroundTasksModal: Story = {
  args: {
    modal: "tasks"
  },
  render: () =>
    makeTuiStoryTarget("tui-diagnostics-and-team-modals", {
      title: "/tasks — Background Processes, Subagents & Live Output Tail",
      interactive: true
    })
}

export const TeamMailboxModal: Story = {
  args: {
    modal: "team"
  },
  render: () =>
    makeTuiStoryTarget("tui-diagnostics-and-team-modals", {
      title: "/team — Agent Roster, Shared Tasks & Mailbox",
      interactive: true
    })
}

export const MemoryHierarchyModal: Story = {
  args: {
    modal: "memory"
  },
  render: () =>
    makeTuiStoryTarget("tui-diagnostics-and-team-modals", {
      title: "/memory — Instruction Hierarchy & Auto-Memory Inspector",
      interactive: true
    })
}

export const TodosModal: Story = {
  args: {
    modal: "todos"
  },
  render: () =>
    makeTuiStoryTarget("tui-diagnostics-and-team-modals", {
      title: "/todos — Session Checklist & Floating Overlay Mode",
      interactive: true
    })
}
