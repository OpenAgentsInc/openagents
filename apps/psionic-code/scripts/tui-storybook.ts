#!/usr/bin/env bun
/**
 * Psionic Code v0.2 — Live Interactive Terminal Storybook
 *
 * Mounts every real OpenTUI screen and modal from `scripts/visual-review/stories.ts`
 * inside a live terminal session with zero LLM calls and zero writes to `~/.openagents`.
 *
 * Usage:
 *   bun apps/psionic-code/scripts/tui-storybook.ts
 *   bun apps/psionic-code/scripts/tui-storybook.ts --story context-modal --theme dark-daltonized
 *   bun apps/psionic-code/scripts/tui-storybook.ts --list
 *
 * Admin Hotkeys:
 *   F2 / Ctrl+B        Toggle navigation rail focus & visibility
 *   F3 / Ctrl+T        Cycle all 6 themes live (dark, light, daltonized, ANSI-16)
 *   F4                 Toggle Ctrl+O verbose mode live
 *   F5 / F6            Previous / Next story
 *   Ctrl+Q / Ctrl+C    Quit cleanly
 */
import { BoxRenderable, createCliRenderer, TextRenderable, type KeyEvent } from "@opentui/core"
import type { ModalKeyInput } from "../src/tui/modalPrimitives.ts"
import { restoreTerminalSync } from "../src/runtime/shutdown.ts"
import {
  ALL_REVIEW_THEME_IDS,
  REVIEW_THEMES,
  VISUAL_REVIEW_STORIES,
  type MountedStoryHandle,
  type ReviewThemeId
} from "./visual-review/stories.ts"

function parseArgs(argv: ReadonlyArray<string>): {
  readonly listOnly: boolean
  readonly initialStoryId?: string | undefined
  readonly initialTheme: ReviewThemeId
} {
  let listOnly = false
  let initialStoryId: string | undefined
  let initialTheme: ReviewThemeId = "dark"

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === "--list") {
      listOnly = true
    } else if (arg === "--story" && argv[i + 1]) {
      initialStoryId = argv[++i]!.trim()
    } else if (arg === "--theme" && argv[i + 1]) {
      const candidate = argv[++i]!.trim() as ReviewThemeId
      if (candidate in REVIEW_THEMES) initialTheme = candidate
    }
  }
  return { listOnly, initialStoryId, initialTheme }
}

function clearBox(box: {
  getChildren(): ReadonlyArray<import("@opentui/core").BaseRenderable>
  remove(child: import("@opentui/core").BaseRenderable): void
}): void {
  for (const child of [...box.getChildren()]) {
    box.remove(child)
  }
}

function toModalKeyInput(key: KeyEvent): ModalKeyInput {
  return {
    name: key.name,
    sequence: key.sequence,
    ctrl: Boolean(key.ctrl),
    meta: Boolean(key.meta),
    shift: Boolean(key.shift),
    raw: key.raw
  }
}

async function runStorybook(): Promise<void> {
  const args = parseArgs(process.argv.slice(2))

  if (args.listOnly) {
    console.log(`Psionic Code v0.2 Visual Storybook (${VISUAL_REVIEW_STORIES.length} states):\n`)
    let lastCat = ""
    for (const story of VISUAL_REVIEW_STORIES) {
      if (story.category !== lastCat) {
        lastCat = story.category
        console.log(`\n[${lastCat}]`)
      }
      console.log(`  ${story.id.padEnd(28)} ${story.wave.padEnd(11)} ${story.title}`)
    }
    return
  }

  let storyIndex = args.initialStoryId
    ? Math.max(
        0,
        VISUAL_REVIEW_STORIES.findIndex((s) => s.id === args.initialStoryId)
      )
    : 0
  let themeIndex = Math.max(0, ALL_REVIEW_THEME_IDS.indexOf(args.initialTheme))
  let verbose = false
  let navFocused = false
  let showSidebar = true
  let activeHandle: MountedStoryHandle | undefined

  const renderer = await createCliRenderer({
    exitOnCtrlC: false
  })

  const shutdown = (): void => {
    try {
      activeHandle?.cleanup?.()
    } catch {
      // ignore
    }
    try {
      renderer.destroy()
    } catch {
      // ignore
    }
    restoreTerminalSync()
    process.exit(0)
  }

  process.on("SIGINT", shutdown)
  process.on("SIGTERM", shutdown)

  const renderAll = (): void => {
    try {
      activeHandle?.cleanup?.()
    } catch {
      // ignore
    }
    activeHandle = undefined
    clearBox(renderer.root)

    const themeId = ALL_REVIEW_THEME_IDS[themeIndex]!
    const themeEntry = REVIEW_THEMES[themeId]
    const theme = themeEntry.tokens
    const story = VISUAL_REVIEW_STORIES[storyIndex]!
    const cols = renderer.width || 120
    const rows = renderer.height || 36
    const sidebarVisible = showSidebar && cols >= 92
    const sidebarWidth = sidebarVisible ? 30 : 0
    const stageWidth = Math.max(40, cols - sidebarWidth)
    const stageHeight = Math.max(12, rows - 3)

    const shell = new BoxRenderable(renderer, {
      id: "sb-shell",
      width: "100%",
      height: "100%",
      flexDirection: "column",
      backgroundColor: theme.surface.ground
    })
    renderer.root.add(shell)

    // Top Admin Bar
    const topBar = new BoxRenderable(renderer, {
      id: "sb-topbar",
      width: "100%",
      height: 1,
      flexDirection: "row",
      paddingLeft: 1,
      paddingRight: 1,
      backgroundColor: theme.surface.userMessage
    })
    const modeLabel = navFocused ? "NAV" : "STAGE"
    topBar.add(
      new TextRenderable(renderer, {
        id: "sb-topbar-text",
        content:
          ` [${modeLabel}] ${storyIndex + 1}/${VISUAL_REVIEW_STORIES.length} ${story.id}` +
          ` · Theme: ${themeId}` +
          ` · Verbose: ${verbose ? "ON" : "off"}` +
          ` · ${cols}×${rows}` +
          `  |  F2/Ctrl+B nav · F3/Ctrl+T theme · F4 verbose · F5/F6 prev/next · Ctrl+Q quit`,
        fg: theme.text.primary
      })
    )
    shell.add(topBar)

    // Body: optional left navigation rail + live interactive stage
    const body = new BoxRenderable(renderer, {
      id: "sb-body",
      width: "100%",
      flexGrow: 1,
      flexDirection: "row",
      backgroundColor: theme.surface.ground
    })
    shell.add(body)

    if (sidebarVisible) {
      const navBox = new BoxRenderable(renderer, {
        id: "sb-nav",
        width: sidebarWidth,
        height: "100%",
        flexDirection: "column",
        border: true,
        borderColor: navFocused ? theme.border.promptActive : theme.border.subtle,
        paddingLeft: 1,
        paddingRight: 1,
        backgroundColor: theme.surface.ground
      })
      const visibleCount = Math.max(6, stageHeight - 2)
      const startIdx = Math.max(
        0,
        Math.min(
          storyIndex - Math.floor(visibleCount / 2),
          Math.max(0, VISUAL_REVIEW_STORIES.length - visibleCount)
        )
      )
      const slice = VISUAL_REVIEW_STORIES.slice(startIdx, startIdx + visibleCount)
      for (let i = 0; i < slice.length; i++) {
        const s = slice[i]!
        const globalIdx = startIdx + i
        const selected = globalIdx === storyIndex
        const prefix = selected ? "▸ " : "  "
        const label = `${prefix}${s.id}`.slice(0, sidebarWidth - 4)
        navBox.add(
          new TextRenderable(renderer, {
            id: `sb-nav-item-${globalIdx}`,
            content: label,
            fg: selected ? theme.feedback.info : theme.text.secondary
          })
        )
      }
      body.add(navBox)
    }

    const stage = new BoxRenderable(renderer, {
      id: "sb-stage",
      flexGrow: 1,
      height: "100%",
      flexDirection: "column",
      backgroundColor: theme.surface.ground
    })
    body.add(stage)

    try {
      activeHandle =
        story.mount(renderer, stage, theme, {
          width: stageWidth,
          height: stageHeight,
          verbose
        }) || undefined
    } catch (err) {
      stage.add(
        new TextRenderable(renderer, {
          id: "sb-err",
          content: `Story mount error: ${err instanceof Error ? err.message : String(err)}`,
          fg: theme.feedback.error
        })
      )
    }

    // Bottom Checklist Bar
    const footer = new BoxRenderable(renderer, {
      id: "sb-footer",
      width: "100%",
      height: 1,
      paddingLeft: 1,
      paddingRight: 1,
      backgroundColor: theme.surface.userMessage
    })
    footer.add(
      new TextRenderable(renderer, {
        id: "sb-footer-text",
        content: ` ${story.title} (${story.wave}) — ${story.checklist[0] ?? story.description}`,
        fg: theme.text.secondary
      })
    )
    shell.add(footer)
  }

  renderer.keyInput.on("keypress", (key: KeyEvent) => {
    if ((key.ctrl && key.name === "q") || (key.ctrl && key.name === "c")) {
      shutdown()
      return
    }
    if (key.name === "f2" || (key.ctrl && key.name === "b")) {
      if (!showSidebar) {
        showSidebar = true
        navFocused = true
      } else if (navFocused) {
        navFocused = false
      } else {
        navFocused = true
      }
      renderAll()
      return
    }
    if (key.name === "f3" || (key.ctrl && key.name === "t")) {
      themeIndex = (themeIndex + 1) % ALL_REVIEW_THEME_IDS.length
      renderAll()
      return
    }
    if (key.name === "f4") {
      verbose = !verbose
      renderAll()
      return
    }
    if (key.name === "f5" || (key.meta && key.name === "left")) {
      storyIndex = (storyIndex - 1 + VISUAL_REVIEW_STORIES.length) % VISUAL_REVIEW_STORIES.length
      renderAll()
      return
    }
    if (key.name === "f6" || (key.meta && key.name === "right")) {
      storyIndex = (storyIndex + 1) % VISUAL_REVIEW_STORIES.length
      renderAll()
      return
    }

    if (navFocused) {
      if (key.name === "down" || key.name === "j") {
        storyIndex = (storyIndex + 1) % VISUAL_REVIEW_STORIES.length
        renderAll()
      } else if (key.name === "up" || key.name === "k") {
        storyIndex = (storyIndex - 1 + VISUAL_REVIEW_STORIES.length) % VISUAL_REVIEW_STORIES.length
        renderAll()
      } else if (key.name === "return" || key.name === "escape" || key.name === "right") {
        navFocused = false
        renderAll()
      }
      return
    }

    // Forward all keys directly to the live mounted OpenTUI modal/component
    activeHandle?.handleKey?.(toModalKeyInput(key))
  })

  renderer.on("resize", () => {
    renderAll()
  })

  renderAll()
}

if (import.meta.main) {
  await runStorybook()
}
