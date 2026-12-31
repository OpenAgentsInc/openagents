import { Button, Dialog, Menu } from "@openagentsinc/ui-kit/dom";
import { UI_KIT_FIXTURES } from "@openagentsinc/ui-kit/fixtures";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";

const meta: Meta<typeof Dialog> = {
  title: "Primitives/Dialog",
  component: Dialog,
};

export default meta;
type Story = StoryObj<typeof Dialog>;

export const Default: Story = {
  args: UI_KIT_FIXTURES["dialog"].default,
  render: (args) => {
    const [open, setOpen] = useState(args.open);
    return (
      <>
        <Button kind="secondary" onClick={() => setOpen(true)}>
          Open dialog
        </Button>
        <Dialog
          {...args}
          open={open}
          onOpenChange={setOpen}
          footer={
            <>
              <Button kind="borderless" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button kind="danger" onClick={() => setOpen(false)}>
                Delete routine
              </Button>
            </>
          }
        />
      </>
    );
  },
};

export const ReducedWithNestedMenu: Story = {
  args: UI_KIT_FIXTURES["dialog"].reduced,
  render: (args) => {
    const [open, setOpen] = useState(args.open);
    return (
      <>
        <Button kind="secondary" onClick={() => setOpen(true)}>
          Open reduced dialog
        </Button>
        <Dialog {...args} open={open} onOpenChange={setOpen}>
          <Menu {...UI_KIT_FIXTURES["menu"].withDescriptions} defaultOpen={false} />
        </Dialog>
      </>
    );
  },
};

export const Compact: Story = {
  args: UI_KIT_FIXTURES["dialog"].compact,
};
