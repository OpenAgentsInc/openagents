import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Context, Effect, Layer } from "effect"
import type { PayState, WalletRpcReceipt } from "./schema.ts"

export interface PendingSendRecord {
  readonly idempotencyUuid: string
  readonly rawKey: string
  readonly destination: string
  readonly rail: string
  readonly amountSats: number
  readonly feeSats: number
  readonly state: PayState
  readonly createdAtSec: number
  readonly updatedAtSec: number
}

export interface WalletLedgerShape {
  readonly appendReceipt: (receipt: WalletRpcReceipt) => Effect.Effect<void>
  readonly listReceipts: () => Effect.Effect<ReadonlyArray<WalletRpcReceipt>>
  readonly recordPendingSend: (record: PendingSendRecord) => Effect.Effect<void>
  readonly getPendingSend: (
    idempotencyUuid: string
  ) => Effect.Effect<PendingSendRecord | undefined>
  readonly listUnknownSends: () => Effect.Effect<ReadonlyArray<PendingSendRecord>>
  readonly spentInLast24hSats: (nowSec: number) => Effect.Effect<number>
}

export class WalletLedger extends Context.Service<WalletLedger, WalletLedgerShape>()(
  "@openagentsinc/wallet/WalletLedger"
) {}

export const makeInMemoryWalletLedgerLayer = (): Layer.Layer<WalletLedger> =>
  Layer.succeed(WalletLedger, (() => {
    const receipts: Array<WalletRpcReceipt> = []
    const pending = new Map<string, PendingSendRecord>()

    return {
      appendReceipt: (receipt) =>
        Effect.sync(() => {
          receipts.push(receipt)
        }),
      listReceipts: () => Effect.sync(() => [...receipts]),
      recordPendingSend: (record) =>
        Effect.sync(() => {
          pending.set(record.idempotencyUuid, record)
        }),
      getPendingSend: (idempotencyUuid) => Effect.sync(() => pending.get(idempotencyUuid)),
      listUnknownSends: () =>
        Effect.sync(() =>
          Array.from(pending.values()).filter((r) => r.state === "unknown" || r.state === "sending")
        ),
      spentInLast24hSats: (nowSec) =>
        Effect.sync(() => {
          const cutoff = nowSec - 86_400
          let sum = 0
          for (const r of receipts) {
            if (r.timestamp >= cutoff && (r.outcome === "sent" || r.outcome === "pending")) {
              sum += r.amount_sats + r.fee_sats
            }
          }
          return sum
        })
    }
  })())

export interface FileWalletLedgerOptions {
  readonly dir?: string | undefined
}

export function defaultWalletLedgerDir(homeDir = os.homedir()): string {
  return path.join(homeDir, ".openagents", "wallet")
}

/**
 * Append-only JSONL receipt store (`receipts.jsonl`) + durable pending-send
 * state (`pending-sends.json`) so restarts reconcile `Pay.unknown` strictly
 * under the same UUIDv5 idempotency key without double-spending.
 */
export const makeFileWalletLedgerLayer = (
  options?: FileWalletLedgerOptions
): Layer.Layer<WalletLedger> =>
  Layer.succeed(WalletLedger, (() => {
    const dir = options?.dir ?? defaultWalletLedgerDir()
    const receiptsFile = path.join(dir, "receipts.jsonl")
    const pendingFile = path.join(dir, "pending-sends.json")

    const ensureDir = () => {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    }

    const loadPendingMap = (): Map<string, PendingSendRecord> => {
      try {
        if (!fs.existsSync(pendingFile)) return new Map()
        const parsed = JSON.parse(fs.readFileSync(pendingFile, "utf8")) as Record<
          string,
          PendingSendRecord
        >
        return new Map(Object.entries(parsed))
      } catch {
        return new Map()
      }
    }

    const savePendingMap = (map: Map<string, PendingSendRecord>) => {
      ensureDir()
      const obj: Record<string, PendingSendRecord> = {}
      for (const [k, v] of map.entries()) obj[k] = v
      const tmp = `${pendingFile}.${process.pid}.tmp`
      fs.writeFileSync(tmp, `${JSON.stringify(obj, null, 2)}\n`, { mode: 0o600 })
      fs.renameSync(tmp, pendingFile)
    }

    const readReceipts = (): Array<WalletRpcReceipt> => {
      try {
        if (!fs.existsSync(receiptsFile)) return []
        const lines = fs.readFileSync(receiptsFile, "utf8").split("\n").filter(Boolean)
        const out: Array<WalletRpcReceipt> = []
        for (const line of lines) {
          try {
            out.push(JSON.parse(line) as WalletRpcReceipt)
          } catch {
            // ignore torn trailing line
          }
        }
        return out
      } catch {
        return []
      }
    }

    return {
      appendReceipt: (receipt) =>
        Effect.sync(() => {
          ensureDir()
          fs.appendFileSync(receiptsFile, `${JSON.stringify(receipt)}\n`, { mode: 0o600 })
        }),
      listReceipts: () => Effect.sync(() => readReceipts()),
      recordPendingSend: (record) =>
        Effect.sync(() => {
          const map = loadPendingMap()
          map.set(record.idempotencyUuid, record)
          savePendingMap(map)
        }),
      getPendingSend: (idempotencyUuid) => Effect.sync(() => loadPendingMap().get(idempotencyUuid)),
      listUnknownSends: () =>
        Effect.sync(() =>
          Array.from(loadPendingMap().values()).filter(
            (r) => r.state === "unknown" || r.state === "sending"
          )
        ),
      spentInLast24hSats: (nowSec) =>
        Effect.sync(() => {
          const cutoff = nowSec - 86_400
          let sum = 0
          for (const r of readReceipts()) {
            if (r.timestamp >= cutoff && (r.outcome === "sent" || r.outcome === "pending")) {
              sum += r.amount_sats + r.fee_sats
            }
          }
          return sum
        })
    }
  })())
