import path from "node:path"
import { fileURLToPath } from "node:url"
import { defineConfig } from "vitest/config"

const here = path.dirname(fileURLToPath(import.meta.url))

export default defineConfig({
  root: here,
  resolve: {
    conditions: ["psionic-cloud", "psionic-delegates", "psionic-dev-tbench", "import", "module", "node", "default"],
    alias: {
      "#capabilities/cloud": path.join(here, "src/capabilities/cloud.live.ts"),
      "#capabilities/delegates": path.join(here, "src/capabilities/delegates.live.ts"),
      "#capabilities/tbench": path.join(here, "src/capabilities/tbench.live.ts"),
      "#capabilities/tbench-ui": path.join(here, "src/capabilities/tbenchUi.live.ts"),
      "#capabilities/trace-seller": path.join(here, "src/capabilities/traceSeller.disabled.ts"),
      "#capabilities/wallet": path.join(here, "src/capabilities/wallet.disabled.ts"),
      "#capabilities/earn": path.join(here, "src/capabilities/earn.disabled.ts")
    }
  },
  define: {
    __PSIONIC_BUILD_PROFILE__: JSON.stringify("cloud"),
    __PSIONIC_FEATURE_CLOUD__: "true",
    __PSIONIC_FEATURE_REMOTE__: "true",
    __PSIONIC_FEATURE_OTEL__: "true",
    __PSIONIC_FEATURE_UPDATER__: "true",
    __PSIONIC_FEATURE_DEV_TBENCH__: "true",
    __PSIONIC_FEATURE_WORKSPACE_TRUST__: "false",
    __PSIONIC_FEATURE_DELEGATES__: "true",
    __PSIONIC_FEATURE_TRACE_SELLER__: "false",
    __PSIONIC_FEATURE_WALLET__: "false",
    __PSIONIC_FEATURE_EARN__: "false"
  },
  test: {
    maxWorkers: 4,
    testTimeout: 20_000,
    setupFiles: ["./tests/setup-registry-guard.ts"],
    include: ["tests/**/*.test.ts"],
    exclude: ["**/node_modules/**", "**/dist/**", "**/*.dst.test.ts", "tests/v04-*.test.ts"],
    environment: "node"
  }
})
