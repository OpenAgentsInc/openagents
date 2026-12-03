import path from "node:path"
import { fileURLToPath } from "node:url"
import { defineConfig } from "vitest/config"

const here = path.dirname(fileURLToPath(import.meta.url))

export default defineConfig({
  root: here,
  resolve: {
    alias: {
      "@openagentsinc/effect-3d/jsx-dev-runtime": path.resolve(here, "jsx-dev-runtime.ts"),
      "@openagentsinc/effect-3d/jsx-runtime": path.resolve(here, "jsx-runtime.ts"),
      "@openagentsinc/effect-3d": path.resolve(here, "index.ts")
    }
  },
  test: {
    include: ["**/*.test.ts", "**/*.test.tsx"],
    exclude: ["**/node_modules/**", "**/dist/**"],
    environment: "node"
  }
})
