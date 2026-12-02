// Firm reason: 5 (Paper-Lab eval fixture: multi-module re-exported contract probe)
export interface FlushSummary {
  readonly sentEvents: number
  readonly droppedEvents: number
}

export interface TelemetrySink {
  flush(reason: string): FlushSummary
}
