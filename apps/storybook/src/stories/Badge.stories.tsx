import * as stylex from "@stylexjs/stylex";
import { noirSpace } from "@openagentsinc/design-tokens/tokens.stylex";
import { Badge, Chip } from "@openagentsinc/ui-kit/dom";
import { UI_KIT_FIXTURES } from "@openagentsinc/ui-kit/fixtures";
import type { Meta, StoryObj } from "@storybook/react-vite";

const meta: Meta<typeof Badge> = {
  title: "Primitives/Badge",
  component: Badge,
};

export default meta;
type Story = StoryObj<typeof Badge>;

const sx = stylex.create({
  row: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: noirSpace.sm,
  },
  stack: {
    display: "flex",
    flexDirection: "column",
    gap: noirSpace.lg,
  },
});

export const Default: Story = {
  args: UI_KIT_FIXTURES["badge"].default,
};

export const AllTonesAndChips: Story = {
  render: () => (
    <div {...stylex.props(sx.stack)}>
      <div {...stylex.props(sx.row)}>
        <Badge {...UI_KIT_FIXTURES["badge"].default} />
        <Badge {...UI_KIT_FIXTURES["badge"].accent} />
        <Badge {...UI_KIT_FIXTURES["badge"].success} />
        <Badge {...UI_KIT_FIXTURES["badge"].warning} />
        <Badge {...UI_KIT_FIXTURES["badge"].danger} />
        <Badge {...UI_KIT_FIXTURES["badge"].info} />
      </div>
      <div {...stylex.props(sx.row)}>
        <Chip {...UI_KIT_FIXTURES["badge"].inlineChip} />
        <Chip {...UI_KIT_FIXTURES["badge"].filterChip} />
      </div>
    </div>
  ),
};
