import * as stylex from "@stylexjs/stylex";
import { noirSpace } from "@openagentsinc/design-tokens/tokens.stylex";
import { Tooltip } from "@openagentsinc/ui-kit/dom";
import { UI_KIT_FIXTURES } from "@openagentsinc/ui-kit/fixtures";
import type { Meta, StoryObj } from "@storybook/react-vite";

const meta: Meta<typeof Tooltip> = {
  title: "Primitives/Tooltip",
  component: Tooltip,
};

export default meta;
type Story = StoryObj<typeof Tooltip>;

const sx = stylex.create({
  stage: {
    paddingTop: noirSpace.xxxl,
    paddingBottom: noirSpace.xxxl,
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: noirSpace.xxl,
  },
});

export const Default: Story = {
  args: UI_KIT_FIXTURES["tooltip"].default,
  render: (args) => (
    <div {...stylex.props(sx.stage)}>
      <Tooltip {...args} />
    </div>
  ),
};

export const Placements: Story = {
  render: () => (
    <div {...stylex.props(sx.stage)}>
      <Tooltip {...UI_KIT_FIXTURES["tooltip"].default} />
      <Tooltip {...UI_KIT_FIXTURES["tooltip"].bottom} />
      <Tooltip {...UI_KIT_FIXTURES["tooltip"].right} />
    </div>
  ),
};
