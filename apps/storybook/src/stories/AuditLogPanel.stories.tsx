import { AuditLogPanel } from "@openagentsinc/ui-kit/dom";
import { UI_KIT_FIXTURES } from "@openagentsinc/ui-kit/fixtures";
import type { Meta, StoryObj } from "@storybook/react-vite";

const meta: Meta<typeof AuditLogPanel> = {
  title: "Autopilot/AuditLogPanel",
  component: AuditLogPanel,
};

export default meta;
type Story = StoryObj<typeof AuditLogPanel>;

export const Default: Story = {
  args: UI_KIT_FIXTURES["audit-log-panel"].default,
};

export const Empty: Story = {
  args: UI_KIT_FIXTURES["audit-log-panel"].empty,
};

export const ErrorsOnly: Story = {
  args: UI_KIT_FIXTURES["audit-log-panel"].error,
};

export const RedactedSecrets: Story = {
  args: UI_KIT_FIXTURES["audit-log-panel"].redacted,
};
