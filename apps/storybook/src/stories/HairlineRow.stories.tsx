import * as stylex from "@stylexjs/stylex";
import {
  noirBorder,
  noirColors,
  noirRadii,
  noirSpace,
} from "@openagentsinc/design-tokens/tokens.stylex";
import { HairlineRow, Switch } from "@openagentsinc/ui-kit/dom";
import { UI_KIT_FIXTURES } from "@openagentsinc/ui-kit/fixtures";
import type { Meta, StoryObj } from "@storybook/react-vite";

const sx = stylex.create({
  narrowPane: {
    width: "240px",
    paddingInline: noirSpace.md,
    borderRadius: noirRadii.md,
    borderWidth: noirBorder.thinPixel,
    borderStyle: "solid",
    borderColor: noirBorder.borderFaintThin,
    backgroundColor: noirColors.card,
  },
});

const meta: Meta<typeof HairlineRow> = {
  title: "Primitives/HairlineRow",
  component: HairlineRow,
};

export default meta;
type Story = StoryObj<typeof HairlineRow>;

export const Default: Story = {
  args: UI_KIT_FIXTURES["hairline-row"].default,
};

export const InteractiveWithTrailing: Story = {
  args: {
    ...UI_KIT_FIXTURES["hairline-row"].interactive,
    onPress: () => {},
    trailing: <Switch checked={true} ariaLabel="Toggle PR Review Watch" />,
  },
};

export const LongText: Story = {
  args: UI_KIT_FIXTURES["hairline-row"].longText,
};

export const Cramped: Story = {
  args: UI_KIT_FIXTURES["hairline-row"].longText,
  render: (args) => (
    <div {...stylex.props(sx.narrowPane)}>
      <HairlineRow
        {...args}
        onPress={() => {}}
        trailing={<Switch size="small" checked={true} ariaLabel="Toggle automated check" />}
      />
      <HairlineRow
        {...UI_KIT_FIXTURES["hairline-row"].interactive}
        cramped={true}
        onPress={() => {}}
        trailing={<Switch size="small" checked={false} ariaLabel="Toggle cramped row" />}
      />
    </div>
  ),
};
