import * as stylex from "@stylexjs/stylex";
import { noirSpace } from "@openagentsinc/design-tokens/tokens.stylex";
import { Avatar } from "@openagentsinc/ui-kit/dom";
import { UI_KIT_FIXTURES } from "@openagentsinc/ui-kit/fixtures";
import type { Meta, StoryObj } from "@storybook/react-vite";

const meta: Meta<typeof Avatar> = {
  title: "Primitives/Avatar",
  component: Avatar,
};

export default meta;
type Story = StoryObj<typeof Avatar>;

const sx = stylex.create({
  row: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: noirSpace.md,
  },
  stack: {
    display: "flex",
    flexDirection: "column",
    gap: noirSpace.lg,
  },
});

export const Default: Story = {
  args: UI_KIT_FIXTURES["avatar"].default,
};

export const SizesAndKerning: Story = {
  render: () => (
    <div {...stylex.props(sx.stack)}>
      <div {...stylex.props(sx.row)}>
        <Avatar {...UI_KIT_FIXTURES["avatar"].micro} />
        <Avatar {...UI_KIT_FIXTURES["avatar"].tiny} />
        <Avatar {...UI_KIT_FIXTURES["avatar"].small} />
        <Avatar {...UI_KIT_FIXTURES["avatar"].default} />
        <Avatar {...UI_KIT_FIXTURES["avatar"].large} />
        <Avatar {...UI_KIT_FIXTURES["avatar"].xlarge} />
        <Avatar {...UI_KIT_FIXTURES["avatar"].huge} />
      </div>
      <div {...stylex.props(sx.row)}>
        <Avatar name="Alice" initials="A" size="large" />
        <Avatar name="Christopher David" initials="CD" size="large" />
        <Avatar {...UI_KIT_FIXTURES["avatar"].wideInitials} />
        <Avatar {...UI_KIT_FIXTURES["avatar"].threeChars} />
        <Avatar {...UI_KIT_FIXTURES["avatar"].withImage} />
      </div>
    </div>
  ),
};
