import path from "node:path"
import { fileURLToPath } from "node:url"
import { defineConfig } from "vitest/config"

const here = path.dirname(fileURLToPath(import.meta.url))

export default defineConfig({
  root: here,
  resolve: {
    conditions: [
      "psionic-cloud",
      "psionic-delegates",
      "psionic-trace-seller",
      "psionic-wallet",
      "psionic-earn",
      "psionic-dev-tbench",
      "import",
      "module",
      "node",
      "default"
    ],
    alias: {
      "#capabilities/cloud": path.join(here, "src/capabilities/cloud.live.ts"),
      "#capabilities/delegates": path.join(here, "src/capabilities/delegates.live.ts"),
      "#capabilities/tbench": path.join(here, "src/capabilities/tbench.live.ts"),
      "#capabilities/tbench-ui": path.join(here, "src/capabilities/tbenchUi.live.ts"),
      "#capabilities/trace-seller": path.join(here, "src/capabilities/traceSeller.live.ts"),
      "#capabilities/wallet": path.join(here, "src/capabilities/wallet.live.ts"),
      "#capabilities/earn": path.join(here, "src/capabilities/earn.live.ts")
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
    __PSIONIC_FEATURE_TRACE_SELLER__: "true",
    __PSIONIC_FEATURE_WALLET__: "true",
    __PSIONIC_FEATURE_EARN__: "true"
  },
  test: {
    maxWorkers: 1,
    env: {
      PSIONIC_V06_VERSION_OVERRIDE: "0.6.0-rc.1",
      PSIONIC_V05_VERSION_OVERRIDE: "0.5.0-alpha.0",
      PSIONIC_V04_VERSION_OVERRIDE: "0.5.0-alpha.0"
    },
    setupFiles: ["./tests/setup-registry-guard.ts"],
    include: ["tests/v04-*.test.ts"],
    exclude: ["**/node_modules/**", "**/dist/**"],
    environment: "node"
  }
})
