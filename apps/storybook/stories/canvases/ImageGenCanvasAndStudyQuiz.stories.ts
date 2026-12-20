import type { Meta, StoryObj } from "@openagentsinc/storybook-effect-ui"
import {
  type ImageGenAndQuizStoryArgs,
  makeImageGenAndQuizStoryTarget
} from "../../src/canvases/ImageGenAndQuiz.ts"

const meta: Meta<ImageGenAndQuizStoryArgs> = {
  title: "Canvases & Viewers/Image Generation & Study Quiz Cards",
  tags: ["autodocs"],
  parameters: {
    layout: "fullscreen"
  },
  render: () => makeImageGenAndQuizStoryTarget(),
  args: {
    mode: "image_gen",
    selectedVariant: 0,
    maskEnabled: true,
    flashcardMode: false
  },
  argTypes: {
    mode: {
      control: { type: "select" },
      options: ["image_gen", "lightbox_diff", "study_quiz"],
      description: "Active Suite 4 canvas (4-up + Inpaint Mask, Lightbox + Prompt Diff, or Interactive Study Quiz)"
    },
    selectedVariant: {
      control: { type: "range", min: 0, max: 3, step: 1 },
      description: "Selected artwork variant (0..3)"
    },
    maskEnabled: {
      control: { type: "boolean" },
      description: "Enable interactive 8×6 inpainting brush mask grid overlay"
    },
    flashcardMode: {
      control: { type: "boolean" },
      description: "Switch Study Quiz into Flip-Flashcard study mode"
    }
  }
}

export default meta
type Story = StoryObj<ImageGenAndQuizStoryArgs>

export const ImageGenerationGridAndInpaintMask: Story = {
  args: {
    mode: "image_gen",
    selectedVariant: 0,
    maskEnabled: true,
    flashcardMode: false
  }
}

export const PromptRevisionDiffLightbox: Story = {
  args: {
    mode: "lightbox_diff",
    selectedVariant: 1,
    maskEnabled: true,
    flashcardMode: false
  }
}

export const InteractiveEngineeringStudyQuiz: Story = {
  args: {
    mode: "study_quiz",
    selectedVariant: 0,
    maskEnabled: false,
    flashcardMode: false
  }
}
