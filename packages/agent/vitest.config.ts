// Firm reason: 6 (Approved packages/agent TypeScript Effect v4 workspace exception #14321)
import path from "node:path"
import { fileURLToPath } from "node:url"
import { defineConfig } from "vitest/config"

const here = path.dirname(fileURLToPath(import.meta.url))

export default defineConfig({
  root: here,
  test: {
    maxWorkers: 4,
    include: ["**/*.test.ts", "**/*.test.tsx"],
    exclude: ["**/node_modules/**", "**/dist/**", "**/*.dst.test.ts"],
    environment: "node"
  }
})
