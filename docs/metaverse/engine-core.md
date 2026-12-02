# The Metaverse Engine core

The primitives every realm shares, in [`metaverse/engine/`](../../metaverse/engine/README.md)
(GitHub #12609, the verse project's milestone "Engine core"). Each has its own
checks; where it decides behaviour, `coax mutate` leaves no survivors. The
plan they follow is [docs/research/game-engine-systems.md](../research/game-engine-systems.md),
sections A and D, and coax/ROADMAP.md R12, R13 and R16.

## Loop (`metaverse/engine/core/loop.coax`)

One clock owns time. A realm hands it each frame's time once; it says how
many fixed steps to run and how far the frame lies between the last two.

- Time is whole nanoseconds, so the steps a run takes depend only on the
  frame times fed in, not on float rounding in a running total.
- A frame counts for at most `max_frame_ns` (0.25 s by default), at most
  `max_steps` (8) run in one frame, and a backlog past that is dropped and
  counted in `dropped_ns`: a stall never makes the next frame slower.
  Non-number and infinite frame times count as none.
- `loop_alpha` is what drawing mixes the last two steps by.
- `loop_counted` is the time the last frame counted for, after the refusal,
  clamp and drop, and `loop_counts` the time a frame would count for. A realm
  moves everything outside its steps (animation, its room's timing) by it, so
  one clock clamps the whole frame. `ran` is the steps the last frame ran.

The player controller (`metaverse/engine/move/player.coax`, every walking realm) steps on it
at 1/64 s, Orbit League at 1/120 s, and Dead Gears' rules
(`metaverse/worlds/deadgears/ecs.coax`), Everglade's debris (`metaverse/worlds/demolish.coax`) and
Hold the Stair at 1/60 s. The page faces of the haunted house, Fairy Forest,
the Garden, Everglade and the villa no longer clamp the frame to 0.1 s; they
move their realm by `metaverse_player_counts`, what the player's clock counts the
frame for.

No frame runs more steps than a realm's budget (8, `metaverse/engine/core/budget.coax`):

| Realm | Step | Clamp | Most steps a frame |
| --- | --- | --- | --- |
| Walking realms (the player) | 1/64 s | 0.25 s | 8 |
| Orbit League | 1/120 s | 0.1 s | 8 (it was 12) |
| Dead Gears' rules | 1/60 s | 0.05 s | 3 |
| Everglade's debris | 1/60 s | 0.25 s | 6 |
| Hold the Stair | 1/60 s | 0.1 s of play times the speed | 8 (it was 64) |
| Hold the Stair in co-op | 1/60 s ticks of `speed` steps | 8 ticks | 8 |

At 8x, Hold the Stair runs at full speed down to 60 FPS; below that, and in
Orbit League below 15 FPS, the time past the cap is dropped and counted on the
clock (`stalls`, `dropped_ns`). Everglade runs two clocks a frame, the player's
and the debris', so a stalled frame there runs up to 14 steps in all. Checks: a run and jump passes through
the same states, bit for bit, at 30, 60, 120 and 144 FPS; drawn at 60 FPS, a
jump's feet change their per-frame move by at most 0.008 m (gravity alone is
0.0067 m; drawing the last step instead lurches by 0.077 m) and its camera by
at most 0.014 m (0.062 m).

A lockstep realm that must wait for a partner runs only some of a frame's
steps: `loop_ran_some(c, n)` pays n and leaves the rest owed for the next
frame, whose accept caps them at `max_steps` like any backlog. Belt 2200's
two-player ticks (`belt-net.coax`, 1/20 s, at most 6 a frame) use it; its
check stalls a frame for 3 s (it counts as 0.1 s and runs at most 6 ticks)
and lets the partner fall silent (ticks wait, owed, never past the cap).
Mutation: `loop.coax` 97 of 97.

## Space (`metaverse/engine/core/space.coax`)

A position's type is its space: `WorldPoint` (metres, where physics puts
things), `LocalPoint` (metres in a `Placement`: an origin and a yaw),
`ViewPoint` (metres from a `Lens`: x right, y up, z ahead), `ScreenPoint`
(CSS pixels) and `GridPoint` (the Grid's drawing units, two metres each).
They move between spaces only through named functions (`local_to_world`,
`world_to_grid`, `world_to_view`, `view_to_screen` and their inverses), and
distances are R12 quantities, so metres and grid units don't mix
(`grid_metres` converts, exactly). The lens and projection are the Grid's
(`newland.coax` `cam`/`spot`); a point nearer than the lens's near plane is
not drawn. `world_to_grid` scales heights as it scales the ground, so feet
are drawn at their physics height.

Mixing spaces is a compile error: `coax/web/tool.sh metaverse/engine/core/refusals.coax`
compiles each fixture in `metaverse/engine/tests/spaces/` and checks the code it is
refused with (E0317 a world point given for a view point or a grid point for
a world one, E0325 a local point stored as a world one, E0822 metres plus
grid units), against a control that must compile. Mutation: 78 of 78 killed
(`space.coax`), 47 of 47 (`refusals.coax`).

## State (`coax_default_T`, `coax/web/state-defaults.coax`)

Every realm's state gets its declared field defaults by construction, natively
(`s: [1] T`) and in the browser, where the host hands an engine zeroed memory:
each library header declares the compiler's `coax_default_T` for its types
with defaults, and the realm's face exports `coaxial_state_init`, which calls
it on a fresh state, and calls it for the face's globals (the player, the
thumbs) in a constructor. The check boots
every engine `build.sh` makes, and the Grid, from zeroed memory and compares
each defaulted part with native `coax_init`, byte for byte. It is sharp: the
same state left zeroed must differ, or the realm fails. 17 realm states pass
(Belt, Dead Gears, Everglade, Fairy Forest, Garden, Ice Cream Man, Memorial,
Orbit League, Hold the Stair, the villa, Water Lab and the pages with state
defaults), and so do 20 face globals, compared natively after the face's
constructors run;
a realm with no defaults has nothing to apply. `metaverse/engine/core/loop.coax`'s clock
also takes its default step, frame clamp and step cap on its first frame if it was zeroed, so it never freezes.

## Settings a person can change (`metaverse/engine/state/tunables.coax`)

A setting a person (or a model acting for them) may change is a row of a table, not a verb. A row
(`Tunable`) has a dotted path (`world.gravity`, `player.air_jumps`, `thing.bounce`), a kind (on or
off, a whole number, a number in hundredths with a step, or one of up to six names), a range, a
default, a unit, a few words for an index, one line that says what it does, and a scope: the
world, the player, or things. A thing's row is set for one thing (`b3.bounce`), a kind of thing
(`balls.bounce`) or every thing (`things.bounce`), and is looked up in that order, then in what
the world starts from, then the default.

What differs from the defaults is a sparse, sorted `TunStore`: `tun_set` (validated; refused, it
changes nothing and says why: `TUN_UNKNOWN`, `TUN_BAD`, `TUN_RANGE`, `TUN_FULL`), `tun_reset`,
`tun_read` and `tun_text` (a value from and to text), `tun_detail` (one row in full),
`tun_index` and `tun_groups` (a compact index for whoever must choose rows: names and a few
words, no ranges), `tun_save` and `tun_load` (the map as text: whole or not at all) and
`tun_digest`. The same map is the same bytes and the same digest. A world's own table is data:
`metaverse/engine/state/world-tunables.coax` holds twenty rows (gravity, time scale, wind, time
of day, haze, whether physics runs at all; air jumps, flying, run speed, jump height, push strength; the camera's view,
distance and lens; a thing's bounce, friction, density and whether it is fixed; the grass's
height and density) and names what reads each one.

A thing's material reaches the bodies through `bd_material` (`physics/sim/bodies.coax`):
friction, bounce and density at once, the same half, a density of nothing for a fixed body, and
every body woken. `world.physics` off is that density of nothing for every body at once: nothing
falls, rolls or is pushed and each holds where it is, while a walker still stands and walks on
them; on again, each takes its own material back and falls from where it is. `bd_digest` now hashes each body's inverse mass, friction and bounce too, so a
material change is part of the deterministic scene state.

GameBuilder is the first consumer (its `web/props.coax`, `web/hud.coax` and the settings
panel drawn from the table). The rule for a new setting: a row in the table and the place its
rule reads it, never a new verb.

## Input (`metaverse/engine/core/input.coax`)

Keys, touch and pads become one `Intent` a frame (`input_keys`,
`input_stick`), with one run rule (`INPUT_RUN_BY_DEFAULT`: moving runs,
Shift walks; a stick past the dead zone runs on a full push) and one dead
zone (0.2). The steps read it through an `InputBuffer`:

- Levels (the move axes, run) are what is held when a step samples.
- Presses (jump, act) are counted when they happen, and the first step that
  samples after a press takes it: a frame with no step keeps it, and a frame
  with two steps gives it to the first. At most four wait; more are counted
  as lost.
- Look and zoom add up between steps, and a frame's steps split them, so a
  drag turns by the same total at any frame rate.
- Values that aren't numbers, and axes past full travel, are refused or
  clamped and counted (`mended`). `input_blur` releases every level at once.

The walking controller (`metaverse/engine/move/player.coax`) takes its jump from the first
step after the press. In the realms that call `metaverse_player_input` once a
frame, its look still turns the camera at once; the Grid's session splits
the look over the steps, and the other realms follow with ec-migrate. Checks: every press goes to the step a
separate model names, over 64 random runs of 200 frames with frames of zero
to eight steps; a keyboard session and the same touch session give the same
`Intent` and the same player states; a press in a frame with no step jumps
on the next. Mutation: 126 of 126 killed (`input.coax`).

## Query (`metaverse/engine/physics/query.coax`)

A realm's colliders are one `Colliders` value in world space: a flat ground,
boxes, capsules and floors (`metaverse/engine/physics/stand.coax`). Four queries read it:

- `query_ground` (and `query_stand` for feet): the highest surface at or
  below a height, its slope, whether it is too steep (`QUERY_STEEP`, 55
  degrees) and which collider it is. The step height (0.55 m) and the floor
  pad (0.15 m) are defined here once.
- `query_ray`: the first hit in [0, far], with its point and outward normal.
- `query_overlap`: the colliders a sphere overlaps, in collider order.
- `query_sweep`: a moving sphere's first touch in [0, 1], as a ray against
  the colliders grown by its radius (a box grown by r is three boxes, each
  grown along one axis, and twelve edge capsules).

Every shape is solid, so a ray or sweep that starts inside one hits it at
t = 0, and ties go to the earlier collider. The walking controller's
`floor_under` is one `query_stand` call, so every walking realm asks the same
ground question. Checks: rays and sweeps agree with an oracle that marches by
containment (`metaverse/engine/tests/query-oracle.coax`) over 48 random scenes each, to
1 mm and on the collider; overlaps agree with separate distance code; the
walker's run, jump onto a 0.5 m ledge, walk across and walk off give the same
states whether a realm passes walls alone or walls among far bodies and
floors. Mutation: 312 of 312 killed; an independent review found the float32
inputs that kill the last five (the capsule rim, roots at exactly `t = 0`,
and a face-edge tie). Heightfields, rays against floors and the
realms' own `ground_at` copies move with ec-migrate; the camera's
`camera_room` is one `follow_room` call (Camera, below).

## Entities (`metaverse/engine/core/entity.coax`)

An entity has a `Handle(Entity)` with a 20-bit slot and 12-bit generation
limit in its 64-bit word, for use
inside a step, and an `EntityId` from the store's counter, for saves, the
network and edits. A despawn raises the slot's generation, so a stale handle
never reaches the slot's next owner, and a slot whose generation would wrap
is retired and counted. `entity_spawn` and `entity_despawn` are commands:
`entity_flush` applies the despawns in slot order, then the spawns in the
order they were asked for, so every system in a step sees the same
entities; despawning a spawn still waiting cancels it. The realm owns the storage (an `EntityStore` is views), and
`entity_digest` and `entity_copy` give replay and saves one number and one
copy. Checks: after every flush of 24 seeded sessions, the store matches a
plain list of IDs and values (`metaverse/engine/tests/entity-oracle.coax`);
despawning while walking visits each live entity once; a session saved
mid-way and loaded, and the same session replayed from nothing, end with the
same digest and IDs. Mutation (`--root-only`): 211 of 211 killed. Dead
Gears runs on it: `metaverse/worlds/deadgears/ecs.coax` keeps only the component bits
beside an `EntityStore`, and a check drives the same input at 30, 60, 120 and
144 FPS and uneven frames to the same fight at every fixed step.

## Replay (`metaverse/engine/core/replay.coax`, `rand.coax`, `math.coax`)

Every external event a session accepts is one `ReplayEvent`: its apply tick,
source (controls, a model's answer, a network update), request or sequence
number, epoch and payload. `replay_offer` is the gate: it refuses an event
during a replay, an unknown source or unasked answer, an event from another
epoch, a model request no longer open, or a stream number older than the
last accepted (stale), and an answered request or a stream's last number
again (duplicate), counting each; model answers are accepted in any order; it stamps an accepted
event with the next step. Live and replay apply events the same way:
`replay_take` before each step. `replay_ask` numbers requests in both modes
and says to send them only live. A record starts with the constructed
state's digest (`replay_play` refuses another), keeps a state digest every
step, and reports the first step that differs. `metaverse/engine/core/rand.coax` draws by
seed, stream and counter. `metaverse/engine/core/math.coax` computes sine, cosine and
powers from exact IEEE operations: with the C library's, a recorded walk
parted natively and in wasm after 105 steps; `metaverse/engine/move/player.coax`'s step uses
them now. Checks: live sessions with late, repeated and out-of-order
answers and updates replay to the same digest at every step with no request
sent; a planted fault is found at its step; `coax/web/replay-hosts.coax`
gives the same session digests for a recorded walk natively and in wasm.
Mutation: 321 of 321 (`replay.coax`), 50 of 50 (`rand.coax`), 154 of 154
(`math.coax`).

## Camera (`metaverse/engine/cam/follow.coax`)

The follow camera behind a walker is one module. A `Follow` holds the turn
and tilt the look input sets (`follow_look`), the distance the zoom asks for
(`follow_zoom`, 1 to 20 m), the point the camera looks at with its spring
velocity, and how far out it is shown.

- `follow_track` is one step of it: the point follows the walker's head on
  a critically damped spring (time constant 0.1 s) that never overshoots,
  then the camera pulls in at once to the room it has, never nearer than
  0.35 m, or backs out by 18% of the gap each 1/60 s. Both are closed forms
  in the step's time.
- `follow_room` reads a realm's `Colliders` (chapter 7): boxes and capsules
  widened by 0.2 m stop the line out from the target. Beside a box, the box
  holds the camera in only where the line runs into the box itself. It never
  changes the colliders.
- `follow_at` and `follow_eye` give what to draw between the last two
  steps; the eye is never shown further out than the last step.
- `follow_offset` uses `metaverse/engine/core/math.coax`, so a step that reads the camera's
  direction (the walker steers by it) has the same bits on every host.

Every camera answers with one `CameraShot`, an eye and the point it looks
at (`metaverse/engine/cam/shot.coax`, which loads only `metaverse/engine/core/space.coax`): the follow
camera in third person (`follow_shot`) and first person
(`follow_first_shot`), top down (`shot_top`), the free orbit
(`shot_orbit_ray`, `shot_orbit`) and the dive (`shot_dive`: from a far shot
down to a live one in 0.75 s by default, eased at both ends, the look-at
arriving 1.3 times sooner; a time that isn't a number is a cut). Each reads
state already drawn between steps; none steps physics.

The walking controller (`metaverse/engine/move/player.coax`) keeps its camera fields, which
the realms' C faces read. Its step no longer moves them: `camera_step` runs
`follow_track` after each player step (`step_once`), and its view modes are
the three shots. `metaverse/engine/cam/camera.coax`'s free orbit draws its shot through
`metaverse/engine/cam/shot.coax`. The arithmetic is the same as before (200,000 random
orbits and 100,000 random walkers gave the same bits), so the Grid's pinned
session digest and its recorded host session are unchanged. Checks:
`metaverse/engine/cam/follow.coax` (the spring against its closed form, room against hand
calculations for boxes, capsules, slants and the wall band, pull-in and
back-out at any step size, tracking leaves the colliders as they were, the
third- and first-person shots), `metaverse/engine/cam/shot.coax` (top down, the orbit's
line outside, halfway and inside, a dive that lands exactly and moves at most
3.43 m a frame over 87.78 m in 48 frames, cuts), `metaverse/engine/move/player.coax` ("the
player is the same whether its camera steps every step, never, or twice a
step": a walk into a wall, round it and past a body with two jumps and a
turn at 60 FPS, comparing 21 fields every frame) and `metaverse/worlds/gridwalk.coax`
("the Grid's camera follows a walk, a run and a jump at 60 FPS without a
jump": the eye drawn each frame moves at most 0.177 m, its move changes by at
most 0.016 m between frames (measured 0.013 m), it rises every frame of a
jump's rising arc, and drawing the last step instead changes its move by more
than three times the bound). Mutation: 189 of 189 (`follow.coax`), 54 of 54
(`shot.coax`), none surviving on the changed lines of `player.coax` and
`camera.coax`. `metaverse/engine/core/points.coax`'s `Shot`, the homepage's dive into the
Grid and `SpaceCam` move onto `CameraShot` with ec-migrate. Ice Cream Man's
boom is gone: its camera is a `Follow` stepped once per 1/30 s rules step
(`metaverse/worlds/icecream/camera.coax` `cam_track`), bumping the house's walls,
lintels, floor and ceiling through `follow_room`; the same input gives the
same camera every step at 30, 60, 120 and 144 FPS and on uneven frames
(`metaverse/worlds/icecream/play.coax`).

## Budgets (`metaverse/engine/core/budget.coax`)

A realm declares what one frame may use, a `FrameBudget`: fixed steps (8,
the clock's cap), vertices, draw records and the bytes the page host holds
for it (its state, vertex buffer and uniforms, as `coax/web/host.js` sizes
its arena). A `BudgetMeter` counts each frame. `budget_take` takes a request
whole or refuses all of it, counts the refusal, marks the frame over budget
and keeps the first refusal (frame, kind, request, used, limit) for the
report; `budget_ok` is what a check asserts.

- A declaration is valid only when its vertex limit is below the realm's
  vertex buffer (`budget_declared`). The realms' quad writers stop at a full
  buffer, so a clipped frame always passes the limit and fails the check.
- Every realm's file declares one (`GARDEN_BUDGET`, `STAIR_BUDGET`, ...) and
  has a check, "... frames fit its declared budget", that draws three frames
  at each of three screens (1440 by 900 at 1x and 2x, a 390 by 844 phone at
  3x). The limits are the native peaks of 120 frames a screen plus a
  quarter (vertices) or a tenth (bytes); book chapter 16 has the table.
- The first run found Hold the Stair's swarm stage drawing 39,318 vertices a
  frame into a 36,000-vertex buffer: 3,318 clipped every frame. Its buffer
  is now 52,000 and its budget 48,000, and with the old buffer its check
  fails.

Checks: the planted overflow (one vertex too many is refused whole and
reported), takes, peaks and ties, measured frames over budget in each kind,
counts below zero, unknown kinds and a sum past the largest `int`.
Mutation: 139 of 139 killed. Steps are measured per realm (Loop, above):
Hold the Stair's, Orbit League's and Dead Gears' budget checks take each
frame's steps, a 3 s stall's included, and `metaverse/engine/move/player.coax` checks the
walkers'. Refusal inside the writers is still to do.

## Assets (`metaverse/engine/core/assets.coax`)

An asset is known by its content: its `AssetId` is the SHA-256 of its bytes,
written as the 64 lowercase hex digits `sha256sum` prints. Two realms that use
one mesh share it, and an edited texture is a new asset under a new name. An
`AssetRegistry` holds what a realm has loaded against a declared byte limit
and 64 slots. `asset_admit` takes a pack (its entries and the ids its table
names) whole or not at all:

- an entry whose bytes don't hash to its table's id is refused
  (`ASSET_MISMATCH`, with the entry);
- a pack whose new bytes would pass the limit is refused
  (`ASSET_OVER_BYTES`): bytes already held, and an entry repeated in the
  pack, count once;
- a pack that needs more slots than are free is refused (`ASSET_FULL`), and
  a table that doesn't match its entries one for one is `ASSET_MALFORMED`.

A refusal changes nothing that is held; it is counted and the first is kept
for the report, as a frame budget's is. `asset_release` drops one use, and
the last use frees the bytes and the slot. Checks: SHA-256 vectors and
sha256sum's hex read back; a planted edited texture refuses its whole pack;
shared bytes, a repeated entry, the limit to the byte, a negative limit and
full slots; and over 16 seeded sessions of packs and releases, the registry
matches a plain count of uses and every pack is all or nothing. Mutation:
162 of 162 killed (`--root-only`; SHA-256 has its own gate). The file is
`#authority`. Realm packs (`metaverse/worlds/tools/pack_realm.py`, `VPK1`) don't load
through it yet: that is the asset path of
[book chapter 53](../../books/metaverse-engine/ch053-bring-in-assets.md). A page that
links it beside another library that loads `sha256-kernel.coax` gets
`S_hash` and `S_hex` twice (see 691c76ee7f).

## Flight on the fixed step (`metaverse/engine/move/flight.coax`)

A realm that flies declares a `FlightProfile`, looked up by the same realm
name as its collision profile; Fairy Forest's is on and every other realm's
is off. In the air, after gravity, each 1/64 s step hands its vertical speed
to `flight_vertical`: a jump press taken in the air is a wing beat (5.2 m/s
up, or half a rise plus 5.2), the jump held climbs at 3.2 m/s, between beats
you glide at 1.5 m/s, a rise stops past 40 m, and the dive held falls at
7 m/s. The face hands the walker the presses, taps, whether you have wings
(the realm's settings, not in water) and the dive held
(`metaverse_player_input_flying`), and only draws the wings. It replaced
`fairy-face.c`'s once-a-frame flight, which flew higher or lower at
different frame rates. Checks: `metaverse/engine/move/flight.coax` (mutation 0 survivors)
and `metaverse/engine/move/walk.coax` ("a flight of beats, climbs, glides and a dive has
the same states at 30, 60, 120 and 144 FPS and on uneven frames").

Hecate's Cemetery's free orbit, the camera its flight in hands back to,
eases a fixed step at a time from each step's feet
(`metaverse/web/villa.coax` `camera_steps`) and is drawn between the
last two steps; a look turns it at once. Check: "Hecate's camera eases on
the fixed step ...".

## Characters (`metaverse/engine/character/`)

A world that hosts a detailed character keeps a table of `CharacterPack`s
and one `Character` record per placed character (an entity's column). A
pack holds an ECH1 rig (joints, inverse binds, rest pose and the 24
locomotion clips) and its EFC1 face projected for the CPU (face clips and
face bones; the GPU admits the morph deltas on its own). The world copies
the rig into `data` and calls `character_pack_rig`, then
`character_pack_face`. Sizes come from the pack, under declared maximums:
334 joints, 256 morph weights, 20 capsules. Several characters can share
one pack, since a record names its pack by index and every call takes the
table.

- `character_spawn(c, packs, pack)` reads the rig into the record and
  presents its first frame; it refuses an unknown or unadmitted pack.
  `character_place` sets the feet position and heading the world's pass
  reads; `character_despawn` stops the record and zeroes its palette.
- `character_step(c, packs, dt)` runs on the world's fixed step: the idle
  face cycle (source segments every `period` seconds), then the body by
  `mode`: the locomotion graph from the record's inputs (`speed`, `turn`,
  `falling`, or `drive_inputs` with `input_on`/`run_requested`), one clip
  looped in place (`CHARACTER_IDLE`, `idle_clip`), or held for the caller
  to write (`CHARACTER_HELD`, as Valley Lab's TF0290 shot does). It ends
  in `character_present`.
- `palette` is what the GPU reads, in one f32 array: 12 floats per joint
  (three rows of four), then 256 morph weights at
  `CHARACTER_PALETTE_MORPHS`, then 8 floats per capsule at
  `CHARACTER_PALETTE_CAPSULES`. `revision` goes up on every write.
- `idle.coax` is idle life on top: after `character_step`,
  `character_idle_step` blinks the declared face targets, moves the
  declared eye joints in small saccades and rocks a declared breath joint,
  chains the skeleton again from the first joint it turned and writes the
  palette. Names are bound once by exact match against the pack's face
  (`character_idle_bind`); draws come from `metaverse/engine/core/rand.coax` under the
  declared seed. While a face clip is on screen, it owns the eyes and lids.

Echo's own declarations (catalog admission, the orb hand's capsules, her
idle face segments) are in `metaverse/worlds/valley/echo.coax`. Valley Lab and Valley
World run her on this module, with the TF0290 frames byte-identical to the
runtime they replaced. Checks: `metaverse/engine/character/checks.coax`, on authored
rig and face fixtures with no private data.

Mutation (`coax/bin/coax mutate metaverse/engine/character/checks.coax --unit
metaverse/engine/character/UNIT.coax`) kills every mutant in `face.coax` and
`palette.coax`. The survivors elsewhere change nothing a world can see:

- `rig.coax`: `n<0` as `n<=0` or `n<1` (a rig of 0 or 1 bytes already fails
  `echo_rig_valid`), and `n>count` as `n>=count` (only a valid rig that
  fills the whole 14 MB arena tells them apart).
- `pose.coax`: `degrees<0` as `<=0` (at 0 both starts are the same);
  `clip<0` as `<=0` or `<1`, and `idle_clip>=0` as `>0` or `>=1` (clip 0 is
  the answer either way); and the frame clamp's `frames-1`, the frame
  count's offset and `a+1<frames` as `<=` or `a-1` (ECH1 ends each clip on
  its last key, so the clamp only guards rounding, and the next key differs
  only where the blend share is 0).
- `idle.coax`: `t<0` as `t<=0` in the blink weight (the sine is 0 at 0), and
  `j<first` as `j<=first` (equal joints set the same value).

## Cross-realm checks (`metaverse/engine/tests/cross-realm.coax`, `cross-realm-floor.coax`)

Every walking realm steps one controller (`metaverse/engine/move/walk.coax`) with its own
declared collision profile. `cross-realm.coax` runs one session in each of
the seven walking renderers (the Grid, the Haunted House, the Garden, Fairy
Forest, Everglade, Hecate's Cemetery, Dead Gears): a walk, a run, two jumps
and a 0.4 m step up and off, at 60 FPS against the 64 Hz steps.

- **Camera:** the eye drawn each frame moves no further than a run and a
  jump's climb in a frame, and its move changes by at most 0.016 m between
  frames (the Grid's bound). Drawing the last step instead passes three times
  that, so the bound is sharp. A look turns the camera at once in these
  realms, so the session for this check has no turn.
- **Feet:** the feet the figure is drawn at (`walk_feet`) are the physics
  feet between the last two steps, exactly; settled on the ground they are
  the ground's height (0, or the step's top within the capsule's radius of
  it); stepping down they ease from above the ground, never below it. The
  native probes through each realm's real render path are
  `metaverse/engine/tests/check_drawn_feet.py`.
- **Replay:** the session's recorded frames (controls, a turn, the frame
  time, a 0.25 s stall every 97 frames) played into a fresh walker give the
  same walker and eye, bit for bit, every frame; a frame changed at 150 is
  found at 150. Cross-host replay (native against wasm) is the Grid's
  `coax/web/replay-hosts.coax`.
- **Floor grid** (`cross-realm-floor.coax`, its own file because
  `metaverse/worlds/grid.coax` has no `#module`): from 121 positions across the floor,
  fractional ones and ones past its edge included, the lines in view are
  exactly the world's 4 m lattice lines within the fog's reach inside the
  edge, the pieces cover them on the 8 m segments, and a step to the side
  keeps the same lines and pieces.
- **Made realms** (`cross-realm-made.coax`, its own file because
  `metaverse/web/myrealm.coax` declares names the walker's modules also
  use; #12721): a made realm keeps its own controls but steps on
  `metaverse/engine/core/loop.coax` and is pushed out of what stands by the walker's
  `move_across`. A walk, a turn and two jumps at 60 FPS draw you between the
  last two steps, on the ground at 0; the session replays bit for bit with a
  0.25 s stall every 97 frames, and a frame changed at 150 is found at 150.
  `myrealm.coax` checks the same walk at 30, 60, 120 and 144 FPS.

## The Grid on the engine core (`metaverse/worlds/gridwalk.coax`)

The Grid (`/realms/the-grid`) is the first realm whose simulation is one Coax
session on the engine core. `GridWalk` holds you (`metaverse/engine/move/player.coax`), the
phone's thumbs (`metaverse/engine/core/sticks.coax`, moved out of `metaverse/worlds/grid.coax`), the
input buffer and the session's record. The page's C face calls
`gridwalk_frame` once a frame with the keys held, the drag, arrow, tilt and
wheel amounts and the frame's time, passes touches to `gridwalk_touch`, and
reads back where to draw you and the camera. It no longer clamps the frame
time or steps the player itself.

- Each frame's controls are one `Intent` (the stick past its dead zone, else
  the keys) and one `REPLAY_ACTIONS` event. Each fixed step takes its events
  from the record, feeds the input buffer and samples it, so a live session
  and its replay step the same way, and each step leaves a digest.
- Look and zoom are applied on the steps and split among a frame's steps;
  the camera's turn and tilt are drawn between the last two steps.
- A record holds 1,024 frames and 2,048 steps. When either is full, a new
  record starts from the state the session has then, with the frames still
  waiting for a step in its input buffer. A blur, which releases the held
  keys outside any frame, starts a new record the same way.

Checks: `metaverse/worlds/gridwalk.coax` (the keyboard and the touch stick give the
same digests; a tap in a frame with no step jumps on the next; look and zoom
total the same at 30, 60 and 144 FPS; a recorded session replays to the same
digest at every step and a changed frame is found at its step; full records
start new ones that replay), and `coax/web/replay-hosts.coax`: a 1,000-frame
Grid session (keys, Shift, Space, arrows, a drag, the wheel, the stick, a
full push, a look finger, a pinch and taps, at 60, 120 and 144 FPS with a
stall) gives the same digest at every one of its 673 steps natively and in
wasm. The session turns slowly while you walk, so its steps take the sine and
cosine of angles where macOS's libm and wasi-libc round differently (sinf
below a quarter of pi and past three quarters, cosf between, about 3 inputs
in 100): with `sin` or `cos` in place of `math_sin` or `math_cos` in the
walker's steering, the check fails at step 243 or 434.
