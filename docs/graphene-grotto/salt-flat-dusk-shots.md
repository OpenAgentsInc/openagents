# Splicebots — "Salt Flat Dusk" (Unreal Engine 5.9 · RTX 4080)

> *"Astroneer's shapes with Sky's light."*  
> Captured headless via `UnrealEditor-Cmd` (`-AllowCommandletRendering -RenderOffscreen`) on Unreal Engine 5.9 (built from source on Omarchy Linux + NVIDIA GeForce RTX 4080) driven end-to-end through **Psionic Code** and the private `openagents/unreal-engine@0.1.0` v2 plugin.
>
> **Pass 6 (Steam-Page Polish + Interactive Photo Mode):** True Salar-de-Uyuni mirror reflections in every shallow salt-flat pool, darkened wet salt shorelines, sculpted 3-part stepped cathedral monolith + twin flanking misty mesas, dreamy pastel dusk cloud wisps, playable `PlayerStart`, 1080p + 4K (`3840×2160`) captures, and live in-game Photo Mode (`P` key / `SplicePhotoMode`).

## Shot 1 — Hero Scale
Tiny posed matte-black Explorer (`Director14k`) and drill-less Digger with a single warm glowing core light on the pale salt flat, sweeping mirror lagoons reflecting the boulders and stepped cathedral monolith upside-down, rounded matte low-poly boulders, and layered mesas fading into cool grey dusk haze.

![Shot 1 — Hero Scale](images/01_salt_flat_dusk_hero.png)

## Shot 2 — Mirror Water & Horizon
Low, wide framing skimming right over the foreground mirror pool — reflecting the boulders, the Explorer, Digger, and the distant monumental slab upside-down — with dampened wet salt shorelines under pastel mauve-to-amber dusk light.

![Shot 2 — Mirror Water & Horizon](images/02_salt_flat_dusk_water.png)

## Shot 3 — Explorer & Digger
Closer wide shot showing the posed Explorer in a matte all-black suit cleanly separated beside the sculpted drill-less Digger companion casting a soft amber core pool on the pale salt crust, backed by the cathedral monolith and its reflection in the water.

![Shot 3 — Explorer & Digger](images/03_salt_flat_dusk_duo.png)

---

## Live Interactive Photo Mode (`OpenAgentsInc/SPLICEBOTS`)

Open `/Game/SpliceBots/Look/SaltFlatDusk/L_SaltFlatDusk` in Unreal Engine 5.9 (or any packaged build):

| Input | Action |
|---|---|
| `P` (or console `SplicePhotoMode`) | Toggle Photo Mode — hides all HUD widgets, crosshair, hints, and target brackets; unlocks free low/wide camera (down to `30 cm` above the water) |
| `WASD` / `Q` / `E` + Mouse (`Shift` = fast) | Fly, raise/lower, and aim the camera freely without moving the Explorer |
| Mouse Wheel | Smoothly adjust FOV (`28°`–`105°`, default wide `66°`) |
| `1` / `2` / `3` | Jump straight to the 3 Salt Flat Dusk Steam-page camera presets (Hero / Mirror Water / Explorer & Digger) |
| `F12` or `Space` | Snap a clean, UI-free PNG screenshot to `Saved/Screenshots/` |

## Verification Against the Dec 20 World Look Brief

| Criterion | Status | Implementation |
|---|---|---|
| Dusk sky (pastel mauve → dusty amber horizon) | Verified | `M_DuskSkyDome` gradient + low dusk sun halo + painterly horizon cloud wisps |
| Cool grey atmospheric haze fading distance | Verified | `ExponentialHeightFog` (`#C1BCCB` + `#F4BA8F` directional scatter, cutoff `9000 m`) |
| One low sun with soft shadows | Verified | `DuskSun` (`pitch -13.5°`, `light_source_angle 6.5°`) + pastel mauve hemisphere & cool bounce fill |
| Smooth pale salt flat ground (no blocks) | Verified | Adaptive-resolution `SM_Dusk_SaltFlatTerrain` (`28,800` tris, `~1.4 m` shoreline detail out to `±1.6 km`) + `M_DuskSaltFlat` darkened wet shoreline gradient |
| Shallow still water patches reflecting sky & world | Verified | Translucent Fresnel `M_DuskWater` + clipped planar mirror reflections (`M_DuskReflection`, 120 FPS, zero Lumen/SSR dependency) |
| Rounded low-poly matte boulders | Verified | 5 unique flat-faceted meshes (`SM_Dusk_Boulder_A..E`) in velvety matte pastel tones |
| Monumental distant rock slab | Verified | 3-part stepped cathedral `SM_Dusk_MonolithHero` + flanking twin mesas (`SM_Dusk_MonolithRidge`) |
| Explorer in matte all-black suit | Verified | Posed `Director14k` (`Director14k_Idle_Loop`, `1.75 m`) + mirrored water reflection |
| Drill-less Digger with one small glowing core | Verified | Sculpted `SM_Dusk_Digger_NoDrill` + `SM_Dusk_Digger_Core` (warm amber pool + reflection) |
| Matte finish across ground, rocks, and sky (zero ground glow) | Verified | `M_DuskMatte` (`roughness 0.85–0.95`, `specular 0.03–0.06`) |
| Low, wide HUD-free Photo Mode + 1080p & 4K shots | Verified | Interactive C++ Photo Mode (`ASpliceCameraManager` + `ASpliceGameHud` + `ASplicePlayerController`), tested via `Splice.PhotoMode`, plus `1920×1080` and `3840×2160` renders |

## Related Documents
- [Graphene Grotto × OpenAgents Overview](README.md)
- [Unreal Engine Plugin & "Salt Flat Dusk" Technical Spec](unreal-plugin-and-salt-flat-dusk-spec.md)
