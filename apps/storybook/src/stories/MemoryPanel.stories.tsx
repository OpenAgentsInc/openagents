import { MemoryPanel } from "@openagentsinc/ui-kit/dom";
import { UI_KIT_FIXTURES } from "@openagentsinc/ui-kit/fixtures";
import type { Meta, StoryObj } from "@storybook/react-vite";

const meta: Meta<typeof MemoryPanel> = {
  title: "Autopilot/MemoryPanel",
  component: MemoryPanel,
};

export default meta;
type Story = StoryObj<typeof MemoryPanel>;

export const Default: Story = {
  args: UI_KIT_FIXTURES["memory-panel"].default,
};

export const Empty: Story = {
  args: UI_KIT_FIXTURES["memory-panel"].empty,
};

export const FilteredEmpty: Story = {
  args: UI_KIT_FIXTURES["memory-panel"].filteredEmpty,
};

export const LongText: Story = {
  args: UI_KIT_FIXTURES["memory-panel"].longText,
};
