// Firm reason: 5 (Paper-Lab eval fixture: multi-module re-exported contract probe)
import type { FlushSummary, TelemetrySink } from "../index.ts"

export class MemoryTelemetrySink implements TelemetrySink {
  private readonly buffer: Array<string> = []

  record(ev: string): void {
    this.buffer.push(ev)
  }

  flush(_reason: string): FlushSummary {
    const sentEvents = this.buffer.length
    this.buffer.length = 0
    return { sentEvents, droppedEvents: 0 }
  }
}

export function drainWithAudit(sink: TelemetrySink, reason: string): string {
  const res = sink.flush(reason)
  return `sent=${res.sentEvents},dropped=${res.droppedEvents}`
}
