# OpenAgents

OpenAgents builds open agents that people can own, inspect, improve and
earn from, on open protocols and Bitcoin.

## Desktop & Mobile Apps

Cross-platform **macOS, Linux, Windows, iOS, and Android** apps built on one root Effect/TS pnpm workspace (`packages/@openagentsinc/*` + `apps/`):

- **Desktop (`apps/desktop/`):** Electron + `@openagentsinc/ui` (`@effect/ui`) + embedded `@openagentsinc/agent` (`@opencode/sdk/effect`) coding agent ([`apps/desktop/README.md`](apps/desktop/README.md)) · [Download for Mac at openagents.com](https://openagents.com/)
- **iOS (`apps/ios/`):** Thin SwiftUI + `apps/web/` WKWebView client · [Join the TestFlight](https://testflight.apple.com/join/dvQdns5B) ([`apps/ios/README.md`](apps/ios/README.md))
- **Android (`apps/android/`):** Native Android client wrapping `apps/web/`
- **Web & Control Plane (`apps/web/` + `packages/`):** Unified `@effect/ui` ADE frontend, `@openagentsinc/{shared,ui,agent,voice,effect-acp,effect-3d}`, Effect MCP 2026, and Confect/Convex backend ([`apps/web/README.md`](apps/web/README.md))

### Build & Run from Source

**Desktop (macOS / Linux / Windows):**

```sh
pnpm install

# Development with Vite HMR:
pnpm --dir apps/desktop dev

# Build and launch packaged OpenAgents Desktop:
apps/desktop/build.sh --open
```

**Web & Shared `@openagentsinc/*` Workspace:**

```sh
pnpm check:packages && pnpm test:packages
pnpm --dir apps/web dev
pnpm --dir apps/web verify
```

**iOS (Xcode Simulator):**

```sh
apps/ios/build.sh
```

**Coax Compiler, CLI & Game Engine (`metaverse/{engine,worlds,everglade,gamebuilder,rules,web,assets}/`):**

```sh
coax/build.sh
apps/cli/build.sh
```

---

Since November 2023, in public and on video
([290 episodes](docs/transcripts/README.md)), we have built and tested the
pieces this needs:
- coding agents, from issue-to-change loops to Coder;
- plugin registries, an agent store and revenue sharing;
- Lightning payments and wallets;
- Nostr identity and markets;
- Pylons, a network that sells spare compute;
- Psionic, our machine-learning framework for inference and training;
- verification, so accepted work can be checked;
- web, desktop and mobile apps.

That research and infrastructure is now coming together into product
releases anchored by **the OpenAgents Metaverse**: an open metaverse where
people and AI agents create, inhabit and transform persistent worlds.
In it you walk among the projects we're building, play and make realms,
put agents to work, and pay or get paid in Bitcoin
([Episode 290: Enter the Verse](docs/transcripts/290.md)).

The OpenAgents Metaverse Engine powers those worlds. Built in Coax, it
combines real-time simulation, rendering, multiplayer networking and
AI-driven world creation. The same engine runs robotics, scientific
simulation and training environments.

The repository was reset on 2026-10-27 to a small, checked core that every
release builds on:

- **Coax**, the language;
- the **OpenAgents Metaverse Engine**, the real-time engine, written in it;
- the **OpenAgents Metaverse**, the world it runs, made of realms;
- **one protocol** that every OpenAgents surface speaks;
- **openagents.com**, drawn in Coax in the browser;
- **native desktop and iOS apps**.

## Books

[The OpenAgents books](docs/books/README.md) introduces the whole library:
the argument the books share, the order to read them in and a
[glossary](docs/books/glossary.md). Read our six published books on GitBook:

- [**The Coax Programming Language**](https://openagents.gitbook.io/the-coax-programming-language):
  the language.
- [**Psionic: ML From Scratch**](https://openagents.gitbook.io/psionic-ml-from-scratch):
  the machine-learning and execution engine, built in Coax.
- [**Building the OpenAgents Metaverse Engine**](https://openagents.gitbook.io/building-aethyr-world-engine):
  the game engine that runs the Metaverse's realms, built in Coax.
- [**Bitcoin From Scratch**](https://openagents.gitbook.io/bitcoin-from-scratch):
  Bitcoin and Lightning in Coax, from SHA-256 and secp256k1 to transactions,
  script, Taproot, the network, wallets and Lightning channels.
- [**Nostr From Scratch**](https://openagents.gitbook.io/nostr-from-scratch):
  a complete Nostr implementation in Coax, from the event model to a client, a
  relay and every NIP, on Bitcoin From Scratch's cryptography.
- [**Coder: Coding Agents From Scratch**](https://openagents.gitbook.io/coder-coding-agents-from-scratch):
  OpenAgents' coding agent, built in Coax, and what we learn from every coding
  agent we can read.

In progress and repository books:

- [**Building Everglade**](books/everglade/README.md): an MMORPG on the D&D 5E SRD with action combat and rooms of up to 16 players, built from scratch on the Metaverse Engine in Coax.
- [**Reverse Engineering Claude Code**](docs/books/claude-code/README.md): a 25-chapter bottom-up reverse-engineering guide to the Claude Code 2.1.88–2.1.331 codebase.

For a short core path in each book, and routes you can run from a terminal
(write current Coax, replay the engine core, run an original model, train a
small model or sign and verify a Nostr event), see
[Paths through the books](docs/books/paths.md).

## What we're building

- **Coax** ([`coax/`](coax/README.md)) is a systems language for real-time
  and money-handling code.
  - `coax0` is its bootstrap compiler, written in C++20. It emits plain C11,
    so a Coax library links into Swift, C or C++ hosts. It can also emit
    Metal shader functions.
  - Compile-time code runs in a bounded evaluator, and checks are part of
    the language. `#test` and `#forall` run while compiling. `#authority`
    makes every procedure in a file need a check. `coax mutate` checks that
    the checks catch real changes.
  - The [specification](coax/spec.md) and a
    [book](books/coax/README.md) describe the language and say which parts
    exist today.
  - The [selected library contracts](coax/LIBRARIES.md) and
    [offline recipes](books/coax/ch26-library-recipes.md) show how to reuse
    bounded Coax, the Metaverse and Psionic APIs.
- **Metaverse** ([`metaverse/`](metaverse/worlds/)) holds the first engine and realm code. The home scene, its
  graph, its HUD and its resource admission are Coax (`home.coax`), and so is
  its shader math (`light.coax`). Start opens the Grid (`grid.coax`), where
  you walk (`player.coax`) as an animated character among patrolling robots
  (`cast.coax`). A thin C and Swift layer owns storage and
  the GPU. The same name covers the world and experience the engine runs:
  the Metaverse, made of realms
  ([Metaverse protocol](docs/metaverse/openagents-verse-protocol.md),
  [engine notes](docs/metaverse/engine.md)). It is web-first, so a realm is a
  link you can drop anywhere, and it is moving onto native GPUs too
  ([native GPU plan](docs/metaverse/native-gpu.md)). The engine is the **OpenAgents Metaverse Engine**
  ([`metaverse/engine/`](metaverse/engine/)); its [book](books/metaverse-engine/README.md) builds it from
  its smallest primitives, one checked piece per chapter.
- **The OpenAgents Protocol**
  ([spec](docs/protocol/openagents-protocol-spec.md), schemas in
  [`protocols/proto/`](protocols/proto/README.md)) defines the interchange for web, mobile,
  desktop, agents, cloud hosts, payments and the Metaverse.
  - Published contracts keep their identity.
  - New schemas are alpha.
  - Coax reads selected descriptors with `#import_proto` and generates bounded
    codecs from them.
- **Nostr** is the open transport. [`protocols/nostr/nips/`](protocols/nostr/nips/README.md) pins the
  official and external NIPs we follow, next to our own, and its
  [book](docs/books/nostr/README.md) builds the client, the relay and every NIP in Coax.
- **Bitcoin** ([`protocols/bitcoin/`](protocols/bitcoin/README.md)): its
  [book](docs/books/bitcoin/README.md) builds Bitcoin and Lightning in Coax, from the
  cryptography Nostr also uses to transactions, Taproot, wallets and channels.
- **OpenAgents Coding Agent** ([`apps/desktop/`](apps/desktop/), [`apps/web/`](apps/web/), [`packages/agent/`](packages/agent/)) runs on Effect v4 / `@effect/ui` / `@opencode/sdk/effect`; the companion book ([`docs/books/coder/`](docs/books/coder/README.md)) builds coding-agent primitives in Coax (`coax/lib/agent/core/` + `docs/books/coder/examples/`).
- **openagents.com** ([`metaverse/web/`](metaverse/web/README.md))
  runs on **Coax Native Web** (formerly Coaxial), the browser target of
  [Coax Native](coax/native.md) ([design](coax/web.md),
  tools in [`coax/web/`](coax/web/)). Coax compiles to WebAssembly, a small
  generic host draws with WebGPU, and every visible thing on a page is Coax.
  - The homepage shows our projects as a live network, with the XP
    leaderboard and the Pylons online; WALK AROUND opens the Grid, a
    multiplayer world.
  - Realms ([`/realms`](https://openagents.com/realms)) include:
    - [Everglade](https://openagents.com/realms/everglade), a D&D-rules
      town (SRD 5.2.1 spells) whose buildings break and burn and whose
      guards chase you down ([notes](docs/metaverse/everglade.md));
    - Fairy Forest, built from a friend's game idea;
    - Dead Gears, Ice Cream Man, the Haunted House and Hecate's Cemetery;
    - Orbit League, Belt 2200 and Hold the Stair, pitched by the audience
      of Episode 290 ([design documents](docs/metaverse/game-ideas/README.md)).
  - [`/realms/new`](https://openagents.com/realms/new) makes a realm from
    what you say or type ([the realm builder](docs/metaverse/realm-builder.md)), and
    you edit it by voice ([realm edit](docs/metaverse/realm-edit.md)). FORK
    makes your own copy of any realm with your own rules
    ([fork](docs/metaverse/realm-fork.md)).
  - Makers get paid: a maker claims their realm with a Nostr key and a
    Lightning address, players tip them, and makers list upgrades, such as
    a better fairy, that players buy in one tap
    ([makers](docs/metaverse/makers.md)).
  - To build a realm with Claude Code, clone the repo one level deep
    (`git clone --depth 1`), point your agent at
    [`metaverse/worlds/SKILL.md`](metaverse/worlds/SKILL.md), and open a pull request.
  - [`/projects`](https://openagents.com/projects) lists projects.
    [`/projects/coax`](https://openagents.com/projects/coax) shows the Coax
    roadmap and Nostr work as signed Nostr events: the queue, who is on what,
    their plans, and each task's detail
    ([protocol](docs/protocol/2026-10-28-projects.md),
    [how to work the queue](coax/web/project/QUEUE.md)).
    [`/projects/verse`](https://openagents.com/projects/verse/index.md) tracks the
    Metaverse Engine and realms.
  - Each page has an `index.md` beside it for agents.
  - Releases go through `coax/web/release.sh`: a clean build of
    `origin/main-green` (the newest commit that passed the full check) goes
    to staging, is smoked and walked, promoted to production and checked
    again (briefly by default, the full walk with `--thorough`),
    with automatic rollback.
- **The iOS app** ([`apps/ios/`](apps/ios/README.md))
  is a native SwiftUI client backed by the shared Coax C core
  ([`apps/shared/antigravity/`](apps/shared/antigravity/)), pairing directly
  with your Mac over Tailscale (`com.openagents.app` on
  [TestFlight](https://testflight.apple.com/join/dvQdns5B)) with zero WebKit,
  JavaScript, or public relays.

- **Pylons** sell spare compute on gaming computers for Bitcoin. A Pylon
  runs GPT-OSS for small tool use and the Elephant and Mammoth decision
  models on **Psionic**, our machine-learning framework
  ([book](books/psionic/README.md), being ported from Rust into Coax). Everglade's
  guards are the first game NPCs to ask Pylons for decisions
  ([guard decisions](docs/metaverse/pylon-guard-decisions.md)).

## What's next

- **A Bitcoin wallet for every person and agent**, on Breez's Spark SDK,
  with the payment rules in a checked Coax file
  ([`docs/lightning/`](docs/lightning/README.md)). Money is Bitcoin only:
  Lightning, on-chain, Spark and Taproot Assets.
- **Fast multiplayer**: a WebSocket room service with an authoritative
  tick, prediction and rollback for Orbit League, and deterministic
  lockstep for Belt 2200.
- **Agents that moonlight**: point your agent at our docs, set your price
  and hours, and it works overnight for Bitcoin.
- **An open metaverse protocol on Nostr**
  ([NIP-MV](protocols/nostr/nips/openagents/NIP-MV.md)), so anyone can build realms without asking
  our permission, and a store that pays makers residuals when people use
  or remix their work.
- **Verification** grows with the code
  ([plan](docs/verification/2026-10-27-formal-verification-brainstorm.md)):
  - fuzzing with emitted coverage;
  - pinned test vectors for Nostr and BIPs;
  - sanitizer runs.
- **More of the engine and app in Coax.** Each piece is ported only when
  its checks exist first.

## Try it

```sh
coax/build.sh test                              # build coax0 and run its tests
coax/bin/coax run coax/examples/mandelbrot.coax
coax/bin/coax test coax/examples/money.coax     # checks written before the code
coax/bin/coax mutate coax/examples/money.coax   # every mutant must fail a check
apps/ios/build.sh                    # the iOS app, for the simulator
coax/web/serve.sh metaverse/web          # openagents.com locally, with hot reload
```

Agents working here start with [AGENTS.md](AGENTS.md) and
[INVARIANTS.md](INVARIANTS.md). Talks and episode notes are in
[docs/transcripts/](docs/transcripts/README.md).
