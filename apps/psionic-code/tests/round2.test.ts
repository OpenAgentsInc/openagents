import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { parseCliArgs } from "../src/cli.ts"
import {
  BUILTIN_SLASH_COMMANDS,
  DARKLIT_PSIONIC_THEME,
  LIGHT_PSIONIC_THEME,
  MONO_PSIONIC_THEME,
  WorkspaceFileIndex,
  applyAutocompleteItem,
  computeAutocompleteItems,
  discoverWorkspaceInstructions,
  expandPromptFileMentions,
  formatWorkspaceInstructionsBlock,
  resolveThemePreset
} from "../src/index.ts"

describe("Round 2 parity — / and @ autocomplete, instructions discovery, and themes", () => {
  it("fuzzy-completes slash commands and @file mentions cleanly", () => {
    const slashItems = computeAutocompleteItems("/comp", { commands: BUILTIN_SLASH_COMMANDS })
    expect(slashItems.length).toBeGreaterThanOrEqual(1)
    expect(slashItems[0]?.label).toContain("/compact")
    expect(applyAutocompleteItem("/comp", slashItems[0]!)).toBe("/compact ")

    const files = ["src/tui/chatApp.ts", "src/tui/markdown.ts", "package.json", "README.md"]
    const fileItems = computeAutocompleteItems("Explain @mark", { workspaceFiles: files })
    expect(fileItems.length).toBeGreaterThanOrEqual(1)
    expect(fileItems[0]?.label).toBe("@src/tui/markdown.ts")
    expect(applyAutocompleteItem("Explain @mark", fileItems[0]!)).toBe(
      "Explain @src/tui/markdown.ts "
    )
  })

  it("discovers workspace AGENTS.md / CLAUDE.md instructions and expands confined @file mentions", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-r2-"))
    fs.mkdirSync(path.join(tmpRoot, ".git"))
    fs.mkdirSync(path.join(tmpRoot, "src"))
    fs.writeFileSync(path.join(tmpRoot, "AGENTS.md"), "Always run tests before shipping.\n", "utf8")
    fs.writeFileSync(path.join(tmpRoot, "src", "app.ts"), "export const answer = 42\n", "utf8")

    try {
      const files = discoverWorkspaceInstructions(path.join(tmpRoot, "src"))
      expect(files).toHaveLength(1)
      expect(formatWorkspaceInstructionsBlock(files)).toContain("Always run tests before shipping.")

      const expanded = expandPromptFileMentions(
        "Review @src/app.ts and ignore alice@example.com plus @../etc/passwd",
        tmpRoot
      )
      expect(expanded.attachedPaths).toEqual(["src/app.ts"])
      expect(expanded.promptForModel).toContain('<attached_file path="src/app.ts">')
      expect(expanded.promptForModel).toContain("export const answer = 42")
      expect(expanded.promptForModel).not.toContain('<attached_file path="../etc/passwd')

      const index = new WorkspaceFileIndex(tmpRoot)
      expect(index.getFiles()).toContain("src/app.ts")
      expect(index.getFiles()).toContain("AGENTS.md")
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  it("resolves dark, light, and none themes from CLI flag, env vars, and NO_COLOR", () => {
    expect(parseCliArgs(["--theme", "light"]).themeName).toBe("light")
    expect(parseCliArgs(["--theme", "invalid"]).mode).toBe("error")

    expect(resolveThemePreset("light", {}).tokens).toBe(LIGHT_PSIONIC_THEME)
    expect(resolveThemePreset("none", {}).tokens).toBe(MONO_PSIONIC_THEME)
    expect(resolveThemePreset(undefined, { NO_COLOR: "1" }).name).toBe("none")
    expect(resolveThemePreset(undefined, { CODER_THEME: "light" }).name).toBe("light")
    expect(resolveThemePreset(undefined, {}).tokens).toBe(DARKLIT_PSIONIC_THEME)
  })
})
