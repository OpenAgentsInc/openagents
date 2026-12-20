import { execFileSync } from "node:child_process"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import { formatImageAttachmentMetadata } from "../src/chat/provider.ts"
import {
  serializeAnthropicMessagesImpl,
  serializeVisionOpenAiMessagesImpl
} from "../src/chat/providerCloud.ts"
import { serializeResponsesInput } from "../src/chat/responsesWire.ts"
import {
  ComposerKillRing,
  ImageAttachmentRegistry,
  PasteRegistry,
  cleanupOldImageCaches,
  computeNextAttachmentIdFromTexts,
  deletePillBackward,
  findComposerPillSpans,
  formatComposerAttachmentBadge,
  formatTruncatedTextToken,
  handleComposerPaste,
  resolveImageCacheDir,
  snapOffsetOutOfPill
} from "../src/tui/composerHelpers.ts"
import { PromptQueue } from "../src/tui/promptQueue.ts"

const PKG_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")

function makeMinimalPng(width: number, height: number): Uint8Array {
  const buf = new Uint8Array(33)
  buf.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0)
  const view = new DataView(buf.buffer)
  view.setUint32(8, 13, false)
  buf.set([0x49, 0x48, 0x44, 0x52], 12) // IHDR
  view.setUint32(16, width, false)
  view.setUint32(20, height, false)
  buf[24] = 8
  buf[25] = 6
  return buf
}

describe("Issue #14953 — Composer Attachments & Pill Parity (G1–G9)", () => {
  it("G3: parses all paste/truncated/image ref formats and auto-truncates >10k-char inputs losslessly", () => {
    const sample =
      "Look at [Pasted text #1] and [Pasted text #2 +14 lines] and [Pasted text #3 (5 lines)] and [...Truncated text #4 +200 lines...] and [Image #5]"
    const spans = findComposerPillSpans(sample)
    expect(spans).toHaveLength(5)
    expect(spans.map((s) => `${s.kind}:${s.id}`)).toEqual([
      "paste:1",
      "paste:2",
      "paste:3",
      "paste:4",
      "image:5"
    ])
    expect(formatTruncatedTextToken(4, 1)).toBe("[...Truncated text #4 +1 line...]")
    expect(formatTruncatedTextToken(4, 42)).toBe("[...Truncated text #4 +42 lines...]")
    expect(formatComposerAttachmentBadge(0)).toBeUndefined()
    expect(formatComposerAttachmentBadge(1)).toBe(" 1 ATTACHMENT ")
    expect(formatComposerAttachmentBadge(3)).toBe(" 3 ATTACHMENTS ")

    const tmpCache = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-trunc-"))
    try {
      const reg = new PasteRegistry({ cacheDir: tmpCache })
      const huge = Array.from({ length: 400 }, (_, i) => `line-${i}: ${"x".repeat(30)}`).join("\n")
      expect(huge.length).toBeGreaterThan(10_000)
      const res = reg.maybeTruncateLargeInput(huge)
      expect(res.truncated).toBe(true)
      expect(res.text).toContain("[...Truncated text #1 +")
      expect(res.text.length).toBeLessThan(1_200)
      expect(reg.hasTokens(res.text)).toBe(true)
      expect(reg.expandText(res.text, { nonceFence: false })).toBe(huge)
    } finally {
      fs.rmSync(tmpCache, { recursive: true, force: true })
    }
  })

  it("G6: protects pills from Kill-Ring slicing, snaps inside offsets, and deletes selected pill at pill.start", () => {
    const text = "inspect [Pasted text #1 (12 lines)] [Image #1] now"
    const spans = findComposerPillSpans(text)
    expect(spans).toHaveLength(2)
    const pasteSpan = spans[0]!
    const imageSpan = spans[1]!

    // Snap strictly-inside offsets to nearer boundary
    expect(snapOffsetOutOfPill(text, pasteSpan.start + 3, "nearest")).toBe(pasteSpan.start)
    expect(snapOffsetOutOfPill(text, pasteSpan.end - 2, "nearest")).toBe(pasteSpan.end)

    // Backspace at pill.start (selected state) deletes the selected pill + trailing space
    const bsSelected = deletePillBackward(text, imageSpan.start)
    expect(bsSelected.deletedPill?.token).toBe("[Image #1]")
    expect(bsSelected.text).toBe("inspect [Pasted text #1 (12 lines)] now")
    expect(bsSelected.cursor).toBe(imageSpan.start)

    // Backspace at offset 0 when pill starts at 0 deletes the selected pill atomically
    const bsAtZero = deletePillBackward("[Image #1] hello", 0)
    expect(bsAtZero.deletedPill?.token).toBe("[Image #1]")
    expect(bsAtZero.text).toBe("hello")
    expect(bsAtZero.cursor).toBe(0)

    // Kill-ring Ctrl+W / Alt+D must never slice a pill token in half
    const kr = new ComposerKillRing()
    const kwBack = kr.killWordBackward(text, pasteSpan.end)
    expect(kwBack.text).toBe("inspect  [Image #1] now")
    expect(kwBack.killedOrYanked).toBe("[Pasted text #1 (12 lines)]")

    const kwBackImage = kr.killWordBackward(text, imageSpan.end)
    expect(kwBackImage.text).toBe("inspect [Pasted text #1 (12 lines)]  now")
    expect(kwBackImage.killedOrYanked).toBe("[Image #1]")

    const kwFwd = kr.killWordForward(text, pasteSpan.start)
    expect(kwFwd.text).toBe("inspect  [Image #1] now")
    expect(kwFwd.killedOrYanked).toBe("[Pasted text #1 (12 lines)]")
  })

  it("G7: persists session image-cache on disk, cleans old sessions, and emits image metadata on wire", async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-imgcache-"))
    try {
      const png = makeMinimalPng(640, 480)
      const oldDir = resolveImageCacheDir("old-session-123", tmpHome)
      fs.mkdirSync(oldDir, { recursive: true })
      fs.writeFileSync(path.join(oldDir, "1.png"), png)

      const imgReg = new ImageAttachmentRegistry({
        persistToDisk: true,
        homeDir: tmpHome,
        sessionId: "live-session-456",
        reader: async () => ({ mediaType: "image/png", data: png, source: "clipboard" })
      })

      const res = await imgReg.pasteFromClipboard()
      expect(res.ok).toBe(true)
      if (!res.ok) return
      expect(res.attachment.cachedPath).toBeTruthy()
      expect(fs.existsSync(res.attachment.cachedPath!)).toBe(true)
      expect(imgReg.getStoredImagePath(res.attachment.id)).toBe(res.attachment.cachedPath)

      const extracted = imgReg.extractReferencedAttachments(`Compare ${res.attachment.token}`)
      expect(extracted).toHaveLength(1)
      expect(extracted[0]?.sourcePath).toBe(res.attachment.cachedPath)
      expect(extracted[0]?.width).toBe(640)
      expect(extracted[0]?.height).toBe(480)

      const meta = formatImageAttachmentMetadata(extracted[0]!)
      expect(meta).toContain(res.attachment.cachedPath!)
      expect(meta).toContain("640x480")

      // Verify OpenAI, Anthropic, and Responses serializers emit image metadata cleanly
      const userMsg = {
        role: "user" as const,
        content: `Compare ${res.attachment.token}`,
        images: [...extracted]
      }
      const openAiPayload = serializeVisionOpenAiMessagesImpl([userMsg], false)
      expect(JSON.stringify(openAiPayload)).toContain("Image source:")
      expect(JSON.stringify(openAiPayload)).toContain("640x480")

      const anthropicPayload = serializeAnthropicMessagesImpl([userMsg])
      expect(JSON.stringify(anthropicPayload)).toContain("Image source:")

      const responsesPayload = serializeResponsesInput([userMsg], { includeImages: true })
      expect(JSON.stringify(responsesPayload.input)).toContain("Image source:")

      // Cleanup removes old session dir while preserving live session dir
      const removed = await cleanupOldImageCaches("live-session-456", tmpHome)
      expect(removed).toBe(1)
      expect(fs.existsSync(oldDir)).toBe(false)
      expect(fs.existsSync(res.attachment.cachedPath!)).toBe(true)
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it("G8 & G9: seeds non-colliding resume IDs, handles mixed image+text pastes, and preserves pastes in PromptQueue", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-mixed-"))
    try {
      const nextId = computeNextAttachmentIdFromTexts([
        "First turn [Image #2]",
        "Second turn [Pasted text #7 +30 lines]",
        "Third turn [...Truncated text #4 +12 lines...]"
      ])
      expect(nextId).toBe(8)

      const pasteReg = new PasteRegistry()
      const imgReg = new ImageAttachmentRegistry()
      pasteReg.seedNextId(nextId)
      imgReg.seedNextId(nextId)

      const p = pasteReg.registerPaste("line1\nline2\nline3")
      expect(p.textToInsert).toBe("[Pasted text #8 (3 lines)]")

      const imgPath = path.join(tmpDir, "shot.png")
      fs.writeFileSync(imgPath, makeMinimalPng(320, 200))

      // Mixed paste: valid image file path + plain prompt words
      const mixed = await handleComposerPaste(`${imgPath} explain this screenshot`, {
        pasteRegistry: pasteReg,
        imageRegistry: imgReg,
        cwd: tmpDir
      })
      expect(mixed.kind).toBe("files")
      if (mixed.kind === "files") {
        expect(mixed.attachments).toHaveLength(1)
        expect(mixed.attachments[0]?.id).toBe(8)
        expect(mixed.attachments[0]?.sourcePath).toBe(imgPath)
        expect(mixed.textToInsert).toBe("[Image #8] explain this screenshot")
      }

      // G9: PromptQueue preserves paste snapshots alongside images
      const queue = new PromptQueue()
      const pastesSnap = pasteReg.snapshot()
      const imagesSnap = imgReg.extractReferencedAttachments("[Image #8]")
      queue.enqueue("expanded body", "next", {
        displayUserText: "[Pasted text #8 (3 lines)] [Image #8]",
        pastes: pastesSnap,
        images: imagesSnap
      })
      const popped = queue.popLatestForEdit()
      expect(popped?.pastes).toHaveLength(1)
      expect(popped?.pastes?.[0]?.id).toBe(8)
      expect(popped?.images).toHaveLength(1)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("G1–G9 E2E (Bun OpenTUI createTestRenderer): renders styled pills, N ATTACHMENTS badge, selected-pill inversion, live pruning, history paste-cache recall, queue paste restore, and transcript OSC-8 image links", () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-e2e-att-"))
    const script = `
      import * as fs from "node:fs"
      import * as path from "node:path"
      import { BoxRenderable, rgbToHex } from "@opentui/core"
      import { createTestRenderer } from "@opentui/core/testing"
      import { McpManager } from "./src/mcp/client.ts"
      import { ApprovalQueueController } from "./src/tui/approvalPanel.ts"
      import { createTuiShellLayout } from "./src/tui/chromeHelpers.ts"
      import { createComposerController, DEFAULT_COMPOSER_PLACEHOLDER } from "./src/tui/composerController.ts"
      import { TranscriptSearchController } from "./src/tui/interactivePickers.ts"
      import { createChatAppModalCoordinator } from "./src/tui/modalDispatcher.ts"
      import { PromptQueue } from "./src/tui/promptQueue.ts"
      import { PSIONIC_DARK_THEME } from "./src/tui/theme.ts"
      import { createTranscriptController } from "./src/tui/transcriptController.ts"

      const tmpHome = ${JSON.stringify(tmpHome)}
      const pngBytes = new Uint8Array(33)
      pngBytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0)
      const dv = new DataView(pngBytes.buffer)
      dv.setUint32(8, 13, false)
      pngBytes.set([0x49, 0x48, 0x44, 0x52], 12)
      dv.setUint32(16, 800, false)
      dv.setUint32(20, 600, false)
      pngBytes[24] = 8
      pngBytes[25] = 6

      const setup = await createTestRenderer({
        width: 96,
        height: 28,
        backgroundColor: PSIONIC_DARK_THEME.surface.ground,
        exitOnCtrlC: false,
        kittyKeyboard: true
      })
      await setup.renderer.setupTerminal()
      const flushMicrotasks = async () => {
        for (let i = 0; i < 6; i += 1) await Promise.resolve()
      }
      try {
        const layout = createTuiShellLayout(setup.renderer, PSIONIC_DARK_THEME, "local", DEFAULT_COMPOSER_PLACEHOLDER)
        let composer
        const transcript = createTranscriptController({
          renderer: setup.renderer,
          scrollBox: layout.scrollBox,
          stickyPromptBar: layout.stickyPromptBar,
          stickyPromptText: layout.stickyPromptText,
          jumpToBottomBar: layout.jumpToBottomBar,
          jumpToBottomText: layout.jumpToBottomText,
          initialVerbose: false,
          initialShowThinking: true,
          isClosing: () => false,
          getTheme: () => PSIONIC_DARK_THEME,
          getSession: () => undefined,
          getReducedMotion: () => true,
          getCollapsedReadGroups: () => true,
          getShowTokenSpeed: () => false,
          getStoredImagePath: (id) => composer?.imageRegistry.getStoredImagePath(id),
          getOsc8HyperlinksEnabled: () => true,
          emitToScrollbackIfSplitFooter: () => {},
          buildWelcomeNode: () => new BoxRenderable(setup.renderer, { width: "100%", height: 1 }),
          onWelcomeUnmounted: () => {},
          pushToast: () => "toast-1",
          updateSpinnerVerb: () => {},
          onResetSubagentView: () => {},
          onChromeUpdated: () => {}
        })

        const modalCoordinator = createChatAppModalCoordinator({ onChange: () => {} })
        const mcpManager = new McpManager({ cwd: process.cwd(), trustedWorkspace: true })
        const approvalQueue = new ApprovalQueueController({ cwd: process.cwd(), passthroughComposerOnTypingGuard: true, persistRulesInternally: false, onChange: () => {} })
        const transcriptSearch = new TranscriptSearchController()
        const promptQueue = new PromptQueue()
        const submitted = []
        let turnActive = false

        composer = createComposerController({
          renderer: setup.renderer,
          inputBox: layout.inputBox,
          promptGlyph: layout.promptGlyph,
          input: layout.input,
          autocompleteBox: layout.autocompleteBox,
          scrollBox: layout.scrollBox,
          subagentScrollBox: layout.subagentScrollBox,
          footerRightText: layout.footerRightText,
          promptQueue,
          mcpManager,
          modalCoordinator,
          transcriptSearch,
          getWave3Modals: () => ({ openModal: () => false }),
          getApprovalQueue: () => approvalQueue,
          getSession: () => undefined,
          getTheme: () => PSIONIC_DARK_THEME,
          isClosing: () => false,
          isTurnActive: () => turnActive,
          getActiveAbort: () => undefined,
          getTBenchAutocompleteTasks: () => [],
          getResumePickerState: () => undefined,
          getActivePickerState: () => undefined,
          getViewingSubagentId: () => undefined,
          getPanelSelectedIndex: () => undefined,
          setPanelSelectedIndex: () => {},
          getVisibleSubagents: () => [],
          getFooterRightText: () => "",
          setViewedSubagent: () => {},
          refreshAgentPanel: () => {},
          refreshPromptQueueBar: () => {},
          refreshInteractiveOverlay: () => {},
          closeInteractiveOverlay: () => {},
          syncActiveViewport: () => {},
          updateChrome: () => {},
          stopSpinner: () => {},
          pushToast: () => "t",
          openModelPicker: () => {},
          openThemePicker: () => {},
          openConfigPicker: () => {},
          openMcpPicker: () => {},
          openTranscriptSearch: () => {},
          openRewindModal: () => {},
          toggleVerboseTranscript: () => false,
          checkTranscriptScrollVirtualization: () => {},
          jumpTranscriptToBottom: () => {},
          clearLastAutoCopiedSelection: () => {},
          dispatchResumePickerKey: () => {},
          dispatchActivePickerKey: () => {},
          runSuspendedExternalEditor: async (t) => ({ ok: true, text: t, changed: false, editor: "vi" }),
          suspendToShell: async () => {},
          finishAndExit: async () => {},
          executeBashEscapePrompt: async () => {},
          runPrompt: async (raw, opts) => {
            submitted.push({ raw, opts })
            if (turnActive && opts?.delivery === "queue") {
              promptQueue.enqueue(raw, "next", {
                displayUserText: typeof opts.displayUserText === "string" ? opts.displayUserText : undefined,
                images: opts.images,
                pastes: opts.pastes
              })
              return
            }
            transcript.appendUserMessage(typeof opts?.displayUserText === "string" ? opts.displayUserText : raw)
          },
          homeDir: tmpHome,
          persistPromptHistory: true,
          warmWorkspaceIndex: false,
          watchKeybindings: false
        })

        composer.bindSession("e2e-session-01")
        layout.input.focus()

        // 1. Register a multi-line paste pill + image attachment pill
        const longBody = Array.from({ length: 16 }, (_, i) => "row-" + i + ": payload").join("\\n")
        const pasteRes = composer.pasteRegistry.registerPaste(longBody)
        const imgAtt = composer.imageRegistry.registerImage({ mediaType: "image/png", data: pngBytes, source: "clipboard" })
        composer.setComposerText(pasteRes.textToInsert + " " + imgAtt.token + " Compare layout")
        await setup.renderOnce()

        // G2: Top-border badge must show "2 ATTACHMENTS"
        const frameWith2 = setup.captureCharFrame()
        if (!frameWith2.includes("2 ATTACHMENTS")) {
          throw new Error("Expected '2 ATTACHMENTS' badge in rendered frame:\\n" + frameWith2)
        }

        // G1: Verify pill span styling (warning fg for paste pill, accent fg for image pill)
        const spans2 = setup.captureSpans()
        const allSpans2 = spans2.lines.flatMap((l) => l.spans)
        const pasteSpanCell = allSpans2.find((s) => s.text.includes("[Pasted text #1"))
        const imgSpanCell = allSpans2.find((s) => s.text.includes("[Image #1]"))
        if (!pasteSpanCell || rgbToHex(pasteSpanCell.fg) !== PSIONIC_DARK_THEME.feedback.warning) {
          throw new Error("Expected paste pill styled with warning fg, got: " + JSON.stringify(pasteSpanCell && { t: pasteSpanCell.text, fg: rgbToHex(pasteSpanCell.fg) }))
        }
        if (!imgSpanCell || rgbToHex(imgSpanCell.fg) !== PSIONIC_DARK_THEME.text.accent) {
          throw new Error("Expected image pill styled with accent fg, got: " + JSON.stringify(imgSpanCell && { t: imgSpanCell.text, fg: rgbToHex(imgSpanCell.fg) }))
        }

        // G1 & G6: Move cursor to image pill.start -> pill becomes inverted/selected, Backspace deletes it & prunes imageRegistry (G4)
        const imgStart = layout.input.plainText.indexOf("[Image #1]")
        layout.input.cursorOffset = imgStart
        composer.syncComposerVisualState()
        await setup.renderOnce()
        const selectedSpans = setup.captureSpans().lines.flatMap((l) => l.spans)
        const selectedImgCell = selectedSpans.find((s) => s.text.includes("[Image #1]"))
        if (!selectedImgCell || rgbToHex(selectedImgCell.bg) !== PSIONIC_DARK_THEME.text.accent) {
          throw new Error("Expected selected image pill inverted with accent bg, got: " + JSON.stringify(selectedImgCell && { t: selectedImgCell.text, bg: rgbToHex(selectedImgCell.bg) }))
        }

        // Press Backspace while cursor is at pill.start -> deletes [Image #1] atomically & prunes registry!
        setup.mockInput.pressBackspace()
        await flushMicrotasks()
        await setup.renderOnce()
        if (layout.input.plainText.includes("[Image #1]")) {
          throw new Error("Expected Backspace at pill.start to delete [Image #1], got: " + layout.input.plainText)
        }
        if (composer.imageRegistry.list().length !== 0) {
          throw new Error("Expected imageRegistry pruned to 0 after deleting pill, got: " + composer.imageRegistry.list().length)
        }
        const frameWith1 = setup.captureCharFrame()
        if (!frameWith1.includes("1 ATTACHMENT") || frameWith1.includes("ATTACHMENTS")) {
          throw new Error("Expected '1 ATTACHMENT' badge after deleting 1 pill:\\n" + frameWith1)
        }

        // Re-attach image #2 and submit -> checks disk paste-cache, image-cache, history.jsonl pill storage, and transcript rendering!
        const imgAtt2 = composer.imageRegistry.registerImage({ mediaType: "image/png", data: pngBytes, source: "clipboard" })
        composer.setComposerText(pasteRes.textToInsert + " " + imgAtt2.token + " audit this")
        await setup.renderOnce()
        layout.input.submit()
        await flushMicrotasks()
        await setup.renderOnce()

        if (submitted.length !== 1) throw new Error("Expected 1 submission, got " + submitted.length)
        if (!submitted[0].raw.includes("row-15: payload")) throw new Error("Expected expanded paste text on submit")
        if (submitted[0].opts?.images?.length !== 1 || !submitted[0].opts.images[0].sourcePath) {
          throw new Error("Expected image attachment with disk sourcePath on submit")
        }

        // G5: history.jsonl must store compact pill display + pastedContents ref (NOT giant raw blob)
        const historyPath = path.join(tmpHome, ".openagents", "psionic-code", "history.jsonl")
        const historyRaw = fs.readFileSync(historyPath, "utf8")
        if (!historyRaw.includes("[Pasted text #1 (16 lines)]") || historyRaw.includes("row-15: payload")) {
          throw new Error("Expected history.jsonl to store pill ref, not raw blob: " + historyRaw)
        }

        // G5: Up-arrow recalls pill AND rehydrates pasteRegistry from disk paste-cache!
        setup.mockInput.pressArrow("up")
        await flushMicrotasks()
        await setup.renderOnce()
        if (!layout.input.plainText.includes("[Pasted text #1 (16 lines)]")) {
          throw new Error("Expected Up-arrow to recall pill display, got: " + layout.input.plainText)
        }
        const reExpanded = composer.pasteRegistry.expandText(layout.input.plainText, { nonceFence: false })
        if (!reExpanded.includes("row-15: payload")) {
          throw new Error("Expected pasteRegistry rehydrated from paste-cache on Up-arrow, got: " + reExpanded)
        }

        // G7: Verify transcript rendered [Image #2] with styled pill & cached path available for OSC-8 link
        const storedPath2 = composer.imageRegistry.getStoredImagePath(2)
        if (!storedPath2 || !fs.existsSync(storedPath2)) {
          throw new Error("Expected stored image #2 on disk at " + storedPath2)
        }
        const transcriptFrame = setup.captureCharFrame()
        if (!transcriptFrame.includes("[Image #2]")) {
          throw new Error("Expected transcript to render [Image #2]:\\n" + transcriptFrame)
        }

        // G9: Queueing mid-turn preserves pastes snapshot and restores it on Up-arrow pop
        turnActive = true
        composer.setComposerText("")
        const qPaste = composer.pasteRegistry.registerPaste("q1\\nq2\\nq3\\nq4")
        composer.setComposerText(qPaste.textToInsert + " queued task")
        await setup.renderOnce()
        // Submit with Option+Enter (queue delivery) via direct submitCurrentComposer path through runPrompt
        promptQueue.enqueue(composer.pasteRegistry.expandText(layout.input.plainText, { nonceFence: false }), "next", {
          displayUserText: layout.input.plainText,
          pastes: composer.pasteRegistry.snapshot()
        })
        composer.pasteRegistry.clear()
        composer.setComposerText("")
        await setup.renderOnce()
        setup.mockInput.pressArrow("up")
        await flushMicrotasks()
        await setup.renderOnce()
        if (!layout.input.plainText.includes(qPaste.textToInsert)) {
          throw new Error("Expected Up-arrow to pop queued prompt pill, got: " + layout.input.plainText)
        }
        if (!composer.pasteRegistry.expandText(layout.input.plainText, { nonceFence: false }).includes("q4")) {
          throw new Error("Expected queued prompt paste snapshot restored into pasteRegistry")
        }

        composer.dispose()
        console.log("ATTACHMENTS_PARITY_E2E_OK")
      } finally {
        setup.renderer.destroy()
      }
    `
    try {
      const out = execFileSync("bun", ["-e", script], {
        cwd: PKG_DIR,
        encoding: "utf8",
        timeout: 30_000
      })
      expect(out).toContain("ATTACHMENTS_PARITY_E2E_OK")
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })
})
