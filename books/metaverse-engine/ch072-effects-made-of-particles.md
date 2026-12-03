# 72. Effects made of particles

> **Status: partly implemented.** The puff half is implemented.
> [`metaverse/engine/fx/puff.coax`](../../metaverse/engine/fx/puff.coax) holds the puff record
> and kinds, the budgets (`FX_LIVE` causes, `FX_PUFF_CAP` puffs a frame,
> merges, push-outs and refusals counted), and seventeen recipes that
> expand one event (seed, start time, from, to, colour) into puffs whose
> motion is a pure function of seed, index and age.
> [`metaverse/engine/fx/abilities.coax`](../../metaverse/engine/fx/abilities.coax) adds 25
> more for the SRD 5e class features and the spells that had no look of
> their own: Action Surge, Second Wind, Sneak Attack, Cunning Action's
> Dash, Steady Aim, Flurry of Blows, Stunning Strike, Patient Defense,
> Step of the Wind, Wholeness of Body, Divine Smite (bigger for a higher
> slot), Lay On Hands, Sacred Weapon, Preserve Life, Land's Aid, Bardic
> Inspiration and Font of Inspiration, Vicious Mockery and Cutting Words,
> Innate Sorcery, Dark One's Blessing, Hold Person, Blindness/Deafness,
> False Life, Starry Wisp, Guiding Bolt's glow, Shield and Produce Flame.
> It also holds the lasting looks (`fxp_status`): a few puffs each for a
> creature that is Poisoned, Stunned or Paralyzed, Frightened, Charmed or
> concentrating, and for Rage, Sacred Weapon, Innate Sorcery, a flame in
> hand and a Fiend's Temporary Hit Points, capped at `FX_STATUS_CAP` a
> frame and never written past the budget. The engine says which feature
> an event tells of (`RsEvent.feat`, `RS_FT_*`), so a world maps it to a
> recipe without reading the log line.
> [`metaverse/everglade/client/gpu/gpu-puff.coax`](../../metaverse/everglade/client/gpu/gpu-puff.coax) draws them on
> a traced page (a pinhole camera from the uniforms, soft against the
> ground it traces, no depth buffer) with Everglade's own shading, loaded
> from [`metaverse/everglade/client/gpu/gpu-fx.coax`](../../metaverse/everglade/client/gpu/gpu-fx.coax),
> which is unchanged. 5E Lab's glade is the first user: every spell, blow
> and death in its battles is a recipe, picked by
> [`metaverse/engine/fx/battle.coax`](../../metaverse/engine/fx/battle.coax) `fxe_event` in each
> spell's light ([`spell-light.coax`](../../metaverse/engine/fx/spell-light.coax)),
> and its flat view draws the same causes from above
> ([`flat.coax`](../../metaverse/engine/fx/flat.coax)). The stateless emitters (`metaverse/engine/fx/emitter.coax`,
> `motion.coax`) are not built yet: the Haunted House and Hecate's
> Cemetery still use [`metaverse/engine/render/particles.coax`](../../metaverse/engine/render/particles.coax)
> and [`metaverse/engine/render/particle-motion.coax`](../../metaverse/engine/render/particle-motion.coax),
> and Everglade still writes its own puffs (`everglade-spells.coax` `sp_fx`).

Visual effects are particles that only look: embers off a candle, dust in
a room, spray off a wake, smoke from a spell. They don't push anything and
nothing pushes them. That makes them different from the simulated particles
of [chapter 23](ch023-particles-and-their-neighbors.md), which carry mass
and neighbours. Effects can then be stateless, drawn in one instanced pass,
and capped by a budget.

## What this chapter teaches

- How to compute a particle's position, light and size from its emitter,
  its index and the clock alone, with nothing kept between frames.
- How the CPU decides which emitters are lit this frame, as a bounded list.
- How to draw additive and premultiplied effects in the right order.
- How effect budgets refuse rather than drop silently.

## Outline

1. **Emitters as data.** An emitter is 16 floats:
   `x y z radius  r g b flicker  kind count size speed  seed 0 0 0`
   (`METAVERSE_EMITTER_FLOATS`). A frame has at most 24 emitters
   (`METAVERSE_EMITTERS`) of at most 64 particles each (`METAVERSE_PARTICLES_PER`).
   `metaverse_emitter_put` clamps the count and refuses an emitter that doesn't
   fit.
2. **Stateless motion.** `metaverse_particle_hash(seed, i, k)` gives a number in
   [0, 1) per particle. Its age is a function of time and kind: embers live
   1.6 s, dust 14 s, fireflies 7 s (`metaverse_particle_life`). Offset, glow and
   size are functions of the same inputs, so the shader and the CPU checks
   see the same numbers.
3. **Choosing emitters.** A realm's function picks emitters for the eye's
   position: dust in the room you stand in, embers off the nearest
   flickering flames, fireflies over nearby outdoor areas
   (`metaverse_particles_haunt`). The choice is a pure function of the scene
   and the eye.
4. **One shader source.** Particle motion is written once in Coax and
   emitted as WGSL by `coax wgsl` (`metaverse/web/gpu/particles.coax`
   generates `particles.wgsl`), as [chapter 11](ch011-the-wgsl-renderer.md)
   plans for every shader.
5. **Puffs with state.** Spell effects are puffs of three rows: position and
   size, linear colour and heat, and a streak axis with kind and seed.
   Kinds are a fire billow, smoke or dust, a glow or spark streak, and a
   ground ring. Smoke draws first, premultiplied over what is behind it;
   fire, glows and sparks add to the light after it, so fire glows through
   its own smoke.
6. **Events that start effects.** Breaks, landings and splashes from
   [chapter 73](ch073-things-that-break.md) and
   [chapter 70](ch070-rivers-ponds-and-the-sea.md) post bounded events
   (`DEMO_EVENTS`, 32 a frame) that start effects from their seed.
7. **Budgets.** Emitters, particles per emitter and puffs are declared
   budgets under [chapter 16](ch016-budgets-that-refuse.md). A phone tier
   takes lower caps, and going over is reported, not clipped silently.

## What exists today

- [metaverse/engine/render/particles.coax](../../metaverse/engine/render/particles.coax): emitter layout, caps
  and the Haunted House's emitter choice, with three `#test` checks.
- [metaverse/engine/render/particle-motion.coax](../../metaverse/engine/render/particle-motion.coax): ember,
  dust and firefly motion, with checks that embers rise and fade, dust stays
  in its room, and fireflies blink.
- [metaverse/web/gpu/particles.coax](../../metaverse/web/gpu/particles.coax):
  the instanced draw, the source of `particles.wgsl`.
- [metaverse/everglade/client/gpu/gpu-fx.coax](../../metaverse/everglade/client/gpu/gpu-fx.coax) and
  metaverse/web/old/v1/everglade-spells.coax:
  spell fire and smoke in two passes.

## What it builds

- `metaverse/engine/fx/emitter.coax`: the emitter record, caps and per-realm choice
  functions.
- `metaverse/engine/fx/motion.coax`: stateless motion kinds, shared by the shader and
  the checks.
- `metaverse/engine/fx/puff.coax` (built): puffs with heat and streaks, their two-pass
  draw order, budgets and recipes; `metaverse/everglade/client/gpu/gpu-puff.coax` (built) draws
  them on traced pages.

## Acceptance checks and oracles

The chapter is done when:

- The CPU and the GPU agree on each particle's position and glow within a
  stated tolerance for a fixed set of emitters and times.
- The same clock and emitters give the same frame on every client, so an
  effect needs no network traffic beyond the event that starts it.
- No frame writes more emitters, particles or puffs than its budget, and an
  over-budget request is reported.
- The Haunted House, Hecate's Cemetery and Everglade goldens don't change
  when they move to the shared module.
- Effects never change simulation state: a recorded session replays to the
  same digests with effects on and off.

## Dependencies

Chapters 1 (the clock), 11 (the renderer), 13 (light, for additive
effects), and 16 (budgets). From Coax: [chapter 17](../../vendor/coax/books/coax/ch17-gpu.md)
for GPU programs.
