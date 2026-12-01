import path from "node:path"
import { fileURLToPath } from "node:url"
import { defineConfig } from "vitest/config"

const here = path.dirname(fileURLToPath(import.meta.url))

export default defineConfig({
  root: here,
  resolve: {
    alias: {
      "@openagents/effect-3d/jsx-dev-runtime": path.resolve(here, "jsx-dev-runtime.ts"),
      "@openagents/effect-3d/jsx-runtime": path.resolve(here, "jsx-runtime.ts"),
      "@openagents/effect-3d": path.resolve(here, "index.ts")
    }
  },
  test: {
    include: ["effect-3d.test.tsx"],
    environment: "node"
  }
})
