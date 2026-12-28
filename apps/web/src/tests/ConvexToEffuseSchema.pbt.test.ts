/**
 * Property-Based (`@anomaly/tear/pbt/vitest`) & `DbGates` Storage-Interleaving Tests
 * for `#15130` (`EC-M1`):
 *   - Round-trips arbitrary optional fields, `NullOr` fields, nested JSON structs/arrays,
 *     booleans (`0/1` <-> `true/false`), `PgWireClient` stringified `BIGINT`s, legacy base32
 *     `_id` values, and millisecond `_creationTime` across `encodeRowForSql` / `decodeRowFromSql`
 *   - Verifies OA3E v3 PQ E2EE `AAD` envelope bindings remain 100% byte-identical
 *   - Verifies lexicographic time-monotonicity of Gap G5 `mintPrefixedId`
 *   - Exercises `@anomaly/tear/host/db` (`DbGates`) + `createGatedSqliteConnection` over
 *     concurrent idempotent SQL upserts (`ON CONFLICT ("id") DO UPDATE`)
 */
import { DatabaseSync, type SQLInputValue } from "node:sqlite"
import { DbGates } from "@anomaly/tear/host/db"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import { createGatedSqliteConnection } from "@openagentsinc/shared/testing/tearStorageGate.ts"
import { describe, expect, it } from "vitest"
import {
  accountBalancesTable,
  accountsTable,
  buildUpsertRowSql,
  compileDomainTableDdlStatements,
  conversationsTable,
  creditLedgerTable,
  decodeRowFromSql,
  encodeRowForSql,
  mintPrefixedId,
  turnEventsTable,
  turnsTable
} from "../server/db/index.ts"

const BASE32_CHARS = [..."0123456789abcdefghjkmnpqrstvwxyz"] as const
const SAFE_ASCII_CHARS = [
  ..."abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-:/."
] as const

const base32ConvexIdGen = gen
  .stringOf(gen.constantFrom(...BASE32_CHARS), {
    minLength: 16,
    maxLength: 32
  })
  .map((s) => `jd7${s}`)

const timestampMsGen = gen.int({ min: 1_700_000_000_000, max: 1_900_000_000_000 })

const smallAsciiGen = gen.stringOf(gen.constantFrom(...SAFE_ASCII_CHARS), {
  minLength: 1,
  maxLength: 24
})

describe("EC-M1 (#15130): Tear Property-Based Codec & DbGates Interleaving Suite", () => {
  propTest(
    "encodeRowForSql / decodeRowFromSql round-trips arbitrary accounts rows across SQLite (0/1) and PgWire (BIGINT string / bool)",
    property(
      base32ConvexIdGen,
      timestampMsGen,
      smallAsciiGen,
      gen.option(smallAsciiGen),
      gen.option(gen.constantFrom("local", "pro", "enterprise")),
      gen.option(gen.bool()),
      gen.option(gen.int({ min: 0, max: 500_000_000 })),
      gen.option(smallAsciiGen),
      timestampMsGen,
      (
        id,
        creationMs,
        accountId,
        emailOpt,
        planOpt,
        zdrOpt,
        budgetOpt,
        defaultModelOpt,
        updatedMs,
        cx
      ) => {
        cx.collect(emailOpt !== null ? "with-email" : "no-email")
        cx.collect(zdrOpt !== null ? "with-zdr" : "no-zdr")

        const doc: Record<string, unknown> = {
          _id: id,
          _creationTime: creationMs,
          accountId,
          updatedMs,
          ...(emailOpt !== null ? { email: emailOpt } : {}),
          ...(planOpt !== null ? { plan: planOpt } : {}),
          ...(zdrOpt !== null ? { zdrPreferred: zdrOpt } : {}),
          ...(budgetOpt !== null ? { monthlyBudgetUsdMicros: budgetOpt } : {}),
          ...(defaultModelOpt !== null
            ? {
                preferences: {
                  defaultModel: defaultModelOpt,
                  keybindings: { "mod+k": "command.palette" }
                }
              }
            : {})
        }

        // 1. SQLite dialect encoding (booleans -> 0/1)
        const sqliteRow = encodeRowForSql(accountsTable, doc, { dialect: "sqlite" })
        expect(decodeRowFromSql(accountsTable, sqliteRow)).toEqual(doc)

        // Verify optional fields passed explicitly as `null` are cleanly omitted on decode
        const docWithNullOptional = { ...doc, stripeCustomerId: null }
        const sqliteNullOptRow = encodeRowForSql(accountsTable, docWithNullOptional, {
          dialect: "sqlite"
        })
        const decodedNullOpt = decodeRowFromSql(accountsTable, sqliteNullOptRow)
        expect("stripeCustomerId" in decodedNullOpt).toBe(false)
        expect(decodedNullOpt).toEqual(doc)

        // 2. PostgreSQL wire simulation (BIGINT columns returned as decimal strings, booleans as true/false)
        const pgRowRaw = encodeRowForSql(accountsTable, doc, { dialect: "postgres" })
        const pgSimulatedWireRow: Record<string, unknown> = { ...pgRowRaw }
        for (const k of ["created_at_ms", "updated_at_ms", "updated_ms", "monthly_budget_usd_micros"]) {
          if (typeof pgSimulatedWireRow[k] === "number") {
            pgSimulatedWireRow[k] = String(pgSimulatedWireRow[k])
          }
        }
        expect(decodeRowFromSql(accountsTable, pgSimulatedWireRow)).toEqual(doc)
      }
    )
  )

  propTest(
    "OA3E v3 PQ E2EE AAD envelope fields stay byte-identical across conversations, turns, and turnEvents",
    property(
      base32ConvexIdGen,
      smallAsciiGen,
      smallAsciiGen,
      smallAsciiGen,
      gen.int({ min: 1, max: 64 }),
      smallAsciiGen,
      gen.int({ min: 1, max: 100_000 }),
      gen.bool(),
      gen.option(
        gen.record({
          input: gen.int({ min: 0, max: 100_000 }),
          output: gen.int({ min: 0, max: 50_000 }),
          cacheRead: gen.int({ min: 0, max: 50_000 }),
          cacheWrite: gen.int({ min: 0, max: 10_000 }),
          reasoning: gen.int({ min: 0, max: 20_000 })
        })
      ),
      timestampMsGen,
      (
        id,
        accountId,
        conversationId,
        turnId,
        keyEpoch,
        deviceId,
        deviceOpSeq,
        failed,
        usageOpt,
        createdMs,
        cx
      ) => {
        cx.collect(usageOpt !== undefined ? "usage-object" : "usage-null")
        const aad = `oa3e:v3:${accountId}:${conversationId}:${turnId}:epoch=${keyEpoch}:dev=${deviceId}:seq=${deviceOpSeq}`
        const ciphertextEnvelope = JSON.stringify({
          v: 3,
          alg: "OA3E-MLKEM768-X25519-AES256GCM",
          aad,
          ct: Buffer.from(aad, "utf8").toString("base64")
        })

        const convDoc = {
          _id: `conv_${id}`,
          _creationTime: createdMs,
          accountId,
          externalId: conversationId,
          title: "",
          pinned: false,
          archived: false,
          revision: 1,
          sourceDevice: deviceId,
          workspace: "/work/oa",
          lastEventSeq: deviceOpSeq,
          encryptionTier: "e2ee_pq",
          keyEpoch,
          ciphertextEnvelope,
          deviceId,
          createdMs,
          updatedMs: createdMs
        }

        const turnDoc = {
          _id: `turn_${id}`,
          _creationTime: createdMs,
          accountId,
          turnId,
          conversationId,
          ordinal: 1,
          state: 3,
          stopRequested: false,
          request: { task: "", cwd: "/work/oa" },
          snapshot: { resumeAttempts: 0 },
          model: "google/gemini-4-neon",
          compute: "cloud",
          costMsat: 0,
          workspace: "/work/oa",
          stopReason: "end_turn",
          error: "",
          encryptionTier: "e2ee_pq",
          keyEpoch,
          ciphertextEnvelope,
          deviceId,
          deviceOpSeq,
          createdMs,
          updatedMs: createdMs
        }

        const eventDoc = {
          _id: id,
          _creationTime: createdMs,
          accountId,
          conversationId,
          turnId,
          sequence: 1,
          kind: "user_message",
          text: "",
          toolId: "",
          toolName: "",
          toolArgs: "",
          diff: "",
          failed,
          approvalStatus: "",
          compute: "cloud",
          model: "google/gemini-4-neon",
          costMsat: 0,
          sourceDevice: deviceId,
          workspace: "/work/oa",
          usage: usageOpt ?? null,
          stopReason: "",
          encryptionTier: "e2ee_pq",
          keyEpoch,
          ciphertextEnvelope,
          deviceId,
          deviceOpSeq,
          createdMs
        }

        for (const [spec, doc] of [
          [conversationsTable, convDoc],
          [turnsTable, turnDoc],
          [turnEventsTable, eventDoc]
        ] as const) {
          const sqlRow = encodeRowForSql(spec, doc, { dialect: "sqlite" })
          const roundTripped = decodeRowFromSql(spec, sqlRow)
          expect(roundTripped).toEqual(doc)
          expect(roundTripped["ciphertextEnvelope"]).toBe(ciphertextEnvelope)
          expect(roundTripped["accountId"]).toBe(accountId)
          expect(roundTripped["keyEpoch"]).toBe(keyEpoch)
          expect(roundTripped["deviceId"]).toBe(deviceId)
        }
      }
    )
  )

  propTest(
    "mintPrefixedId preserves strict lexicographic time ordering across distinct millisecond timestamps",
    property(
      gen.constantFrom("acct", "conv", "turn", "cled", "xtx"),
      timestampMsGen,
      gen.int({ min: 1, max: 86_400_000 }),
      (prefix, t1, deltaMs) => {
        const t2 = t1 + deltaMs
        const id1 = mintPrefixedId(prefix, t1)
        const id2 = mintPrefixedId(prefix, t2)
        expect(id1.startsWith(`${prefix}_`)).toBe(true)
        expect(id2.startsWith(`${prefix}_`)).toBe(true)
        expect(id1 < id2).toBe(true)
      }
    )
  )

  it("interleaves concurrent ON CONFLICT (id) DO UPDATE importer upserts deterministically under @anomaly/tear DbGates", async () => {
    for (const seed of [1n, 7n, 42n, 99n, 256n]) {
      const sqlite = new DatabaseSync(":memory:")
      sqlite.exec("PRAGMA foreign_keys = ON;")
      for (const stmt of [
        ...compileDomainTableDdlStatements(accountBalancesTable),
        ...compileDomainTableDdlStatements(creditLedgerTable)
      ]) {
        sqlite.exec(stmt)
      }

      const gates = new DbGates({ pollMs: 1, weightSettleMs: 0 })
      const workerA = createGatedSqliteConnection(gates, sqlite, "importer-worker-a")
      const workerB = createGatedSqliteConnection(gates, sqlite, "importer-worker-b")

      const makeBalanceUpsert = (promoMicros: number, updatedMs: number) => {
        const encoded = encodeRowForSql(
          accountBalancesTable,
          {
            _id: "jd7bal_shared",
            _creationTime: 1_766_800_000_000,
            accountId: "acc_shared",
            paidMsat: 10_000_000,
            promoMicros,
            promoNearestExpiryMs: null,
            updatedMs
          },
          { dialect: "sqlite" }
        )
        return buildUpsertRowSql(accountBalancesTable, encoded, "sqlite")
      }

      const makeLedgerUpsert = (id: string, entryId: string, deltaMicros: number) => {
        const encoded = encodeRowForSql(
          creditLedgerTable,
          {
            _id: id,
            _creationTime: 1_766_800_001_000,
            entryId,
            accountId: "acc_shared",
            kind: deltaMicros >= 0 ? "grant" : "debit",
            deltaMicros,
            amountMicros: Math.abs(deltaMicros),
            balanceAfterMicros: 90_000_000,
            reason: "concurrent_import",
            createdAtMs: 1_766_800_001_000
          },
          { dialect: "sqlite" }
        )
        return buildUpsertRowSql(creditLedgerTable, encoded, "sqlite")
      }

      const uBal1 = makeBalanceUpsert(95_000_000, 1_766_800_002_000)
      const uBal2 = makeBalanceUpsert(90_000_000, 1_766_800_003_000)
      const uLed1 = makeLedgerUpsert("jd7led_grant", "cl_1", 100_000_000)
      const uLed2 = makeLedgerUpsert("jd7led_debit_a", "cl_2", -5_000_000)
      const uLed3 = makeLedgerUpsert("jd7led_debit_b", "cl_3", -5_000_000)

      gates.beginStep()
      gates.begin({ strategy: "pct", seed, depth: 3 })

      const tasks = Promise.all([
        workerA.run(uBal1.sql, ...(uBal1.params as ReadonlyArray<SQLInputValue>)),
        workerB.run(uBal2.sql, ...(uBal2.params as ReadonlyArray<SQLInputValue>)),
        workerA.run(uLed1.sql, ...(uLed1.params as ReadonlyArray<SQLInputValue>)),
        workerB.run(uLed1.sql, ...(uLed1.params as ReadonlyArray<SQLInputValue>)), // Duplicate replay of cl_1
        workerA.run(uLed2.sql, ...(uLed2.params as ReadonlyArray<SQLInputValue>)),
        workerB.run(uLed3.sql, ...(uLed3.params as ReadonlyArray<SQLInputValue>))
      ])

      const settled = await gates.settle()
      expect(settled.settled).toBe(true)
      await tasks

      const gatedEvents = gates.takeEvents()
      expect(gatedEvents.length).toBeGreaterThan(0)

      gates.pause()
      gates.teardown()

      const balRows = sqlite.prepare('SELECT * FROM "account_balances"').all() as Array<
        Record<string, unknown>
      >
      const ledRows = sqlite
        .prepare('SELECT COALESCE(SUM("delta_micros"), 0) AS net_sum, COUNT(*) AS cnt FROM "credit_ledger"')
        .get() as { readonly net_sum: number; readonly cnt: number }

      expect(balRows.length).toBe(1)
      expect([90_000_000, 95_000_000]).toContain(Number(balRows[0]!["promo_micros"]))
      expect(Number(ledRows.cnt)).toBe(3) // Duplicate cl_1 replay collapsed cleanly via ON CONFLICT (id)
      expect(Number(ledRows.net_sum)).toBe(90_000_000)

      sqlite.close()
    }
  })
})
