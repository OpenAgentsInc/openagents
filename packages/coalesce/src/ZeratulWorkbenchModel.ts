/**
 * Production TypeScript model for the Pure-GPU Tier-3 Zeratul 3D Workbench (`#15080`, `SPEC.md` §2.4.B.4).
 *
 * Mirrors `vendor/coax/coax/lib/ui3d/{fenwick,zeratul_scene}.coax` 1:1 for cross-runtime
 * state, `s64` Fenwick BIT virtualized scrollback, `scroll_follow_next` intent separation,
 * collapsible exploratory tool bursts, `SingleWinnerApprovalBroker` settlement, legacy
 * `"full" -> "zeratul"` UI mode coercion, and `setRangeText` smart dictation insertion + 1-tap `Undo` TTL.
 *
 * Exported from `@openagentsinc/coalesce` (`packages/coalesce/src/index.ts`) and consumed directly
 * by `apps/psionic-mobile/src/{zeratulMode,voiceDictationController}.ts`.
 */

const ZERATUL_SLAB_MAGIC = 0x42414c53 // Little-endian "SLAB"
const ZERATUL_SLAB_VERSION = 1
const ZERATUL_SLAB_HEADER_BYTES = 64
const ZERATUL_AIRLOCK_VISIBLE = 1
const ZERATUL_AIRLOCK_MULTILINE = 4
const ZERATUL_DIRTY_NEEDS_REDRAW = 1
const ZERATUL_DIRTY_STATIC_PAUSE_ELIGIBLE = 2

const sanitizeSlabF32 = (value: number): number =>
  Number.isFinite(value) ? Math.fround(value) : 0

export const ZERATUL_DEFAULT_UI_MODE = "zeratul" as const
export const ZERATUL_UI_MODE_STORAGE_KEY_V1 = "psionic.mobile.uiMode.v1" as const
export const ZERATUL_UI_MODE_STORAGE_KEY_V2 = "psionic.mobile.uiMode.v2" as const
export const ZERATUL_MODE_PERMISSION_UI = "allow-all" as const
export const ZERATUL_MODE_PERMISSION_WIRE = "bypassPermissions" as const

export interface ZeratulUiModeStorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

export const ZERATUL_EXPLORATORY_TOOLS = ["Read", "Glob", "Grep", "List", "Bash"] as const
export type ZeratulToolName = (typeof ZERATUL_EXPLORATORY_TOOLS)[number] | "Edit" | "Write"
export type ZeratulTurnKind = "user" | "assistant" | "toolBurst" | "diffCard" | "approvalCard"
export type ZeratulScrollEvent =
  | "stream_delta"
  | "keyboard_spring"
  | "user_scroll_up"
  | "user_scroll_to_bottom"
  | "user_drag_settle"

export interface ZeratulWorkbenchTurn {
  readonly turnId: number
  kind: ZeratulTurnKind
  expanded: boolean
  burstCount: number
  baseHeightPx: number
  approvalState: "pending" | "allowed" | "denied"
}

export interface ZeratulApprovalSlot {
  readonly approvalId: number
  state: "pending" | "allowed" | "denied"
  winnerEpoch: number
  settlementCount: number
}

export interface ZeratulDictationUndoSlot {
  active: boolean
  previousDraft: string
  cursorAfter: number
  expiresMs: number
}

export interface ZeratulDictationInsertionRecord {
  readonly beforeValue: string
  readonly prevSelectionStart: number
  readonly prevSelectionEnd: number
  readonly insertStart: number
  readonly insertEnd: number
  readonly insertedText: string
  readonly afterValue: string
  readonly createdAtMs: number
  readonly expiresAtMs: number
}

export const ZERATUL_DICTATION_UNDO_TTL_MS = 8_000

export const coerceZeratulUiMode = (raw: unknown): "zeratul" => {
  void raw
  return ZERATUL_DEFAULT_UI_MODE
}

export const loadZeratulPersistedUiMode = (options?: {
  readonly storage?: ZeratulUiModeStorageLike | null | undefined
  readonly initUiMode?: unknown
}): "zeratul" => {
  const storage = options?.storage
  if (storage) {
    let ignoredStorageErr = 0
    try {
      const storedV2 = storage.getItem(ZERATUL_UI_MODE_STORAGE_KEY_V2)
      if (storedV2 === ZERATUL_DEFAULT_UI_MODE) {
        return ZERATUL_DEFAULT_UI_MODE
      }
      const storedV1 = storage.getItem(ZERATUL_UI_MODE_STORAGE_KEY_V1)
      if (storedV1 !== null && storedV1 !== undefined) {
        const coerced = coerceZeratulUiMode(storedV1)
        storage.setItem(ZERATUL_UI_MODE_STORAGE_KEY_V2, coerced)
        storage.setItem(ZERATUL_UI_MODE_STORAGE_KEY_V1, coerced)
        return coerced
      }
    } catch {
      ignoredStorageErr += 1
    }
    void ignoredStorageErr
  }
  if (options?.initUiMode !== undefined) {
    return coerceZeratulUiMode(options.initUiMode)
  }
  return ZERATUL_DEFAULT_UI_MODE
}

export const saveZeratulPersistedUiMode = (
  mode: unknown,
  storage?: ZeratulUiModeStorageLike | null
): "zeratul" => {
  const coerced = coerceZeratulUiMode(mode)
  if (storage) {
    let ignoredStorageErr = 0
    try {
      storage.setItem(ZERATUL_UI_MODE_STORAGE_KEY_V2, coerced)
      storage.setItem(ZERATUL_UI_MODE_STORAGE_KEY_V1, coerced)
    } catch {
      ignoredStorageErr += 1
    }
    void ignoredStorageErr
  }
  return coerced
}

export const isZeratulExploratoryTool = (tool: ZeratulToolName): boolean =>
  tool === "Read" || tool === "Glob" || tool === "Grep" || tool === "List" || tool === "Bash"

export const computeZeratulTurnHeightPx = (t: ZeratulWorkbenchTurn): bigint => {
  if (t.kind === "toolBurst") {
    if (!t.expanded) return 44n
    const capped = BigInt(Math.max(1, Math.min(12, t.burstCount)))
    return 44n + capped * 26n
  }
  if (t.kind === "approvalCard") {
    return t.approvalState === "pending" ? 116n : 52n
  }
  if (t.kind === "diffCard") {
    return 64n + BigInt(Math.min(240, t.baseHeightPx))
  }
  return BigInt(Math.max(44, t.baseHeightPx))
}

export const zeratulScrollFollowNext = (
  isFollowingTail: boolean,
  atBottom: boolean,
  event: ZeratulScrollEvent
): boolean => {
  if (event === "user_scroll_up") return false
  if (event === "user_scroll_to_bottom") return true
  if (event === "user_drag_settle") return atBottom ? true : isFollowingTail
  return isFollowingTail
}

export const zeratulComputeScrollTargetTop = (
  isFollowingTail: boolean,
  currentScrollTopPx: bigint,
  viewportHPx: bigint,
  keyboardInsetPx: bigint,
  totalHPx: bigint
): bigint => {
  const safeKb = keyboardInsetPx > 0n ? keyboardInsetPx : 0n
  const visH = viewportHPx - safeKb > 1n ? viewportHPx - safeKb : 1n
  const maxScroll = totalHPx > visH ? totalHPx - visH : 0n
  if (isFollowingTail) return maxScroll
  if (currentScrollTopPx < 0n) return 0n
  if (currentScrollTopPx > maxScroll) return maxScroll
  return currentScrollTopPx
}

export class ZeratulFenwickBit64 {
  readonly capacity: number
  private readonly tree: BigInt64Array
  private readonly heights: BigInt64Array

  constructor(capacity: number) {
    this.capacity = capacity
    this.tree = new BigInt64Array(capacity + 1)
    this.heights = new BigInt64Array(capacity + 1)
  }

  setHeight(idx1Based: number, newHeightPx: bigint, size: number): void {
    if (idx1Based < 1 || idx1Based > size || size > this.capacity) return
    const safeH = newHeightPx < 1n ? 1n : newHeightPx
    const delta = safeH - (this.heights[idx1Based] ?? 0n)
    this.heights[idx1Based] = safeH
    for (let i = idx1Based; i <= this.capacity; i += i & -i) {
      this.tree[i] = (this.tree[i] ?? 0n) + delta
    }
  }

  prefix(idx1Based: number, size: number): bigint {
    if (size < 1 || idx1Based < 1) return 0n
    const clamped = Math.min(idx1Based, size)
    let sum = 0n
    for (let i = clamped; i > 0; i -= i & -i) {
      sum += this.tree[i] ?? 0n
    }
    return sum
  }

  firstVisible(scrollTopPx: bigint, size: number): number {
    if (size < 1) return 0
    let remaining = scrollTopPx < 0n ? 0n : scrollTopPx
    let bit = 1
    while (bit * 2 < size) bit *= 2
    let pos = 0
    while (bit > 0) {
      const next = pos + bit
      const val = next < size ? (this.tree[next] ?? 0n) : 0n
      if (next < size && val <= remaining) {
        pos = next
        remaining -= val
      }
      bit >>= 1
    }
    return pos + 1
  }

  linearFirstVisibleOracle(scrollTopPx: bigint, size: number): number {
    const probe = scrollTopPx < 0n ? 0n : scrollTopPx
    let acc = 0n
    for (let i = 1; i <= size; i += 1) {
      acc += this.heights[i] ?? 0n
      if (probe < acc) return i
    }
    return size
  }
}

export const settleZeratulApprovalSlot = (
  slot: ZeratulApprovalSlot,
  approvalId: number,
  decision: "allowed" | "denied",
  epoch: number
): boolean => {
  if (epoch <= 0 || slot.approvalId !== approvalId || slot.state !== "pending") {
    return false
  }
  slot.state = decision
  slot.winnerEpoch = epoch
  slot.settlementCount += 1
  return true
}

export const applyZeratulDictationRange = (params: {
  readonly draft: string
  readonly rangeStart: number
  readonly rangeEnd: number
  readonly insertText: string
  readonly nowMs: number
  readonly maxLen?: number | undefined
}): { readonly nextDraft: string; readonly undo: ZeratulDictationUndoSlot } | null => {
  const maxLen = params.maxLen ?? 16_384
  if (
    params.rangeStart < 0 ||
    params.rangeEnd < params.rangeStart ||
    params.rangeEnd > params.draft.length
  ) {
    return null
  }
  const nextDraft = `${params.draft.slice(0, params.rangeStart)}${params.insertText}${params.draft.slice(params.rangeEnd)}`
  if (nextDraft.length > maxLen) return null
  return {
    nextDraft,
    undo: {
      active: true,
      previousDraft: params.draft,
      cursorAfter: params.rangeStart + params.insertText.length,
      expiresMs: params.nowMs + ZERATUL_DICTATION_UNDO_TTL_MS
    }
  }
}

export const undoZeratulDictation = (
  currentDraft: string,
  undo: ZeratulDictationUndoSlot,
  nowMs: number
): string => {
  if (!undo.active) return currentDraft
  if (nowMs > undo.expiresMs) {
    undo.active = false
    return currentDraft
  }
  undo.active = false
  return undo.previousDraft
}

export const computeZeratulSmartDictationPiece = (
  beforeValue: string,
  selStart: number,
  selEnd: number,
  dictated: string
): string => {
  const core = dictated.trim()
  if (!core) return ""
  const prevChar = selStart > 0 ? beforeValue[selStart - 1] : undefined
  const nextChar = selEnd < beforeValue.length ? beforeValue[selEnd] : undefined
  const needsLeadSpace =
    prevChar !== undefined &&
    !/\s/.test(prevChar) &&
    !/^[.,!?;:)\]}]/.test(core) &&
    !/[([{-]$/.test(prevChar)
  const needsTrailSpace =
    nextChar !== undefined && !/\s/.test(nextChar) && !/^[.,!?;:)\]}]/.test(nextChar)
  return `${needsLeadSpace ? " " : ""}${core}${needsTrailSpace ? " " : ""}`
}

export const computeZeratulSmartDictationInsertion = (params: {
  readonly beforeValue: string
  readonly rawSelectionStart?: number | undefined
  readonly rawSelectionEnd?: number | undefined
  readonly dictatedText: string
  readonly nowMs: number
  readonly maxLen?: number | undefined
}): { readonly record: ZeratulDictationInsertionRecord; readonly undoSlot: ZeratulDictationUndoSlot } | null => {
  const clean = params.dictatedText.trim()
  if (!clean) return null
  const fallbackStart =
    typeof params.rawSelectionStart === "number"
      ? params.rawSelectionStart
      : params.beforeValue.length
  const fallbackEnd =
    typeof params.rawSelectionEnd === "number" ? params.rawSelectionEnd : fallbackStart
  const selStart = Math.max(0, Math.min(params.beforeValue.length, fallbackStart))
  const selEnd = Math.max(selStart, Math.min(params.beforeValue.length, fallbackEnd))
  const insertedText = computeZeratulSmartDictationPiece(
    params.beforeValue,
    selStart,
    selEnd,
    clean
  )
  if (!insertedText) return null
  const applied = applyZeratulDictationRange({
    draft: params.beforeValue,
    rangeStart: selStart,
    rangeEnd: selEnd,
    insertText: insertedText,
    nowMs: params.nowMs,
    maxLen: params.maxLen ?? Number.MAX_SAFE_INTEGER
  })
  if (!applied) return null
  return {
    record: {
      beforeValue: params.beforeValue,
      prevSelectionStart: selStart,
      prevSelectionEnd: selEnd,
      insertStart: selStart,
      insertEnd: applied.undo.cursorAfter,
      insertedText,
      afterValue: applied.nextDraft,
      createdAtMs: params.nowMs,
      expiresAtMs: applied.undo.expiresMs
    },
    undoSlot: applied.undo
  }
}

export const resolveZeratulDictationUndoTarget = (
  record: ZeratulDictationInsertionRecord,
  currentValue?: string,
  nowMs?: number
): { readonly restoredValue: string; readonly selectionStart: number; readonly selectionEnd: number } | null => {
  const ts = nowMs ?? record.createdAtMs
  const slot: ZeratulDictationUndoSlot = {
    active: true,
    previousDraft: record.beforeValue,
    cursorAfter: record.insertEnd,
    expiresMs: record.expiresAtMs
  }
  if (ts > slot.expiresMs) {
    return null
  }
  const restoredValue = undoZeratulDictation(currentValue ?? record.afterValue, slot, ts)
  return {
    restoredValue,
    selectionStart: record.prevSelectionStart,
    selectionEnd: record.prevSelectionEnd
  }
}

export const encodeZeratulSlabHeader = (params: {
  readonly viewportW: number
  readonly viewportH: number
  readonly composerY: number
  readonly composerH: number
  readonly instanceCount: number
  readonly glyphCount: number
  readonly a11yCount: number
  readonly hasInputAirlock: boolean
  readonly isStatic: boolean
  readonly frameSeq: number
}): Uint8Array => {
  const buf = new Uint8Array(ZERATUL_SLAB_HEADER_BYTES)
  const dv = new DataView(buf.buffer, buf.byteOffset, ZERATUL_SLAB_HEADER_BYTES)
  const dirtyFlags = params.isStatic
    ? ZERATUL_DIRTY_STATIC_PAUSE_ELIGIBLE
    : ZERATUL_DIRTY_NEEDS_REDRAW
  dv.setUint32(0, ZERATUL_SLAB_MAGIC, true)
  dv.setUint32(4, ZERATUL_SLAB_VERSION, true)
  dv.setUint32(8, params.instanceCount >>> 0, true)
  dv.setUint32(12, params.glyphCount >>> 0, true)
  dv.setUint32(16, params.a11yCount >>> 0, true)
  dv.setUint32(20, params.hasInputAirlock ? 1 : 0, true)
  dv.setUint32(24, (dirtyFlags & 3) >>> 0, true)
  dv.setUint32(28, params.frameSeq >>> 0, true)
  if (params.hasInputAirlock) {
    dv.setFloat32(32, sanitizeSlabF32(16), true)
    dv.setFloat32(36, sanitizeSlabF32(params.composerY), true)
    dv.setFloat32(40, sanitizeSlabF32(Math.max(48, params.viewportW - 88)), true)
    dv.setFloat32(44, sanitizeSlabF32(Math.max(44, params.composerH)), true)
    dv.setFloat32(48, sanitizeSlabF32(20), true)
    dv.setFloat32(52, sanitizeSlabF32(15), true)
    dv.setUint32(56, (ZERATUL_AIRLOCK_VISIBLE | ZERATUL_AIRLOCK_MULTILINE) >>> 0, true)
    dv.setUint32(60, 1, true)
  }
  return buf
}
