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
    target: "node22",
    lib: {
      entry: {
        index: path.resolve(here, "index.ts"),
        transports: path.resolve(here, "transports.ts")
      },
      formats: ["es"]
    },
    rollupOptions: {
      external: (id) => id === "effect" || id.startsWith("effect/") || id.startsWith("node:")
    }
  }
})
