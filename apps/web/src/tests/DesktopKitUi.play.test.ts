// @vitest-environment happy-dom
import fs from "node:fs"
import path from "node:path"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { TestClock } from "effect/testing"
import { UiDesktopKitPage } from "@openagentsinc/ui/showcase"
import { countFindMatches } from "@openagentsinc/ui/desktop-kit"

describe("Fixed viewport & Decompiled Desktop Kit UI", () => {
  it("never scrolls html or body: one fixed inner container scrolls instead", () => {
    const baseCss = fs.readFileSync(path.resolve(process.cwd(), "../../packages/ui/styles/base.css"), "utf8")
    const globalsCss = fs.readFileSync(path.resolve(process.cwd(), "../../packages/ui/styles/globals.css"), "utf8")

    // html and body are locked, so the browser background can never show.
    assert.match(
      globalsCss,
      /html,\s*body\s*\{[^}]*height:\s*100%;[^}]*overflow:\s*hidden;[^}]*overscroll-behavior:\s*none;[^}]*background:\s*var\(--oa-void\);/s
    )
    // The app mount is the one scroll container.
    assert.match(
      globalsCss,
      /#app,\s*\.oa-viewport\s*\{[^}]*position:\s*fixed;[^}]*inset:\s*0;[^}]*overflow-y:\s*auto;[^}]*overscroll-behavior:\s*none;/s
    )
    // Nothing in the reset makes html or body a competing scroll container.
    assert.notMatch(baseCss, /(?:html|body)[^{}]*\{[^}]*overflow(?:-[xy])?:\s*(?:auto|scroll)/s)

    for (const entry of ["index.html", "app.html", "mobile.html"]) {
      const html = fs.readFileSync(path.resolve(process.cwd(), entry), "utf8")
      assert.include(html, 'data-theme="dark" data-color-theme="darklit"', entry)
      assert.include(html, '<meta name="theme-color" content="#000000" />', entry)
      assert.match(html, /html,\s*body\s*\{[^}]*overflow:\s*hidden;[^}]*background:\s*#000000;/s, entry)
      assert.include(html, '<div id="app">', entry)
    }
  })

  it("seeds desktop-kit.css from Darklit tokens and keeps Retina hairlines and asymmetric hover timings", () => {
    const css = fs.readFileSync(path.resolve(process.cwd(), "../../packages/ui/styles/desktop-kit.css"), "utf8")
    assert.include(css, "--dk-surface-1: var(--oa-surface-1);")
    assert.include(css, "--dk-text-primary: var(--oa-ink-primary);")
    assert.notMatch(css, /#[0-9a-fA-F]{6}\b/)
    assert.include(css, "--dk-ring-hairline: 0.5px;")
    assert.include(css, "--dk-ring-hairline: calc(1px / 3);")
    assert.include(css, "--dk-msg-actions-in-delay: 0.1s;")
    assert.include(css, "--dk-dur-fast: 60ms;")
    assert.include(css, "mask-image: linear-gradient(90deg, black calc(100% - 12px), transparent);")
  })

  it("counts live find-in-page matches accurately", () => {
    assert.strictEqual(countFindMatches("Desktop Kit and desktop kit", "desktop kit"), 2)
    assert.strictEqual(countFindMatches("Desktop Kit", ""), 0)
    assert.strictEqual(countFindMatches("Desktop Kit", "missing"), 0)
  })

  it.effect("renders /ui/desktop-kit and exercises Ion/Warm palettes, floating sidebar, ComposerDock, Messages, and FileDiff", () =>
    Effect.gen(function*() {
      const play = yield* HtmlPlay.make(UiDesktopKitPage, { theme: "dark" })
      yield* TestClock.adjust("20 millis")

      yield* play.expect(Locator.testId("ui-desktop-kit-page")).toExist()
      yield* play.expect(Locator.testId("dk-desktop-frame")).toExist()
      yield* play.expect(Locator.testId("dk-surface")).toHaveAttribute("data-dk-palette", "ion")
      yield* play.expect(Locator.testId("dk-surface")).toHaveAttribute("data-dk-density", "default")
      yield* play.expect(Locator.testId("dk-surface")).toHaveAttribute("data-window-active", "true")

      // Switch palette (Ion -> Warm Paper), density, and window focus dimming
      yield* play.click(Locator.testId("dk-palette-control-warm"))
      yield* play.expect(Locator.testId("dk-surface")).toHaveAttribute("data-dk-palette", "warm")
      yield* play.click(Locator.testId("dk-density-control-compact"))
      yield* play.expect(Locator.testId("dk-surface")).toHaveAttribute("data-dk-density", "compact")
      yield* play.click(Locator.testId("dk-window-active-toggle"))
      yield* play.expect(Locator.testId("dk-surface")).toHaveAttribute("data-window-active", "false")

      // Collapse floating sidebar into inline top-left cluster & re-expand
      yield* play.expect(Locator.testId("dk-sidebar")).toHaveAttribute("data-collapsed", "false")
      yield* play.click(Locator.testId("dk-sidebar-collapse"))
      yield* play.expect(Locator.testId("dk-sidebar")).toHaveAttribute("data-collapsed", "true")
      yield* play.click(Locator.testId("dk-sidebar-expand"))
      yield* play.expect(Locator.testId("dk-sidebar")).toHaveAttribute("data-collapsed", "false")

      // Switch pill mode [Chat | Cowork | Code] & check repo-tree mode attribute
      yield* play.expect(Locator.testId("dk-sidebar")).toHaveAttribute("data-code-list", "true")
      yield* play.click(Locator.testId("dk-frame-mode-cowork"))
      yield* play.expect(Locator.testId("dk-desktop-frame")).toHaveAttribute("data-mode", "cowork")
      yield* play.expect(Locator.testId("dk-sidebar")).toHaveAttribute("data-code-list", "false")

      // Dismiss ComposerDock queued turn, quote & attachment chip
      yield* play.expect(Locator.testId("dk-composer-queued")).toExist()
      yield* play.click(Locator.testId("dk-composer-queued-dismiss"))
      yield* play.expect(Locator.testId("dk-composer-queued")).toBeAbsent()
      yield* play.click(Locator.testId("dk-composer-quote-dismiss"))
      yield* play.expect(Locator.testId("dk-composer-quote")).toBeAbsent()
      yield* play.click(Locator.testId("dk-attachment-remove-att-css"))
      yield* play.expect(Locator.testId("dk-attachment-att-css")).toBeAbsent()

      // Toggle TurnStatus steps & Message actions
      yield* play.expect(Locator.testId("dk-thinking-frame-think")).toHaveAttribute("data-open", "true")
      yield* play.click(Locator.testId("dk-thinking-toggle-frame-think"))
      yield* play.expect(Locator.testId("dk-thinking-frame-think")).toHaveAttribute("data-open", "false")

      yield* play.click(Locator.testId("dk-tool-toggle-frame-tool"))
      yield* play.expect(Locator.testId("dk-tool-frame-tool")).toHaveAttribute("data-open", "false")

      yield* play.click(Locator.testId("dk-msg-copy-frame-asst"))
      yield* play.expect(Locator.testId("dk-msg-copy-frame-asst")).toHaveAttribute("data-active", "true")
      yield* play.click(Locator.testId("dk-msg-vote-up-frame-asst"))
      yield* play.expect(Locator.testId("dk-msg-vote-up-frame-asst")).toHaveAttribute("data-active", "true")

      // Toggle atomic switches
      yield* play.expect(Locator.testId("dk-demo-switch-a")).toHaveAttribute("aria-checked", "true")
      yield* play.click(Locator.testId("dk-demo-switch-a"))
      yield* play.expect(Locator.testId("dk-demo-switch-a")).toHaveAttribute("aria-checked", "false")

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
      yield* play.type(Locator.testId("dk-quick-input"), "Ship pixel-perfect kit")
      yield* play.click(Locator.testId("dk-quick-submit"))
      yield* play.expect(Locator.testId("dk-quick-last")).toHaveText("Last launched: [chat] Ship pixel-perfect kit")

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
      yield* play.click(Locator.testId("dk-question-opt-warm"))
      yield* play.expect(Locator.testId("dk-question-opt-warm")).toHaveAttribute("data-picked", "true")

      // MCP Server Manager: switch toggle & add new server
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
