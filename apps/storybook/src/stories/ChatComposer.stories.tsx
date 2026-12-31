import { ChatComposer, type ChatComposerProps } from "@openagentsinc/ui-kit/dom";
import { UI_KIT_FIXTURES } from "@openagentsinc/ui-kit/fixtures";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";

const meta: Meta<typeof ChatComposer> = {
  title: "Chat/ChatComposer",
  component: ChatComposer,
};

export default meta;
type Story = StoryObj<typeof ChatComposer>;

function ControlledComposer(props: ChatComposerProps) {
  const [value, setValue] = useState(props.value);
  return <ChatComposer {...props} value={value} onChange={setValue} />;
}

export const EmptyIdle: Story = {
  args: UI_KIT_FIXTURES["chat-composer"].default,
  render: (args) => <ControlledComposer {...args} />,
};

export const MultilineDraftWithAttachments: Story = {
  args: UI_KIT_FIXTURES["chat-composer"].multilineWithAttachments,
  render: (args) => <ControlledComposer {...args} />,
};

export const StreamingQueueFollowUpMode: Story = {
  args: UI_KIT_FIXTURES["chat-composer"].streamingQueueMode,
  render: (args) => <ControlledComposer {...args} />,
};

export const SlashAndFileMentionPopover: Story = {
  args: UI_KIT_FIXTURES["chat-composer"].slashAndMentions,
  render: (args) => <ControlledComposer {...args} />,
};

export const AutopilotMode: Story = {
  args: UI_KIT_FIXTURES["chat-composer"].autopilot,
  render: (args) => <ControlledComposer {...args} />,
};
