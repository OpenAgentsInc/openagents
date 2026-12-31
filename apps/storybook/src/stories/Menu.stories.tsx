import * as stylex from "@stylexjs/stylex";
import { noirSpace } from "@openagentsinc/design-tokens/tokens.stylex";
import { Menu, Popover, Select } from "@openagentsinc/ui-kit/dom";
import { UI_KIT_FIXTURES } from "@openagentsinc/ui-kit/fixtures";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";

const meta: Meta<typeof Menu> = {
  title: "Primitives/Menu",
  component: Menu,
};

export default meta;
type Story = StoryObj<typeof Menu>;

const sx = stylex.create({
  stage: {
    minHeight: "280px",
    display: "flex",
    alignItems: "flex-start",
    gap: noirSpace.xl,
  },
});

export const Default: Story = {
  args: UI_KIT_FIXTURES["menu"].default,
  render: (args) => (
    <div {...stylex.props(sx.stage)}>
      <Menu {...args} />
    </div>
  ),
};

export const WithDescriptions: Story = {
  args: UI_KIT_FIXTURES["menu"].withDescriptions,
  render: (args) => (
    <div {...stylex.props(sx.stage)}>
      <Menu {...args} />
    </div>
  ),
};

export const SelectAndPopover: Story = {
  render: () => {
    const [target, setTarget] = useState(UI_KIT_FIXTURES["menu"].selectDefault.value);
    return (
      <div {...stylex.props(sx.stage)}>
        <Select
          {...UI_KIT_FIXTURES["menu"].selectDefault}
          value={target}
          onChange={setTarget}
          defaultOpen
        />
        <Popover triggerLabel="Inspect popover" defaultOpen>
          <div>Dialog-aware floating surface with 12px radius and shadowMedium.</div>
        </Popover>
      </div>
    );
  },
};
