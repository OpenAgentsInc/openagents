import { describe, expect } from "vitest"
import { gen, property, type Gen } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import { findComposerPillSpans } from "../src/tui/composerHelpers.ts"
import {
  createVimState,
  reduceVimKey,
  snapCursorOutOfPills,
  type VimKeyInput,
  type VimMode,
  type VimState
} from "../src/tui/vim.ts"

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff
}

function assertNoLoneSurrogates(text: string): void {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (isHighSurrogate(code)) {
      expect(i + 1).toBeLessThan(text.length)
      expect(isLowSurrogate(text.charCodeAt(i + 1))).toBe(true)
      i += 1
      continue
    }
    expect(isLowSurrogate(code)).toBe(false)
  }
}

function assertCursorDoesNotSplitSurrogatePair(text: string, cursor: number): void {
  if (cursor > 0 && cursor < text.length) {
    const splits =
      isHighSurrogate(text.charCodeAt(cursor - 1)) && isLowSurrogate(text.charCodeAt(cursor))
    expect(splits).toBe(false)
  }
}

function assertCursorOutsideAtomicPills(text: string, cursor: number): void {
  const pills = findComposerPillSpans(text)
  for (const pill of pills) {
    const strictlyInside = cursor > pill.start && cursor < pill.end
    expect(strictlyInside).toBe(false)
  }
}

function assertVimStateInvariants(state: VimState): void {
  // 1. Buffer never contains broken UTF-16 lone surrogates
  assertNoLoneSurrogates(state.text)

  // 2. Cursor bounds hold in every Vim mode
  expect(state.cursor).toBeGreaterThanOrEqual(0)
  expect(state.cursor).toBeLessThanOrEqual(state.text.length)
  if (state.mode !== "insert") {
    if (state.text.length === 0) {
      expect(state.cursor).toBe(0)
    } else {
      expect(state.cursor).toBeLessThan(state.text.length)
    }
  }

  // 3. Cursor never splits a UTF-16 surrogate pair
  assertCursorDoesNotSplitSurrogatePair(state.text, state.cursor)

  // 4. Cursor never lands strictly inside an atomic [Image #N] / [Pasted text #N ...] pill
  assertCursorOutsideAtomicPills(state.text, state.cursor)
  expect(snapCursorOutOfPills(state.text, state.cursor, state.mode)).toBe(state.cursor)

  // 5. No atomic pill was ever sliced in half (since initial buffer + typed tokens never insert raw '[' except whole pills)
  const pillSpans = findComposerPillSpans(state.text)
  for (let i = 0; i < state.text.length; i += 1) {
    if (state.text[i] === "[") {
      expect(pillSpans.some((p) => p.start === i)).toBe(true)
    }
  }
}

const bufferTokenGen: Gen<string> = gen.oneOf([
  gen.constantFrom(
    "fix",
    "check_ast",
    "hello",
    "42",
    "😀",
    "🚀",
    "🧪",
    "𠮷",
    "日本語",
    "αβγ",
    "[Image #1]",
    "[Image #2]",
    "[Pasted text #1 (14 lines)]",
    "@src/tui/vim.ts",
    "@apps/psionic-code/README.md"
  )
])

const composerLineGen: Gen<string> = gen
  .array(bufferTokenGen, { minLength: 0, maxLength: 5 })
  .map((tokens) => tokens.join(" "))

const composerBufferGen: Gen<string> = gen
  .array(composerLineGen, { minLength: 1, maxLength: 4 })
  .map((lines) => lines.join("\n"))

type VimStepSpec =
  | "h"
  | "j"
  | "k"
  | "l"
  | "w"
  | "b"
  | "e"
  | "0"
  | "$"
  | "x"
  | "dw"
  | "cw"
  | "r_ascii"
  | "r_emoji"
  | "r_bs"
  | "u"
  | "Escape"
  | "i"
  | "a"
  | "p"
  | "tilde"
  | "bs"
  | "del"
  | "type_ok"

const vimStepGen: Gen<VimStepSpec> = gen.constantFrom(
  "h",
  "j",
  "k",
  "l",
  "w",
  "b",
  "e",
  "0",
  "$",
  "x",
  "dw",
  "cw",
  "r_ascii",
  "r_emoji",
  "r_bs",
  "u",
  "Escape",
  "i",
  "a",
  "p",
  "tilde",
  "bs",
  "del",
  "type_ok"
)

function expandStepToKeys(step: VimStepSpec): ReadonlyArray<VimKeyInput> {
  switch (step) {
    case "h":
    case "j":
    case "k":
    case "l":
    case "w":
    case "b":
    case "e":
    case "0":
    case "$":
    case "x":
    case "u":
    case "i":
    case "a":
    case "p":
      return [{ name: step, sequence: step }]
    case "tilde":
      return [{ name: "~", sequence: "~" }]
    case "dw":
      return [
        { name: "d", sequence: "d" },
        { name: "w", sequence: "w" }
      ]
    case "cw":
      return [
        { name: "c", sequence: "c" },
        { name: "w", sequence: "w" }
      ]
    case "r_ascii":
      return [
        { name: "r", sequence: "r" },
        { name: "z", sequence: "Z", shift: true }
      ]
    case "r_emoji":
      return [
        { name: "r", sequence: "r" },
        { sequence: "🔥" }
      ]
    case "r_bs":
      return [{ name: "r", sequence: "r" }, { name: "backspace" }]
    case "Escape":
      return [{ name: "escape" }]
    case "bs":
      return [{ name: "backspace" }]
    case "del":
      return [{ name: "delete" }]
    case "type_ok":
      return [
        { name: "o", sequence: "O", shift: true },
        { sequence: "✨" }
      ]
  }
}

describe("Tear PBT — Vim State Machine, Surrogate-Pair Integrity & Atomic Attachment Pills (#14781)", () => {
  propTest(
    "arbitrary motion/operator/undo sequences preserve cursor bounds, UTF-16 surrogates, and atomic pills",
    property(
      composerBufferGen,
      gen.int({ min: 0, max: 120 }),
      gen.constantFrom("normal" as const, "insert" as const, "visual" as const),
      gen.array(vimStepGen, { minLength: 1, maxLength: 28 }),
      (initialBuffer, rawStartCursor, startMode, steps, cx) => {
        let state = createVimState({
          text: initialBuffer,
          cursor: rawStartCursor,
          mode: startMode === "visual" ? "normal" : startMode
        })
        if (startMode === "visual") {
          state = reduceVimKey(state, { name: "v", sequence: "v" }).state
        }
        assertVimStateInvariants(state)

        for (const step of steps) {
          if (step === "r_bs" && state.mode === "normal" && !state.pendingOperator && !state.pendingPrefix) {
            const beforeText = state.text
            const beforeCursor = state.cursor
            const beforeUndoLen = state.undoStack.length
            const afterR = reduceVimKey(state, { name: "r", sequence: "r" }).state
            expect(afterR.pendingPrefix).toBe("r")
            const afterBs = reduceVimKey(afterR, { name: "backspace" }).state
            expect(afterBs.pendingPrefix).toBeUndefined()
            expect(afterBs.text).toBe(beforeText)
            expect(afterBs.cursor).toBe(beforeCursor)
            expect(afterBs.undoStack.length).toBe(beforeUndoLen)
            state = afterBs
            assertVimStateInvariants(state)
            continue
          }

          for (const key of expandStepToKeys(step)) {
            state = reduceVimKey(state, key).state
            assertVimStateInvariants(state)
          }
        }

        cx.collect(initialBuffer.includes("[Image #") ? "has-image-pill" : "no-image-pill")
      }
    ).example([
      "😀 [Image #1] @src/tui/vim.ts\n𠮷 [Pasted text #1 (14 lines)] 🚀",
      5,
      "normal",
      ["l", "h", "$", "r_bs", "x", "u", "w", "cw", "type_ok", "Escape", "b", "r_emoji", "u"]
    ])
  )

  propTest(
    "snapCursorOutOfPills snaps every arbitrary offset cleanly outside surrogate pairs and pills",
    property(
      composerBufferGen,
      gen.int({ min: -8, max: 160 }),
      gen.constantFrom<VimMode>("normal", "insert", "visual"),
      gen.constantFrom("left" as const, "right" as const),
      (buffer, rawOffset, mode, direction) => {
        const snapped = snapCursorOutOfPills(buffer, rawOffset, mode, direction)
        expect(snapped).toBeGreaterThanOrEqual(0)
        expect(snapped).toBeLessThanOrEqual(buffer.length)
        if (mode !== "insert" && buffer.length > 0) {
          expect(snapped).toBeLessThan(buffer.length)
        }
        assertCursorDoesNotSplitSurrogatePair(buffer, snapped)
        assertCursorOutsideAtomicPills(buffer, snapped)
        // Idempotent fixed point
        expect(snapCursorOutOfPills(buffer, snapped, mode, direction)).toBe(snapped)
      }
    )
  )

  propTest(
    "r<BS>, r<Del>, and r<Esc> always cancel pending replace cleanly without mutating buffer or undo stack",
    property(
      composerBufferGen,
      gen.int({ min: 0, max: 120 }),
      gen.constantFrom(
        { name: "backspace" } as VimKeyInput,
        { name: "delete" } as VimKeyInput,
        { name: "escape" } as VimKeyInput,
        { sequence: "\x7f" } as VimKeyInput,
        { sequence: "\b" } as VimKeyInput
      ),
      (buffer, rawCursor, cancelKey) => {
        const initial = createVimState({ text: buffer, cursor: rawCursor, mode: "normal" })
        const pending = reduceVimKey(initial, { name: "r", sequence: "r" }).state
        expect(pending.pendingPrefix).toBe("r")

        const cancelled = reduceVimKey(pending, cancelKey).state
        expect(cancelled.pendingPrefix).toBeUndefined()
        expect(cancelled.pendingOperator).toBeUndefined()
        expect(cancelled.countBuffer).toBe("")
        expect(cancelled.text).toBe(initial.text)
        expect(cancelled.cursor).toBe(initial.cursor)
        expect(cancelled.undoStack).toEqual(initial.undoStack)
        assertVimStateInvariants(cancelled)
      }
    )
  )
})
