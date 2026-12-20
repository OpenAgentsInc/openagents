import type { Meta, StoryObj } from "@openagentsinc/storybook-effect-ui"
import {
  makeWorktreesPairingAndAudioStoryTarget,
  type WorktreesPairingAndAudioStoryArgs
} from "../../src/canvases/WorktreesPairingAndAudio.ts"

const meta: Meta<WorktreesPairingAndAudioStoryArgs> = {
  title: "Product Screens/Worktrees, QR Pairing & Audio Recorder",
  tags: ["autodocs"],
  parameters: {
    layout: "fullscreen"
  },
  render: () => makeWorktreesPairingAndAudioStoryTarget(),
  args: {
    screen: "worktrees",
    pairingStep: "verify_sas",
    recording: true,
    extractedSummaryOpen: true
  },
  argTypes: {
    screen: {
      control: { type: "select" },
      options: ["worktrees", "pairing", "audio"],
      description: "Active Product Screen (Git Worktrees, E2EE QR Device Pairing, or Audio Recorder)"
    },
    pairingStep: {
      control: { type: "select" },
      options: ["scan", "verify_sas", "paired"],
      description: "Mobile HPV3 QR pairing step"
    },
    recording: {
      control: { type: "boolean" },
      description: "Live recording state for the Meeting Audio & Dictation Recorder"
    },
    extractedSummaryOpen: {
      control: { type: "boolean" },
      description: "Show structured Action Items & Tasks card extracted from diarized transcript"
    }
  }
}

export default meta
type Story = StoryObj<WorktreesPairingAndAudioStoryArgs>

export const GitWorktreesAndEnvironmentsManager: Story = {
  args: {
    screen: "worktrees",
    pairingStep: "verify_sas",
    recording: false,
    extractedSummaryOpen: true
  }
}

export const MobileE2eeQrDevicePairing: Story = {
  args: {
    screen: "pairing",
    pairingStep: "verify_sas",
    recording: false,
    extractedSummaryOpen: false
  }
}

export const MeetingAudioAndDictationRecorder: Story = {
  args: {
    screen: "audio",
    pairingStep: "paired",
    recording: true,
    extractedSummaryOpen: true
  }
}
