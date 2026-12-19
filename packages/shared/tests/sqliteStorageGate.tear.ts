/**
 * Tear Model-Based Test (`@anomaly/tear/mbt` + `@anomaly/tear/host/db` `DbGates`)
 * for SQLite (`node:sqlite` `DatabaseSync`) + Convex-style document-store concurrency.
 *
 * Uses `DbGates` as the host's `HostScheduler` (`scheduler: (h) => h.gates`) so concurrent
 * `concurrency: 2` credit debits and document increments interleave at EVERY SQL/document
 * statement boundary under Tear's `db` decision stream.
 *
 * Proves:
 * 1. Under `--plant-bug` (`bug: "lost-update"`), non-atomic `SELECT` -> `UPDATE` read-modify-write
 *    loses updates across concurrent connections and Tear immediately catches & shrinks it.
 * 2. Under `--fixed`, atomic conditional `UPDATE ... SET balance = balance - ? WHERE balance >= ?`
 *    and version-checked document CAS preserve exact balance conservation and monotonicity.
 */
import { DatabaseSync } from "node:sqlite"
import { dbGates, type DbGates } from "@anomaly/tear/host/db"
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import {
  createGatedDocumentStore,
  createGatedSqliteConnection,
  type GatedDocumentStore,
  type GatedSqliteConnection
} from "../src/testing/tearStorageGate.ts"

const INITIAL_BALANCE_CENTS = 100
const ACCOUNT_ID = "acct_gate"

export type StorageGateAction =
  | { readonly op: "debit"; readonly worker: 1 | 2; readonly amountCents: 10 | 25 | 40 }
  | { readonly op: "topup"; readonly worker: 1 | 2; readonly amountCents: 15 | 30 }
  | { readonly op: "doc_increment"; readonly worker: 1 | 2 }

export interface StorageGateReply {
  readonly op: StorageGateAction["op"]
  readonly ok: boolean
  readonly deltaCents: number
}

export interface StorageGateSnapshot {
  readonly balanceCents: number
  readonly docCount: number
}

interface StorageGateRefState {
  expectedBalanceCents: number
  expectedDocCount: number
}

interface StorageHarness {
  readonly gates: DbGates
  readonly db: DatabaseSync
  readonly sqlConns: Readonly<Record<1 | 2, GatedSqliteConnection>>
  readonly docBacking: Map<string, Map<string, { readonly count: number; readonly version: number }>>
  readonly docConns: Readonly<Record<1 | 2, GatedDocumentStore<{ readonly count: number; readonly version: number }>>>
  readonly plantLostUpdateBug: boolean
}

const storageHost = host<
  StorageHarness,
  StorageGateAction,
  StorageGateReply,
  StorageGateSnapshot
>({
  scheduler: (h) => h.gates,

  open: async (ctx) => {
    const gates = dbGates()
    const db = new DatabaseSync(":memory:")
    db.exec(`
      CREATE TABLE accounts (
        id TEXT PRIMARY KEY,
        balance_cents INTEGER NOT NULL
      );
      INSERT INTO accounts (id, balance_cents) VALUES ('${ACCOUNT_ID}', ${INITIAL_BALANCE_CENTS});
    `)

    const sqlConns = {
      1: createGatedSqliteConnection(gates, db, "sql_1"),
      2: createGatedSqliteConnection(gates, db, "sql_2")
    } as const

    const docBacking = new Map<string, Map<string, { readonly count: number; readonly version: number }>>()
    docBacking.set("counters", new Map([["main", { count: 0, version: 0 }]]))
    const docConns = {
      1: createGatedDocumentStore(gates, docBacking, "doc_1"),
      2: createGatedDocumentStore(gates, docBacking, "doc_2")
    } as const

    return {
      gates,
      db,
      sqlConns,
      docBacking,
      docConns,
      plantLostUpdateBug: ctx.bug === "lost-update"
    }
  },

  act: async (h, action) => {
    if (action.op === "debit") {
      const conn = h.sqlConns[action.worker]
      if (h.plantLostUpdateBug) {
        // Classic non-atomic read-modify-write race across DbGates choice points!
        const row = await conn.get<{ balance_cents: number }>(
          "SELECT balance_cents FROM accounts WHERE id = ?",
          ACCOUNT_ID
        )
        const current = Number(row?.balance_cents ?? 0)
        if (current < action.amountCents) {
          return { op: action.op, ok: false, deltaCents: 0 }
        }
        await conn.run(
          "UPDATE accounts SET balance_cents = ? WHERE id = ?",
          current - action.amountCents,
          ACCOUNT_ID
        )
        return { op: action.op, ok: true, deltaCents: -action.amountCents }
      }

      // Atomic conditional SQL update: immune to inter-statement interleavings!
      const res = await conn.run(
        "UPDATE accounts SET balance_cents = balance_cents - ? WHERE id = ? AND balance_cents >= ?",
        action.amountCents,
        ACCOUNT_ID,
        action.amountCents
      )
      const applied = Number(res.changes) === 1
      return {
        op: action.op,
        ok: applied,
        deltaCents: applied ? -action.amountCents : 0
      }
    }

    if (action.op === "topup") {
      const conn = h.sqlConns[action.worker]
      if (h.plantLostUpdateBug) {
        const row = await conn.get<{ balance_cents: number }>(
          "SELECT balance_cents FROM accounts WHERE id = ?",
          ACCOUNT_ID
        )
        const current = Number(row?.balance_cents ?? 0)
        await conn.run(
          "UPDATE accounts SET balance_cents = ? WHERE id = ?",
          current + action.amountCents,
          ACCOUNT_ID
        )
        return { op: action.op, ok: true, deltaCents: action.amountCents }
      }
      await conn.run(
        "UPDATE accounts SET balance_cents = balance_cents + ? WHERE id = ?",
        action.amountCents,
        ACCOUNT_ID
      )
      return { op: action.op, ok: true, deltaCents: action.amountCents }
    }

    // Convex-style document increment: retry optimistic concurrency loop until version matches
    const docConn = h.docConns[action.worker]
    if (h.plantLostUpdateBug) {
      const cur = await docConn.get("counters", "main")
      const nextCount = (cur?.count ?? 0) + 1
      await docConn.patch("counters", "main", { count: nextCount, version: (cur?.version ?? 0) + 1 })
      return { op: action.op, ok: true, deltaCents: 0 }
    }
    // Atomic transactional read-and-increment inside a single gated mutation (Convex mutation semantics)
    await docConn.transact("counters", "main", (cur) => ({
      count: (cur?.count ?? 0) + 1,
      version: (cur?.version ?? 0) + 1
    }))
    return { op: action.op, ok: true, deltaCents: 0 }
  },

  observe: (h) => {
    const row = h.db
      .prepare("SELECT balance_cents FROM accounts WHERE id = ?")
      .get(ACCOUNT_ID) as { balance_cents: number } | undefined
    const doc = h.docBacking.get("counters")?.get("main")
    return {
      balanceCents: Number(row?.balance_cents ?? 0),
      docCount: Number(doc?.count ?? 0)
    }
  },

  close: (h) => {
    h.gates.teardown()
    h.db.close()
  }
})

export default test<StorageGateAction, StorageGateRefState, { db: typeof storageHost }>({
  id: "shared-sqlite-and-doc-storage-gates",
  description: "DbGates SQLite & Convex-style document-store statement interleaving conservation",
  bug: "lost-update",
  maxSteps: 14,
  concurrency: 2,
  hosts: { db: storageHost },

  state: () => ({
    expectedBalanceCents: INITIAL_BALANCE_CENTS,
    expectedDocCount: 0
  }),

  choices(): Choice<StorageGateAction>[] {
    return [
      choice({ op: "debit", worker: 1, amountCents: 10 }, 3),
      choice({ op: "debit", worker: 2, amountCents: 25 }, 3),
      choice({ op: "debit", worker: 1, amountCents: 40 }, 2),
      choice({ op: "topup", worker: 1, amountCents: 15 }, 2),
      choice({ op: "topup", worker: 2, amountCents: 30 }, 2),
      choice({ op: "doc_increment", worker: 1 }, 2),
      choice({ op: "doc_increment", worker: 2 }, 2)
    ]
  },

  act(w, action) {
    w.hosts.db.send(action)
  },

  reply(w, sent, rawReply) {
    const reply = rawReply as StorageGateReply
    if (sent.action.op === "debit" || sent.action.op === "topup") {
      w.state.expectedBalanceCents += reply.deltaCents
      return
    }
    if (sent.action.op === "doc_increment" && reply.ok) {
      w.state.expectedDocCount += 1
    }
  },

  check(w) {
    const snap = w.snapshots.db
    assert(
      snap.balanceCents >= 0,
      "sqlite-balance-never-negative",
      `SQLite balance went negative: ${snap.balanceCents}`
    )
    expect(snap.balanceCents, "sqlite-exact-balance-conservation").toEqual(
      w.state.expectedBalanceCents
    )
    expect(snap.docCount, "convex-doc-exact-increment-conservation").toEqual(
      w.state.expectedDocCount
    )
  }
})
