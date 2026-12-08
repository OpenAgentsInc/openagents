import { describe, expect, it } from "vitest"
import { Schema } from "effect"
import {
  CURRENT_PROTOCOL_VERSION,
  CURRENT_SCHEMA_VERSION,
  ClientWireMessageSchema,
  DEFAULT_GENERATOR_VERSION,
  LATEST_GENERATOR_VERSION,
  MIN_SUPPORTED_PROTOCOL_VERSION,
  PROTOCOL_CAPABILITIES,
  SNAPSHOT_MIGRATIONS,
  V1_BASELINE_CAPABILITIES,
  WelcomeMessageSchema,
  buildTerrainGeometry,
  computeTerrainDigest,
  computeWorldStateHash,
  createWorldState,
  createZipArchive,
  decodeE3dWorldZip,
  encodeE3dWorldZip,
  fromWorldSnapshot,
  generateWorldLayout,
  getTerrainGenerator,
  importWorldZip,
  migrateWorldManifest,
  migrateWorldSnapshot,
  negotiateProtocol,
  runSnapshotMigrations,
  sampleTerrainHeight,
  toWorldSnapshot,
  type SnapshotMigrationStep
} from "./index.ts"

const makeLegacyV1Snapshot = () => ({
  manifest: {
    worldId: "w-legacy-v1",
    name: "Legacy Mars Outpost",
    seed: "MARS-42",
    generatorVersion: 1,
    schemaVersion: 1,
    worldRev: 7,
    modPackId: "vanilla-mars",
    accessState: "open",
    nightMode: true,
    autoOwnership: true,
    triggersPaused: false,
    remixedFrom: "mars-42-frontier",
    ownerActorId: "owner_1",
    ownerName: "Captain",
    inviteCode: "LEG142",
    createdAtMs: 1700000000000,
    updatedAtMs: 1700000100000
  },
  tick: 420,
  nextAuditSeq: 3,
  pieces: [
    {
      id: "p-hab-1",
      kind: "hab_wall",
      x: -4,
      y: 0,
      z: 2,
      rotY: 0,
      ownerActorId: "owner_1",
      ownerName: "Captain",
      createdAtMs: 1700000001000
    },
    {
      id: "p-chest-1",
      kind: "chest",
      x: 2,
      y: 0,
      z: 1,
      rotY: 1.57,
      ownerActorId: "builder_1",
      ownerName: "Builder",
      createdAtMs: 1700000002000,
      colorHex: "#38e8ff"
    }
  ],
  chests: [
    {
      pieceId: "p-chest-1",
      label: "Outpost Vault",
      ownerActorId: "builder_1",
      ownerName: "Builder",
      locked: true,
      items: [
        { itemId: "battery_cell", name: "Battery Cell", qty: 9 },
        { itemId: "power_core", name: "Power Core", qty: 3 }
      ]
    }
  ],
  members: [
    {
      actorId: "owner_1",
      displayName: "Captain",
      pubKey: "ed25519:owner1",
      role: "owner",
      joinedAtMs: 1700000000000
    },
    {
      actorId: "builder_1",
      displayName: "Builder",
      pubKey: "ed25519:builder1",
      role: "co_owner",
      joinedAtMs: 1700000001500
    }
  ],
  bans: [
    {
      actorId: "griefer_9",
      pubKey: "ed25519:griefer9",
      displayName: "Griefer",
      bannedBy: "owner_1",
      reason: "Unauthorized break",
      bannedAtMs: 1700000050000
    }
  ],
  claims: [
    {
      id: "claim-base",
      label: "Main Dome",
      ownerActorId: "owner_1",
      ownerName: "Captain",
      x0: -6,
      y0: -2,
      z0: -6,
      x1: 6,
      y1: 8,
      z1: 6,
      noBreak: true,
      noPlace: true,
      noChestLoot: true,
      allowedActors: ["builder_1"]
    }
  ],
  auditLog: [
    {
      seq: 1,
      wallTimeMs: 1700000001000,
      tick: 12,
      actorId: "owner_1",
      actorName: "Captain",
      action: "PlacePiece",
      targetId: "p-hab-1",
      x: -4,
      y: 0,
      z: 2,
      summary: "Captain placed hab_wall",
      beforeJson: "null",
      afterJson: '{"id":"p-hab-1"}',
      undone: false
    },
    {
      seq: 2,
      wallTimeMs: 1700000002000,
      tick: 24,
      actorId: "builder_1",
      actorName: "Builder",
      action: "PlacePiece",
      targetId: "p-chest-1",
      x: 2,
      y: 0,
      z: 1,
      summary: "Builder placed chest",
      beforeJson: "null",
      afterJson: '{"id":"p-chest-1"}',
      undone: false
    }
  ],
  players: [
    {
      actorId: "owner_1",
      displayName: "Captain",
      role: "owner",
      x: 0,
      y: 0,
      z: 3.2,
      vx: 0,
      vy: 0,
      vz: 0,
      yaw: 0,
      grounded: true,
      connected: false,
      inReconnectHold: false,
      inventory: [{ itemId: "solar_shard", name: "Solar Shard", qty: 5 }]
    }
  ],
  streamChat: [
    {
      id: "chat-1",
      source: "demo",
      channel: "live",
      sender: "Viewer",
      text: "Great base!",
      wallTimeMs: 1700000090000
    }
  ]
})

describe("@openagentsinc/worlds — Protocol Negotiation, Schema Migrations & Generator Determinism", () => {
  it("negotiates protocol versions cleanly across v1 (omitted/explicit), v2, future v3, and unsupported versions", () => {
    expect(MIN_SUPPORTED_PROTOCOL_VERSION).toBe(1)
    expect(CURRENT_PROTOCOL_VERSION).toBe(2)
    expect(CURRENT_SCHEMA_VERSION).toBe(2)
    expect(PROTOCOL_CAPABILITIES).toContain("compat-negotiation")

    // Legacy v1 client omitting protocolVersion & capabilities
    const legacyHello = Schema.decodeUnknownSync(ClientWireMessageSchema)({
      type: "Hello",
      worldId: "w-1",
      actorId: "v1_legacy",
      displayName: "Legacy",
      pubKey: "ed25519:legacy"
    })
    expect(legacyHello.type).toBe("Hello")
    const legacyNeg = negotiateProtocol()
    expect(legacyNeg.ok).toBe(true)
    expect(legacyNeg.clientProtocolVersion).toBe(1)
    expect(legacyNeg.negotiatedProtocolVersion).toBe(1)
    expect(legacyNeg.serverProtocolVersion).toBe(CURRENT_PROTOCOL_VERSION)
    expect(legacyNeg.compatMode).toBe("client_older")
    expect(legacyNeg.compatNotice).toBeTruthy()
    expect(legacyNeg.capabilities).toEqual([...V1_BASELINE_CAPABILITIES])

    // Explicit v1 client
    const explicitV1 = negotiateProtocol({
      protocolVersion: 1,
      capabilities: ["resume-token", "audit-query", "schema-v2"]
    })
    expect(explicitV1.ok).toBe(true)
    expect(explicitV1.negotiatedProtocolVersion).toBe(1)
    expect(explicitV1.capabilities).toEqual(["resume-token", "audit-query"])

    // Current v2 client
    const exactV2 = negotiateProtocol({
      protocolVersion: CURRENT_PROTOCOL_VERSION,
      capabilities: [...PROTOCOL_CAPABILITIES]
    })
    expect(exactV2.ok).toBe(true)
    expect(exactV2.compatMode).toBe("exact")
    expect(exactV2.compatNotice).toBeUndefined()
    expect(exactV2.capabilities).toEqual([...PROTOCOL_CAPABILITIES])

    // Future v3 client with unknown non-critical fields & unknown capabilities
    const futureHello = Schema.decodeUnknownSync(ClientWireMessageSchema)({
      type: "Hello",
      worldId: "w-1",
      actorId: "v3_future",
      displayName: "Future",
      pubKey: "ed25519:future",
      protocolVersion: 3,
      capabilities: ["schema-v2", "resume-token", "future-voice-v3"],
      unknownFutureField: { nested: true }
    })
    expect(futureHello.type).toBe("Hello")
    const futureNeg = negotiateProtocol({
      protocolVersion: 3,
      capabilities: ["schema-v2", "resume-token", "future-voice-v3"]
    })
    expect(futureNeg.ok).toBe(true)
    expect(futureNeg.negotiatedProtocolVersion).toBe(CURRENT_PROTOCOL_VERSION)
    expect(futureNeg.compatMode).toBe("client_newer")
    expect(futureNeg.compatNotice).toContain("v2")
    expect(futureNeg.capabilities).toEqual(["schema-v2", "resume-token"])

    // Unsupported version
    const unsupported = negotiateProtocol({ protocolVersion: 0 })
    expect(unsupported.ok).toBe(false)
    expect(unsupported.compatMode).toBe("unsupported")
    expect(unsupported.rejectReason).toContain("Unsupported protocol version")

    // WelcomeMessageSchema backward compatibility (both legacy v1 Welcome and v2 Welcome)
    const snap = toWorldSnapshot(
      createWorldState({
        worldId: "w-wel",
        name: "Welcome Test",
        seed: "MARS-42",
        ownerActorId: "owner_1",
        ownerName: "Owner",
        inviteCode: "WEL123"
      })
    )
    const v1Welcome = Schema.decodeUnknownSync(WelcomeMessageSchema)({
      type: "Welcome",
      actorId: "a1",
      role: "builder",
      resumeToken: "tok",
      sessionGen: 1,
      resumed: false,
      snapshot: snap
    })
    expect(v1Welcome.protocolVersion).toBeUndefined()

    const v2Welcome = Schema.decodeUnknownSync(WelcomeMessageSchema)({
      type: "Welcome",
      actorId: "a1",
      role: "builder",
      resumeToken: "tok",
      sessionGen: 1,
      resumed: false,
      snapshot: snap,
      protocolVersion: 2,
      serverProtocolVersion: 2,
      capabilities: [...PROTOCOL_CAPABILITIES],
      compatNotice: undefined,
      futureServerMeta: "ignored-cleanly"
    })
    expect(v2Welcome.protocolVersion).toBe(2)
    expect(v2Welcome.serverProtocolVersion).toBe(2)
  })

  it("upcasts legacy v1 snapshots cleanly to v2 with zero data loss and supports N -> N+1 chains", () => {
    const legacy = makeLegacyV1Snapshot()
    const frozenInputJson = JSON.stringify(legacy)

    const { snapshot, report } = migrateWorldSnapshot(legacy)

    // Pure: original input was not mutated
    expect(JSON.stringify(legacy)).toBe(frozenInputJson)

    // Report and manifest checks
    expect(report.sourceSchemaVersion).toBe(1)
    expect(report.targetSchemaVersion).toBe(CURRENT_SCHEMA_VERSION)
    expect(report.appliedVersions).toEqual([2])
    expect(report.migrated).toBe(true)
    expect(report.futureVersionClamped).toBe(false)

    expect(snapshot.manifest.schemaVersion).toBe(2)
    expect(snapshot.manifest.migratedFromSchemaVersion).toBe(1)
    expect(snapshot.manifest.generatorVersion).toBe(1)
    expect(snapshot.manifest.terrainDigest).toBe(computeTerrainDigest("MARS-42", 1))

    // Zero lost entities
    expect(snapshot.pieces).toEqual(legacy.pieces)
    expect(snapshot.chests).toEqual(legacy.chests)
    expect(snapshot.members).toEqual(legacy.members)
    expect(snapshot.bans).toEqual(legacy.bans)
    expect(snapshot.claims).toEqual(legacy.claims)
    expect(snapshot.auditLog).toEqual(legacy.auditLog)
    expect(snapshot.players).toEqual(legacy.players)
    expect(snapshot.streamChat).toEqual(legacy.streamChat)
    expect(snapshot.tick).toBe(legacy.tick)
    expect(snapshot.nextAuditSeq).toBe(legacy.nextAuditSeq)

    // Idempotent when run again on v2 snapshot
    const second = migrateWorldSnapshot(snapshot)
    expect(second.report.migrated).toBe(false)
    expect(second.report.appliedVersions).toEqual([])
    expect(computeWorldStateHash(fromWorldSnapshot(second.snapshot))).toBe(
      computeWorldStateHash(fromWorldSnapshot(snapshot))
    )

    // Minimal legacy v1 snapshot missing optional newer fields
    const minimalV1 = {
      manifest: {
        worldId: "w-min-v1",
        name: "Minimal V1",
        seed: "MARS-42",
        schemaVersion: 1,
        ownerActorId: "o1",
        ownerName: "Owner",
        inviteCode: "MIN001",
        createdAtMs: 1700000000000
      },
      pieces: legacy.pieces,
      auditLog: legacy.auditLog
    }
    const minMigrated = migrateWorldSnapshot(minimalV1)
    expect(minMigrated.snapshot.manifest.schemaVersion).toBe(2)
    expect(minMigrated.snapshot.manifest.generatorVersion).toBe(DEFAULT_GENERATOR_VERSION)
    expect(minMigrated.snapshot.nextAuditSeq).toBe(3)
    expect(minMigrated.snapshot.streamChat).toEqual([])
    expect(minMigrated.snapshot.pieces).toHaveLength(2)

    // Extensible N -> N+1 upcaster chain (1 -> 2 -> 3)
    const v2ToV3: SnapshotMigrationStep = {
      fromVersion: 2,
      toVersion: 3,
      description: "Test N -> N+1 chain step",
      upcast: (raw) => {
        const cloned = structuredClone(raw)
        const manifest = cloned.manifest as Record<string, unknown>
        manifest.schemaVersion = 3
        return cloned
      }
    }
    const chained = runSnapshotMigrations(legacy, {
      steps: [...SNAPSHOT_MIGRATIONS, v2ToV3],
      targetVersion: 3
    })
    expect(chained.report.appliedVersions).toEqual([2, 3])
    expect(chained.snapshot.manifest.schemaVersion).toBe(3)
    expect(chained.snapshot.manifest.generatorVersion).toBe(1)
    expect(chained.snapshot.pieces).toEqual(legacy.pieces)

    // Missing chain step throws descriptive error
    expect(() =>
      runSnapshotMigrations(legacy, { steps: SNAPSHOT_MIGRATIONS, targetVersion: 3 })
    ).toThrow(/Missing world schema migration step from v2 to v3/)

    // Forward-compat decoding of future v3 snapshot with unknown additive fields
    const futureV3 = {
      ...structuredClone(snapshot),
      manifest: {
        ...snapshot.manifest,
        schemaVersion: 3,
        futureWeatherSeed: "storm-99"
      },
      futureTelemetry: { fps: 60 }
    }
    const clamped = migrateWorldSnapshot(futureV3)
    expect(clamped.report.futureVersionClamped).toBe(true)
    expect(clamped.snapshot.pieces).toEqual(legacy.pieces)

    // Standalone manifest upcast
    const manifestUpcast = migrateWorldManifest(legacy.manifest)
    expect(manifestUpcast.report.migrated).toBe(true)
    expect(manifestUpcast.manifest.schemaVersion).toBe(2)
    expect(manifestUpcast.manifest.generatorVersion).toBe(1)
    expect(manifestUpcast.manifest.terrainDigest).toBe(computeTerrainDigest("MARS-42", 1))
  })

  it("imports and upcasts legacy v1 .e3dworld.zip archives (full and split-file) without data loss", () => {
    const legacy = makeLegacyV1Snapshot()
    const enc = new TextEncoder()
    const json = (v: unknown) => enc.encode(JSON.stringify(v, null, 2))

    // Historical v1 .e3dworld.zip with snapshot.json
    const legacyZip = createZipArchive([
      { name: "manifest.json", data: json(legacy.manifest) },
      { name: "snapshot.json", data: json(legacy) },
      { name: "chunks.json", data: json({ seed: legacy.manifest.seed, pieces: legacy.pieces }) },
      { name: "chests.json", data: json(legacy.chests) },
      { name: "claims.json", data: json(legacy.claims) },
      { name: "members.json", data: json({ members: legacy.members, bans: legacy.bans }) },
      { name: "audit.json", data: json(legacy.auditLog) }
    ])

    const imported = importWorldZip(legacyZip)
    expect(imported.report.sourceSchemaVersion).toBe(1)
    expect(imported.report.targetSchemaVersion).toBe(2)
    expect(imported.report.migrated).toBe(true)
    expect(imported.snapshot.manifest.generatorVersion).toBe(1)
    expect(imported.snapshot.pieces).toEqual(legacy.pieces)
    expect(imported.snapshot.chests).toEqual(legacy.chests)
    expect(imported.snapshot.claims).toEqual(legacy.claims)
    expect(imported.snapshot.members).toEqual(legacy.members)
    expect(imported.snapshot.bans).toEqual(legacy.bans)
    expect(imported.snapshot.auditLog).toEqual(legacy.auditLog)

    // decodeE3dWorldZip delegates to importWorldZip
    const decoded = decodeE3dWorldZip(legacyZip)
    expect(decoded.manifest.schemaVersion).toBe(CURRENT_SCHEMA_VERSION)
    expect(decoded.pieces).toEqual(legacy.pieces)

    // Split-file legacy archive without snapshot.json
    const splitLegacyZip = createZipArchive([
      { name: "manifest.json", data: json(legacy.manifest) },
      { name: "chunks.json", data: json({ seed: legacy.manifest.seed, pieces: legacy.pieces }) },
      { name: "chests.json", data: json(legacy.chests) },
      { name: "claims.json", data: json(legacy.claims) },
      { name: "members.json", data: json({ members: legacy.members, bans: legacy.bans }) },
      { name: "audit.json", data: json(legacy.auditLog) }
    ])
    const splitImported = importWorldZip(splitLegacyZip)
    expect(splitImported.report.migrated).toBe(true)
    expect(splitImported.snapshot.manifest.schemaVersion).toBe(2)
    expect(splitImported.snapshot.manifest.generatorVersion).toBe(1)
    expect(splitImported.snapshot.pieces).toEqual(legacy.pieces)
    expect(splitImported.snapshot.chests).toEqual(legacy.chests)
    expect(splitImported.snapshot.claims).toEqual(legacy.claims)
    expect(splitImported.snapshot.members).toEqual(legacy.members)
    expect(splitImported.snapshot.bans).toEqual(legacy.bans)
    expect(splitImported.snapshot.auditLog).toEqual(legacy.auditLog)

    // Re-encoding migrated world produces a clean v2 archive
    const v2Zip = encodeE3dWorldZip(imported.snapshot)
    const roundTripped = importWorldZip(v2Zip)
    expect(roundTripped.report.migrated).toBe(false)
    expect(roundTripped.snapshot.manifest.schemaVersion).toBe(2)
    expect(computeWorldStateHash(fromWorldSnapshot(roundTripped.snapshot))).toBe(
      computeWorldStateHash(fromWorldSnapshot(imported.snapshot))
    )
  })

  it("preserves bit-identical generatorVersion=1 terrain determinism alongside newer generator versions", () => {
    expect(getTerrainGenerator(1).version).toBe(1)
    expect(getTerrainGenerator(LATEST_GENERATOR_VERSION).version).toBe(2)

    const sampleCoords: ReadonlyArray<readonly [number, number]> = [
      [0, 0],
      [5, -3],
      [14.5, -9.2],
      [-20, 15],
      [25, -22],
      [18, 18]
    ]

    const v1HeightsA = sampleCoords.map(([x, z]) => sampleTerrainHeight("MARS-42", x, z, 1))
    const v1HeightsB = sampleCoords.map(([x, z]) => sampleTerrainHeight("MARS-42", x, z))
    expect(v1HeightsA).toEqual(v1HeightsB)
    // Central plateau stays perfectly flat (handles IEEE 754 -0 from negativeNoise * 0)
    expect(Math.abs(v1HeightsA[0]!)).toBe(0)
    expect(Math.abs(v1HeightsA[1]!)).toBe(0)

    const v1Digest = computeTerrainDigest("MARS-42", 1)
    expect(v1Digest).toBe("F33C1D3D")
    expect(v1HeightsA.slice(2, 5)).toEqual([0.265, 0.599, 0.447])
    const v1Layout = generateWorldLayout("MARS-42", 1)
    const v1GeoA = buildTerrainGeometry("MARS-42", 16, 4, false, 1)
    const v1GeoB = buildTerrainGeometry("MARS-42", 16, 4, false, 1)
    expect(v1Layout.generatorVersion).toBe(1)
    expect(v1Layout.terrainDigest).toBe(v1Digest)
    expect(Array.from(v1GeoA.vertices)).toEqual(Array.from(v1GeoB.vertices))

    // Generator v2 routes to distinct deterministic terrain while keeping v1 untouched
    const v2Digest = computeTerrainDigest("MARS-42", 2)
    const v2Layout = generateWorldLayout("MARS-42", 2)
    const v2Geo = buildTerrainGeometry("MARS-42", 16, 4, false, 2)
    expect(v2Layout.generatorVersion).toBe(2)
    expect(v2Layout.terrainDigest).toBe(v2Digest)
    expect(v2Digest).not.toBe(v1Digest)
    expect(Math.abs(sampleTerrainHeight("MARS-42", 0, 0, 2))).toBe(0)
    expect(Array.from(v2Geo.vertices)).not.toEqual(Array.from(v1GeoA.vertices))

    // Calling v2 never alters v1 heights or digest
    expect(computeTerrainDigest("MARS-42", 1)).toBe(v1Digest)
    expect(sampleCoords.map(([x, z]) => sampleTerrainHeight("MARS-42", x, z, 1))).toEqual(v1HeightsA)

    // Migrating a v1 world keeps generatorVersion pinned to 1 so terrain never shifts
    const migrated = migrateWorldSnapshot(makeLegacyV1Snapshot())
    expect(migrated.snapshot.manifest.generatorVersion).toBe(1)
    expect(migrated.snapshot.manifest.terrainDigest).toBe(v1Digest)
  })
})
