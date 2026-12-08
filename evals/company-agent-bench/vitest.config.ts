import path from "node:path"
import { fileURLToPath } from "node:url"
import { defineConfig } from "vitest/config"

const here = path.dirname(fileURLToPath(import.meta.url))

export default defineConfig({
  root: here,
  resolve: {
    alias: {
      "@effect/vitest": path.resolve(
        here,
        "../../packages/wallet/node_modules/@effect/vitest/dist/index.js"
      )
    }
  },
  test: {
    include: ["tests/**/*.test.ts"],
    exclude: ["**/node_modules/**", "**/dist/**"],
    environment: "node"
  }
})
