// ============================================================================
// 11. Delayed Coalesced Long-Reasoning Reminder
// ============================================================================

export interface LongReasoningReminderState {
  readonly remainingDelayCalls: number
  readonly peakReasoningTokens: number
}

export interface LongReasoningReminderConfig {
  readonly enabled: boolean
  readonly thresholdTokens: number
  readonly delayCalls: number
}

export interface LongReasoningReminderStep {
  readonly nextState: LongReasoningReminderState | null
  readonly scheduled: boolean
  readonly coalesced: boolean
  readonly emitNow: boolean
}

export const advanceLongReasoningReminder = (
  pending: LongReasoningReminderState | null,
  reasoningTokens: number | undefined,
  config: LongReasoningReminderConfig
): LongReasoningReminderStep => {
  if (!config.enabled || config.thresholdTokens <= 0) {
    return { nextState: null, scheduled: false, coalesced: false, emitNow: false }
  }
  const hasMeasurement =
    typeof reasoningTokens === "number" && Number.isFinite(reasoningTokens) && reasoningTokens >= 0
  const crossedThreshold = hasMeasurement && reasoningTokens >= config.thresholdTokens

  if (pending !== null) {
    const nextDelay = Math.max(0, pending.remainingDelayCalls - 1)
    const peak = Math.max(pending.peakReasoningTokens, hasMeasurement ? reasoningTokens : 0)
    if (nextDelay === 0) {
      return {
        nextState: null,
        scheduled: false,
        coalesced: crossedThreshold,
        emitNow: true
      }
    }
    return {
      nextState: {
        remainingDelayCalls: nextDelay,
        peakReasoningTokens: peak
      },
      scheduled: false,
      coalesced: crossedThreshold,
      emitNow: false
    }
  }

  if (!crossedThreshold) {
    return { nextState: null, scheduled: false, coalesced: false, emitNow: false }
  }

  const delay = Math.max(0, Math.floor(config.delayCalls))
  if (delay === 0) {
    return { nextState: null, scheduled: true, coalesced: false, emitNow: true }
  }
  return {
    nextState: {
      remainingDelayCalls: delay,
      peakReasoningTokens: reasoningTokens
    },
    scheduled: true,
    coalesced: false,
    emitNow: false
  }
}

export const formatLongReasoningReminderBlock = (): string =>
  [
    "<system-reminder>",
    "<reasoning_budget_reminder>",
    "Recent steps consumed an unusually large thinking budget. Keep internal reasoning concise and execute the next concrete edit, command, or final answer directly without re-deriving settled facts.",
    "</reasoning_budget_reminder>",
    "</system-reminder>"
  ].join("\n")

// ============================================================================
// 12. In-Stream Single-Message Periodic Loop Detector & SSE Guard
// ============================================================================

const STREAM_BOX_DRAWING_CHARS = new Set([
  "\u2500",
  "\u2501",
  "\u2550",
  "-",
  "_",
  "=",
  "\u2502",
  "\u2503",
  "\u2551",
  "|",
  "\u250C",
  "\u2510",
  "\u2514",
  "\u2518",
  "\u2554",
  "\u2557",
  "\u255A",
  "\u255D",
  "\u251C",
  "\u2524",
  "\u252C",
  "\u2534",
  "\u253C",
  "+"
])

export interface SingleMessageLoopDetectorOptions {
  readonly maxCheckTimeMs?: number | undefined
  readonly singleLineMinRepetitions?: number | undefined
  readonly singleLineMinPTimesK?: number | undefined
  readonly singleLineMaxPeriod?: number | undefined
  readonly singleLineMinPeriod?: number | undefined
  readonly multiLineMinRepetitions?: number | undefined
  readonly multiLineMinTotalChars?: number | undefined
  readonly maxLineLength?: number | undefined
}

const isBoxBorderLine = (line: string): boolean => {
  let nonWs = 0
  let boxCount = 0
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!
    if (ch === " " || ch === "\t" || ch === "\r") continue
    nonWs += 1
    if (STREAM_BOX_DRAWING_CHARS.has(ch)) boxCount += 1
  }
  return nonWs > 0 && boxCount / nonWs >= 0.8
}

const isBinaryBitOnlyLine = (line: string): boolean => {
  let hasBit = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!
    if (ch === "0" || ch === "1") {
      hasBit = true
      continue
    }
    if (ch === " " || ch === "\t" || ch === "_" || ch === ":" || ch === "|" || ch === "." || ch === "-") {
      continue
    }
    return false
  }
  return hasBit
}

export class SingleMessageLoopDetector {
  private readonly maxCheckTimeMs: number
  private readonly singleLineMinReps: number
  private readonly singleLineMinPTimesK: number
  private readonly singleLineMaxPeriod: number
  private readonly singleLineMinPeriod: number
  private readonly multiLineMinReps: number
  private readonly multiLineMinTotalChars: number
  private readonly maxLineLength: number

  private currentLine = ""
  private insideCodeFence = false
  private readonly recentLines: Array<string> = []
  private readonly maxRecentLines: number
  private readonly singlePeriodRuns: Array<number>
  private readonly multiLinePeriodRuns: Array<number>
  private detectedReason: string | null = null
  private timedOutCheck = false

  constructor(opts?: SingleMessageLoopDetectorOptions) {
    this.maxCheckTimeMs = opts?.maxCheckTimeMs ?? 8
    this.singleLineMinReps = Math.max(6, opts?.singleLineMinRepetitions ?? 12)
    this.singleLineMinPTimesK = Math.max(96, opts?.singleLineMinPTimesK ?? 220)
    this.singleLineMaxPeriod = Math.max(8, opts?.singleLineMaxPeriod ?? 64)
    this.singleLineMinPeriod = Math.max(1, opts?.singleLineMinPeriod ?? 1)
    this.multiLineMinReps = Math.max(4, opts?.multiLineMinRepetitions ?? 6)
    this.multiLineMinTotalChars = Math.max(180, opts?.multiLineMinTotalChars ?? 360)
    this.maxLineLength = Math.max(256, opts?.maxLineLength ?? 4096)
    this.maxRecentLines = 32 * this.multiLineMinReps
    this.singlePeriodRuns = new Array<number>(this.singleLineMaxPeriod + 1).fill(0)
    this.multiLinePeriodRuns = new Array<number>(25).fill(0)
  }

  loopDetected(): boolean {
    return this.detectedReason !== null
  }

  detectionReason(): string | null {
    return this.detectedReason
  }

  timedOut(): boolean {
    return this.timedOutCheck
  }

  private resetSingleLineRuns(): void {
    this.singlePeriodRuns.fill(0)
  }

  private checkCharInCurrentLine(ch: string): void {
    if (this.currentLine.length > this.maxLineLength) {
      this.currentLine = this.currentLine.slice(-Math.floor(this.maxLineLength / 2))
      this.resetSingleLineRuns()
    }
    this.currentLine += ch
    const len = this.currentLine.length
    if (len < 16) return

    const maxP = Math.min(this.singleLineMaxPeriod, Math.floor(len / 2))
    for (let p = this.singleLineMinPeriod; p <= maxP; p++) {
      if (this.currentLine[len - 1] === this.currentLine[len - 1 - p]) {
        const run = (this.singlePeriodRuns[p] ?? 0) + 1
        this.singlePeriodRuns[p] = run
        const totalMatched = run + p
        const reps = Math.floor(totalMatched / p)
        if (reps >= this.singleLineMinReps && totalMatched >= this.singleLineMinPTimesK) {
          const unit = this.currentLine.slice(len - p)
          // Exempt pure whitespace, box-drawing rules, or short binary-bit strings
          if (unit.trim().length === 0 || isBoxBorderLine(unit)) continue
          if (isBinaryBitOnlyLine(unit) && totalMatched < 512) continue
          const minRepsEffective = this.insideCodeFence ? this.singleLineMinReps + 6 : this.singleLineMinReps
          if (reps >= minRepsEffective) {
            this.detectedReason = `single_line_periodic(period=${p},reps=${reps})`
            return
          }
        }
      } else {
        this.singlePeriodRuns[p] = 0
      }
    }
  }

  private commitCompletedLine(rawLine: string): void {
    const trimmed = rawLine.trim()
    if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) {
      this.insideCodeFence = !this.insideCodeFence
      return
    }
    if (trimmed.length === 0 || isBoxBorderLine(trimmed)) {
      return
    }
    if (isBinaryBitOnlyLine(trimmed) && trimmed.length < 64) {
      return
    }

    this.recentLines.push(trimmed)
    if (this.recentLines.length > this.maxRecentLines) {
      this.recentLines.shift()
    }

    const n = this.recentLines.length
    const maxLinePeriod = Math.min(24, Math.floor(n / 2))
    const requiredReps = this.insideCodeFence ? this.multiLineMinReps + 4 : this.multiLineMinReps
    for (let p = 1; p <= maxLinePeriod; p++) {
      if (this.recentLines[n - 1] === this.recentLines[n - 1 - p]) {
        const run = (this.multiLinePeriodRuns[p] ?? 0) + 1
        this.multiLinePeriodRuns[p] = run
        const totalLines = run + p
        const reps = Math.floor(totalLines / p)
        if (reps >= requiredReps) {
          let blockChars = 0
          for (let k = n - p; k < n; k++) {
            blockChars += this.recentLines[k]!.length
          }
          const totalRepeatedChars = blockChars * reps
          if (totalRepeatedChars >= this.multiLineMinTotalChars) {
            this.detectedReason = `multi_line_periodic(lines=${p},reps=${reps},chars=${totalRepeatedChars})`
            return
          }
        }
      } else {
        this.multiLinePeriodRuns[p] = 0
      }
    }
  }

  addText(newText: string): boolean {
    if (this.detectedReason !== null || this.timedOutCheck || newText.length === 0) {
      return this.detectedReason !== null
    }
    const deadline = performance.now() + this.maxCheckTimeMs
    for (let i = 0; i < newText.length; i++) {
      if ((i & 255) === 255 && performance.now() > deadline) {
        this.timedOutCheck = true
        return false
      }
      const ch = newText[i]!
      if (ch === "\n") {
        this.commitCompletedLine(this.currentLine)
        this.currentLine = ""
        this.resetSingleLineRuns()
        if (this.detectedReason !== null) return true
      } else if (ch !== "\r") {
        this.checkCharInCurrentLine(ch)
        if (this.detectedReason !== null) return true
      }
    }
    return false
  }
}

export const createStreamLoopGuardTransformStream = (opts?: {
  readonly detectorOptions?: SingleMessageLoopDetectorOptions | undefined
  readonly onLoopAborted?: ((info: { readonly reason: string; readonly channel: "text" | "tool_json" }) => void) | undefined
  readonly onPhaseChange?:
    | ((phase: "thinking" | "tool_call" | "streaming") => void)
    | undefined
}): TransformStream<Uint8Array, Uint8Array> => {
  const textDetector = new SingleMessageLoopDetector(opts?.detectorOptions)
  const toolJsonDetector = new SingleMessageLoopDetector({
    ...opts?.detectorOptions,
    // Exempt single-character/short-padding literals (`"x".repeat(9000)`) inside valid `write`/`edit` payloads
    singleLineMinPeriod: opts?.detectorOptions?.singleLineMinPeriod ?? 4,
    singleLineMinPTimesK: opts?.detectorOptions?.singleLineMinPTimesK ?? 480
  })
  const decoder = new TextDecoder("utf-8")
  const encoder = new TextEncoder()
  let lineBuf = ""
  let aborted = false
  let textDeltaFrames = 0
  let toolDeltaFrames = 0
  let lastReportedPhase: "thinking" | "tool_call" | "streaming" | null = null

  const notifyPhase = (phase: "thinking" | "tool_call" | "streaming"): void => {
    if (lastReportedPhase === phase) return
    lastReportedPhase = phase
    try {
      opts?.onPhaseChange?.(phase)
    } catch {
      // ignore phase listener errors
    }
  }

  return new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      if (aborted) return
      const decoded = decoder.decode(chunk, { stream: true })
      lineBuf += decoded
      let nl = lineBuf.indexOf("\n")
      while (nl !== -1) {
        const line = lineBuf.slice(0, nl)
        lineBuf = lineBuf.slice(nl + 1)
        const trimmed = line.trim()
        if (trimmed.startsWith("data:")) {
          const payloadStr = trimmed.slice(5).trim()
          if (payloadStr.length > 0 && payloadStr !== "[DONE]") {
            try {
              const parsed = JSON.parse(payloadStr) as Record<string, unknown>
              const choices = Array.isArray(parsed["choices"]) ? parsed["choices"] : []
              const first =
                choices.length > 0 && typeof choices[0] === "object" && choices[0] !== null
                  ? (choices[0] as Record<string, unknown>)
                  : null
              const delta =
                first && typeof first["delta"] === "object" && first["delta"] !== null
                  ? (first["delta"] as Record<string, unknown>)
                  : null
              if (delta) {
                if (typeof delta["reasoning_content"] === "string" && delta["reasoning_content"].length > 0) {
                  notifyPhase("thinking")
                }
                if (typeof delta["content"] === "string" && delta["content"].length > 0) {
                  notifyPhase("streaming")
                  textDeltaFrames += 1
                  textDetector.addText(delta["content"])
                  if (textDeltaFrames >= 5 && textDetector.loopDetected()) {
                    aborted = true
                    const reason = textDetector.detectionReason() ?? "stream_loop"
                    try {
                      opts?.onLoopAborted?.({ reason, channel: "text" })
                    } catch {
                      // ignore telemetry callback errors
                    }
                    const stopFrame =
                      `data: ${JSON.stringify({
                        id: parsed["id"] ?? "loop-guard",
                        object: "chat.completion.chunk",
                        created: parsed["created"] ?? 1,
                        model: parsed["model"] ?? "google/gemini-4-neon",
                        choices: [
                          {
                            index: 0,
                            delta: { content: "\n\n[Stream stopped: repetitive output loop detected.]" },
                            finish_reason: "stop"
                          }
                        ]
                      })}\n\n` + "data: [DONE]\n\n"
                    controller.enqueue(encoder.encode(stopFrame))
                    return
                  }
                }
                if (Array.isArray(delta["tool_calls"]) && delta["tool_calls"].length > 0) {
                  notifyPhase("tool_call")
                  toolDeltaFrames += 1
                  for (const tc of delta["tool_calls"]) {
                    if (typeof tc === "object" && tc !== null) {
                      const fn = (tc as Record<string, unknown>)["function"]
                      if (typeof fn === "object" && fn !== null) {
                        const argChunk = (fn as Record<string, unknown>)["arguments"]
                        if (typeof argChunk === "string" && argChunk.length > 0) {
                          toolJsonDetector.addText(argChunk)
                          if (toolDeltaFrames >= 12 && toolJsonDetector.loopDetected()) {
                            aborted = true
                            const reason = toolJsonDetector.detectionReason() ?? "tool_json_loop"
                            try {
                              opts?.onLoopAborted?.({ reason, channel: "tool_json" })
                            } catch {
                              // ignore telemetry callback errors
                            }
                            controller.enqueue(encoder.encode("data: [DONE]\n\n"))
                            return
                          }
                        }
                      }
                    }
                  }
                }
              }
            } catch {
              // ignore non-JSON frames
            }
          }
        }
        nl = lineBuf.indexOf("\n")
      }
      if (!aborted) {
        controller.enqueue(chunk)
      }
    }
  })
}

