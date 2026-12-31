import * as stylex from "@stylexjs/stylex";
import { noirSpace } from "@openagentsinc/design-tokens/tokens.stylex";
import { Button, ButtonGroup, IconButton } from "@openagentsinc/ui-kit/dom";
import { UI_KIT_FIXTURES } from "@openagentsinc/ui-kit/fixtures";
import type { Meta, StoryObj } from "@storybook/react-vite";

const meta: Meta<typeof Button> = {
  title: "Primitives/Button",
  component: Button,
};

export default meta;
type Story = StoryObj<typeof Button>;

const sx = stylex.create({
  row: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: noirSpace.md,
  },
  stack: {
    display: "flex",
    flexDirection: "column",
    gap: noirSpace.lg,
  },
});

const PlusIcon = () => (
  <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none">
    <path d="M8 3.25v9.5M3.25 8h9.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
  </svg>
);

const ChevronIcon = () => (
  <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none">
    <path d="M3 4.5L6 7.5L9 4.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const Default: Story = {
  args: UI_KIT_FIXTURES["button"].default,
};

export const AllKinds: Story = {
  render: () => (
    <div {...stylex.props(sx.row)}>
      <Button {...UI_KIT_FIXTURES["button"].default} />
      <Button {...UI_KIT_FIXTURES["button"].secondary} />
      <Button {...UI_KIT_FIXTURES["button"].ghost} />
      <Button {...UI_KIT_FIXTURES["button"].borderless} />
      <Button {...UI_KIT_FIXTURES["button"].muted} />
      <Button {...UI_KIT_FIXTURES["button"].danger} />
      <Button {...UI_KIT_FIXTURES["button"].dangerBorderless} />
      <Button {...UI_KIT_FIXTURES["button"].tab} />
      <Button {...UI_KIT_FIXTURES["button"].circle} />
    </div>
  ),
};

export const SizesAndTouch: Story = {
  render: () => (
    <div {...stylex.props(sx.stack)}>
      <div {...stylex.props(sx.row)}>
        <Button kind="secondary" size="small">Small 24px</Button>
        <Button kind="secondary" size="medium">Medium 28px</Button>
        <Button kind="secondary" size="normal">Normal 32px</Button>
        <Button kind="secondary" size="large">Large 44px</Button>
      </div>
      <div {...stylex.props(sx.row)}>
        <Button kind="secondary" size="small" touch>Touch 28px</Button>
        <Button kind="secondary" size="medium" touch>Touch 32px</Button>
        <Button kind="secondary" size="normal" touch>Touch 36px</Button>
        <Button kind="secondary" size="large" touch>Touch 44px</Button>
      </div>
    </div>
  ),
};

export const IconsAndButtonGroup: Story = {
  render: () => (
    <div {...stylex.props(sx.stack)}>
      <div {...stylex.props(sx.row)}>
        <Button kind="primary" leadingIcon={<PlusIcon />}>New routine</Button>
        <Button kind="secondary" trailingIcon={<ChevronIcon />}>Workspace</Button>
        <Button kind="borderless" noInvisiblePadding leadingIcon={<PlusIcon />}>
          Flush toolbar
        </Button>
        <IconButton kind="secondary" ariaLabel="Add item" icon={<PlusIcon />} />
      </div>
      <div {...stylex.props(sx.row)}>
        <ButtonGroup ariaLabel="Split primary actions">
          <Button kind="secondary">Run checks</Button>
          <IconButton
            kind="secondary"
            menuOpen
            ariaLabel="More run options"
            icon={<ChevronIcon />}
          />
        </ButtonGroup>
        <Button {...UI_KIT_FIXTURES["button"].disabled} />
        <Button {...UI_KIT_FIXTURES["button"].menuOpen} />
      </div>
    </div>
  ),
};
