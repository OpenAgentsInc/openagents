import path from "node:path";
import { fileURLToPath } from "node:url";
import stylex from "@stylexjs/unplugin";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const desktopDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(desktopDir, "../..");
const tokensStylexPath = path.join(repoRoot, "packages/design-tokens/src/tokens.stylex.ts");

export default defineConfig({
  root: path.join(desktopDir, "src/renderer"),
  base: "./",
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
    react(),
  ],
  resolve: {
    alias: {
      "@oa-fonts": path.join(repoRoot, "packages/design-tokens/fonts"),
      "@openagentsinc/design-tokens/tokens.stylex": tokensStylexPath,
    },
  },
  server: {
    port: 5179,
    strictPort: true,
    fs: {
      allow: [repoRoot],
    },
  },
  build: {
    outDir: path.join(desktopDir, "dist/renderer"),
    emptyOutDir: true,
    sourcemap: true,
  },
});
