# Metaverse water

Water is being ported from the previous Rust engine to Coax in the phases
of its specification, `verse/everglade/previous/water.md`
(copied from `0b401561a0^`, and out of the tree since #13269: read it with
`git show 124b6985e0:verse/everglade/previous/water.md`; see its phased plan). Done: W1 (the physics),
W2 (the shader, on the Coax WebGPU renderer), W3 adapted to today's
Everglade (its river, ponds, weir, rowboats, swimming and floats), W6
(ripples, rowing, wakes, spray, mist and the weir's falling sheet, debris
that floats), most of W5, W4 (the spectral sea, in the water lab), W7
(under the water), W8 (spells and water), W9 (weather), W10 (ocean and
scale) and W11 (measurement), each below. W3's rest (townsfolk wading and
swimming) is done too.

## W1: the physics (done)

[`metaverse/worlds/water.coax`](../../metaverse/worlds/water.coax) is a port of the previous
engine's `physics::water` at its W1 commit (`git show
b399fa2dbe:crates/physics/src/water/`), with the same formulas, constants
and tests. It covers what the specification's "Coupling with
`crates/physics`" section and its W1 status list:

- **Bodies.** `WaterBody`: pond, river, waterfall, ocean, pool, puddle or
  marsh; an outline (polygon, river `Course` with widths, or everywhere);
  a level (constant, or a profile along the course); a density (`FRESH`,
  `SALT`); up to eight Gerstner terms; an optional current.
- **Surface with deterministic time.** `WaveSet`: Gerstner waves whose
  frequencies snap to whole multiples of 2π/T, so each phase is an integer
  counter. `water_body_sample` at tick N equals stepping
  (`water_advance`) from tick 0 bit for bit, and the clock folds on the
  period. `water_seeded` draws terms from a SplitMix64 seed.
- **Point queries.** `WaterSet` grids a zone's bodies so `water_sample` and
  `water_bodies_overlapping` test only the bodies whose bounds cover a cell.
- **Flow grid.** `FlowGrid` (still, uniform, or `water_flow_river`:
  divergence-free potential flow round obstacles from the stream function
  by successive over-relaxation).
- **Buoyancy, drag, currents.** `water_submerged` (exact spherical caps,
  sliced capsules, clipped cuboids fitted to rough water) and
  `water_apply`: buoyancy at the centre of buoyancy, linear and quadratic
  drag relative to the water, angular damping. Bodies on still water count
  as supported, so they sleep; waves and currents keep them awake.
- **Ledger terms.** Each force is a `Push` under `water.buoyancy` or
  `water.drag`; `water_record` enters them into a momentum `Ledger`.

[`metaverse/engine/physics/sim/rigid.coax`](../../metaverse/engine/physics/sim/rigid.coax) holds the rigid bodies water
pushes on: the old `body.rs`, `World::step` without contacts, sleep with
support, and `ledger.rs`.

All fifteen of the old tests are ported as `#test` checks with the old
scenes, durations and tolerances (rigid.coax adds four of its own). Run
them with:

```sh
coax/bin/coax test --library metaverse/worlds/water.coax --steps 500000000
coax/bin/coax test --library metaverse/engine/physics/sim/rigid.coax
```

### Differences from the Rust W1

- Coax has no growable arrays, traits, maps or serde yet. Polygons,
  courses, profiles, flow grids, a set's grid cells and pushes live in the
  caller's arrays and records hold views of them. `Water` (the trait) is a
  `WaterSet`; a single body is a set of one.
- A `WaterSet` whose storage is too small for the requested cell doubles
  the cell until it fits. Samples are the same at any cell size.
- Ledger terms are an enum (`Term`), not strings in a map.
- `WaveSet` refuses a period of 2^32 ticks or more, so the phase products
  are exact in `u64` (the Rust used `u128`).
- The rigid bodies have one collider each at their centre, all dynamic. No
  contacts, joints or kinematic bodies: W1's scenes need none.
- The old restore test round-tripped the world and water through JSON.
  Here it copies them and checks that the copy continues bit for bit.
- Not ported: the `water_buoyancy` timing example and the Water Lab's
  floats, which belonged to the old app.
- Coax has no `acos` or `atan` intrinsic, so rigid.coax defines `acos_d`
  and `atan_d` (checked against `cos` and `tan`).

## W2: the look (done)

The old W2 (`git show 03b7bbe2b0`: `assets/shaders/water.wgsl` v1 and
`crates/verse-world/src/water/{terms,presets,frame,shore}.rs`) on the
Coax WebGPU renderer (`coax/web/host.js`):

- [`metaverse/worlds/water-look.coax`](../../metaverse/worlds/water-look.coax) is the CPU half:
  the seven presets (Jerlov absorption, in-scatter, foam, roughness, shore
  band, crest scattering), each wave's term and the angle constant from
  W1's integer phase counters in f64 so the GPU's f32 never sees a large
  phase, the f32 mirror of the surface the shader draws (checked against
  `water_body_sample` within a millimetre), shoaling, the wind sea, the 16
  analytic detail waves, the tiers (phone: 6 detail waves, glints fade at
  120 m, one foam octave; desktop: 16, 400 m, two), the exact Euclidean
  shore distance the shore foam reads, and the uniform block
  (`WATER_FLOATS` numbers, `W_*` rows).
- `metaverse/web/everglade.wgsl` (the water section) is the GPU
  half: the Gerstner mesh over baked nodes, Fresnel, the sky reflection
  blurred by roughness and pixel footprint, Beer-Lambert absorption over
  the baked depth, in-scatter, GGX glints, crest scattering, the shore,
  crest and white-water foam, flow-advected detail, ripples, and the view
  from under the surface (Snell's window). A host's sky, sun and shadows
  come in through four small hooks, as the old `water_host_*` functions.
- The renderer draws water last, in two halves over the scene with its
  depth: a multiplied transmittance, then the added light (`host.js`
  `waterPipelines`; a page names how many of its last draws are water with
  `coaxial_water_draws`). The page's target is gamma-encoded, so the
  transmittance half multiplies by the encoded transmittance (exact for a
  product) and the light half adds the difference it makes over a mid bed.
- Deterministic time: the water's clock is W1's tick (120 a second), and
  the shader's waves are the body's `WaveSet`, so what you see is what the
  physics and the swimmer read.

Not ported, and why: the Low tier's baked normal tile (the phone draws 6
analytic detail waves instead; no texture pipeline is needed), the
`capture` example and its golden PNGs (the realm's golden screenshot
covers it), the GLES path (the Coax renderer is WebGPU only), and
screen-space refraction (the bed comes through by absorption only).

```sh
coax/bin/coax test --library metaverse/worlds/water-look.coax --steps 500000000
```

## W3: Everglade's river (done, adapted)

The old W3 put ponds, a weir and rowboats in an older Everglade. Today's
Everglade has one 4 m river along x = 88, crossed by the river trail's
bridge, so W3 is that river (docs/metaverse/everglade.md, "The river"):

- `everglade/legacy/v1/plan.coax` carves its bed: a level that falls south and
  stays 0.2 m under the lowest ground beside it, a V 2.2 m deep at the
  middle, and banks that climb one in one to the ground (a ravine in the
  south woods). The bridge's deck spans the cut; you walk over it.
- [`everglade/legacy/v1/river.coax`](../../everglade/legacy/v1/river.coax) is one
  W1 river body on that level profile with a current from
  `water_flow_river` round the bridge's two piles, a gentle wind sea, and
  the nodes the shader draws (13 across, 209 along; the bed's depth and
  shore distance baked from the carved ground). It is its own library: the
  realm's face passes values between it, the page and the controller.
- The swimmer (the old `physics::water::medium` and `verse-world`'s
  breath): ground, wading past 0.4 m, swimming past 1.25 m or off the
  bed, diving with the eye under; a swimmer settles at the float line, an
  idle diver rises at 0.6 m/s. Half speed wading and swimming (SRD 5.2.1),
  a sixth less each Exhaustion level; `metaverse/engine/move/player.coax`'s walk and run
  speeds are unchanged on land (its new `pace` is 1 there). Breath: a
  minute (the Ranger's Constitution is +0), then an Exhaustion level
  every 6 s; the sixth puts you on the nearer bank. No jumping afloat; the
  current carries a swimmer. C dives.
- Floats: three ducks paddling round their stretch of the glade against
  the current and six lily pads on their stems, W1 rigid bodies on
  `water_apply`'s buoyancy and drag.
- Swimming across is allowed: a glade either side of the bridge opens the
  river from z = -40 to 12, so the far bank is reached by water as well as
  by the bridge. Up and down the river past it the forest closes in. The
  plan's reachability and slope checks say so.

- Ponds: four, carved into the woods and opened as clearings
  (`everglade/legacy/v1/plan.coax` `EG_POND`): the Lantern Pond (-77, -11),
  6 m in radius and 3 m deep; the Reed Pond (14, -90), 5 m and
  1.6 m; the Thinking Pond (28, 73), 5.5 m and 2.5 m; the Fern Pond
  (-79, 21), 5 m and 2 m. Each one's level sits 0.25 m under the lowest
  ground 5 m past its rim; its bed is a bowl to that depth and climbs
  0.7 in 1 past the rim to the ground. Each is a W1 pond body in the same
  `water_set` as the river (`river.coax`), so wading, swimming, diving,
  breath and the bank you come back to all work the same; the shader draws
  each as 8 wedges of a disc (`everglade.wgsl` `pond_vertex`) from the
  levels the page passes (`U.ponds`), risen by the rain as the river is
  (W9, `pond_row`). `#lantern-pond`, `#reed-pond`,
  `#thinking-pond` and `#fern-pond` put you on their banks. Each has a
  duck paddling round its middle and three lily pads at 0.6 of its rim,
  floats like the river's.

- The weir (Glade Run's, from the old W3): at z = -30, 19 m below the
  bridge, the level steps down 0.25 m over a sill of six stones 0.12 m
  under the water above it, into a plunge pool 2.5 m round whose middle is
  1.6 m deeper than the channel (`plan.coax` `EG_WEIR_*`, `EG_POOL_*`,
  `everglade_pool_deepen`). The river's level profile is a point every 2 m
  (a ground row, `RIVER_PROFILE`), so the step stays at the sill. The
  nodes carry white water down the drop and churning in the pool
  (`river_bake`). `#weir` puts you on the west bank above it. Its mist is
  W6's.

- Rowboats: one moored at each of the Lantern, Thinking and Fern ponds, a
  W1 rigid body (a 3.2 x 0.4 x 1.1 m hull of 220 kg, riding 6 cm under)
  on a slack line back to its mooring that keeps its bow along the shore
  (`river.coax` `FLOAT_BOAT`); drawn from boxes (`everglade.coax`
  `rowboat`). You board and row them (W6, below).

Townsfolk (W3's rest): the people walking their day wade and swim by the
same rules as you (`metaverse/worlds/water-wade.coax`, shared with `river.coax`): past
0.4 m they wade, past 1.25 m they swim with only their head out, at half
pace either way. Pip the stable hand swims the Lantern Pond after lunch.
Not ported: underwater combat. You swim with the walk clip (there is no swim clip yet), and a
phone has no dive button yet.

## W5: the scene behind the water (done, in part)

A page whose WGSL declares `water_scene` (Everglade) has the scene's light
and depth copied after the scene and before the water (`host.js`
`waterCopyLayout`: the post pass's rgba16float light and the depth32float
depth, at `@group(3)`; the render pass ends, the two copies are made and a
pass that loads both goes on). Pages without it draw as before. With it, a
surface (the river, the fountain's pools) draws in one piece in the light
half over the copy, and the transmittance half only clears what it covers
(`water_whole`, everglade.wgsl); the fountain's falls, drawn over its pools,
keep the two halves.

- **Refraction.** What lies behind is read from the copy beside the pixel
  by the surface's slope, 0.16 m a metre of water up to 1.2 m (0.12 on a
  phone), never from something in front of the surface (its depth is
  checked).
- **Contact foam.** Where the water is much thinner along the view than
  the baked depth to the bed says, something stands in it: a broken white
  line round the bridge's piles, the fountain's column, a swimmer and the
  ducks.
- **Soft edges.** Water thinner than 6 cm against anything fades to what
  is behind it.
- **Reflection** (desktop): 20 growing steps along the ray reflected off a
  nearly calm surface, in screen space against the copied depth; where one
  finds the scene above the water it takes the sky's place in the
  reflection, fading at the screen's edges and past 12 m. This stands in
  for the old plan's planar reflection; a phone keeps the sky.

Measured headless on an Apple GPU (`frametime.ts`, `#river-wade`, the river
filling the view): desktop 1440x900 11.4 ms a frame before and after (the
surface now shades once, not in each half), a phone's canvas 3.2 to 3.8 ms.
W6's particles are soft against the copied depth (below). `#river-wade` starts you in the river north of
the bridge, facing its piles.

## The painted preset (art-styles.md 12, as-painted-water)

`water_preset(WATER_PAINTED)` ("painted", the eighth preset in
[`metaverse/worlds/water-look.coax`](../../metaverse/worlds/water-look.coax)) sets `W_ABSORB + 3`
to 1, and the shader's `water_painted` (everglade.wgsl) draws it in place
of the optics: depth bands (shallow (0.30, 0.72, 0.74) under 0.4 m, mid
(0.10, 0.45, 0.55) to 1.5 m, deep (0.05, 0.22, 0.36) below, each edge soft
over 0.15 m, `water_paint_mid` and `water_paint_deep`), the painted sky in
Schlick's Fresnel with no roughness blur (on a calmer normal, the waves
bending it a third as much, and the sky never more than half), sparkles on
a 0.15 m grid (0.25 m on a phone) within 4° of the key's reflection,
twinkling, a 0.25 m white shore line with a broken inner edge, white water
round the bridge's piles, W6's ripples as white rings, and thin broken
streaks carried along the current. The bands take the land's light and its
shadows. The physics, the mesh and the swimmer are unchanged. Everglade's
river is drawn in it (eg-paint-river); Fairy Forest's stream had its own
copy in fairy.wgsl first.

Caustics (from W7): `water_caustics` lights what lies under the water at
rest (the river's bed and banks) with the ridges of two drifting noise
fields, faded in over the first 0.1 m and out with depth, in the key's
light and shadow.

## The fountain (verse-water-fountain)

The commons' fountain is lathed stone with its water drawn by the water
shader (everglade.coax `lathe`, everglade.wgsl `lathe_vertex`,
`fountain_vertex`):

- **Stone.** A profile of (radius, height) points turned about the axis,
  48 sectors round, in 8 wedge instances of 6 sectors by 28 segments so one
  stays inside the pack's 1,024 identity indices (`SHAPE_LATHE`, its own
  draw before the water). The basin: a dished floor, the inner wall, a
  rounded coping lip, the outer wall and a plinth, 6.6 m across. The column:
  a moulded base, the shaft, a collar, the upper bowl (floor, lip,
  underside) and a finial. `carved` shades it as coursed blocks (0.26 m by
  0.6 m, staggered), each its own tone, dark joints, streaked weathering,
  wet below the water and a mossy band at the waterline.
- **Water.** After the river's patches, 32 instances of the water draw: the
  basin's pool (8 wedges of rings and sectors) and the upper bowl's (4), in
  the painted look at 1.2 and 1.4 times their depth (the basin is 0.4 to
  0.6 m deep), the bands taken 85% of the way to a bright teal
  (`water_painted_teal`, (0.12, 0.70, 0.64)) with the sky at most 0.33 of it with a shore line half a river's width; 8 streams leaving the
  bowl's lip at 0.7 m/s and falling as thrown water does for 0.555 s to the
  pool 1.77 m out, each a tube that leaves the lip as a broad tongue; 4 arcs
  of the jet from the finial into the bowl; and 8 splash crowns where the
  streams strike. Where they strike the pool churns white, runs outward and
  rings spread (`fountain_pool_shade`). A stream is streaked, broken teal
  and white with the sky in its rim (`fountain_fall_shade`).
- **Caustics** on the basin's floor and the bowl's (`fountain_depth_at`
  feeds `water_depth_at`).
- **In your way** as a round body the plinth's 3.32 m across
  (everglade.coax `bodies`), not the plan's 6 m box.
- Two numbers ride in the water block's spare `W_GRID2` z and w: the ground
  under the fountain and 1 when it is drawn (everglade.coax `U_FOUNTAIN`).
  On a phone the pools and streams take the phone's coarser quads; the
  fountain adds 1,536 water triangles there.

## W6: ripples, boats, wakes and spray (done)

**Ripples.** `water_look_ripples` puts 24 expanding rings in the uniform
block (the old `frame.rs` ripple field); the shader bends the normal by them
and draws a foam rim on young ones. In Everglade you splash where you come
into the water and leave a ring every 0.35 s you move through it, weaker
diving.

**Rowing** (`river.coax` `everglade_river_board`, `_row`, `_leave`). Within
1.2 m of a rowboat's hull the prompt reads E · BOARD THE ROWBOAT (a phone's
talk button does the same). Aboard you sit on its thwart (medium
`MEDIUM_BOAT`: dry, breathing, out of the water's rules) and W and S row
ahead and back, A and D turn. Each 1.25 s stroke pulls in its first 45%
(420 N at its height, the keel's drag quadratic along and stiff across, your
80 kg in the boat); turning rows one oar (480 N m). The oars sweep with the
stroke, splash at the catch and drip as they lift. E · STEP ASHORE puts you
on the nearest place round the hull no deeper than a wade, else in the water
beside it, and ties the boat up there. A boat's hull is a pair of capsules
you can't walk or swim through (`everglade-face.c` `with_hulls`), and the
water isn't drawn inside it. Rowed into the bank, a boat stops at the
water's edge instead of running its bow into the grass: at the start each
pond bakes how far the water stays deep enough for the hull (0.3 m) in each
direction (`boat_rooms`), and after each step the hull's corners and ends
are pushed back inside and its speed outward dropped (`boat_shore`).
`#rowboat` starts you in the Lantern Pond's.

**Wakes** (`wake_follow`, `water_wake` in everglade.wgsl). You (or your
boat) and the duck nearest the eye each lay a point behind every 0.3 s
they move on the water (8 points, 2.4 s). The shader draws Kelvin's 19.5
degree wedge from each segment, its diverging and transverse waves bending
the normal, and a white trail of foam fading down it.

**Spray, mist and drips** (`everglade_river_fx`). 64 particles, a fixed
ring (a new one takes the oldest's place): spray thrown up and falling, mist
drifting off the weir and its pool (3 a second, only within 80 m), drips off
the oars, and W8's steam. They draw as camera-facing discs in the water's
draw (one instance a kind, so no new pipeline), soft against the copied
depth and faded right at the eye.

**The weir's sheet.** The 0.25 m step reads now: a thin falling sheet from
the sill's lip down to the pool on a ballistic curve, streaked, white at its
foot, across the wet width only.

**Debris** (`metaverse/worlds/demolish.coax` `demo_step_wet`). What a spell breaks over
the water falls in with a splash (a ring and spray, no dust), and its
chunks float or sink by their matter: wood and cloth at 600 kg/m3 ride the
surface and the current carries them for up to 90 s before they lodge;
stone, brick and iron sink to the bed. Everglade passes the river's levels
and current and the ponds on its ground grid (`everglade.coax`
`water_grid_build`).

Measured headless on an Apple GPU (`frametime.ts`, GPU p50, the build
before against after, back to back on a busy machine): `#weir` 11.2 to
11.8 ms at 1440x900 at device pixel ratio 2 and 3.2 to 3.6 ms at 390x844
on the phone tier (the sheet and the mist); `#lantern-pond` 12.3 to 13.2
ms and 6.5 to 6.3 ms; `#river-wade` on a phone 5.9 to 4.9 ms (within the
noise: a still swimmer's faded wake is skipped). `#rowboat` 13.9 ms and 5.5
ms. No allocation a frame: the particles are a fixed ring in the River and
the trails a fixed 66 floats.

Ponds on a phone (October 29): the painted water now skips what comes out
nothing for a pixel (a pond's still water has no current streaks, nothing
churns white, most of it is far from the shore line, and almost none of it
touches something standing in it), sums the soft shadows once instead of
twice, and lights the contact foam only where there is some; the picture is
the same. Measured at `#lantern-pond` on the phone tier with this machine's
load near 30: drawing no pond at all saves 0.7 ms of the summed pass times
(7.6 to 6.8 ms) and 0.1 ms of the frame's span (1.4 to 1.3 ms), so most of
that view's cost is the Deep Wood around the pond, not its water; the
build before and after differ by less than the run-to-run noise (6.3 to 6.6
ms either way).

```sh
coax/bin/coax test --library everglade/legacy/v1/river.coax --steps 2000000000
coax/bin/coax test --library metaverse/worlds/demolish.coax --steps 2000000000
```

## W8: spells and water (done)

[`everglade/legacy/v1/water-spells.coax`](../../everglade/legacy/v1/water-spells.coax) holds the rules,
as pure functions over `everglade/legacy/v1/srd5.coax`; Everglade's bar casts on
them (`everglade-spells.coax`):

- **A spell aimed over water strikes its surface**, not the bed; its ring
  lies on the water.
- **Lightning in water** (the old plan's rule, ours): a creature wading,
  swimming or diving in the same body within 6 m of a lightning spell's
  contact point, and not in its blast, makes a Dexterity save against the
  caster's DC and takes half the lightning on a failure. Sitting in a boat
  insulates. In Everglade the save is yours (+3 against DC 15) and the line
  over the bar adds THROUGH THE WATER: YOU SAVE, THROUGH THE WATER: 55 TO
  YOU or THE BOAT KEEPS YOU OUT OF IT.
- **Fire meets water** (the SRD): fully under water you have Resistance to
  Fire (`water_fire_taken`), and a fire spell on water raises steam, not
  scorch.
- **Each spell's splash:** Meteor Swarm a crown of spray, two rings and
  steam; a bolt a flash of steam and spray; the Water Orb a burst of spray
  and rings; debris a small splash. Ducks, pads and boats within reach are
  thrown back.

```sh
coax/bin/coax test --library everglade/legacy/v1/water-spells.coax
```

## W4: the spectral sea (done)

[`metaverse/worlds/water-spectrum.coax`](../../metaverse/worlds/water-spectrum.coax) is a port of
the previous engine's `physics::water::{spectrum, fft}` and `verse-pbr`'s
baked tile (`git show 0b401561a0^:crates/physics/src/water/spectrum.rs`,
`fft.rs`, `spectrum_tests.rs`, `crates/verse-pbr/src/water/tile.rs`), with
the same formulas and constants:

- **Spectrum.** JONSWAP from wind speed and fetch with the TMA depth
  factor, the finite-depth dispersion relation, Hasselmann's
  frequency-dependent `cos^2s(theta/2)` spreading with Horvath's swell term
  and a standing share, the significant height.
- **Synthesis.** Each lattice mode's amplitude is the spectrum integrated
  over its cell (variance by Parseval, not a draw), a seeded phase, and a
  frequency snapped to a whole multiple of 2 PI over the loop, so its phase
  is an integer counter on W1's clock: a tick reproduces its tile bit for
  bit and the loop folds. A radix-2 inverse FFT (f32) makes height,
  choppy displacement, slopes and the Jacobian per tile.
- **Cascades by tier.** Up to three tiles 5.3 times smaller each split the
  wavenumbers into bands; cascade 0 is the gameplay band at 64^2
  (`wsp_field`: displacement and the water's velocity, sampled bilinearly,
  with `wsp_surface_height` inverting the displacement as W1 does).
- **The phone's baked tile.** `wsp_bake_tile`: one tick of a half-metre to
  8 m sea, slopes scaled to 0.085 RMS, with a mip chain whose third channel
  is the slope variance the averaging lost (Toksvig).
- **Whitecaps and the foam field.** `wsp_foam_step` makes foam where the
  Jacobian falls under a threshold set so the share of white water is
  Monahan's `3.84e-6 U^3.41` for the wind, and lets it decay.
- **Shallow water and surf.** `wsp_surf`: a wave's wavenumber over depth,
  its shoaling gain (energy flux kept) and how far it is past McCowan's
  0.78 breaking limit.

The old tests are ported as checks (the FFT against the direct sum, tile
variance against the spectrum's integral for four seas, loops and
reproduction, the published shape, sharpening crests, the gameplay band's
consistency), plus the surf and the baked tile. To fit the evaluator's
budget they use 64-texel tiles (the old moderate sea used 128), 8 ticks
(32) and an 8 by 8 band integral (12 by 12), so the short cascades' mean
over the loop is held to 6% (2%) and the whole surface to 4% (2%).

```sh
coax/bin/coax test --library metaverse/worlds/water-spectrum.coax --steps 2000000000
```

Not ported: the old `Field` cache (a caller keeps its own tile), the
`water_fft_cost` example (W11 measures the lab instead), and the
WaveSet's spectral mode in `metaverse/worlds/water.coax`: Everglade's 4 m river has
no fetch for a spectral sea, so it keeps its Gerstner waves.

### The water lab (/realms/waterlab)

Where the water system shows what Everglade has no place for: an unlisted
realm ([`waterlab.coax`](../../metaverse/web/waterlab.coax),
`waterlab-face.c`, `waterlab.wgsl`) with no assets, one traced pass. A sea
to the horizon on a 7 m/s wind (`?wind=`) breaks on a sloping beach, in the
painted look of the river (depth bands, the painted sky in Fresnel on a
calmer normal, sparkles, white paint for whitecaps, surf and the waterline)
under BotW's hazy teal air. Each frame the CPU synthesizes the tiles at the
water's tick and packs them into the uniform block as half floats: cascade
0's height, foam and slopes, and the finer cascade's slopes on a desktop or
the baked tile on a phone (`?tier=phone` forces it). Toward the beach the
shader shoals the band (`shoal_gain`), integrates the shallow wavenumber
across the beach for the surf's phase, and paints the crests past McCowan's
limit white. `?t=` holds a moment (goldens hold 12 s); `?yaw=`, `?pitch=`,
`?dist=` place the view.

Measured headless on this Mac (Apple GPU, `frametime.ts`): 0.71 ms GPU per
frame at 390x844, 1.59 ms at 1440x900 at device pixel ratio 2, with the
CPU's synthesis inside a 1.7 ms frame. W11 takes the phone numbers on real
devices.

## W7: under the water (done)

[`metaverse/worlds/water-under.coax`](../../metaverse/worlds/water-under.coax) ports the old
underwater module as numbers the shaders mirror, with its tests:

- **The waterline across the view.** `water_under_line` finds where the
  surface crosses the near plane per column, so a camera half in shows the
  world split, the top above and the bottom under, with a meniscus line
  on a desktop.
- **Submersion and fog.** `water_submersion` and `water_under_share` say how
  far under the eye is; `water_fog` is Beer–Lambert absorption per channel
  (reds go first) plus inscatter lit by the sun.
- **Snell's window.** `water_snell_angle` and `water_snell_transmit`: from
  below, the sky shows inside a 48.75° cone and the rest of the surface
  mirrors the water.
- **Tiers.** `water_under_tier`: a phone draws 48 motes and no shafts, waver or
  meniscus. A desktop draws 160 motes, 16 samples of sun shafts, a 0.004
  waver and the meniscus.
- **Sound, computed only.** `water_under_muffle` is the RBJ 450 Hz low-pass a
  submerged listener hears through, checked by its gain: 1 at 0 Hz, -3 dB at 450 Hz and under 0.012 at 4.5 kHz.
  Nothing plays it, and no test plays sound.

**Everglade.** `everglade/legacy/v1/river.coax` writes the eye's height over the
river into `W_CONTROL.w`. `water_under_view` in `everglade.wgsl` then fogs
every scene pixel and the sky under that line, with motes and, on a desktop,
shafts. Caustics (`water_caustics`) already light the submerged bed.
Holding C dives (`#river-wade` spawns in the river), and the camera comes
down to your head, looking level along the river, so the view goes under.
On a desktop, Everglade's post pass (`post_fs`, `water_waver_at` and
`water_meniscus`) wavers the view by about 3 pixels where the near plane is
under the river and draws the meniscus where the surface crosses the lens.
Both do nothing while the eye is more than 0.2 m from the water.

**The lab.** Q dives the lab's camera and E brings it up (`?depth=` sets it).
The traced pass draws the split line, the waver, Snell's window, shafts,
motes and caustics on the sand.

Measured headless (`frametime.ts`, GPU p50). Everglade diving: 3.09 ms at
390x844 on the phone tier (3.93 ms on the surface), and 15.2 ms at 1440x900
at device pixel ratio 2 (12.1 ms on the surface; the shafts cost 3 ms).

```sh
coax/bin/coax test --library metaverse/worlds/water-under.coax --steps 2000000000
```

## W9: weather (done)

[`metaverse/engine/world/water-weather.coax`](../../metaverse/engine/world/water-weather.coax) ports the old
`physics::water::weather` with its tests. The weather is a pure function of
the zone's climate, its seed and the world tick (120 Hz from the page's
clock), so every visitor, a late joiner and a replay see the same sky with
no messages:

- **The schedule.** Ten-minute blocks draw clear, overcast, fog, rain or a
  storm from the climate's weights (`weather_temperate` for Everglade,
  mostly clear; `weather_coastal`, wetter and windier), blend over 60 s, and
  vary the rain and the wind with seeded smooth noise. A storm flashes with
  lightning.
- **SRD effects.** `weather_heavy` (Heavy Precipitation) and
  `weather_strong_wind` (9 m/s and over; it disperses the fog).
- **Spell weather.** `WeatherOverlay`s for Create Water's rain, Sleet Storm,
  Fog Cloud, Call Lightning's cloud and Storm of Vengeance. Each is a local
  area with a start tick and a duration that never changes the schedule.
- **The ground and rising water.** `weather_ground` integrates the wetness
  and the puddles over the last hour on a 30 s grid fixed to the tick.
  `weather_rise` is the mean rain over the last 30 minutes times 0.15 m, and
  `weather_flow_gain` (up to 1.6) speeds the current for it.

**Everglade.** `weather_frame` in `everglade.coax` samples the schedule each
frame and writes `u.weather` (three rows after the lamps). It also integrates
the ground and the rise once a second.

- **Under cloud.** The key light dims, the ambient dims, and the painted sky
  and haze go blue-grey. Fog and rain thicken the haze.
- **In `everglade.wgsl`.** Rain falls as wind-tilted streaks on cylinders
  round the eye (2 layers on a phone, 4 on a desktop). Drops ring the river
  and the puddles (`weather_rain_slope`). Wet surfaces and characters darken
  and take a painted sheen. Puddles fill the ground's hollows and mirror the
  grey sky, never the sun's disc. Lightning flashes the sky and the ground.
- **The river.** `everglade_river_weather` raises the river by the rise, on
  the surface and in the swimmer's rules, and speeds its current by the gain.
- **Pinning it.** `?weather=clear|overcast|fog|rain|storm` pins the state.
  A still page (a golden) keeps a calm sky unless it is pinned, so the
  goldens don't change with the schedule.

Not ported: the old splash-back and eave drips, and a swimmer staying wet
after leaving the water.

Measured headless (`frametime.ts`, GPU p50). In a storm: 4.76 ms at 390x844
on the phone tier (3.60 ms clear), and 12.5 ms at 1440x900 at device pixel
ratio 2 (8.7 ms clear).

```sh
coax/bin/coax test --library metaverse/engine/world/water-weather.coax --steps 2000000000
```

## W10: ocean and scale (done)

[`metaverse/worlds/water-ocean.coax`](../../metaverse/worlds/water-ocean.coax) holds the CPU half
of the old W10, with its checks:

- **The clipmap** (Losasso and Hoppe 2004, the plan's M2). The sea is nested
  square grids round the eye: level 0 a full grid of n by n quads, each next
  level twice the spacing with a hole of n/2 by n/2 quads where the level
  inside it lies. A level's centre snaps to twice its spacing, so its vertices
  never swim, and the level inside sits in the hole exactly (0 or 1 quad off
  centre a side). In the outer eighth of a level its odd vertices slide onto
  the next level's grid, so where two levels meet every vertex of the finer
  one is a vertex of the coarser: no cracks, no T-junctions. The last row of
  the last level is pulled out to 40 km (the skirt). A phone draws 32 quads a
  level from 0.5 m (10 levels, 47,616 vertices), a desktop 64 (9 levels,
  172,032); a high eye drops the finest levels. The checks: every point of
  the sea is under exactly one quad, vertices stay put as the eye moves
  within a snap, every morphed edge vertex is a vertex of the next level, and
  both tiers reach 3 km inside their vertex budgets.
- **Streaming across 8 m cells** (M1). What a body has per place lives in a
  pool of 48 cell slots, 5 by 5 texels each (2 m), with a 16 by 16 window of
  cells round the eye saying which slot holds each cell (`ocean_cells_step`).
  Cells come in nearest first, at most 4 a frame, stay while they are in the
  window, and leave when nearer cells need their slot; a cell with no slot
  falls back to the analytic field, so streaming changes the cost and never
  what is drawn. The pool is under 6 KiB of GPU memory. The checks: the
  first cells in are the eye's own and its neighbours, wandering back and
  forth over a cell's edge bakes nothing new after the first swing, and a
  walk along the beach streams cells in and out.
- **The simulated and visual split** (M3), checked as two clients, a phone
  (one cascade and the baked tile) and a desktop (two cascades): the gameplay
  band (cascade 0, `wsp_field`) is the same numbers bit for bit on both at
  every tick, a late joiner's tick folds to the same, the render tile each
  draws of that band is the gameplay surface within a millimetre, and where
  the eye is changes the clipmap, never the surface. The finer cascade, the
  baked tile, the foam field and the clipmap are each client's own; nothing
  the physics reads depends on them.

**The coastal test scene is the water lab** (`/realms/waterlab`, as the
plan's capture example). Its sea is now the clipmap: `waterlab.wgsl`'s
`surface_vs` rebuilds each vertex from its index and the levels' numbers in
the uniform block, lifts it by the sea's height (shoaled and breaking toward
the beach) and moves it by cascade 0's choppy displacement, which the CPU
now packs as two signed bytes a texel (`W_CHOP`); `surface_fs` shades it as
the trace did. `bg_fs` traces only the sky and the beach and writes their
depth, so the mesh hides behind the sand. The coast's bed depth and surf
phase (the integral of the shoaling wavenumber across the beach, 8 taps a
lookup before) come from the streamed cells. Heights fade out past 2.5
cascade-0 patches, where the quads grow too coarse to carry them; the
normals keep the detail. `?sea=traced` draws the old traced sea to compare;
under the water (`?depth=`, Q) the trace draws everything as before.

The host (`coax/web/host.js`) gained the general piece: a traced page with
`surface_vs`, `surface_fs` and `coaxial_surface_vertices` gets a depth
buffer, and that many vertices draw after `bg_fs` with no vertex buffer.
Its pipeline is made with the page's others, before play.

Differences from the old W10 (`verse/everglade/previous/water.md`, its
W10 status): its levels were uploaded ring by ring and morphed by the eye's
distance (Strugar 2009); here the vertex shader builds them from an index
and morphs by place in the level, which needs no buffer and keeps the seam
exact. Its streamed field was 128 m pages of 8 m cells in a texture atlas;
Coax pages have a uniform block, so the cells are its words. Not ported: its
`physics::water::Event` list (level, ice and dam changes with start ticks:
W8's ice will need it; W9's rising water is a pure function of the tick),
its capture example's PNG set (the lab's golden covers it), and its bay
scene, which is [the coast](coast.md)'s C1 to C6.

```sh
coax/bin/coax test --library metaverse/worlds/water-ocean.coax --steps 2000000000
```


## The open sea by its optics (SLAB)

SLAB's sea (`/worlds/slab`) is drawn by what light does at the water, not by a
painted preset. The shared pieces are two modules any realm can load:

- `metaverse/engine/render/shade/water-optics.coax` is W2's optics as shader
  arithmetic with no uniforms of its own (`wo_*`): Fresnel's reflectance and
  its mean over a rough sea, Beer–Lambert attenuation, the deep water's
  reflectance, the GGX glint, the crest's phase function, Snell's window and
  the caustic net. Every number is in light's own scale, so a realm decodes
  its sky before it calls them and tones the result after.
- `metaverse/worlds/water-sea.coax` is the CPU half (`sea_*`): the slope statistics
  of a spectral sea, a finer cascade's whitecaps, the Beaufort scale's foam
  streaks and spindrift, a water type's optics, and the weather that goes
  with a wind.

`metaverse/web/gpu/slab-sea.coax` and `metaverse/web/slab-sea.coax`
are SLAB's use of them. Everglade's W2 shader still carries its own copy of
the same terms (`eg_water_*` in `gpu/everglade-v1/gpu.coax`); moving it onto
`wo_*` without a change to its pictures is not done yet.

**What is drawn.** A pixel of sea is the sum of four lights:

1. The sky, mirrored by Fresnel's share. A rough sea's facets lean toward the
   eye, so it reflects less at grazing angles than a flat one
   (`wo_mean_fresnel`, Bruneton and others 2010), and the mirrored direction
   is lifted by the slopes' spread.
2. The water's own colour: the daylight that went in and was scattered back
   up, `0.33 b_b / K_d` under the surface (Gordon and others 1975) times the
   0.54 that leaves it. `K_d` is Jerlov's by water type; the backscatter is
   pure sea water's (Morel 1974) plus particles that grow with the type's
   turbidity, `0.0003 + 0.06 (K_d(550) - 0.064)` per metre (our fit: clear
   ocean comes to a blue reflectance near 4%, coastal water to a green one
   near 1.5%).
3. The sun's glint: GGX whose `alpha²` is the mean square slope that no drawn
   tile holds.
4. Light through the crests, seen looking toward the sun.

Whitecaps, wind streaks and spindrift go over that as lit diffuse foam.

**Slopes.** A desktop draws three cascades: cascade 0 (the sea the hull
floats on) as geometry and slopes, and two finer ones as slopes only, down to
waves about a metre long. Cascade 0 is the same sea however many finer
cascades are drawn over it, so the heights the hull samples are the heights
drawn. Cox and Munk (1954) give the whole sea's mean square slope from the
wind, `0.003 + 0.00512 U`. What the tiles hold is summed from their own
spectrum (`sea_cascade_mss`); the rest is the glint's roughness
(`sea_tail_mss`). Where a pixel covers a cascade's texels its slopes fade out
and their variance joins the roughness, so the distant sea is a smooth sheen
and not a shimmer.

| Sea | Wind, m/s | Cascade patches, m | Mean square slope held by the tiles | Cox and Munk's |
| --- | --- | --- | --- | --- |
| calm, 0.5 m | 4.8 | 619, 117, 22 | 0.0008 | 0.028 |
| trade, 1.5 m | 8.4 | 898, 170, 32 | 0.0033 | 0.046 |
| equator-max, 2.8 m | 11.4 | 1,101, 208, 39 | 0.0075 | 0.061 |
| rough, 4 m | 13.7 | 1,245, 235, 44 | 0.012 | 0.073 |
| gale, 10 m | 21.6 | 1,686, 318, 60 | 0.041 | 0.114 |
| hurricane, 14 m | 25.6 | 1,888, 356, 67 | 0.065 | 0.134 |

**Whitecaps.** Cascade 0's foam is W4's (its Jacobian under a threshold). Its
texels are 10 to 30 m wide, so the fine tile makes its own foam at 2 to 6 m:
the share of the tile where its Jacobian is least (`sea_share_threshold`
counts it from the tile, because a short wave's Jacobian is skewed). Foam
streaks along the wind begin in a near gale (Beaufort 7) and are dense by a
strong gale; spindrift begins in a strong gale (Beaufort 9). SLAB now draws
all of its open-sea foam from the foam field (next section).

**Water types by site** (our reading of Jerlov's 1976 map):

| Site | Type | A diver's sight |
| --- | --- | --- |
| Kona | I | 24 m |
| Guam | IA | 23 m |
| Puerto Rico, the equator | IB | 23 m |
| California | III | 16 m |
| Texas shelf | coastal 3 | 10 m |
| The fjord | coastal 5 | 7 m |

The sight is 3.9 beam attenuation lengths (2% contrast), with the beam
attenuation taken as `K_d(550) / 0.4` (our planning ratio).

**Weather.** W9's states drive the sea's light. With no weather chosen the
state follows the wind (`sea_weather_auto`): a storm from Beaufort 10, rain
from Beaufort 8, overcast from Beaufort 6 in the site's storm season, clear
otherwise. `sea_weather` turns the state into the sun's and the sky's shares
of light, and the air's haze length. A storm's rain leaves about 7 km of
visibility (our planning value between rain bands); a full overcast passes
about 7% of the direct sun and 45% of the sky's light (Kasten and Czeplak
1980 give 25% of the global radiation under 8 oktas). The picture dims by
less than the light does, as an eye or a camera would open up.
In the photoreal style (SLAB's own; `docs/metaverse/photoreal.md`) the sea's
surface is lit by the frame's sun and sky in light's own scale and shown
through the frame's film (`slab_sea_top_*` in `gpu/slab-sea.coax`), so the
water and the platform are one picture. The weather goes into the frame's sky
itself: `slab_photo_frame` hands `pr_frame_sky` the weather's cloud, its
shares of sun and sky and its haze length, and the engine's sky draws the
overcast (`PrSky.cover`, `sun_share`, `sky_share`).
The HUD's Change group has a Weather menu that holds a state;
`?weather=clear|overcast|fog|rain|storm` and key C do the same.

**Under the sea.** The same water type sets what the eye sees there: the
daylight left at depth, the water's own glow, the beam attenuation along the
view, the sun's shafts, and the surface from below with Snell's window. Real
water shows a diver about 23 m at Guam, and the hull is 1,000 m long, so the
underwater view opens as a survey: the water is drawn about 64 times clearer
than it is there, with a fill light, and the foot line on screen says so. The
switch "Show the water as it is" under See inside (key X, or `?water=real`)
draws the water as it is. Where the site's water is shallower than 250 m the
bed is drawn, with the platform's shadow on it (one shadow ray toward the
refracted sun) and a caustic net that fades with depth as `1 / (1 + depth /
25 m)`. The sun's shafts in the water stop where the ray toward the sun
passes through the hull (`slab_sea_hull_shades`), so the water under the hull
is dark and the shafts show beyond it.

**Rain and lightning on the sea.** In rain and storm each drop near the eye
rings the surface for 0.6 s (`gpu/slab-rain.coax`); where a pixel is wider
than the rings the rain adds to the mean square slope instead, so the sheen
goes matte. The drops are on the world's clock, so a fixed `?t=` draws the
same rings. A lightning flash lights the photoreal frame's sky light as well
as the painted sky (`sea_look_flash`), and the sea mirrors the lit cloud.

**Cost.** Headless Chrome on an Apple M-series GPU, GPU time p50 (p95), on a
machine busy with other builds: the opening view at 1440×900 went from 2.06
(2.25) ms to 2.34 (3.33) ms, the hurricane from 2.20 (3.74) ms to 3.95 (6.73)
ms with its rain, cloud deck and streaks, and the view under the sea takes
1.37 (2.02) ms. The phone tier at 390×844 keeps one cascade and a baked fine
tile: 0.40 (0.44) ms before, 0.62 (2.39) ms after.

**Checks.** `coax/bin/coax test --library
metaverse/engine/render/shade/water-optics.coax` and `coax/bin/coax test
--library metaverse/worlds/water-sea.coax --steps 2000000000`.

## Foam as a state of the sea

`metaverse/worlds/water-foam.coax` keeps the white water of an open sea as a field
the simulation carries, not a pattern a shader draws. It is N by N texels over
cascade 0's patch, so it repeats as the sea does, and its origin rides the
drift of what floats (the current and 3% of the wind), so the drift blurs
nothing. Each texel holds two shares of white:

- **Whitecap.** A texel breaks where the Jacobian of the displaced surface is
  under a threshold counted from the field, so a stated share breaks at a
  moment. The foam stays as the crest moves on and its area e-folds in
  3.53 s (Monahan and O'Muircheartaigh 1980). The breaking share is the whole
  cover over the field's trail ratio, measured from the field: 7 with two
  cascades' Jacobians, 4.1 with cascade 0's alone (`foam_break_share_of`),
  so the mean cover comes to Monahan's `3.84e-6 U^3.41` within a factor of
  two (measured: 3.0% against 2.9% at 13.7 m/s, 10% against 14% at
  21.6 m/s).
- **Lane foam.** From a near gale a share of the lost whitecap foam stays on
  for about a minute (our assumption), and Langmuir's cells carry it
  sideways into windrows `4.8 s × U` apart (Faller and Woodcock 1964) at
  0.85% of the wind (Sutcliffe, Baylor and Menzel 1963). Finer windrows at
  an eighth and a sixty-fourth of the spacing (Assaf, Gerard and Gordon
  1971) are under a texel: a renderer draws them as lines.
- **Spume.** From a strong gale a texel that has just broken can launch one
  burst of the engine's spray (`foam_spume_row`, all mist).

A field is a pure function of its sea and its moment: `foam_run` makes the
field of a fixed moment from the seconds before it. `foam_pack` packs it for
a storage buffer: a 16-float head (size, patch, origin, the windrows'
lattice, the mean cover) and two texels a word (the whitecap over 255, the
lane foam over 126, so no word is a NaN's pattern).

SLAB is the first page to draw it (`metaverse/web/slab-foam.coax`,
`gpu/slab-foam.coax`): 256 squared texels on a desktop and 128 squared on a
phone, stepped every 0.2 s and sent through the frame store when it steps.
Under a texel the drawing decides only where the white goes (a soft crest
band when fresh, a dimmer lace as it thins, lines for lane foam); a pixel
sees the texel's share on average, and a pixel wider than a texel sees the
field's mean. Near the eye, where a texel is wider than about half a pixel,
the field's breaks run in clumps of several texels along a long wave's trough,
and drawn as they are they read as flat floes 20 to 80 px across. There the
drawing keeps a quarter of where the field broke and spreads the rest evenly
(`mean + 0.25 (local - mean)`, so the mean cover is unchanged), and puts the
white on short crest streaks sized to the pixel (`slab_foam_streak`, two
octaves of value noise mapped through their own measured distribution so a
cover `c` whitens a share `c`, blended across octaves of the pixel's size so
the pattern does not bend with distance). The wall's foot band uses the same
rank pattern. Spindrift is drawn downwind of fresh whitecaps; spume through
the particle pass is not wired yet. A moving source (a ship's wake) does not belong in the field: it
would repeat every patch.

Checks: `coax/bin/coax test --library metaverse/worlds/water-foam.coax --steps
6000000000`, and `coax/bin/coax test metaverse/web/slab.coax --only
"foam field" --steps 12000000000`.

## Large floating bodies: the wall, the lee and the wake (SLAB)

A hull a kilometre long changes the sea round it. Four modules work that out
for any large floating body, and SLAB (`/worlds/slab`) is the first to use
them. Each states its model at the top of its file and checks it.

| Module | What it gives | Model |
|---|---|---|
| `metaverse/worlds/water-lee.coax` (`lee_*`) | How much of the open sea's height reaches a point round a body (1 is the open sea). `lee_bake` fills a 24 × 24 grid stretched round the body, with one gain for the long waves and one for the short | Fresnel diffraction round the body's edges (two knife edges, summed as energy over 15 wave trains a band), plus the waves that pass under the hull (Macagno's transmission for a box of that beam and draft). A bay in a wall is a slit |
| `metaverse/worlds/water-wall.coax` (`wall_*`) | The sea in front of a wall, the run-up, and the spray: `wall_water` is the height at a point; `wall_step` reads the sea at stations round the waterline and throws a burst where a breaking crest meets the wall | Method of images: each face sends back its share of the sea travelling toward it, times R from Macagno (R² + Kt² = 1). Sainflou's set-up lifts the standing wave's mean level. A crest breaks at the wall when its sharpness there passes the sea's own whitecap threshold. The jet's speed is the standing wave's rise and the breaker's impact, 0.8 × min(peak phase speed, wind speed), together. Under 5 m/s the water slops and nothing is thrown |
| `metaverse/engine/fx/spray.coax` (`spray_*`) | Where each puff of a burst is at an age, in closed form, for the CPU's checks and the GPU's vertex stage | Gravity and a drag in proportion to speed: v(t) = vt + (v0 − vt) e^(−t/τ). Two puffs in three are drops (τ 0.9 to 2.5 s), one in three is mist (τ 0.15 to 0.4 s) that the wind carries |
| `metaverse/worlds/water-wake.coax` (`wake_*`, `plume_*`, `moonpool_*`) | The wake's width and slack water downstream, a cold discharge's sinking and reach, a moonpool's surge | A bluff body's turbulent wake (width D √(1 + x/D), Strouhal 0.15); Kelvin waves only where the Froude number allows them; Morton, Taylor and Turner's plume settling at 2.8 B^¼ N^−¾; a piston of water with the mouth's added length and a quadratic loss |

**Drawing the white water so it is seen.** The foam at a wall's foot is a
band a few metres wide, so from a kilometre it covers a few pixels.
SLAB draws it by its cover (`sw_cover`: solid where the cover passes the
foam's texture up close, the cover itself where a pixel holds many grains),
climbs it up the wall's face to the measured run-up where a crest has just
hit (`sw_wash`, the face wet up to there), and lets the reflected sea carry
its own whitecaps in front of the wall. Each stays the simulation's size.

**Moonpools in the photoreal style** are drawn as what they are, a shaft 6 m
in radius down through the hull to the sea, with its water at the simulated
surge and a pale ring where it works against the wall (`sw_pool`), lit only
by the sky that reaches down it. SLAB's deck stands 118 m over the water, so
from the rim the water is a small dark disc at the bottom of a well: a surge
of half a metre does not show from up there, and it is not drawn larger.

**A page uses them in three steps** (`metaverse/web/slab-water.coax` is
the worked example):

1. Describe each body as a `Floater` (half length, half beam, draft, place,
   heading, an optional bay) and bake the lee's grid when the sea, the layout
   or the body's place changes (`lee_band`, `lee_bake`).
2. Each frame, read the sea at the stations and step the spray
   (`wall_read`, `wall_step`, `wall_tick`). A burst is one row of 16 floats.
3. Pack the grid, the faces' reflections and the foam at the walls' feet into
   the page's uniforms. The shader scales the sea by the lee's gain, adds each
   face's mirror image in front of it, and draws the white water from the
   foam cells (`metaverse/web/gpu/slab-water.coax`). The spray is the
   host's particle pass: each instance is one puff of one burst
   (`metaverse/web/gpu/slab-fx.coax`).

The hull's own motion should float on the same water. `ww_height(w, tile,
patch, x, z)` in `slab-water.coax` is that height: the tile, times the lee's
gain, plus the walls' reflections.

**Limits, all stated here because nothing on screen says them.** A page keeps
256 bursts; a desktop draws 24 puffs for each and a phone draws the newest 96
with 10 puffs each. Stations stand 10 m apart round SLAB's waterline (20 m on
a phone), so a burst is 10 m of wall. A burst lives 9 seconds. The lee's grid
holds gains in sixteenths. The reflection is cascade 0's waves only: the
finer cascades are calmed by the lee but not mirrored.

**What is left out.** Waves the hull's own heave and pitch radiate. Refraction
by the current. Spray that lands on the deck or wets the wall. Wind shadow
behind the hull (the lee's short waves are calmed by diffraction only). The
wake's eddies are a width and a swing, not a simulated flow.

**Where the sea comes from.** SLAB gives its sea a bearing, the compass
direction the wind and the waves come from (`slab-bearing.coax`,
`?winddir=`; each site's normal bearing is in the spec, section 5.3). The
spectrum's heading is the bearing turned round, and everything above reads
the spectrum, so the walls that meet the sea, the lee, the wake's drift and
the hull's wind and wave forces all turn with it. A change of bearing or wind
lays the stations again and starts the walls' water afresh
(`WallSpray.{}`, the moonpools at rest), as a world opened in that sea has
it; a body that has only moved keeps its spray and foam.

**SLAB's numbers** are in `docs/research/ocean/slab-world-spec.md`, sections
4.7, 5.3 and 12.

**Checks.** `coax/bin/coax test metaverse/worlds/water-lee.coax`, `coax/bin/coax
test metaverse/worlds/water-wall.coax`, `coax/bin/coax test
metaverse/worlds/water-wake.coax`, `coax/bin/coax test
metaverse/engine/fx/spray.coax` and `coax/bin/coax test
metaverse/web/slab-water.coax`. They hold that reflection doubles a
wave that meets a perfect wall squarely, that the lee is calmer than the open
sea by the model's amount, that spray appears only where and when a wave
hits, and that a 0.5 m calm throws no white water.

## W11: measurement (done; real phones are an owner step)

Measured on 2026-10-29 with this change in headless Chrome on an Apple
M-series Mac (WebGPU on Metal) by `coax/web/frametime.ts`: a timestamp query
on every render pass, frames unthrottled, the median of each 5 s run, the
better of two runs.
"GPU" is the passes' times summed; on a tiled GPU they overlap, so the span
from the first pass's start to the last's end is given too. The phone tier is
a 390x844 view at device pixel ratio 3 with touch; the desktop 1440x900 at 2.

| Page and view | Phone GPU p50 (p95), ms | Desktop GPU p50 (p95), ms | Desktop span p50, ms |
| --- | --- | --- | --- |
| Lab, the clipmap sea | 0.32 (0.54) | 1.33 (2.39) | 1.33 |
| Lab, `?sea=traced` (W4's trace) | 0.39 (0.87) | 1.52 (2.35) | 1.52 |
| Lab, `?wind=18` | 0.29 (0.45) | 1.44 (2.73) | 1.44 |
| Lab, under the water (`?depth=2`) | 0.48 (0.60) | 1.87 (2.39) | 1.87 |
| Everglade `#river-wade`, on the surface | 4.14 (5.18) | 12.26 (16.09) | 3.10 |
| Everglade, diving (C held) | 3.14 (3.68) | 14.96 (16.45) | 3.50 |
| Everglade, `?weather=storm` | 4.89 (7.44) | 12.43 (15.14) | 3.09 |

With vsync on (`--vsync`, frames at the display's rate), the lab and diving in
Everglade both held 16.7 ms frames at p95 on the desktop at device pixel
ratio 2, and `coax/web/perf.ts` held 60 FPS in all eight of its Everglade
cases at ratios 1 and 2. CPU: the lab's whole frame (FFT synthesis of its
tiles, foam, packing, clipmap, cells), built natively from the same C at -O2,
takes 0.42 ms a frame on the desktop tier and 0.23 ms on the phone's; the
browser's Wasm runs slower than that. Memory: the lab's uniform block is
62,992 bytes (under WebGPU's 64 KiB binding limit), its cell pool 5,248;
Everglade's river nodes are an 86,944-byte store.

**Budgets**, set from those numbers (caps for these headless views, not a
promise for every device):

| Budget | Phone tier | Desktop |
| --- | --- | --- |
| The lab's GPU (all of it water) | 1 ms | 3 ms |
| A page's GPU with its water in view (Everglade) | 5.5 ms | 60 FPS at device pixel ratio 1 and 2 (`perf.ts`) |
| The lab's CPU frame, native | 0.5 ms | 1 ms |
| Water uniforms (the lab) | 64 KiB | 64 KiB |

Everglade's phone tier in a storm is the closest to its cap (4.99 ms at
worst); its rain layers are the first to cut if a phone misses it.

Not measured: a WebGL2 backend (the Coax renderer is WebGPU only, so the
plan's "both web backends" is one), and real phones. Those are in
`NEEDS_OWNER.md` ("Check the water on your phone"). Found on the way:
Everglade writes all four of its stores to the GPU every frame, the river's
86,944-byte nodes among them, though the nodes change only when baked.
Writing them only when they change is left to the work on Everglade's
frame rate.
