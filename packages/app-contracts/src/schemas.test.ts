import * as fs from "node:fs"
import * as path from "node:path"
import { fileURLToPath } from "node:url"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { describe, expect, it } from "vitest"
import {
  AgentPersonaRecordSchema,
  AgyStreamEventSchema,
  AgyToolCallInfoSchema,
  APP_CONTRACT_SCHEMA_VERSIONS,
  LocalBridgeInfoSchema,
  MemoryRecordSchema,
  RoutineRecordSchema
} from "./schemas.ts"

const FIXTURES_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "fixtures")

function readFixtureJson<T>(fileName: string): T {
  const fullPath = path.join(FIXTURES_DIR, fileName)
  return JSON.parse(fs.readFileSync(fullPath, "utf8")) as T
}

describe("@openagentsinc/app-contracts Effect v4 Schemas & v1 golden fixtures", () => {
  it("decodes frozen v1 RoutineRecord fixture via sync and Effect decoders", async () => {
    const fixture = readFixtureJson<{ readonly schemaVersion: string; readonly record: unknown }>(
      "routine-record.v1.json"
    )
    expect(fixture.schemaVersion).toBe(APP_CONTRACT_SCHEMA_VERSIONS.sync)

    const syncDecoded = Schema.decodeUnknownSync(RoutineRecordSchema)(fixture.record)
    const effectDecoded = await Effect.runPromise(
      Schema.decodeUnknownEffect(RoutineRecordSchema)(fixture.record)
    )

    expect(syncDecoded).toEqual(fixture.record)
    expect(effectDecoded).toEqual(syncDecoded)
    expect(syncDecoded.target.kind).toBe("paired-desktop")

    const mapleRoutine = Schema.decodeUnknownSync(RoutineRecordSchema)({
      ...(fixture.record as Record<string, unknown>),
      target: { kind: "paired-desktop", harness: "maple", cwd: "/Users/dev/work" }
    })
    expect(mapleRoutine.target).toEqual({
      kind: "paired-desktop",
      harness: "maple",
      cwd: "/Users/dev/work"
    })
  })

  it("decodes frozen v1 MemoryRecord fixtures (global, project:*, agent:* + tombstone)", async () => {
    const fixture = readFixtureJson<{
      readonly schemaVersion: string
      readonly records: readonly unknown[]
    }>("memory-record.v1.json")
    expect(fixture.schemaVersion).toBe(APP_CONTRACT_SCHEMA_VERSIONS.sync)
    expect(fixture.records.length).toBeGreaterThanOrEqual(3)

    for (const raw of fixture.records) {
      const syncDecoded = Schema.decodeUnknownSync(MemoryRecordSchema)(raw)
      const effectDecoded = await Effect.runPromise(
        Schema.decodeUnknownEffect(MemoryRecordSchema)(raw)
      )
      expect(syncDecoded).toEqual(raw)
      expect(effectDecoded).toEqual(syncDecoded)
    }
  })

  it("decodes frozen v1 AgentPersonaRecord fixture", async () => {
    const fixture = readFixtureJson<{ readonly schemaVersion: string; readonly record: unknown }>(
      "agent-persona-record.v1.json"
    )
    expect(fixture.schemaVersion).toBe(APP_CONTRACT_SCHEMA_VERSIONS.sync)

    const syncDecoded = Schema.decodeUnknownSync(AgentPersonaRecordSchema)(fixture.record)
    const effectDecoded = await Effect.runPromise(
      Schema.decodeUnknownEffect(AgentPersonaRecordSchema)(fixture.record)
    )

    expect(syncDecoded).toEqual(fixture.record)
    expect(effectDecoded).toEqual(syncDecoded)
    expect(syncDecoded.defaultTarget?.kind).toBe("auto-hybrid")
  })

  it("decodes frozen v1 AgyToolCallInfo fixture", async () => {
    const fixture = readFixtureJson<{ readonly schemaVersion: string; readonly record: unknown }>(
      "agy-tool-call-info.v1.json"
    )
    expect(fixture.schemaVersion).toBe(APP_CONTRACT_SCHEMA_VERSIONS.session)

    const syncDecoded = Schema.decodeUnknownSync(AgyToolCallInfoSchema)(fixture.record)
    const effectDecoded = await Effect.runPromise(
      Schema.decodeUnknownEffect(AgyToolCallInfoSchema)(fixture.record)
    )

    expect(syncDecoded).toEqual(fixture.record)
    expect(effectDecoded).toEqual(syncDecoded)
  })

  it("decodes all 12 frozen v1 AgyStreamEvent variants", async () => {
    const fixture = readFixtureJson<{
      readonly schemaVersion: string
      readonly events: readonly unknown[]
    }>("agy-stream-events.v1.json")
    expect(fixture.schemaVersion).toBe(APP_CONTRACT_SCHEMA_VERSIONS.session)
    expect(fixture.events.length).toBe(12)

    const seenTypes = new Set<string>()
    for (const raw of fixture.events) {
      const syncDecoded = Schema.decodeUnknownSync(AgyStreamEventSchema)(raw)
      const effectDecoded = await Effect.runPromise(
        Schema.decodeUnknownEffect(AgyStreamEventSchema)(raw)
      )
      expect(syncDecoded).toEqual(raw)
      expect(effectDecoded).toEqual(syncDecoded)
      seenTypes.add(syncDecoded.type)
    }

    expect(seenTypes).toEqual(
      new Set([
        "init",
        "delta",
        "thought",
        "tool_call",
        "plan",
        "question",
        "question_resolved",
        "title",
        "activity",
        "result",
        "error",
        "done"
      ])
    )
  })

  it("decodes frozen v1 LocalBridgeInfo fixture", async () => {
    const fixture = readFixtureJson<{ readonly schemaVersion: string; readonly record: unknown }>(
      "local-bridge-info.v1.json"
    )
    expect(fixture.schemaVersion).toBe(APP_CONTRACT_SCHEMA_VERSIONS.desktopBridge)

    const syncDecoded = Schema.decodeUnknownSync(LocalBridgeInfoSchema)(fixture.record)
    const effectDecoded = await Effect.runPromise(
      Schema.decodeUnknownEffect(LocalBridgeInfoSchema)(fixture.record)
    )

    expect(syncDecoded).toEqual(fixture.record)
    expect(effectDecoded).toEqual(syncDecoded)
    expect(syncDecoded.candidateUrls).toHaveLength(3)
  })

  it("rejects malformed boundary records cleanly", async () => {
    expect(() =>
      Schema.decodeUnknownSync(MemoryRecordSchema)({
        id: "mem-bad",
        text: "bad scope",
        category: "fact",
        scope: "invalid-scope",
        updatedAt: 1
      })
    ).toThrow()

    expect(() =>
      Schema.decodeUnknownSync(AgyStreamEventSchema)({
        type: "unknown_event",
        runId: "r1",
        threadId: "t1"
      })
    ).toThrow()

    const exit = await Effect.runPromiseExit(
      Schema.decodeUnknownEffect(RoutineRecordSchema)({
        id: "rtn-bad",
        title: "Missing target"
      })
    )
    expect(exit._tag).toBe("Failure")
  })
})
