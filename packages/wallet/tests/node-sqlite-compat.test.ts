import { describe, expect, it } from "vitest"
import { BetterSqlite3OnNodeSqlite } from "../src/nodeSqliteCompat.ts"

describe("BetterSqlite3OnNodeSqlite (Breez Spark v0.29.0 storage compatibility)", () => {
  it("supports transaction.immediate(), bare @named parameters with undefined fields, and .pluck().get()", () => {
    const db = new BetterSqlite3OnNodeSqlite(":memory:")
    try {
      db.exec(`
        CREATE TABLE payments (
          id TEXT PRIMARY KEY,
          status TEXT NOT NULL,
          amount TEXT NOT NULL,
          description TEXT
        )
      `)

      const upsert = db.prepare(`
        INSERT INTO payments (id, status, amount, description)
        VALUES (@id, @status, @amount, @description)
        ON CONFLICT(id) DO UPDATE SET status=excluded.status, amount=excluded.amount
      `)

      const tx = db.transaction(() => {
        upsert.run({
          id: "pay-1",
          status: "completed",
          amount: "250",
          description: undefined
        })
      })
      tx.immediate()

      const hasRows = db.prepare("SELECT EXISTS(SELECT 1 FROM payments LIMIT 1)").pluck().get()
      expect(Number(hasRows)).toBe(1)

      const row = db.prepare("SELECT id, status, amount, description FROM payments WHERE id = ?").get("pay-1") as Record<string, unknown>
      expect(row["status"]).toBe("completed")
      expect(row["amount"]).toBe("250")
      expect(row["description"]).toBeNull()
    } finally {
      db.close()
    }
  })
})
