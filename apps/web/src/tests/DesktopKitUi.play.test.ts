// @vitest-environment happy-dom
import fs from "node:fs"
import path from "node:path"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { TestClock } from "effect/testing"
import { UiDesktopKitPage } from "../client/pages/UiDesktopKitPage.ts"
import { countFindMatches } from "@openagentsinc/ui/desktop-kit/index.ts"

describe("Root viewport scroll fix & Desktop Kit UI", () => {
  it("keeps html/body on overflow-x: clip without body overscroll-behavior trap", () => {
    const baseCss = fs.readFileSync(path.resolve(process.cwd(), "../../packages/ui/styles/base.css"), "utf8")
    const globalsCss = fs.readFileSync(path.resolve(process.cwd(), "../../packages/ui/styles/globals.css"), "utf8")

    assert.include(baseCss, "overflow-x: clip;")
    assert.notMatch(baseCss, /body\s*\{[^}]*overflow-x:\s*hidden/s)
    assert.notMatch(globalsCss, /body\s*\{[^}]*overscroll-behavior:\s*none/s)
  })

  it("counts live find-in-page matches accurately", () => {
    assert.strictEqual(countFindMatches("Desktop Kit and desktop kit", "desktop kit"), 2)
    assert.strictEqual(countFindMatches("Desktop Kit", ""), 0)
    assert.strictEqual(countFindMatches("Desktop Kit", "missing"), 0)
  })

  it.effect("renders /ui/desktop-kit and exercises DesktopFrame, Messages, and ArtifactPane", () =>
    Effect.gen(function*() {
      const play = yield* HtmlPlay.make(UiDesktopKitPage, { theme: "dark" })
      yield* TestClock.adjust("20 millis")

      yield* play.expect(Locator.testId("ui-desktop-kit-page")).toExist()
      yield* play.expect(Locator.testId("dk-desktop-frame")).toExist()
      yield* play.expect(Locator.testId("dk-surface")).toHaveAttribute("data-dk-palette", "warm")
      yield* play.expect(Locator.testId("dk-surface")).toHaveAttribute("data-dk-density", "default")

      // Switch palette & density
      yield* play.click(Locator.testId("dk-palette-control-neutral"))
      yield* play.expect(Locator.testId("dk-surface")).toHaveAttribute("data-dk-palette", "neutral")
      yield* play.click(Locator.testId("dk-density-control-compact"))
      yield* play.expect(Locator.testId("dk-surface")).toHaveAttribute("data-dk-density", "compact")

      // Collapse & expand sidebar
      yield* play.expect(Locator.testId("dk-sidebar")).toHaveAttribute("data-collapsed", "false")
      yield* play.click(Locator.testId("dk-sidebar-collapse"))
      yield* play.expect(Locator.testId("dk-sidebar")).toHaveAttribute("data-collapsed", "true")
      yield* play.click(Locator.testId("dk-sidebar-expand"))
      yield* play.expect(Locator.testId("dk-sidebar")).toHaveAttribute("data-collapsed", "false")

      // Switch segmented mode [Chat | Cowork | Code]
      yield* play.click(Locator.testId("dk-frame-mode-cowork"))
      yield* play.expect(Locator.testId("dk-desktop-frame")).toHaveAttribute("data-mode", "cowork")

      // Toggle Thinking & Tool disclosures + Message actions
      yield* play.expect(Locator.testId("dk-thinking-frame-think")).toHaveAttribute("data-open", "true")
      yield* play.click(Locator.testId("dk-thinking-toggle-frame-think"))
      yield* play.expect(Locator.testId("dk-thinking-frame-think")).toHaveAttribute("data-open", "false")

      yield* play.click(Locator.testId("dk-tool-toggle-frame-tool"))
      yield* play.expect(Locator.testId("dk-tool-frame-tool")).toHaveAttribute("data-open", "false")

      yield* play.click(Locator.testId("dk-msg-copy-frame-asst"))
      yield* play.expect(Locator.testId("dk-msg-copy-frame-asst")).toHaveAttribute("data-active", "true")
      yield* play.click(Locator.testId("dk-msg-vote-up-frame-asst"))
      yield* play.expect(Locator.testId("dk-msg-vote-up-frame-asst")).toHaveAttribute("data-active", "true")

      // New Chat -> Starter Grid -> pick starter card
      yield* play.click(Locator.testId("dk-new-chat"))
      yield* play.expect(Locator.testId("dk-starter-s-diff")).toExist()
      yield* play.click(Locator.testId("dk-starter-s-diff"))
      yield* play.expect(Locator.testId("dk-user-bubble-frame-user")).toExist()

      // Artifact pane mode switching (Diff -> Preview -> Raw) + Copy / Save
      yield* play.expect(Locator.testId("dk-artifact-pane")).toHaveAttribute("data-view-mode", "diff")
      yield* play.expect(Locator.testId("dk-artifact-diff-table")).toExist()
      yield* play.click(Locator.testId("dk-artifact-mode-preview"))
      yield* play.expect(Locator.testId("dk-artifact-pane")).toHaveAttribute("data-view-mode", "preview")
      yield* play.click(Locator.testId("dk-artifact-mode-raw"))
      yield* play.expect(Locator.testId("dk-artifact-raw")).toExist()
      yield* play.click(Locator.testId("dk-artifact-copy"))
      yield* play.expect(Locator.testId("dk-artifact-copy")).toHaveText("Copied")
      yield* play.click(Locator.testId("dk-artifact-save"))
      yield* play.expect(Locator.testId("dk-artifact-save")).toHaveText("Saved")
    }).pipe(Effect.provide(TestHost.layer()))
  )

  it.effect("exercises QuickEntry, CommandPalette, FindBar, ApprovalDock, and MCP Panel", () =>
    Effect.gen(function*() {
      const play = yield* HtmlPlay.make(UiDesktopKitPage, { theme: "light" })
      yield* TestClock.adjust("20 millis")

      // Quick Entry mode toggle + prompt submit
      yield* play.expect(Locator.testId("dk-quick-entry")).toHaveAttribute("data-mode", "code")
      yield* play.click(Locator.testId("dk-quick-mode-toggle"))
      yield* play.expect(Locator.testId("dk-quick-entry")).toHaveAttribute("data-mode", "chat")
      yield* play.type(Locator.testId("dk-quick-input"), "Ship desktop kit")
      yield* play.click(Locator.testId("dk-quick-submit"))
      yield* play.expect(Locator.testId("dk-quick-last")).toHaveText("Last launched: [chat] Ship desktop kit")

      // Command Palette filter & trigger
      yield* play.type(Locator.testId("dk-palette-input"), "artifact")
      yield* play.click(Locator.testId("dk-palette-item-open-artifact"))
      yield* play.expect(Locator.testId("dk-palette-last")).toHaveText("Executed: Toggle artifact split pane")

      // Find-in-Page match counter stepping
      yield* play.expect(Locator.testId("dk-find-count")).toHaveText("1 / 2")
      yield* play.click(Locator.testId("dk-find-next"))
      yield* play.expect(Locator.testId("dk-find-count")).toHaveText("2 / 2")
      yield* play.click(Locator.testId("dk-find-clear"))
      yield* play.expect(Locator.testId("dk-find-count")).toHaveText("0 / 0")

      // Approval Dock + AskUserQuestion
      yield* play.click(Locator.testId("dk-approve-once"))
      yield* play.expect(Locator.testId("dk-approval-status")).toExist()
      yield* play.expect(Locator.text("Allowed once")).toExist()
      yield* play.click(Locator.testId("dk-approval-reset"))
      yield* play.expect(Locator.testId("dk-approve-session")).toExist()
      yield* play.click(Locator.testId("dk-question-opt-neutral"))
      yield* play.expect(Locator.testId("dk-question-opt-neutral")).toHaveAttribute("data-picked", "true")

      // MCP Server Manager: toggle existing & add new server
      yield* play.expect(Locator.testId("dk-mcp-count")).toHaveText("2 / 3 active")
      yield* play.click(Locator.testId("dk-mcp-toggle-mcp-fs"))
      yield* play.expect(Locator.testId("dk-mcp-count")).toHaveText("1 / 3 active")

      yield* play.click(Locator.testId("dk-mcp-add-toggle"))
      yield* play.type(Locator.testId("dk-mcp-draft-name"), "github-mcp")
      yield* play.type(Locator.testId("dk-mcp-draft-target"), "npx -y @openagentsinc/mcp-github")
      yield* play.click(Locator.testId("dk-mcp-draft-submit"))
      yield* play.expect(Locator.testId("dk-mcp-count")).toHaveText("2 / 4 active")
      yield* play.expect(Locator.text("github-mcp")).toExist()
    }).pipe(Effect.provide(TestHost.layer()))
  )
})
