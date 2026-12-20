import type { Meta, StoryObj } from "@openagentsinc/storybook-effect-ui"
import {
  MicroVmAndComputerUseSafetyHud,
  type ControlMode,
  type ExecutionRung,
  type SafetyHudMode,
  type VmLifecycleState
} from "../../src/workbench/MicroVmAndComputerUseSafetyHud.ts"
import { makeWorkbenchStoryTarget } from "../../src/workbench/workbenchStyles.ts"

interface MicroVmSafetyHudStoryArgs extends Record<string, unknown> {
  readonly activeMode: SafetyHudMode
  readonly vmState: VmLifecycleState
  readonly hipaaWildcardStrip: boolean
  readonly hideJsonMask: boolean
  readonly simulatorDockOpen: boolean
  readonly executionRung: ExecutionRung
  readonly controlMode: ControlMode
  readonly refusalSecureInput: boolean
  readonly refusalUserTyping: boolean
  readonly refusalForeignPid: boolean
  readonly refusalSheetModal: boolean
  readonly refusalOffSpace: boolean
}

const meta: Meta<MicroVmSafetyHudStoryArgs> = {
  title: "Workbench/Micro-VM Runtime & Computer-Use 5-Refusal HUD",
  tags: ["autodocs"],
  parameters: {
    layout: "fullscreen"
  },
  args: {
    activeMode: "micro-vm",
    vmState: "ready",
    hipaaWildcardStrip: true,
    hideJsonMask: true,
    simulatorDockOpen: false,
    executionRung: "rung1-ax",
    controlMode: "autonomous",
    refusalSecureInput: false,
    refusalUserTyping: false,
    refusalForeignPid: false,
    refusalSheetModal: false,
    refusalOffSpace: false
  },
  argTypes: {
    activeMode: {
      control: { type: "select" },
      options: ["micro-vm", "computer-use-hud"],
      description: "Active workbench subsystem tab"
    },
    vmState: {
      control: { type: "select" },
      options: ["stopped", "booting-initrd", "mounting-virtiofs", "ready", "host-sleep-freeze"],
      description: "Virtualization.framework rootless Linux Micro-VM lifecycle stage"
    },
    hipaaWildcardStrip: {
      control: { type: "boolean" },
      description: 'Strip "*" wildcard from rootless usernet gVisor domain allowlist'
    },
    hideJsonMask: {
      control: { type: "boolean" },
      description: "Mask .ssh, .git/hooks, and .env via VirtioFS hideJson ENOENT whiteouts"
    },
    simulatorDockOpen: {
      control: { type: "boolean" },
      description: "Expand embedded Mobile Simulator IOSurface Mach-port live preview dock"
    },
    executionRung: {
      control: { type: "select" },
      options: ["rung1-ax", "rung2-bg-synth"],
      description: "2-rung computer-use execution ladder selection"
    },
    controlMode: {
      control: { type: "select" },
      options: ["autonomous", "take-control", "watch-and-teach"],
      description: "Target window operator handoff & trajectory recording state"
    },
    refusalSecureInput: {
      control: { type: "boolean" },
      description: "Trigger secure_input_active (0 retries, immediate hard abort)"
    },
    refusalUserTyping: {
      control: { type: "boolean" },
      description: "Trigger user_actively_typing (6 × 400ms backoff + typingWaitAllowance)"
    },
    refusalForeignPid: {
      control: { type: "boolean" },
      description: "Trigger hit_test_foreign_pid (diagonal hatched occlusion mask)"
    },
    refusalSheetModal: {
      control: { type: "boolean" },
      description: "Trigger sheet_or_modal_on_target_window (AXSheet pause & escalate)"
    },
    refusalOffSpace: {
      control: { type: "boolean" },
      description: "Trigger off_space_containment_unverifiable (Space fail-closed)"
    }
  },
  render: () =>
    makeWorkbenchStoryTarget<MicroVmSafetyHudStoryArgs>(MicroVmAndComputerUseSafetyHud, (args) => ({
      activeMode: args.activeMode ?? "micro-vm",
      vmState: args.vmState ?? "ready",
      hipaaWildcardStrip: args.hipaaWildcardStrip ?? true,
      hideJsonMask: args.hideJsonMask ?? true,
      simulatorDockOpen: args.simulatorDockOpen ?? false,
      executionRung: args.executionRung ?? "rung1-ax",
      controlMode: args.controlMode ?? "autonomous",
      refusalSecureInput: args.refusalSecureInput ?? false,
      refusalUserTyping: args.refusalUserTyping ?? false,
      refusalForeignPid: args.refusalForeignPid ?? false,
      refusalSheetModal: args.refusalSheetModal ?? false,
      refusalOffSpace: args.refusalOffSpace ?? false
    }))
}

export default meta
type Story = StoryObj<MicroVmSafetyHudStoryArgs>

export const RootlessMicroVmVirtioFsAndGvisorMonitor: Story = {
  args: {
    activeMode: "micro-vm",
    vmState: "ready",
    hipaaWildcardStrip: true,
    hideJsonMask: true,
    simulatorDockOpen: false
  }
}

export const ComputerUseFiveRefusalSafetyHud: Story = {
  args: {
    activeMode: "computer-use-hud",
    executionRung: "rung1-ax",
    controlMode: "autonomous",
    refusalSecureInput: false,
    refusalUserTyping: true,
    refusalForeignPid: false,
    refusalSheetModal: true,
    refusalOffSpace: false
  }
}

export const ForeignPidOcclusionAndSecureInputAbort: Story = {
  args: {
    activeMode: "computer-use-hud",
    executionRung: "rung2-bg-synth",
    controlMode: "autonomous",
    refusalSecureInput: true,
    refusalUserTyping: false,
    refusalForeignPid: true,
    refusalSheetModal: false,
    refusalOffSpace: false
  }
}

export const EmbeddedMobileSimulatorAndCliShimDock: Story = {
  args: {
    activeMode: "micro-vm",
    vmState: "ready",
    hipaaWildcardStrip: false,
    hideJsonMask: true,
    simulatorDockOpen: true
  }
}
