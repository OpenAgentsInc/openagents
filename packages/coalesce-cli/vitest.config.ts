import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    exclude: ["node_modules/**", "dist/**"],
    testTimeout: 90_000,
    hookTimeout: 30_000,
    passWithNoTests: false
  }
})
