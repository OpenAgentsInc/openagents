import "./overrides.css"
import type { Preview } from "@openagentsinc/storybook-effect-ui"
import { applyColorTheme } from "@openagentsinc/ui/tokens"
import { darklitStorybookTheme } from "./theme.ts"

try {
  applyColorTheme("darklit", { persist: false })
} catch {
  // Non-DOM contexts ignore theme application safely.
}

const preview: Preview = {
  initialGlobals: {
    viewport: 1440,
    ground: "void",
    reducedMotion: false
  },
  parameters: {
    layout: "centered",
    controls: {
      expanded: true,
      hideNoControlsWarning: true
    },
    docs: {
      theme: darklitStorybookTheme
    },
    options: {
      storySort: {
        order: [
          "Overview",
          "Foundations",
          "Primitives",
          "Platform UI",
          "Patterns",
          "Workbench",
          "Canvases & Viewers",
          "Screens",
          "Product Screens",
          "Terminal",
          "Codex TUI",
          "Claude Code TUI"
        ]
      }
    }
  }
}

export default preview
