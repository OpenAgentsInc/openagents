// Firm reason: 6 (Vitest configuration wiring @effect/doctest/Plugin to execute runnable Effect v4 Markdown documentation snippets).
import * as Doctest from "@effect/doctest/Plugin"
import { defineConfig } from "vitest/config"

export default defineConfig({
  plugins: [Doctest.plugin()],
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
