import { describe, expect } from "vitest"
import { Schema } from "effect"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import {
  ReconciliationResultSchema,
  applyWorldCommand,
  computeWorldStateHash,
  createWorldState,
  fromWorldSnapshot,
  joinOrResumePlayer,
  reconcileOfflineQueue,
  type OfflineDeltaQueueEntry,
  type WorldCommand,
  type WorldSimState
} from "./index.ts"

const PIECE_IDS = ["p0", "p1", "p2", "p3", "p4", "p5"] as const
const ITEM_IDS = ["cell", "ore", "seed"] as const
const BUILD_KINDS = ["hab_wall", "solar_panel", "chest"] as const

type EditOp =
  | {
      readonly kind: "PlacePiece"
      readonly pieceId: string
      readonly pieceKind: (typeof BUILD_KINDS)[number]
      readonly x: number
      readonly z: number
    }
  | { readonly kind: "BreakPiece"; readonly pieceId: string }
  | { readonly kind: "ChestPut"; readonly pieceId: string; readonly itemId: string; readonly qty: number }
  | { readonly kind: "ChestTake"; readonly pieceId: string; readonly itemId: string; readonly qty: number }
  | { readonly kind: "ChestToggleLock"; readonly pieceId: string; readonly locked: boolean }

const genPieceId = gen.constantFrom(...PIECE_IDS)
const genItemId = gen.constantFrom(...ITEM_IDS)
const genCoord = gen.int({ min: -4, max: 4 })

const genEditOp = gen.oneOf(
  gen.record({
    kind: gen.constant("PlacePiece" as const),
    pieceId: genPieceId,
    pieceKind: gen.constantFrom(...BUILD_KINDS),
    x: genCoord,
    z: genCoord
  }),
  gen.record({
    kind: gen.constant("BreakPiece" as const),
    pieceId: genPieceId
  }),
  gen.record({
    kind: gen.constant("ChestPut" as const),
    pieceId: genPieceId,
    itemId: genItemId,
    qty: gen.int({ min: 1, max: 3 })
  }),
  gen.record({
    kind: gen.constant("ChestTake" as const),
    pieceId: genPieceId,
    itemId: genItemId,
    qty: gen.int({ min: 1, max: 3 })
  }),
  gen.record({
    kind: gen.constant("ChestToggleLock" as const),
    pieceId: genPieceId,
    locked: gen.bool()
  })
)

const toWorldCommand = (
  op: EditOp,
  actorId: string,
  actorName: string,
  commandId: string,
  wallTimeMs: number
): WorldCommand => {
  switch (op.kind) {
    case "PlacePiece":
      return {
        kind: "PlacePiece",
        commandId,
        actorId,
        actorName,
        wallTimeMs,
        pieceId: op.pieceId,
        pieceKind: op.pieceKind,
        x: op.x,
        z: op.z
      }
    case "BreakPiece":
      return {
        kind: "BreakPiece",
        commandId,
        actorId,
        actorName,
        wallTimeMs,
        pieceId: op.pieceId
      }
    case "ChestPut":
      return {
        kind: "ChestPut",
        commandId,
        actorId,
        actorName,
        wallTimeMs,
        pieceId: op.pieceId,
        itemId: op.itemId,
        itemName: op.itemId,
        qty: op.qty
      }
    case "ChestTake":
      return {
        kind: "ChestTake",
        commandId,
        actorId,
        actorName,
        wallTimeMs,
        pieceId: op.pieceId,
        itemId: op.itemId,
        qty: op.qty
      }
    case "ChestToggleLock":
      return {
        kind: "ChestToggleLock",
        commandId,
        actorId,
        actorName,
        wallTimeMs,
        pieceId: op.pieceId,
        locked: op.locked
      }
  }
}

const makeBaseWorld = (): WorldSimState => {
  let state = createWorldState({
    worldId: "w-pbt-1",
    name: "PBT Frontier",
    seed: "PBT-SEED-1",
    ownerActorId: "host",
    ownerName: "Host",
    inviteCode: "PBT001"
  })
  state = joinOrResumePlayer(state, "guest", "Guest", "pub:guest", 1_700_000_000_000).state
  // Seed one shared chest and one shared wall so Break/Chest ops hit real state frequently.
  state = applyWorldCommand(state, {
    kind: "PlacePiece",
    commandId: "seed-wall",
    actorId: "guest",
    actorName: "Guest",
    wallTimeMs: 1_700_000_000_100,
    pieceId: "p0",
    pieceKind: "hab_wall",
    x: 0,
    z: 0
  }).state
  state = applyWorldCommand(state, {
    kind: "PlacePiece",
    commandId: "seed-chest",
    actorId: "guest",
    actorName: "Guest",
    wallTimeMs: 1_700_000_000_200,
    pieceId: "p1",
    pieceKind: "chest",
    x: 1,
    z: 0
  }).state
  state = applyWorldCommand(state, {
    kind: "ChestPut",
    commandId: "seed-chest-put",
    actorId: "guest",
    actorName: "Guest",
    wallTimeMs: 1_700_000_000_300,
    pieceId: "p1",
    itemId: "cell",
    itemName: "cell",
    qty: 3
  }).state
  return state
}

describe("@openagentsinc/worlds reconciliation property tests (tear)", () => {
  propTest(
    "reconcileOfflineQueue is deterministic, schema-valid, and partitions every offline command",
    property(
      gen.array(genEditOp, { minLength: 0, maxLength: 6 }),
      gen.array(genEditOp, { minLength: 0, maxLength: 6 }),
      (serverOps, offlineOps, cx) => {
        const base = makeBaseWorld()
        const baseRev = base.manifest.worldRev

        let server = base
        serverOps.forEach((op, idx) => {
          const cmd = toWorldCommand(op, "host", "Host", `srv-${idx}`, 1_700_000_001_000 + idx * 100)
          server = applyWorldCommand(server, cmd).state
        })

        const offlineCommands = offlineOps.map((op, idx) =>
          toWorldCommand(op, "guest", "Guest", `off-${idx}`, 1_700_000_002_000 + idx * 100)
        )

        const r1 = reconcileOfflineQueue({
          baseRev,
          baseState: base,
          serverState: server,
          offlineCommands,
          actorId: "guest",
          actorName: "Guest",
          nowMs: 1_700_000_010_000
        })
        const r2 = reconcileOfflineQueue({
          baseRev,
          baseState: base,
          serverState: server,
          offlineCommands,
          actorId: "guest",
          actorName: "Guest",
          nowMs: 1_700_000_010_000
        })

        cx.collect(r1.status)

        // 1. Schema validity
        Schema.decodeUnknownSync(ReconciliationResultSchema)(r1)

        // 2. Exact determinism
        expect(r1.status).toBe(r2.status)
        expect(r1.appliedCommandIds).toEqual(r2.appliedCommandIds)
        expect(r1.conflicts).toEqual(r2.conflicts)
        expect(computeWorldStateHash(fromWorldSnapshot(r1.mergedState))).toBe(
          computeWorldStateHash(fromWorldSnapshot(r2.mergedState))
        )

        // 3. Exact command partition: every offline command is either applied or conflicted, never both.
        const appliedSet = new Set(r1.appliedCommandIds)
        const conflictSet = new Set(r1.conflicts.map((c) => c.commandId))
        expect(appliedSet.size).toBe(r1.appliedCommandIds.length)
        expect(conflictSet.size).toBe(r1.conflicts.length)
        for (const id of appliedSet) {
          expect(conflictSet.has(id)).toBe(false)
        }
        expect(appliedSet.size + conflictSet.size).toBe(offlineCommands.length)
        for (const cmd of offlineCommands) {
          expect(appliedSet.has(cmd.commandId) || conflictSet.has(cmd.commandId)).toBe(true)
        }

        // 4. Status and forked copy invariants
        if (r1.conflicts.length === 0) {
          expect(r1.status).toBe("merged")
          expect(r1.forkedCopySnapshot).toBeUndefined()
        } else {
          expect(r1.status).toBe("conflicts")
          expect(r1.forkedCopySnapshot).toBeDefined()
          expect(r1.forkedCopySnapshot!.manifest.remixedFrom).toBe(server.manifest.worldId)
          expect(r1.forkedCopySnapshot!.manifest.ownerActorId).toBe("guest")
          expect(computeWorldStateHash(fromWorldSnapshot(r1.forkedCopySnapshot!))).toBe(
            computeWorldStateHash(fromWorldSnapshot(r2.forkedCopySnapshot!))
          )
        }
      }
    )
  )

  propTest(
    "reconcileOfflineQueue is invariant to shuffled OfflineDeltaQueueEntry array order with unique seqs",
    property(
      gen.array(genEditOp, { minLength: 1, maxLength: 6 }),
      gen.bool(),
      (offlineOps, reverseOrder) => {
        const base = makeBaseWorld()
        const entries: OfflineDeltaQueueEntry[] = offlineOps.map((op, idx) => ({
          seq: idx + 1,
          worldId: base.manifest.worldId,
          baseRev: base.manifest.worldRev,
          queuedAtMs: 1_700_000_002_000 + idx * 50,
          command: toWorldCommand(op, "guest", "Guest", `q-${idx}`, 1_700_000_002_000 + idx * 50)
        }))

        const permuted = reverseOrder
          ? [...entries].reverse()
          : [...entries.filter((_, i) => i % 2 === 1), ...entries.filter((_, i) => i % 2 === 0)]

        const orderedResult = reconcileOfflineQueue({
          baseRev: base.manifest.worldRev,
          baseState: base,
          serverState: base,
          offlineCommands: entries,
          actorId: "guest",
          actorName: "Guest",
          nowMs: 1_700_000_010_000
        })
        const permutedResult = reconcileOfflineQueue({
          baseRev: base.manifest.worldRev,
          baseState: base,
          serverState: base,
          offlineCommands: permuted,
          actorId: "guest",
          actorName: "Guest",
          nowMs: 1_700_000_010_000
        })

        expect(permutedResult.status).toBe(orderedResult.status)
        expect(permutedResult.appliedCommandIds).toEqual(orderedResult.appliedCommandIds)
        expect(permutedResult.conflicts).toEqual(orderedResult.conflicts)
        expect(computeWorldStateHash(fromWorldSnapshot(permutedResult.mergedState))).toBe(
          computeWorldStateHash(fromWorldSnapshot(orderedResult.mergedState))
        )
      }
    )
  )

  propTest(
    "disjoint non-colliding server and offline placements merge without conflicts or lost pieces",
    property(
      gen.uniqueArray(gen.int({ min: 0, max: 6 }), { minLength: 1, maxLength: 4 }),
      gen.uniqueArray(gen.int({ min: 0, max: 6 }), { minLength: 1, maxLength: 4 }),
      (serverSlots, offlineSlots) => {
        const base = makeBaseWorld()
        const baseRev = base.manifest.worldRev
        let server = base

        for (const slot of serverSlots) {
          server = applyWorldCommand(server, {
            kind: "PlacePiece",
            commandId: `srv-slot-${slot}`,
            actorId: "host",
            actorName: "Host",
            wallTimeMs: 1_700_000_001_000 + slot * 100,
            pieceId: `srv-${slot}`,
            pieceKind: "hab_wall",
            x: -3 - slot,
            z: -3
          }).state
        }

        const offlineCommands: WorldCommand[] = offlineSlots.map((slot) => ({
          kind: "PlacePiece",
          commandId: `off-slot-${slot}`,
          actorId: "guest",
          actorName: "Guest",
          wallTimeMs: 1_700_000_002_000 + slot * 100,
          pieceId: `off-${slot}`,
          pieceKind: "solar_panel",
          x: 3 + slot,
          z: 3
        }))

        const result = reconcileOfflineQueue({
          baseRev,
          baseState: base,
          serverState: server,
          offlineCommands,
          actorId: "guest",
          actorName: "Guest",
          nowMs: 1_700_000_010_000
        })

        expect(result.status).toBe("merged")
        expect(result.conflicts).toEqual([])
        expect(result.appliedCommandIds).toEqual(offlineCommands.map((c) => c.commandId))
        expect(result.forkedCopySnapshot).toBeUndefined()

        const pieceIds = new Set(result.mergedState.pieces.map((p) => p.id))
        for (const slot of serverSlots) {
          expect(pieceIds.has(`srv-${slot}`)).toBe(true)
        }
        for (const slot of offlineSlots) {
          expect(pieceIds.has(`off-${slot}`)).toBe(true)
        }
      }
    )
  )

  propTest(
    "conflicting offline placements preserve every offline placement in the forked copy",
    property(
      gen.uniqueArray(gen.int({ min: 0, max: 5 }), { minLength: 1, maxLength: 4 }),
      gen.int({ min: 0, max: 5 }),
      (offlineSlots, collidingIdx) => {
        const base = makeBaseWorld()
        const baseRev = base.manifest.worldRev
        const collidedSlot = offlineSlots[collidingIdx % offlineSlots.length]!

        // Server places a piece with the same pieceId as one of the offline placements.
        const server = applyWorldCommand(base, {
          kind: "PlacePiece",
          commandId: `srv-collide-${collidedSlot}`,
          actorId: "host",
          actorName: "Host",
          wallTimeMs: 1_700_000_001_000,
          pieceId: `shared-${collidedSlot}`,
          pieceKind: "hab_wall",
          x: 2 + collidedSlot,
          z: 2
        }).state

        const offlineCommands: WorldCommand[] = offlineSlots.map((slot) => ({
          kind: "PlacePiece",
          commandId: `off-shared-${slot}`,
          actorId: "guest",
          actorName: "Guest",
          wallTimeMs: 1_700_000_002_000 + slot * 100,
          pieceId: `shared-${slot}`,
          pieceKind: "solar_panel",
          x: 2 + slot,
          z: 2
        }))

        const result = reconcileOfflineQueue({
          baseRev,
          baseState: base,
          serverState: server,
          offlineCommands,
          actorId: "guest",
          actorName: "Guest",
          nowMs: 1_700_000_010_000
        })

        expect(result.status).toBe("conflicts")
        expect(result.conflicts.some((c) => c.targetId === `shared-${collidedSlot}` && c.kind === "piece_exists")).toBe(
          true
        )
        expect(result.forkedCopySnapshot).toBeDefined()

        const forkPieces = new Map(result.forkedCopySnapshot!.pieces.map((p) => [p.id, p]))
        for (const slot of offlineSlots) {
          const piece = forkPieces.get(`shared-${slot}`)
          expect(piece).toBeDefined()
          expect(piece!.kind).toBe("solar_panel")
          expect(piece!.ownerActorId).toBe("guest")
        }
      }
    )
  )
})
