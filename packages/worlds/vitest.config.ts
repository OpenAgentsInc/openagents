import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    include: ["worlds.test.ts"],
    testTimeout: 15000
  }
})
