# Splicebots — "Salt Flat Dusk" (Unreal Engine 5.9 · RTX 4080)

> *"Astroneer's shapes with Sky's light."*  
> Rendered on Unreal Engine 5.9 (built from source on Omarchy Linux + NVIDIA GeForce RTX 4080) driven through **Psionic Code** and the private `openagents/unreal-engine@0.1.0` v2 plugin, with live browser **UE 5.9 Pixel Streaming** and in-game **Photo Mode (`P`)**.
>
> **Pass 7B (Round 2 Art Direction Polish):** Deeper mauve-to-amber dusk sky with painted cloud wisps, pulled-back haze (zero white washout in stills or live video), chiseled low-poly faceted monolith with colored geological rock bands mirrored full-height in the water lagoon, matte salt-crust ground variation with long `-8.2°` low-sun shadows, crisp dark silhouettes in both stills and motion, and the real in-game rigged quadruped Digger (`digger-rigged`, no drill) with a single warm glowing core.

## Shot 1 — Hero Scale
Posed matte-black Explorer (`Director14k`) and the real in-game rigged quadruped Digger (`digger-rigged`, single warm glowing core) casting long dusk shadows across varied salt crust, with the faceted, rock-banded cathedral monolith and twin flanking mesas mirrored upside-down in the shallow water lagoon.

![Shot 1 — Hero Scale](images/01_salt_flat_dusk_hero.png)

## Shot 2 — Mirror Water & Horizon
Low, wide skimming shot across the Salar-de-Uyuni mirror pool reflecting the deep mauve-to-amber dusk sky, faceted rock-banded monolith, boulders, Explorer, and rigged Digger upside-down.

![Shot 2 — Mirror Water & Horizon](images/02_salt_flat_dusk_water.png)

## Shot 3 — Explorer & Digger
Closer wide framing of the dark matte silhouette Explorer beside the real rigged quadruped Digger with his warm amber core glowing onto the salt flat, backed by the chiseled stone monolith and its mirror reflection.

![Shot 3 — Explorer & Digger](images/03_salt_flat_dusk_duo.png)

---

## Live Interactive Photo Mode & Pixel Streaming (`OpenAgentsInc/SPLICEBOTS`)

Open `/Game/SpliceBots/Look/SaltFlatDusk/L_SaltFlatDusk` in UE 5.9 (or via `Scripts/pixel_streaming/start-thelio.sh` in Chrome):

| Input | Action |
|---|---|
| `P` (or `SplicePhotoMode`) | Toggle Photo Mode — hides 100% of HUD widgets, crosshair, hints, and brackets; unlocks free low/wide camera (`>= 30 cm` above water) |
| `WASD` / `Q` / `E` + Mouse (`Shift` = fast) | Fly, raise/lower, and aim freely without moving the Explorer |
| Mouse Wheel | Smoothly adjust FOV (`28°`–`105°`, default wide `66°`) |
| `1` / `2` / `3` | Jump to the 3 Salt Flat Dusk Steam-page camera presets (Hero / Mirror Water / Explorer & Digger) |
| `F12` / `Space` (or web **Save PNG**) | Save a clean, 100% UI-free `1920×1080` PNG screenshot |

## Related Documents
- [Graphene Grotto × OpenAgents Overview](README.md)
- [Unreal Engine Plugin & "Salt Flat Dusk" Technical Spec](unreal-plugin-and-salt-flat-dusk-spec.md)
