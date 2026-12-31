import { ComposerContextStrip } from "@openagentsinc/ui-kit/dom";
import { UI_KIT_FIXTURES } from "@openagentsinc/ui-kit/fixtures";
import type { Meta, StoryObj } from "@storybook/react-vite";

const meta: Meta<typeof ComposerContextStrip> = {
  title: "Chat/ComposerContextStrip",
  component: ComposerContextStrip,
};

export default meta;
type Story = StoryObj<typeof ComposerContextStrip>;

export const FilesAndImages: Story = {
  args: UI_KIT_FIXTURES["composer-context-strip"].filesAndImages,
};

export const QueuedFollowUpPrompts: Story = {
  args: UI_KIT_FIXTURES["composer-context-strip"].queuedPrompts,
};

export const Combined: Story = {
  args: UI_KIT_FIXTURES["composer-context-strip"].combined,
};
