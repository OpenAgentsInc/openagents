// Firm reason: 6 (Desktop bridge exposing hash-chained VerifiedMemory for Local-track Memory UI & secret-scanned Pro promotion #14461 Wave T3).
import {
  detectSecretInMemoryText,
  VerifiedMemoryLedger,
  type MemoryMutationReceipt,
  type MemoryReviseReason,
  type MemoryScope,
  type VerifiedMemoryFact
} from "@openagentsinc/agent"

export interface LocalMemoryBridge {
  readonly logPath: string
  readonly listFacts: (opts?: {
    readonly scope?: MemoryScope | undefined
    readonly projectRoot?: string | undefined
  }) => ReadonlyArray<VerifiedMemoryFact>
  readonly searchFacts: (query: string) => ReadonlyArray<VerifiedMemoryFact>
  readonly remember: (input: {
    readonly key: string
    readonly value: string
    readonly scope?: MemoryScope | undefined
    readonly projectRoot?: string | undefined
    readonly sessionId?: string | undefined
  }) => MemoryMutationReceipt
  readonly revise: (input: {
    readonly key: string
    readonly value: string
    readonly scope?: MemoryScope | undefined
    readonly reason?: MemoryReviseReason | undefined
    readonly projectRoot?: string | undefined
  }) => MemoryMutationReceipt
  readonly forget: (input: {
    readonly key: string
    readonly scope?: MemoryScope | undefined
    readonly projectRoot?: string | undefined
  }) => MemoryMutationReceipt
  readonly exportPromotableFacts: (keys: ReadonlyArray<string>) => {
    readonly clean: ReadonlyArray<VerifiedMemoryFact>
    readonly blocked: ReadonlyArray<{ readonly key: string; readonly reason: string }>
  }
}

export interface LocalMemoryBridgeOptions {
  readonly localEncryptionKey?: Uint8Array | undefined
}

export function createLocalMemoryBridge(
  logPath?: string,
  opts?: LocalMemoryBridgeOptions | undefined
): LocalMemoryBridge {
  const store = new VerifiedMemoryLedger(logPath, {
    ...(opts?.localEncryptionKey !== undefined
      ? { localEncryptionKey: opts.localEncryptionKey }
      : {})
  })

  const readActiveFacts = (opts?: {
    readonly scope?: MemoryScope | undefined
    readonly projectRoot?: string | undefined
  }): ReadonlyArray<VerifiedMemoryFact> => {
    const listed = store.listActiveFacts({ projectRoot: opts?.projectRoot })
    if (!listed.ok) return []
    const all = listed.facts
    if (!opts?.scope) return all
    return all.filter((f) => f.scope === opts.scope)
  }

  return {
    logPath: store.logPath,

    listFacts: (opts) => readActiveFacts(opts),

    searchFacts: (query) => {
      const q = query.trim().toLowerCase()
      if (!q) return readActiveFacts()
      return readActiveFacts().filter(
        (f) => f.key.toLowerCase().includes(q) || f.value.toLowerCase().includes(q)
      )
    },

    remember: (input) =>
      store.remember({
        key: input.key,
        value: input.value,
        scope: input.scope ?? "user",
        ...(input.projectRoot ? { projectRoot: input.projectRoot } : {}),
        ...(input.sessionId ? { sessionId: input.sessionId } : {})
      }),

    revise: (input) =>
      store.revise({
        key: input.key,
        value: input.value,
        scope: input.scope ?? "user",
        reason: input.reason ?? "update",
        ...(input.projectRoot ? { projectRoot: input.projectRoot } : {})
      }),

    forget: (input) =>
      store.forget({
        key: input.key,
        scope: input.scope ?? "user",
        ...(input.projectRoot ? { projectRoot: input.projectRoot } : {})
      }),

    exportPromotableFacts: (keys) => {
      const wanted = new Set(keys.map((k) => k.trim()).filter(Boolean))
      const all = readActiveFacts()
      const clean: Array<VerifiedMemoryFact> = []
      const blocked: Array<{ readonly key: string; readonly reason: string }> = []
      for (const fact of all) {
        if (wanted.size > 0 && !wanted.has(fact.key)) continue
        const secretHit =
          detectSecretInMemoryText(fact.key) ?? detectSecretInMemoryText(fact.value)
        if (secretHit) {
          blocked.push({ key: fact.key, reason: `secret_detected:${secretHit}` })
        } else {
          clean.push(fact)
        }
      }
      return { clean, blocked }
    }
  }
}
