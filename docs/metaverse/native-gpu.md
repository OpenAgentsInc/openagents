# Native GPU the Metaverse: Coax everything

Decided by the owner on 2026-10-30: the OpenAgents Metaverse becomes a native desktop app that
draws on the GPU through Vulkan (Metal on Apple), and **Coax writes all of
it**, including the shaders. No browser, no Wasm, no WGSL, and no outside
shader toolchain (no glslang, naga, tint, Dawn or wgpu). The C host does
platform effects only, as AGENTS.md already says.

## Today and the target

Today a realm such as Everglade runs in a browser:

```
realm Coax ─▶ WebAssembly ─▶ coax/web/host.js (1,838 lines) ─▶ WebGPU
   + hand-written WGSL (30 files, ~660 KB; everglade.wgsl alone 3,292 lines)
   ─▶ Chromium (Dawn ─▶ ANGLE ─▶ Vulkan, in a separate GPU process) ─▶ driver
```

On `coderos-4080` that is a kiosk Chromium inside cage on tty8
(`~/everglade-kiosk/`), 60 fps on the RTX 4080. It stays until the native
app can replace it.

The target:

```
realm Coax ─▶ native C ─▶ one executable
   shaders: Coax procedures ─▶ SPIR-V words, written by Coax
   C host: window or screen, input, audio, files, sockets (+ the approved TLS)
   ─▶ Vulkan ─▶ driver ─▶ GPU            (Metal on Mac and iPhone)
```

What that buys: native speed and real threads for the realm, no GPU-process
hop, instant start, local assets, a boot session with no desktop, and the
realm and Psionic (also Coax, already running CUDA on this card) in one
process sharing one GPU.

## Phases

Each phase ends on a check that runs on our own machines. GPU checks on
`coderos-4080` run headless (offscreen images, no display, no VT switch),
so they never disturb a session someone is using.

| Phase | What | Exit check |
| --- | --- | --- |
| **G0** | A SPIR-V writer in Coax (`metaverse/worlds/gpu/spirv.coax`), and a headless Vulkan compute host in C (`metaverse/worlds/gpu/vk.c`) that runs a Coax-built module on the GPU | The GPU's output matches the same Coax function run on the CPU, pixel for pixel within one step of rounding; the module passes the Vulkan validation layers |
| **G1** | `coax spirv FILE`: the checked scalar f32/bool subset that `coax metal` accepts, lowered to SPIR-V functions. The lowering is Coax (`coax/lib/compiler/`); the C++ driver only hands over the tree and writes words | `metaverse/worlds/light.coax` on the GPU agrees with its C build over a grid of inputs |
| **G2** | Graphics: vertex and fragment entry points; the host draws offscreen, then to a window (a Wayland surface: the desktop app) and to the screen directly (`VK_KHR_display`: a boot session) | A frame read back from the GPU matches a golden image; the window runs at the display's rate |
| **G3** | The realm contract on Vulkan: the WebGPU half of `host.js` in C (vertex and uniform buffers, textures, asset packs, frame pacing, input, audio) | Star Catcher runs native with its light (`metaverse/worlds/kms/starcatch-light.coax`) on the GPU |
| **G4** | What shaders need from the language: vector types or a checked vector library, texture sampling, and declared GPU resources (spec section 15 already plans "shared GPU resource declarations") | Spec and checker updated; each new form has `#test` checks and a refusal for what it doesn't accept |
| **G5** | Everglade: `everglade.wgsl` and `everglade-fx.wgsl` rewritten as Coax procedures, pass by pass | Each pass matches headless-Chrome golden frames of the web build within a stated tolerance; Everglade runs native at 60 fps on the 4080 |
| **G6** | One shader source: Coax also emits WGSL (retiring `coax/web/wgsl.py`), so the web build draws from the same Coax; then the other realms move | No hand-written WGSL left in `metaverse/web/` |

The Mac desktop app follows the same host contract over Metal; `coax metal`
already emits the shading for the iPhone. Windows comes after, over Vulkan.

2026-11-05, #12867: `coax metal FILE --vertex V --fragment F` now writes
complete graphics stages from that same portable checked tree. All eleven
Everglade entry pairs compile with Apple's SDK; seven existing G5 cases pass
on the Mac against WGSL and native Vulkan with the original tolerances.
[Qualification, binding ABI and one-command rerun](../verification/everglade-metal-2026-11-05/README.md).
The interactive Mac host (#12868) now runs ordinary Everglade at 120 Hz,
with actual Web/Metal/Vulkan displayed comparisons inside the existing live
allowance and instrumented producer/recovery checks. See its
[exact source and runtime record](../verification/metal-host-2026-11-05/current-85c-final.md).
It is selected with `--world metal`; WebKit remains default until the
three-host service migration in #12869 completes.

## G4 and G5: the shader subset, and Everglade in it

Everglade's shaders are 3,491 lines of WGSL (`everglade.wgsl`,
`everglade-fx.wgsl`). They use vectors and a 4x4 matrix, u32 math and
bitcasts, `for` and `while` loops, structs, storage buffers (u32, f32, a
struct, vec4f), a 2D-array texture, a depth texture with a comparison
sampler, explicit-level sampling, `textureLoad`, `discard` and
`front_facing`. Their entry points are bg, scene, shadow, grass, water
(transmit and emit), bloom, post and fx, plus the particles in
`everglade-fx.wgsl`. The plan keeps the language as it is (no new types in
the checker) and grows the lowering:

- **Vectors are a checked library**, `metaverse/engine/gpu/shader.coax`: `V2 V3 V4 M4`
  as structs of f32, and procedures (`add3`, `dot3`, `mix3`, `m4_mul`...).
  They run on the CPU like any Coax, so every shader procedure keeps `#test`
  checks. Built-in `v2 v3 v4 m4` with operators (spec section 6.2) can
  replace them later without changing what the shaders compute.
- **`coax spirv` admits a shader subset** the way `coax cuda` admits its
  own: the lowering refuses what it cannot lower (E0704), and the checker
  runs its ordinary rules (no Metal profile). It is f32, bool, s32 and u32,
  structs and fixed arrays of those, views of numbers, if/else, `for` and
  `while` with break and continue, and acyclic calls. `int` is s64 (the
  `Int64` capability) so `.count` and loop counters need no casts, and it
  converts to u32 or s32 where a shader stores it.
- **Resources are parameters.** Coax has no globals, so an entry point's
  view parameters are its bindings, in order (storage buffers; the uniforms
  are a `[]f32`), and a helper takes the views it reads. The lowering binds
  each helper's view parameters to the entry's bindings at each call site,
  making a copy of the helper when two call sites bind it differently.
  Textures and samplers are small structs the library declares. Sampling,
  `textureLoad`, comparison sampling and `discard` are library procedures:
  they have CPU bodies for checks, and the lowering emits the GPU
  instruction instead.
- **Entry points are named on the command line**, as `--fill` is:
  `coax spirv FILE --vertex NAME --fragment NAME`. Builtins are positions,
  not names. A vertex procedure takes the vertex and instance index (u32),
  then optionally a struct of vertex attributes (locations in order), then
  its resources. It returns the clip position (a V4), or a struct whose
  first field is that V4 and whose other fields are the varyings, at
  locations in order. An integer varying is flat. A fragment procedure takes
  that V4 or struct (the first field is then the fragment position),
  optionally a bool (front facing), then its resources. It returns nothing,
  a V4, or a struct of one to eight V4s (its color targets). `--tree` prints
  the checked tree the driver hands the lowering, as decimal words.
- **G5 ports one pass at a time**: bg, then scene and shadow, grass, water,
  bloom and post, fx and particles. Each pass is a Coax file beside
  everglade.coax with `#test` checks. It is compared with a headless-Chrome
  frame of the web build: the same pack, page facts, clock and golden mode,
  and the same frame through `metaverse/worlds/native` (realm-host), so both draw the
  same scene. `coax/web/wgsl-coax.coax` translates the WGSL to Coax
  (`metaverse/web/gpu/everglade-v1/gpu.coax`, `gpu-fx.coax`; `metaverse/engine/gpu/wgsl.coax` is
  WGSL's vocabulary). Since G6 both are the source, and the web build's
  `everglade.wgsl` and `everglade-fx.wgsl` are written from them. `metaverse/worlds/gpu/everglade-pass.coax
  HOST PASS` checks a pass. The live shaders hash with
  `fract(sin(x) * 43758.5)`, and sin of so large an argument is each GPU's
  own (WGSL bounds its error only on [-pi, pi]). So the check gives both
  sides one integer hash (`metaverse/worlds/gpu/int-hash.coax`, copies only) and
  allows a stated number of values past an f16's rounding: edge pixels
  whose test lands within float rounding. `--live` reports the live hashes
  too.
- **The scene host** (`metaverse/worlds/gpu`) does host.js's loadShaders, bindScene,
  postTargets and draw over Vulkan: the shadow map, the light and aux
  targets, the water copies, the bloom chain and post, then the HUD. The
  pack's texture layers are 27 JPEGs and 9 PNGs, so the decoders come too,
  in Coax.

## Rules for this work

- Shaders are Coax. A realm's light is a Coax procedure with `#test`
  checks, like `metaverse/worlds/light.coax`, and the GPU form is generated.
- The SPIR-V writer and the lowering are Coax. The C++ compiler driver
  only observes the checked tree and writes the words, as it does for
  `coax cuda`.
- The Vulkan loader is the platform's GPU API, like Metal. The Khronos
  validation layers are a test aid only: checks may load them, and nothing
  shipped does.
- Don't take the display on a machine someone is using. Headless first;
  window and screen runs only when the owner asks.

## Tracking

Every phase and native feature is a task in the Metaverse project
(https://openagents.com/projects/verse), seeded from
`metaverse/web/projects/verse/work/native-gpu.json`.

## Status

**The port is done (2026-10-31, release 2a94f5fab2).** G0 through G6 have
each passed their exit check: all 16 realms in realms.json, and the
fixture's painterly style, run natively on the 4080 with every 90th frame
identical to vk-passes. Travel works from the galaxy. Every .wgsl in
metaverse/web is `coax wgsl` output. The release's after-check passed
every golden and Everglade at 60 FPS. What remains is the owner's
play-through on the 4080's screen (NEEDS_OWNER.md), after which the
Chromium kiosk can be retired. The Mac app over Metal and the later GPU
tasks (native-gpu.json) come after the port.

- 2026-10-30: plan written. G0 started: `metaverse/worlds/gpu/`.
- 2026-10-30: G0 compute passes on `coderos-4080`, headless. `metaverse/worlds/gpu/build.sh`
  then `vk-check 1920x1080` runs the 393-word Coax module on the RTX 4080:
  2,060,582 pixels exact, 13,018 one rounding step off (f32 to u8), 0 wrong,
  and 0 errors and 0 warnings under `VK_LAYER_KHRONOS_validation`.
- 2026-10-31: G1: `coax spirv FILE [--kernel NAME]`. The C++ driver hands
  the checked tree to `coax/lib/compiler/spirv.coax` (tree code v1), which
  writes the SPIR-V and passes the zero-survivor mutation gate. Kernels keep
  IEEE NaN and infinity (`SPV_KHR_float_controls`), and `pow` keeps C's
  meaning for a negative or zero base. `metaverse/worlds/gpu/light-check.sh coderos-4080`
  runs all 18 procedures of `metaverse/worlds/light.coax` on the RTX 4080 against the C
  build over 65,536 rows each, under the validation layers.
- 2026-10-31: G2 offscreen: `coax spirv --fill` (a full-screen pass) and
  `--stroke` (triangles from the realm's vertices, blended one plus one),
  drawn by `vkc_render` into an RGBA f32 image. Star Catcher's sky
  (`metaverse/worlds/kms/starcatch-light.coax`) is now three scalar channel procedures
  that the CPU and the GPU both call. Its star hash was `fract(sin(..)*43758)`,
  which scales sin's last-bit error by about 43,758 and put stars in different
  cells on the GPU (13,748 pixels off by up to 232/255). It is now the mod-289
  permutation over whole numbers, exact in f32 on any hardware. The sky has
  a different star field, equally random. `metaverse/worlds/gpu/frame-check.sh
  coderos-4080` steps the realm 120 frames at 1920x1080, as
  `verse-kms --headless` does, and draws it on the RTX 4080: 2,071,258 pixels
  exact, 2,342 within 1/255, 0 further, and 0 errors and 0 warnings under the
  validation layers. The window and the boot session are the next tasks
  (gpu-window, gpu-display-session).
- 2026-10-31: G2 window: `metaverse/worlds/gpu/vk-window.c`, run by `metaverse/worlds/gpu/window.sh
  HOST [--fullscreen] [--seconds N]`. An xdg-shell window (server-side
  decorations, resize, full screen) with a FIFO swapchain. Each frame it draws
  the offscreen pipeline (`vkc_target`, the passes frame-check uses) and blits
  it to the swapchain image. Keys come from the seat (evdev codes through
  `metaverse/worlds/kms/keys.h`, which kms.c now shares), and the pointer is hidden over
  the window. On `coderos-4080`'s desktop (coder-compositor, DP-1 at 59.951 Hz),
  Star Catcher ran windowed at 1271x1428 for 60 s: 3,599 frames (59.97 a
  second), 0 dropped where presented, 0 of 3,598 compositor frame callbacks
  late (longest interval 21.3 ms), and validation 0/0. Full screen at
  2560x1440 runs at about 59.2-59.7 a second, with a late frame (26-55 ms)
  about once a second. On those frames our own work is 0.2 ms, and the wait is
  for the GPU (the fence, 16-29 ms), which suggests another process's GPU work.
  The one candidate seen is Everglade's Chromium, which uses 24-40% of the GPU
  and is hidden behind a full-screen window. It was left running, so this is
  not confirmed. A high-priority queue (`VK_KHR_global_priority`) is not
  permitted for this user. The full-screen check is the boot session's job
  (gpu-display-session), where nothing else shares the display.
- 2026-10-31: G2 display session: `metaverse/worlds/gpu/vk-display.c`, run by
  `metaverse/worlds/gpu/display.sh HOST [--seconds N] [--demo] [--shot-at S]`. It switches
  to a free VT so the desktop pauses, takes DRM master, and hands the connector
  to Vulkan (`VK_EXT_acquire_drm_display`). It then presents with
  `VK_KHR_display` in FIFO at the mode's rate, through the same offscreen
  pipeline as the window. The window and the display share the swapchain
  presenter (`vkp.h`) and the realm-on-GPU code (`vkr.h`). Keys come from evdev,
  grabbed (`metaverse/worlds/kms/evdev.h`, moved out of kms.c). Escape, `--seconds`,
  SIGINT and SIGTERM end it. A root watchdog kills it and switches back if it
  outlives the limit by 20 s. On `coderos-4080` (RTX 4080, DP-1 2560x1440 at
  59.951 Hz, nobody using the screen), a 20 s demo ran 1,196 frames with
  0 dropped (longest 20.3 ms) and validation 0/0. `--shot` copies the image
  presented at 6 s out of the swapchain, and it shows the realm: the sky,
  moon, stars, basket and score. With a virtual keyboard
  (`metaverse/worlds/gpu/vk-escape.c`, uinput) pressing Escape at 8 s, a 30 s run ended
  "because Escape was pressed" after 420 frames. Both runs returned to VT 1,
  and coder-compositor resumed (it reopened the inputs and set the mode
  again). A grim capture from it afterwards showed the desktop as it was (no
  windows, the cursor). DRM cannot confirm what is scanned out meanwhile: the
  NVIDIA driver flips a leased display through its own modesetting, so the
  planes still name the desktop's last framebuffer. The evidence is the
  captured presented image, plus present timing locked to the display's
  vblank. Booting a machine straight into this (a session entry in the host's
  NixOS config) is not wired: that is a change to the host's config.
- 2026-10-31: G3 begins with Everglade's game natively: `metaverse/worlds/native/`.
  `build.sh everglade OUT` compiles the same Coax and the same browser face
  (`everglade-face.c`) with gcc instead of to wasm32. `realm-host.c` does
  what host.js does without the GPU: an arena, the asset pack read from a
  file and handed over as the browser hands it, page facts, keys, frames and
  actions. The face's pointers are 32-bit offsets, as in WebAssembly.Memory,
  so the build has no PIE, malloc stays on the brk heap, and the arena is
  mapped below 4 GB (`rh_off` refuses anything higher). The network imports
  are refused, as on a page that is offline. `check.sh HOST` runs both builds
  through 240 frames (the clock fixed, golden mode, a walk, a turn and a
  jump). `wasm-run.coax` runs the browser's wasm through the same steps. Every
  frame's 1,230-1,824 vertices, 190 draws, 104,576 grass blades and 126
  particles are the same bytes. Of the uniforms and stores, 206 of 238,394
  words differ, all within libm's rounding (largest 4.8e-7): glibc's
  `sinf`/`cosf` against wasi-libc's.
- 2026-10-31: G4: `coax spirv FILE --vertex V --fragment F`. The C++ driver
  hands the checked tree (code v2) to `coax/lib/compiler/shader.coax`, which
  lowers the subset above to a two-entry module. It passes 29 `#test` checks
  and the zero-survivor mutation gate. Every module the checks pin passes
  `spirv-val --target-env vulkan1.1`. It covers the interfaces, views of
  structs and arrays, conversions, loops, calls with per-binding copies, and
  each GPU procedure. `metaverse/engine/gpu/shader.coax` is the vector, matrix and
  texture library, with CPU bodies and `#test` checks.
  `metaverse/worlds/gpu/shaders/quad.coax` uses every operator, conversion, GPU procedure
  and binding kind. `metaverse/worlds/gpu/vks.c` draws it: pipelines, textures,
  samplers, targets and depth. `metaverse/worlds/gpu/shader-check.sh coderos-4080` draws
  it on the RTX 4080 against the same procedures run on the CPU: 40,960
  pixels exact, 24,576 within 1e-6, 0 wrong (largest difference 2.98e-8),
  and validation 0/0.
- 2026-10-31: G5, the bg pass. `coax/web/wgsl-coax.coax` (a Coax tool)
  translates `everglade.wgsl` to 161 Coax procedures and `everglade-fx.wgsl`
  to 14, which check. The lowering gained u32 wrapping arithmetic, depth
  texture sizes, and a vector or struct `ifx` as a branch and an `OpPhi`
  (OpSelect takes no scalar condition for those before SPIR-V 1.4). Its
  gates pass: 31 `#test` checks and zero mutation survivors.
  `metaverse/worlds/gpu/everglade-pass.coax coderos-4080 bg --live` uses frame 90's
  2,300 uniforms from the wasm. Headless Chrome draws the WGSL, and the RTX
  4080 draws the Coax under validation, 0 errors and 0 warnings, at 320x180
  with two rgba16float targets. With one hash on both sides, 15 of 460,800
  values are past the tolerance, all on ridge-crown edges (40 allowed). With
  the live sin hashes, 11,749 are, all in the ridge and cloud band. The same
  Coax run on the CPU differs from the 4080 there too, so it is the
  platforms' sin, not the port.
- 2026-10-31: G5, the scene pass. A private variable only an entry writes
  (`paint_leaf_far`) is translated as the entry's own local, handed down by
  value. `metaverse/worlds/gpu/vk-passes.c` draws a spec of passes: buffers, the index
  buffer and the wasm's draw list, a mipmapped layer array, samplers, and a
  depth map one pass draws and the next samples. vks gained mip levels, draw
  lists, depth bias and a `less` comparison sampler. `golden/pass.js` draws
  the same spec. The browser decodes and mipmaps the pack's 36 layers as
  host.js does, and both sides sample those texels, with one linear sampler
  and no anisotropy (host.js's 8x is each GPU's own).
  `everglade-pass.coax coderos-4080 scene` draws the shadow map (2048
  square, bias 2, 2), then the scene's 189 draws, on the RTX 4080:
  validation 0/0, and 313 of 460,800 values past the tolerance, on
  silhouettes and one roof's mip edge (400 allowed). With the live sin
  hashes, 91,456 are past it, since the painterly noise hashes everywhere.
- 2026-10-31: G5, grass and water. Grass (the shadow map, then the blades):
  4 of 460,800 values past the tolerance. Water needed a local array behind
  a view (`wake_foam`, which `water_wake` writes): `coax spirv` keeps it in a
  Private variable that takes the array's value (SPIR-V leaves one
  undefined; WGSL zeroes it, and the first run's foam was garbage there).
  The water check is the frame host.js draws up to the post pass, at
  `#weir` (wasm-run `--hash`): the shadow map; bg (depth always, not
  written), the grass and the scene into light, aux and the depth; the
  light and depth copied; then each water draw's transmit (multiplied) and
  emit (added) halves, aux and alpha kept. vk-passes gained named targets,
  copies, draw ranges and those blends (vkc enables `independentBlend`).
  On the RTX 4080: validation 0/0, 999 values past the tolerance, on
  foliage edges and thin wave lines (2,000 allowed).
- 2026-10-31: G5, bloom and post. `everglade-pass.coax post` draws that
  frame, then host.js's five bloom steps (a quarter, then an eighth of the
  size, each with its own source and step uniform: spec `bind=NAME:RES`,
  `floats`, sized targets) and post_fs, the frame as it goes to the screen,
  its panels included. RTX 4080: 12 passes, validation 0/0, 1,369 of
  230,400 values past the tolerance, on bloomed foliage edges and the
  Ranger's silhouette (2,000 allowed).
- 2026-10-31: G5, fx and particles (G5 complete). `everglade-pass.coax fx`
  draws the water frame and then everglade-fx.wgsl's particles, translated
  as its own module: the smoke over what is behind (premultiplied, alpha
  under), then fire, glows and the shockwave added, soft against the water's
  depth copy. The frame is a Meteor Swarm 260 frames after its cast (srd5
  ruleset, 1 then a click on the road: 429 quads), since the still frames
  hold no particle on screen. WGSL `@interpolate(flat)` became a Coax field
  note, `#flat`, which the lowering decorates Flat (the particles' kind
  compares, interpolated, had striped the road). RTX 4080: validation 0/0,
  9,170 of 460,800 values past the tolerance, median 0.006 (half-float
  steps in stacked fire), 25 pixels off by more than 0.1 at billow edges
  (10,000 allowed); post with the particles, 14 passes, 659 of 230,400.
- 2026-10-31: the pack's images in Coax. `coax/lib/image/png.coax` and
  `deflate.coax` (8f1456e4d9), `jpeg.coax` (baseline, 1 or 3 components, 2x
  chroma, restarts, several scans; libjpeg-turbo's islow IDCT, fancy
  upsampling and fixed-point colour, and its leniency with damaged entropy
  data: 34 good and 65 refused files checked, 1,347 mutants, 0 survived), and
  `image.coax` (either format, 2x2 mips, the browser's upscale of a half-size
  layer and its premultiplied round trip; 0 survivors). All 27 pack JPEGs
  decode to PIL's bytes. `metaverse/worlds/gpu/layers.coax LIST OUT SIDE` writes the
  layers file in about 2.5 s; `everglade-pass --native-layers` draws the
  scene pass with them: 343 of 460,800 values past the tolerance (313 with
  the browser's decode, 400 allowed).
- 2026-10-31: gpu-realm-host, Everglade natively at 60 fps. `vk-spec.c`
  keeps a spec on the GPU: every buffer, texture, target and pipeline made
  once, the whole spec recorded into one command buffer, with named counts
  (`let NAME V`, `$NAME`) and `each draws:A:B` ... `end` for the water's
  per-draw halves. Targets and depths may follow the frame's size (`target
  NAME /4`, `depth NAME frame`). vk-passes and the browser's runner read the
  same format, and the post and water checks are unchanged (659 and 999
  past the tolerance). `everglade-pass live --emit DIR` writes the live
  WGSL's spec and modules with the layers decoded in Coax. `vk-realm.c` runs
  the realm's C (realm-host) each frame, writes its uniforms, stores (on a
  version change), particles and draw list into the spec's buffers in place,
  and presents the post target on the screen (`vkd.c`, the display
  takeover now shared with vk-display; `vkp_present`). `metaverse/worlds/gpu/realm.sh
  HOST check` draws 90 golden frames offscreen: the 90th is vk-passes'
  frame to the bit, validation 0/0. On the RTX 4080 the realm's step is
  about 2 ms and the GPU's frame 4.1 ms at 2560x1440 (6.9 ms at 3840x2160).
  `realm.sh HOST screen --seconds 25 --demo` ran on DP-1 at 2560x1440:
  1,433 frames in 23.9 s (59.94 a second), longest gap 21 ms, then back on
  VT 1; the presented image is the village, the grass, the shadows and the
  Ranger walking.
- 2026-10-31: the HUD and the pointer natively. The spec's last pass is
  host.js's HUD: the frame's own vertices through fx_vs/fx_fs (a pass
  option `vertices=NAME:FLOATS`, a vec4f attribute per four floats, and
  blend `max`, which vks and the browser runner both take); wasm-run dumps
  them as hud.bin. post with the HUD against the browser: 15 passes, 639 of
  230,400 values past the tolerance, validation 0/0. `metaverse/worlds/kms/mice.h`
  reads the mice (grabbed, relative motion kept inside the screen) as
  host.js's pointer and wheel, and vk-realm draws the pointer as a dot after
  the HUD. On the RTX 4080 at 2560x1440: 1,434 frames in 23.9 s (59.94 a
  second), 0 dropped, longest gap 20.3 ms; the presented image has the
  title, the reply and map buttons, the HP bar, the place labels and the
  "E: swing the hammer" prompt. Still to come: sound, and the realm's
  actions (navigation, sockets), which a bare screen ignores for now.
- 2026-10-31: G6's first step, `coax wgsl`. `coax/lib/compiler/wgsl.coax`
  (`#authority`, gated in the bootstrap: 14 checks, 867 mutants, 0
  survived) writes WGSL functions from the same checked tree that
  `shader.coax` lowers to SPIR-V; `coax wgsl FILE --functions A,B` names
  the roots, and the driver adds each procedure's local names. Exact
  constants (hexadecimal floats; an infinity or NaN by its bits), C's
  `pow` (`x` to the power `2.0` is `x * x`), `for` as Coax runs it (the
  bound read once). `coax/web/wgsl-block.coax` replaces a page's generated
  block, and `coax/web/wgsl-compile.coax` compiles WGSL in headless
  Chrome. The web build's eleven blocks (the HUD bar, the house's light,
  outlines, particles, the art styles, the stars) now come from it, every
  module compiles with no messages, and `coax/web/wgsl.py` is deleted.
  Next: whole modules (entries, bindings, structs and textures) from Coax,
  then the realms' hand-written WGSL moves into it.
- 2026-10-31: G6's second step, whole modules. `coax wgsl FILE --vertices
  A,B --fragments C,D --bindings F [--strip P]` writes a page's module:
  vec2/3/4 structs as WGSL's vectors, other structs, interface structs
  for attributes, varyings (integers and `#flat` fields flat) and color
  targets, every resource a module variable named as its binding (host.js
  finds passes by those names), a `[]f32` uniform block as an array of
  vec4fs read by a helper, storage buffers only where WGSL lays them out as
  C does, textures and samplers with the GPU procedures as WGSL's, each
  procedure written once for each set of bindings it is called with (a view
  of a caller's local array as a pointer), and the entries' wrappers. What
  it cannot write it refuses with a reason (an entry's shape, a resource
  with no binding, a layout WGSL does not keep, a value an i32 cannot
  hold). `lib/compiler/wgsl.coax` stays `#authority` and gated: 22 checks,
  1,982 mutants, 0 survived, 35 marked equivalent with their reasons.
  Everglade is the first page drawn from it: `metaverse/web/gpu/everglade-v1/gpu.coax`
  (with `#flat` marks) and `gpu.bindings` are the source, build.sh writes
  `everglade.wgsl` with `coax/web/wgsl-module.coax` (options in
  `metaverse/web/gpu/everglade-v1/gpu.module`), and the hand-written WGSL is gone. The
  pass check lowers the same Coax to SPIR-V (`int-hash` now swaps the hash
  in the Coax and writes the module from it), so the browser and the 4080
  draw from one file. The particles follow: `metaverse/everglade/client/gpu/gpu-fx.coax`
  (`look` and `near` `#flat`) with `gpu-fx.bindings` (everglade's
  uniforms read up to the eye, 7 vec4fs) and `gpu-fx.module` writes
  `everglade-fx.wgsl`, and the pass check lowers it directly, so nothing
  of Everglade's WGSL is translated or hand-written any more. RTX 4080
  against the browser drawing the written modules: fx 9,191 of 460,800
  values past the tolerance (9,170 at G5), post 675 of 230,400 (659),
  validation 0/0. The other realms are next.
- 2026-10-31: the realms begin (realms-native). Seven pages' modules are
  written from Coax: verse, newland (connect-pylon.wgsl stays its copy,
  connect-pylon-page.ts), builder, deadgears, icecream, garden and belt.
  Each page's hand-written WGSL, translated by `coax/web/wgsl-coax.coax`,
  is now `metaverse/web/gpu/NAME.coax` with `NAME.bindings` (host.js's
  layout; a uniform block's size in vec4fs) and `NAME.module`; a page with
  generated blocks (belt's stars) loads their Coax instead and calls it by
  name. build.sh writes each `NAME.wgsl`, and golden-pages counts the
  source as the page's input. Every one matches its golden. Not yet:
  - myrealm (a made realm, the `built` golden) followed once dot stayed
    dot: 0 blocks changed, where its painted clouds had moved.
  - fixture (the realm host's test world, ten goldens) follows, 0 blocks
    changed in every view. A field may be noted `#depth` (coax/spec.md): a
    fragment's f32 output that is its depth, which lib/compiler/wgsl.coax
    writes as `@builtin(frag_depth)` between targets that keep their
    locations; `coax spirv` writes it as FragDepth, with DepthReplacing. The translator reads
    `@builtin(frag_depth)` as that, knows mat3x3f (M3, m3_apply in
    metaverse/engine/gpu/wgsl.coax), and writes a store to a vector's element by a
    dynamic index as the vector with it set.
  - realm (the haunted house) and waterlab follow, 0 blocks changed. realm
    loads metaverse/worlds/light.coax, whose bare lo, hi and smooth are procedures, and
    Coax refuses a local of a procedure's name, so metaverse/engine/gpu/shader.coax and
    metaverse/engine/gpu/wgsl.coax name theirs low, high and blend.
  - Every other page's module follows: admin, changelog, characters, chat,
    memorial, og, particles, private, project, projects, realmlist and
    splash, and the NIP pages' and /pylon's (gpu/nip.coax: splash's with the
    sans glyphs, in place of coax/web/nip-shader.py, which is gone). The
    translator calls a `coax_p_NAME` (a procedure coax wgsl wrote from the
    loaded Coax) by NAME, and takes a vertex's attributes as one struct
    parameter. The pages with goldens (the NIP pages, /pylon, the landing)
    match; the nine without were A/B'd in one stage against shots of their
    hand modules: seven 0 blocks changed; characters and project animate
    (their hand module differs from itself by more than the Coax one does).
    No page's WGSL is written by hand any more, and none is to be: the realm
    template (metaverse/worlds/realm-template/gpu/starcatch.coax, A/B'd as a mounted
    realm in one stage: 0 blocks changed against its hand WGSL, now deleted)
    gives a new realm its shaders in Coax, metaverse/worlds/SKILL.md says so, and
    build.sh writes every gpu/*.module.
  - And natively: every entry of every gpu/*.coax module lowers with
    `coax spirv` (each fragment with its vertex), the fixture's and the
    water lab's depth-writing backgrounds included (spirv-val, a test aid,
    accepts both). What is left for every realm native is the host: each
    realm's game linked natively as Everglade's is, and a navigation to
    another realm followed.
  - Hold the Stair runs natively (`REALM=stair metaverse/worlds/gpu/realm.sh HOST
    check|screen`): no pack, the face built with the compiler's struct
    defaults (`coax_default_T`) as wasm.sh builds it (Everglade's now too), the host's optional
    exports and sockets as host.js has them. metaverse/worlds/native/check.sh HOST stair
    matches the wasm frame for frame while it plays; metaverse/worlds/gpu/flat-pass.coax
    (bg, then the strokes blended max, as host.js draws a realm with no scene)
    matches the browser on the 4080 (0 of 230400 values past tolerance, the
    sin hashes one integer hash: int-hash --page), and vk-realm's 90th frame
    is vk-passes' to the bit; 1.2 ms of GPU a frame at 3840x2160.
  - Belt 2200 runs natively the same way (`REALM=belt`): check.sh HOST belt
    matches the wasm frame for frame (its lockstep actions included), and
    flat-pass matches the browser (0 of 230400 past tolerance) once int-hash
    --page also swaps metaverse/worlds/stars.coax's starfield hash (an integer-hash copy
    loaded instead); vk-realm's 90th frame is vk-passes' to the bit, 0.84 ms
    of GPU a frame at 3840x2160.
  - The water lab runs natively (`REALM=waterlab`): its game matches the
    wasm (the host's actions optional, as it asks for none), and flat-pass
    draws it as host.js draws a traced page's surface: bg_fs writing its
    depth (always), the clipmap sea's coaxial_surface_vertices tested less
    and written, then the strokes; 0 of 230400 past tolerance against the
    browser, vk-realm's 90th frame vk-passes' to the bit (vk-realm sets
    $surface each frame), 2.4 ms of GPU a frame at 3840x2160.
  - Orbit League runs natively (`REALM=orbitleague`), its roadster mesh
    (host.js's mesh:URL) a storage buffer the spec names `mesh`: the game
    matches the wasm, flat-pass matches the browser (0 of 230400 past
    tolerance; int-hash --page now swaps the 3D sin hash too, which the villa
    shares, and passes a page with none), vk-realm's 90th frame is
    vk-passes' to the bit, 2.8 ms of GPU a frame at 3840x2160. The host's
    wheel is optional (a realm that does not zoom).
  - The galaxy runs natively (`verse`, the verse app's page 1: vk-realm and
    realm-run take --page, the host's coaxial_page optional): its game
    matches the wasm, and its text is drawn from the sans atlas host.js makes
    with the browser's own font, baked once by metaverse/worlds/tools/sans-atlas.coax
    (headless Chrome draws it as sansAtlas does; one screenshot of the levels
    as grey, checked against the script's checksum) into
    metaverse/worlds/native/sans-atlas.bin, which the spec's `atlas` directive makes the
    same premultiplied white texture in vk-spec and in pass.js. flat-pass
    matches the browser (0 of 230400 past tolerance); vk-realm's 90th frame
    is vk-passes' to the bit.
  - Travel: a realm's navigation (action 1) is remembered by the host and
    mapped to the realm it opens (rh_realm_of: /realms the galaxy (/metaverse/galaxy until it was retired on
    2026-10-31), / and /new-land the Grid, /realms/SLUG that realm; a tip page,
    the builder or another site is the web's; realm-run --test-travel checks 22 paths).
    vk-realm --go FILE writes the slug and leaves with status 3, and
    metaverse/worlds/gpu/realm.sh, given several realms (REALM="verse orbitleague ..."),
    builds each in its own directory and, on the screen, starts the realm the
    slug names when it is native, else keeps the player where they were.
    `REALM="verse orbitleague belt" REALM_PICK=6 realm.sh HOST check` picks
    Orbit League in the galaxy headless (Right six times, Enter) and Orbit
    League draws there.
  - The Grid runs natively (`newland`, page 1: the homepage's module with
    its own units, as coax/web/project/build-home.sh links them). The
    native build aliases an export named apart from its C function (the
    homepage's EXPORT("coaxial_page") void page) unless a unit defines that
    name; the host's seconds clock follows its milliseconds clock, and
    byte storage is refused (UNAVAILABLE, as host.js refuses it without
    IndexedDB) on both sides. wasm-run lays memory out as host.js does
    (grown to the module's declared pages). The game matches the wasm,
    flat-pass matches the browser, and vk-realm's 90th frame is vk-passes'
    to the bit; the galaxy opens it (REALM_PICK=2). Compared, the sans
    atlas is sampled nearest on both sides: GPUs filter an 8-bit texture
    linearly with their own precision (one step on the Grid's grey text),
    so the check is the shader's; vk-realm draws with host.js's linear
    sampler.
  - The scene realms' game runs natively: deadgears, icecream, fairy, villa
    and realm (the haunted house's module) build from metaverse/web
    with the libraries the site's build links them with (`build.sh
    --libraries REALM` reads them from metaverse/web/build.sh), and
    check.sh steps them (Enter, a click, space, the arrows, W held). A
    native realm now links musl's transcendental math
    (metaverse/worlds/native/musl-math.sh) ahead of glibc's: wasi-libc's libm is
    musl's, and glibc's sinf differs in the last bit, which the villa's
    walkers compounded to 0.17 apart in ten seconds; with musl's they are
    within rounding (1.2e-7) and its heights the same words. Every realm
    rechecked: the same vertices, draws and particles. The haunted house
    draws no scene natively yet (its data assets); fairy and belt wait on
    the compiler at main (another agent's parser mutant fails its build).
  - Dead Gears, Ice Cream Man and Hecate's Cemetery (villa) draw natively.
    metaverse/worlds/gpu/scene-pass.coax checks a scene realm's frame against the
    browser as host.js draws it: bg, the draw list through scene_vs and
    scene_fs (group 1 the WGSL's storage names over the frame's stores),
    the particles asset's sparks, then bloom and post where the WGSL has
    post_fs, then the HUD; its index and particles assets come from
    realms.json. --upto ENTRY compares the frame after that entry's pass.
    int-hash --page now also swaps metaverse/worlds/style.coax's hash (the villa's
    leaves jitter by it) and reduces sin's argument in a copy of
    metaverse/engine/render/particle-motion.coax (sin of a particle's index times a few is
    each GPU's own). Dead Gears matches with 0 values past the tolerance,
    the villa with 19, Ice Cream with 51 (17 pixels one 8-bit step apart
    on one face: give it --allow 60). realm.sh check: each one's 90th
    frame in vk-realm is vk-passes' to the bit; 4K frames take 1.5 ms
    (Dead Gears), 0.9 ms (Ice Cream) and 1.8 ms (villa).
  - Two native defects fixed on the way. vk-realm found stores by
    Everglade's names (heights, objects, pose, water_nodes) and so never
    refreshed Dead Gears' only store; store k is now the buffer the spec
    fills from sK.bin (vk_spec_buffer_of), and the particles from
    puffs.bin. A store without coaxial_store_version was copied once
    natively and every frame by host.js; the weak default now changes at
    every call. gcc merges sinf and cosf into glibc's sincosf, so
    musl-math.sh takes musl's sincos too, and realm.sh links vk-realm
    with it: the villa's game is now the wasm's to the bit. realm.sh check
    fails when a frame differs (it printed and went on).
  - The Fairy Forest draws natively: scene-pass draws a WGSL's water
    (water_vs: the list's last coaxial_water_draws records, transmit then
    emit, after the scene; the light and depth copied first where it
    declares water_scene), 0 values past the tolerance. Belt 2200 and the
    fairy's game check again at compiler 0.45. Assets are copied whole
    with cp (Orbit League's denser roadster is 6.3 MB).
  - The regression, 2026-10-31 on the 4080: realm.sh check over verse,
    everglade, newland, stair, belt, waterlab, orbitleague, deadgears,
    icecream, villa and fairy, every 90th frame vk-passes' to the bit,
    validation clean, and the galaxy opening Dead Gears (REALM_PICK=4).
    GPU medians at 3840x2160: galaxy 0.90 ms, Everglade 7.0, the Grid
    0.97, the Stair 1.2, Belt 0.85, water lab 2.5, Orbit League 10.0,
    Dead Gears 1.5, Ice Cream 0.90, villa 1.9, fairy 1.6.
  - Every realm in realms.json is native: the haunted house, the sandbox,
    the fixture, drop and built join. metaverse/worlds/tools/pack-files.coax makes one
    VPK1 pack of a realm's separate data, storage, index and layers assets
    (the haunted house's and the sandbox's), which the native host and
    wasm-run read with --pack; fixture, drop and built run the tracked
    fixture.pack. scene-pass takes a realm's slug (its module from
    realms.json), a pack (its vertices group 1's first storage buffer), the
    layers decoded and mipmapped in Coax (layers.coax), the shadow pass
    (shadow_vs into a 2048 map, bias 2, slope 2), and a traced scene's
    casters (a vertex-only pass: FS "-" in a spec, in vks, vk-spec and
    pass.js), its bg_fs depth and its grass, as host.js draws them. A frame
    with no draws (built before a realm is built) draws bg and the HUD.
    Against the browser: drop 19 values past the tolerance, built 0,
    fixture 18, the haunted house 158 (allowed 200: post_fs outlines where
    neighbouring depths differ by 0.00001, which the bloom spreads), the
    sandbox 750 (allowed 800: its lights' brightest pixels 0.006 apart in
    the scene, each GPU's exp and pow, spread by the bloom, all within
    0.010). scene-pass --facts FILE gives the page its facts: the fixture
    opened with ?style=painterly (metaverse/worlds/native/painterly.facts) draws 8
    casters and 5184 blades, 0 values past the tolerance against the
    browser, and runs live as realm.sh's `painterly`, its 90th frame
    vk-passes' to the bit, 1.9 ms at 3840x2160. check.sh runs each realm's game against its
    wasm, frame for frame. realm.sh ships the kms headers in kms/ (the realm
    module has a realm.h of its own), and vk-realm names its key calls
    vk_realm_key (the realm module has a Coax realm_key).
  - The regression, 2026-10-31 on the 4080: realm.sh check over all 16
    realms, every 90th frame vk-passes' to the bit, validation clean; the
    galaxy opens the haunted house (REALM_PICK=1) and Dead Gears
    (REALM_PICK=4). GPU medians at 3840x2160: the haunted house 3.7 ms,
    the sandbox 1.5, the fixture 0.95, drop 0.64, built 0.65.
  - The goldens, 2026-10-31 against production after release c47fadafcd:
    every realm's golden matches (the fixture's five painterly frames
    among them) once Orbit League's was approved with the Tesla Roadster
    (fc8ac8c419); its golden predated the car. All 31 .wgsl files in
    metaverse/web are `coax wgsl` output, and the site's build writes
    them byte for byte: none is written by hand.
  - og, project, projects, realmlist, admin, private, memorial, chat,
    splash and the rest translate but have no golden to hold them; they move
    once a golden or a pass check covers them.
  The `built` golden fails at origin/main since 59347994ba (made realms:
  figures, animals, a windmill) with the hand-written module, before any of
  this.
- 2026-10-31: derivatives, and two more realms. Coax shaders have a
  fragment's `gpu_dpdx`, `gpu_dpdy` and `gpu_fwidth` of an f32 (GPU
  procedures 12-14 of metaverse/engine/gpu/shader.coax: OpDPdx, OpDPdy and OpFwidth in
  SPIR-V, spirv-val clean; WGSL's dpdx, dpdy and fwidth; refused in a
  vertex; 0 on the CPU, which has one fragment and no neighbours), and the
  translator writes a vector's componentwise. droprealm (drop) and villa
  (Hecate's Cemetery) are Coax now and match their goldens; villa's module
  is the same image as the hand one in one stage (the 2 moving blocks are
  both's). villa no longer declares `post_depth`, which it never read.
  fairy (Fairy Forest) follows, 0 blocks changed: the translator now reads
  `arrayLength(&buffer)` as the view's count, and gives the wrapping
  intrinsics a u32 for a `2u`. It drops an unread `post_depth` too.
  orbitleague (Orbit League) follows, 0 blocks changed: a whole uniform
  struct or array is a value now (each field read where the block keeps
  it), a `var<private>`'s initializer is the entry's (its hull planes were
  zero without it, and the car vanished), the library has `wg_asin` and
  `wg_acos`, and a constructor takes up to 256 arguments. Its module calls
  none of metaverse/worlds/style.coax's functions, though the hand WGSL carried their
  block, so realms.ts takes a module whose Coax source loads the presets.
  stair (Hold the Stair) follows, 0 blocks changed: a `ptr<function, T>`
  parameter is a view of one T and a local whose address is taken is one
  (`NAME_store:[1]T`, read as `NAME[0]`); lib/compiler/wgsl.coax writes a
  call with no result as a statement even when its arguments call (it was
  `_ = paint(...)`); and metaverse/engine/gpu/shader.coax's dot2, dot3 and dot4 are
  written as WGSL's `dot`. That last is the sin-hash fix: stair's stones
  hash `fract(sin(dot(p, k)) * 43758)`, and a dot written out as a sum of
  products rounds otherwise on the GPU, which the hash turns into other
  stones (A/B in one stage: `dot` alone brings it to 0 blocks). Every page
  already from Coax was re-shot with it and matches. The translator also
  reads a uniform's u32 and i32 as their words' bits and knows refract,
  unpack2x16float, sinh and cosh, for waterlab.
- 2026-10-31: everglade-native-play, online. `metaverse/worlds/native/net.coax` makes
  one HTTPS request the way `coax/web/http-requests.js` asks fetch for one
  (this site's paths only; the player key, an Authorization line, the
  automation mark; Content-Length, chunked or to the close; the answer cut
  to the realm's inbox), over the approved TLS (`tls-native.c`, OpenSSL from
  Nix; 20 checks). realm-host answers `coaxial_http`, `_bounded` and
  `_cancel` with the browser's eight slots, one net process per request
  (posix_spawn: the frame never waits, and each process is its TLS's one
  owner thread), the answers delivered between frames as messages 512 + id.
  The playtest player (action 5), the place (11) and the bar (12) are kept
  in `~/.local/state/verse` and the place and bar come back before the
  first frame; online, the page facts carry this machine's visitor, a new
  tab and the time. Keys: shift gives capitals and US punctuation, and the
  browser's named keys (Shift, Tab, Home, End, Page Up/Down, Delete) go
  through. `realm.sh HOST net` on the 4080: the player minted, the realm, its
  fork, the world list, presence and analytics, every answer 200. A run
  nobody plays is marked `X-Verse-Automation` (native-net-check,
  native-demo), so usage leaves it out; the first unmarked check, at about
  10:20 CDT (user agent verse-native), should be left out too. Everglade has
  no sounds (its pack holds none and its Coax plays none), so the native
  host plays none yet. A 5 minute walk online at 2560x1440 (`realm.sh
  coderos-4080 screen --seconds 305 --demo`): 18,221 frames in 303.9 s
  (59.95 a second), 0 dropped, longest gap 22.4 ms; the realm's step p99
  2.78 ms. Present to present is held to the 16.68 ms refresh, so its 95th
  percentile, 17.70 ms, is the timer's jitter around one refresh, not a late
  frame; the next run started where the last left (the kept place).
  Escape is the realm's now (it closes a field, as in the browser) and
  leaving is Escape held a second: with two virtual keyboards (`REALM_ESCAPES=
  "5:0.05,10:1.5" realm.sh HOST screen`), the short press left the run going
  and the held one ended it, back on VT 1. Still open: a navigation to
  another realm is ignored, and the owner's own play on coderos-4080 in
  place of the kiosk (NEEDS_OWNER.md).
- 2026-11-13: typed uniform blocks (#13451, part 1). A bindings line may
  say `uniform` with no count for a `[]STRUCT` parameter: `coax wgsl`
  writes the struct and `var<uniform> NAME: coax_tN;`, and `u[0].field`
  becomes `NAME.field` (a constant 0 is the only index; a store or a count
  is refused). The struct must be vec4s and f32s in fours, each field where
  the one before ends, so WGSL's uniform layout is C's with no padding
  rule; anything else is refused with reason 10. The `[]f32` form with a
  count is unchanged. `coax metal` and `coax spirv` already lower such a
  view as a buffer of the struct (Metal `device const coax_tN*`, SPIR-V a
  `Block` with each field's `Offset` and the element's `ArrayStride`); a
  check in each backend pins that. No page uses the form yet: Everglade
  II's shaders reach their uniforms through the shared `cg_*`,
  `fivelab_*`, `paint_env_*` and `wg_at*` helpers, which seven other
  modules also call with a `[]f32` block.
- 2026-11-13: typed uniform blocks nest (#13451). A typed block's field
  may also be a typed block, or a fixed array of vec4s or of typed blocks,
  each at a multiple of 16 bytes (WGSL's uniform rules for a nested struct
  and an array's stride are then C's); an array of f32s, a nested block off
  16 or one with a vec2 or vec3 is refused with reason 10. Metal writes them
  as nested structs and `array<float4, N>`, SPIR-V as nested `Offset`s and
  `ArrayStride`s; a check in each backend pins that.
- 2026-11-13: Everglade II reads its uniforms as a typed block (#13451).
  They are `E2U` (`metaverse/everglade/client/gpu/everglade2-uniforms.coax`): the glade
  pages' frame head (`GladeFrame`, `metaverse/everglade/scene/gpu/glade-frame.coax`),
  its own words, the shadow tiles and the resolved environment (`EnvBlock`,
  `metaverse/engine/render/shade/env-block.coax`). The page writes the struct and
  hands its bytes to the host; `E2_U_ENV`, `E2_U_CASCADE` and
  `E2_U_LIGHT_VIEW` are gone. The shared passes take the frame head and the
  environment as values (`fivelab_project`, `fivelab_scene_place`, `cg_*`,
  `paint_env_*`); the glade pages whose uniforms are still a `[]f32` (5E
  Lab, the studio, WorldBuilder) read them with `glade_frame(u)`
  and `paint_env_of(u)`. On coderos-4080 (RTX 4080, headless Chrome, a GPU
  readback of the canvas) 5E Lab and WorldBuilder draw the same bytes as
  before; Everglade II, Character Create, Druid and Experimental differ by
  at most 1 in 255 on 1 to 22 pixels of 1,024,000 (the driver rounds the
  reordered arithmetic differently), under any golden's threshold. `coax
  metal` takes all six of the page's pairs with `u` a buffer of the
  1264-byte struct; `coax spirv` lowers the pairs it lowered before (the
  scene pair was outside its lowering before this, and still is).
