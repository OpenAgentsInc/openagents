import path from "node:path";
import { fileURLToPath } from "node:url";
import type { StorybookConfig } from "@storybook/react-vite";
import stylex from "@stylexjs/unplugin";
import { mergeConfig } from "vite";

const storybookConfigDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(storybookConfigDir, "../../..");
const tokensStylexPath = path.join(repoRoot, "packages/design-tokens/src/tokens.stylex.ts");
const fontsDir = path.join(repoRoot, "packages/design-tokens/fonts");

const config: StorybookConfig = {
  stories: ["../src/stories/**/*.stories.tsx"],
  addons: ["@storybook/addon-a11y"],
  framework: {
    name: "@storybook/react-vite",
    options: {},
  },
  async viteFinal(baseConfig) {
    return mergeConfig(baseConfig, {
      plugins: [
        stylex.vite({
          useCSSLayers: {
            before: ["reset", "base"],
            prefix: "oa",
          },
          devMode: "full",
          devPersistToDisk: false,
          aliases: {
            "@openagentsinc/design-tokens/tokens.stylex": [tokensStylexPath],
          },
          externalPackages: ["@openagentsinc/design-tokens", "@openagentsinc/ui-kit"],
          unstable_moduleResolution: {
            type: "commonJS",
            rootDir: repoRoot,
          },
        }),
      ],
      resolve: {
        alias: {
          "@oa-fonts": fontsDir,
          "@openagentsinc/design-tokens/tokens.stylex": tokensStylexPath,
        },
      },
      server: {
        fs: {
          allow: [repoRoot],
        },
      },
    });
  },
};

export default config;
