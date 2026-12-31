import { RoutinesPanel } from "@openagentsinc/ui-kit/dom";
import { UI_KIT_FIXTURES } from "@openagentsinc/ui-kit/fixtures";
import type { Meta, StoryObj } from "@storybook/react-vite";

const meta: Meta<typeof RoutinesPanel> = {
  title: "Autopilot/RoutinesPanel",
  component: RoutinesPanel,
};

export default meta;
type Story = StoryObj<typeof RoutinesPanel>;

export const Default: Story = {
  args: UI_KIT_FIXTURES["routines-panel"].default,
};

export const Empty: Story = {
  args: UI_KIT_FIXTURES["routines-panel"].empty,
};

export const ExpandedRunHistory: Story = {
  args: UI_KIT_FIXTURES["routines-panel"].expanded,
};

export const FailedRun: Story = {
  args: UI_KIT_FIXTURES["routines-panel"].error,
};
