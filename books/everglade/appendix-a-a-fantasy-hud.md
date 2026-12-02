# Appendix A. A fantasy HUD

> **Status: partly implemented.** The style is in
> [`metaverse/engine/ui/hud-style.coax`](../../metaverse/engine/ui/hud-style.coax). Everglade's HUD
> parts are in
> [`metaverse/everglade/hud/parts.coax`](../../metaverse/everglade/hud/parts.coax),
> and its renderer is in
> [`metaverse/everglade/scene/charactercreator.coax`](../../metaverse/everglade/scene/charactercreator.coax).
> [HUD styles](../../docs/metaverse/hud-styles.md) is the reference.
> This appendix names functions and has no source listings yet.

This appendix answers the player's question: "Why does Everglade's screen look
like a fantasy game and not a starship?"

The OpenAgents Metaverse's HUD began as an instrument panel: grey and cyan glow lines, thin
bars and cut corners. That suits a space realm. Everglade is a fantasy world, so
it gets its own HUD style, FANTASY. The rest of the Metaverse keeps SCIFI and looks
exactly as before.

## What this appendix teaches

- How to split what a HUD shows from how it looks.
- How to draw dark panels over a bright world.
- How to set text in two faces with one glyph atlas.
- How to lay out a studio for a phone held either way.

## What exists today

- **One style per realm.** `hud_tokens(HUD_FANTASY)` returns iron and bronze
  frames, warm gold type, parchment, framed segmented bars, recessed slots and
  a gold ribbon banner. `hud_text` gives each text role one face, colour and
  size. Drawers such as `hud_panel`, `hud_bar`, `hud_slot` and `hud_banner`
  add primitives to a list. They don't know about vertices or glyphs.
- **Ornaments drawn as shapes.** Every frame, stud, gem and shield is built
  from rounded boxes, rings, shadows and sweeps. The HUD loads no pictures for
  its frames.
- **Dark panels.** Everglade's page exports `coaxial_fx_alpha_v1`, so the host
  blends the HUD with straight alpha. `hud_seal` marks the frame's vertices,
  and the shader draws each marked primitive by its coverage. The older HUD
  blend could only add light, so a dark panel used to vanish.
- **Two faces.** Spectral Medium sets numbers and lines. Cinzel at weight 600
  sets names, places, tabs and buttons. Both are under the SIL Open Font
  License, and their licences sit beside them in
  `metaverse/web/realms/everglade2/assets/fonts/`. The host draws both
  into one atlas, in its red and green channels.
- **The world's HUD.** Everglade II shows a portrait plate at the top left
  (name, class, level, health, AC, spell slots and conditions), a round map at
  the top right (you, the path, open ground, creatures, a north mark, the place
  and the time of day), a framed action bar with the class's emblem, name
  plates over creatures, outlined damage numbers and a banner when you enter a
  new place (`eg_world`, which Everglade II wires in `e2_world_view`). Everglade Experimental shows the same parts.
- **Character Create on a phone.** Held upright, the studio is a short card
  at the top (the title, ROTATE, SAVE and USE IN EVERGLADE) and a sheet at the
  bottom. The sheet has five tabs: BODY, FACE, GEAR, PARTS and CLASS. You stay
  in view between them. Held sideways, the card is on the left and the sheet on
  the right. Every control is at least 44 px tall, and the layout keeps clear of
  the notch and the home bar (`e2c_layout`).
- **Plates you can see.** A plate, its health bar and a damage number show
  only while the body under them shows from the camera, not through a trunk,
  a rock, a wall or a hill. The engine asks its visibility service
  (`hud_sight_look`) and fades the plate over 0.15 s (`hud_sight_step`).
- **The frame rate.** The frame rate and the GFX control sit on a small plaque
  in the bottom-right corner, on one line. When the action bar reaches that
  corner, the plaque gets smaller and puts the control over the rate on two
  lines. When even that does not fit, it sits at the right edge just above the
  bar's end and above any words said over the bar. In the studio it sits clear
  of the sheet (`e2_fps`, `metaverse/everglade/hud/frame.coax` `eg_frame_badge`).

## The checks

In `metaverse/engine/ui/hud-style.coax`:

- The style named `"fantasy"` is FANTASY, and anything else is SCIFI.
- A tray leaves each slot's picture clear.

In `metaverse/everglade/scene/charactercreator.coax`:

- `#test "eg portrait: a plate with the name, the class, health and AC; nothing
  it does not know"`.
- `#test "eg map: you in the middle, ahead up; the clock reads the day"`.

In `metaverse/everglade/client/create.coax`:

- `#test "create: the wardrobe fits a phone held either way and a desktop, a
  finger's size, clear of you"`.

The headless captures are in
[`docs/verification/everglade-fantasy-hud-2026-11-09/`](../../docs/verification/everglade-fantasy-hud-2026-11-09/),
before and after, at 1920×1080, 390×844 and 844×390.

## Mistakes

- **Black boxes.** The first FANTASY panels drew as solid black squares. The
  host blended the HUD with straight alpha, but some vertices weren't sealed,
  and an unsealed vertex returns an alpha of 1. Now `hud_seal` marks every
  vertex the frame draws, and SCIFI realms don't turn the blend on.
- **A studio built for a desktop.** On a phone, Character Create's panel
  covered most of the screen. Labels ran through their dividers, swatches
  spilled out of their rows and buttons were too small to tap. The tabs and the
  layout check above replaced it.

## What's left

- Safe-area insets are fixed iPhone values. The host doesn't yet pass the
  browser's real insets.
- Everglade has no quests, chat or experience points yet, so the HUD has no
  quest tracker, chat box or experience bar.
- Everglade v1 keeps its own HUD.
