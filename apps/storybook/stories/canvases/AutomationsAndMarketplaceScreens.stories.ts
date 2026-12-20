import type { Meta, StoryObj } from "@openagentsinc/storybook-effect-ui"
import {
  type AutomationsAndMarketplaceStoryArgs,
  makeAutomationsAndMarketplaceStoryTarget
} from "../../src/canvases/AutomationsAndMarketplace.ts"

const meta: Meta<AutomationsAndMarketplaceStoryArgs> = {
  title: "Product Screens/Automations Builder & Skills Marketplace",
  tags: ["autodocs"],
  parameters: {
    layout: "fullscreen"
  },
  render: () => makeAutomationsAndMarketplaceStoryTarget(),
  args: {
    screen: "automations",
    cadence: "weekdays",
    drawerOpen: true,
    selectedConnectorId: "mkt-github"
  },
  argTypes: {
    screen: {
      control: { type: "select" },
      options: ["automations", "marketplace"],
      description: "Active Product Screen (Automations RRULE Builder & Triage Inbox vs Skills & MCP Marketplace)"
    },
    cadence: {
      control: { type: "select" },
      options: ["daily", "weekdays", "weekly", "cron"],
      description: "Initial RRULE schedule cadence preset"
    },
    drawerOpen: {
      control: { type: "boolean" },
      description: "Open the OAuth / MCP Tool Permission Drawer"
    },
    selectedConnectorId: {
      control: { type: "select" },
      options: [
        "mkt-github",
        "mkt-linear",
        "mkt-cloudflare",
        "mkt-gdocs",
        "mkt-semgrep",
        "mkt-postgres"
      ],
      description: "Focused connector in the MCP Permission Drawer"
    }
  }
}

export default meta
type Story = StoryObj<AutomationsAndMarketplaceStoryArgs>

export const AutomationsRruleBuilderAndInbox: Story = {
  args: {
    screen: "automations",
    cadence: "weekdays",
    drawerOpen: false,
    selectedConnectorId: "mkt-github"
  }
}

export const SkillsPluginsAndConnectorsMarketplace: Story = {
  args: {
    screen: "marketplace",
    cadence: "weekdays",
    drawerOpen: false,
    selectedConnectorId: "mkt-github"
  }
}

export const McpConnectorPermissionDrawer: Story = {
  args: {
    screen: "marketplace",
    cadence: "weekdays",
    drawerOpen: true,
    selectedConnectorId: "mkt-github"
  }
}
