import { Switch } from "@openagentsinc/ui-kit/dom";
import { UI_KIT_FIXTURES } from "@openagentsinc/ui-kit/fixtures";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";

const meta: Meta<typeof Switch> = {
  title: "Primitives/Switch",
  component: Switch,
};

export default meta;
type Story = StoryObj<typeof Switch>;

export const Default: Story = {
  args: UI_KIT_FIXTURES["switch"].default,
  render: (args) => {
    const [checked, setChecked] = useState(args.checked);
    return <Switch {...args} checked={checked} onCheckedChange={setChecked} />;
  },
};

export const Checked: Story = {
  args: UI_KIT_FIXTURES["switch"].checked,
};

export const Small: Story = {
  args: UI_KIT_FIXTURES["switch"].small,
  render: (args) => {
    const [checked, setChecked] = useState(args.checked);
    return <Switch {...args} checked={checked} onCheckedChange={setChecked} />;
  },
};

export const InteractiveDrag: Story = {
  args: UI_KIT_FIXTURES["switch"].default,
  render: (args) => {
    const [normalChecked, setNormalChecked] = useState(args.checked);
    const [smallChecked, setSmallChecked] = useState(true);
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: "16px", padding: "12px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
          <Switch
            {...args}
            size="normal"
            checked={normalChecked}
            onCheckedChange={setNormalChecked}
          />
          <span>Normal (30×20) — {normalChecked ? "On" : "Off"} (click, Space/Enter, or drag)</span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
          <Switch
            ariaLabel={UI_KIT_FIXTURES["switch"].small.ariaLabel}
            size="small"
            checked={smallChecked}
            onCheckedChange={setSmallChecked}
          />
          <span>Small (22×14) — {smallChecked ? "On" : "Off"} (hover/press stretch + drag scrub)</span>
        </div>
      </div>
    );
  },
};

export const Disabled: Story = {
  args: UI_KIT_FIXTURES["switch"].disabled,
};
