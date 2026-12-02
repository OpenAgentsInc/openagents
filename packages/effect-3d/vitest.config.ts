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
    include: [
      "effect-3d.test.tsx",
      "render-graph.test.ts",
      "tensor-viz.test.tsx",
      "grid-pylon.test.tsx",
      "hud.test.tsx",
      "camera-picking-stream.test.tsx"
    ],
    environment: "node"
  }
})
