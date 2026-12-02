# Adaptive graphics quality

Status: v1 shipped in Everglade (`/worlds/everglade`) and Everglade 5E
(`/worlds/everglade-5e`), 2026-11-03.

Owner report: "Effortlessly get super laggy on the phone as soon as I destroy
something." This spec says what a destroy costs, how a Metaverse realm picks its
graphics settings, and how it changes them while you play.

## What a destroy costs

Measured in headless Chrome on the M-series Mac (`coax/web/tool.sh
destroy-fps`, below), on Everglade 5E at the market, with three destroying
casts (Meteor Swarm, Mega Thunderbolt, Thunderbolt) at the nearest house.
These are the old desktop budgets, which `?quality=high` still uses:

| What | Idle | During the destroy |
| --- | ---: | ---: |
| Fire, smoke and glow puffs drawn a frame | 0 to 20 | 570 to 730 |
| Debris chunks alive (budget 260) | 0 | 225, then 260 |
| Bodies awake (stepped by the physics) | 0 | up to 200 |
| Splinters (budget 120) | 0 | 120 |
| Dust puffs (budget 56) | 0 | 56 |
| Wasm frame time, CPU throttled 6x | 3.1 to 3.4 ms | 4.6 to 5.1 ms |
| GPU frame span, 390x844 | 5.6 to 5.9 ms | 6.8 to 7.7 ms |

Before this change, a phone halved only the chunk and loose-piece budgets
(130 and 20). It still drew every puff, splinter and dust cloud, and it drew
at up to 1.5 device pixels per CSS pixel.

The cost is on the GPU first:

- Each chunk draws its piece's whole mesh, cut to its cell in the fragment
  shader (`everglade.wgsl` `LOOK_SHARD`). So 260 chunks draw 260 meshes.
- The puffs are soft, camera-facing, blended sprites. A blast close to the
  camera covers much of the screen several times over, and fill is what a
  phone's GPU has least of.
- Both costs scale with the pixels drawn. A phone at 1.5 device pixels per
  CSS pixel draws 2.25 times the pixels of the headless runs above.

On the CPU, the wasm frame grows about 45 % during a destroy. In a CPU
profile (4x throttle, same casts) the growth is spread out: the chunks'
physics and contacts, `demo_stand` (what you stand on) scanning every body
for rubble, the fire's flames, and the guards' response. No single function
dominates, so v1 targets the GPU costs and caps the debris, which is most of
the CPU growth that scales with the destroy.

## The strategy

A shared module, `metaverse/engine/core/quality.coax`, owns the quality. A world keeps one
`Quality`, gives it the page's facts once, gives it every frame's length, and
reads its knobs. Worlds never make their own ad hoc quality checks.

### The ladder

The quality is a rung on a ladder of twelve. Each rung down costs no more than
the rung above it and turns down at least one thing Everglade II draws. Rungs
11, 8 and 2 are the HIGH, MED and LOW a player picks; they draw what
Everglade's own seven-rung ladder drew at those tiers.

| Rung | Tier shown | Pixels a CSS pixel | Debris | Splinters, dust | Puffs | Scenery | Grass | Shadows | Post | Crowd |
| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 11 | HIGH | 3.0 | 100 % | 100 % | 100 % | 100 % | 100 % | 100 % | 100 % | 100 % |
| 10 | HIGH | 2.0 | 100 % | 100 % | 100 % | 100 % | 100 % | 100 % | 100 % | 100 % |
| 9 | MED | 1.5 | 100 % | 100 % | 100 % | 100 % | 100 % | 100 % | 100 % | 100 % |
| 8 | MED | 1.5 | 50 % | 50 % | 40 % | 100 % | 100 % | 100 % | 60 % | 100 % |
| 7 | MED | 1.5 | 50 % | 50 % | 40 % | 100 % | 100 % | 60 % | 60 % | 100 % |
| 6 | MED | 1.5 | 40 % | 40 % | 30 % | 100 % | 70 % | 60 % | 60 % | 75 % |
| 5 | MED | 1.5 | 40 % | 40 % | 30 % | 80 % | 70 % | 60 % | 60 % | 50 % |
| 4 | LOW | 1.5 | 30 % | 25 % | 20 % | 80 % | 45 % | 60 % | 60 % | 50 % |
| 3 | LOW | 1.5 | 30 % | 25 % | 20 % | 80 % | 45 % | 30 % | 60 % | 50 % |
| 2 | LOW | 1.0 | 30 % | 25 % | 20 % | 80 % | 45 % | 30 % | 20 % | 25 % |
| 1 | LOW | 0.85 | 30 % | 25 % | 15 % | 70 % | 45 % | 30 % | 20 % | 25 % |
| 0 | LOW | 0.75 | 30 % | 25 % | 15 % | 70 % | 35 % | 0 % | 20 % | 25 % |

What each column turns down:

- **Pixels.** The world tells the host how many pixels to draw at most
  (`coaxial_pixel_budget`); the host draws fewer and the browser scales the
  canvas up. On a phone this is the biggest saving.
- **Debris.** The share of the chunk budget (260) and the loose-piece budget
  (40), and of the chunks one break makes (24). A break still breaks, into
  fewer and bigger chunks. When the budget drops below what is there, the
  oldest rubble lying still goes at once (`demo_caps` in
  `metaverse/worlds/demolish.coax`).
- **Splinters and dust.** The share of the splinters (120) and dust (56)
  alive at once, and of how long a splinter lies (40 s).
- **Puffs.** The share of the fire, smoke and glow puffs (1,400) drawn a
  frame, with at least 160 kept. Past that, the frame drops evenly spaced
  puffs and makes the ones it keeps denser, up to 1.6 times
  (`sp_fx_thin` in `everglade-spells.coax`). A blast still looks like a blast.
- **Scenery.** The share of the kit pieces' reach (Everglade's far trees;
  Everglade II's trees, bushes and rocks). Past it, pieces thin out through
  their own dither.
- **Grass.** Everglade II's grass field: the share of its reach, and at 45 %
  and below the finest tier is left out and the next tier draws from your
  feet, the same tufts in the same places.
- **Shadows.** 100 % is every shadow tile. 60 % keeps the tiles, redraws the
  nearest for moving things every other frame and filters with 6 taps
  instead of 12. 30 % keeps only the nearest tile. 0 % draws no shadow tiles.
- **Post.** 100 % is the whole post pass. 60 % drops the foliage filter and
  the eighth-size bloom (3 of the 5 bloom passes run). 20 % also drops the
  contact shade, the edge smoothing, the bloom and the panes' blur.
- **Crowd.** The share of the other players drawn. The rest fade out as if
  they had walked out of view.

Spells and gameplay never change. Damage, physics, what breaks and what the
other players see stay the same; only how much of it is drawn changes.

### The start

At load the world picks a rung from the page's facts (`host.js` `pageFacts`:
`vw`, `vh`, `dpr`, `coarse`, `touch`, `sw`, `sh`, `cores`, `memory`). Every
world reads them with one parser, `quality_device_from_facts`, and reads the
player's pick with `quality_mode_from_facts`:

- The device falls in one of five classes (`quality_device_class`), and
  each class starts at its own rung (`QUALITY_CLASS_RUNG`):

  | Class | When | Start rung | Tier |
  | --- | --- | ---: | --- |
  | Weak phone | Handheld with 4 cores or fewer, 3 GB or less, or a software GPU | 2 | LOW |
  | Phone | Handheld, screen's short side under 700 CSS pixels | 5 | MED |
  | Tablet | Handheld, screen's short side 700 CSS pixels or more | 8 | MED |
  | Laptop | A computer with 2 cores or fewer, 2 GB or less, or a built-in or software GPU | 9 | MED |
  | Desktop | Any other computer | 11 | HIGH |

  A device is handheld when it is touched, its pointer is coarse, its
  screen's short side is under 700 CSS pixels, or the page is under 700 CSS
  pixels across (`quality_handheld`). A phone held sideways and a tablet are
  handheld, so neither starts at HIGH.
- The GPU comes from WebGPU's adapter (`adapter.info`). The host sends
  `gpu_vendor`, `gpu_arch` and `gpu_fallback` as message 613 when the adapter
  opens, and in every later page fact. `quality_gpu` reads them: a fallback
  adapter or SwiftShader is software, Intel is built in, Qualcomm, Arm,
  Imagination, Samsung and MediaTek are a phone's, NVIDIA and AMD are a
  card, and Apple is Apple's.
- A number or GPU the browser doesn't give (Safari has no `deviceMemory`)
  counts for nothing.

#### The measured start

When the scene first draws, the governor times the next 1.5 s of frames,
leaving out the first 0.3 s while shaders compile (`quality_probe_begin`).
If the median frame is over budget, it steps down at once as many rungs as
the cost table (`QUALITY_COST`, each rung's frame cost as a share of the
top's) says the budget needs. It never steps up; the governor does that
later. A tier the player picked is never measured.

#### The settled rung

Once AUTO holds a rung for 20 s, the realm tells the host (action 33), which
keeps `LADDER/CLASS/RUNG` in `verse.quality.settled`. The next visit's page
facts carry it as `settled=`. When the ladder version and the device's class
match, AUTO starts at that rung instead of the class's
(`quality_start_settled`), and the measured start can still step it down.
Reads and writes of `localStorage` sit in `try`/`catch`, so a private window
starts from the class.

#### What a visit reports

At 20 s the realm sends one `graphics` analytics event
(`everglade2-track.coax`, `quality_report_due`): the device's class, its GPU
(`gpu`, and the adapter's `vendor` and `arch`), the mode, the start rung, the
rung now, the rung kept for the next visit (`settled`, -1 for none) and the
median frame rate from 10 s to 20 s (`fps`, `quality_median_fps`). It tells
us which devices start too high or too low.

### The governor

In AUTO, the governor moves the rung. It keeps a long average of the frame's
length (2 s time constant) and a short one (0.25 s):

- It ignores the first 3 s (shaders and the pack streaming in) and any frame
  over 0.25 s (a hidden tab, a stall).
- **Down one rung** when the long average is over budget (over 18.7 ms at
  60 FPS) for 1 s.
- **Down one rung at once** when the short average is in a burst (over 30 ms)
  for 0.25 s. This catches a destroy before the long average does. At most
  one step down every 0.5 s.
- **Up one rung** after 5 s of frames on time. A display at 60 Hz shows no
  headroom in its frame times, so the step up is a probe. If the world has to
  step down again within 10 s, that rung waits twice as long next time, up
  to 80 s. The quality settles instead of going up and down.
- A page that can't hold 60 FPS on rung 0 for 3 s gets a 30 FPS budget and
  climbs again from there. It goes back to 60 FPS once frames hold 60 for
  10 s.

The Metaverse Engine desktop shell overrides these defaults through `frame_hz` and
`minimum_hz` page facts (2026-11-04): AUTO initially targets the native display
rate, bounded to 60–240 Hz, and its fallback quality budget is 60 FPS. It never
adopts the 30 FPS budget. Missing facts preserve the web/phone behavior above.
The frame governor controls rendering quality, not the display's refresh rate;
WebKit's preference is set by the desktop host. A separate Coax admission rule
limits Everglade to two unfinished GPU frames, so stalled GPU work cannot build
an unbounded queue. See
[the native measurement record](../verification/aethyrforge-frame-pacing-2026-11-04.md).

### What the player sees and picks

- The tier is always on screen, small, at the bottom right: `GFX AUTO · MED`,
  or `GFX LOW` for one the player picked. In Everglade 5E the FPS counter
  sits to its left on the same line.
- A click or a tap on it picks the next: AUTO, HIGH, MED, LOW, then AUTO
  again. A picked tier holds its rung; the governor doesn't move it.
- The host keeps the pick in `localStorage` `verse.quality` (action 6), so it
  stays for the next visit. `?quality=low|med|high|auto` in the URL wins over
  the kept one and is kept in its place.
- There are no warnings or banners.

Golden frames hold the screen's tier, decided from its size and touch alone,
so a golden is the same on every machine. They draw the full pixels as
before (`coaxial_pixel_budget` returns 0) and don't show the tier.

## Where it lives

| File | What |
| --- | --- |
| `metaverse/engine/core/quality.coax` | The ladder, the start rung, the governor, the label. Checks for each rule. |
| `metaverse/engine/core/quality-page.coax` | A page's wiring round its `Quality`, written once (`QualityPage`): the facts, the GPU's facts, the frame, the pixel budget, the eased knobs, what the host keeps, the label and a pick. |
| `metaverse/everglade/zone.coax` | A zone's governor (`zone_quality_frame`, `zone_pixel_budget`), so Experimental, the Druid's meadow and the Archery Range all run it; the tier shows beside the frame rate. |
| `metaverse/engine/render/geometry/grid-cull.coax` | The cells of a grid round the eye that the view can see, as runs: the open meadow draws those, not the whole grid (`charactercreator.coax` `meadow_cull`). |
| `metaverse/engine/render/geometry/mesh-cull.coax` | A big static mesh drawn as the runs of 1,024 triangles the view can see. The host boxes each run once from the pack's bytes (`coaxial_mesh_bounds_v1`; host.js and PageHost.m `meshBounds`), so no pack changes. Experimental's glade mesh draws through it (`metaverse/everglade/zone.coax` `zone_mesh_cull`); `coax/web/mesh-cull-check.coax` times it on and off. |
| `metaverse/worlds/demolish.coax` | `demo_caps`: the debris, splinter and dust budgets. |
| `metaverse/web/old/v1/everglade-quality.coax` | Everglade's side: facts, the per-frame call, the pixel budget, the control, a cost probe. |
| `metaverse/web/old/v1/everglade-spells.coax` | The debris budgets each frame; `sp_fx_thin`. |
| `metaverse/web/everglade.coax` | The far trees; the control in the HUD and its taps. |
| `metaverse/web/everglade-face.c`, `everglade5e-face.c` | The governor each frame; `coaxial_pixel_budget`; `coaxial_quality_probe`. |
| `coax/web/host.js` | `auto` as a fourth tier, `cores`, `memory` and the kept tier in the page's facts, `globalThis.coaxial.quality(field)`. |
| `coax/web/destroy-fps.coax` | The measuring tool. |

A new world uses it the same way: `#load "../../metaverse/engine/core/quality.coax"`, start
it from the facts (`quality_device_from_facts`, `quality_mode_from_facts`),
call `quality_frame` each frame, and read `quality_knobs`. Before the governor
starts, `quality_start_pixels` gives the start rung's pixel budget.

Simpler: keep one `QualityPage` (`#load "../../metaverse/engine/core/quality-page.coax"`). It
does all of that. Call `qp_facts` on host message 600, `qp_gpu` on 613,
`qp_frame` each frame, answer `coaxial_pixel_budget` with `qp_pixels`, read
the knobs from `kn`, and send what `qp_tell` asks when the page has no other
action. An Everglade zone gets this from `metaverse/everglade/zone.coax`.

### Everglade II

Everglade II (`metaverse/web/everglade2.coax`, Character Create at
`/play`) keeps the page's facts and starts the governor from them on the first
frame with a size (`e2_quality_facts`, `e2_quality_frame`). Its GFX control
sits left of the FPS counter on the same line, at least 44 CSS pixels tall so
a finger can hit it. A tap picks the next tier and the host keeps it (action
6). Golden frames hold the rung the screen's size alone gives and don't show
the control.

Each frame Everglade II reads the rung's knobs and eases the reaches (grass,
finest grass share, scenery) toward them at 0.34 a second, so a change thins
or fills in through the pieces' own dither over about 3 s and nothing pops
(`e2_knobs_frame`). The shadow, post and crowd knobs step. The shaders read
the grass reach in `u[35]`, the finest share in `u[36]` and the post knob in
`u[37]`; at 1 each runs its original code, so HIGH draws the same pixels as
before. The host draws only the bloom passes `coaxial_bloom_passes_v1` asks
for.

While you make your character below HIGH, the studio trims what stands behind
its panes: the grass to 45 %, the scenery to 70 %, the shadows to the nearest
tile and the post pass to 60 %. When you walk out, the run-out eases them back
to the rung's own over its 3 s.

## Measuring

`coax/web/tool.sh destroy-fps URL --eval JS` opens a page in headless Chrome
as a touch phone (`--size 390x844 --dpr 3`), optionally with a slower CPU
(`--cpu 6`), runs a script once the page is ready, and prints what it
returns. `--before JS` runs a script before the page's own (a timer around
`coaxial_frame`), `--profile OUT.json` writes Chrome's CPU profile of the
run, and `--shot OUT.png` takes a picture after it. In the page,
`globalThis.coaxial.quality(field)` reads the rung (0), the mode (1), the
puffs drawn (2), the chunks (3), the bodies awake (4), the splinters (5), the
dust (6), the chunk budget (7) and whether the 30 FPS budget is on (8).

Two limits apply to headless runs on the Mac:

- Chrome's device emulation draws one device pixel per CSS pixel whatever
  `--dpr` says, so the pixel knob above 1.0 shows no change there. Use a
  bigger `--size` at `--dpr 1` to draw a phone's pixel count.
- The GPU is shared with other work on the machine, so GPU timings vary by
  more than the differences being measured. The counts above are exact; the
  frame times are not.

## Next

- Use the WebGPU adapter's limits as a start hint (they arrive after the
  facts today).
- `demo_stand` scans all 300 bodies for rubble on every query; look them up
  in the chunks' hash instead.
- Shadows, grass density and the animation rate of far figures as rungs,
  once each has a measured cost.
- The other Metaverse realms on the same module.
