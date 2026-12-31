import { DiffViewer } from "@openagentsinc/ui-kit/dom";
import { UI_KIT_FIXTURES } from "@openagentsinc/ui-kit/fixtures";
import type { Meta, StoryObj } from "@storybook/react-vite";

const meta: Meta<typeof DiffViewer> = {
  title: "Chat/DiffViewer",
  component: DiffViewer,
};

export default meta;
type Story = StoryObj<typeof DiffViewer>;

export const Unified: Story = {
  args: UI_KIT_FIXTURES["diff-viewer"].default,
};

export const Split: Story = {
  args: UI_KIT_FIXTURES["diff-viewer"].split,
  globals: {
    layoutFrame: "full",
  },
};

export const InlineWordDiffs: Story = {
  args: {
    ...UI_KIT_FIXTURES["diff-viewer"].default,
    inlineWordDiff: true,
    showViewModeToggle: true,
  },
};

export const FindMatches: Story = {
  args: UI_KIT_FIXTURES["diff-viewer"].findMatches,
};

export const ColorblindBlueYellow: Story = {
  args: UI_KIT_FIXTURES["diff-viewer"].colorblind,
};

export const DifferentiateWithoutColorHatch: Story = {
  args: UI_KIT_FIXTURES["diff-viewer"].differentiateWithoutColor,
};

export const ColorblindSplitWithHatch: Story = {
  args: UI_KIT_FIXTURES["diff-viewer"].colorblindWithHatch,
  globals: {
    layoutFrame: "full",
  },
};

export const Empty: Story = {
  args: UI_KIT_FIXTURES["diff-viewer"].empty,
};
