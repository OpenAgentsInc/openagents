# Everglade and Metaverse Engine architecture

Everglade is a real-time action MMORPG on the D&D 5E System Reference Document (SRD 5.2.1), written in Coax on the OpenAgents Metaverse Engine. This page maps every system today and the target shape from the [AAA audit](../../docs/audits/2026-11-11-everglade-aethyr-aaa-audit.md) (tracker `#13257`). Bounded contexts and service contracts across the monorepo live in [docs/architecture/contexts.md](../../docs/architecture/contexts.md). Program decisions live in [docs/decisions/](../../docs/decisions/).

```mermaid
flowchart LR
  Host["Platform Host (aethyr-host-v1)<br/>WebGPU / Metal / Vulkan"] <--> Client["Everglade Client (Coax)<br/>Prediction, Camera, HUD, Draw Lists"]
  Client -- "HTTPS: auth, directory, seat ticket" --> API["Backend API (C + PostgreSQL)<br/>Auth, Placement, Checkpoints, Ledger"]
  Client <-->|"WebTransport / WebSocket<br/>Inputs, Casts / Row Deltas, Cues"| Room["Authoritative Room / Zone Server (Coax)<br/>Fixed Step, SRD Rules, Rewind, Interest"]
  Room -- "Fenced writes & outbox" --> API
  Client -. "Shared deterministic step, wire & world" .- Room
```

## Systems

- **Client.** Compiles to WebAssembly for the browser and native code for Apple/Linux hosts. Runs local input prediction and reconciliation against server snapshots, drives the follow camera and HUD, and emits draw lists. The client is `metaverse/everglade/client/` (its entry `client.coax`); the web app keeps only the page's C face (`metaverse/web/everglade2-face.c`) and builds it as `build/everglade2.wasm` ([0001](../../docs/decisions/0001-one-game.md)).
- **Server (room / zone).** Authoritative fixed-step simulation (`coax/web/room/`). Clamps and steps player inputs with server-clock input credit, runs SRD combat and AI, rewinds hit tests within a bounded history, and replicates state. Today Everglade runs as `.e2` inside the 16-seat room binary (`EG_SEATS :: 16`); P1 extracts `metaverse/everglade/server/` and P2 scales zones to 150 players on dynamic tables ([0003](../../docs/decisions/0003-150-a-zone.md)).
- **Backend API.** Single C service (`coax/web/api/`) backed by PostgreSQL. Authenticates players, tracks live room shards, signs seat tickets, and stores character state and analytics.
- **Host contract (`aethyr-host-v1`).** Versioned C boundary (`metaverse/engine/host/README.md`) between a deterministic Coax realm and platform effects (GPU, audio, input, sockets, asset packs). Browser WebGPU (`coax/web/host.js`), Apple Metal (`metaverse/engine/host/apple/PageHost.m`) and Linux Vulkan (`metaverse/engine/host/vulkan/`) implement the same contract; P6 moves pass ordering onto `metaverse/engine/render/graph/passes.coax`.
- **World model and engine.** Integer-nanosecond fixed loop (`metaverse/engine/core/loop.coax`), deterministic math/RNG, generation-checked entity store (`metaverse/engine/core/entity.coax`), broadphase (`metaverse/engine/physics/sim/broad.coax`), 64 m streaming cells (`metaverse/engine/world/cells.coax`), terrain tiles (`metaverse/engine/world/terrain-tile.coax`), and paged VPK3 asset packs (`metaverse/engine/editor/`). Zones become streamed data rather than separate Wasm pages ([0002](../../docs/decisions/0002-zones-as-data.md)).
- **Rules and abilities.** SRD 5.2.1 rules and timing profile (`metaverse/rules/srd/`). Spells execute bounded effect steps; P3 unifies spells, class features, resources and lasting effects on `Ability` and `Aura` records with stable content IDs ([0004](../../docs/decisions/0004-abilities-as-records.md)).
- **Replication.** Row replication (`metaverse/engine/net/` and `coax/web/room/room-interest.coax`) uses acknowledged delta baselines, priority accumulators, per-link congestion budgets, 110 m / 130 m interest hysteresis, and class-aware backpressure over WebTransport datagrams (`wt.c`) or WebSocket (`ws.c`). The guard and the monsters are rows (`WK_GUARD`, `WK_MONSTER`, #13276); the familiar's `m2` is the last text snapshot beside the rows and moves next.
- **Persistence.** Rooms fence stale writers with owner generations and exact receipts (`room-checkpoint.coax`), pausing play if persistence lag hits 30 s. A character that travels between zone owners, or comes back after a restart, carries what a fight left on it in that capture: its turn, its Concentration and each lasting effect with the ticks it had left (`metaverse/rules/srd/aura-carry.coax`, `docs/protocol/character-checkpoint-v3.md`, #13282). P4 expands vitals-only checkpoints into the full server character record and wires rewards through the idempotent item ledger (`0130_item_ledger.sql`).

## Where it lives

| System | Folder | Key files |
| --- | --- | --- |
| Game modules, HUD & shared zones | `everglade/` | `metaverse/everglade/zone.coax`, `metaverse/everglade/features.coax`, `metaverse/everglade/hud/class-bar.coax`, `metaverse/everglade/mounts.coax` |
| Client & shared step | `metaverse/everglade/client/`, `metaverse/everglade/shared/`, `metaverse/everglade/scene/`, `metaverse/everglade/world/` | `metaverse/everglade/client/client.coax`, `metaverse/everglade/client/net.coax`, `metaverse/everglade/shared/everglade-step.coax`, `metaverse/everglade/shared/everglade-wire.coax`, `metaverse/everglade/world/meadow.coax` |
| Authoritative room server (moving in P1) | `metaverse/everglade/server/` (the game), `coax/web/room/` (host, transport, relay) | `metaverse/everglade/server/seat.coax`, `metaverse/everglade/server/seats.coax`, `metaverse/everglade/server/input.coax`, `metaverse/everglade/server/casts.coax`, `metaverse/everglade/server/tick.coax`, `metaverse/everglade/server/send.coax`, `metaverse/everglade/server/creatures.coax`, `coax/web/room/room.coax`, `coax/web/room/wt.c` |
| Backend API & SQL schema | `coax/web/api/` | `coax/web/api/api.c`, `coax/web/api/rooms.c`, `coax/web/api/seats.c`, `coax/web/api/player.c`, `coax/web/api/npc.c`, `coax/web/api/migrations/0130_item_ledger.sql` |
| Host contract & platform hosts | `metaverse/engine/host/`, `coax/web/`, `apps/everglade-desktop/` | `metaverse/engine/host/README.md`, `metaverse/engine/host/conformance.coax`, `coax/web/host.js`, `metaverse/engine/host/apple/PageHost.m`, `apps/everglade-desktop/desktop.coax` |
| Engine core, physics & world streaming | `metaverse/engine/`, `metaverse/engine/world/`, `metaverse/engine/physics/sim/` | `metaverse/engine/core/loop.coax`, `metaverse/engine/core/entity.coax`, `metaverse/engine/core/world.coax`, `metaverse/engine/core/spatial.coax`, `metaverse/engine/move/walk.coax`, `metaverse/engine/physics/sim/broad.coax`, `metaverse/engine/world/cells.coax`, `metaverse/engine/world/terrain-tile.coax` |
| Renderer, shaders & asset packs | `metaverse/engine/render/`, `metaverse/worlds/gpu/`, `metaverse/engine/editor/` | `metaverse/engine/render/graph/passes.coax`, `metaverse/engine/editor/pack.coax` |
| Replication, wire & lag compensation | `metaverse/engine/net/`, `coax/web/room/` | `metaverse/engine/net/README.md`, `metaverse/engine/net/grid.coax`, `metaverse/engine/net/predict.coax`, `metaverse/engine/net/interp.coax`, `metaverse/engine/net/latency.coax`, `coax/web/room/room-interest.coax`, `coax/web/room/room-ticket.coax` |
| SRD rules & combat | `metaverse/rules/srd/` | `metaverse/rules/srd/engine.coax`, `metaverse/rules/srd/battle.coax`, `metaverse/rules/srd/more.coax` |
| Persistence & checkpoints | `coax/web/room/`, `coax/web/api/` | `coax/web/room/room-checkpoint.coax`, `coax/web/room/room-vitals.coax`, `coax/web/api/player.c` |
| Architecture gates | `coax/web/` | `coax/web/tools-check.coax`, `coax/web/release.sh` (`tools-check`, `everglade-parity`, `wire-check`, `layer-check`) |
