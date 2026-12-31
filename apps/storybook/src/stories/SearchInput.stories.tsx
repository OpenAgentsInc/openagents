import { SearchInput } from "@openagentsinc/ui-kit/dom";
import { UI_KIT_FIXTURES } from "@openagentsinc/ui-kit/fixtures";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";

const meta: Meta<typeof SearchInput> = {
  title: "Primitives/SearchInput",
  component: SearchInput,
};

export default meta;
type Story = StoryObj<typeof SearchInput>;

export const Default: Story = {
  args: UI_KIT_FIXTURES["search-input"].default,
  render: (args) => {
    const [value, setValue] = useState(args.value);
    return <SearchInput {...args} value={value} onChange={setValue} />;
  },
};

export const Empty: Story = {
  args: UI_KIT_FIXTURES["search-input"].empty,
};

export const LongText: Story = {
  args: UI_KIT_FIXTURES["search-input"].longText,
};
