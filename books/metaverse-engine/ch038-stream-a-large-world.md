# 38. Stream a large world

> **Status: unimplemented — design draft.** This chapter's complete teaching
> and broader large-world host qualification remain unfinished. Historical
> #12847 already implemented [cells](../../metaverse-engine/world/cells.coax): residency rings,
> hysteresis, fixed-tick completion admission, sleeping bodies, stable IDs,
> edge checks, persistence and floating origin. It did not qualify an
> activated large-world realm. #12990 adds resource-cost manifests and actual
> shared-loader adoption; current component evidence is linked from
> [world ownership](../../metaverse-engine/world/README.md). Existing code is not absent merely
> because this chapter remains a draft.

A realm the size of a town fits in memory; a realm the size of a continent,
or a solar system, does not. Streaming decides which parts of the world are
loaded, which are simulated at full rate, which are drawn in detail, and
which are only known to exist, and it changes those decisions as the player
moves without a hitch, a pop or a different simulation result.

## What this chapter teaches

- World cells and their content-hashed packs.
- Interest: distance rings for loading, simulating and drawing, with
  hysteresis.
- A floating origin, so far positions stay precise.
- Sleeping and waking physics at a cell's edge.
- Loading on a budget, ahead of need, without blocking a frame.

## The method

Cells are squares (or cubes) of side `L` keyed by integer coordinates
`c = ⌊x / L⌋`. Each cell has a state, and the player's position sets the
target state by ring:

```jai
target(c) = draw     if d(c) ≤ R_draw
          = simulate if d(c) ≤ R_sim
          = resident if d(c) ≤ R_load
          = absent
R_draw ≤ R_sim ≤ R_load
```

A cell changes state only when the target has differed for a movement of
`h` metres (hysteresis), so walking along a ring's edge does not thrash.
Loads are requested at `R_load + v · t_load`, the distance the player can
cover in the measured load time, and taken against chapter 16's pack-byte
and memory budgets; a refused load is reported and retried, never half
applied.

Positions are stored in f64 world metres or as `(cell, offset)` pairs; the
camera subtracts its own centre in f64 before anything reaches f32, so a
hull plate and a planet's orbit draw with the same camera.

A cell leaving `simulate` puts its bodies to sleep with their state saved;
entering wakes them from that state. Bodies near the edge belong to exactly
one cell (by centre of mass), and contacts across an edge are resolved by
the cell that owns the lower ID, so the result does not depend on load
order.

## What exists today

- apps/metaverse-web/old/v1/everglade-lod.coax:
  small props drawn within `LOD_NEAR` 52 m, shrubs within `LOD_FAR` 72 m, a
  phone at 0.7 of those, re-chosen only after the eye moves `LOD_STEP`
  2.5 m.
- [metaverse-engine/cam/spacecam.coax](../../metaverse-engine/cam/spacecam.coax): a floating-origin
  camera in f64 with zoom over twelve decades, checked by "a hull at 5 AU
  draws to the pixel".
- [metaverse-engine/physics/sim/rigid.coax](../../metaverse-engine/physics/sim/rigid.coax): island sleep (`SLEEP_LINEAR`,
  `SLEEP_TIME`) that streaming reuses at cell edges.
- [coax/web/host.js](../../coax/web/host.js): one streamed pack per page with
  progress messages (605), and later assets (sounds, particles, fonts)
  fetched after the first frame.
- [metaverse-engine/world/cells.coax](../../metaverse-engine/world/cells.coax): the existing streamed-cell
  policy, stable sleeping stores and edge/save checks from #12847.
- [Resource-cost components](../../metaverse-engine/world/README.md): source-derived RCM1 plans,
  dependency closure and named admission. The actual corridor consumer
  walks 768 m and back using HTTP sources, browser WebGPU and native CPU
  replay. Its versioned state observer compares every paid step; see the
  [current verification scope](../../docs/verification/aethyr-streaming-12990/README.md).
  [Recorded retained-source bytes](../../metaverse-engine/host/recorded-source.md) also replay
  measured corrupt, oversized, cancelled and reordered receive histories;
  recording a failed span does not admit it as an asset.
- [Named stream profiles](../../metaverse-engine/world/stream-profile.coax): checked cell rings,
  independent media collection, paid-tick update cadence and neighbor
  placement hints, adopted by that bounded consumer. Prefetch readiness
  grants no spawn/simulation authority. A separate [native
  carrier](../../metaverse-engine/host/stream-native.md) now exercises both tiers through actual
  Vulkan loads, retirement and controlled device replacement. The native
  [backing record](../../docs/verification/aethyr-streaming-12990/walk-native-backing.md)
  qualifies device-bound allocation plans and leases. The [HTP1 browser
  record](../../docs/verification/aethyr-streaming-12990/walk-transport-binding.md)
  now binds complete packed/raw sources and reconstructs original transport
  tickets, concurrent allocation peaks and joined release. The additive
  [diagnostic/capture record](../../docs/verification/aethyr-streaming-12990/walk-diagnostic-capture.md)
  qualifies safe trace exhaustion and prepaid readback/encoding temporaries.
  The [adapter inventory](../../metaverse-engine/host/stream-adoption.md) separates remaining
  consumers and opaque SDK memory. This chapter's complete teaching proof
  remains open.
  Native persistent rescue is a separate unqualified profile. The [native draw-result profile](../../docs/verification/aethyr-streaming-12990/walk-native-loss.md)
  adds automatic reported-loss recovery and pending-effect retirement;
  SDK-result injection is explicitly distinct from physical device faults.
- The native [category-pressure observation](../../docs/verification/aethyr-streaming-12990/walk-category-pressure.md)
  requests one additional texture companion through the actual shared budget.
  It refuses before publication while the existing scene remains usable;
  replay includes the admission refusal before the next paid step. This
  qualifies the measured category boundary; the later backing record qualifies
  its physical allocation boundary separately.
- The [persistent corridor HUD](../../metaverse-engine/world/stream-hud.coax) stays live before
  any area resources, after the first cell unloads and across controlled
  physical device replacement. Its display adapter changes no canonical
  simulation step. Browser rasters 320×180/640×360 and native hardware/
  sanitizer routes have separate [full-pixel receipts](../../docs/verification/aethyr-streaming-12990/walk-persistent-hud.md).
  This component evidence does not complete the chapter's teaching proof.
- [Checked wall-clock loss admission](../../metaverse-engine/render/loss-policy.coax) now drives
  actual browser device-loss callbacks, an unchanged ten-second deadline
  and a fourth-loss stop. Paid frames are gated in Coax even if a caller
  supplies the SDK's cleanup argument. The [loss record](../../docs/verification/aethyr-streaming-12990/walk-automatic-loss.md)
  retains the original rebuilding evidence. The additive
  [browser rescue carrier](../../docs/verification/aethyr-streaming-12990/walk-persistent-rescue.md)
  saves its complete reactor, including pending facts and allocated sources,
  and restores only the same engine, content, layout, extent and tier. Its
  actual desktop two-MiB qualification does not cover native rescue or all
  storage, deadline and memory profiles.

## The design in the Metaverse Engine

A world manifest lists its cells, each with a pack digest, bounds and
neighbour links. The stream controller runs once per step on the
interpolated player position (chapter 1), computes targets, and issues
loads and state changes; the loader runs asynchronously and hands finished
cells to the next step boundary, so a cell appears between steps, never
mid-step. Entity IDs (chapter 6) are stable across unload and reload. The
renderer draws only `draw` cells; physics (Part IV) steps only `simulate`
cells, with batched worlds (chapter 31) unaffected.

## What it builds

- `metaverse-engine/world/cells.coax`: cell keys, manifests and states.
- `metaverse-engine/world/stream.coax`: interest rings, hysteresis and load requests.
- `metaverse-engine/world/origin.coax`: floating-origin positions shared by
  rendering, physics and queries.

## Acceptance checks and oracles

- Determinism: replaying the same accepted completion history (chapter 5)
  gives bit-identical simulation states. Different live completion schedules
  may wake cells at different ticks; each accepted history is recorded.
- No pops: walking a ring's edge back and forth within `h` changes no cell
  state.
- Precision: an object 10⁹ m from the origin draws within one pixel of its
  exact projection.
- A planted load over the pack budget is refused and reported, and the
  frame rate stays within its target while loads run.
- Sleeping a cell and waking it restores its bodies exactly.

## Dependencies

Chapters 1, 2, 5, 6, 7, 16, and Part IV (chapters 17–22 for bodies and
contact, 31 for batched worlds, 36 for recordings). From Coax: R12 units and
frames, R15 deterministic jobs, R16 replay and snapshots.
