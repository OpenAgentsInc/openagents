import type { Meta, StoryObj } from "@openagentsinc/storybook-effect-ui"
import {
  makeSandboxedAnalysisReplStoryTarget,
  type SandboxedAnalysisReplStoryArgs
} from "../../src/canvases/SandboxedAnalysisRepl.ts"

const meta: Meta<SandboxedAnalysisReplStoryArgs> = {
  title: "Canvases & Viewers/Sandboxed Analysis REPL & Data Inspector",
  tags: ["autodocs"],
  parameters: {
    layout: "fullscreen"
  },
  render: () => makeSandboxedAnalysisReplStoryTarget(),
  args: {
    activeStep: "step-4",
    faultMode: "none",
    adminHookDeopt: false,
    outliersOnly: false,
    showAccessibleTable: false
  },
  argTypes: {
    activeStep: {
      control: { type: "select" },
      options: ["step-1", "step-2", "step-3", "step-4"],
      description: "Active QuickJS execution trace step (CSV parse -> retention -> outlier z-score -> chart synthesis)"
    },
    faultMode: {
      control: { type: "select" },
      options: ["none", "deadlock", "network-deny"],
      description: "Deterministic fault injection: unsettled Promise deadlock or Seatbelt (deny network*) refusal"
    },
    adminHookDeopt: {
      control: { type: "boolean" },
      description: "Step down from batched QuickJS VM mode to unbatched step-by-step tool calls when PreToolUse policy hooks match"
    },
    outliersOnly: {
      control: { type: "boolean" },
      description: "Filter typed CSV cohort grid to statistical outliers (|z| >= 2.0)"
    },
    showAccessibleTable: {
      control: { type: "boolean" },
      description: "Toggle synchronized semantic <table> mirror beneath the multi-series SVG retention chart"
    }
  }
}

export default meta
type Story = StoryObj<SandboxedAnalysisReplStoryArgs>

export const InteractiveQuickJsTraceAndChartSynthesis: Story = {
  args: {
    activeStep: "step-4",
    faultMode: "none",
    adminHookDeopt: false,
    outliersOnly: false,
    showAccessibleTable: false
  }
}

export const TypedCsvTableFilterAndOutlierInspector: Story = {
  args: {
    activeStep: "step-3",
    faultMode: "none",
    adminHookDeopt: false,
    outliersOnly: true,
    showAccessibleTable: true
  }
}

export const SeatbeltNetworkDenyAndDeadlockGuard: Story = {
  args: {
    activeStep: "step-4",
    faultMode: "deadlock",
    adminHookDeopt: false,
    outliersOnly: false,
    showAccessibleTable: false
  }
}

export const AdminHookDeOptimizationFallback: Story = {
  args: {
    activeStep: "step-2",
    faultMode: "none",
    adminHookDeopt: true,
    outliersOnly: false,
    showAccessibleTable: false
  }
}
