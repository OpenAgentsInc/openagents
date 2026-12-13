// Firm reason: 6 (Vitest configuration wiring @effect/doctest/Plugin to execute runnable Effect v4 Markdown documentation snippets).
import path from "node:path"
import * as Doctest from "@effect/doctest/Plugin"
import { defineConfig } from "vitest/config"

export default defineConfig({
  plugins: [Doctest.plugin()],
  resolve: {
    alias: {
      "@openagentsinc/workspace-sdk": path.resolve(
        import.meta.dirname,
        "packages/workspace-sdk/Generated/ts/workspace-client.ts"
      )
    }
  },
  test: {
    passWithNoTests: false,
    testTimeout: 30_000,
    include: [],
    includeSource: [
      "docs/effect-http-api-and-doctest.md",
      "apps/web/content/docs/**/*.md"
    ]
  }
})
