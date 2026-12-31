import { FilterTabs } from "@openagentsinc/ui-kit/dom";
import { UI_KIT_FIXTURES } from "@openagentsinc/ui-kit/fixtures";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";

const meta: Meta<typeof FilterTabs> = {
  title: "Primitives/FilterTabs",
  component: FilterTabs,
};

export default meta;
type Story = StoryObj<typeof FilterTabs>;

export const Default: Story = {
  args: UI_KIT_FIXTURES["filter-tabs"].default,
  render: (args) => {
    const [activeId, setActiveId] = useState(args.activeId);
    return <FilterTabs {...args} activeId={activeId} onSelect={setActiveId} />;
  },
};

export const Filtered: Story = {
  args: UI_KIT_FIXTURES["filter-tabs"].filtered,
};

export const StatusFilter: Story = {
  args: UI_KIT_FIXTURES["filter-tabs"].empty,
};
