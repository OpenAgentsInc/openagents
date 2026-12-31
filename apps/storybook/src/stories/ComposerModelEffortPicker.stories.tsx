import * as stylex from "@stylexjs/stylex";
import { ComposerModelEffortPicker } from "@openagentsinc/ui-kit/dom";
import { UI_KIT_FIXTURES } from "@openagentsinc/ui-kit/fixtures";
import type { Meta, StoryObj } from "@storybook/react-vite";

const stageSx = stylex.create({
  openSpacer: {
    paddingTop: "420px",
  },
});

const meta: Meta<typeof ComposerModelEffortPicker> = {
  title: "Chat/ComposerModelEffortPicker",
  component: ComposerModelEffortPicker,
};

export default meta;
type Story = StoryObj<typeof ComposerModelEffortPicker>;

export const Default: Story = {
  args: UI_KIT_FIXTURES["composer-model-effort-picker"].default,
};

export const OpenPicker: Story = {
  args: UI_KIT_FIXTURES["composer-model-effort-picker"].openPicker,
  decorators: [
    (Story) => (
      <div {...stylex.props(stageSx.openSpacer)}>
        <Story />
      </div>
    ),
  ],
};
