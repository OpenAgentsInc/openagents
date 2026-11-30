# openagents.com on Coax Web (Legacy / Quarantined)

> **Status (Consolidation Epic `#72`):** `apps/openagents-web/` is quarantined to legacy Coax Web / WebGPU pages still actively used by **Everglade**, **Metaverse**, static Coax books, and `coax/web/api/`.
> - **Canonical OpenAgents ADE frontend (Web + Desktop + iOS):** [`web/`](../../web/README.md) (TypeScript / Effect v4 / `@effect/ui`, Apache 2.0). Do not add new OpenAgents chat, control-plane, or settings UI here.
> - **Private hosted marketing site:** moved from `apps/openagents-site/` into private `OpenAgentsInc/openagents.com/site/`.

The legacy pages below run on **Coax Web** (formerly Coax Native Web / Coaxial), Coax's
full-stack web framework alongside [Coax Native](../../coax/native.md). Worlds
use WebGPU and text surfaces can use the shared DOM backend. The web framework
is specified in [coax/web.md](../../coax/web.md) and
[coax/web/SKELETON.md](../../coax/web/SKELETON.md); the proposed signed OTA
delivery path is [Coax Native Updates](../../coax/native-updates.md).

The homepage at `/` is `newland.coax`: six featured projects, their signed task
claims and real Pylons on an interactive Grid. `/new-land` is an alias. Shared
Coax verifies public Nostr events and beacon digests; the page watches new
announcements and refreshes complete project histories without reloading.
Disconnected or incomplete reads preserve the previous verified view. Expired
capacity becomes unknown. Git trees are a real deployment snapshot, and worker
labels are project-authored claims. No simulated people are drawn.

`newland-network.coax` owns the live coordinator. `landing-browser.coax` and
`landing-fold.coax` compile separately into the same Wasm module. The C faces
bridge buffers and effects; the browser host supplies generic sockets, clock,
input and WebGPU. The [homepage notes](new-land/README.md) name the focused checks.
`font.coax` is Filament ([coax/font.md](../../coax/font.md)); HTML/Markdown twins
carry accessible text. Visible UI is drawn in Coax.

## Where a page's files live

A page is one line of `build.sh`: its entry (`NAME.coax`), its face
(`NAME-face.c`) and the units linked beside them.

- **A live page's entry and face sit flat in this folder.** `coax/web/wasm.sh`,
  the native builds (`metaverse/native/build.sh`) and the pass tools find them
  by name.
- **A live page's other files sit in a folder named for it**: `belt/`, `chat/`,
  `crew/`, `fairy/`, `myrealm/`, `nip/`, `oneshot/`, `orbitleague/`, `realm/`,
  `speedrunhud/`, `stair/`, `villa/`, `worldbuilder/`. Put a new part there.
- **The old set is under `old/`** (#13269): `old/v1/` is v1 Everglade and the
  5E pages on it, `old/experimental/` is Experimental and the 5E Lab,
  `labs/` is the lab pages and the engine fixtures. The default build
  makes none of them; `COAXIAL_PAGES=all` (a release) makes them all, and
  `coax/remote/check.sh module NAME` makes one. Three entries stay flat
  because a renderer carrier or a native build finds them by name:
  `everglade.coax`, `everglade5e.coax` and `waterlab.coax`, each with its face.
  [old/README.md](old/README.md) lists what only v1 loads.
- **Flat for now**: the homepage's and the project pages' files (`newland*`,
  `project*`), the Nostr Lab's (`nostr-lab*`), Anime Lab's (`animelab*`, which
  Splice Bots loads), and what many pages share (`ui.coax`, `kit.coax`, `face.c`,
  the `*-face.h` headers).
- **What a browser fetches does not move.** Shaders (`.wgsl`), pages and data
  keep their URLs.

The move was scripted. To carry files that landed flat afterwards, name them
in the script's tables and run it again; it moves only what still sits flat
and rewrites every `#load`, `#include` and path that names a moved file. The
script is attached to #13268.

`/metaverse` is the OpenAgents Metaverse playtest's way in (`verse.coax`, `verse-face.c`,
`verse.wgsl`, `data-page` 0): the landing, where PLAYTEST NOW opens the
Haunted House. Its panels are the Haunted House's wood-and-bronze plates, not
the HUD bar. The app's page 1, the galaxy, runs only on the native host;
`/verse/galaxy` and `/metaverse/galaxy` redirect to `/worlds`, where every world is listed.
The page's old address, `/verse`, and the project page's, `/projects/verse`, move for good to
`/metaverse` and `/projects/metaverse` (`coax/web/site-routes.coax` for the dev server,
`coax/web/api/lb.sh` for the deployed site).

```sh
coax/bin/coax test apps/openagents-web/newland.coax --steps 400000000
coax/web/tool.sh suites                              # every suite here, in metaverse/, coax/web/ and coax/lib/, each at its header's budget
coax/web/serve.sh apps/openagents-web                # http://127.0.0.1:8800/, hot reload
apps/openagents-web/build.sh                         # release build: all page modules
coax/remote/pages.sh origin/main                     # main's built pages from the shared store, built once per commit
```

To drive pages headless, take main's pages with `coax/remote/pages.sh` and
rebuild only the modules you changed (`remote.sh run -- coax/web/wasm.sh ...`)
instead of a full `build.sh` ([remote-builds.md](../../docs/metaverse/remote-builds.md#one-page-build-per-commit)).

A suite's header names how it runs: `coax test FILE --steps N` (and
`--library`) in its first lines. A suite whose checks need more than the
default 20,000,000 steps each says so there; nothing raises the budget for
every suite. Checks that call a separately compiled unit's `#foreign` (a
recorded verification boundary, such as project-capacity.coax) can't run at
compile time: their file says `--native-link UNIT` and exports
`native_check(i, run)`, and the runner links it with the unit and runs each
check natively (project-frames.coax). `coax/web/tool.sh suites` runs each that way, and a release runs
the ones it changed after it is live (releases/<time>/SUITES, a report).

`coax serve` rebuilds on save: a `.coax` or `.c` change swaps the engine
into the running page at the next frame and keeps its state (the animation
carries on); a `.wgsl` change swaps the shaders; an `.html`, `.js` or `.md`
change reloads the page. Build errors show in the page's corner with the
`.coax` location; the page keeps running the last good build.

`http://127.0.0.1:8800/?probe` reads one frame back from the GPU and prints
its middle to the console, for checking a render in a headless browser.
`&at=8` runs the clock 8 seconds first, and `&do=` runs input before the
frame (`m16;kab;t0.5` arms the terminal, types two keys, waits half a
second; see `host.js`).

A new `.coax` file is watched from the next `coax serve` start; until then,
save `newland.coax` to rebuild.

Needs upstream LLVM: `brew install llvm lld wasi-libc wasi-runtimes`.

## HUD component laboratory

The [HUD laboratory](demos/hud/README.md) is a standalone Coax component catalog
and four example scenes, extending the Grid's shared monochrome frame with
navigation, engineering, tactical and communications instruments. Its fixtures
are synthetic. Build it with
`coax/web/tool.sh apps/openagents-web/demos/hud/build.coax`; its focused dev
server runs on port 8815. The [visual study](../../docs/metaverse/2026-11-01-hud-library.md)
records the Expanse image analysis and the Metaverse Engine/Coax book boundaries.
The sixth tab adds [ARWES ports](../../docs/metaverse/2026-11-01-arwes-coax.md):
nine frame families, 31 easing curves, lifecycle/text animation, backgrounds,
pointer lighting, style/theme arithmetic and a silent cue model, with pinned
source hashes and the upstream MIT notice.

## NIP implementation guides

`/nip` indexes 22 NIPs with Coax library support, partial foundations or a
production-relay declaration. Each `/nip/NN` page names its exact scope and
remaining work. `/nip/01` keeps the five-case event-verification pipeline;
the other pages share `nip-guide.coax` and its separately compiled
`nip-guide-observe.coax`, which calls the existing libraries on public fixtures.
Relay-only examples inspect frozen NIP-11 metadata; they do not test relay
conformance. No guide takes keys or publishes events.

Edit `nip/catalog.json`, then run `python3 coax/web/nip-pages.py` to refresh
the Coax inventory and HTML/Markdown twins. The build checks their freshness.
Focused checks and scope are in the
[verification record](../../docs/verification/2026-10-30-nip-pages.md).
