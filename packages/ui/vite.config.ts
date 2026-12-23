import path from "node:path"
import { fileURLToPath } from "node:url"

const here = path.dirname(fileURLToPath(import.meta.url))

export default {
  build: {
    outDir: path.resolve(here, "dist"),
    emptyOutDir: false,
    sourcemap: true,
    target: "es2022",
    minify: false,
    lib: {
      entry: {
        index: path.resolve(here, "src/index.ts"),
        arcade: path.resolve(here, "src/arcade/index.ts"),
        contracts: path.resolve(here, "src/contracts/index.ts"),
        tokens: path.resolve(here, "src/tokens/index.ts"),
        icons: path.resolve(here, "src/icons/index.ts"),
        dom: path.resolve(here, "src/dom/index.ts"),
        primitives: path.resolve(here, "src/primitives/index.ts"),
        ai: path.resolve(here, "src/ai/index.ts"),
        composer: path.resolve(here, "src/composer/index.ts"),
        workbench: path.resolve(here, "src/workbench/index.ts"),
        "desktop-kit": path.resolve(here, "src/desktop-kit/index.ts"),
        voice: path.resolve(here, "src/voice/index.ts"),
        wallet: path.resolve(here, "src/wallet/index.ts"),
        explorer: path.resolve(here, "src/explorer/index.ts"),
        showcase: path.resolve(here, "src/showcase/index.ts"),
        experimental: path.resolve(here, "src/experimental/index.ts")
      },
      formats: ["es"]
    },
    rolldownOptions: {
      external: (id: string) =>
        id === "effect" ||
        id.startsWith("effect/") ||
        id === "@floating-ui/dom" ||
        id.startsWith("@openagentsinc/") ||
        id.startsWith("@ui-sdk/") ||
        id.startsWith("node:")
    }
  }
}
