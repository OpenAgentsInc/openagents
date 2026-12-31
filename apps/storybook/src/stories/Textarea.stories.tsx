import * as stylex from "@stylexjs/stylex";
import { noirSpace } from "@openagentsinc/design-tokens/tokens.stylex";
import { Textarea } from "@openagentsinc/ui-kit/dom";
import { UI_KIT_FIXTURES } from "@openagentsinc/ui-kit/fixtures";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";

const meta: Meta<typeof Textarea> = {
  title: "Primitives/Textarea",
  component: Textarea,
};

export default meta;
type Story = StoryObj<typeof Textarea>;

const sx = stylex.create({
  stack: {
    display: "flex",
    flexDirection: "column",
    gap: noirSpace.md,
    maxWidth: "520px",
  },
});

export const Default: Story = {
  args: UI_KIT_FIXTURES["textarea"].default,
  render: (args) => {
    const [value, setValue] = useState(args.value ?? "");
    return <Textarea {...args} value={value} onChangeValue={setValue} />;
  },
};

export const States: Story = {
  render: () => (
    <div {...stylex.props(sx.stack)}>
      <Textarea {...UI_KIT_FIXTURES["textarea"].filled} />
      <Textarea {...UI_KIT_FIXTURES["textarea"].monospace} />
      <Textarea {...UI_KIT_FIXTURES["textarea"].invalid} />
      <Textarea {...UI_KIT_FIXTURES["textarea"].disabled} />
    </div>
  ),
};
