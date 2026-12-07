import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { pathToFileURL } from "node:url"
import { describe, expect, it } from "vitest"
import {
  ENABLE_WEB_EXTENDED_WORKSPACE_UI,
  isWebExtendedWorkspaceUiEnabled
} from "@openagentsinc/shared/workspace-flags.ts"

const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(here, "../../../..")

/**
 * Phase 9.6 rule: flag-off surfaces (`ENABLE_WEB_EXTENDED_WORKSPACE_UI`) stay
 * disabled by default and must pass the same Darklit zero-target lint gates
 * before turning on.
 */
const FLAG_OFF_SURFACES = [
  "packages/ui/src/IssuesInboxPane.ts",
  "packages/ui/src/PullRequestReviewPane.ts",
  "packages/ui/src/WorkflowRunsPanel.ts",
  "apps/web/src/client/pages/ProjectWorkspacePage.ts"
] as const

describe("Flag-off surface Darklit gate (#14436 Phase 9.6)", () => {
  it("keeps ENABLE_WEB_EXTENDED_WORKSPACE_UI off by default", () => {
    expect(ENABLE_WEB_EXTENDED_WORKSPACE_UI).toBe(false)
    expect(isWebExtendedWorkspaceUiEnabled()).toBe(false)
  })

  it("enforces zero-target Darklit lint rules on every flag-off surface", async () => {
    const lintUrl = pathToFileURL(path.join(repoRoot, "scripts/design-lint.mjs")).href
    const { countFile } = (await import(/* @vite-ignore */ lintUrl)) as {
      readonly countFile: (relPath: string, source: string) => Record<string, number>
    }
    const zeroTargets = [
      "dropShadows",
      "shadowClasses",
      "hexLiteralsCss",
      "smallFontSizes",
      "offScaleRadii",
      "uppercaseCss",
      "uppercaseClass",
      "spinners",
      "emoji",
      "signInStrings",
      "bounceEasings",
      "offScaleIcons",
      "headerMultipleBadges",
      "multiMidDots",
      "retiredTerms"
    ] as const

    for (const rel of FLAG_OFF_SURFACES) {
      const source = fs.readFileSync(path.join(repoRoot, rel), "utf8")
      const counts = countFile(rel, source)
      for (const key of zeroTargets) {
        expect(counts[key], `${rel} violates ${key}`).toBe(0)
      }
    }
  })
})
