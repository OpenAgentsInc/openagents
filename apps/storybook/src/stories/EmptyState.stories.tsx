import { EmptyState } from "@openagentsinc/ui-kit/dom";
import { UI_KIT_FIXTURES } from "@openagentsinc/ui-kit/fixtures";
import type { Meta, StoryObj } from "@storybook/react-vite";

const meta: Meta<typeof EmptyState> = {
  title: "Primitives/EmptyState",
  component: EmptyState,
};

export default meta;
type Story = StoryObj<typeof EmptyState>;

export const Default: Story = {
  args: UI_KIT_FIXTURES["empty-state"].default,
};

export const InlineFiltered: Story = {
  args: UI_KIT_FIXTURES["empty-state"].inline,
};

export const WithAction: Story = {
  args: UI_KIT_FIXTURES["empty-state"].withAction,
};
