import { effectComponent, type Meta, type StoryObj } from "@openagentsinc/storybook-effect-ui"
import {
  TransitionChoreographyShowcase,
  type TransitionChoreographyProps
} from "../../src/platform-ui/TransitionChoreography.ts"

const meta: Meta<TransitionChoreographyProps> = {
  title: "Platform UI/Transition Choreography",
  tags: ["autodocs"],
  render: () => effectComponent(TransitionChoreographyShowcase),
  args: {
    focusMode: "overview",
    preset: "fade-up",
    morphStage: "medium",
    reducedMotion: false
  },
  argTypes: {
    focusMode: {
      control: { type: "select" },
      options: ["overview", "slot-swap", "layout-morph", "exit-queue"],
      description: "Display all 5 choreography primitives or focus a specific group"
    },
    preset: {
      control: { type: "select" },
      options: ["fade-up", "scale-pop", "slide-right", "blur-resolve"],
      description: "Enter/exit transition preset curve"
    },
    morphStage: {
      control: { type: "inline-radio" },
      options: ["compact", "medium", "expanded"],
      description: "AnimateLayout inspector card dimension preset"
    },
    reducedMotion: {
      control: { type: "boolean" },
      description: "Simulate prefers-reduced-motion instant transitions"
    }
  }
}

export default meta
type Story = StoryObj<TransitionChoreographyProps>

export const FivePrimitiveOverview: Story = {
  args: {
    focusMode: "overview",
    preset: "fade-up",
    morphStage: "medium"
  }
}

export const SlotStateCrossSwap: Story = {
  args: {
    focusMode: "slot-swap"
  }
}

export const LayoutMorphAccordion: Story = {
  args: {
    focusMode: "layout-morph",
    morphStage: "expanded"
  }
}

export const ExitRetainingQueueList: Story = {
  args: {
    focusMode: "exit-queue"
  }
}
