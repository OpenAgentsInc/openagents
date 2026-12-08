import path from "node:path"
import { fileURLToPath } from "node:url"
import { defineConfig } from "vitest/config"

const here = path.dirname(fileURLToPath(import.meta.url))

export default defineConfig({
  root: here,
  resolve: {
    alias: {
      "@openagentsinc/voice/contracts": path.resolve(here, "src/contracts.ts"),
      "@openagentsinc/voice/protocol": path.resolve(here, "src/protocol.ts"),
      "@openagentsinc/voice/audio": path.resolve(here, "src/audio.ts"),
      "@openagentsinc/voice/client": path.resolve(here, "src/client.ts"),
      "@openagentsinc/voice/ambient": path.resolve(here, "src/ambientController.ts"),
      "@openagentsinc/voice/tokens": path.resolve(here, "src/tokens.ts"),
      "@openagentsinc/voice": path.resolve(here, "index.ts")
    }
  },
  test: {
    include: ["**/*.test.ts", "**/*.test.tsx"],
    exclude: ["**/node_modules/**", "**/dist/**"],
    environment: "node"
  }
})
