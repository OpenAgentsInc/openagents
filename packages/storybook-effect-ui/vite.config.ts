import path from "node:path"
import { fileURLToPath } from "node:url"
import { defineConfig } from "vite"

const here = path.dirname(fileURLToPath(import.meta.url))

export default defineConfig({
  root: here,
  build: {
    outDir: path.resolve(here, "dist"),
    emptyOutDir: true,
    sourcemap: true,
    minify: false,
    target: "es2022",
    lib: {
      entry: {
        index: path.resolve(here, "src/index.ts"),
        preset: path.resolve(here, "src/preset.ts"),
        "entry-preview": path.resolve(here, "src/entry-preview.ts"),
        "entry-preview-docs": path.resolve(here, "src/entry-preview-docs.ts"),
        "portable-stories": path.resolve(here, "src/portable-stories.ts"),
        defineStoriesRuntime: path.resolve(here, "src/defineStoriesRuntime.ts"),
        events: path.resolve(here, "src/events.ts")
      },
      formats: ["es"]
    },
    rollupOptions: {
      external: (id) =>
        id === "effect" ||
        id.startsWith("effect/") ||
        id === "storybook" ||
        id.startsWith("storybook/") ||
        id.startsWith("@storybook/") ||
        id === "@openagentsinc/ui" ||
        id.startsWith("@openagentsinc/ui/") ||
        id === "typescript" ||
        id === "vite" ||
        id.startsWith("node:")
    }
  }
})
