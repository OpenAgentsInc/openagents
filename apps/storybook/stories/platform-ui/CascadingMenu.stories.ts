import { effectComponent, type Meta, type StoryObj } from "@openagentsinc/storybook-effect-ui"
import {
  CascadingMenuShowcase,
  type CascadingMenuProps
} from "../../src/platform-ui/CascadingMenu.ts"

const meta: Meta<CascadingMenuProps> = {
  title: "Platform UI/Cascading Menu",
  tags: ["autodocs"],
  render: () => effectComponent(CascadingMenuShowcase),
  args: {
    sectionFocus: "all",
    initialSubmenu: "open-ide",
    showSafeTriangle: false,
    alwaysShowRowActions: false,
    diffMode: "split",
    density: "comfortable"
  },
  argTypes: {
    sectionFocus: {
      control: { type: "select" },
      options: ["all", "submenus", "checks-radios", "quick-actions"],
      description: "Focus the compound menu on all capabilities or isolate one section"
    },
    initialSubmenu: {
      control: { type: "select" },
      options: ["none", "open-ide", "share-export", "assign-reviewer"],
      description: "Nested Menu.Sub open on mount"
    },
    showSafeTriangle: {
      control: { type: "boolean" },
      description: "Render diagonal safe-triangle hover corridor SVG overlay"
    },
    alwaysShowRowActions: {
      control: { type: "boolean" },
      description: "Pin inline hover quick-action buttons open for inspection"
    },
    diffMode: {
      control: { type: "inline-radio" },
      options: ["split", "unified"]
    },
    density: {
      control: { type: "inline-radio" },
      options: ["compact", "comfortable"]
    }
  }
}

export default meta
type Story = StoryObj<CascadingMenuProps>

export const FullCascadingMenu: Story = {
  args: {
    sectionFocus: "all",
    initialSubmenu: "open-ide",
    showSafeTriangle: false
  }
}

export const SubmenuSafeTriangleOverlay: Story = {
  args: {
    sectionFocus: "submenus",
    initialSubmenu: "share-export",
    showSafeTriangle: true
  }
}

export const CheckboxAndRadioSections: Story = {
  args: {
    sectionFocus: "checks-radios",
    initialSubmenu: "none",
    diffMode: "unified",
    density: "compact"
  }
}

export const HoverRowQuickActions: Story = {
  args: {
    sectionFocus: "quick-actions",
    initialSubmenu: "none",
    alwaysShowRowActions: true
  }
}
