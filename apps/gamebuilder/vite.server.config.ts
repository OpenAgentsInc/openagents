import path from "node:path"
import { fileURLToPath } from "node:url"
import { defineConfig } from "vite"

const here = path.dirname(fileURLToPath(import.meta.url))

export default defineConfig({
  resolve: {
    conditions: ["development"],
    alias: {
      "@openagentsinc/effect-3d/sim": path.resolve(here, "../../packages/effect-3d/src/sim/index.ts"),
      "@openagentsinc/effect-3d/audio": path.resolve(here, "../../packages/effect-3d/src/audio.ts"),
      "@openagentsinc/effect-3d/assets/gltf-lite": path.resolve(
        here,
        "../../packages/effect-3d/src/assets/gltf-lite.ts"
      ),
      "@openagentsinc/effect-3d": path.resolve(here, "../../packages/effect-3d/index.ts"),
      "@openagentsinc/worlds": path.resolve(here, "../../packages/worlds/index.ts")
    }
  },
  ssr: {
    noExternal: true
  },
  build: {
    ssr: path.resolve(here, "src/server/index.ts"),
    outDir: path.resolve(here, "dist/server"),
    emptyOutDir: true,
    target: "node22",
    minify: false,
    rolldownOptions: {
      external: (id) => id === "pg" || id === "ws" || id.startsWith("node:")
    }
  }
})
