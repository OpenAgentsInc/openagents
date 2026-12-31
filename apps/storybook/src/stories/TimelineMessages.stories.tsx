import { TimelineMessages } from "@openagentsinc/ui-kit/dom";
import { UI_KIT_FIXTURES } from "@openagentsinc/ui-kit/fixtures";
import type { Meta, StoryObj } from "@storybook/react-vite";

const meta: Meta<typeof TimelineMessages> = {
  title: "Chat/TimelineMessages",
  component: TimelineMessages,
};

export default meta;
type Story = StoryObj<typeof TimelineMessages>;

export const FullInterleavedConversation: Story = {
  args: UI_KIT_FIXTURES["timeline-messages"].default,
};

export const LiveStreamingTurn: Story = {
  args: UI_KIT_FIXTURES["timeline-messages"].streaming,
};

export const TodoProgressList: Story = {
  args: UI_KIT_FIXTURES["timeline-messages"].todoProgress,
};

export const InteractiveAskQuestionCard: Story = {
  args: UI_KIT_FIXTURES["timeline-messages"].askQuestion,
};

export const InterruptedTurnWithResume: Story = {
  args: UI_KIT_FIXTURES["timeline-messages"].interrupted,
};

export const MidTurnErrorPreservingPriorParts: Story = {
  args: UI_KIT_FIXTURES["timeline-messages"].midTurnError,
};

export const AutopilotTurn: Story = {
  args: UI_KIT_FIXTURES["timeline-messages"].autopilot,
};

export const EmptyState: Story = {
  args: UI_KIT_FIXTURES["timeline-messages"].empty,
};
