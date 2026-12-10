import { defineConfig } from "vitest/config"
import { tearVitestPlugin } from "@anomaly/tear/vitest"

export default defineConfig({
  plugins: [
    tearVitestPlugin({
      seed: 1n,
      isolate: "file",
      failOnLeakedTimers: true,
      watchdogMs: 60_000
    })
  ],
  test: {
    include: ["packages/**/*.dst.ts", "apps/**/*.dst.ts"],
    testTimeout: 30_000
  }
})
