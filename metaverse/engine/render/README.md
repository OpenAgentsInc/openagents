# Metaverse Engine renderer

Chapter 11 is implemented for its shared Grid CPU/WebGPU/Vulkan teaching
profile. Broader producer, host and catalog qualification remains separate;
that teaching profile does not qualify every realm. The running record is
[aethyr-book-implementation-2026-11-01.json](../../docs/verification/aethyr-book-implementation-2026-11-01.json).

The current shared catalog contains sixteen historical manifest profiles, the
direct Garden and the retained Galaxy fixture. Latest main also adds Anime Lab;
its private adapter is not yet part of this shared catalog or its qualification.
Galaxy remains absent from the shipping realm list.
Its development route is `/render-fixtures/galaxy/`.

The folder is split by what each file is (GitHub #13541):

| Folder | What is in it |
| --- | --- |
| `shade/` | Light and materials: the painterly environment, the environment block, the character material, terrain shading, contact shade, sky, vegetation, shadow filtering, post and the stylized look |
| `graph/` | The frame plan and its passes: `frame-plan.coax`, `passes.coax`, `cascades.coax`, `retained.coax` and `retained-rows.coax` |
| `geometry/` | Culling, clusters and LOD, with `grid-cull.coax` and `mesh-cull.coax` |
| `reference/` | The CPU oracles the GPU is checked against: `reference-*.coax` |
| `host/` | What a host needs to walk the plan: `host-*.coax`, `native-host.coax`, `metal-host.coax`, `presentation-host.coax` |

The rest (admission, catalog, packages, textures, media) stays at the top. Checks stay in `tests/`.

| Source | Responsibility |
| --- | --- |
| `frame.coax`, `geometry.coax` | Measured upload spans, the four-u32 draw ABI, actual vertex/index/instance domains and bounded admission work |
| `registry.coax` | The GPU resource ledger: slot, generation and epoch for every object the browser renderer creates, its word budget, release, and device loss |
| `submission-policy.coax` | Exact Vulkan result/in-flight classification; pending work is distinct from completion, device loss and a terminal error; adopted by the streamed native draw carrier |
| `loss-policy.coax` | Monotonic wall-clock admission for a ten-second replacement cycle, three losses per minute, stale callbacks and checked frame/cleanup permission; adopted by the bounded streamed WebGPU carrier and the native draw-result recovery boundary |
| `catalog.coax`, `bindings.coax`, `binding-sources.coax` | Profile identities, shader entry pairs, logical resources, physical reflection and resource origins |
| `passes.coax`, `resources.coax` | Pass operations, attachment state, resource extents, sampler declarations and observed buffer initialization |
| `runtime.coax` | Atomic composition of the canonical graph, effective work counts, geometry and frame admission |
| `build-policy.coax`, `interface.coax` | Compiler reflection and the catalog's vertex/fragment interfaces, including vertex-only casters |
| `build.coax`, `package.coax` | Content-addressed shader packages, dependency fences, runtime catalog/device admission and fetched-byte hashes |
| `noise.coax`, `footprint.coax`, `sampling-core.coax`, `sampling.coax` | Portable integer noise, fine derivative footprints and the shared eight-tap texture filter |
| `sky.coax`, `vegetation.coax` | Sky, halo, clouds, world-space gusts and wind, blade and canopy response, masks and distance fades; adopted through the existing style bridge |
| `grass-root.coax` | Conservative root-cell instance ranges for the legacy grass profile; keeps original seed IDs, terrain-corner height bounds and full-draw fallback for unsupported grid alignment. Everglade 5E browser adoption uses optional grass-range ABI v1; native and other legacy adapters retain their full draw |
| `stylized.coax`, `stylized-frame.coax`, `stylized-layout.coax` | [Stylized shading](#stylized-shading): the hand-painted look for worlds built from the architecture kit, as shaders in Coax and the frame's numbers they read |
| `photoreal.coax`, `photoreal-frame.coax`, `photoreal-layout.coax`, `photoreal-scene.coax` | [The photoreal style](../../../docs/metaverse/photoreal.md): one instanced mesh pass (parts placed by records), GGX shading, the atmosphere with haze, a shadow map, a ground sky field for ambient occlusion, air with distance and the film response; the frame's numbers and the scene list on the CPU. `tests/photoreal-checks.coax` holds the CPU's sky and film to the shaders' |
| `shadow-filter.coax`, `post.coax` | Shadow sampling, exposure, saturation, lift, bloom and light shafts; these numerical functions do not own GPU passes |
| `texture-codec.coax` | Physical texel decoding; sRGB RGB becomes linear before filtering, while alpha stays linear |
| `reference-quad.coax`, `reference-ir.coax`, `reference-io.coax` | Four helper lanes, checked tree-v2/v3 execution, resource views and stage word layouts |
| `reference-raster.coax`, `reference-depth.coax`, `reference-pipeline.coax` | Clipping, interpolation, coverage, depth bias, actual stage execution, blending and target rounding |
| `reference-frame.coax`, `reference-work.coax` | Full admitted CPU frame, atomic publication and explicit bounded offline work profiles |
| `host-policy.coax`, `host-inputs.coax`, `host-media.coax` | Package transaction, measured native/Wasm spans, raw flags, canonical buffer and physical media observations |
| `native-texture-profile.coax`, `tools/native-textures.coax` | Coax-owned native raw texture descriptors and build-time staging from existing decoders |

The native and browser adapters report measurements and execute admitted
operations. They use the compiled resource-origin table rather than guessing a
binding from its name or slot. Published scene draw records remain four words.

The [shared rendering and audio integration record](../../../docs/verification/aethyr-shared-render-audio-2026-11-06.md)
maps these functions to their current consumers and separates CPU checks,
shader emission and actual host observations.

## Stylized shading

`stylized.coax` is the hand-painted look as an engine feature: warm daylight
in soft bands, soft shadows, aerial haze, painterly grass and a sky of big
clouds, over materials painted from each surface's own metres. Any world built
from [the architecture kit](../arch/README.md) can draw with it.
[Painted Village](../../web/painted.coax) is the first.

To use it in a world:

1. Build parts with the kit's pen and stand them with records
   (`metaverse/engine/arch/`). Give each vertex a material from `metaverse/engine/arch/palette.coax`.
2. In the world's `gpu/<module>.coax`, `#load` `metaverse/engine/render/shade/stylized.coax`.
   In its `.module`, name `stylized_bg_vs/fs`, `stylized_scene_vs/fs`,
   `stylized_shadow_vs/fs` and `stylized_grass_vs/fs`, with `--strip stylized_`.
   For water, also name `stylized_water_vs`, `stylized_water_transmit_fs` and
   `stylized_water_emit_fs`, put the wet draws last and say how many there are
   (`coaxial_water_draws` on the web host).
3. Bind three stores in this order: `mesh` (the kit's vertices), `objects`
   (the records) and `heights` (the ground table), then the shadow map
   (`shadow_map`, `shadow_cmp`). The uniform block is `STY_UNIFORM_FLOATS`
   floats.
4. Each frame, fill the block with `stylized-frame.coax`: `sty_frame` (the
   picture, the clock, a `StyCamera` and a `StyLook`), `sty_shadow_box`,
   `sty_ground_table`, `sty_path_add` and `sty_grass_field`. Optionally:
   `sty_wind` (the wind that bends the blades), `sty_mover` (one mover they
   part round), `sty_reveal` (grass that grows outward from a place) and
   `sty_bare` (the graybox floor the reveal has not reached). A frame that
   writes none of them draws as before. For a look that changes with time,
   `sty_look_mix(a, b, t)` is the look a share of the way between two, and
   `sty_sunrise(day, t, rise_x, rise_z)` is a whole sunrise that ends as
   `day` (below).

| What it draws | How |
| --- | --- |
| Materials | `sty_surface`: courses of dressed stone, scalloped roof tiles with moss, boards, plaster, leaded lit windows, bark, cloth, far rock, stained-glass lancets and a rose window, heraldic banners, paving slabs, setts, water, and leaves in four flat tones that lie across a crown in broad patches (how the crown faces the sun there, how high the leaf sits, a slow patch of the world's own), a cliff's bedded rock under moss, petals, and far hills that are meadow where they lie easy and rock where they are steep. A dry-stone wall's stones are lighter on top than on their sides. A vertex's tint replaces a material's colour and a record's wash multiplies it |
| Light | `sty_bands`: the sun in two soft bands (`StyLook.band` 0.05 is a hard cel edge, 1 is smooth), over light from the sky on faces that look up and from the ground on faces that look down |
| Shadows | `sty_shadow`: twelve taps of the sun's shadow map on a spiral. `sty_shadow_box` says which box of the world the map covers |
| Haze | `sty_haze`: distance fades to the haze's colour, from `haze_start` metres, never more than `haze_most` |
| Ground | `sty_ground`: grass, dirt paths with soft wandering edges (`sty_path_add`, at most `STY_PATHS`), many-sided flagstones where the ground table says paved (`sty_flags`), and a meadow that runs lush or dry in patches (`meadow_dry`, `meadow_shift`) |
| Grass | `stylized_grass_vs`: one tapered blade a cell of the grass field, rooted on the ground table, facing the eye, swaying, and kept off paths, paving and bare ground (`blade`, `blade_wide`, `grass_cell`, `grass_reach`). Where the table's grass cover is above 1 the blades grow that much longer. With `sty_wind` they bend in the engine's wind (`vegetation.coax`: one 12 m wave and its gusts); with `sty_mover` those near the mover lie lower and lean away from it |
| Lush grass | A look's `lush` over 0 swaps the plain blades (one flat triangle, the meadow's two greens) for the lush grass. Blades are nine vertices, three triangles (`STY_LUSH_VERTICES`, `sty_lush_level`, `sty_lush_side`): a quad from the root to the middle and a triangle to the tip, bent through the middle by the square of the height. They grow in tufts half a metre apart (`sty_lush_tuft`): each is drawn 0.38 of the way to its tuft's middle, leans out from it and stands by the tuft's own height; one in thirty is a seed stalk, half as tall again, thin, straw at its top. Colour (`sty_lush_colour`): a deep green root, a tip from fresh green to dry gold by the field's patches (`sty_lush_dry`: the meadow's broad patches and ones a few metres across), a hue and a brightness of each blade's own. Light (`sty_lush_light`): the sun across the blade's bent normal (so the wind's waves roll light over the field), 0.34 of it at the root, the midrib lighter than the edges, the two halves apart by which faces the sun, and a glint where the upper blade mirrors the sun. Ground (`sty_lush_ground`): dark earth under the blades, and past where they thin out the colour the blades show from far off, so the field has no edge. A host must draw `sty_grass_vertices(look)` vertices a blade: the web host asks the module (`coaxial_grass_vertices_v1`; 3 without it) |
| Rests | `sty_rest_add(u, ax, az, bx, bz, half)`: where a thing lies on the ground. No blade grows on it and blades thin toward its edge over 0.35 m (`sty_rest_clear`), but the ground stays the field's own, not a path's earth. Rests share the frame's `STY_PATHS` lines with the dirt paths (`sty_lines` tells them apart) |
| Reveal | `sty_reveal(u, cx, cz, radius, edge)`: grass stands only behind a front `radius` metres from a centre (`metaverse_style_reveal`); blades sprout as it passes, and the ground ahead of it is the bare floor of `sty_bare`: a colour and a grid with lines a pixel wide at any distance (`sty_floor`). The caller moves the radius; an edge of 0 is no reveal |
| Water | The water pass draws a world's wet parts after everything else, blended over it. `sty_river`: clear turquoise in the shallows and blue in the depths (from the ground table under the surface), pale ripples that wind downstream, foam along the shore and wherever the table's fourth field says the water churns (under a fall, round a rock). `sty_falls`: a waterfall's falling white streaks. Spray is soft puffs and a rainbow a band of the spectrum (`sty_wet`) |
| Sun | A look's `sun_disc` (its radius in radians; 0.03 is a big painted sun, 0 none) draws the sun where `sun_x, y, z` point: orange-red on the horizon, white-gold by 20 degrees up, with a little light round it (`sty_sun_disc`, `sty_sun_ink`). `glow_r, g, b` is the colour the sun puts low in the sky, most toward it, with a faint band all round the horizon (`sty_sun_glow`); clouds take it on their lit side and far ground hazes into it (`sty_haze_ink`), so the land meets a dawn sky without a line. `cloud_dim` darkens the clouds (0 daylight white, 1 black). All are 0 by default and ride in floats the frame block had spare: a look that names none draws as before |
| Air | A look's `air` over 0 swaps the painted sky for the engine's atmosphere ([`shade/atmosphere.coax`](shade/atmosphere.coax)), in light's own scale, and is the exposure it is shown at (1 is usual). `atmo_sky`: the air's colour from the sun's place alone (blue overhead and pale at the horizon by day, gold and rose round a low sun under a deep blue, a red glow before sunrise, nothing once the sun is 14 degrees under). `atmo_sun`: a small disc 48 times a white, with a soft limb and glare, in the sun's own colour after its air (`atmo_sunlight`: deep orange-red on the horizon), half as large again and a fifth flatter on the horizon. `atmo_clouds`: soft heaped cloud in perspective to the horizon with no join anywhere round the dome, shaded on the side away from the sun and lit through its thin edges, under thin high streaks. `atmo_far`: what distance fades to, the far air's own light along the ray, so the land meets the sky with no band. Grass lets a low sun through its tips toward the eye (`sty_grass_through`). The look's `cloud`, `cloud_scale` and `sun_disc` are used; its sky, haze, glow and cloud_dim colours are not. No texture or pack: any realm can load `atmosphere.coax` by itself |
| Painted surfaces | A pack's textured mesh (a building, a rock: the 48-byte pack vertex) in the same frame as the kit's parts: [`shade/stylized-pack.coax`](shade/stylized-pack.coax). `sty_pack_stand` stands a pack vertex by a record as `sty_stand` stands a kit vertex and marks the surface with its texture layer; a page's fragment samples that layer and `sty_painted` lights it with the look's own sun, shadow, sky light and haze, so it goes through the same film. gamebuilder.org's village draws 0 A.D.'s buildings this way |
| Film | `stylized_film_bg_fs`, `stylized_film_scene_fs` and `stylized_film_grass_fs` draw the same picture as light (its alpha the share that blooms: what is over a white, `sty_film`), and `stylized_bloom_fs` and `stylized_post_fs` bloom and tone it once. Name them `bg_fs`, `scene_fs`, `grass_fs`, `bloom_fs` and `post_fs` in the world's `.module` and add the post pass's bindings (`bloom_src`, `bloom_lin`, `bloom_step`, `post_light`, `post_quarter`, `post_eighth`, `post_lin`): the web host (`coax/web/host.js`) then gives the frame a 16-bit light target and runs its five bloom steps. The tone (`sty_tone`) leaves colours up to 0.6 as they are, so a world's painted colours do not change, and rolls brighter light off slowly (0.87 at 2 whites, 0.99 at 5). Without the film entries a look with air is toned in the one pass (`sty_present`), with no bloom |
| Sunrise | `sty_sunrise(day, t, rise_x, rise_z)`: the look at share `t` of a sunrise that ends as `day`. Pitch black at 0; first light at `STY_SUNRISE_FIRST` (0.15: a deep blue sky, a little cold light, the sun 6 degrees under); the middle of the disc on the horizon at `STY_SUNRISE_HORIZON` (0.42), dead along the ground's (`rise_x`, `rise_z`), under a rose horizon and an orange glow; golden light at `STY_SUNRISE_GOLDEN` (0.62: the sun 7 degrees up, long shadows); `day` itself, to the bit, at 1 and after. The sun turns from where it rose to the day's bearing as it climbs. Colours run straight from one of its looks to the next (`sty_sunrise_key`, `sty_look_mix`), so nothing jumps. The caller owns the clock: how long it lasts and how `t` moves |
| Sky | The whole dome, every way the eye turns (the cloud field is joined behind, along +z: `sty_cloud_round`). `sty_sky`: zenith to horizon; a field of cloud (`cloud`, `cloud_scale`, `cloud_turn`; `cloud` 0 is none); and up to `STY_CUMULI` (six) heaped clouds placed by hand (`StyLook.cumulus`: where round the horizon, how high its flat base, half its width, its height), each crisp-edged, white above and blue-grey toward its base (`sty_cumulus`) |

Colours are authored as they should look on the display. The shaders decode
them once, light them, and encode once on the way out.

```sh
coax/bin/coax test --library metaverse/engine/render/shade/stylized.coax
coax/bin/coax test --library metaverse/engine/render/shade/stylized-frame.coax
coax/bin/coax test --library metaverse/engine/render/shade/stylized-pack.coax
```

It doesn't do yet: outlines, a walking character's shadow, reflections in
water, or level of detail. The web host draws it on the page's own passes
(`render_adoption` tracks Painted Village as a legacy consumer); the shared
render catalog and the native carriers don't name it yet.

## Build a package

Run from the repository root with the source-matching Coax 0.47 compiler that
supports fine derivatives, helper demotion and version-3 array texture queries:

```sh
coax/web/tool.sh metaverse/engine/render/build.coax --profiles
coax/web/tool.sh metaverse/engine/render/build.coax the-grid /tmp/grid-render
```

`render.json` uses `aethyr.render.package.v1`. Its WGSL modules, per-pipeline
SPIR-V files and actual checked CPU trees are relative siblings named by their contents. The builder checks
all source inputs before and after emission. It reuses a package only when its
compiler, sources, catalog admission and every product hash match. It replaces
the manifest atomically after all products succeed.

The app build writes packages to `metaverse/web/build/render/<profile>/`.
Realm pages name them with `data-render` and the compiled catalog index in
`data-render-profile`. The generator transports `page-render.coax`'s Coax-owned
adoption decision; `build.coax --profile-table` still exposes the compiled
catalog identities. Anime Lab is explicitly tracked as using its existing
renderer until shared adoption is qualified. Unknown or mismatched page/app
identities refuse rather than receiving a fallback profile. A fork keeps its
base renderer identity when its realm/save-slot slug changes.
Release staging copies a complete
package under a directory named by the manifest hash, retaining every sibling
filename and byte. The comment-stripping step refuses any transform that would
invalidate a packaged shader hash. Dynamic made/forked pages inherit the
attributes from their existing base-page script.

`wasm.sh` automatically includes a canonical catalog application's source
carrier. `COAXIAL_RENDER=0` produces the low-level legacy diagnostic artifact;
the shipping pages use the shared facade. A different source with the same
basename is never silently replaced by a catalog carrier.

The native launcher defaults to the shared package. `METAVERSE_GPU_RENDERER=legacy`
selects its retained comparison route. Run one realm per bounded check command;
`METAVERSE_GPU_CHECK_SIZES=''` keeps the 90-frame integration check and omits its
separate performance sweep. Native runtime package loading happens at startup;
the browser's live shader replacement has its own transaction controls.

## Borrowing and qualification

`render_package_parse(json, entries)` needs retained JSON and a caller-owned
array of at least fourteen `RenderPackageEntry` records. It returns a view of
the first fourteen. Parse into candidate storage, admit it against the expected
profile and enabled device features, and hash fetched bytes before pipeline
creation. Keep an active receipt's storage separate from its replacement.

`package.coax` is a source part so a producer/facade carrier can own one copy of
the existing SHA kernel. It retains physical `#authority`; source ownership
does not remove its checks or mutation gate. The sampling effect adapter is
also separated from its checked arithmetic receipt.

Each authority module has ordinary checks and a root mutation gate. Independent
normal-C tools under `tests/` inspect actual producer bytes, generated trees,
interfaces and outputs in debug, optimized and sanitizer builds. Their receipts
name the exact compiler and source closure. Historical exploratory evidence
stays historical when a compiler, source or qualification profile changes.

Package framing/hash probes are not SPIR-V validators. Actual GPU qualification
also runs the platform validator and checks images; geometry receipts establish
addressed domains rather than arbitrary shader or BVH truth. The chapter's
verification record tracks the remaining integration and image work.


## Published CPU metadata facade

`frame.coax` preserves the published `Rf*` CPU metadata API used by the Grid's
native projection boundary alongside the `Render*` whole-frame API. The facade
uses the same `render_span_fits` interval predicate as whole-frame admission,
while preserving its public records, cumulative word budgets and atomic result.
It submits no GPU work. The complete playable route in
[#12628](https://github.com/OpenAgentsInc/openagents/issues/12628) remains open.
The original [qualification](../fixtures/render/qualification.json) retains the
pre-integration source/compiler identities, 120 killed policy mutants, native
observations and failed check-first attempts. It is historical evidence for that
exact component; changed-source integration has its own focused checks.

The [merged API qualification](../../docs/verification/aethyr-frame-reconciliation-2026-11-02.json)
records both test groups, the combined root mutation gate, the two independent
native oracles and the explicit older compiler identity. It qualifies these
admission profiles, not a complete GPU or playable-realm route.

| Public value/procedure | Contract |
| --- | --- |
| `RfHandle.{slot,generation}` / `RfResource` | A resource slot, positive generation, kind, word capacity and inclusive `first..last` frame-epoch interval. The supplied table is immutable during admission. |
| `rf_begin(epoch, limits)` | Positive epoch/pass limit; nonnegative binding/draw/word limits. A refused declaration returns an inactive frame. |
| `rf_pass(frame, resources, target, bindings, draws, geometry)` | A color target, uniform/storage buffer bindings and indexed/direct draw ranges. Returns `{accepted,frame}`. Refusal preserves every named frame field; success publishes all counters together. |
| `rf_finish(frame)` | Finish or abort: clear CPU reservations and deactivate the frame, retaining its epoch/declaration. Idempotent. GPU objects remain their host owner's responsibility. |
| `rf_viewport(width,height)` | Finite positive viewport dimensions; no implicit maximum or downscaling. |

Binding offsets/extents and `limits.words` use **four-byte words**, not bytes.
Each binding's positive extent fits its resource; a `(group,binding)` pair is
unique within a pass, in the bounded groups0–3/bindings0–7 profile. The word
budget sums declared binding extents across passes, including repeated reads;
it is not unique allocated GPU memory or the existing `FrameBudget.bytes`.
Draws retain the hosts' four-u32 layout, in order: `first,count,base,instances`.
The high bit of `base` selects direct drawing; the remaining bits select the
first instance. Both index/direct ranges and instance ranges must fit.

The caller keeps the **current returned frame**, unchanged, and supplies valid
live view storage and an immutable truthful resource table. Slot/generation
and epoch intervals are checked symbolic metadata, not unforgeable handles,
physical lifetime proof, a resource allocator or protection against replaying
an earlier copied frame. Admission retains no views. Indexed asset owners must
admit index **values** separately. The opaque color target does not qualify
format, size, sample count, read/write barriers or attachment compatibility.
Texture/depth/sampler bindings, host-specific GPU alignment, shader layouts,
rasterization, blend/depth/rounding and fragment-quad derivatives are outside
this metadata facade. The `Render*` path qualifies those separately. Empty
`RfDraw` records still have their declared ranges checked; the whole-frame GPU
path skips zero-count or zero-instance records. Neither API silently changes
the other profile's meaning.

### One complete CPU metadata trace

[admit-frame.coax](admit-frame.coax) admits epoch9 with one color target at
generation5, a sixteen-word uniform at generation2 and one direct triangle.
Changing only the target generation to4 refuses the whole request, leaving
zero passes reserved. Finishing the accepted frame releases its CPU counters.
Expected stdout is [render-admission.out](../fixtures/render-admission.out).

```sh
"$COAX" run metaverse/engine/render/admit-frame.coax
"$COAX" run metaverse/engine/render/admit-frame.coax --release
"$COAX" test metaverse/engine/render/frame.coax --library
"$COAX" test metaverse/engine/render/frame.coax --library --release
"$COAX" mutate metaverse/engine/render/frame.coax --library --root-only --jobs 4
python3 metaverse/engine/tests/check_render_native.py --coax "$COAX" --mode release --out /tmp/new-render-release
python3 metaverse/engine/tests/check_render_native.py --coax "$COAX" --mode sanitized --out /tmp/new-render-sanitized
```

Use a new output directory for each native command. `--mode debug` is also
available. The driver binds the selected compiler/CC, literal `#load` closure,
generated C/header/native bytes and before/after identities. No browser, GPU,
dataset, network, sound, app build or unrelated gate is invoked. The native
oracle uses independent widened-sum range equations, actual IEEE nonfinites,
the actual Grid function, guard words and named-field refusal/cleanup checks.

### The GPU resource ledger

[registry.coax](registry.coax) makes the `Rf*` slot, generation and epoch
records real for the browser renderer. `coax/web/render.js` asks the ledger
before it creates each buffer and texture: the vertex, uniform, index and
storage buffers, the generated bloom and media uniforms, the Sans atlas, the
layer array, every frame target and every media texture. A refusal (an unknown
kind, an empty or oversized extent, all 512 slots in use, or the 1 GiB word
budget spent) creates nothing. Each object carries its slot and generation;
destroying it releases them, and a replaced mesh placeholder or texture is
released, not leaked.

Each frame advances the ledger's epoch, then checks that every buffer, texture
and attachment it will draw with is live (`rf_live`) before the first GPU
write. A released or foreign handle refuses the whole frame. A lost device
(`coaxial_render_reset` after the first) releases every object and keeps the
generations, so no handle from before the loss is live again, even once its
slot is reused. The ledger's table is `RfResource`, so `rf_pass` admits a pass
over the same records. Engine replacement moves a retained object into the new
engine's ledger. Capture-only readback buffers are created and destroyed in
one call and are not entered.

```sh
"$COAX" test metaverse/engine/render/registry.coax --library
"$COAX" mutate metaverse/engine/render/registry.coax --library --root-only
coax/web/tool.sh metaverse/engine/tests/render-ledger.coax http://127.0.0.1:8800/realms/the-grid/
```

The headless check loads the served Grid, matches the ledger's live count to
the objects the renderer holds, releases the Sans atlas's handle under the
renderer and sees the next frame refused before any GPU write, then loses the
device and sees every new object live and no old handle live.

The native Vulkan host uses the same ledger through the same exports, one per
process. `render-host.c` owns it and its frame targets. `render-realm.c`
asks it for the vertex, index, named and generated buffers, and
`render-textures.c` for the realm's images. Each frame is a new epoch. A
target, buffer or image that is not live refuses the frame before its
candidate is prepared or its buffers are written. `vk-realm` prints the
ledger at the last frame and after close:

```sh
REALM=newland METAVERSE_GPU_CHECK_SIZES='' metaverse/worlds/gpu/realm.sh local check
```

The iOS Metal host (`HomeRenderer.swift`) does not use the ledger yet.

### Native projection consumer and residual adapters

[`metaverse/worlds/grid.coax`](../../worlds/grid.coax)'s exported `metaverse_grid_view` calls
[`metaverse/worlds/grid-render.coax`](../../worlds/grid-render.coax). The adapter constructs
a one-pass, sixteen-word uniform descriptor and delegates viewport/pass
decisions to this authority module before any matrix output write. Short matrices
or nonfinite viewports preserve caller output. This local synchronous
descriptor does not represent a retained GPU object. Existing camera equations
and eye/aim input obligations are unchanged.

The iOS [HomeViewController](../../apps/ios/OpenAgents/HomeViewController.swift)
already consumes that function to prepare the cast's view matrix, then the
[Metal renderer](../../apps/ios/OpenAgents/Platform/HomeRenderer.swift)
binds it. The Haunted House controller also uses the function. This proves a
direct shared **component** use, without qualifying a complete application or
moving the hosts' pass construction into the OpenAgents Metaverse Engine. The browser Grid uses the `Render*` facade and its flat-stroke profile rather
than this native projection adapter. Recorded adoption of either component
does not qualify the other target or the complete playable route.

| Grid subsystem | Current implementation and public boundary | Still to migrate |
| --- | --- | --- |
| Browser frame and passes | `metaverse/web/newland.coax` → `newland-face.c` exports `coaxial_frame`, vertex/uniform extents. `coax/web/host.js` uploads and draws background/strokes; `metaverse/worlds/gpu/flat-pass.coax` describes its recorded Vulkan/browser comparison. | Shared `Render*` plans and browser adapter exist in this continuation; the complete current-source playable route remains to be qualified. |
| Browser material/light | `metaverse/web/gpu/newland.coax`, `.bindings`, `.module`: group0 uniform28vec4s, sans atlas and sampler, generated WGSL. | Shared binding, atlas, sampler and shader-layout admission exist in `Render*`; retain their exact profile and source qualification boundaries. |
| Native line/material/light | `metaverse/worlds/grid.coax`, `metaverse/worlds/home.coax`, `metaverse/worlds/light.coax`; `metaverse/worlds/platform/host.c` receives line/dot/slot packets; `HomeRenderer.swift` owns Metal scene/bloom/composite passes. | Shared GPU resource registry and pass submission, including refusal/cleanup after real allocation failures. |
| Figures | Native `metaverse/worlds/cast.coax` admits `Cast.bin`, poses and collision palettes; `HomeRenderer.swift` allocates buffers/textures. Browser `metaverse/engine/anim/figure.coax` supplies checked rounded-bone figures through `newland.coax`. | One admitted figure/material/binding interface; preserve interpolated feet and existing cast/figure data. |
| HUD | `metaverse/worlds/hud.coax`, `metaverse/engine/ui/hud-frame.coax`; reusable `metaverse/engine/ui/{hud,draw}.coax` and the recorded HUD laboratory already exist. | Integrate those components; do not replace them with a second HUD implementation. |
| Asset/frame budgets | `metaverse/engine/core/budget.coax`; `newland.coax` declares `LAND_BUDGET`; pack budgets and licences remain in `metaverse/worlds/packs/`/pack tooling. Cast/Haunt buffer gates admit their own binary layouts. | Content identity and generation ownership through real GPU allocation/use/release; writer-side reservation rather than silent clipping. |

Next: qualify the complete Grid background+stroke route and actual resource
lifecycle on matching declared browser/native profiles, preserving the four-word
ABI. Keep small independent render references, nonzero fragment-quad derivative
checks and exact source/compiler identities. Complete playable Grid adoption,
remaining realms, fixed-step/input/replay/feet continuity and live audio remain
separate exits.


The legacy Everglade grass-range v1 profile accepts square admitted grids with
integer metre spacing/origin, root radii at most 32 m and densities at most 64.
It bounds roots using the four stored terrain heights surrounding each metre
cell, envelopes accepted cells by row and merges adjacent spans. It preserves
the shader's original instance domain and seed mapping. This is conservative
rejection for Everglade's bounded coordinates, not far-origin camera admission.
The optional browser face is documented in `coax/web/host.js`; other adapters
still submit the full domain. Qualification and numerical/image scope are in
[the Echo follow-up](../../../docs/verification/everglade-echo-12984-2026-11-07/performance.md).
