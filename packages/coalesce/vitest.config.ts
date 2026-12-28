import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts", "src/**/*.test.ts"],
    exclude: ["templates/**", "node_modules/**", "dist/**"],
    passWithNoTests: true,
    testTimeout: 30_000
  }
})
