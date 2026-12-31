import { ChatMarkdown } from "@openagentsinc/ui-kit/dom";
import { UI_KIT_FIXTURES } from "@openagentsinc/ui-kit/fixtures";
import type { Meta, StoryObj } from "@storybook/react-vite";

const meta: Meta<typeof ChatMarkdown> = {
  title: "Chat/ChatMarkdown",
  component: ChatMarkdown,
};

export default meta;
type Story = StoryObj<typeof ChatMarkdown>;

export const RichMarkdownAndCode: Story = {
  args: UI_KIT_FIXTURES["chat-markdown"].default,
};

export const StreamingPartialTable: Story = {
  args: UI_KIT_FIXTURES["chat-markdown"].streamingTable,
};

export const SecretMaskingPills: Story = {
  args: UI_KIT_FIXTURES["chat-markdown"].secretMasking,
};

export const ClickableFileLinks: Story = {
  args: UI_KIT_FIXTURES["chat-markdown"].fileLinks,
};

export const ThinkingTraceVariant: Story = {
  args: UI_KIT_FIXTURES["chat-markdown"].thinking,
};
