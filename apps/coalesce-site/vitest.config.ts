import { defineConfig } from "vitest/config"
import { coaxWgslPlugin } from "../../scripts/vite-plugin-coax-wgsl.mjs"

export default defineConfig({
  plugins: [coaxWgslPlugin()],
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    testTimeout: 20_000
  }
})
