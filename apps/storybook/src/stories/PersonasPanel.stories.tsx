import { PersonasPanel } from "@openagentsinc/ui-kit/dom";
import { UI_KIT_FIXTURES } from "@openagentsinc/ui-kit/fixtures";
import type { Meta, StoryObj } from "@storybook/react-vite";

const meta: Meta<typeof PersonasPanel> = {
  title: "Autopilot/PersonasPanel",
  component: PersonasPanel,
};

export default meta;
type Story = StoryObj<typeof PersonasPanel>;

export const Default: Story = {
  args: UI_KIT_FIXTURES["personas-panel"].default,
};

export const Empty: Story = {
  args: UI_KIT_FIXTURES["personas-panel"].empty,
};

export const LongText: Story = {
  args: UI_KIT_FIXTURES["personas-panel"].longText,
};
