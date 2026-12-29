/** Layer 0 — Bounded External Working Memory (no append-only ChatML transcript; hard <= 4,096-token ceiling). */
export const HARD_MAX_CONTEXT_TOKENS = 4096 as const
export const FILE_SLOTS_MAX = 4 as const
export const EVIDENCE_RING_MAX = 8 as const
export const EVIDENCE_ITEM_MAX_BYTES = 1024 as const
const FILE_SLOT_MAX_CHARS = 3600

export interface FileSlot { readonly path: string; readonly range: string; readonly excerpt: string; readonly round: number }
export interface EvidenceEntry { readonly round: number; readonly tool: string; readonly summary: string; readonly ok: boolean; readonly compacted: boolean }
export interface VerificationRecord { readonly command: string; readonly exitCode: number; readonly output: string }

export interface TurnMemo { readonly user: string; readonly assistant: string }
export interface WorkingMemory {
  readonly goal: string; readonly cwd: string; readonly round: number; readonly editEpoch: number
  readonly consecReadOnly: number; readonly consecToolErrors: number; readonly lastToolOk: boolean
  readonly recentTurns: ReadonlyArray<TurnMemo>
  readonly selectedFiles: ReadonlyArray<string>; readonly fileSlots: ReadonlyArray<FileSlot>
  readonly evidenceRing: ReadonlyArray<EvidenceEntry>; readonly recentCalls: ReadonlyArray<string>
  readonly editedFiles: ReadonlyArray<string>; readonly lastVerification?: VerificationRecord | undefined
  readonly verifyDirective?: string | undefined
}

export const estimateTokens = (text: string): number => Math.ceil(Buffer.byteLength(text, "utf8") / 4)

export function truncateUtf8Bytes(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text
  const suffix = "…[trunc]"
  const budget = Math.max(8, maxBytes - Buffer.byteLength(suffix, "utf8"))
  let out = text.slice(0, budget)
  while (out.length > 0 && Buffer.byteLength(out, "utf8") > budget) {
    out = out.slice(0, out.length - Math.max(1, Math.floor((Buffer.byteLength(out, "utf8") - budget) / 2)))
  }
  return out + suffix
}

export const createWorkingMemory = (goal: string, cwd: string, recentTurns: ReadonlyArray<TurnMemo> = []): WorkingMemory => ({
  goal: goal.trim(), cwd, round: 0, editEpoch: 0, consecReadOnly: 0, consecToolErrors: 0,
  lastToolOk: true, recentTurns: recentTurns.slice(-3), selectedFiles: [], fileSlots: [], evidenceRing: [], recentCalls: [], editedFiles: []
})

export const setSelectedFiles = (wm: WorkingMemory, files: ReadonlyArray<string>): WorkingMemory => ({ ...wm, selectedFiles: files.slice(0, 8) })

export function upsertFileSlot(wm: WorkingMemory, slot: Omit<FileSlot, "round">): WorkingMemory {
  const bounded: FileSlot = { path: slot.path, range: slot.range, excerpt: truncateUtf8Bytes(slot.excerpt, FILE_SLOT_MAX_CHARS), round: wm.round }
  const isWhole = slot.range === "edited" || slot.range === "written"
  const kept = wm.fileSlots.filter((s) => (isWhole ? s.path !== slot.path : !(s.path === slot.path && s.range === slot.range)))
  return { ...wm, fileSlots: [...kept, bounded].slice(-FILE_SLOTS_MAX) }
}

export function pushEvidence(wm: WorkingMemory, entry: Omit<EvidenceEntry, "round"> & { readonly signature?: string | undefined }): WorkingMemory {
  const bounded: EvidenceEntry = { round: wm.round, tool: entry.tool, summary: truncateUtf8Bytes(entry.summary.trim(), EVIDENCE_ITEM_MAX_BYTES), ok: entry.ok, compacted: entry.compacted }
  return {
    ...wm,
    evidenceRing: [...wm.evidenceRing, bounded].slice(-EVIDENCE_RING_MAX),
    recentCalls: entry.signature ? [...wm.recentCalls, entry.signature].slice(-24) : wm.recentCalls
  }
}

function renderParts(wm: WorkingMemory, slots: ReadonlyArray<FileSlot>, evidence: ReadonlyArray<EvidenceEntry>, slotBudget: number): { readonly prefix: string; readonly suffix: string; readonly text: string } {
  const pre = [`Goal: ${truncateUtf8Bytes(wm.goal, 1000)}`, `Cwd: ${wm.cwd}`]
  if (wm.recentTurns.length > 0) pre.push("RecentTurns:\n" + wm.recentTurns.map((t) => `User: ${truncateUtf8Bytes(t.user, 200)}\nAssistant: ${truncateUtf8Bytes(t.assistant, 240)}`).join("\n"))
  if (wm.selectedFiles.length > 0) pre.push(`S1SelectedFiles: ${wm.selectedFiles.join(", ")}`)
  if (slots.length > 0) pre.push("FileSlots:\n" + slots.map((s) => `--- ${s.path} (${s.range}) ---\n${truncateUtf8Bytes(s.excerpt, slotBudget)}`).join("\n"))
  const suf: Array<string> = []
  if (evidence.length > 0) suf.push("EvidenceRing:\n" + evidence.map((e) => `[R${e.round} ${e.tool} ${e.ok ? "ok" : "err"}${e.compacted ? " compacted" : ""}] ${e.summary}`).join("\n"))
  if (wm.recentCalls.length > 0) suf.push("AlreadyExecuted:\n" + wm.recentCalls.slice(-10).map((s) => `- ${s}`).join("\n"))
  if (wm.editedFiles.length > 0) suf.push(`EditedFiles: ${wm.editedFiles.join(", ")}`)
  if (wm.verifyDirective) suf.push(`VerifyDirective: ${truncateUtf8Bytes(wm.verifyDirective, 280)}`)
  suf.push(`State: round=${wm.round} editEpoch=${wm.editEpoch} consecReadOnly=${wm.consecReadOnly} consecToolErrors=${wm.consecToolErrors} lastToolOk=${wm.lastToolOk}`)
  const prefix = pre.join("\n\n"), suffix = suf.join("\n\n")
  return { prefix, suffix, text: `${prefix}\n\n${suffix}` }
}

export function compileMicroContext(wm: WorkingMemory): { readonly text: string; readonly tokens: number; readonly staticPrefix: string; readonly volatileSuffix: string } {
  let slots = [...wm.fileSlots], evidence = [...wm.evidenceRing], slotBudget = FILE_SLOT_MAX_CHARS
  let r = renderParts(wm, slots, evidence, slotBudget), tokens = estimateTokens(r.text)
  while (tokens > HARD_MAX_CONTEXT_TOKENS && slotBudget > 400) { slotBudget = Math.floor(slotBudget * 0.65); r = renderParts(wm, slots, evidence, slotBudget); tokens = estimateTokens(r.text) }
  while (tokens > HARD_MAX_CONTEXT_TOKENS && evidence.length > 1) { evidence = evidence.slice(1); r = renderParts(wm, slots, evidence, slotBudget); tokens = estimateTokens(r.text) }
  while (tokens > HARD_MAX_CONTEXT_TOKENS && slots.length > 1) { slots = slots.slice(1); r = renderParts(wm, slots, evidence, slotBudget); tokens = estimateTokens(r.text) }
  if (tokens > HARD_MAX_CONTEXT_TOKENS) { const text = truncateUtf8Bytes(r.text, HARD_MAX_CONTEXT_TOKENS * 4 - 32); return { text, tokens: estimateTokens(text), staticPrefix: "", volatileSuffix: text } }
  return { text: r.text, tokens, staticPrefix: r.prefix, volatileSuffix: r.suffix }
}

export function summarizeForActionGate(wm: WorkingMemory): string {
  const files = wm.fileSlots.map((s) => s.path).join(",")
  const lastEv = wm.evidenceRing
    .slice(-2)
    .map((e) => `${e.tool}:${e.ok ? "ok" : "err"}:${e.summary.replace(/\s+/g, " ").slice(0, 80)}`)
    .join(" | ")
  const mem = files || lastEv ? `files=[${files || "none"}] edited=${wm.editedFiles.length} last=[${lastEv || "none"}]` : "none"
  const state = `round=${Math.max(0, wm.round - 1)} editEpoch=${wm.editEpoch} consecReadOnly=${wm.consecReadOnly} failedVerify=${wm.verifyDirective ? 1 : 0}`
  return `[GoalSpec] ${wm.goal.replace(/\s+/g, " ").slice(0, 260)}\n[RoundState] ${state}\n[WorkingMemory] ${mem}`.slice(0, 768)
}

export function formatVerifyEnvelope(wm: WorkingMemory, assistantText: string): string {
  const lastEv = wm.evidenceRing[wm.evidenceRing.length - 1]
  const lastCheck = wm.lastVerification
    ? `Last check: ${wm.lastVerification.command} (exit ${wm.lastVerification.exitCode})\nLast stdout: ${truncateUtf8Bytes(wm.lastVerification.output, 480)}`
    : lastEv
      ? `Last check: ${lastEv.tool} (ok=${lastEv.ok})`
      : "Last check: none"
  return [
    `Goal: ${truncateUtf8Bytes(wm.goal, 500)}`,
    `Edits: ${wm.editEpoch}${wm.editedFiles.length > 0 ? ` (${wm.editedFiles.join(", ")})` : ""}`,
    lastCheck,
    `Assistant reply: ${truncateUtf8Bytes(assistantText, 800)}`
  ].join("\n")
}
