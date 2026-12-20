import { effectComponent, type Meta, type StoryObj } from "@openagentsinc/storybook-effect-ui"
import {
  TooltipsAndPopoversShowcase,
  type TooltipsAndPopoversProps
} from "../../src/platform-ui/TooltipsAndPopovers.ts"

const meta: Meta<TooltipsAndPopoversProps> = {
  title: "Platform UI/Tooltips, Popovers & UiProvider",
  tags: ["autodocs"],
  render: () => effectComponent(TooltipsAndPopoversShowcase),
  args: {
    sectionMode: "all",
    activeGlossaryTerm: "kv-cache",
    initialWebhookUrl: "http://insecure-webhook-endpoint",
    locale: "en-US",
    density: "default",
    cursorStyle: "pointer"
  },
  argTypes: {
    sectionMode: {
      control: { type: "select" },
      options: ["all", "copy-tooltips", "glossary-decorators", "popovers", "ui-provider"]
    },
    activeGlossaryTerm: {
      control: { type: "select" },
      options: ["none", "kv-cache", "atif", "seatbelt", "noise-ik"]
    },
    initialWebhookUrl: {
      control: { type: "text" },
      description: "Initial endpoint URL in Add Webhook / Secret popover"
    },
    locale: {
      control: { type: "inline-radio" },
      options: ["en-US", "de-DE", "ja-JP"]
    },
    density: {
      control: { type: "inline-radio" },
      options: ["compact", "default", "spacious"]
    },
    cursorStyle: {
      control: { type: "inline-radio" },
      options: ["pointer", "default"]
    }
  }
}

export default meta
type Story = StoryObj<TooltipsAndPopoversProps>

export const CopyTooltipStates: Story = {
  args: {
    sectionMode: "copy-tooltips"
  }
}

export const InlineGlossaryTriggerDecorators: Story = {
  args: {
    sectionMode: "glossary-decorators",
    activeGlossaryTerm: "atif"
  }
}

export const HoverAndInvalidShakePopover: Story = {
  args: {
    sectionMode: "popovers",
    initialWebhookUrl: "http://unencrypted-hook.local/callback"
  }
}

export const UiProviderRouterAndConfigPort: Story = {
  args: {
    sectionMode: "ui-provider",
    locale: "de-DE",
    density: "compact",
    cursorStyle: "pointer"
  }
}
