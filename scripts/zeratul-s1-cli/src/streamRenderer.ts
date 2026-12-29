/** Pure linear stdout streaming renderer — Coalesce / Darklit v2 ANSI grammar + `--json` NDJSON. */
export interface WritableOut { write(chunk: string): boolean }

const RST = "\x1b[0m"
const CYAN = "\x1b[38;2;107;195;216m"
const EMERALD = "\x1b[38;2;74;222;128m"
const AMBER = "\x1b[38;2;245;194;131m"
const CORAL = "\x1b[38;2;240;100;88m"
const MUTED = "\x1b[38;2;120;120;126m"
const PRIMARY = "\x1b[38;2;245;245;247m"
const fmtB = (n: number): string => `${n.toLocaleString("en-US")}B`

export class StreamRenderer {
  readonly json: boolean
  readonly trace: boolean
  private readonly color: boolean
  private readonly out: WritableOut
  private streamed = false

  constructor(opts: { readonly json: boolean; readonly trace: boolean; readonly color?: boolean | undefined; readonly stdout?: WritableOut | undefined }) {
    this.json = opts.json
    this.trace = opts.trace
    this.out = opts.stdout ?? process.stdout
    this.color = opts.color ?? (Boolean(process.stdout.isTTY) && !process.env.NO_COLOR && !opts.json)
  }

  private p = (c: string, s: string): string => (this.color ? `${c}${s}${RST}` : s)
  private emit = (ev: Record<string, unknown>): void => { this.out.write(`${JSON.stringify(ev)}\n`) }
  private ln = (c: string, g: "○" | "●", s: string): void => { this.out.write(`${this.p(c, g)} ${s}\n`) }

  banner(info: { readonly zealotText: string; readonly dragoonText: string; readonly fillerText: string; readonly s1Only: boolean }): void {
    if (this.json) return
    const mode = info.s1Only ? "System-One-Only (--s1-only)" : "System-One-Only Coding Loop"
    this.ln(CYAN, "○", `${this.p(PRIMARY, "z1")} ${this.p(MUTED, `· ${mode} · ${info.zealotText} · ${info.dragoonText} · ${info.fillerText} ($0.00)`)}`)
  }
  warning(message: string): void { if (this.json) return this.emit({ type: "warning", message }); this.ln(AMBER, "○", this.p(AMBER, `warn  ${message}`)) }
  s1Select(round: number, latencyMs: number, top: ReadonlyArray<string>): void {
    if (this.json) return this.emit({ type: "round_s1_select", round, latencyMs: Number(latencyMs.toFixed(2)), top })
    this.ln(CYAN, "○", `${this.p(CYAN, `R${round}  S1 select `)} ${this.p(MUTED, `${latencyMs.toFixed(1)}ms · top=[${top.slice(0, 4).join(", ")}]`)}`)
  }
  s1Action(round: number, latencyMs: number, zoneLabel: string, detail: string, isAbstain: boolean, raw?: ReadonlyArray<{ readonly action: string; readonly score: number }>): void {
    if (this.json) return this.emit({ type: "round_s1_action", round, latencyMs: Number(latencyMs.toFixed(2)), zone: zoneLabel, detail, ...(this.trace && raw ? { scores: raw } : {}) })
    const c = isAbstain ? AMBER : CYAN
    const tr = this.trace && raw ? ` · [${raw.slice(0, 4).map((s) => `${s.action}=${s.score.toFixed(3)}`).join(" ")}]` : ""
    this.ln(c, "○", `${this.p(c, `R${round}  S1 action `)} ${this.p(MUTED, `${latencyMs.toFixed(1)}ms · `)}${this.p(PRIMARY, zoneLabel)} ${this.p(MUTED, detail + tr)}`)
  }
  toolExec(round: number, tool: string, latencyMs: number, detail: string, ok: boolean, compact?: { readonly rawBytes: number; readonly compactedBytes: number; readonly latencyMs: number; readonly usedDragoon: boolean }): void {
    if (this.json) {
      this.emit({ type: "tool_exec", round, tool, latencyMs: Number(latencyMs.toFixed(2)), detail, ok })
      if (compact) this.emit({ type: "dragoon_compact", round, tool, rawBytes: compact.rawBytes, compactedBytes: compact.compactedBytes, latencyMs: Number(compact.latencyMs.toFixed(2)), usedDragoon: compact.usedDragoon })
      return
    }
    const tail = compact ? ` · ${fmtB(compact.rawBytes)} -> ${compact.usedDragoon ? "Dragoon-Compact" : "Trunc"} ${compact.latencyMs.toFixed(0)}ms -> ${fmtB(compact.compactedBytes)}` : ""
    this.ln(ok ? EMERALD : CORAL, "○", `${this.p(PRIMARY, `R${round}  tool ${tool.padEnd(5)}`)} ${this.p(MUTED, `${latencyMs.toFixed(1)}ms · ${detail}${tail}`)}`)
  }
  streamStart(round: number, ttftMs: number, wmTokens: number): void {
    this.streamed = true
    if (!this.json) this.ln(EMERALD, "●", `${this.p(PRIMARY, `R${round}  stream    `)} ${this.p(MUTED, `${ttftMs.toFixed(0)}ms TTFT · wm=${wmTokens} tok · $0.00`)}`)
  }
  delta(round: number, text: string): void { if (this.json) return this.emit({ type: "delta", round, text }); this.out.write(text) }
  endStream(): void { if (!this.json && this.streamed) { this.out.write("\n"); this.streamed = false } }

  s1Verify(info: {
    readonly round: number; readonly latencyMs: number; readonly label: string; readonly allowStop: boolean
    readonly totalSec: number; readonly s1TotalMs: number; readonly dragoonTotalMs: number; readonly tokPerSec?: number | undefined
  }): void {
    const verdict = info.allowStop ? "ALLOW_STOP" : "REJECT_PREMATURE"
    if (this.json) return this.emit({ type: "round_s1_verify", round: info.round, latencyMs: Number(info.latencyMs.toFixed(2)), label: info.label, verdict })
    const c = info.allowStop ? EMERALD : AMBER
    const tps = info.tokPerSec && info.tokPerSec > 0 ? ` · ${info.tokPerSec.toFixed(0)} tok/s` : ""
    this.ln(c, "○", `${this.p(c, `R${info.round}  S1 verify `)} ${this.p(MUTED, `${info.latencyMs.toFixed(1)}ms · `)}${this.p(PRIMARY, verdict)}${this.p(MUTED, `${tps} · total ${info.totalSec.toFixed(2)}s · S1 ${info.s1TotalMs.toFixed(1)}ms · Dragoon ${info.dragoonTotalMs.toFixed(0)}ms · $0.00`)}`)
  }

  done(receipt: { readonly ok: boolean; readonly rounds: number; readonly totalMs: number; readonly s1Ms: number; readonly s1PrefetchMs?: number; readonly dragoonMs: number; readonly fillerCalls: number; readonly wmTokens: number; readonly kvCacheHitPct?: number; readonly duplicateAttempts?: number; readonly prefetchedFiles?: ReadonlyArray<string>; readonly answer: string }): void {
    if (this.json) this.emit({ type: "done", ...receipt, costUsd: 0 })
  }
}
