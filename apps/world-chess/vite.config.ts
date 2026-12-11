import path from "node:path"
import { fileURLToPath } from "node:url"
import { defineConfig } from "vite"

const here = path.dirname(fileURLToPath(import.meta.url))

export default defineConfig({
  root: here,
  base: process.env.WORLD_CHESS_BASE || "/",
  resolve: {
    conditions: ["development"]
  },
  server: {
    port: 5180,
    strictPort: false,
    fs: {
      allow: [path.resolve(here, "../..")]
    }
  },
  build: {
    outDir: path.resolve(here, "dist"),
    emptyOutDir: true,
    target: "es2022"
  }
})
