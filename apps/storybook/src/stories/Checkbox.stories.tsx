import * as stylex from "@stylexjs/stylex";
import { noirSpace } from "@openagentsinc/design-tokens/tokens.stylex";
import { Checkbox } from "@openagentsinc/ui-kit/dom";
import { UI_KIT_FIXTURES } from "@openagentsinc/ui-kit/fixtures";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";

const meta: Meta<typeof Checkbox> = {
  title: "Primitives/Checkbox",
  component: Checkbox,
};

export default meta;
type Story = StoryObj<typeof Checkbox>;

const sx = stylex.create({
  stack: {
    display: "flex",
    flexDirection: "column",
    gap: noirSpace.md,
  },
});

export const Default: Story = {
  args: UI_KIT_FIXTURES["checkbox"].default,
  render: (args) => {
    const [checked, setChecked] = useState(args.checked);
    return <Checkbox {...args} checked={checked} onCheckedChange={setChecked} />;
  },
};

export const States: Story = {
  render: () => (
    <div {...stylex.props(sx.stack)}>
      <Checkbox {...UI_KIT_FIXTURES["checkbox"].default} />
      <Checkbox {...UI_KIT_FIXTURES["checkbox"].checked} />
      <Checkbox {...UI_KIT_FIXTURES["checkbox"].indeterminate} />
      <Checkbox {...UI_KIT_FIXTURES["checkbox"].small} />
      <Checkbox {...UI_KIT_FIXTURES["checkbox"].disabled} />
    </div>
  ),
};
