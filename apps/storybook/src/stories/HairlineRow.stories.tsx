import { HairlineRow, Switch } from "@openagentsinc/ui-kit/dom";
import { UI_KIT_FIXTURES } from "@openagentsinc/ui-kit/fixtures";
import type { Meta, StoryObj } from "@storybook/react-vite";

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
