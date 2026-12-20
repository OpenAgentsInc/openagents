# Splicebots — "Salt Flat Dusk" (Unreal Engine 5.9 · RTX 4080)

> *"Astroneer's shapes with Sky's light."*  
> Captured headless via `UnrealEditor-Cmd` (`-AllowCommandletRendering -RenderOffscreen`) on Unreal Engine 5.9 (built from source on Omarchy Linux + NVIDIA GeForce RTX 4080) driven end-to-end through **Psionic Code** and the private `openagents/unreal-engine@0.1.0` v2 plugin.

## Shot 1 — Hero Scale
Tiny matte-black Explorer (`Director14k`) and drill-less Digger with a single warm glowing core light on the pale salt flat, shallow dusk-reflecting water, rounded matte low-poly boulders, and the monumental 165 m rock slab fading into cool grey haze.

![Shot 1 — Hero Scale](images/01_salt_flat_dusk_hero.png)

## Shot 2 — Mirror Water & Horizon
Low, wide framing skimming across the pale salt flat and shallow sky-reflecting water pools toward the distant cleaved monolith under pastel mauve-to-amber dusk light.

![Shot 2 — Mirror Water & Horizon](images/02_salt_flat_dusk_water.png)

## Shot 3 — Explorer & Digger
Closer wide shot showing the posed Explorer in a matte all-black suit beside the sculpted drill-less Digger companion casting a soft amber core pool on the salt crust.

![Shot 3 — Explorer & Digger](images/03_salt_flat_dusk_duo.png)

---

## Verification Against the Dec 20 World Look Brief

| Criterion | Status | Implementation |
|---|---|---|
| Dusk sky (pastel mauve → dusty amber horizon) | Verified | `M_DuskSkyDome` gradient + low dusk sun halo |
| Cool grey atmospheric haze fading distance | Verified | `ExponentialHeightFog` (`#C1BCCB` + `#F4BA8F` directional scatter, cutoff `9000 m`) |
| One low sun with soft shadows | Verified | `DuskSun` (`pitch -13.5°`, `light_source_angle 6.5°`) + pastel mauve hemisphere fill |
| Smooth pale salt flat ground (no blocks) | Verified | Sculpted 2.4 km `SM_Dusk_SaltFlatTerrain` (`18,432` tris) with carved organic shallow basins |
| Shallow still water patches reflecting sky | Verified | `M_DuskWater` (`ReflectionVectorWS` + Fresnel slate-to-amber sky mirror) |
| Rounded low-poly matte boulders | Verified | 5 unique flat-faceted meshes (`SM_Dusk_Boulder_A..E`) |
| One huge distant rock slab | Verified | 165 m cleaved `SM_Dusk_MonolithHero` + 80 m flanking ridge |
| Explorer in matte all-black suit | Verified | Posed `Director14k` (`Director14k_Idle_Loop`, `1.75 m`) |
| Drill-less Digger with one small glowing core | Verified | Sculpted `SM_Dusk_Digger_NoDrill` + `SM_Dusk_Digger_Core` (warm amber pool) |
| Matte finish across ground, rocks, and sky (zero ground glow) | Verified | `M_DuskMatte` (`roughness 0.88–0.95`, `specular 0.03–0.06`) |
| Low, wide HUD-free Photo Mode framing | Verified | 3 dead-level `1920×1080` renders (`~12.8s` total on RTX 4080) |

## Related Documents
- [Graphene Grotto × OpenAgents Overview](README.md)
- [Unreal Engine Plugin & "Salt Flat Dusk" Technical Spec](unreal-plugin-and-salt-flat-dusk-spec.md)
