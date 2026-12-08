import os from "node:os"
import path from "node:path"
import { Context, Effect, FileSystem, Layer, Option, Path, Schema } from "effect"
import { NodePersistenceLayer } from "./persistence.ts"
import { PayState, WalletRpcReceipt, type WalletRpcReceipt as WalletRpcReceiptType } from "./schema.ts"

export const PendingSendRecordSchema = Schema.Struct({
  idempotencyUuid: Schema.String,
  rawKey: Schema.String,
  destination: Schema.String,
  rail: Schema.String,
  amountSats: Schema.Number,
  feeSats: Schema.Number,
  state: PayState,
  createdAtSec: Schema.Number,
  updatedAtSec: Schema.Number
})

export type PendingSendRecord = typeof PendingSendRecordSchema.Type

const PendingSendMapJsonSchema = Schema.fromJsonString(
  Schema.Record(Schema.String, PendingSendRecordSchema)
)
const WalletRpcReceiptJsonSchema = Schema.fromJsonString(WalletRpcReceipt)

export interface WalletLedgerShape {
  readonly appendReceipt: (receipt: WalletRpcReceiptType) => Effect.Effect<void>
  readonly listReceipts: () => Effect.Effect<ReadonlyArray<WalletRpcReceiptType>>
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
  Layer.succeed(
    WalletLedger,
    (() => {
      const receipts: Array<WalletRpcReceiptType> = []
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
            Array.from(pending.values()).filter(
              (r) => r.state === "unknown" || r.state === "sending"
            )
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
    })()
  )

export interface FileWalletLedgerOptions {
  readonly dir?: string | undefined
  readonly persistenceLayer?: Layer.Layer<FileSystem.FileSystem | Path.Path> | undefined
}

export function defaultWalletLedgerDir(homeDir = os.homedir()): string {
  return path.join(homeDir, ".openagents", "wallet")
}

/**
 * Pure Effect `FileSystem` + `Path` append-only JSONL receipt store (`receipts.jsonl`)
 * + durable pending-send state (`pending-sends.json`) so restarts reconcile `Pay.unknown`
 * strictly under the same UUIDv5 idempotency key without double-spending.
 */
export const makeFileWalletLedgerEffectLayer = (
  options?: Pick<FileWalletLedgerOptions, "dir">
): Layer.Layer<WalletLedger, never, FileSystem.FileSystem | Path.Path> =>
  Layer.effect(
    WalletLedger,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const pathService = yield* Path.Path
      const dir = options?.dir ?? defaultWalletLedgerDir()
      const receiptsFile = pathService.join(dir, "receipts.jsonl")
      const pendingFile = pathService.join(dir, "pending-sends.json")

      const ensureDir = fs
        .makeDirectory(dir, { recursive: true, mode: 0o700 })
        .pipe(
          Effect.catch((err) =>
            Effect.logDebug("wallet.ledger.ensureDir failed", err)
          )
        )

      const loadPendingMap: Effect.Effect<Map<string, PendingSendRecord>> = Effect.gen(
        function* () {
          const present = yield* fs
            .exists(pendingFile)
            .pipe(Effect.catch((err) => Effect.logDebug("wallet.ledger.exists failed", err).pipe(Effect.as(false))))
          if (!present) return new Map<string, PendingSendRecord>()
          const raw = yield* fs.readFileString(pendingFile)
          const parsed = yield* Schema.decodeUnknownEffect(PendingSendMapJsonSchema)(raw)
          return new Map(Object.entries(parsed))
        }
      ).pipe(
        Effect.catch((err) =>
          Effect.logDebug("wallet.ledger.loadPendingMap fell back to empty map", err).pipe(
            Effect.as(new Map<string, PendingSendRecord>())
          )
        )
      )

      const savePendingMap = (map: Map<string, PendingSendRecord>): Effect.Effect<void> =>
        Effect.gen(function* () {
          yield* ensureDir
          const obj: Record<string, PendingSendRecord> = {}
          for (const [k, v] of map.entries()) obj[k] = v
          const tmp = `${pendingFile}.${process.pid}.tmp`
          yield* fs.writeFileString(tmp, `${JSON.stringify(obj, null, 2)}\n`, { mode: 0o600 })
          yield* fs.rename(tmp, pendingFile)
        }).pipe(
          Effect.catch((err) => Effect.logWarning("wallet.ledger.savePendingMap failed", err))
        )

      const readReceipts: Effect.Effect<Array<WalletRpcReceiptType>> = Effect.gen(function* () {
        const present = yield* fs
          .exists(receiptsFile)
          .pipe(Effect.catch((err) => Effect.logDebug("wallet.ledger.exists failed", err).pipe(Effect.as(false))))
        if (!present) return []
        const raw = yield* fs.readFileString(receiptsFile)
        const lines = raw.split("\n").filter((line) => line.trim().length > 0)
        const out: Array<WalletRpcReceiptType> = []
        for (const line of lines) {
          const decoded = yield* Schema.decodeUnknownEffect(WalletRpcReceiptJsonSchema)(line).pipe(
            Effect.tapError((err) =>
              Effect.logDebug("wallet.ledger.readReceipts skipped torn receipt line", err)
            ),
            Effect.option
          )
          if (Option.isSome(decoded)) {
            out.push(decoded.value)
          }
        }
        return out
      }).pipe(
        Effect.catch((err) =>
          Effect.logDebug("wallet.ledger.readReceipts fell back to empty list", err).pipe(
            Effect.as<Array<WalletRpcReceiptType>>([])
          )
        )
      )

      return {
        appendReceipt: (receipt) =>
          Effect.gen(function* () {
            yield* ensureDir
            yield* fs.writeFileString(receiptsFile, `${JSON.stringify(receipt)}\n`, {
              flag: "a",
              mode: 0o600
            })
          }).pipe(
            Effect.catch((err) => Effect.logWarning("wallet.ledger.appendReceipt failed", err))
          ),
        listReceipts: () => readReceipts,
        recordPendingSend: (record) =>
          Effect.gen(function* () {
            const map = yield* loadPendingMap
            map.set(record.idempotencyUuid, record)
            yield* savePendingMap(map)
          }),
        getPendingSend: (idempotencyUuid) =>
          Effect.map(loadPendingMap, (map) => map.get(idempotencyUuid)),
        listUnknownSends: () =>
          Effect.map(loadPendingMap, (map) =>
            Array.from(map.values()).filter((r) => r.state === "unknown" || r.state === "sending")
          ),
        spentInLast24hSats: (nowSec) =>
          Effect.map(readReceipts, (receipts) => {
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
    })
  )

/**
 * Append-only JSONL receipt store (`receipts.jsonl`) + durable pending-send
 * state (`pending-sends.json`) backed by `NodePersistenceLayer` (or an injected
 * `persistenceLayer` such as `makeMemoryFileSystem().layer`).
 */
export const makeFileWalletLedgerLayer = (
  options?: FileWalletLedgerOptions
): Layer.Layer<WalletLedger> =>
  makeFileWalletLedgerEffectLayer(options).pipe(
    Layer.provide(options?.persistenceLayer ?? NodePersistenceLayer)
  )
