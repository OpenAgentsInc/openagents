import path from "node:path"
import { fileURLToPath } from "node:url"
import tailwindcss from "@tailwindcss/vite"
import type { StorybookConfig } from "@openagentsinc/storybook-effect-ui"
import { openTuiStorybookPlugin } from "../src/tui/vitePlugin.ts"

const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(here, "../../..")
const uiFontsDir = path.resolve(repoRoot, "packages/ui/fonts")

const config: StorybookConfig = {
  framework: "@openagentsinc/storybook-effect-ui",
  stories: [
    "../docs/**/*.mdx",
    "../../../packages/ui/src/**/*.stories.ts",
    "../stories/**/*.stories.ts"
  ],
  addons: [
    {
      name: "@storybook/addon-essentials",
      options: {
        actions: false,
        backgrounds: false,
        measure: false,
        outline: false,
        highlight: false,
        viewport: false,
        toolbars: false
      }
    },
    "@storybook/addon-a11y"
  ],
  staticDirs: [
    {
      from: uiFontsDir,
      to: "/fonts"
    }
  ],
  core: {
    disableTelemetry: true,
    disableWhatsNewNotifications: true
  },
  viteFinal: async (viteConfig) => ({
    ...viteConfig,
    plugins: [...(viteConfig.plugins ?? []), tailwindcss(), openTuiStorybookPlugin()],
    optimizeDeps: {
      ...viteConfig.optimizeDeps,
      include: [
        ...(viteConfig.optimizeDeps?.include ?? []),
        "effect",
        "effect/ui",
        "effect/ui/html"
      ]
    },
    server: {
      ...viteConfig.server,
      fs: {
        ...viteConfig.server?.fs,
        allow: [
          ...(viteConfig.server?.fs?.allow ?? []),
          repoRoot
        ]
      }
    }
  })
}

export default config
