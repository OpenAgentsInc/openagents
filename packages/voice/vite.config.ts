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
      "@openagentsinc/voice/contracts": path.resolve(here, "src/contracts.ts"),
      "@openagentsinc/voice/protocol": path.resolve(here, "src/protocol.ts"),
      "@openagentsinc/voice/audio": path.resolve(here, "src/audio.ts"),
      "@openagentsinc/voice/client": path.resolve(here, "src/client.ts"),
      "@openagentsinc/voice/ambient": path.resolve(here, "src/ambientController.ts"),
      "@openagentsinc/voice/tokens": path.resolve(here, "src/tokens.ts"),
      "@openagentsinc/voice/psionic-csm": path.resolve(here, "src/psionicCsm.ts"),
      "@openagentsinc/voice": path.resolve(here, "index.ts")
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
        contracts: path.resolve(here, "src/contracts.ts"),
        protocol: path.resolve(here, "src/protocol.ts"),
        audio: path.resolve(here, "src/audio.ts"),
        client: path.resolve(here, "src/client.ts"),
        ambientController: path.resolve(here, "src/ambientController.ts"),
        tokens: path.resolve(here, "src/tokens.ts"),
        psionicCsm: path.resolve(here, "src/psionicCsm.ts")
      },
      formats: ["es"]
    },
    rolldownOptions: {
      external: (id) =>
        id === "effect" ||
        id.startsWith("effect/") ||
        id.startsWith("@openagentsinc/") ||
        id.startsWith("node:")
    }
  }
})
