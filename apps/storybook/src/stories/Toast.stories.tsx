import * as stylex from "@stylexjs/stylex";
import { noirSpace } from "@openagentsinc/design-tokens/tokens.stylex";
import { Toast } from "@openagentsinc/ui-kit/dom";
import { UI_KIT_FIXTURES } from "@openagentsinc/ui-kit/fixtures";
import type { Meta, StoryObj } from "@storybook/react-vite";

const meta: Meta<typeof Toast> = {
  title: "Primitives/Toast",
  component: Toast,
};

export default meta;
type Story = StoryObj<typeof Toast>;

const sx = stylex.create({
  stack: {
    display: "flex",
    flexDirection: "column",
    gap: noirSpace.md,
  },
});

export const Default: Story = {
  args: UI_KIT_FIXTURES["toast"].default,
};

export const AllTones: Story = {
  render: () => (
    <div {...stylex.props(sx.stack)}>
      <Toast {...UI_KIT_FIXTURES["toast"].default} />
      <Toast {...UI_KIT_FIXTURES["toast"].success} />
      <Toast {...UI_KIT_FIXTURES["toast"].warning} />
      <Toast {...UI_KIT_FIXTURES["toast"].danger} />
      <Toast {...UI_KIT_FIXTURES["toast"].aboveDialog} />
    </div>
  ),
};
