# Coax Web

Naming decision, 2026-11-26: **Coax Web** is Coax's full-stack web framework
(browser Wasm/WebGPU/DOM target plus the C/Coax HTTP API, queues, migrations,
and deploy pipeline), sitting beside [Coax Native](native.md) (macOS, iOS, and
Linux desktop) and sharing Coax and `components/`. **Coax Native Web**
(2026-11-13) and **Coaxial** (2026-10-28) are former public names, retained
below in historical decisions and technical compatibility spellings.
Existing `coax/web/` paths, `coaxial_*` Wasm ABI exports, `/coaxial/live`,
`/coaxial/code`, and published contracts/GCP resource names keep their identity;
this is not a wire or ABI rename. See [coax/web/SKELETON.md](web/SKELETON.md)
for the canonical Coax Web app skeleton and
[docs/audits/2026-11-26-laravel-to-coax-web-audit.md](../docs/audits/2026-11-26-laravel-to-coax-web-audit.md)
for the architecture audit.

[Coax Native Updates](native-updates.md) defines the proposed signed delivery
path for compatible Coax-generated Wasm code, assets and embedded web
experiences. Ordinary web releases remain available through the existing
deployment process. Verified offline packages, runtime compatibility and
native-shell recovery require separate implementation and evidence.
Browser HTTPS delivery does not establish an embedded native trust root,
and an iOS web view does not remove distribution eligibility requirements.
The cumulative app/site book migration is tracked in
[#13512](https://github.com/OpenAgentsInc/openagents/issues/13512).

Status: **the first slice runs (2026-10-28): the openagents.com splash on a
Coax engine in WebGPU, with `coax serve` hot reload. The rest is a proposal.**
Owner decisions are recorded under [Decisions](#decisions-2026-10-28).

This document specifies how openagents.com moves onto Coax and the OpenAgents Metaverse: the
site takes over a full-window GPU canvas, shows the Grid and the rest of
the Metaverse in the browser, loads fast, and is developed with edit-to-screen
times measured in milliseconds rather than seconds. It sits beside the
[implementation roadmap](ROADMAP.md): the framework is the real consumer for
the roadmap's wasm32 feasibility test (R1), its GPU and browser proof (R9–R10)
and its reload work (R26–R27). It does not reorder the roadmap. R0, the measured
native kernel, is separate work.

## Decisions (2026-10-28)

- **Name:** Coaxial; commands `coax serve` and `coax deploy`.
- **WebGPU only**, with a text fallback for browsers without it.
- **Upstream LLVM** installed (clang and lld 23.1.4, wasi-libc, wasi-runtimes,
  from Homebrew).
- **What openagents.com needs at the switch:** the landing page, and docs
  and blog posts written in Markdown that search engines read as text and
  people see drawn on the GPU. Nothing else: no chat, sign-in, API pages or
  payments in this site for now.
- **Voice in the browser:** after the first switch.
- **First priority:** a Coaxial version of today's "Coming soon" splash.

### Decision (2026-11-11): text surfaces use the browser

On the web, a text surface is drawn by the browser and a world is drawn by
the GPU. `/chat` is rebuilt on a DOM backend (`components/backend/dom.coax`,
not built yet) under the same Coax components the GPU backend draws. State,
rules and every decision stay in Coax; the host gains one applier with no
logic; there is still no npm, bundler or JavaScript framework. This narrows
"the GPU owns the screen" and the "DOM component system" non-goal below to
worlds, labs and the splash. Reasons and design:
[the chat audit, section 10](../docs/audits/2026-11-11-chat-zero-base-audit.md#decision-the-web-chat-is-drawn-by-the-browser).

### Rendering assessment (2026-11-14): DOM with GPU components

The owner wants shared animated components in ordinary HTML pages and several
inline world views. Keep the browser text/form decision above. Extend the
Coax tree/DOM applier with explicit GPU-island mounts, as specified in
[components/rendering.md](../components/rendering.md#dom-pages-with-gpu-components).
This is proposed work; the current DOM backend does not already mount them.

DOM reserves each island's outer box; the shared Coax component renderer owns
its interior. Compatible trusted islands can share a WebGPU device, atlases,
pipelines and scheduling. A canvas is not required for each button, nor is a
whole HTML page forced under one fixed GPU overlay. Resize, DPR, clipping,
scroll/zoom, focus, accessibility and destruction belong to the contract.
Without WebGPU, DOM text remains usable and islands declare alternatives.

Trusted scene views can render into owned textures or canvas mounts. Realms
running someone else's code retain the separate-site sandbox and typed
messages in [realm-origin.md](../docs/metaverse/realm-origin.md); no raw GPU
texture or account credential bridge across frames is implied. A popup in
one GPU island cannot capture arbitrary DOM or another origin for its blur.
See the [Arcade animation catalog](../docs/arcade/06-rendering-and-animation.md)
for the first completeness cases; ordinary DOM text is not migrated to GPU
merely to make those cases available.

## Built so far

For cold-load measurements, run `coax/web/serve.sh metaverse/web --static
--listen 127.0.0.1:9364 --throttle-mbps 50 --latency-ms 30`, then
`coax/web/tool.sh first-image http://127.0.0.1:9364/worlds/everglade` from the
repository root. Each invocation uses a fresh, muted, headless Chrome profile,
disables the HTTP cache and bypasses service workers. The JSON reports the first
completed admitted world frame, encoded transfer bytes and body bytes received
before it (including in-flight downloads), and network quiet after 500 ms with
no outstanding HTTP asset requests. API traffic, beacons, event streams and
local blob/data workers do not hold asset quiet open; their observed HTTP bytes
still contribute to transfer totals. A timeout or trace-capacity overflow fails.

The server accepts a single `Range: bytes=a-b`, `bytes=a-` or `bytes=-n` on
static GETs. It streams bounded buffers, emits `206`, `Content-Range` and
`Accept-Ranges: bytes`, and emits `416` with `bytes */SIZE` for unsatisfiable
ranges. Malformed/multiple ranges, repeated Range fields and If-Range fall back
to the full `200` response; this server does not emit validators.
`http-range.coax` owns the checked selection and overflow rules.

`--throttle-mbps` is decimal Mbit/s **per HTTP connection**, including response
headers; it does not simulate a shared last-mile link. `0` disables rate limiting;
positive rates start at 0.001 Mbit/s. `--latency-ms` delays the first response byte
after the complete request arrives, rather than simulating packet RTT or jitter.
Writes use at most 4 KiB bursts. Shaped HTTP responses run in child processes so
downloads and API forwarding proceed concurrently. Upgraded WebSockets are not
shaped. Omit both options for ordinary development.

The initial three-realm baseline and independent HTTP/GPU-frame receipts are in
[`docs/verification/network-first-image-13000.md`](../docs/verification/network-first-image-13000.md).

| Piece | Where | State |
| --- | --- | --- |
| The splash | `metaverse/web/splash.coax` (layout, stroke font, write-on animation, nebula clock; 5 checks), `face.c` (its Wasm exports), `splash.wgsl` (temporary hand-written WGSL; the nebula is the old page's), `index.html`, `index.md` | Runs in Chrome; a frame read back shows the strokes over the nebula |
| The browser host | `coax/web/host.js`: WebGPU, the frame clock, state in one `WebAssembly.Memory`, code and shader swaps, the dev error note, the `?probe` frame readback | Works for apps with one uniform block and one vertex stream |
| Coax → Wasm | `coax/web/wasm.sh`: `coax c` → clang wasm32-wasip1 → wasm-ld; dev (`-O1`, parallel) and release (`-O2`) | The splash is 24 KB (release) |
| Dev server | `coax/web/serve.c` + `serve.sh` (`coax serve`): static files, a watcher, rebuilds, `/coaxial/live` | Measured: an engine rebuild in 118–135 ms, shader and page messages, compiler errors with the `.coax` location |
| Realm host | `metaverse/web/realms.json` (every galaxy world and realm page), `coax/web/realms.ts` (writes `realms.coax` and `realms/<slug>/index.html`), host.js `data-realm`/`data-slot` (a save slot per realm), `fixture.coax` (the smallest realm), `pack:URL` assets (a realm's asset pack, `metaverse/worlds/tools/pack_realm.py`) | The contract a realm follows: [docs/metaverse/realm-host.md](../docs/metaverse/realm-host.md) |
| Staging deploy | `coax/web/deploy.sh APP SERVICE` (`coax deploy`, for now): release build, content-named wasm/shader/host files, a direct parallel upload of only what changed to the app's bucket (`upload.py`). `cdn.sh` (one time) puts Cloud CDN and a load balancer in front of the bucket; `deploy.sh --server` builds the static server image once for the Cloud Run fallback, which mounts the same bucket | A deploy takes about 1.2 s (0.4 s build, 0.8 s upload); staging.openagents.com |

Not built: `coax wgsl` (shaders are hand-written WGSL for now), the
production switch of openagents.com itself,
the Filament font (`font.md`), Markdown docs and blog drawn on the GPU,
compression and content-hashed URLs, and a `coax serve` subcommand inside the
compiler itself (today it's `coax/web/serve.sh`).

## Goals

1. **The Grid in the browser, fast.** A first visitor sees the live Grid
   (ground, lights, the terminal, other people) in under a second on a good
   connection and in under three on a typical phone, with the character and
   heavier assets streaming in after.
2. **One engine.** The browser runs the same Coax code the iOS app runs
   (`metaverse/*.coax`): scene, Grid, player, camera, cast, HUD, voice. The
   browser host does platform effects only, like Swift does on the phone.
3. **Fast iteration.** Saving a `.coax`, shader or data file updates the
   running page without losing your place in the world. Targets below.
4. **The GPU owns the screen.** The site renders through WebGPU into one
   canvas: world and HUD, in Coax. HTML is used only where the browser does
   something a canvas can't (see [HTML](#html-only-where-it-earns-its-place)).
5. **Deploys to Google Cloud** cheaply, inside the $1,500-a-month cap, with
   openagents.com always on.
6. **Agents and crawlers still read the site.** Today openagents.com serves
   `index.md`, `llms.txt`, an API catalog and OpenAPI. Those stay, served
   as text, without a GPU.

Not goals: a general-purpose web framework for other people's sites, a DOM
component system, server-side rendering of the canvas, or support for
browsers without WebGPU beyond a text fallback (open question 5).

## Where things stand

Facts this proposal starts from, checked 2026-10-28:

- **openagents.com today** is the Cloud Run service `coder` running the
  image `openagents-web`, built from sources that the reset (`0b401561a0`)
  removed from the tree. Its homepage text says the Grid runs in the
  browser. Nothing in the current tree builds or deploys it.
- **Coax** emits C11 (`coax c`, `coax lib`) and a restricted f32/bool Metal
  library (`coax metal`). It has no wasm32 target, no WGSL emitter, no
  globals and no heap. State lives in caller-allocated storage passed as
  views, the pattern `metaverse/worlds/platform/voice.h` uses (`oa_voice_size()`,
  caller allocates, zeroed).
- **Compile speed today, this Mac:** `coax c` on `grid.coax` (895 lines),
  `player.coax` and `cast.coax` takes about 10 ms each; `home.coax` takes
  190 ms because it imports protobuf descriptors. Clang compiles the Grid's
  generated C at `-O2` in 90 ms.
- **Toolchain:** Apple clang 21 has no wasm32 target, so the browser build
  uses upstream LLVM 23.1.4 (clang, wasm-ld) with wasi-libc, installed from
  Homebrew on 2026-10-28.
- **Precedent:** before the reset, the OpenAgents Metaverse Engine (`git show 0b401561a0^:apps/aethyr/`)
  rendered a town through WebGPU from a worker with C/Wasm kernels. Its
  measured record
  (`docs/aethyr/engine/research/c-medieval-town-results-2026-10-23.md` in
  history) shows a changed C movement module rebuilt and linked to Wasm in a
  57 ms median (Clang 23, `-O3`), modules of 5.8 KB (2.6 KB gzipped), and
  live module replacement that copies current state in one JavaScript turn
  and refuses an incompatible candidate. Same idea, now with Coax in front.
- **The playtest** (`playtest.openagents.com`, Cloud Run `aethyr-demo`) is a
  separate live service. This proposal doesn't touch it.
- **Assets:** the character cast (`Cast.bin`) is 2.4 MB uncompressed.

## Architecture

```
            dev: coax serve (Mac)                    prod: Cloud Run + CDN
            watches .coax / .wgsl / data              same server binary
                   │ WebSocket: rebuilt modules             │ HTTPS
                   ▼                                        ▼
 ┌──────────────────────────── browser tab ────────────────────────────┐
 │ host.js (hand-written, no bundler): WebGPU, input, fetch, sockets,  │
 │ audio worklet, IME text field, accessibility mirror                 │
 │   │ owns one WebAssembly.Memory (the state arena) + GPU resources   │
 │   ▼                                                                 │
 │ engine.wasm  = metaverse/*.coax → C11 → clang wasm32                 │
 │   grid, player, camera, cast, hud, voice … (stateless code)         │
 │ shaders.wgsl = Coax shader subset → WGSL (coax wgsl, not yet built) │
 └─────────────────────────────────────────────────────────────────────┘
                   │ WebSocket, protobuf frames (proto/)
                   ▼
   site server (C host + Coax logic): pages as text, API, Grid presence,
   voice relay (metaverse/worlds/voice-host pattern)
```

### Client

- **Engine code** is the existing Metaverse Coax, compiled to C11 by
  `coax lib`, then to wasm32 by clang with `-ffreestanding`, no libc beyond
  what the generated C needs, no fast math and no floating-point contraction.
  The browser and iOS builds compile the same Coax sources; only the host
  differs.
- **The host** is plain JavaScript, hand-written, a few hundred lines, no
  npm, no bundler, no framework. It is the browser's Swift: it creates the
  WebGPU device and canvas, owns GPU buffers and pipelines, feeds input and
  time to the engine, uploads what the engine lays out, and runs sockets and
  audio. Logic does not go here (the repository's Coax-first rule).
- **State lives in host memory.** Coax has no globals, so engine modules are
  stateless code over storage the host allocates, as on iOS. The host owns
  one `WebAssembly.Memory`; each subsystem's state is a fixed region in it,
  sized by the module's exported `*_size()` and fingerprinted by its layout
  (`coax layout`). This is what makes code reload cheap (see below).
- **Shaders** come from Coax. The Metal path already emits scalar shader math
  from `light.coax`; the browser needs the matching WGSL lowering the spec
  plans in §15 (`coax wgsl`). Until it exists, hand-written WGSL ports of
  `Stages.metal` keep the slice moving, marked as temporary.
- **Workers:** the engine runs on the main thread first (simplest, and the
  Grid is small). Moving it to a worker with `OffscreenCanvas` is a measured
  later step, not a starting assumption. Shared memory across workers needs
  cross-origin isolation headers (COOP/COEP), which the server sets from day
  one so the option stays open.

### Server

- **One binary**, the `metaverse/worlds/voice-host` pattern: a C host for sockets,
  TLS-terminating proxy in front, and Coax for every decision (routing,
  admission, rate limits, protocol handling). It serves:
  - the app shell (`/`): a tiny HTML page, `host.js`, `engine.wasm`, WGSL and
    asset manifests, all content-hashed and immutable;
  - text for agents and crawlers: `index.md`, `llms.txt`, the API catalog,
    OpenAPI and docs, the same URLs as today;
  - the API and live sockets: Grid presence, chat, voice (the voice host
    merges in or sits beside it).
- **Protocol:** the browser speaks the same protobuf frames the phone does
  (`proto/`), one message per WebSocket binary frame, decoded in Coax with
  `#import_proto`. No JSON on the hot path.
- **Data:** none on day one beyond what existing services hold. Storage
  choices wait for a consumer (open question 8).

### Deploy on Google Cloud

| Piece | Where | Rough monthly cost |
| --- | --- | --- |
| Site server | Cloud Run, min 1 instance, 1 vCPU (openagents.com stays always on) | about $50–100 |
| Immutable assets (wasm, WGSL, cast, textures) | Cloud Storage bucket behind Cloud CDN | a few dollars plus egress (about $0.02–0.08 per GB) |
| HTTPS load balancer | the one openagents.com already needs | about $18 per forwarding rule |

The container is the static server binary on a distroless base, a few MB,
so cold starts are short. Deploys are a local script (no GitHub Actions):
build, run the checks, push the image and assets, shift traffic, keep the
previous revision tagged for instant rollback. Content-hashed asset URLs
mean a deploy never breaks a tab that is already open.

## Fast iteration

Development runs `coax serve` on the Mac: the site server in dev mode plus a
watcher. It rebuilds only what changed and pushes it to every open tab over
a WebSocket. Four tiers, fastest first:

Builds run in a child with a nonblocking output pipe, including the first
build. HTTP and the live channel keep serving existing files while it runs;
only successful completion publishes a `wasm` notification. Failed builds send
the bounded compiler log instead. Generated watched files are rebaselined
before completion notifications so they do not trigger a build loop. Server
sockets and the build pipe are close-on-exec; a builder cannot retain the
listening port or accepted clients after the server stops. The physical
regression is `coax/web/tool.sh serve-build-check` after building `serve.sh`.

The watcher follows what the build read, not a fixed folder list (#13410). In
dev mode each build step writes a dependency list next to its output,
`APP/build/.live/NAME.deps` (`coax-live-1`: `kind wasm|wgsl`, `out`, `cmd`
and one `src` line per file). `wasm.sh` takes the sources from `coax deps`
of each unit and library plus `clang -M` of the face; `wgsl-module.coax`
takes them from `coax deps` of the shader. A save to a listed source, inside
the app or in a shared folder such as `metaverse/engine/` or `components/`,
reruns only that step's `cmd`; serve tells `wasm` as soon as the module is
written, and the next edit does not wait for the rest of the step (drive
files, the new list). A source no list names (a new app file, a
rules change) runs the whole build. The app folder is watched at every depth
for pages, and a `.wgsl` the whole build rewrites is told as `wgsl`. There is
no cap on the number of watched files.

Packs and textures are swapped by content. An open tab sends `watch URL...`
for the packs and textures it loaded; when one changes on disk, serve hashes
it (SHA-256) and sends `{"kind":"asset","url","hash"}` only when the bytes
changed. `host.js` fetches it again as `URL?live=HASH` and swaps it in.

The old copy stays until the new one is accepted (#13441). A swap keeps the
rows' fields and the pack's reader group, loads the new bytes, and only then
lets the old copy go. When the page refuses the new pack or texture (the
fetch fails, the pack is cut short, the realm's Coax won't admit its digest,
an image won't decode), `host.js` puts every field back, hands the old copy
to the page again, and shows the reason on the dev overlay: `NAME not
swapped: REASON`, then `the copy from before stays`. The refusal counts in
`coaxial.liveSwaps.failed`, and `coaxial.liveRefused` holds its URL, hash and
reason. Saving a good file after that swaps as usual.

A file that was not there is seen within about a second, with no build
between: a new page reloads the tabs, a new `.wgsl` is told as `wgsl`, and a
new source in the app runs the build. A new source in a shared folder that
nothing reads yet starts nothing, unless a module's last build failed: then
those modules build again, because the file may be what they were missing.

A source saved while a whole build runs is not lost. `wasm.sh` stamps when
each module began to read its sources (`.live/NAME.started`). After the
whole build, a listed source saved later than that is built again, by its
module alone. A page file saved during the build reloads the tabs.

The editor's Code pane saves a realm's source through the dev server
(`POST /coaxial/code`, `realm.code.v1`, #13421;
[the shape](../docs/protocol/realm-code-v1.md)). The save is a write to a
watched source, so the same watch builds it and the same messages swap it
in. Check: `coax/web/tool.sh code-route-check`.

The editor's Assets pane imports a dropped file through the dev server too
(`/api/worlds/ID/assets`, `world.assets.v1`, #13420;
[the shape](../docs/protocol/world-assets-v1.md)). The world's asset tool
packs it, the pack is kept by content hash under `build/.worlds/`, and every
tab is told the pack's new hash as an `asset` message, so each fetches it
again and swaps it in.

Dev builds split the generated C into 16 parts with an object cache per
part, so a one-file edit recompiles one part. Checks:
`coax/web/tool.sh serve-live-check` (12 cases against a fixture app, 301
sources) and `coax/web/tool.sh live-reload-bench URL KIND FILE OLD NEW...`,
which times a saved edit until the page has swapped it in and drawn a frame
(headless Chrome).

| Change | What happens | Target, save to new frame |
| --- | --- | --- |
| Data (world layout, HUD layout, `home.textproto`, tuning) | Re-encoded, pushed, the engine re-admits it through the same checks as at load | under 50 ms |
| Shader (`.wgsl` or Coax shader subset) | Re-emitted, `createShaderModule`, pipeline swapped at the next frame | under 100 ms |
| Engine logic (`.coax`) | `coax lib` → clang wasm32 → pushed; the host instantiates it against the same memory and swaps at a frame boundary | under 300 ms |
| Layout change (a state struct changed) | Same as logic, then the host carries the state into the new layout field by field, by name (`coax/web/state-keep.js`; a development module carries its state's field table). A new field starts from its default, and the dev note names the new and dropped fields | under 500 ms, state kept |

The budgets come from measurements, not hope: about 10 ms for `coax c`, about
90 ms for clang on the Grid, the Metaverse Engine 57 ms leaf rebuild, plus
transfer and `WebAssembly.instantiate` on localhost. They are targets to
verify in phase W1, not claims.

**How a code swap works.** Because every byte of state is in the host's
memory, swapping code means:

1. Compile the candidate module while the old one keeps running.
2. Compare its state's field table with the running module's (a release
   module has none; its layout fingerprint is compared instead).
3. At a frame boundary, in one JavaScript turn, point the host's calls at
   the new exports. Nothing to copy for matching layouts. For a changed
   layout, the state starts from its defaults and takes every field both
   layouts name ([the Metaverse Engine book, chapter
   82](../books/metaverse-engine/ch082-change-code-while-it-runs.md) has the
   rules).
4. A failed compile, a failed check or a trap in the first frame keeps the
   old module running and shows the error in the HUD with the original
   `.coax` location. A newer request always beats an older one.

Two Wasm details shape this:

- clang places a module's constant data in the same linear memory as the
  state. The build reserves a fixed low region for module data and a fixed
  state base above it (`--global-base`, a fixed initial memory and a stack
  size), so a new module's data segments never overwrite live state. To
  verify in W1.
- Wasm can't free a module's code. The host drops references and lets the
  browser collect it; long sessions are part of the W1 test.

Swapping code at a frame boundary is roadmap R26–R27's transactional reload on
the browser, done early for development only. Production never loads code
except at page load.

**The CPU-side loop also runs natively.** The same Coax builds for the Mac,
so engine tests (`coax test`, `coax mutate`, the sanitizer harnesses) run
without a browser in milliseconds, as they do now. The browser is for
seeing it, not for testing logic.

## Loading fast

- **Order:** HTML shell (one round trip) → `host.js` and `engine.wasm`
  (streaming compile, `WebAssembly.instantiateStreaming`) → the ground and
  lights (no assets needed) → first frame → cast, then textures, in priority
  order, while you can already look around.
- **Budgets to hold, compressed:** shell + host under 30 KB, engine under
  300 KB, the first-frame set under 500 KB in total. The cast (2.4 MB raw)
  loads after the first frame, compressed, and is the first candidate for
  a smaller packed form.
- **Caching:** content-hashed, immutable URLs; Brotli precompressed at
  build time; a returning visitor's first frame needs only the HTML.
- **Measured, not assumed:** the server records time to first frame and
  bytes fetched per visit (no personal data) so the budgets are checked on
  real devices.

## HTML only where it earns its place

The page is one canvas. HTML elements appear only where a canvas can't do
the job:

- **Text input.** Typing (chat, the terminal, names) needs the browser's
  IME, autocorrect and password managers. A real `<input>`, positioned over
  the HUD field and styled to disappear, takes the keystrokes; Coax draws
  the field.
- **Accessibility.** Screen readers can't see a canvas. The HUD publishes a
  small tree (buttons, labels, live captions) that the host mirrors as
  hidden DOM with roles, as the iOS app does with accessibility identifiers.
- **Links and copying** (sharing a world, copying an address) and the text
  routes for agents and crawlers.

Everything else, including menus, panels, the hotbar and captions, is drawn
by Coax in the HUD.

## The Metaverse feature path in the browser

What the browser needs, in the order the Grid uses it:

| Piece | Today (iOS) | Browser |
| --- | --- | --- |
| Scene, HUD, admission | `home.coax`, `hud.coax` | Same Coax; host uploads to WebGPU |
| Ground, view, touch controls | `grid.coax` | Same; keyboard, mouse and touch input from host.js |
| Walking, collision, third-person camera | `player.coax`, `camera.coax` | Same |
| Character and robots | `cast.coax` + `Cast.bin` | Same; skinning shader in WGSL |
| Shader math | `light.coax` → Metal, `Stages.metal` | WGSL (temporary hand port, then `coax wgsl`) |
| Voice | `voice*.coax` + Swift capture | Same Coax; `getUserMedia` + AudioWorklet in the host, same voice host |
| Wallet | `wallet.coax` + Breez Spark | Later; key storage in a browser is its own design |
| Haunted House | `haunt*.coax` | Later, after the Grid |

Voice is a good early proof that the model holds: the 20 ms frame engine,
its jitter buffer and frame decisions run unchanged, and the browser joins
the same voice host the phone uses.

## Releasing

One command ships openagents.com, and it always goes through staging:

```sh
coax/web/release.sh                  # origin/main-green → staging → production
coax/web/release.sh --ref COMMIT     # a specific commit
coax/web/release.sh --staging-only   # stop after staging's checks
coax/web/rollback.sh [<time>]        # list kept releases, or put one back
```

**One rule stops a release:** a check that fails on staging and passes on production, confirmed by a retry. Nothing else does (owner, 2026-11-02).

1. **Lock.** One release at a time across every machine and agent: `gs://openagentsgemini-openagents-web/release.lock`, created only if absent (`coax/web/release-lib.sh`). It names its holder. A waiting release ships `origin/main-green` as it is when it gets the lock (`origin/main` when the remote has no `main-green`; see [docs/metaverse/green-main-pipeline.md](../docs/metaverse/green-main-pipeline.md)), or exits when production already has it. A lock whose process is gone on its host, or older than 90 minutes, is taken over. `pin.sh` takes the same lock.
2. **Build once, from committed code.** A clean worktree of the commit. The compiler matches the tree's compiler inputs (`coax/provenance.sh`); checked builds are cached in `~/.cache/coax-release-fast/<fingerprint>/`, and a missing one is bootstrapped once without mutation gates.
3. **Reports, never a stop:** the release metadata check (`scripts/coax-release.sh --check`), `tools-check` and `check-visuals`. A failure is printed and kept under `releases/<time>/`.
4. **Staging.** `deploy.sh` uploads to the staging bucket. Meanwhile the two checks run on production to record what it fails today: `smoke.sh` (the page, every file it names, the hidden text, HTTP to HTTPS, the 404) and `goldens.ts --starts` (every page answers, its engine starts, no errors). Then both run on staging. A failure production also has never stops the release; a new one, page by page, does.
5. **Promote the same bytes.** Production's pages are kept under `releases/<time>/`, staging's files are copied first and its pages last. What people publish (projects, made worlds) is never overwritten from staging, and the pinned demos must not change.
6. **Production.** The same two checks against the same baseline. A new failure puts the previous pages back on its own (`rollback.sh`). A release that passes writes `releases/<time>/PASSED`.
7. **After the release**, in the background (`after-release.sh`): the golden walk, Everglade's 60 FPS, the live homepage, the maker journey, every world's frame rate, the changed Coax suites and the review report. Reports only, written to `releases/<time>/`.

Golden screenshots: approve a visual change with `bun coax/web/goldens.ts https://staging.openagents.com --update` after `release.sh --staging-only`, and commit `coax/web/goldens/`. The style check runs by hand: `bun coax/web/style-check.ts https://staging.openagents.com`.

**Agents:** run `release.sh` and let it finish. Never kill another agent's release, delete the lock it holds, or change a release script to get your own change out; fix your change instead.

**Routing.** One global load balancer (`coaxial-openagents-web-staging`, IP 136.69.24.60) serves both hosts:
- staging.openagents.com goes to the staging bucket;
- openagents.com sends `/`, `/favicon.svg`, `/build/*`, `/coaxial/*`, `/realms/*`, `/projects` and `/projects/*` to the production bucket, answers the old `/project/*` with a 301 to `/projects/*` and the old `/realm` and `/realm/*` with a 301 to `/realms/*` (path and query kept; a hash such as `#commons` is the browser's and survives the move; both hosts), answers the old `/verse` and `/verse/*` with a 301 to `/metaverse` and `/metaverse/*` and the old `/projects/verse` and `/projects/verse/*` with a 301 to `/projects/metaverse` and `/projects/metaverse/*` (path and query kept, both hosts; `/projects/metaverse` is the bucket's `projects/verse/`, because the project's slug stays `verse`; rules in `coax/web/api/lb.sh`, the same rules for the dev server in `coax/web/site-routes.coax`, checked by `coax/web/tool.sh site-routes-check` and `smoke.sh`), and sends everything else to the Cloud Run `coder` service until it is retired ([deprecation plan](../docs/2026-10-28-coder-service-deprecation.md)).

Moving a route off `coder` is one path rule. DNS for openagents.com is a single A record at Cloudflare. The records it replaced (Cloud Run's four A and four AAAA) are kept in `~/work/.secrets/openagents-com-dns-before-coaxial.json`.

## Phases

Each phase ends with something running and measured. Phase numbers are this
document's; the roadmap milestones they feed are named.

- **W0. Toolchain and a triangle.** Upstream LLVM (clang + lld) pinned on
  this Mac; one Coax function compiled to wasm32 and called from host.js;
  WebGPU clears and draws. Feeds roadmap R1's wasm32 feasibility test
  (types, layout, a host import, memory, a source location).
- **W1. Dev loop.** `coax serve`, the four reload tiers, the module data /
  state split, and errors shown with `.coax` locations. Exit: the targets
  above measured on this Mac.
- **W2. The Grid.** `grid.coax`, `player.coax`, `camera.coax` and the
  ground and light shaders in WebGPU; walking with keyboard, mouse and touch.
  Exit: time to first frame and frame time measured on a Mac and a phone.
- **W3. Cast and HUD.** Character and robots, the hotbar, captions, the
  text input and accessibility mirror.
- **W4. The site server.** The C host + Coax server serving the shell, the
  text routes (parity with today's `index.md`, `llms.txt`, API catalog,
  OpenAPI), presence and voice. Deployed to a preview address next to the
  live site.
- **W5. Switch openagents.com.** After parity on the routes that matter
  (open question 7), point openagents.com at it with the old revision kept
  for rollback.
- **W6. More the Metaverse.** Voice in the browser, then the Haunted House, the
  wallet and the rest, each as its own slice.

Roadmap R10's full gate (the same pinned workload on native Metal and in a
browser, with output comparisons) is met by W2–W3 plus the comparisons R10
asks for. This framework doesn't claim it earlier.

## Naming

The engine is the Metaverse and the language is Coax. The framework is the part
that puts the Metaverse on the web and runs the site around it. A separate name
is worth having only if it's a thing people build with (the site, and later
other people's worlds). If not, call it "the Metaverse for the web" and skip the
name.

The name is **Coaxial** (owner's direction, 2026-10-28): the cable's full
name, Coax carried all the way to the screen and the server. The commands
are Coax subcommands, not a second tool: `coax serve` (dev server and
reload) and `coax deploy`.

Considered and set aside:

| Name | Why not |
| --- | --- |
| Coaxium | The starship fuel in Star Wars (a Lucasfilm term); reads as a reference and risks a trademark problem on a public product |
| Triax | Triaxial cable is coax with one more shield, which fits, but it's less obvious |
| Braid, Feedline, Ferrule, Splice, Jack | Cable parts; less direct than the cable itself |

## Open questions

Decisions for the owner. Each has a recommendation.

1. **Name.** Decided: Coaxial, with `coax serve` and `coax deploy`.
2. **WebGPU only?** Decided: yes, with a text fallback.
3. **Install upstream LLVM?** Decided: yes; installed.
4. **Plain JavaScript for the host**, hand-written, no npm, no TypeScript,
   no bundler? Keeps the toolchain to Coax + clang and keeps the host honest
   about doing effects only. TypeScript would add a compiler and type
   checking for a few hundred lines. *Recommend plain JavaScript.*
5. **What a visitor without WebGPU sees:** the text site (chat still works,
   with HTML forms), or only a notice? *Recommend the text site.*
6. **Chat in the canvas or HTML?** Today chat is a page (`/chat`). In the
   canvas it's drawn by Coax with an overlaid input; in HTML it's a separate
   page that isn't the Grid. *Recommend the canvas, with the text version
   kept for agents and no-WebGPU visitors.*
7. **What must keep working at the switch (W5).** Which of today's routes
   and features are required: `/chat`, Coder sign-in, the API and pricing,
   docs, blog, the agent catalog, payments? This decides how big W4 is.
   Decided: the landing page plus Markdown docs and blog, drawn on the GPU
   and readable as text.
8. **Server data.** The new server needs accounts, sessions and chat
   history only when those features move over. Keep them on today's
   services and call them from the new server until then? *Recommend yes.*
9. **Preview address.** A second hostname (for example `next.openagents.com`)
   during W4 costs about $18 a month for its forwarding rule, or it can share
   the existing load balancer with a path or host rule at no extra cost.
   *Recommend sharing the existing load balancer.*
10. **Voice in the browser:** decided: after the first switch.

## What I need from you

- Nothing blocking. Questions 4, 5, 6, 8 and 9 use their recommendations
  unless you say otherwise.
