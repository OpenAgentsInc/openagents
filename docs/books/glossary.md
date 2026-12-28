# Root glossary

Shared vocabulary for the repository and the books. Each shared term has one
meaning and one owning context; the Conflicts column names what the code does
today and which move renames it. For Coax language terms, see the
[Coax glossary](../../books/coax/appendix-e-glossary.md).
For the bounded contexts that own these words, see [Bounded contexts and context map](../architecture/contexts.md).

**Rule for new code:** a new identifier, table, registry ID or wire field uses
the glossary's word. Old names are not swept; a rename lands only with a move
that already touches the file (#13267 to #13269, #13280).

## Shared domain terms

| Term | One meaning | Context | Conflicts |
| --- | --- | --- | --- |
| OpenAgents Metaverse Engine | The engine | Engine | Named Aethyr until 2026-11-12 ([the rename](../naming/2026-11-12-metaverse-rename.md)); `metaverse/` holds older engine files |
| Metaverse | The set of realms on the open web that the Metaverse Engine runs | Realms | See Metaverse Engine |
| World | One authored world: a document and a link | Authoring | Current product term; published `realm` wire names keep their identity |
| Realm | Historical name for a world | Authoring | Use World in new product prose and new contracts |
| Zone | A named area of one realm's world, loaded as cells | Everglade | Also a Wasm page (`metaverse/everglade/features.coax:66-81`, rename to pages in #13268/#13280), the AAA audit's server unit, and a GCP zone |
| Page | A Wasm module the browser loads | Web client | Called "zone" (`EfZone`) in `metaverse/everglade/features.coax:66-81`; rename to pages when #13268/#13280 touch it |
| Room | One server-owned simulation of a zone with up to 16 seats | Room session | SQL says "instance" (`verse.room_instances`, `0115_room_directory.sql:1-2`, rename to rooms when #13267/#13280 touch it); also a shard's URL path (`/api/room/s1/`) and the `oa-room` binary |
| Instance | Don't use. Say room | Room session | `verse.room_instances` (`0115_room_directory.sql:1-2`); rename to rooms with the room/world moves (#13267, #13280) |
| Shard | One room server process | Room session | |
| Host (VM) | A machine that runs shards | Operations | |
| Seat | A player's slot in a room (`SeatId`), proved by a seat ticket | Room session | `verse.seats` (`0110_realm_seats.sql`) is an agent's place in a made realm; rename to agent seats when touched (#13267–#13269, #13280) |
| Agent seat | An agent's place in a made realm | Authoring | Rename target for `verse.seats` (`0110_realm_seats.sql`, `seats.c`), picked up when a move touches those files (#13267–#13269, #13280) |
| Seat ticket | Signed admission to one seat: identity, character, class and level | Room session | Class and level not in all tickets yet (#13259) |
| Account | A login identity with authenticators (`auth.accounts`) | Identity | `verse.accounts` (game account) and `inference.account_day` also use "account" |
| Game account | The game's owner of characters and realms (`verse.accounts`) | Everglade | Spelled `verse.accounts` today |
| Player key | A browser's random secret for a guest (`verse.players`) | Identity | "Player" also means a person and the engine's `Player` body-plus-camera struct |
| Player | A person playing. Not a key, not a struct | Everglade | SQL `verse.players` is a player key; engine `Player` holds body and camera |
| Body | The server-owned movable entity of a player (#13271) | Engine | Today part of `Player` |
| Character | The persistent hero: class, level, XP, abilities, items by reference | Everglade | Rig runtime (`metaverse/engine/character/`), appearance, talk persona (`metaverse/engine/talk/character.coax`), checkpoint capture, and `0130_item_ledger.sql` all use the word |
| Appearance | A character's look from Character Create | Everglade | Sometimes called character |
| Rig | An animated skeleton and its parts (`metaverse/engine/character/`) | Engine | Folder and types called "character" |
| Persona | An NPC's identity for talk | Talk | `metaverse/engine/talk/character.coax` calls it character |
| Class | An SRD class. Spelled `class` in code | Rules | Spelled `class`, `klass` and `kind` in one function (`room-everglade.coax:789,867`, extracted in #13267), with level folded into strings like `srd-fighter-5` |
| Level | Derived from XP by the rules' table | Rules | Two copies of the XP table; client hello can set it |
| Ability | One action a character can take: spell, class feature, attack | Rules | #13285 defines it |
| Aura | A lasting effect on a creature, with stacking rules | Rules | #13285 |
| Creature | Any rules participant: character, monster, NPC | Rules | |
| Creature template | A stat block by content ID | Rules | Monsters addressed by index today |
| Content ID | Stable ID of an ability, spell, template or spawn | Rules | #13286 |
| Combat profile | A world's declared departures from the SRD (`world-profile.coax`) | Rules | "Profile" has seven meanings across wire, combat, timing, checkpoint, execution, compat and books |
| Wire profile | A JSON file pinning a hand-packed frame's bytes (`protocols/proto/verse/*.json`) | Protocol | Shares "profile" with six other uses |
| Checkpoint | A durable save of a character or a realm's simulation | Room session | Two different things today (character checkpoint vs simulation checkpoint); always qualify it |
| Item | A game object in the ledger. Never money | Items | |
| Operation ID | A caller-chosen key that makes a write idempotent | Items, Room session | `OperationId` (`metaverse/engine/core/ids.coax`) in Coax; `text`, 1 to 80 bytes, on the wire and in SQL ([0006](../decisions/0006-item-ledger-rules-in-coax.md)) |
| Domain event | A past-tense fact a context publishes (`RsEvent`) | All | Shares "event" with world, analytics, Nostr, `chat.events` and `projects.events` |
| World event | A scheduled in-world happening, such as a raid | Everglade | `verse.room_events` and `room-events.coax` |
| Session (login) | An authenticated browser or app session (`auth.sessions`) | Identity | Six SQL tables named `sessions` (`analytics`, `projects`, `drops`, `signin`, `auth`, plus `verse.pack_sessions`), plus `metaverse/engine/session/` and `openagents.session.v1` |
| Transcript log | Coder's JSONL log, id `openagents.session.v1` | Coder | Clashes with NIP-SESS (compliance plan C1) and login/room sessions |
| Engine (Coder) | What runs a Coder task | Coder | Shares "engine" with the Metaverse Engine and SRD `metaverse/rules/srd/engine.coax` |
| Golem | A Coder agent session, shown in the Everglade desktop | Golemancy (ACL over Coder) | |
| Everglade | The game. Today Everglade II | Everglade | Legacy v1 (`everglade.wasm`, until #13269), `everglade2`, `.e2`, `everglade-ii` (#13267–#13269), and web domain `everglade.world` |

## Book terms

## The stack

| Word | Meaning | Owner |
| --- | --- | --- |
| Coax | The language every book is written in. | Coax |
| `coax0` | The bootstrap compiler. It emits C11, which also builds to WebAssembly, and shader functions for Metal and WGSL. | Coax 27 |
| Coaxial | Deprecated public name for Coax Native Web. Existing technical ABI and protocol spellings retain their identity. | [vendor/coax/coax/web.md](../../vendor/coax/coax/web.md) |
| Coax Native | The shared Coax application framework for apps and websites: app state and actions, components, platform hosts/services, delivery and one agent interface. Ships in OpenAgents Desktop (`apps/openagents-desktop/` on macOS Metal 4, Linux Wayland/Vulkan, and Windows Win32/Vulkan), iOS (`apps/ios/`), and Coax Web/UI SSR (`vendor/coax/coax/web/`, `coax/ui/`). | [vendor/coax/coax/native.md](../../vendor/coax/coax/native.md), [starter](../../coax/native/README.md), [desktop/environment plan](../protocol/environments-claude-and-world-editing.md#31-one-desktop-product-two-independent-lifetimes) |
| Coax Web | Coax's browser and SSR web target: DOM/SSR text surfaces, Coax UI Kit/Router/Native SSR (0-KB-Wasm static book publishing), GPU worlds, and browser services (formerly Coax Native Web / Coaxial). | [vendor/coax/coax/web.md](../../vendor/coax/coax/web.md) |
| Presentation surface | A region with one presentation owner, coordinates, clipping and input/focus boundary; it may be DOM, GPU or a declared native surface. | [Component rendering](../../components/rendering.md) |
| Scene view | A presentation of an engine-owned world through a camera, composed as a component surface. It does not itself create a room or grant authority. | [Component rendering](../../components/rendering.md#several-inline-worlds), Metaverse Engine |
| Semantic row | One thing on a presentation surface that a person presses, types into or reads as a unit: stable id, role, label, state, value, bounds, parent and action. Hit tests, focus order, accessibility and `coax drive` read the same committed rows. | [GPU components](../../components/gpu-components.md#one-semantic-table) |
| Keyed state | State that outlives one frame and belongs to a component's stable id, in a store with a declared capacity; an id not seen in a frame retires. | [GPU components](../../components/gpu-components.md#identity-and-keyed-state) |
| Frame context | The one value a GPU-drawn component call receives: sheet, text measure, skin, semantic table, keyed state store, input snapshot, frame clock and the reduced-motion facts. | [GPU components](../../components/gpu-components.md#frame-context) |
| Committed generation | The display list, hit regions and semantic rows of one frame, published together on a presentation surface; a frame that overflowed is refused and the last committed generation stays. | [GPU components](../../components/gpu-components.md#the-frame) |
| Coax Native Updates | Signed delivery of compatible Coax app code and content to an installed runtime, with staged activation and recovery. Package v1 runs in the first iOS starter; broader rollout and renderer profiles remain proposed. | [vendor/coax/coax/native-updates.md](../../vendor/coax/coax/native-updates.md) |
| Metaverse Engine | The engine: the frame loop, the world, rendering, physics, rooms and the realm format. Named on 2026-10-31. | Metaverse Engine |
| Metaverse Engine | The realm builder and world-creation tools on the Metaverse Engine. | Metaverse Engine Parts VI and X |
| The Metaverse | The world that the Metaverse Engine runs: a set of realms on the open web. The `metaverse/` directory holds engine and realm code from before the engine had its own name. | Metaverse Engine Part VII |
| Psionic | The machine-learning library: tensors, model execution, serving and training. | Psionic |
| Effuse | OpenAgents' greenfield Effect `4.2.0` full-stack web, SQL (`PostgreSQL 17` / `SQLite`), `/_effuse/ws` live-query, 5-table durable workflow, and AI framework (`@openagentsinc/effuse`, zero Coax/Psionic/Native deps). | `packages/effuse/`, `packages/effuse-cli/` |
| Coalesce | Layer-2 cross-platform GPU (`@openagentsinc/ui` Tier 1–3), `#authority` Coax C11/shaders, 3-tier `PsionicService` ML, and native bridge framework layered atop Effuse (`@openagentsinc/coalesce`). | `packages/coalesce/`, `packages/coalesce-cli/` |
| Coder | The coding agent. It speaks as "I". | Coder |
| OpenAgents | The general agent, its web and mobile apps, and the company. It speaks as "we". | [The OpenAgents Book](../../openagents/book/README.md) |
| Execution owner | The one place that runs an agent task at a time: the device, a paired computer or a hosted service. Other clients present the task and never repeat its tool calls, model requests or payments. | [vendor/coax/coax/native.md](../../vendor/coax/coax/native.md#layers-and-execution-ownership) |

## Worlds

| Word | Meaning | Owner |
| --- | --- | --- |
| World | One world in the Metaverse: a document and a link. | The Metaverse Engine 51 |
| The Grid | The bare shared world you walk into from the home page. | The Metaverse Engine 56 |
| Zone | A named place inside a realm, such as the glade. | Everglade |
| Room | One server-owned simulation that every seated player sees the same way. An Everglade room seats 16 players (`EG_SEATS`). | The Metaverse Engine 86 |
| Seat | One player's place in a room. A signed ticket proves who sits in it. | The Metaverse Engine 88 |
| Shard | One server process that hosts rooms. | The Metaverse Engine 101 |
| Step | One fixed advance of simulation time. Drawing happens between steps. | The Metaverse Engine 1 |
| Replay | Running recorded inputs again and getting the same state. | The Metaverse Engine 5 |
| Deed | One action an actor asks to take: ask, act, present. | The Metaverse Engine 102 |
| Bearing | How a body holds itself and what it may do, from its conditions. | The Metaverse Engine 102 |
| SRD | The D&D 5E System Reference Document 5.2.1, licensed CC BY 4.0. | Everglade Part V |
| Maker | The person a realm's tips go to. | [docs/metaverse/makers.md](../metaverse/makers.md) |
| Fork | Your own copy of a realm, with a record of where it came from. | The Metaverse Engine 55 |

## Models and agents

| Word | Meaning | Owner |
| --- | --- | --- |
| Servo experiment | A bounded illustrative single-joint run using the shared scalar servo; held targets, exact step, source binding, delay queue and observed response. No hardware authority. | [Psionic servo workbench](../protocol/servo-lab-v1.md) |
| Saved servo run | An inert versioned recipe with complete queue snapshots, target commands and trace identity; replay preserves the original and an explicit branch links its parent artifact. | [Servo run v1](../protocol/servo-run-v1.md) |
| Decision model | A model that returns one choice from a typed set, with a probability, instead of text. | Psionic 12–17 |
| Elephant, Mammoth | The two decision models the Psionic book executes from their original weights. | Psionic 14 and 15 |
| System One | The typed decision interface that Psionic serves at `/v1/systemone`. | Psionic 20 |
| Pylon | A machine that sells spare compute. It announces itself with a Nostr key and answers decision, executor, validation and training-window jobs. | Psionic 24 and 238, Nostr 82 |
| Mesh | Many Pylons behind one API. | Psionic 25–27 |
| Compiled weight module | A digest-pinned exact program compiled into transformer weights (`exec-vm-v1` / `module-v2`) that links without recompilation and verifies by exact replay. | Psionic 231 and 237 |
| Hybrid executor | A neural language model paired with a learned routing adapter (such as a rank-8 LoRA) that invokes frozen compiled weight modules with zero silent hallucinations. | Psionic 236 |
| Zealot | From-scratch bidirectional System One decision encoder (`zealot-base-96m-v1`, `zealot-gate-96m-q8-v1`, `zealot-large-350m`) running in `1–5 ms` on-device with stackable orthogonal `ZCT1` skill cartridges and `ZEG1` `0-VRAM` engrams. | [Zealot spec](../psionic/2026-12-21-zealots-from-scratch-harness-models.md) |
| Dragoon | Compact local specialist accelerator (`Dragoon-Draft` `DFlash2` block drafter, `Dragoon-Compact-300M`, `Dragoon-Apply-300M`) supporting System One & PQ4A without duplicating general text generation. | [Ironwood 168h plan](../psionic/2026-12-23-ironwood-7d-168h-compute-plan.md) |
| Tassadar | Deterministic exact-computation execution stack (`exec-vm-v1` `<exec_call>` decode hooks, compiled `Class-E` weight cores, Ch. 234 replay receipts, and learned neural routing interfaces). | [Tassadar audit](../psionic/2026-12-11-distributed-inference-training-mesh-tassadar-audit.md) |
| PQ4A | Psionic's local-first MoE coding executor (`Qwen4-35B-A3B` + `psionic-surgical-lora` + `DFlash2` block drafter) running natively on Apple Silicon Metal 4 and NVIDIA CUDA. | [PQ4A audit](../psionic/2026-12-15-psionic-code-pq4a-first-run-and-swarm-audit.md) |
| Q4C1 cartridge | A ragged-width `16`-channel-tiled sparse MoE cartridge (`openagents.psionic.q4c1-cartridge.v1`, `~2.4 GB` on `12.5%` `6B` cuts, `pad_ratio <= 1.08x`, `density_gu = density_dn = 1.0`) hot-swapped in `< 1s` (`POST /v1/qwen4/cartridge/mount`) over the untouched `40L` Qwen4 backbone and SSD-mmap PLE (`#15091`). | [Q4C1 & probe_0p5 gate](../psionic/2026-12-26-q4c1-cartridges-and-probe0p5-gate.md) |
| Dropped route mass | Zero-FLOP out-of-domain routing sensor (`psionic_telemetry.dropped_route_mass`: `prefill_mean`, `prefill_p95`, `early_think_mean`, `max_layer`) measuring top-k router probability assigned to zero-width experts in `nofallback` mode to escalate `Q4C1` `6B` specialists before OOD `<think>` loops (`#15091`). | [Q4C1 & probe_0p5 gate](../psionic/2026-12-26-q4c1-cartridges-and-probe0p5-gate.md) |
| Zeratul | First-class selectable System-One-centric Psionic Agent in Psionic Code (`apps/psionic-code`, `/agent zeratul`) co-designed with `PQ4A`, `Zealot`, `Dragoon`, `Tassadar`, `RLM` programmatic working memory, ephemeral manually crafted micro-contexts, heterogeneous System Two escalation (local, connected Swarm/Pylon devices, Antigravity ACP, Cloud), and closed-loop `zeratul.trace.v1` daily training. | [Zeratul spec](../psionic/2026-12-23-zeratul-system-one-agent-spec.md) |
| Training window | A bounded, digest-pinned decentralized training job (Local-SGD / DiLoCo) over an assigned verified shard whose delta must pass Byzantine verification before entering quarantine. | Psionic 272–273 |
| Quarantine optimizer | The three-checkpoint state machine (`canonical -> quarantine -> promoted`) that prevents public updates from mutating production weights until they beat held-out gates. | Psionic 274 |
| Three-leg settlement | Receipt-first Bitcoin/Spark payout (`#13961`) that settles the worker, the independent replay validator (`worker != validator`, distinct devices), and the module author (`<= 25%` / `2500 bps` royalty cap) under rolling daily caps. | Bitcoin 123, Psionic 238, `runtime/pay/executor-settlement.coax` |
| Harness | The program around a model that sends requests, runs tools and decides when to stop. | Coder 1 |
| Engine (Coder) | What runs a Coder task: Inky (`openagents/core/` + `oa-worker`), a Psionic-served local Inkling model, or an opt-in delegated CLI subagent (`Claude Code`, `Codex`, `Antigravity`). | Coder 9–13 |
| Inky / `oa-worker` | OpenAgents' primary 24-layer Coax coding agent (`openagents/core/`, `#14051`–`#14053`), superseding the deprecated Microcoder loop (`#13983`). | Coder 9 |
| RoutePlan / Foreman | Deterministic routing (`RoutePlan`, `#14056`) and multi-worker orchestration (`oa-worker` / `oa-subagent`, `#14096`) replacing the earlier single-file Router sketch. | Coder 17 |
| Public project | A slim follow-along engineering project (`public_projects` SQL table, `openagents.public-project.v1`) published under `/openagents/:projectSlug` or `/p/:teamSlug/:projectSlug` with milestone progress, multi-repo GitHub sync, and live training telemetry (`#15001`). | `apps/web/src/server/db/catalogDomainsPart1.ts`, `packages/shared/src/public-projects.ts` |
| UI command IR (`oa.ui.cmd.v1`) | Closed, `#authority`-validated workspace navigation & 3D floor-grid minimizable pane program (`UiSceneSnapshot`, `UiCmdProgram`) shared across Desktop 3D, Psionic Code TUI, and Mobile Pure-GPU 3D (`#15092`). | `protocols/proto/ui/ui-cmd-v1.json`, `runtime/local/ui/ui-cmd-policy.coax` |

## Money and identity

| Word | Meaning | Owner |
| --- | --- | --- |
| Key | A secp256k1 key pair. Nostr identity keys and wallet keys have separate custody by default ([auth decisions](../auth/decisions.md)). | Bitcoin 121 |
| Account settings | Revisioned public profile, relay choices and private account preferences. Secrets are separate native effects and never settings fields. | [Identity](../protocol/account-settings-v1.md) |
| Account identity key | An existing linked Nostr public key or a server-encrypted keypair automatically provisioned for a keyless account. A managed identity is not a login authenticator or wallet seed. | [Identity v1](../protocol/account-identity-v1.md) |
| Event | A signed Nostr record with an ID that is the hash of its contents. | Nostr 21 |
| Relay | A server that stores and forwards events. | Nostr Part V |
| NIP | A Nostr protocol document. OpenAgents follows the official set and adds its own. | Nostr Part VI |
| The OpenAgents Protocol | The protobuf schemas in [`protocols/proto/`](../../protocols/proto/README.md) that every OpenAgents surface speaks. Nostr is one transport for it. | Coax 18 |
| Treasury | Keys and rules that let an agent hold and spend Bitcoin. | Bitcoin 122, Nostr 104 |
| Receipt | A signed record that work was done or paid for. | Nostr 82, Psionic 238 |
| Referral | An attribution linking an invited account to the inviter whose referral code or vanity link it redeemed (`referral.attributions`), distinct from realm invites (`access.c`, `/invite#code=`). | Payments (`runtime/pay/referral-policy.coax`, [spec](../business/2026-11-27-referrals-and-promo-credit-spec.md)) |
| Referral code | An account's permanent 8-character Crockford base32 code (`openagents.com/r/<code>`), verified GitHub handle vanity link (`openagents.com/r/<handle>`), or admin-minted campaign code (`referral.codes`). Never called an invite code. | Payments (`runtime/pay/referral-policy.coax`) |
| Promo credit | Non-withdrawable, non-transferable service discount denominated in USD micros (`inference.promo_credit`), separate from paid Bitcoin/Lightning credit (`inference.credit` in msat). Spends before paid credit (oldest expiry first) on promo-eligible models up to the daily cap. | Payments (`runtime/pay/referral-policy.coax`) |
| Kickback | Ongoing 1% (`floor(topup_micros * bps / 10000)`) promo credit granted atomically to an inviter inside the same transaction that settles an invitee's paid Lightning top-up (`inference.topups`), one level only. | Payments (`runtime/pay/referral-policy.coax`) |

## Words about evidence

| Word | Meaning |
| --- | --- |
| Check | A `#test` or `#forall` that the compiler runs. |
| Mutation | Changing the code on purpose to confirm that a check fails. |
| `#authority` | A file whose every procedure must be exercised by a check. |
| Profile | The named scope a chapter builds and checks, such as "native C, 16 seats". |
| Implemented | The chapter meets the four promotion rules for its profile. |
| Qualified target | A target with recorded evidence for that profile. |
| Adopted | Code outside the book uses the chapter's code today. |
| Oracle | An independent source of the right answer: a vector, another implementation or a hand calculation. |
| Refusal | A defined result that says work was not admitted, and why. |
| Route | A set of commands from a clean checkout with an exact expected output. See [paths](paths.md). |
| Capstone | A route across several books that ends in something a person can see. |

