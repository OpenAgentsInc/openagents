import { OfferRoutineCard } from "@openagentsinc/ui-kit/dom";
import { UI_KIT_FIXTURES } from "@openagentsinc/ui-kit/fixtures";
import type { Meta, StoryObj } from "@storybook/react-vite";

const meta: Meta<typeof OfferRoutineCard> = {
  title: "Agent/OfferRoutineCard",
  component: OfferRoutineCard,
};

export default meta;
type Story = StoryObj<typeof OfferRoutineCard>;

export const Default: Story = {
  args: UI_KIT_FIXTURES["offer-routine-card"].default,
};

export const WithoutLocalCheck: Story = {
  args: UI_KIT_FIXTURES["offer-routine-card"].simple,
};

export const Loading: Story = {
  args: UI_KIT_FIXTURES["offer-routine-card"].loading,
};

export const ErrorState: Story = {
  args: UI_KIT_FIXTURES["offer-routine-card"].error,
};

export const Enabled: Story = {
  args: UI_KIT_FIXTURES["offer-routine-card"].enabled,
};
