import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import {
  PromptHistoryController,
  appendPromptHistoryRecord,
  loadPromptHistoryRecords,
  resolvePromptHistoryJsonlPath,
  resolvePromptHistoryPath
} from "../src/chat/history.ts"
import {
  FIXED_AUTOCOMPLETE_LABEL_WIDTH,
  MAX_INDEXED_FILES,
  WorkspaceFileIndex,
  applyAutocompleteItem,
  applyAutocompleteTabLcp,
  computeAutocompleteItems,
  computeLongestCommonPrefix,
  computeProgressiveArgHint,
  extractAtMentionAtCursor,
  preserveAutocompleteSelection
} from "../src/tui/autocomplete.ts"
import {
  ComposerKillRing,
  ComposerUndoStack,
  ImageAttachmentRegistry,
  MAX_KILL_RING_SLOTS,
  PasteRegistry,
  PromptStash,
  deletePillBackward,
  deletePillForward,
  detectImageMediaType,
  downsampleImageIfNeeded,
  extractDraggedFilePaths,
  findComposerPillSpans,
  getImageDimensions,
  handleComposerPaste,
  normalizeExternalEditorCommand,
  normalizePastedText,
  openInExternalEditor,
  readPasteCache,
  snapCursorOutOfPills,
  snapCursorOutsidePill,
  unescapeDraggedPath,
  writePasteCache
} from "../src/tui/composerHelpers.ts"
import { PromptQueue } from "../src/tui/promptQueue.ts"

function makeMinimalPng(width: number, height: number): Uint8Array {
  const buf = new Uint8Array(24)
  // PNG signature
  buf.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0)
  // IHDR length = 13
  buf.set([0x00, 0x00, 0x00, 0x0d], 8)
  // "IHDR"
  buf.set([0x49, 0x48, 0x44, 0x52], 12)
  const view = new DataView(buf.buffer)
  view.setUint32(16, width, false)
  view.setUint32(20, height, false)
  return buf
}

function makeMinimalGif(width: number, height: number): Uint8Array {
  const buf = new Uint8Array(10)
  buf.set([0x47, 0x49, 0x46, 0x38, 0x39, 0x61], 0) // GIF89a
  const view = new DataView(buf.buffer)
  view.setUint16(6, width, true)
  view.setUint16(8, height, true)
  return buf
}

function makeMinimalJpeg(width: number, height: number): Uint8Array {
  const buf = new Uint8Array(11)
  buf.set([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x09, 0x08], 0)
  const view = new DataView(buf.buffer)
  view.setUint16(7, height, false)
  view.setUint16(9, width, false)
  return buf
}

function makeMinimalBmp(width: number, height: number): Uint8Array {
  const buf = new Uint8Array(26)
  buf.set([0x42, 0x4d], 0) // "BM"
  const view = new DataView(buf.buffer)
  view.setInt32(18, width, true)
  view.setInt32(22, height, true)
  return buf
}

describe("Wave 1E — Kill-Ring, Debounced Pill Undo, $EDITOR, Atomic Pills, Paste-Cache, Images & Drag-Drop", () => {
  it("implements 10-slot kill-ring with consecutive accumulation, Ctrl+Y yank, and Alt+Y yank-pop", () => {
    const ring = new ComposerKillRing()

    // Consecutive backward kills prepend into a single slot
    const k1 = ring.killWordBackward("one two three", 13)
    expect(k1.text).toBe("one two ")
    const k2 = ring.killWordBackward(k1.text, k1.cursor)
    expect(k2.text).toBe("one ")
    expect(ring.size).toBe(1)
    expect(ring.peek(0)).toBe("two three")

    ring.breakAccumulation()

    // Forward kill creates a new top slot; consecutive forward kills append
    const k3 = ring.killToEol("hello\nworld", 2)
    expect(k3.text).toBe("he\nworld")
    const k4 = ring.killToEol(k3.text, k3.cursor)
    expect(k4.text).toBe("heworld")
    expect(ring.size).toBe(2)
    expect(ring.peek(0)).toBe("llo\n")

    // Ctrl+Y yank inserts slot 0; Alt+Y yank-pop replaces in-place with slot 1 and wraps
    const y1 = ring.yank("prefix:", 7)!
    expect(y1.text).toBe("prefix:llo\n")
    const yp1 = ring.yankPop(y1.text, y1.cursor)!
    expect(yp1.text).toBe("prefix:two three")
    const yp2 = ring.yankPop(yp1.text, yp1.cursor)!
    expect(yp2.text).toBe("prefix:llo\n")

    // Cap at MAX_KILL_RING_SLOTS (10)
    for (let i = 0; i < 15; i += 1) {
      ring.breakAccumulation()
      ring.kill(`slot-${i}`)
    }
    expect(ring.size).toBe(MAX_KILL_RING_SLOTS)
    expect(ring.peek(0)).toBe("slot-14")
  })

  it("debounces composer undo snapshots and preserves PasteRegistry & ImageAttachmentRegistry pills", () => {
    let clock = 1_000
    const undo = new ComposerUndoStack({ debounceMs: 500, now: () => clock })
    const pastes = new PasteRegistry()
    const images = new ImageAttachmentRegistry()

    const p = pastes.registerPaste("L1\nL2\nL3")
    const img = images.registerImage({ mediaType: "image/png", data: makeMinimalPng(32, 32) })

    // Rapid edits within 500ms coalesce when no pills changed
    undo.record("a", 1, { nowMs: 1_000 })
    clock = 1_100
    undo.record("ab", 2, { nowMs: 1_100 })
    clock = 1_200
    undo.record("abc", 3, { nowMs: 1_200 })

    // After 500ms window, record a snapshot with pills
    clock = 2_000
    undo.recordDebounced(`abc ${p.textToInsert} ${img.token}`, 35, {
      pasteRegistry: pastes,
      imageRegistry: images,
      nowMs: 2_000
    })

    // Simulate user deleting both pills and pruning registries
    pastes.pruneUnreferenced("abc ")
    images.pruneUnreferenced("abc ")
    expect(pastes.list()).toHaveLength(0)
    expect(images.list()).toHaveLength(0)

    const undone = undo.undo("abc ", 4, {
      pastes: pastes.snapshot(),
      images: images.snapshot()
    })!
    expect(undone.text).toBe(`abc ${p.textToInsert} ${img.token}`)
    expect(undone.pastes).toHaveLength(1)
    expect(undone.images).toHaveLength(1)
    pastes.restoreSnapshot(undone.pastes!)
    images.restoreSnapshot(undone.images!)
    expect(pastes.inspect(1)?.content).toBe("L1\nL2\nL3")
    expect(images.get(1)?.token).toBe("[Image #1]")

    // Next undo lands on coalesced "abc"
    const undone2 = undo.undo(undone.text, undone.cursor)!
    expect(undone2.text).toBe("abc")
    expect(undo.canUndo()).toBe(false)
  })

  it("injects GUI -w/--wait flags for $EDITOR and round-trips paste pills cleanly", () => {
    expect(normalizeExternalEditorCommand("code")).toBe("code -w")
    expect(normalizeExternalEditorCommand("cursor --reuse-window")).toBe("cursor --reuse-window -w")
    expect(normalizeExternalEditorCommand("code -w")).toBe("code -w")
    expect(normalizeExternalEditorCommand("/usr/local/bin/subl")).toBe("/usr/local/bin/subl --wait")
    expect(normalizeExternalEditorCommand("zed")).toBe("zed --wait")
    expect(normalizeExternalEditorCommand("nvim -u NONE")).toBe("nvim -u NONE")

    const pastes = new PasteRegistry()
    const big = "line one\nline two\nline three"
    const p1 = pastes.registerPaste(big)
    const initial = `Review this:\n${p1.textToInsert}\nThanks`

    const events: Array<string> = []
    const res = openInExternalEditor(initial, {
      env: { VISUAL: "code" },
      pasteRegistry: pastes,
      onBeforeSpawn: () => events.push("before"),
      onAfterSpawn: () => events.push("after"),
      runner: (editor, filePath) => {
        expect(editor).toBe("code -w")
        const content = fs.readFileSync(filePath, "utf8")
        // Expanded in temp file for editing
        expect(content).toBe(`Review this:\n${big}\nThanks`)
        // User edits outer prose while leaving pasted block untouched
        fs.writeFileSync(filePath, `Please review:\n${big}\nThanks!`, "utf8")
        return { exitCode: 0 }
      }
    })
    expect(events).toEqual(["before", "after"])
    expect(res.ok).toBe(true)
    expect(res.changed).toBe(true)
    // Unchanged paste block re-collapses back into its pill token!
    expect(res.text).toBe(`Please review:\n${p1.textToInsert}\nThanks!`)
  })

  it("handles atomic pill spans, ANSI normalization, nested-safe expand, and content-addressed paste-cache", () => {
    const tmpCache = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-w1e-pastecache-"))
    try {
      expect(normalizePastedText("\x1b[31mred\x1b[0m\r\nline2\rline3")).toBe("red\nline2\nline3")

      const reg = new PasteRegistry({ cacheDir: tmpCache })
      const bodyWithFakeToken = "fake [Pasted text #2 (3 lines)] inside\nline2\nline3"
      const p1 = reg.registerPaste(bodyWithFakeToken)
      const p2 = reg.registerPaste("real2\nline2\nline3")
      expect(p1.collapsed).toBe(true)
      expect(p1.entry?.hash).toMatch(/^[a-f0-9]{64}$/)
      expect(readPasteCache(p1.entry!.hash!, tmpCache)).toBe(bodyWithFakeToken)

      // Single-pass expansion does NOT re-expand fake token embedded inside p1
      const expanded = reg.expandText(`A ${p1.textToInsert} B ${p2.textToInsert}`)
      expect(expanded).toBe(`A ${bodyWithFakeToken} B real2\nline2\nline3`)

      // Rehydrate fresh registry from paste-cache refs
      const refs = reg.extractCacheRefs(`A ${p1.textToInsert}`, tmpCache)
      expect(refs).toHaveLength(1)
      const fresh = new PasteRegistry({ cacheDir: tmpCache })
      expect(fresh.restoreFromCacheRefs(refs, tmpCache)).toBe(1)
      expect(fresh.expandText(`A ${p1.textToInsert}`)).toBe(`A ${bodyWithFakeToken}`)

      // Atomic pill span cursor hopping & Backspace/Delete
      const text = `hi ${p1.textToInsert} [Image #1] end`
      const spans = findComposerPillSpans(text)
      expect(spans).toHaveLength(2)
      expect(spans[0]?.kind).toBe("paste")
      expect(spans[1]?.kind).toBe("image")

      const midPaste = spans[0]!.start + 5
      expect(snapCursorOutsidePill(text, midPaste, "left")).toBe(spans[0]!.start)
      expect(snapCursorOutsidePill(text, midPaste, "right")).toBe(spans[0]!.end)
      expect(snapCursorOutOfPills(text, midPaste, "left")).toBe(spans[0]!.start)
      expect(snapCursorOutOfPills(text, midPaste, "right")).toBe(spans[0]!.end)
      expect(snapCursorOutOfPills("😀 [Image #1]", 1, "left")).toBe(0)

      const bs = deletePillBackward(text, spans[1]!.end)
      expect(bs.deletedPill?.token).toBe("[Image #1]")
      expect(bs.text).toBe(`hi ${p1.textToInsert}  end`)

      const del = deletePillForward(text, spans[0]!.start)
      expect(del.deletedPill?.token).toBe(p1.textToInsert)
      expect(del.text).toBe("hi  [Image #1] end")

      // Direct write/read cache sanity
      const h = writePasteCache("hello cache", tmpCache)
      expect(readPasteCache(h, tmpCache)).toBe("hello cache")
    } finally {
      fs.rmSync(tmpCache, { recursive: true, force: true })
    }
  })

  it("detects multi-format images, downsamples oversized images, handles empty Cmd+V, and unescapes/auto-attaches dragged files", async () => {
    expect(detectImageMediaType(makeMinimalPng(640, 480))).toBe("image/png")
    expect(getImageDimensions(makeMinimalPng(640, 480))).toEqual({ width: 640, height: 480 })
    expect(detectImageMediaType(makeMinimalJpeg(1920, 1080))).toBe("image/jpeg")
    expect(getImageDimensions(makeMinimalJpeg(1920, 1080))).toEqual({ width: 1920, height: 1080 })
    expect(detectImageMediaType(makeMinimalGif(320, 200))).toBe("image/gif")
    expect(getImageDimensions(makeMinimalGif(320, 200))).toEqual({ width: 320, height: 200 })
    expect(detectImageMediaType(makeMinimalBmp(100, 50))).toBe("image/bmp")
    expect(getImageDimensions(makeMinimalBmp(100, 50))).toEqual({ width: 100, height: 50 })

    // Oversized image (>2000px) invokes resizer; small image passes through untouched
    let resizeCalls = 0
    const mockResizer = async () => {
      resizeCalls += 1
      return { mediaType: "image/jpeg", data: makeMinimalJpeg(1000, 500), source: "mock-resizer" }
    }
    const small = await downsampleImageIfNeeded(
      { mediaType: "image/png", data: makeMinimalPng(800, 600) },
      { resizer: mockResizer }
    )
    expect(resizeCalls).toBe(0)
    expect(small.downsampled).toBeUndefined()

    const huge = await downsampleImageIfNeeded(
      { mediaType: "image/png", data: makeMinimalPng(4000, 2000) },
      { resizer: mockResizer }
    )
    expect(resizeCalls).toBe(1)
    expect(huge.downsampled).toBe(true)
    expect(huge.mediaType).toBe("image/jpeg")
    expect(huge.width).toBe(1000)

    // Path unescaping
    expect(unescapeDraggedPath("'/tmp/my file (1).png'")).toBe("/tmp/my file (1).png")
    expect(unescapeDraggedPath("/tmp/my\\ file\\ \\(1\\).png")).toBe("/tmp/my file (1).png")
    expect(unescapeDraggedPath("file:///tmp/my%20file.png")).toBe("/tmp/my file.png")

    // Unified handleComposerPaste: empty Cmd+V + dragged image + dragged code file + macOS U+202F screenshot
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-w1e-dnd-"))
    try {
      const shotPath = path.join(tmpDir, "Screenshot 2026-12-16 at 1.00.00\u202fPM.png")
      const codePath = path.join(tmpDir, "my notes.ts")
      fs.writeFileSync(shotPath, makeMinimalPng(400, 300))
      fs.writeFileSync(codePath, "export const ok = true\n")

      const pasteReg = new PasteRegistry()
      const imgReg = new ImageAttachmentRegistry({
        reader: async () => ({ mediaType: "image/png", data: makeMinimalPng(64, 64), source: "clip" })
      })

      // 1. Empty Cmd+V bracketed paste triggers clipboard image attach
      const emptyPaste = await handleComposerPaste("", {
        pasteRegistry: pasteReg,
        imageRegistry: imgReg,
        cwd: tmpDir
      })
      expect(emptyPaste.kind).toBe("image")
      if (emptyPaste.kind === "image") {
        expect(emptyPaste.textToInsert).toBe("[Image #1] ")
      }

      // 2. Dragged files (using normal space before PM -> resolves U+202F fallback!) + code file
      const droppedPayload = `${shotPath.replace("\u202f", " ").replace(/ /g, "\\ ")} '${codePath}'`
      const extracted = extractDraggedFilePaths(droppedPayload, { cwd: tmpDir })
      expect(extracted).toHaveLength(2)
      expect(extracted[0]?.isImage).toBe(true)
      expect(extracted[1]?.isImage).toBe(false)

      const dndRes = await handleComposerPaste(droppedPayload, {
        pasteRegistry: pasteReg,
        imageRegistry: imgReg,
        cwd: tmpDir
      })
      expect(dndRes.kind).toBe("files")
      if (dndRes.kind === "files") {
        expect(dndRes.attachments).toHaveLength(1)
        expect(dndRes.textToInsert).toBe('[Image #2] @"my notes.ts" ')
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})

describe("Wave 1E — Cursor-Relative Autocomplete, .ignore/.rgignore, .git/index Mtime, LCP & Progressive Hints", () => {
  it("extracts cursor-relative @mentions mid-prompt with quoted spaces and Unicode, while rejecting emails", () => {
    expect(extractAtMentionAtCursor("email me@example.com please", 16)).toBeUndefined()

    const mid = extractAtMentionAtCursor("check @src/la and fix", 13)
    expect(mid).toEqual({ query: "src/la", quoted: false, replaceStart: 6, replaceEnd: 13 })

    const quoted = extractAtMentionAtCursor('open @"docs/my guide', 20)
    expect(quoted).toEqual({ query: "docs/my guide", quoted: true, replaceStart: 5, replaceEnd: 20 })

    const unicode = extractAtMentionAtCursor("read @docs/日本語_café", 19)
    expect(unicode?.query).toBe("docs/日本語_café")

    const files = ["src/tui/layout.ts", "docs/my guide.md", "docs/日本語_café.md"]
    const midItems = computeAutocompleteItems("check @src/la and fix", {
      cursorOffset: 13,
      workspaceFiles: files
    })
    expect(midItems[0]?.label).toBe("@src/tui/layout.ts")
    expect(applyAutocompleteItem("check @src/la and fix", midItems[0]!)).toBe(
      "check @src/tui/layout.ts  and fix"
    )

    // Quoted spaces auto-quote replacement
    const spaceItems = computeAutocompleteItems('open @"docs/my', {
      workspaceFiles: files
    })
    expect(spaceItems[0]?.replacement).toBe('@"docs/my guide.md" ')

    // Directory entries (`@dir/`) + @agent + @mcp-resource
    const unified = computeAutocompleteItems("use @", {
      workspaceFiles: ["src/tui/layout.ts"],
      agents: [{ name: "explore", description: "Fast repo explorer", source: "builtin" }],
      mcpResources: [
        { server: "docs", uri: "file://guide.md", name: "Guide", mimeType: "text/markdown" }
      ],
      limit: 10
    })
    expect(unified.some((i) => i.kind === "file" && i.label === "@src/tui/layout.ts")).toBe(true)
    expect(unified.some((i) => i.kind === "directory" && i.label === "@src/tui/")).toBe(true)
    expect(unified.some((i) => i.kind === "agent" && i.label === "@explore (agent)")).toBe(true)
    expect(unified.some((i) => i.kind === "mcp-resource" && i.label === "@docs:file://guide.md")).toBe(
      true
    )
  })

  it("honors .ignore/.rgignore, invalidates on .git/index mtime change, lifts 2500 cap, and supports LCP Tab + progressive /command hints", async () => {
    expect(MAX_INDEXED_FILES).toBeGreaterThanOrEqual(50_000)
    expect(FIXED_AUTOCOMPLETE_LABEL_WIDTH).toBeGreaterThanOrEqual(20)

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-w1e-idx-"))
    try {
      fs.mkdirSync(path.join(tmpDir, "src/tui"), { recursive: true })
      fs.mkdirSync(path.join(tmpDir, "generated"), { recursive: true })
      fs.writeFileSync(path.join(tmpDir, ".ignore"), "*.secret\n")
      fs.writeFileSync(path.join(tmpDir, ".rgignore"), "generated/\n")
      fs.writeFileSync(path.join(tmpDir, "src/tui/layout.ts"), "export {}\n")
      fs.writeFileSync(path.join(tmpDir, "src/tui/keymap.ts"), "export {}\n")
      fs.writeFileSync(path.join(tmpDir, "tokens.secret"), "nope\n")
      fs.writeFileSync(path.join(tmpDir, "generated/out.ts"), "nope\n")

      execFileSync("git", ["init", "-q"], { cwd: tmpDir })
      execFileSync("git", ["add", "src/tui/layout.ts", "tokens.secret", "generated/out.ts"], {
        cwd: tmpDir
      })

      const idx = new WorkspaceFileIndex(tmpDir, { useGit: true })
      const files = await idx.warmAsync()
      expect(files).toContain("src/tui/layout.ts")
      expect(files).toContain("src/tui/keymap.ts")
      expect(files).not.toContain("tokens.secret")
      expect(files).not.toContain("generated/out.ts")
      expect(idx.getDirectories()).toContain("src/tui/")
      expect(idx.isWarm()).toBe(true)

      // Touching `.git/index` mtime immediately invalidates warm cache
      const gitIndexPath = path.join(tmpDir, ".git", "index")
      const futureTime = new Date(Date.now() + 60_000)
      fs.utimesSync(gitIndexPath, futureTime, futureTime)
      expect(idx.isWarm()).toBe(false)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }

    // LCP Tab completion
    expect(computeLongestCommonPrefix(["@src/tui/layout.ts", "@src/tui/keymap.ts"])).toBe("@src/tui/")
    const lcpItems = computeAutocompleteItems("read @src/", {
      workspaceFiles: ["src/tui/layout.ts", "src/tui/keymap.ts"],
      includeDirectories: false
    })
    const lcpRes = applyAutocompleteTabLcp("read @src/", lcpItems)
    expect(lcpRes.applied).toBe(true)
    expect(lcpRes.lcpExpanded).toBe(true)
    expect(lcpRes.text).toBe("read @src/tui/")

    // Selection preservation across keystrokes
    const prev = computeAutocompleteItems("/c")
    const next = computeAutocompleteItems("/co")
    const configIdx = prev.findIndex((i) => i.id === "slash:config")
    if (configIdx >= 0) {
      const preservedIdx = preserveAutocompleteSelection(prev, configIdx, next)
      expect(next[preservedIdx]?.id).toBe("slash:config")
    }

    // Progressive /command argument hints & enum popovers
    const hint1 = computeProgressiveArgHint("/config ", [
      { name: "config", argsHint: "<key> <value>", description: "Update setting" }
    ])
    expect(hint1?.activeArgIndex).toBe(0)
    expect(hint1?.formattedHint).toBe("/config ▶ <key> <value>")

    const hint2 = computeProgressiveArgHint("/config theme ", [
      { name: "config", argsHint: "<key> <value>", description: "Update setting" }
    ])
    expect(hint2?.activeArgIndex).toBe(1)
    expect(hint2?.formattedHint).toBe("/config <key> ▶ <value>")

    const effortPopover = computeAutocompleteItems("/effort hi")
    expect(effortPopover[0]?.replacement).toBe("/effort high")
  })
})

describe("Wave 1E — PromptQueue (images + displayUserText), Auto-Restoring PromptStash & Lock-Safe JSONL History", () => {
  it("preserves images and displayUserText in PromptQueue and auto-restores PromptStash snapshots", () => {
    const queue = new PromptQueue()
    const img = {
      mediaType: "image/png",
      dataBase64: Buffer.from(makeMinimalPng(16, 16)).toString("base64"),
      label: "[Image #1]"
    }

    const q1 = queue.enqueue("full expanded prompt with details", "next", {
      displayUserText: "Inspect [Pasted text #1 (40 lines)] [Image #1]",
      images: [img]
    })!
    expect(q1.displayUserText).toBe("Inspect [Pasted text #1 (40 lines)] [Image #1]")
    expect(q1.images).toHaveLength(1)

    const bar = queue.formatChipBar({ maxWidth: 120 })
    expect(bar).toContain("[Pasted text #1")
    expect(bar).toContain("[1 img]")

    const q2 = queue.enqueue("follow up", "later")!
    expect(queue.reorder(q2.id, "now")).toBe(true)
    expect(queue.peek()?.id).toBe(q2.id)

    const all = queue.popAllEditable()!
    expect(all.items.map((i) => i.id)).toEqual([q2.id, q1.id])
    expect(all.images).toHaveLength(1)
    expect(all.combinedDisplayText).toContain("[Pasted text #1 (40 lines)]")
    expect(queue.isEmpty()).toBe(true)

    // Auto-restoring PromptStash
    const stash = new PromptStash()
    const pastes = new PasteRegistry()
    const p = pastes.registerPaste("a\nb\nc")
    expect(
      stash.stashSnapshot({
        text: `draft ${p.textToInsert}`,
        cursorOffset: 5,
        pastes: pastes.snapshot()
      })
    ).toBe(true)
    expect(stash.formatStashNotice()).toContain("auto-restores after submit")
    const restored = stash.consumeAutoRestore()!
    expect(restored.text).toBe(`draft ${p.textToInsert}`)
    expect(restored.cursorOffset).toBe(5)
    expect(restored.pastes).toHaveLength(1)
    expect(stash.hasStash()).toBe(false)
  })

  it("writes lock-safe append-only project-scoped JSONL history with session ordering, stale lock recovery & legacy fallback", () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-w1e-hist-"))
    try {
      // 1. Legacy history.json read-compat before history.jsonl exists
      const legacyPath = resolvePromptHistoryPath(tmpHome)
      fs.mkdirSync(path.dirname(legacyPath), { recursive: true })
      fs.writeFileSync(legacyPath, JSON.stringify({ entries: ["legacy prompt"] }), "utf8")
      expect(loadPromptHistoryRecords({ homeDir: tmpHome }).map((r) => r.display)).toEqual([
        "legacy prompt"
      ])

      // 2. Stale lock recovery (>5s old lockfile is cleanly broken)
      const jsonlPath = resolvePromptHistoryJsonlPath(tmpHome)
      const lockPath = `${jsonlPath}.lock`
      fs.writeFileSync(lockPath, "99999:0\n", "utf8")
      const staleTime = new Date(Date.now() - 15_000)
      fs.utimesSync(lockPath, staleTime, staleTime)

      expect(
        appendPromptHistoryRecord(
          { display: "projA older", timestamp: 100, project: "/repo/a", sessionId: "s1" },
          tmpHome
        )
      ).toBe(true)
      expect(fs.existsSync(lockPath)).toBe(false)

      // 3. Multi-project + multi-session append-only JSONL
      appendPromptHistoryRecord(
        { display: "projB prompt", timestamp: 200, project: "/repo/b", sessionId: "s2" },
        tmpHome
      )
      appendPromptHistoryRecord(
        { display: "projA current", timestamp: 300, project: "/repo/a", sessionId: "s_cur" },
        tmpHome
      )
      appendPromptHistoryRecord(
        { display: "projA other newer", timestamp: 400, project: "/repo/a", sessionId: "s3" },
        tmpHome
      )
      appendPromptHistoryRecord(
        { display: "!git status", timestamp: 450, project: "/repo/a", sessionId: "s_cur", mode: "bash" },
        tmpHome
      )

      // Project A scoped + current session ("s_cur") ordered last so Up-arrow sees current session first
      const projARecords = loadPromptHistoryRecords({
        homeDir: tmpHome,
        project: "/repo/a",
        sessionId: "s_cur"
      })
      expect(projARecords.map((r) => r.display)).toEqual([
        "projA older",
        "projA other newer",
        "projA current",
        "!git status"
      ])

      // Mode filtering & pre-TTFT removeLastIfMatches
      const ctrl = new PromptHistoryController({
        homeDir: tmpHome,
        project: "/repo/a",
        sessionId: "s_cur"
      })
      expect(ctrl.previous("draft", "bash")).toBe("!git status")
      expect(ctrl.next("bash")).toBe("draft")

      ctrl.push("aborted pre-ttft")
      expect(ctrl.getAll().at(-1)).toBe("aborted pre-ttft")
      expect(ctrl.removeLastIfMatches("aborted pre-ttft")).toBe(true)
      expect(ctrl.getAll().at(-1)).toBe("!git status")
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it("expands short pastes in full for sent message display, caps huge pastes, and toggles inline paste on click offset", () => {
    const pastes = new PasteRegistry({ maxLines: 2 })
    const threeLines = "line one\nline two\nline three"
    const regShort = pastes.registerPaste(threeLines)
    expect(regShort.collapsed).toBe(true)
    const composerText = `Check this: ${regShort.textToInsert} please`

    // Display expansion shows all 3 lines in full
    expect(pastes.expandTextForDisplay(composerText)).toBe(`Check this: ${threeLines} please`)

    // Huge 20-line paste caps at maxLines with hidden line suffix
    const twentyLines = Array.from({ length: 20 }, (_, i) => `row-${i + 1}`).join("\n")
    const regHuge = pastes.registerPaste(twentyLines)
    const hugeDisplay = pastes.expandTextForDisplay(regHuge.textToInsert, { maxLines: 12 })
    expect(hugeDisplay).toContain("row-12")
    expect(hugeDisplay).not.toContain("row-13")
    expect(hugeDisplay).toContain("(+8 more lines)")

    // Clicking outside the pill does not toggle
    const outside = pastes.toggleInlinePasteAtOffset(composerText, 2)
    expect(outside.toggled).toBe(false)

    // Left-clicking inside the pill expands it inline
    const pillStart = composerText.indexOf(regShort.textToInsert)
    const expanded = pastes.toggleInlinePasteAtOffset(composerText, pillStart + 5)
    expect(expanded.toggled).toBe(true)
    expect(expanded.action).toBe("expanded")
    expect(expanded.nextText).toBe(`Check this: ${threeLines} please`)

    // Left-clicking inside the expanded paste collapses it back to the pill
    const collapsed = pastes.toggleInlinePasteAtOffset(expanded.nextText, pillStart + 10)
    expect(collapsed.toggled).toBe(true)
    expect(collapsed.action).toBe("collapsed")
    expect(collapsed.nextText).toBe(composerText)
  })
})
