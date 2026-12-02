# The Metaverse Engine

The OpenAgents Metaverse Engine is the engine every Metaverse realm runs on, written in Coax. This folder
holds its core: a small set of primitives each realm uses instead of keeping
its own copy (GitHub #12609). The realm editor and the world-creation
tools are part of it. `metaverse/` keeps realm content.

The [Metaverse Engine book](../../books/metaverse-engine/README.md) builds the engine from its smallest
primitives, one checked piece per chapter. Each module below has a chapter,
named by its task slug in the chapter's status block; fill the chapter in when
the module lands.

Each primitive is a module with its own checks and, where it decides
behaviour, zero surviving mutants. One short section per primitive is in
[docs/metaverse/engine-core.md](../../docs/metaverse/engine-core.md).

The bounded [resource-cost streaming consumer](world/README.md) uses shared
owners on browser and native hosts. Its [adapter/memory inventory](host/stream-adoption.md)
and [qualification index](../../docs/verification/aethyr-streaming-12990/README.md)
state the measured profile and remaining consumers; this is not automatic
qualification of every realm or the complete streaming chapter.

The [Physics Lab](lab/README.md) measures the existing rigid/contact/SAT
kernels beside pinned Rapier and Jolt references. It runs six shared seeded
scenes on coderos-4080, with JSON metrics, deterministic the Metaverse Engine repeats and
headless captures. Reference engines stay in its ignored lab cache.

The [Omniverse comparison](../../docs/metaverse/2026-11-15-omniverse-comparison.md)
proposes reusable assemblies, asset-readiness reports, bounded OpenUSD exchange
and completed scene views for sensors and presentation. The [book plan](../../books/metaverse-engine/PLAN.md#omniverse-informed-extensions)
assigns these to existing owners. These are planned integrations, not claims
of current USD, RTX, reconstructed-world or sensor-training support.

## Layers

Loads go down the layers, never up (#13264). `metaverse/engine/` is the engine:
nothing in it loads from `metaverse/`, `apps/`, `everglade/` or `coax/web/`.
`everglade/` is the game on the engine: nothing in it loads from `apps/`.
Product code in either folder does not ship its checks: a module loads its
own checks file (one in a `tests/` folder, or `X-checks.coax` beside it) with
a check load, `#load "FILE" #test;`, which the compiler checks and counts for
coverage and never emits (#13383). A plain `#load` of a `tests/` file fails.
Support code may load what it exercises: a path with a `tests`, `test`,
`tools`, `examples`, `book`, `fixtures` or `lab` folder, a test or check
file name (`checks.coax`, `X-checks.coax`, `check-X.coax`, `X_test.coax`),
or a program that defines `tool_main`.

`coax/web/tool.sh layer-check` checks this in a few seconds, with no build.
It prints the count of loads for each rule (`engine-up`, `everglade-up`,
`tests`). [`layer-allowlist.txt`](layer-allowlist.txt) lists the loads that
broke a rule when the check landed, one `RULE FROM -> TO` line each. The list
only shrinks. A new line fails unless it ends with a reason and an issue
number (`# why (#1234)`). A line that excuses nothing now also fails.

To remove a line, make the load go. Move what the file needs down into its
own layer, or have the caller pass it in. The `tests` rule has no line and
takes none: load a module's checks with `#test`, and move code that product
code calls out of the checks file into a module. Then delete the line and run
`coax/web/tool.sh layer-check`.

Rooms and pages build separately, so room rules never ship to players
(#13440). `layer-check`'s `page-room` gate keeps that true and has no
allowlist. It follows the loads of every page: each module
`metaverse/web/build.sh` hands to `wasm.sh`, Everglade's client and
the Mac app's scene. None may reach a file under `coax/web/room/` or
`metaverse/everglade/server/`. The one exception is a wire codec that both ends speak,
a file named `X-wire.coax`. Check loads are not followed, because a page
doesn't link them. Code both sides need goes in `metaverse/everglade/shared/`,
`rules/` or the engine. The offline room (`build/everglade-room.wasm`) is the
room itself built for the browser, not a page, and is not judged.

`coax/web/tool.sh layer-check --consumers` lists the engine modules that no
product loads, directly or through another module (#13272), each with the
line of [`consumers.txt`](consumers.txt) that says why it is kept: an open
issue adopts it, a book chapter builds it, a build script compiles it by
name, or a pipeline tool loads it. `layer-check` fails on a module with no
consumer and no line, and on a line that covers nothing now. A new engine
module is loaded by the product in the change that adds it, or names the
issue that will. A module nobody adopts by the end of the AAA program
(#13257) is deleted.

| Module | What |
| --- | --- |
| `core/loop.coax` | The one frame loop: fixed-step simulation, interpolated drawing, one clock |
| `core/input.coax` | Keys, touch and pads to one `Intent` a frame; levels, presses each taken by exactly one fixed step, and look and zoom split over a frame's steps |
| `core/space.coax` | Typed spaces (world, local, view, screen, grid) and units (metres, grid units), converted only by name |
| `core/entity.coax` | Entities: handles (slot and generation) inside a step, `EntityId`s for saves, the network and edits, and spawns and despawns that apply at the step's flush (a despawn before then cancels a spawn). Dead Gears runs on it |
| `core/world.coax` | The World (#13274): the entity store, fixed component columns keyed by slot (transform, body, health, kind, replication row), an ordered system list whose declared reads and writes are checked, and the spatial index. Caps are the realm's storage, taken whole or refused; a step allocates nothing; `world_digest` is the replay's number. The client, the room and the offline worker run the same one |
| `core/spatial.coax` | The uniform spatial grid (#13178, moved from `net/grid.coax`): the slots within a radius of a point without a scan, on the realm's own storage. The World's index, and under `net/grid.coax` the room's interest grid |
| `core/slot-set.coax` | A set of slots (#13275): one bit a slot in a column of words, on the realm's own storage. A room keeps who a seat blocks, who it cannot see this tick and who hurt a creature in one, so no record's shape holds the seats' number |
| `physics/query.coax` | One set of colliders a realm (flat/heightfield ground, boxes, capsules, floors) and four queries over it: ground, ray, overlap and sweep; the step height, steep slope and floor pad defined once |
| `physics/visibility.coax` | The visibility service (#13073): whether a point sees a target, for name plates, health bars, damage numbers, targeting and monster sight. `vis_line` tests the colliders through `query_clear` and a terrain profile the realm samples; `vis_depth` tests a read-back depth image; `vis_settle` holds the answer against flicker. [Design](../../docs/metaverse/visibility-service.md) |
| `physics/query-filter.coax`, `physics/query-scene.coax`, `physics/query-fluid.coax` | Semantic queries: stable collider IDs/generations, checked entity references, category and role selection, separate physical surfaces, atomic overlap/volume results and bounded flat/heightfield fluids with holes. [The shared journey](examples/query-world.coax) uses the existing capsule, camera and AI kernels; [qualification and remaining adapters](../../docs/verification/aethyr-query-12989/README.md) |
| `physics/ground.coax` | Checked sampling of actual rounded mesh triangles, metre inputs and exact stored vertices; shared by the terrain tiles and `physics/ground-point.coax`'s plain height, normal and ray readers |
| `physics/ground-query.coax` | Bounded exact cell traversal for terrain rays, with explicit exhausted-work refusal |
| `physics/ground-contact.coax` | Sphere overlap and continuous sphere contact against triangle faces, edges, vertices and constant edge continuation |
| `physics/collide.coax` | Checked kinematic capsule resolution, declared passes/travel and atomic refusal diagnostics |
| `physics/collision-profiles.coax` | Explicit supported realm identities and their collision profiles; unknown identities refuse |
| `move/walk.coax` | The fixed-step walking controller and camera-state adapters; declared locomotion tuning; an ephemeral trace of the actual paid steps; `metaverse/engine/move/player.coax` retains its C facade |
| `move/locomotion.coax` | Finite, bounded walking and grounded-route tuning, separate from capsule collision profiles |
| `move/jump.coax` | The jump's rules on their own: a press from the ground lifts you at the profile's jump speed, gravity brings you down, you land on the floor under you. `walk.coax` steps with them; a realm that moves you across its own way (Splice Bots) keeps a `Jump` and gives it the floor under you each frame |
| `move/stance.coax` | Sneak and sprint keys, Minecraft's way: hold a key to sneak (slower, noticed from half as far), go very fast while a key is held or after a double tap of forward. A realm scales its walk by `stance_pace`, picks its fast speed by `stance_fast` and asks `stance_noticed` how far others notice you (Splice Bots) |
| `ui/wheel.coax` | A radial wheel: hold a key, push the pointer toward one of up to 8 choices round a circle (or pick by number), let go to take it. The realm draws it where `wheel_at` says (Splice Bots' bot wheel, Hold R) |
| `action/carry.coax` | What you carry as a slot grid: a fixed number of slots, stacks up to a kind's stack, a full grid refuses a new item, a dropped slot frees room, banned items counted; the grid's cells and a press's cell (Splice Bots' inventory) |
| `action/vitals.coax` | A machine's health: points out of a most, its bar's share, powering down at zero and charging back up at a charger (Splice Bots' Digger) |
| `action/bot-battle.coax` | Bot battles: machines fight in real time with up to four cards each as moves (keys 1 to 4), a battery that big moves drain, health on `vitals.coax`, and core swaps between a side's crew; presses go through the deed bar (Splice Bots' battles and boss) |
| `move/flight.coax` | The walker's per-step flight hook: a realm's `FlightProfile` (Fairy Forest's is on) sets the vertical speed of each step in the air: a wing beat, the held climb, the glide, the ceiling and the dive |
| `move/creative-fly.coax` | Creative flight, a builder's fly mode: two quick presses of the jump control turn it on and off; on, no gravity at any setting, level flight by the keys at a flying speed, up while the jump is held, down while the descend control is held, a stop on letting go; sinking onto the ground ends it. The rule only: the realm sweeps the velocity against its own colliders (GameBuilder's web world) |
| `move/walk-frame.coax` | Shared post-step targets and velocity records, with no C exports or persistent clock |
| `move/follower.coax` | Grounded route followers and fetch on the realm's paid steps: checked terrain, declared tuning, strict directions, atomic refusal and previous-pose drawing, with no second clock |
| `cam/follow.coax` | The follow camera: look and zoom, a spring on the point it looks at, room from the colliders (pulled in at once, backed out gently), the eye drawn between steps, and its third- and first-person shots; it steps after the player and only reads it |
| `cam/shot.coax` | The `CameraShot` every camera makes (an eye and the point it looks at): top down, the free orbit and the dive from a far shot down to a live one |
| `cam/flyover.coax` | A camera path as text (`?fly=T,EX,EY,EZ,AX,AY,AZ~...`), parsed whole or refused and flown through with `cam/cinematic.coax`'s Catmull-Rom, for benchmarks that cross a realm's heaviest views (#13017) |
| `core/budget.coax` | Frame budgets: what one frame may use (steps, vertices, draw records, bytes), taken whole or refused and counted; every realm declares one and its check fails on any frame past it |
| `core/assets.coax` | Asset identity: an asset is the SHA-256 of its bytes; a registry admits a pack whole or refuses it (an entry that doesn't hash to its table's id, new bytes past the declared limit, no free slot), shares bytes already held and frees them with their last use |
| `state/` | [Declared facts and lifetimes](state/README.md), FST1 migration, retry and atomic six-resource world variants; playable State Lab and HH_Save v1 fact admission (#12991); settings a person can change as a table of rows (`tunables.coax`, the world's twenty in `world-tunables.coax`) |
| `world/` | [Cell and resource contracts](world/README.md): historical residency/edge/save primitives, decoder-derived RCM1 manifests and named cost admission; the bounded corridor adopts shared owners, semantic queries and persistent HUD on browser/WebGPU and native/Vulkan hosts, with accepted-history CPU replay. [Qualification and remaining adapters](../../docs/verification/aethyr-streaming-12990/delivery-audit.md) |
| `render/frame.coax` | [Bounded CPU frame/pass/binding admission](render/README.md): resource slot/generation/epoch checks, atomic reservation/refusal and cleanup; adopted only at the Grid's native matrix-output boundary so far |
| `render/geometry/residency.coax` | Watertight geometry-page residency (#12999): a page installs only after the pages holding its clusters' parents and leaves only after every page that depends on it, so a partly loaded cut never has holes; parents are fetched before their children, within N slots, a fetch cap and least-recently-wanted eviction, all without the GPU (`#authority`, zero mutants). `pages.coax` keeps bytes and identity |
| `render/shade/sky.coax`, `render/shade/vegetation.coax` | Shared sky/cloud fields and world-space wind, grass, canopy, mask and fade functions; existing shaders consume them through `metaverse/worlds/style.coax` |
| `render/grass-root.coax` | Conservative whole-cell grass rejection against the existing root-clip planes; original instance IDs and density survive, with a bounded 128-range profile and independent terrain/corner oracle |
| `world/environment.coax` | Environment records, version 1 (lighting Phase 1, #13062): `EnvironmentKnot`, `EnvironmentTrack` (1–12 irregular knots, cyclic over a day), `EnvironmentProfile`, `EnvironmentRegion` (sphere/box/prism shape fields, bands, priority), `EnvironmentSet` (replaced whole by `env_set_replace` or refused), `EnvironmentState` and `ResolvedEnvironment`; separate key, direct, ambient, sky, fog, cloud-shadow, water and presentation channels; linear-colour and nlerp interpolation with an antipodal refusal; the glade as `env_glade_profile`, built from the `ENV_GLADE_*` constants that hold the painterly default's numbers once (#13060) (`#authority`, zero mutants) |
| `world/day.coax` | The day adapter for the environment resolver (lighting Phase 1, #13064): `DayClock` (version 1) with explicit fixed, cycle and real modes, a source (authored, authority, local), ticks per second and an epoch tick, read from `metaverse/worlds/style-preset.coax`'s `StyleClock` (`day_from_style`) or the room server's W header (`day_from_room`, anchored at a midnight tick so every seat holds the same clock); `day_at` and `day_state` give `env_resolve`'s `EnvironmentState` from the simulation tick, and a shared world refuses a visitor's local clock (`#authority`, zero mutants) |
| `world/style-clock.coax` | A page's clock from its facts (`StyleClock`, `metaverse_style_clock`, `metaverse_style_clock_at`: fixed, the shared 48-minute cycle, or the visitor's real day). Moved from `metaverse/worlds/style-preset.coax` (#13303), which loads it; `world/day.coax` reads it |
| `world/weather.coax` | The weather adapter (#13064): `WeatherCondition` (version 1) from `metaverse/engine/world/water-weather.coax`'s schedule and ground, global (`weather_cond_global`) apart from local spell overlays (`weather_cond_local`); `weather_env_apply` is Everglade's existing weather light on resolved values; `light_resolve` resolves day, condition and set, and `light_resolve_cached` keeps one value under its whole key (versions, set generation, profile, tick, world, clock, condition) (`#authority`, zero mutants) |
| `render/livery.coax` | A figure painted by part: a skinned figure on the people rig drawn solid and coloured instead of as a ghost. Each joint of the mannequin's 65 has its part (cap, scarf, jacket, sleeves, gloves, trousers, boots), refined round the part's middle (the face under the cap, a stripe over it, a pack on the back); a livery colours each part, a grain gives cloth texture, the head, hands and feet swell so it reads chunky, and a rim lifts it off the sky. All scalar, so a shader can call it. gamebuilder.org's platformer hero wears the runner livery |
| `render/shade/painterly.coax` | The painterly default's GPU evaluation (lighting Phase 1 step 0, #13060): Character Create's glade lifted out of the app, reading only the glade profile's `ENV_GLADE_*` numbers. The key (`paint_sun_dir`, `paint_sun_colour`: 4500 K under 6500 K, x2.15), hemisphere ambient and `paint_irradiance` (indirect occlusion and sun visibility on separate terms), the height air (`paint_air_depth`, `paint_phase` g 0.62, `paint_haze_window` clear to 30 m and thicker to 65 m, `paint_atmosphere`), the sky, soil and cloud shadows (`paint_sky`, `paint_soil`, `paint_cloud`: sun x0.45 in shade), and the presentation (`paint_film` at exposure 1.18 through `filmic.coax`'s `film_exposed`, `paint_output` with saturation 1.16). The glade's `cg_*` names are delegates of these. Since #13066 the enabled passes use the `paint_env_*` forms, the same arithmetic reading the frame's resolved environment record at word 208 (`PAINT_ENV_U`) in place of the constants |
| `render/transfer.coax` | The painterly transfer contract: decode display colour once (`transfer_linear`, `transfer_decode`), encode once (`transfer_srgb`, `transfer_encode`), and the HDR shoulder |
| `render/shade/contact-shade.coax` | Octahedral normal packing (`shade_normal_pack`/`unpack`), view-point reconstruction from depth and the normal/depth contact taps the glade's post pass uses (Phase 5 builds on them) |
| `render/shade/environment-frame.coax` | The camera's resolved environment, once a frame (lighting Phase 1, #13066): `EnvFrame` holds the realm's admitted set and region index, its day clock and the last record; `env_frame_write` resolves the environment at the eye (`env_resolve_camera`) at the day the clock gives and writes `env_gpu_pack`'s 108 words into a page's frame uniforms, holding the last record (or the glade's noon) on a refusal; `env_frame_room` takes the room server's day (`day_from_room`). Character Create, Everglade II, Experimental and 5E Lab write it at word 208, and `render/shade/painterly.coax`'s `paint_env_*` read it (`#authority`, zero mutants) |
| `render/shade/environment.coax` | A `ResolvedEnvironment` packed into the fixed 108-float GPU layout 1 (`env_gpu_pack`) and checked back (`env_gpu_unpack`, refused whole on any malformed word) (`#authority`, zero mutants) |
| `world/environment-region.coax` | Environment regions (lighting Phase 1, #13063): a map default plus sphere, box and prism (polygon-with-height) regions with smoothstep inner/outer bands (`inner + outer >= ENV_BAND_MIN`, self-crossing polygons refused); overlaps applied by priority, then the lower id last, so weights sum to 1 and stay continuous; a fixed wrapped 8×8 bucket index (`env_region_index_replace`, replaced with its set whole or refused) and bounded candidate lists (`env_tile_candidates`, at most 8, refused rather than truncated); two entry points, `env_resolve_camera` (grading and sky, at the eye) and `env_resolve_at` (surfaces and fog, from a stored tile) (`#authority`, zero mutants) |
| `world/building.coax` | Buildings placed in a realm: `BuildingFrame` (a centre turned in quarters), points, boxes and kit-piece transforms turned with it, and the 4 m one-room house of 2 m kit modules (`room4_box` walls with an open doorway, `room4_inside`, `room4_goal`: round to the doorway and in). Everglade's player home and Experimental's neighbourhood use it. |
| `world/build-site.coax` | Staged builds: a `BuildPart` (stage, form, material, ends, thickness) for posts, beams, woven or daubed walls, rings, lean-to, gable and cone roofs, slabs, trenches, stones and kit modules. Drawing stage k shows every part up to k. `bs_boxes` and `bs_world_boxes` give colliders that match what is visible: a finished wall blocks you, and you can walk between bare frame posts. |
| `world/build-site-mesh.coax` | Packer-side meshes for `build-site.coax` parts: woven withies, rough daub, fieldstone and dressed stone, leafy boughs, reed thatch with a ridge, and pegged timber. |
| `world/interact.coax` | Interactable spots: `InteractSpot` (a stable id, a place to stand, a facing and a reach) and `interact_pick`, the spot you use where you stand. The game keys the action on the id. |
| `arch/` | [The architecture kit](arch/README.md): buildings made from parts. Its village and flora library generates timber-frame cottages, stone houses, towers, a church, walls, street furniture, trees by species and season, hills and the ground, each from parameters |
| `render/shade/stylized.coax`, `render/shade/stylized-frame.coax` | [Stylized shading](render/README.md#stylized-shading): the hand-painted look as an engine feature (materials painted from metres, banded sunlight, soft shadows, aerial haze, painterly grass, dirt paths, a sky of big clouds); Painted Village draws with it |
| `render/shade/photoreal.coax`, `photoreal-frame.coax`, `photoreal-scene.coax` | [The photoreal style](../../docs/metaverse/photoreal.md): parts placed many thousands of times by records and drawn in one pass, physically based shading, a physical sky with haze, shadows, ambient occlusion from a ground sky field, and the film response; SLAB is its first zone |
| `render/shade/shadow-filter.coax`, `render/shade/post.coax` | Shared shadow sampling, exposure, saturation, black lift, bloom and light shafts; pass orchestration remains with each renderer |
| `action/` | [Actions, contacts and reactions](action/README.md): versioned tick-timed actions whose events fire once at any frame rate, swept blade sensors with attack-instance deduplication, typed attack/response/reaction tables, scoped hit stop, capped presentation, reflection, breakables and attachments; Everglade Experimental's weapon blows land on blade contact (#12993) |
| `cam/` | [Camera modes, attention and hand-back](cam/README.md): parameterized follow modes with inheritance and volume selection, the centred look-up with a ground-clamped eye, one attention query for lock-on/talk/look/action with hold and grace, two-subject framing, cinematic entry and hand-back by outcome; Everglade II's follow camera and its Character Create run, and Everglade Experimental's save-spell aim, use them (#12994) |
| `core/replay.coax` | Recording and replay: one envelope for every accepted external event, a gate that refuses duplicate, stale and unknown events, a digest every step, and replays that make no remote calls |
| `core/rand.coax` | Random streams: a draw is a pure function of seed, stream and counter |
| `world/cells.coax` | A world in 64 m cells streamed by interest: resident, simulate and draw rings with hysteresis, loads nearest first inside budgets, admission by digest, for one player or a room of many (`cell_step_from`); the floating origin (book chapter 38; [one world](../../docs/metaverse/one-world.md)) |
| `world/nav/cells.coax`, `world/nav/cells-colliders.coax` | Navigation by cell: a page of 128 by 128 samples for each world cell, built from the capsules and hulls a player's step meets; open, line, the step's last word, obstacles (doors, placed pieces), reach and a page's digest ([navigation](../../docs/metaverse/navigation.md)) |
| `ai/steer-cells.coax` | A creature's tick on the navigation cells: the long way searched on the samples within 32 m, the steering service's window, and `nav_cells_keep` as the last word (`nav_cells_go`) |
| `world/room-grid.coax` | Rooms from a grid of characters: a small level format for tile puzzles (walls, floor, crates, pressure pads, a start, a gate), the walls as merged boxes, a pad's trigger, which pads are lit, solved, and through the gate. gamebuilder.org's crates puzzle builds its rooms with it |
| `world/course.coax` | A course's small rules, whatever is run: slides (moving platforms, sweeping hazards: where, how fast, how far a rider is carried each step), gates passed in order lap after lap against the clock (no cutting, lap and best-lap times, the checkpoint to go back to), box triggers, crossing a round gate, and collectibles taken by reach. gamebuilder.org's platformer, circuit and ring course run with it |
| `world/scatter.coax` | Scatter from a seed: things on a jittered grid of world cells, each cell's draws keyed by its layer, version and grid coordinates, kept clear of keep-outs (book chapter 80) |
| `world/track.coax` | A closed ribbon along a smooth line through a few points: a circuit, a rail, a road round a hill. Made once (samples, the distance round, a frame at each: ahead, right, and up leaning into a turn by its bank), then asked where a thing is on it (how far along, how far right, how high over it, searched near a hint), its frame at any distance, a point in that frame, and whether a step went forward over a mark (a gate). gamebuilder.org's circuit is laid with it |
| `world/rings.coax` | A ring course laid from a seed: from a start along a heading, each ring a step on, the heading wandering by up to a turn across and half that up or down, its climb held, each ring facing along the line through it; its length. A step through a ring is `world/course.coax`'s `course_through`, its order the course's run. gamebuilder.org's drift is flown through one |
| `world/starfield.coax` | A sky of stars from a seed: directions on the sphere, each a size, a brightness (few bright, many faint) and a warmth, a share of them heaped into a galaxy's band round a pole; how far a direction is from the band's middle. Data only: a realm draws each star (gamebuilder.org's drift as small glowing quads far off) |
| `ai/stimulus.coax` | What a creature senses and knows: sight through `query_ray`, sound and touch as typed stimuli stamped by tick, and a bounded memory that forgets and counts what it refuses (book chapter 75) |
| `ai/pilot.coax` | Bounded external actor actions as typed `Intent`s and `ReplayEvent` envelopes; the Metaverse OS WoW adapter consumes it, without claiming replay of WoW's simulation (book chapter 75) |
| `talk/` | [Bounded native conversation profile](talk/README.md): authored fallback, UTF-8 request/reply admission, ticketed outcomes, tick deadlines and an owned answer record replayed without send intentions; realm and service adoption remain (book chapter 77) |
| `character/` | [The character runtime](../../docs/metaverse/engine-core.md#characters-aethyrcharacter): a world's pack table (an ECH1 rig and its EFC1 face, sizes under declared maximums) and one `Character` record each, spawned, placed, stepped on the fixed step (locomotion graph, a looped idle clip or a held body; face clips and an idle face cycle) and despawned; it writes the skinning palette, morph weights and capsules the GPU reads. `idle.coax` adds blinks, saccades and breathing. Valley Lab's Echo runs on it (`coax/bin/coax test metaverse/engine/character/checks.coax`). **The blend graph** (`graph.coax`, #13306) decides what a character plays from a table a game supplies: clips, states, transitions with conditions and a fade, blend spaces, layers with a joint mask, IK nodes. `anim_graph_step` answers with the clip, the clip it left and the cross-fade; a body drawn from baked frames records that (Everglade: `metaverse/everglade/scene/body-graph.coax`, `bodies.coax`), and `graph-pose.coax` samples it into a pose and solves the IK nodes (feet, aim, reach) on `anim/two-bone.coax`. The ECH1 locomotion graph is the table `echo-graph.coax` |
| `core/frame-report.coax` | A realm's frames, measured: frame statistics and the 60 FPS rule every realm is held to (`coax/web/realm-perf.coax` judges each case by it), and one frame's report by stage (book chapter 83) |
| `audio/voice.coax` | Spoken requests (HOLD TO TALK): a press is a question on the replay gate, the voice host's final transcript its answer, applied once, only in its epoch; duplicates, answers after a cancel and unasked answers are refused, and the record replays every heard request with no recognizer (`examples/hold-to-talk.coax`; local recognition is resident Parakeet, `docs/voice/dev.md`) |
| `core/math.coax` | Sine, cosine and powers with the same bits natively and in the browser, for simulation steps |
| `core/refusals.coax` | Checks that what must not compile doesn't: the fixtures in `tests/` |

## Audio

`audio/` synthesizes sound from integers: a sample is Q16, a phase a 32-bit
fraction of a cycle and time a count of samples, with no `libm` and no clock,
so the same score and seed give byte-identical samples on every build and
target ([book chapters 65–68](../../books/metaverse-engine/ch065-sound-from-numbers.md)).

| Module | What |
| --- | --- |
| `audio/synth.coax` | Oscillators (saw, square, sine), seeded noise, ADSR envelopes, decays, a one-pole filter, constant-power pan, soft saturation, Schroeder reverb lines |
| `audio/score.coax` | The beat grid, keys and triads, patterns and the sequencer, stereo buses with a reverb send, gain automation and the master |
| `audio/wav.coax` | 16-bit PCM WAV bytes and the FNV-1a hash of rendered samples |
| `audio/attenuation.coax`, `audio/space.coax` | One checked distance law for world effects and Audio Lab: gain, range fade, propagation delay and lowpass; the camera adapter adds pan |
| `audio/epic.coax` | The `promo-epic` score: 120 BPM in D minor, its section times as typed seconds |
| `tools/score.coax` | Renders a score to a WAV file (it never plays one) |

```sh
coax/bin/coax test metaverse/engine/audio/epic.coax --library      # every audio check (it loads the rest)
coax/bin/coax mutate metaverse/engine/audio/synth.coax --library
coax/bin/coax mutate metaverse/engine/audio/score.coax --library --root-only
coax/web/tool.sh metaverse/engine/tools/score.coax promo-epic OUT.wav [--seconds S] [--home S] ...
```

The engine modules that were in `metaverse/` moved here in one scripted commit
(ec-migrate, #12609), keeping their module names and C symbols:

| Module | What |
| --- | --- |
| `move/player.coax` | The walking controller's C surface over `move/walk.coax` |
| `cam/camera.coax`, `cam/cinematic.coax`, `cam/arrange.coax`, `cam/spacecam.coax` | The overview, dolly and free orbit; authored flights; the close-up arranging view; the floating-origin space camera |
| `core/points.coax` | The points and arithmetic the world modules share (was `metaverse/space.coax`; `core/space.coax` here is the typed spaces) |
| `physics/stand.coax`, `world/path-graph.coax`, `world/route-graph.coax`, `move/path-follower.coax`, `world/lanes.coax`, `physics/throw.coax`, `anim/flock.coax` | Floors to stand on; garden paths, the ground levelled along them and routes; a way round long walls by a graph's nodes; followers of those paths; lanes and their targeting; thrown and carried things; a following flock |
| `core/sticks.coax` | The touch controls: move stick, look finger, pinch, tap, the hotbar's slot |
| `anim/figure.coax`, `anim/motion.coax`, `anim/skin.coax` | Soft figures, keyframed motions, skinned clips |
| `core/math-d.coax` | Vectors and quaternions in f64 (`D2`, `D3`, `DQ`), which orbits, the space camera, water and the simulation package share |
| `physics/sim/bodies.coax` | Rigid bodies that touch: boxes and balls on a ground plane that fall, stack, tip, roll and sleep, pushed by movers (characters), at a fixed step, in id order; walls (fixed boxes: a building's solids, which take none of the bodies' room and are in the digest); shared and local bodies, a snapshot of the shared set, a history with rewind. [Book chapter 18, "Bodies that touch"](../../books/metaverse-engine/ch018-rigid-bodies-and-time-steps.md) |
| `physics/sim/rigid.coax`, `physics/sim/contact.coax`, `physics/gravity.coax`, `physics/thrust.coax`, `physics/vehicle.coax`, `physics/orbit.coax` | Rigid bodies, contacts, gravity fields, thrusters, wheeled vehicles, orbits |
| `render/particles.coax`, `render/particle-motion.coax` | Particle emitters and their stateless motion |
| `core/command.coax` | Selection, groups and order queues for commanding units |

```sh
coax/bin/coax test metaverse/engine/core/loop.coax --library
coax/bin/coax mutate metaverse/engine/core/loop.coax
coax/web/tool.sh metaverse/engine/core/refusals.coax      # mixing spaces fails to compile
coax/bin/coax test metaverse/engine/tests/cross-realm.coax         # every walking realm: camera, feet, replay
coax/bin/coax test metaverse/engine/tests/cross-realm-floor.coax   # the floor grid from any position
coax/bin/coax test metaverse/engine/tests/cross-realm-made.coax    # made realms: feet and replay on the clock
python3 psionic/tests/book.py --book aethyr --coax coax/bin/coax   # the book and its examples
```

The book's runnable programs are in `examples/`, with their exact output in
`fixtures/`.

The ground/collision consumer gate also includes the preserved native gameplay
programs in `tests/everglade-spells-integration.coax` and the versioned
`tests/deadgears-integration-v2.coax`. The frozen Dead Gears v1 program and
manifest remain intact; v2 substitutes only the renamed `DgStore` backing
type, independently checked against every original body byte. Both retain
their original assertions and finite cases. Run
`python3 metaverse/engine/tests/check_native_gameplay.py --realm REALM --mode MODE`
separately for each realm (`everglade`, `deadgears`) and mode (`debug`,
`release`, `sanitized`). The [chapter 8 commands](../../books/metaverse-engine/ch008-ground-and-collision.md#check-the-implementation)
show how sanitizer builds reuse admitted debug C. These are required companion
checks when their source closures change; ordinary imported authority checks
still run before emission.

The separate original-weight Linux CUDA streaming consumer,
[`psionic/examples/transcribe-incremental.coax`](../../psionic/examples/transcribe-incremental.coax),
feeds real partials from recorded audio and admits one final through the same
voice replay gate. Partials never enter the realm record; cancellation revokes
late answers. The default voice host remains final-only.
[Qualification](../../docs/verification/incremental-asr-2026-11-03/README.md).

Animation Lab's reusable document readers, project admission, scene sampling,
scene checks and typed directing engine live in `anim/`. CLI and realm editors
share the same catalogue, schema admission and one-component edit writer.
Native version file effects live in `tools/anim-direction-store.coax`; browser
session/effect bindings remain in `metaverse/worlds/animlab/`. The block mannequin
(`anim/block-mannequin.coax`), the layered contact demo (`anim/layer-demo.coax`)
and the Guardian study's staging documents (`tools/guardian/`) live here too, so
the engine's anim tools load nothing from a realm. See the
[directing profile](../../docs/metaverse/anim-directing-v1.md).

The component readers' shared closed-key lists live in `anim/field-catalog.coax`.
Those exact lists also generate CLI authoring help; regenerate with
`coax/web/tool.sh metaverse/engine/tools/agent-help-build.coax` after changing a reader
catalogue. The CLI build checks the generated file for drift.
