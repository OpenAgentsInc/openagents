import { Effect, FileSystem, Option, Path, Schema } from "effect"
import { describe, expect, it } from "vitest"
import {
  appendJsonLineEffect,
  makeMemoryFileSystem,
  NodePathPosixLayer,
  NodePathWin32Layer,
  readJsonFileEffect,
  readJsonLinesEffect,
  writeJsonAtomicEffect
} from "../src/node/effect-filesystem.ts"

describe("Effect FileSystem & Path in-memory persistence layer (#14524)", () => {
  it("performs atomic JSON writes, Schema decoding, and NDJSON log replay with zero disk I/O", async () => {
    const mem = makeMemoryFileSystem({}, ["/virtual/data"])
    const EntrySchema = Schema.Struct({
      id: Schema.String,
      count: Schema.Number
    })

    const result = await Effect.runPromise(
      Effect.gen(function*() {
        yield* writeJsonAtomicEffect("/virtual/data/state.json", { id: "s1", count: 7 })
        const loaded = yield* readJsonFileEffect("/virtual/data/state.json", EntrySchema)
        const missing = yield* readJsonFileEffect("/virtual/data/missing.json", EntrySchema)

        yield* appendJsonLineEffect("/virtual/data/events.jsonl", { id: "e1", count: 1 })
        yield* appendJsonLineEffect("/virtual/data/events.jsonl", { id: "e2", count: 2 })
        const lines = yield* readJsonLinesEffect("/virtual/data/events.jsonl", EntrySchema)

        const fs = yield* FileSystem.FileSystem
        const dirEntries = yield* fs.readDirectory("/virtual/data")
        return { loaded, missing, lines, dirEntries }
      }).pipe(Effect.provide(mem.layer))
    )

    expect(Option.getOrUndefined(result.loaded)).toEqual({ id: "s1", count: 7 })
    expect(Option.isNone(result.missing)).toBe(true)
    expect(result.lines).toEqual([
      { id: "e1", count: 1 },
      { id: "e2", count: 2 }
    ])
    expect(result.dirEntries).toEqual(["events.jsonl", "state.json"])
    expect(mem.snapshotFiles()["/virtual/data/state.json"]).toContain('"count": 7')
    // No leftover .tmp file after atomic rename
    expect(mem.snapshotFiles()["/virtual/data/state.json.tmp"]).toBeUndefined()
  })

  it("NodePathWin32Layer recognizes Windows drive roots without doubling cwd", () => {
    const res = Effect.runSync(
      Effect.gen(function*() {
        const pathSvc = yield* Path.Path
        const sessionTmp = pathSvc.join(
          "C:\\Users\\meta_\\.openagents\\sessions",
          "2026-12-18_18-39-07-b05b212e",
          "sandbox",
          "tmp"
        )
        return {
          sep: pathSvc.sep,
          isAbsolute: pathSvc.isAbsolute(sessionTmp),
          resolved: pathSvc.resolve(sessionTmp),
          outDir: pathSvc.join(pathSvc.dirname(pathSvc.resolve(sessionTmp)), "out")
        }
      }).pipe(Effect.provide(NodePathWin32Layer))
    )

    expect(res.sep).toBe("\\")
    expect(res.isAbsolute).toBe(true)
    expect(res.resolved).toBe(
      "C:\\Users\\meta_\\.openagents\\sessions\\2026-12-18_18-39-07-b05b212e\\sandbox\\tmp"
    )
    expect(res.outDir).toBe(
      "C:\\Users\\meta_\\.openagents\\sessions\\2026-12-18_18-39-07-b05b212e\\sandbox\\out"
    )
  })

  it("NodePathPosixLayer preserves POSIX semantics", () => {
    const res = Effect.runSync(
      Effect.gen(function*() {
        const pathSvc = yield* Path.Path
        return {
          sep: pathSvc.sep,
          resolved: pathSvc.resolve("/tmp/sessions", "s1", "sandbox", "tmp")
        }
      }).pipe(Effect.provide(NodePathPosixLayer))
    )

    expect(res.sep).toBe("/")
    expect(res.resolved).toBe("/tmp/sessions/s1/sandbox/tmp")
  })
})
