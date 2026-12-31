import { SectionHeader } from "@openagentsinc/ui-kit/dom";
import { UI_KIT_FIXTURES } from "@openagentsinc/ui-kit/fixtures";
import type { Meta, StoryObj } from "@storybook/react-vite";

const meta: Meta<typeof SectionHeader> = {
  title: "Primitives/SectionHeader",
  component: SectionHeader,
};

export default meta;
type Story = StoryObj<typeof SectionHeader>;

export const Default: Story = {
  args: UI_KIT_FIXTURES["section-header"].default,
};

export const EmptyCount: Story = {
  args: UI_KIT_FIXTURES["section-header"].empty,
};

export const LoadingTextAction: Story = {
  args: UI_KIT_FIXTURES["section-header"].loading,
};
