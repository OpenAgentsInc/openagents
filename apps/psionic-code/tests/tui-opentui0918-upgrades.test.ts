/**
 * Wave 3C (`#14806`) — Unit + headless `createTestRenderer` (Bun FFI) verification for
 * `@opentui/core@0.9.18` upgrades across `diff.ts`, `diffModal.ts`, `fileDiffRenderers.ts`,
 * `markdown.ts`, `theme.ts`, and `terminalProtocol.ts`.
 */
import { execFileSync } from "node:child_process"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import {
  RGBA,
  type ClipboardService as CoreClipboardService,
  type SyntaxStyle,
  type TerminalColors
} from "@opentui/core"
import { describe, expect, it } from "vitest"
import { buildDiffFileEntryFromTexts, createDiffModalDescriptor } from "../src/tui/diffModal.ts"
import { renderEditTool, renderWriteTool } from "../src/tui/renderers/fileDiffRenderers.ts"
import type { ToolRenderContext } from "../src/tui/renderers/renderShared.ts"
import {
  DARK_ANSI_PSIONIC_THEME,
  DARK_DALTONIZED_PSIONIC_THEME,
  DEC_THEME_MODE_QUERY,
  DEFAULT_ANSI_256_PALETTE,
  LIGHT_ANSI_PSIONIC_THEME,
  LIGHT_DALTONIZED_PSIONIC_THEME,
  LIGHT_PSIONIC_THEME,
  MONO_PSIONIC_THEME,
  PSIONIC_DARK_THEME,
  PSIONIC_TREE_SITTER_PARSERS,
  VIRTUAL_DIFF_CHUNK_LINES,
  buildIndexedPalette,
  clickedLink,
  contrast,
  copyOnSelectRelease,
  copySelection,
  createClipboardAdapter,
  createPsionicCodeBlockRenderer,
  createPsionicMarkdownInlineHook,
  createTuiClipboard,
  detectOsColorScheme,
  detectTerminalModeFromPalette,
  handleSelectionKey,
  hexToOklch,
  nearestIndexed,
  oklab,
  oklchToHex,
  parseDecThemeModeReport,
  plainClick,
  quantizeScrollbackColor,
  readableHexOn,
  readableOn,
  resolveDiffViewMode,
  resolveEditStartLineInFile,
  rgbToOklch,
  splitAddedPatch,
  splitLargePatchIntoChunks,
  splitPatchHunks
} from "../src/index.ts"

const PKG_DIR = path.resolve(import.meta.dirname, "..")

function runBunRendererJson<T>(script: string): T {
  const out = execFileSync("bun", ["-e", script], {
    cwd: PKG_DIR,
    encoding: "utf8",
    timeout: 20_000,
    env: { ...process.env, SSH_CONNECTION: "1" }
  }).trim()
  const lastLine = out.split("\n").pop() ?? "{}"
  return JSON.parse(lastLine) as T
}

describe("Wave 3C (#14806) — DiffRenderable, VirtualPatchDiff, startLine & Write overwrite diffs", () => {
  it("resolves accurate 1-based Edit startLine offsets on disk (LF + CRLF, pre-edit + post-edit) and avoids duplicate truncation footers", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-14806-diff-"))
    try {
      const targetRel = "src/service.ts"
      fs.mkdirSync(path.join(tmpDir, "src"), { recursive: true })
      const lines = Array.from({ length: 40 }, (_, i) => `export const line_${i + 1} = ${i + 1}`)
      fs.writeFileSync(path.join(tmpDir, targetRel), lines.join("\r\n"), "utf8")

      expect(
        resolveEditStartLineInFile(
          targetRel,
          "export const line_25 = 25\nexport const line_26 = 26",
          "export const line_25 = 250\nexport const line_26 = 260",
          tmpDir
        )
      ).toBe(25)

      lines[30] = "export const line_31 = 31_000"
      fs.writeFileSync(path.join(tmpDir, targetRel), lines.join("\n"), "utf8")
      expect(
        resolveEditStartLineInFile(
          targetRel,
          "export const line_31 = 31",
          "export const line_31 = 31_000",
          tmpDir
        )
      ).toBe(31)

      // Restore clean LF lines on disk so multi-line Edit resolves startLine 25
      lines[30] = "export const line_31 = 31"
      fs.writeFileSync(path.join(tmpDir, targetRel), lines.join("\n"), "utf8")

      const ctx: ToolRenderContext = {
        theme: PSIONIC_DARK_THEME,
        cwd: tmpDir,
        verbose: false,
        maxWidth: 100
      }

      const editPlan = renderEditTool(
        {
          id: "edit-1",
          name: "edit",
          state: "success",
          args: {
            filePath: targetRel,
            oldString: Array.from({ length: 16 }, (_, i) => `export const line_${25 + i} = ${25 + i}`).join("\n"),
            newString: Array.from({ length: 16 }, (_, i) => `export const line_${25 + i} = ${(25 + i) * 10}`).join("\n")
          }
        },
        ctx
      )
      expect(editPlan.inlineDiff?.startLine).toBe(25)
      expect(editPlan.inlineDiff?.hunks[0]?.oldStart).toBe(25)
      expect(editPlan.inlineDiff?.lines.some((l) => l.text.startsWith("… (+"))).toBe(false)
      expect(editPlan.lines.filter((l) => l.isTruncationHint)).toHaveLength(1)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("emits Myers overwrite diffs for Write on existing files (including pure-addition overwrites) while keeping new-file preview", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-14806-write-"))
    try {
      const existingRel = "config.ts"
      fs.writeFileSync(path.join(tmpDir, existingRel), "export const a = 1\nexport const b = 2\n", "utf8")

      const ctx: ToolRenderContext = {
        theme: PSIONIC_DARK_THEME,
        cwd: tmpDir,
        verbose: false,
        maxWidth: 100
      }

      const modPlan = renderWriteTool(
        {
          id: "write-1",
          name: "write",
          state: "success",
          args: { filePath: existingRel, content: "export const a = 1\nexport const b = 99\n" }
        },
        ctx
      )
      expect(modPlan.inlineDiff).toBeDefined()
      expect(modPlan.inlineDiff?.addedLines).toBe(1)
      expect(modPlan.inlineDiff?.removedLines).toBe(1)
      expect(modPlan.inlineDiff?.summary).toBe("Added 1 line, removed 1 line")

      const appendOverwritePlan = renderWriteTool(
        {
          id: "write-2",
          name: "write",
          state: "success",
          args: { filePath: existingRel, content: "export const a = 1\nexport const b = 2\nexport const c = 3\n" }
        },
        ctx
      )
      expect(appendOverwritePlan.inlineDiff).toBeDefined()
      expect(appendOverwritePlan.inlineDiff?.addedLines).toBe(1)
      expect(appendOverwritePlan.inlineDiff?.removedLines).toBe(0)
      expect(appendOverwritePlan.inlineDiff?.hunks[0]?.oldCount).toBeGreaterThan(0)

      const brandNewPlan = renderWriteTool(
        {
          id: "write-3",
          name: "write",
          state: "success",
          args: { filePath: "brand-new.ts", content: "export const fresh = true\n" }
        },
        ctx
      )
      expect(brandNewPlan.inlineDiff).toBeUndefined()
      expect(brandNewPlan.lines[0]?.text).toContain("Wrote 2 lines to brand-new.ts")
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("splits patches into hunks and 128-line VirtualPatchDiff chunks and toggles unified/split in DiffModalController", () => {
    expect(VIRTUAL_DIFF_CHUNK_LINES).toBe(128)
    expect(resolveDiffViewMode("auto", 100)).toBe("unified")
    expect(resolveDiffViewMode("auto", 121)).toBe("split")
    expect(resolveDiffViewMode("unified", 160)).toBe("unified")

    const addedLines = Array.from({ length: 300 }, (_, i) => `+line ${i + 1}`).join("\n")
    const addedChunks = splitAddedPatch(`--- a/a.ts\n+++ b/a.ts\n@@ -0,0 +1,300 @@\n${addedLines}`)
    expect(addedChunks).toBeDefined()
    expect(addedChunks).toHaveLength(3)
    expect(addedChunks![0]?.rows).toBe(128)
    expect(addedChunks![2]?.rows).toBe(44)

    const multiHunk = "--- a/x.ts\n+++ b/x.ts\n@@ -1,2 +1,2 @@\n-old1\n+new1\n ctx\n@@ -20,2 +20,3 @@\n-old20\n+new20\n+new21\n ctx20"
    const hunks = splitPatchHunks(multiHunk)
    expect(hunks).toHaveLength(2)
    expect(hunks[0]?.rows).toBe(2)
    expect(hunks[1]?.rows).toBe(3)

    const mixedLargeBody = Array.from({ length: 3400 }, (_, i) =>
      i % 5 === 0 ? `-old_${i}\n+new_${i}` : ` ctx_${i}`
    ).join("\n")
    const mixedChunks = splitLargePatchIntoChunks(`--- a/m.ts\n+++ b/m.ts\n@@ -1,3400 +1,3400 @@\n${mixedLargeBody}`)
    expect(mixedChunks.length).toBeGreaterThan(25)

    const hugeEntry = buildDiffFileEntryFromTexts(
      "src/virtualized.ts",
      "",
      Array.from({ length: 3500 }, (_, i) => `export const v_${i} = ${i}`).join("\n")
    )
    const { controller } = createDiffModalDescriptor({
      sources: [{ id: "uncommitted", label: "Uncommitted", kind: "uncommitted", files: [hugeEntry] }],
      viewportWidth: 132,
      diffViewportLines: 20
    })

    const keyS = { name: "s", sequence: "s", ctrl: false, meta: false, shift: false }
    expect(controller.getEffectiveViewMode()).toBe("split")
    controller.handleKey(keyS)
    expect(controller.getEffectiveViewMode()).toBe("unified")
    expect(controller.getState().notice).toContain("unified")
    controller.handleKey(keyS)
    expect(controller.getEffectiveViewMode()).toBe("split")
  })
})

describe("Wave 3C (#14806) — Official createMarkdownCodeBlockRenderer, MarkdownInlineHook & TreeSitterClient", () => {
  it("validates Tree-sitter parser purity and MarkdownInlineHook workspace link rewriting", () => {
    expect(PSIONIC_TREE_SITTER_PARSERS.length).toBeGreaterThanOrEqual(10)
    expect(
      PSIONIC_TREE_SITTER_PARSERS.some((p) => p.wasm.includes("opencode.ai") || p.wasm.includes("anomalyco"))
    ).toBe(false)

    const markdownSource = fs.readFileSync(path.resolve(import.meta.dirname, "../src/tui/markdown.ts"), "utf8")
    expect(markdownSource).not.toContain("MarkdownCodeBlockHooks")
    expect(markdownSource).not.toContain("drawUnstyledText")

    expect(createPsionicCodeBlockRenderer([{}])).toBeUndefined()

    const hook = createPsionicMarkdownInlineHook(PSIONIC_DARK_THEME, { cwd: "/workspace/proj", enabled: true })
    const hooked = hook(
      [
        { text: "src/app.ts:10", code: true },
        { text: "See src/app.ts:10 now", code: false }
      ],
      {
        source: "See `src/app.ts:10` and See src/app.ts:10 now",
        conceal: true,
        syntaxStyle: {} as unknown as SyntaxStyle,
        tableCell: false
      }
    )
    expect(hooked[0]?.link).toBeUndefined()
    expect(hooked.some((s) => s.link?.url === "file:///workspace/proj/src/app.ts")).toBe(true)
  })
})

describe("Wave 3C (#14806) — OKLCH/OKLab, WCAG contrast, RGBA.fromIndex & zero-subprocess theme detection", () => {
  it("contains zero execFileSync / AppleInterfaceStyle / opencode.ai strings and preserves Darklit v2 #000000 ground", () => {
    const themeSource = fs.readFileSync(path.resolve(import.meta.dirname, "../src/tui/theme.ts"), "utf8")
    expect(themeSource).not.toContain("execFileSync")
    expect(themeSource).not.toContain("AppleInterfaceStyle")
    expect(themeSource).not.toContain("opencode.ai")

    expect(PSIONIC_DARK_THEME.surface.ground).toBe("#000000")
    expect(PSIONIC_DARK_THEME.surface.code).toBe("#000000")
    expect(PSIONIC_DARK_THEME.surface.input).toBe("#000000")
    expect(PSIONIC_DARK_THEME.diff.contextBg).toBe("#000000")
    expect(DARK_DALTONIZED_PSIONIC_THEME.surface.ground).toBe("#000000")
    expect(DARK_DALTONIZED_PSIONIC_THEME.diff.contextBg).toBe("#000000")

    const allPresets = [
      PSIONIC_DARK_THEME,
      LIGHT_PSIONIC_THEME,
      MONO_PSIONIC_THEME,
      DARK_DALTONIZED_PSIONIC_THEME,
      LIGHT_DALTONIZED_PSIONIC_THEME,
      DARK_ANSI_PSIONIC_THEME,
      LIGHT_ANSI_PSIONIC_THEME
    ]
    for (const preset of allPresets) {
      expect(preset.diff.addedText.startsWith("#")).toBe(true)
      expect(preset.dialog.surface.startsWith("#")).toBe(true)
      expect(preset.categorical.length).toBeGreaterThanOrEqual(4)
      expect(contrast(preset.text.primary, preset.surface.ground)).toBeGreaterThanOrEqual(7)
    }
  })

  it("computes OKLCH/OKLab round-trips, WCAG 4.5:1 readableOn contrast, RGBA.fromIndex nearest-256 quantization & DEC ?997", () => {
    const sky = hexToOklch("#60a5fa")
    expect(sky.l).toBeGreaterThan(0.65)
    expect(sky.c).toBeGreaterThan(0.1)
    expect(oklchToHex(sky)).toBe("#60a5fa")

    const fitted = oklchToHex({ l: 0.72, c: 0.48, h: 145 })
    expect(fitted).toMatch(/^#[0-9a-f]{6}$/)
    expect(rgbToOklch(0, 0, 0).l).toBeCloseTo(0, 5)
    expect(oklab("#ffffff").l).toBeCloseTo(1, 3)

    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 2)
    expect(contrast(PSIONIC_DARK_THEME.diff.lineNumberText, "#000000")).toBeGreaterThanOrEqual(4.5)
    expect(readableHexOn("#000000", ["#1a1a1a", "#222222"], 4.5)).toBe("#ffffff")
    expect(readableOn("#fafafa", ["#e5e5e5"], 4.5).r).toBe(0)

    expect(DEFAULT_ANSI_256_PALETTE).toHaveLength(256)
    expect(DEFAULT_ANSI_256_PALETTE[42]?.intent).toBe("indexed")
    expect(DEFAULT_ANSI_256_PALETTE[42]?.slot).toBe(42)

    const customColors: TerminalColors = {
      palette: Array.from({ length: 256 }, (_, i) => (i === 17 ? "#123456" : null)),
      defaultForeground: "#f4f4f6",
      defaultBackground: "#000000",
      cursorColor: null,
      mouseForeground: null,
      mouseBackground: null,
      tekForeground: null,
      tekBackground: null,
      highlightForeground: null,
      highlightBackground: null
    }
    const indexed = buildIndexedPalette(customColors)
    const snapped = nearestIndexed(indexed, "#123457")
    expect(snapped.intent).toBe("indexed")
    expect(snapped.slot).toBe(17)
    expect(quantizeScrollbackColor(RGBA.fromValues(0, 0, 0, 0), indexed).a).toBe(0)

    expect(DEC_THEME_MODE_QUERY).toBe("\x1b[?996n")
    expect(parseDecThemeModeReport("\x1b[?997;1n")).toBe("dark")
    expect(parseDecThemeModeReport("\x1b[?997;2n")).toBe("light")
    expect(parseDecThemeModeReport("garbage")).toBeUndefined()

    expect(detectOsColorScheme({ dec997Response: "\x1b[?997;2n", env: { COLORFGBG: "15;0" } })).toBe("light")
    expect(detectOsColorScheme({ themeMode: "light", env: {} })).toBe("light")
    expect(detectOsColorScheme({ env: { COLORFGBG: "0;15" } })).toBe("light")
    expect(detectOsColorScheme({ env: {} })).toBe("dark")
    expect(
      detectTerminalModeFromPalette({
        palette: [],
        defaultForeground: "#111111",
        defaultBackground: "#fafafa",
        cursorColor: null,
        mouseForeground: null,
        mouseBackground: null,
        tekForeground: null,
        tekBackground: null,
        highlightForeground: null,
        highlightBackground: null
      })
    ).toBe("light")
  })
})

describe("Wave 3C (#14806) — Native createClipboard, plainClick SelectionBehavior & headless createTestRenderer", () => {
  it("reads image/png (base64) + text/plain, strips NULs on write, and surfaces structured clipboard errors", async () => {
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    let nextReadResult: Awaited<ReturnType<CoreClipboardService["read"]>> = {
      status: "read",
      representation: { mimeType: "image/png", bytes: pngBytes }
    }
    const writtenPayloads: Array<string> = []
    let disposed = false

    const mockCore: CoreClipboardService = {
      read: async () => nextReadResult,
      writeText: async (text) => {
        writtenPayloads.push(text)
        return {
          host: { status: "written" },
          terminal: { status: "not-attempted", capability: "supported" }
        }
      },
      clear: async () => ({
        host: { status: "cleared" },
        terminal: { status: "not-attempted", capability: "supported" }
      }),
      dispose: async () => {
        disposed = true
      }
    }

    const adapter = createClipboardAdapter(mockCore)
    expect(await adapter.read()).toEqual({
      mime: "image/png",
      data: Buffer.from(pngBytes).toString("base64")
    })

    nextReadResult = {
      status: "read",
      representation: { mimeType: "text/plain", bytes: Buffer.from("hello\nworld", "utf8") }
    }
    expect(await adapter.read()).toEqual({ mime: "text/plain", data: "hello\nworld" })

    nextReadResult = { status: "empty" }
    expect(await adapter.read()).toBeUndefined()

    nextReadResult = { status: "timed-out" }
    await expect(adapter.read()).rejects.toThrow("timed out")

    nextReadResult = { status: "limit-exceeded" }
    await expect(adapter.read()).rejects.toThrow(RangeError)

    await adapter.write("alpha\0beta")
    expect(writtenPayloads).toEqual(["alphabeta"])

    await adapter.dispose()
    expect(disposed).toBe(true)

    const oscWrites: Array<string> = []
    const tuiClipboard = createTuiClipboard(
      {
        capabilities: { remote: true, osc52_support: "supported" },
        copyToClipboardOSC52: (text) => {
          oscWrites.push(text)
          return true
        },
        clearClipboardOSC52: () => true
      },
      { timeoutMs: 250 }
    )
    await tuiClipboard.write("remote-copy")
    expect(oscWrites).toEqual(["remote-copy"])
    await tuiClipboard.dispose()
  })

  it("enforces plainClick(selection.behavior === 'cell') before getLinkAt and handles multi-click + Kitty baseCode Ctrl+C", async () => {
    type MockSelection = ReturnType<Parameters<typeof copySelection>[0]["getSelection"]>
    let currentSelection: MockSelection = {
      isStart: true,
      behavior: "cell",
      selectedRenderables: [],
      getSelectedText: () => ""
    }
    let cleared = 0
    const mockRenderer = {
      getSelection: () => currentSelection,
      clearSelection: () => {
        cleared += 1
        currentSelection = null
      },
      getLinkAt: (x: number, y: number) => (x === 4 && y === 2 ? "https://openagents.com/docs" : null)
    }

    const baseMouse = { x: 4, y: 2, isDragging: true, modifiers: { shift: false, alt: false, ctrl: false } }
    expect(plainClick(mockRenderer, baseMouse)).toBe(true)
    expect(clickedLink(mockRenderer, baseMouse)).toBe("https://openagents.com/docs")

    expect(clickedLink(mockRenderer, { ...baseMouse, modifiers: { shift: false, alt: false, ctrl: true } })).toBeUndefined()
    currentSelection = {
      isStart: true,
      behavior: "word",
      selectedRenderables: [],
      getSelectedText: () => "selectedWord"
    }
    expect(plainClick(mockRenderer, baseMouse)).toBe(false)
    expect(clickedLink(mockRenderer, baseMouse)).toBeUndefined()

    const copied: Array<string> = []
    const toasts: Array<string> = []
    const clipboard = {
      write: async (text: string) => {
        copied.push(text)
      }
    }
    const toast = {
      show: (input: { readonly message: string }) => toasts.push(input.message),
      error: () => {}
    }

    expect(copyOnSelectRelease({ isDragging: true }, mockRenderer, clipboard, toast)).toBe(true)
    await Promise.resolve()
    expect(copied).toEqual(["selectedWord"])
    expect(toasts).toEqual(["Copied to clipboard"])
    expect(cleared).toBe(0)

    let prevented = 0
    let stopped = 0
    handleSelectionKey(
      mockRenderer,
      {
        ctrl: true,
        name: "с",
        baseCode: 99,
        preventDefault: () => {
          prevented += 1
        },
        stopPropagation: () => {
          stopped += 1
        }
      },
      clipboard,
      { copyOnSelect: false, toast }
    )
    expect(copied).toEqual(["selectedWord", "selectedWord"])
    expect(prevented).toBe(1)
    expect(stopped).toBe(1)
  })

  it("renders VirtualPatchDiff scroll windowing, custom Markdown codeBlockRenderers + OSC 8 file:line links, and non-blocking theme events in createTestRenderer (Bun)", () => {
    const result = runBunRendererJson<{
      readonly ok: boolean
      readonly modalFrameHasSplit: boolean
      readonly initialMounted: number
      readonly scrolledMounted: number
      readonly unmountedFirstChunk: boolean
      readonly customDiagramRendered: boolean
      readonly linkUrls: ReadonlyArray<string>
      readonly quantizedIntent: string | undefined
      readonly queriedMode: string
      readonly themeUpdates: ReadonlyArray<string>
    }>(`
      import path from "node:path"
      import { pathToFileURL } from "node:url"
      import {
        BoxRenderable,
        CliRenderEvents,
        CodeRenderable,
        DiffRenderable,
        LineNumberRenderable,
        TextAttributes,
        TextRenderable,
        destroyTreeSitterClient
      } from "@opentui/core"
      import { createTestRenderer } from "@opentui/core/testing"
      import {
        DEFAULT_ANSI_256_PALETTE,
        PSIONIC_DARK_THEME,
        createPatchDiffRenderable,
        createPsionicMarkdownRenderable,
        createPsionicSyntaxStyle,
        createTuiClipboard,
        quantizeSyntaxStyleForScrollback,
        queryRendererThemeMode,
        scheduleTreeSitterInit,
        subscribeRendererThemeChanges
      } from "./src/index.ts"
      import {
        buildDiffFileEntryFromTexts,
        createDiffModalDescriptor,
        renderDiffModal
      } from "./src/tui/diffModal.ts"

      function collectLinks(node) {
        const urls = []
        if (node instanceof TextRenderable) {
          const chunks = node.content?.chunks ?? []
          for (const ch of chunks) if (ch.link?.url) urls.push(ch.link.url)
        }
        for (const child of node.getChildren()) urls.push(...collectLinks(child))
        return urls
      }

      const setup = await createTestRenderer({ width: 132, height: 34 })
      try {
        const { renderer } = setup

        // 1. DiffModal split mode + 3,500-line VirtualPatchDiff scroll windowing
        const hugeEntry = buildDiffFileEntryFromTexts(
          "src/virtualized.ts",
          "",
          Array.from({ length: 3500 }, (_, i) => "export const v_" + i + " = " + i).join("\\n")
        )
        const { controller } = createDiffModalDescriptor({
          sources: [{ id: "uncommitted", label: "Uncommitted", kind: "uncommitted", files: [hugeEntry] }],
          viewportWidth: 132,
          diffViewportLines: 20
        })
        const modalRoot = new BoxRenderable(renderer, { width: "100%", height: "100%", flexDirection: "column" })
        renderer.root.add(modalRoot)
        renderDiffModal(renderer, modalRoot, PSIONIC_DARK_THEME, {
          controller,
          viewportWidth: 132,
          viewportHeight: 34
        })
        await setup.renderOnce()
        const modalFrame = setup.captureCharFrame()
        renderer.root.remove(modalRoot)
        modalRoot.destroyRecursively()

        const directPatch = "--- a/src/huge.ts\\n+++ b/src/huge.ts\\n@@ -0,0 +1,3500 @@\\n" +
          Array.from({ length: 3500 }, (_, i) => "+const k_" + i + " = " + i).join("\\n")
        const vBlock = createPatchDiffRenderable(renderer, PSIONIC_DARK_THEME, directPatch, {
          filePath: "src/huge.ts",
          viewportWidth: 100,
          scrollOffset: 0,
          viewportLines: 20
        })
        const initialNodes = vBlock.virtualDiff.getMountedDiffNodes()
        if (!(initialNodes[0] instanceof DiffRenderable)) throw new Error("expected DiffRenderable")
        if (!(initialNodes[0].getChildren()[0] instanceof LineNumberRenderable)) throw new Error("expected LineNumberRenderable")
        if (!initialNodes[0].getChildren()[0].getChildren().some((c) => c instanceof CodeRenderable)) {
          throw new Error("expected CodeRenderable")
        }
        vBlock.virtualDiff.updateViewport(1600, 20)
        const scrolledNodes = vBlock.virtualDiff.getMountedDiffNodes()
        const unmountedFirstChunk = initialNodes[0].isDestroyed
        vBlock.virtualDiff.dispose()

        // 2. Markdown custom codeBlockRenderers (last-wins) + default cwd OSC 8 links in paragraph/list/blockquote
        const cancelInit = scheduleTreeSitterInit(renderer, { delayMs: 25 })
        const syntax = createPsionicSyntaxStyle(renderer.nativeScene, PSIONIC_DARK_THEME)
        const md = createPsionicMarkdownRenderable(renderer, syntax, PSIONIC_DARK_THEME, {
          streaming: false,
          enableLinks: true,
          codeBlockRenderers: [
            { diagram: () => new TextRenderable(renderer, { content: "OLD_DIAGRAM" }) },
            { diagram: (block) => new TextRenderable(renderer, { content: "CUSTOM_DIAGRAM:" + block.text.trim() }) }
          ],
          inlineHook: (spans) => spans.map((s) =>
            s.text.includes("TAG_TOKEN") ? { ...s, attributes: (s.attributes ?? 0) | TextAttributes.BOLD } : s
          ),
          content: [
            "Paragraph ref src/tui/diff.ts:42 and TAG_TOKEN.",
            "",
            "- List ref src/tui/theme.ts:18",
            "",
            "> Quote ref src/tui/markdown.ts:95",
            "",
            "\`\`\`diagram",
            "alpha->beta",
            "\`\`\`",
            "",
            "\`\`\`ts",
            "export const answer: number = 42",
            "\`\`\`"
          ].join("\\n")
        })
        renderer.root.add(md)
        await setup.renderOnce()
        cancelInit()
        const mdFrame = setup.captureCharFrame()
        const linkUrls = collectLinks(md)

        // 3. Scrollback RGBA.fromIndex quantization + non-blocking theme events
        quantizeSyntaxStyleForScrollback(syntax, DEFAULT_ANSI_256_PALETTE)
        const quantizedIntent = syntax.getStyle("keyword")?.fg?.intent
        const queried = await queryRendererThemeMode(renderer, { timeoutMs: 25, env: { COLORFGBG: "0;15" } })
        const themeUpdates = []
        const unsub = subscribeRendererThemeChanges(renderer, (u) => themeUpdates.push(u.mode), {})
        renderer.emit(CliRenderEvents.THEME_MODE, "light")
        renderer.emit(CliRenderEvents.THEME_MODE, "dark")
        unsub()
        renderer.emit(CliRenderEvents.THEME_MODE, "light")
        syntax.destroy()

        // 4. Native Bun FFI createTuiClipboard (createHostClipboard + createRendererClipboardAdapter)
        const bunOsc = []
        const bunClip = createTuiClipboard({
          capabilities: { remote: true, osc52_support: "supported" },
          copyToClipboardOSC52: (t) => { bunOsc.push(t); return true },
          clearClipboardOSC52: () => true
        })
        await bunClip.write("bun-osc52")
        await bunClip.dispose()
        if (bunOsc[0] !== "bun-osc52") throw new Error("expected bun createTuiClipboard OSC52 write")

        const expectedUrls = [
          pathToFileURL(path.resolve(process.cwd(), "src/tui/diff.ts")).href,
          pathToFileURL(path.resolve(process.cwd(), "src/tui/theme.ts")).href,
          pathToFileURL(path.resolve(process.cwd(), "src/tui/markdown.ts")).href
        ]
        for (const u of expectedUrls) {
          if (!linkUrls.includes(u)) throw new Error("missing expected OSC 8 link URL: " + u + " in " + JSON.stringify(linkUrls))
        }

        console.log(JSON.stringify({
          ok: true,
          modalFrameHasSplit: modalFrame.includes("[split]") && modalFrame.includes("src/virtualized.ts"),
          initialMounted: initialNodes.length,
          scrolledMounted: scrolledNodes.length,
          unmountedFirstChunk,
          customDiagramRendered: mdFrame.includes("CUSTOM_DIAGRAM:alpha->beta") && !mdFrame.includes("OLD_DIAGRAM"),
          linkUrls,
          quantizedIntent,
          queriedMode: queried.mode,
          themeUpdates
        }))
      } finally {
        setup.renderer.destroy()
        await destroyTreeSitterClient().catch(() => {})
      }
    `)

    expect(result.ok).toBe(true)
    expect(result.modalFrameHasSplit).toBe(true)
    expect(result.initialMounted).toBeGreaterThanOrEqual(2)
    expect(result.initialMounted).toBeLessThanOrEqual(4)
    expect(result.scrolledMounted).toBeLessThanOrEqual(4)
    expect(result.unmountedFirstChunk).toBe(true)
    expect(result.customDiagramRendered).toBe(true)
    expect(result.quantizedIntent).toBe("indexed")
    expect(result.queriedMode).toBe("light")
    expect(result.themeUpdates).toEqual(["light", "dark"])
  })
})
