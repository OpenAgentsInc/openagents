import path from "node:path"
import { fileURLToPath } from "node:url"
import { defineConfig } from "vite"

const here = path.dirname(fileURLToPath(import.meta.url))

export default defineConfig({
  server: {
    fs: {
      allow: [path.resolve(here, "../..")]
    }
  },
  resolve: {
    alias: {
      "@openagentsinc/effect-3d/sim": path.resolve(here, "src/sim/index.ts"),
      "@openagentsinc/effect-3d/audio": path.resolve(here, "src/audio.ts"),
      "@openagentsinc/effect-3d/assets/gltf-lite": path.resolve(here, "src/assets/gltf-lite.ts"),
      "@openagentsinc/effect-3d/jsx-dev-runtime": path.resolve(here, "jsx-dev-runtime.ts"),
      "@openagentsinc/effect-3d/jsx-runtime": path.resolve(here, "jsx-runtime.ts"),
      "@openagentsinc/effect-3d": path.resolve(here, "index.ts")
    }
  },
  build: {
    outDir: path.resolve(here, "dist"),
    emptyOutDir: false,
    sourcemap: true,
    target: "es2022",
    minify: false,
    lib: {
      entry: {
        index: path.resolve(here, "index.ts"),
        sim: path.resolve(here, "src/sim/index.ts"),
        audio: path.resolve(here, "src/audio.ts"),
        "gltf-lite": path.resolve(here, "src/assets/gltf-lite.ts"),
        "jsx-runtime": path.resolve(here, "jsx-runtime.ts"),
        "jsx-dev-runtime": path.resolve(here, "jsx-dev-runtime.ts")
      },
      formats: ["es"]
    },
    rolldownOptions: {
      external: (id) =>
        id === "effect" ||
        id.startsWith("effect/") ||
        id.startsWith("node:")
    }
  }
})
