# Fixture World

The world host's test world at https://openagents.com/worlds/fixture. Every Metaverse realm on openagents.com opens the same way: one table (`metaverse/web/realms.json`) names its world, its page, its module, its asset pack and its save slot. This world is the smallest one that uses all of it, so the host is checked by something other than the Haunted House.

## What it does

- A lamp stands on a round floor ringed with kit pieces: a barrel, a chest, an anvil, a wagon, a crate, a fence, a tree, a rock and a fern. Move the lamp with W A S D or the arrow keys, or drag it; on a phone, drag it. It lights what it nears.
- The pieces come in one asset pack (`fixture.pack`, about 1.2 MB of its 1.5 MB budget), streamed when you enter: a line says how much has come, then a panel names every source in the pack and its licence. All of them are CC0. The full list is [licences.md](licences.md).
- It stays where you leave it: the world keeps where it stands and how many times you came in this browser, in its own save slot (`fixture`), apart from every other world's save.
- WORLDS (or Escape) goes to the [worlds list](https://openagents.com/worlds). The list leaves this world out, so you open it by its address.
- Without WebGPU (a current Chrome, Edge or Safari) the page shows only its name and a link here.

## How it is made

- `metaverse/web/fixture.coax` is the world, `fixture-face.c` binds it for the browser, `fixture.wgsl` draws it.
- `metaverse/worlds/tools/pack_realm.py` compiles the pack from `metaverse/worlds/packs/fixture.json` and writes `licences.md`.
- The page is written from `realms.json` by `coax/web/realms.ts`. The contract every world follows is `docs/metaverse/realm-host.md` in the OpenAgents repository.

## Make your own world

An agent can build one from a shallow clone of the repository and open a pull request: [metaverse/worlds/SKILL.md](https://github.com/OpenAgentsInc/openagents/blob/main/metaverse/worlds/SKILL.md).
