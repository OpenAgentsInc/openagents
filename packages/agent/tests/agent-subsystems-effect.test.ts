import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Duration, Effect, Fiber, Layer, Option, Ref, Schema, Stream } from "effect"
import { TestClock } from "effect/testing"
import { describe, expect, it } from "vitest"
import {
  AntigravityConfigOptionsCacheService,
  makeAntigravityConfigOptionsCacheLayer
} from "@openagentsinc/shared/antigravity-acp-helpers.ts"
import { makeMemoryFileSystem } from "@openagentsinc/shared/node/effect-filesystem.ts"
import {
  readAgentStoreManifestEffect,
  writeAgentStoreManifestEffect
} from "../src/agentStores.ts"
import {
  listRepackCacheFilesEffect,
  readStoreMetadataEffect,
  writeStoreMetadataAtomicEffect
} from "../src/sidecars/storeIo.ts"
import {
  appendVerifiedMemoryRecordEffect,
  readVerifiedMemoryRecordsEffect
} from "../src/verifiedMemory.ts"
import {
  AntigravityQuotaCacheService,
  AutoResumeSchedulerService,
  ConversationSearchIndexService,
  FileOperationLockManagerService,
  makeAntigravityQuotaCacheLayer,
  makeConversationSearchIndexLayer,
  makeOpenAgentsOsCompositorLayer,
  makeOpenAgentsOsSignerLayer,
  makeOpenAgentsOsVmmLayer,
  makePersistentAgentFileStoreLayer,
  makeRemoteQwen4ClientLayer,
  makeShellOutputWatchdogLayer,
  makeSpeculativeCompactionOrchestratorLayer,
  makeTransferCoordinatorLayer,
  makeVerifiedMemoryLedgerLayer,
  makeWorktreeScriptGateLayer,
  OpenAgentsOsCompositorService,
  OpenAgentsOsSignerService,
  OpenAgentsOsVmmService,
  PersistentAgentFileStoreService,
  QEventBusService,
  RemoteQwen4ClientService,
  runSubsystemEffect,
  ShellOutputWatchdogService,
  SpeculativeCompactionOrchestratorService,
  TransferCoordinatorService,
  VerifiedMemoryLedgerService,
  WorktreeScriptGateService
} from "../src/index.ts"

describe("packages/agent & packages/shared Effect v4 subsystem services (#14519)", () => {
  it("AntigravityConfigOptionsCacheService honors TestClock TTL expiry", async () => {
    const program = Effect.gen(function*() {
      yield* TestClock.setTime(10_000)
      const cache = yield* AntigravityConfigOptionsCacheService
      const sample = {
        models: [],
        currentModel: "gemini-4-neon",
        supportedEfforts: ["high" as const],
        currentEffort: "high" as const,
        modes: ["default"],
        currentMode: "default"
      }
      yield* cache.set("k1", sample)
      const hit1 = yield* cache.get("k1")
      expect(Option.isSome(hit1)).toBe(true)

      yield* TestClock.adjust(Duration.millis(5_001))
      const hit2 = yield* cache.get("k1")
      expect(Option.isNone(hit2)).toBe(true)
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          TestClock.layer(),
          makeAntigravityConfigOptionsCacheLayer({ ttlMs: 5_000 })
        )
      )
    )
    await Effect.runPromise(program)
  })

  it("FileOperationLockManagerService serializes same-path contention via Effect Semaphore/Deferred", async () => {
    const program = Effect.gen(function*() {
      const locks = yield* FileOperationLockManagerService
      const order: Array<string> = []
      const release1 = yield* locks.acquireFileLockEffect("/tmp/file-a.ts")
      order.push("acquired-1")

      const waiter = yield* Effect.forkChild(
        locks.withFileLockEffect(
          "/tmp/file-a.ts",
          Effect.sync(() => {
            order.push("acquired-2")
            return "ok"
          })
        )
      )
      yield* Effect.yieldNow
      expect(locks.contentionWaits).toBe(1)
      release1()
      const res = yield* Fiber.join(waiter)
      expect(res).toBe("ok")
      expect(order).toEqual(["acquired-1", "acquired-2"])
    }).pipe(Effect.provide(FileOperationLockManagerService.layer))
    await Effect.runPromise(program)
  })

  it("QEventBusService streams cloned events over PubSub and isolates throwing observers", async () => {
    const program = Effect.gen(function*() {
      const bus = yield* QEventBusService
      bus.onEmit("turn", () => {
        throw new Error("observer boom")
      })
      const observed: Array<unknown> = []
      bus.onEmit("turn", (snap) => observed.push(snap))

      const fiber = yield* Effect.forkChild(
        Stream.runCollect(Stream.take(bus.eventStream<{ n: number }>("turn"), 1))
      )
      yield* Effect.yieldNow
      yield* bus.emitEffect("turn", { n: 42 })
      const collected = yield* Fiber.join(fiber)
      expect(observed).toEqual([{ n: 42 }])
      expect(collected).toEqual([{ topic: "turn", payload: { n: 42 } }])
    }).pipe(Effect.provide(QEventBusService.layer))
    await Effect.runPromise(program)
  })

  it("AntigravityQuotaCacheService deduplicates refreshes and expires under TestClock", async () => {
    const program = Effect.gen(function*() {
      yield* TestClock.setTime(1_000)
      const cache = yield* AntigravityQuotaCacheService
      const calls = yield* Ref.make(0)
      const reader = Ref.updateAndGet(calls, (n) => n + 1).pipe(
        Effect.map((n) => [
          {
            modelGroup: "neon",
            bucketName: "neon-5h",
            window: "5h" as const,
            windowDurationMins: 300 as const,
            usedPercent: 10 + n,
            remainingFraction: (90 - n) / 100,
            resetsAtMs: null,
            disabled: false
          }
        ])
      )
      const first = yield* cache.getOrRefresh(reader)
      const second = yield* cache.getOrRefresh(reader)
      expect(first[0]?.usedPercent).toBe(11)
      expect(second[0]?.usedPercent).toBe(11)
      expect(yield* Ref.get(calls)).toBe(1)

      yield* TestClock.adjust(Duration.millis(5_001))
      const third = yield* cache.getOrRefresh(reader)
      expect(third[0]?.usedPercent).toBe(12)
      expect(yield* Ref.get(calls)).toBe(2)
    }).pipe(
      Effect.provide(
        Layer.mergeAll(TestClock.layer(), makeAntigravityQuotaCacheLayer({ ttlMs: 5_000 }))
      )
    )
    await Effect.runPromise(program)
  })

  it("AutoResumeSchedulerService & ShellOutputWatchdogService compose and clean up cleanly", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-subsystems-effect-"))
    try {
      const program = Effect.gen(function*() {
        const scheduler = yield* AutoResumeSchedulerService
        const watchdog = yield* ShellOutputWatchdogService
        const signer = yield* OpenAgentsOsSignerService
        const comp = yield* OpenAgentsOsCompositorService
        const vmm = yield* OpenAgentsOsVmmService
        const qwen4 = yield* RemoteQwen4ClientService
        const transfer = yield* TransferCoordinatorService
        const search = yield* ConversationSearchIndexService
        const memory = yield* VerifiedMemoryLedgerService
        const files = yield* PersistentAgentFileStoreService
        const compact = yield* SpeculativeCompactionOrchestratorService
        const gate = yield* WorktreeScriptGateService

        expect(scheduler).toBeDefined()
        expect(watchdog).toBeDefined()
        expect(signer).toBeDefined()
        expect(comp).toBeDefined()
        expect(vmm).toBeDefined()
        expect(qwen4).toBeDefined()
        expect(transfer).toBeDefined()
        expect(search).toBeDefined()
        expect(memory).toBeDefined()
        expect(files).toBeDefined()
        expect(compact).toBeDefined()
        expect(gate).toBeDefined()

        const err = yield* Effect.flip(
          runSubsystemEffect("test", "boom", () => {
            throw new Error("typed failure")
          })
        )
        expect(err._tag).toBe("AgentSubsystemError")
        expect(err.subsystem).toBe("test")
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            AutoResumeSchedulerService.layer,
            makeShellOutputWatchdogLayer({ shellOutputDirs: [tmpDir], pollIntervalMs: 100 }),
            makeOpenAgentsOsSignerLayer(),
            makeOpenAgentsOsCompositorLayer(),
            makeOpenAgentsOsVmmLayer(),
            makeRemoteQwen4ClientLayer(),
            makeTransferCoordinatorLayer(),
            makeConversationSearchIndexLayer(path.join(tmpDir, "search.sqlite")),
            makeVerifiedMemoryLedgerLayer(path.join(tmpDir, "memory.jsonl")),
            makePersistentAgentFileStoreLayer({ storeRoot: path.join(tmpDir, "files") }),
            makeSpeculativeCompactionOrchestratorLayer(),
            makeWorktreeScriptGateLayer({ storePath: path.join(tmpDir, "gate.json") })
          )
        )
      )
      await Effect.runPromise(program)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("persists agent stores, verified memory, and sidecar storeIo via in-memory FileSystem with zero disk I/O (#14524)", async () => {
    const mem = makeMemoryFileSystem(
      { "/virtual/repack/repack-q4-01.bin": "bin" },
      ["/virtual/repack"]
    )
    const MetaSchema = Schema.Struct({ model: Schema.String, ready: Schema.Boolean })
    const out = await Effect.runPromise(
      Effect.gen(function*() {
        yield* writeAgentStoreManifestEffect("/virtual/store", {
          storeRoot: "/virtual/store",
          quotaBytes: 1024,
          updatedAtMs: 123
        })
        const manifest = yield* readAgentStoreManifestEffect("/virtual/store")

        yield* appendVerifiedMemoryRecordEffect("/virtual/mem/ledger.jsonl", {
          id: "m1",
          scope: "project",
          key: "stack",
          value: "effect-v4",
          version: 1
        })
        const records = yield* readVerifiedMemoryRecordsEffect("/virtual/mem/ledger.jsonl")

        yield* writeStoreMetadataAtomicEffect("/virtual/sidecar/meta.json", {
          model: "qwen4",
          ready: true
        })
        const meta = yield* readStoreMetadataEffect("/virtual/sidecar/meta.json", MetaSchema)
        const repacks = yield* listRepackCacheFilesEffect("/virtual/repack")
        return { manifest, records, meta, repacks }
      }).pipe(Effect.provide(mem.layer))
    )

    expect(Option.getOrUndefined(out.manifest)).toEqual({
      storeRoot: "/virtual/store",
      quotaBytes: 1024,
      updatedAtMs: 123
    })
    expect(out.records).toHaveLength(1)
    expect(out.records[0]?.value).toBe("effect-v4")
    expect(Option.getOrUndefined(out.meta)).toEqual({ model: "qwen4", ready: true })
    expect(out.repacks).toEqual(["/virtual/repack/repack-q4-01.bin"])
  })
})
