import type { Meta, StoryObj } from "@openagentsinc/storybook-effect-ui"
import {
  EditorialComposerAndPasteSanitizer,
  type EditorialLabFocus,
  type EffortTier,
  type PastePresetId,
  type ThinkingBudgetStop,
  type WritingStylePreset
} from "../../src/workbench/EditorialComposerAndPasteSanitizer.ts"
import { makeWorkbenchStoryTarget } from "../../src/workbench/workbenchStyles.ts"

interface EditorialComposerLabStoryArgs extends Record<string, unknown> {
  readonly activeFocus: EditorialLabFocus
  readonly hydrated: boolean
  readonly cjkImeComposing: boolean
  readonly textNotchCompact: boolean
  readonly writingStyle: WritingStylePreset
  readonly thinkingBudget: ThinkingBudgetStop
  readonly effortTier: EffortTier
  readonly initialPastePreset: PastePresetId
}

const meta: Meta<EditorialComposerLabStoryArgs> = {
  title: "Workbench/Editorial Composer, Styles & Paste Anti-Forgery",
  tags: ["autodocs"],
  parameters: {
    layout: "fullscreen"
  },
  args: {
    activeFocus: "composer-and-paste",
    hydrated: true,
    cjkImeComposing: false,
    textNotchCompact: true,
    writingStyle: "Concise",
    thinkingBudget: "16K",
    effortTier: "High",
    initialPastePreset: "log_6_4kb"
  },
  argTypes: {
    activeFocus: {
      control: { type: "select" },
      options: [
        "composer-and-paste",
        "sanitizer-diff-lab",
        "styles-and-draft-learner",
        "hydration-and-thinking"
      ],
      description: "Active focus highlight across composer, 12-layer sanitizer, styles, or hydration"
    },
    hydrated: {
      control: { type: "boolean" },
      description: "Start hydrated on native [data-text-editor] (marlin) or replay [data-draft-stand-in] handoff"
    },
    cjkImeComposing: {
      control: { type: "boolean" },
      description: "Simulate active CJK IME composition (keepsOpenWord draft prepending)"
    },
    textNotchCompact: {
      control: { type: "boolean" },
      description: "Enable [data-text-notch] inline shape-outside control wrapping"
    },
    writingStyle: {
      control: { type: "select" },
      options: ["Default", "Concise", "Explanatory", "Formal", "Custom Calibrated"],
      description: "Active calibrated output style preset"
    },
    thinkingBudget: {
      control: { type: "inline-radio" },
      options: ["Off", "4K", "8K", "16K", "32K", "64K"],
      description: "Extended Thinking token budget"
    },
    effortTier: {
      control: { type: "inline-radio" },
      options: ["Low", "Medium", "High", "XHigh", "Ultracode"],
      description: "Reasoning effort tier (Ultracode enables dynamic workflows)"
    },
    initialPastePreset: {
      control: { type: "select" },
      options: [
        "log_6_4kb",
        "prompt_injection_homoglyph",
        "tag_plane_and_bidi",
        "forged_skill_chip_dom",
        "vscode_single_line_symbol"
      ],
      description: "Initial clipboard payload processed by the 12-layer anti-forgery sanitizer"
    }
  },
  render: () =>
    makeWorkbenchStoryTarget<EditorialComposerLabStoryArgs>(
      EditorialComposerAndPasteSanitizer,
      (args) => ({
        activeFocus: args.activeFocus ?? "composer-and-paste",
        hydrated: args.hydrated ?? true,
        cjkImeComposing: args.cjkImeComposing ?? false,
        textNotchCompact: args.textNotchCompact ?? true,
        writingStyle: args.writingStyle ?? "Concise",
        thinkingBudget: args.thinkingBudget ?? "16K",
        effortTier: args.effortTier ?? "High",
        initialPastePreset: args.initialPastePreset ?? "log_6_4kb"
      })
    )
}

export default meta
type Story = StoryObj<EditorialComposerLabStoryArgs>

export const EditorialComposerAndPasteChipification: Story = {
  args: {
    activeFocus: "composer-and-paste",
    hydrated: true,
    cjkImeComposing: false,
    textNotchCompact: true,
    writingStyle: "Concise",
    thinkingBudget: "16K",
    effortTier: "High",
    initialPastePreset: "log_6_4kb"
  }
}

export const TwelveLayerPasteAntiForgerySanitizer: Story = {
  args: {
    activeFocus: "sanitizer-diff-lab",
    hydrated: true,
    cjkImeComposing: false,
    textNotchCompact: false,
    writingStyle: "Default",
    thinkingBudget: "32K",
    effortTier: "XHigh",
    initialPastePreset: "prompt_injection_homoglyph"
  }
}

export const CalibratedWritingStylesAndDraftDiffLearner: Story = {
  args: {
    activeFocus: "styles-and-draft-learner",
    hydrated: true,
    cjkImeComposing: false,
    textNotchCompact: false,
    writingStyle: "Custom Calibrated",
    thinkingBudget: "16K",
    effortTier: "High",
    initialPastePreset: "forged_skill_chip_dom"
  }
}

export const PreHydrationStandInAndExtendedThinkingBudget: Story = {
  args: {
    activeFocus: "hydration-and-thinking",
    hydrated: false,
    cjkImeComposing: true,
    textNotchCompact: true,
    writingStyle: "Explanatory",
    thinkingBudget: "64K",
    effortTier: "Ultracode",
    initialPastePreset: "tag_plane_and_bidi"
  }
}
