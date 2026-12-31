import { SecretRequestCard } from "@openagentsinc/ui-kit/dom";
import { UI_KIT_FIXTURES } from "@openagentsinc/ui-kit/fixtures";
import type { Meta, StoryObj } from "@storybook/react-vite";

const meta: Meta<typeof SecretRequestCard> = {
  title: "Agent/SecretRequestCard",
  component: SecretRequestCard,
};

export default meta;
type Story = StoryObj<typeof SecretRequestCard>;

export const Default: Story = {
  args: UI_KIT_FIXTURES["secret-request-card"].default,
};

export const Saved: Story = {
  args: UI_KIT_FIXTURES["secret-request-card"].saved,
};

export const ErrorState: Story = {
  args: UI_KIT_FIXTURES["secret-request-card"].error,
};

export const RedactedLongKey: Story = {
  args: UI_KIT_FIXTURES["secret-request-card"].redacted,
};
