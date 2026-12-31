import * as stylex from "@stylexjs/stylex";
import { noirSpace } from "@openagentsinc/design-tokens/tokens.stylex";
import { Input } from "@openagentsinc/ui-kit/dom";
import { UI_KIT_FIXTURES } from "@openagentsinc/ui-kit/fixtures";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";

const meta: Meta<typeof Input> = {
  title: "Primitives/Input",
  component: Input,
};

export default meta;
type Story = StoryObj<typeof Input>;

const sx = stylex.create({
  stack: {
    display: "flex",
    flexDirection: "column",
    gap: noirSpace.md,
    maxWidth: "420px",
  },
});

export const Default: Story = {
  args: UI_KIT_FIXTURES["input"].default,
  render: (args) => {
    const [value, setValue] = useState(args.value ?? "");
    return <Input {...args} value={value} onChangeValue={setValue} />;
  },
};

export const AllSizes: Story = {
  render: () => (
    <div {...stylex.props(sx.stack)}>
      <Input {...UI_KIT_FIXTURES["input"].small} />
      <Input {...UI_KIT_FIXTURES["input"].medium} />
      <Input {...UI_KIT_FIXTURES["input"].default} />
      <Input {...UI_KIT_FIXTURES["input"].large} />
      <Input {...UI_KIT_FIXTURES["input"].xlarge} />
    </div>
  ),
};

export const MonospaceAndStates: Story = {
  render: () => (
    <div {...stylex.props(sx.stack)}>
      <Input {...UI_KIT_FIXTURES["input"].monospace} />
      <Input {...UI_KIT_FIXTURES["input"].invalid} />
      <Input {...UI_KIT_FIXTURES["input"].disabled} />
    </div>
  ),
};
