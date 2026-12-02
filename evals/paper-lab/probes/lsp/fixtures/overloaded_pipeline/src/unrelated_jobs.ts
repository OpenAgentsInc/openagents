// Firm reason: 5 (Paper-Lab eval fixture: TypeScript overloaded-symbol refactor probe)
/**
 * Unrelated subsystems that ALSO define `.execute(...)` methods — must NOT be modified!
 */
export class SearchCompactor {
  execute(batchSize: number): number {
    return batchSize * 2
  }
}

export class WebhookDispatcher {
  execute(url: string): string {
    return `POST ${url}`
  }
}

export class AuditPruner {
  execute(daysOld: number): boolean {
    return daysOld > 30
  }
}

export class MetricsFlusher {
  execute(namespace: string): string {
    return `flush:${namespace}`
  }
}
