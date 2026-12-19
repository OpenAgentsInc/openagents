import path from "node:path"
import { fileURLToPath } from "node:url"
import { defineConfig } from "vitest/config"
import { tearVitestPlugin } from "@anomaly/tear/vitest"

const here = path.dirname(fileURLToPath(import.meta.url))

export default defineConfig({
  plugins: [
    tearVitestPlugin({
      seed: 1n,
      isolate: "file",
      failOnLeakedTimers: true,
      watchdogMs: 60_000
    })
  ],
  resolve: {
    alias: {
      "#capabilities/cloud": path.join(here, "apps/psionic-code/src/capabilities/cloud.disabled.ts"),
      "#capabilities/delegates": path.join(
        here,
        "apps/psionic-code/src/capabilities/delegates.disabled.ts"
      ),
      "#capabilities/tbench": path.join(here, "apps/psionic-code/src/capabilities/tbench.disabled.ts"),
      "#capabilities/tbench-ui": path.join(
        here,
        "apps/psionic-code/src/capabilities/tbenchUi.disabled.ts"
      ),
      "#capabilities/trace-seller": path.join(
        here,
        "apps/psionic-code/src/capabilities/traceSeller.disabled.ts"
      )
    }
  },
  define: {
    __PSIONIC_BUILD_PROFILE__: JSON.stringify("local-psionic"),
    __PSIONIC_FEATURE_CLOUD__: "false",
    __PSIONIC_FEATURE_REMOTE__: "false",
    __PSIONIC_FEATURE_OTEL__: "false",
    __PSIONIC_FEATURE_UPDATER__: "false",
    __PSIONIC_FEATURE_DEV_TBENCH__: "false",
    __PSIONIC_FEATURE_WORKSPACE_TRUST__: "false",
    __PSIONIC_FEATURE_DELEGATES__: "false",
    __PSIONIC_FEATURE_TRACE_SELLER__: "false"
  },
  test: {
    maxWorkers: 4,
    include: [
      "packages/**/*.dst.ts",
      "packages/**/*.dst.test.ts",
      "apps/**/*.dst.ts",
      "apps/**/*.dst.test.ts",
      "tests/tear-regressions/**/*.ts",
      "apps/psionic-code/tests/tear-*.test.ts"
    ],
    testTimeout: 30_000
  }
})
