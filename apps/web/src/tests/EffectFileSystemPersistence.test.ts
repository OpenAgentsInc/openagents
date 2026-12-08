import { Effect, Option } from "effect"
import { describe, expect, it } from "vitest"
import { makeMemoryFileSystem } from "@openagentsinc/shared/node/effect-filesystem.ts"
import {
  ensureSubstrateStorageDirEffect,
  exportSubstrateSnapshotEffect,
  makeSqliteSubstratePersistence,
  readSubstrateSnapshotEffect
} from "../server/substrateSqliteStore.ts"

describe("Effect FileSystem & Path substrate persistence (#14524)", () => {
  it("exports & imports substrate namespace snapshots against an in-memory FileSystem with zero disk I/O", async () => {
    const mem = makeMemoryFileSystem()
    const persistence = makeSqliteSubstratePersistence({ dbPath: ":memory:" })
    try {
      persistence.putRaw("projects", "p1", JSON.stringify({ title: "Alpha" }))
      persistence.putRaw("projects", "p2", JSON.stringify({ title: "Beta" }))

      const loaded = await Effect.runPromise(
        Effect.gen(function*() {
          yield* ensureSubstrateStorageDirEffect("/virtual/db/substrate.sqlite")
          yield* exportSubstrateSnapshotEffect(
            "/virtual/backups/projects.json",
            persistence,
            "projects"
          )
          return yield* readSubstrateSnapshotEffect("/virtual/backups/projects.json")
        }).pipe(Effect.provide(mem.layer))
      )

      expect(mem.hasDir("/virtual/db")).toBe(true)
      expect(Option.isSome(loaded)).toBe(true)
      expect(Option.getOrThrow(loaded).namespace).toBe("projects")
      expect(Option.getOrThrow(loaded).entries).toHaveLength(2)
    } finally {
      persistence.close()
    }
  })
})
