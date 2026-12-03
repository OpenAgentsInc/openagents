# OpenAgents Protocol

This root `protocols/proto/` directory is the defining schema source for **all
OpenAgents surfaces**: web, mobile, desktop, agents, cloud, decisions,
payments and the OpenAgents Metaverse. Coax is the implementation target. **OpenAgents Metaverse Engine** is the
engine, and **the Metaverse** is the world it runs: the set of realms on the open
web ([glossary](../../docs/books/glossary.md)).

- [Protocol specification and implementation plan](../../docs/protocol/openagents-protocol-spec.md)
- [Metaverse protocol chapter](../../docs/metaverse/openagents-verse-protocol.md)
- [Coax language and compiler](../../vendor/coax/coax/README.md)
- [Engine names and ID migration](migrations/README.md)
- [Registry of wire shapes](registry.json), checked by `coax/web/tool.sh wire-check`
  ([how to register a shape](#register-a-wire-shape))
- [Routed execution handoff](../../docs/protocol/environment-execution-v1alpha1.md)
  (`environment-execution`): pinned selection, complete admitted context, bounded input chunks,
  authenticated preparation, durable resident Start/Read/Stop/Respond and truthful
  native outcomes, [verified transcript captures](../../docs/protocol/task-transcript-v1alpha1.md)
  and [live native SDK offers](../../docs/protocol/engine-offer-v1alpha1.md).
  Account API and CLI expose task reads, controls and transcripts. API router
  dispatch and mobile task consumers remain #13620 work.
- [Compliance plan](../../docs/protocol/2026-11-11-compliance-plan.md): which shapes move here, and in what order
- [The OpenAgents Book](../openagents/book/README.md), which says why each record exists and which chapter sends it. Start with [chapter 65, one schema, three carriages](../openagents/book/ch065-one-schema-three-carriages.md), and [chapter 66, the compliance rule](../openagents/book/ch066-the-compliance-rule.md)

The pre-reset spec is recovered and reconciled with the contracts that had
already shipped. Its historical inventories do not mean the old apps/crates
are installed. Recovery source hashes are in [recovery.json](recovery.json),
pinned to `853417f290`, immediately before the nuke. No deleted application
workspace is restored.

## Current tree

| Root | Namespace and status |
| --- | --- |
| `protocols/nostr/` | Source-pinned alpha projections: shared events/NIP-42 and selected external agent, identity and channel contracts, with generated Coax codecs. See the [coverage and runtime boundaries](protocols/nostr/README.md). |
| `openagents/common/v1/` | Recovered refs, signed-original wrappers and domain-qualified errors. |
| `openagents/engine/v1/` | Six recovered schemas: scene, agent, HUD, control, registered state and assets. **No product consumer** but for `hud.proto`: `metaverse/worlds/home.coax` writes its `HudInvocation`. Tests and tools use the rest. Kept frozen. |
| `openagents/host/v1/`, `openagents/reach/v1/` | Recovered phone task/admission, binding/cursor and authenticated reach records. Existing wire types are unchanged. **No product consumer**: a library adapter imports them and only tests and an example load it. `coder host` uses NIP-HOST's JSON. |
| `openagents/decision/v1alpha1/` | New protobuf projection of the frozen `openagents.systemone.v1` JSON contract (request and response), served by Psionic's `/v1/systemone`. See its [README](openagents/decision/v1alpha1/README.md). |
| `openagents/executor/v1alpha1/` | Executor Network contracts (profile `executor`, W2.1 #13914): compiled weight modules (`module.proto`), execution traces & replay verdicts (`trace.proto`), decentralized training windows & checkpoint lineage (`training.proto`), Bitcoin-only settlement intents & receipts (`settlement.proto`), and signed shadow-to-promote releases (`release.proto`, `openagents.executor-release.v1`). One `#authority` codec (`psionic/lib/executor-wire.coax`), canonical JCS goldens (`psionic/executor-v1alpha1.json`, checked by `psionic/lib/executor-wire-goldens.coax`), [contract doc](../../docs/protocol/executor-v1alpha1.md). |
| `openagents/bitcoin/explorer/v1alpha1/` | New read-only explorer projection. The [HTTP v1 contract](../../docs/protocol/bitcoin-explorer-v1.md) defines its JSON envelope and snapshot semantics. |
| `openagents/repo/v1alpha1/` | Indexed repos' read calls (profile `repo`, #13326): `RepoRequest` and `RepoAnswer`, the JSON bodies of the repo service's `/api/repo/call` and `/api/repo/fetch`. One codec, `coax/lib/repo/wire.coax`. |
| `openagents/project/v1alpha1/` | Owned private Projects, instructions, knowledge, saved chat bindings and admitted context snapshots (profile `projects`, consumer `private-text-v1alpha1`). One shared codec, `coax/lib/project/api-wire.coax`, and its descriptor oracle `api-profile.coax`; API and mobile use it. [Routes and bounds](../../docs/protocol/projects-api-v1alpha1.md). |
| `openagents/chat/v2alpha1/` | Durable rich conversation/turn/event contracts (profile `chat-turn`, initial consumer `durable-text`, #13619). Shared request/event codec and lifecycle rules in `coax/web/api/account-chat-turn-*.coax`. [Contract and current implementation status](../../docs/protocol/account-chat-turn-v2alpha1.md). Preserves frozen v1 transcripts. |
| `openagents/chat/task/v1alpha1/` | Immutable association between an owned chat turn and a native execution binding, authenticated report, router decision and actual SDK model offer (profile `chat-task`, #13620). [Contract and qualification limits](../../docs/protocol/chat-task-v1alpha1.md). |
| `openagents/router/v1alpha1/` | The delegation router ([spec](../../docs/router/README.md), profile `router`): `RouteRequest`, a coding task and what each connected computer reports (`Station`), and `RouteDecision`, which computer, coding agent, model and effort take it and why. One codec, `coax/lib/agent/router/wire.coax`, through the JSON mapper. Alpha: the router's command line reads and prints them, and no product surface carries them yet. Goldens: `coder/router-v1alpha1.json` |
| `openagents/api/v1alpha1/` | The HTTP API's refusal body as it ships, `{"error":"WORDS"}` (`ErrorReply`, profile `api-routes`, E11 #13250). One writer, `coax/web/api/api-wire.coax`; each route file's codec loads it. The spec's `openagents.api.v1` envelope is planned and differs. |
| `openagents/ops/service/v1alpha1/` | Service levels and alerts (profile `api-routes`, E11 #13250): the body of `GET /api/playtest/service-health`, the service-watch job's result and the alerts it hands SQL. One codec, `coax/web/api/service-wire.coax`, which `service.c` calls. |
| `openagents/cli/local/v1/`, `openagents/cli/dictation/v1/` | The CLI's local JSON reports (profile `cli-local`, C7 #13250): the agents and models inventories for desktop setup ([the JSON contract](../../docs/protocol/local-inventory-v1.md)), and dictation's event lines, final-only (`event.proto`) and streaming (`stream.proto`, [doc](../../docs/protocol/dictation-stream-v1.md)). Two codecs, `coax/lib/encoding/inventory-wire.coax` and `coax/lib/local/dictation-wire.coax`; the CLI writes through them and the Metaverse Engine's setup and Coder's terminal dictation read through them. Goldens: `coder/local-inventory-v1.json`, `coder/dictation-v1.json` |
| `openagents/ops/jobs/v1alpha1/`, `openagents/ops/email/v1alpha1/` | Scheduled jobs and email through the API (profile `api-routes`, E11 #13250): the bodies of `POST /api/jobs/<job>` and `POST /api/admin/email`. One codec each, `coax/web/api/jobs-wire.coax` and `coax/web/api/email-wire.coax`, which `jobs.c` and `email.c` call. Goldens: `verse/ops-routes-v1alpha1.json` |
| `openagents/coder/session_reader/v1/` | `coder.session-reader.v1` (profile `coder-session-reader`, C10 #13250): what `coder session-read`, the `coder_session_read` tool and `coder mcp` answer about another tool's conversations. One writer, `coax/lib/agent/observe/claude-history.coax`; [the contract](../../docs/protocol/coder-session-reader-v1.md). |
| `openagents/options/v1alpha1/` | New experimental data-class, limit, presence, unit and contract annotations. Numbers are provisional pending registry review. |
| `openagents/verse/doc/v1alpha1/` | A made realm's document (`aethyr.realm` version 1) and its edits: the bodies of save, undo and redo, their replies and the server's undo log (profile `verse-doc`, #13249). `metaverse/engine/editor/doc.coax` and `edit.coax` are the one codec; `verse/realm-document-v1.json` holds the stored bytes and hashes. `record.proto` is the realm's record beside it (#13250, E11 part 1): the bodies of `/realms/mine`, `/visibility`, a made realm's `/publish` and `/published`, and a realm route's refusal. `metaverse/engine/editor/record.coax` is their one codec; `verse/realm-record-v1.json` holds what the server answers. `route.proto` is what `coax/web/api/realms.c` writes itself (`page` on an SQL answer, the card's answer, the lines of a made realm); `coax/web/api/realm-wire.coax` writes it, with `verse/realm-wire-v1alpha1.json`. `builder.proto` is the builder's requests and its JSON answers (`metaverse/engine/editor/board.coax`, with `verse/realm-board-v1.json`). `edits.proto` is the edit routes' requests and answers (`metaverse/engine/editor/change.coax`, with `verse/realm-edits-v1.json`). `made.proto` is a made or forked realm's answer and a fork's body; `metaverse/engine/editor/made.coax` reads and writes them, with `verse/realm-made-v1.json`. |
| `openagents/verse/seat/v1alpha1/` | A seat in a running realm (profile `api-routes`, E11 #13250): the bodies of `POST` and `GET /api/playtest/seats`, `.../keep` and `.../close`, what the API sends the runner that holds a hosted seat's page, and the first line the runner hands the seat's own process. One codec, `coax/lib/media/realm_seat_wire.coax`; `coax/web/api/seats.c` calls it through `coax/web/api/seat-wire.coax` and the runner (`coax/web/agent/seat-runner.c`) through `coax/web/agent/seat-runner-wire.coax`. The CLI (`openagents realm play`) and the realm's YOUR AGENT pane load it. Goldens: `verse/realm-seat-v1alpha1.json` |
| `openagents/verse/packs/v1alpha1/` | A private pack's session (profile `api-routes`, E11 #13250): the body of `POST /api/metaverse/packs/<name>`. One codec, `coax/lib/media/pack_session_wire.coax`; `coax/web/api/verse_packs.c` writes through it (`coax/web/api/packs-wire.coax`) and the native host reads through it (`metaverse/engine/host/private-pack.coax`). Goldens: `verse/pack-session-v1alpha1.json` |
| `openagents/verse/common/v1alpha1/` | New bounded world reference. **No product consumer**: only `presence.proto` imports it. |
| `openagents/verse/presence/v1alpha1/` | New transient presence projection using engine geometry. No change to NIP-MV, REACH or realm wire. **No product consumer**: tests only. |
| `coder/`, `metaverse/`, `aethyrforge/`, `metaverse/engine/` | [JSON profiles and schemas](#json-profiles-and-schemas) for hand-packed frames and local records. |
| `registry.json`, `wire-allowlist.txt` | Every wire shape with its one codec, and what is not compliant yet. See [Register a wire shape](#register-a-wire-shape). |
| `third_party/lightninglabs/` | Byte-exact LND, Taproot Assets, Loop and Lightning Terminal release schemas, under their own packages/licenses. |
| `third_party/space/` | Recovered provider-neutral intermediate-key broker contract under its original namespace. |
| `compatibility/` | Immutable published descriptor/catalog baselines; new baselines do not replace earlier bytes. |
| `descriptors/` | Reproducible current owned/profile descriptor sets, including imports. |
| `migrations/` | Explicit engine-rename reader aliases, canonical IDs and transition rules. |

[modules.json](modules.json) is the registry of current module roots and
selected profiles; `scripts/proto.sh list` reports that inventory. Recovered
published schemas and their Nanopb `.options` retain their original contract.
New alpha contracts are prototypes, not stable APIs. Vendor roots are separate
modules; they never inherit owned namespaces or allocation annotations.

## JSON profiles and schemas

A second schema family lives beside the `.proto` files. `modules.json` does
not list it; [registry.json](registry.json) does, one row a file.

| Folder | What it holds |
| --- | --- |
| `metaverse/` | Wire profiles for hand-packed frames and records. A profile names each message, its fields in order, a value for each and the exact bytes those values make. `everglade-session-v7.json`, `everglade-latency-v1.json` and `orbit-session-v2.json` have a check that writes and reads those bytes through the codec. `npc-ask-v1.json` holds the NPC ask's bodies and answers (`openagents.verse.npc.v1alpha1`), checked through `metaverse/engine/talk/wire.coax` and posted to the API by `coax/web/api/test_npc.py`. `service-health-v1alpha1.json` holds the service levels' bodies (the health route, the watch job's result, the alerts handed to SQL and refusals), checked through `coax/web/api/service-wire.coax` by `service-wire-goldens.coax`, which `coax/web/api/test_jobs.py` also runs on a running API's bodies. `realm-document-v1.json` holds a made realm's document as the server stores it, a run of edits and, after each, the document, its SHA-256, the reply and the logged undo step; `metaverse/engine/editor/doc-goldens.coax` replays it through `edit.coax` and `doc.coax`, and `coax/web/api/tests/realm_doc_checks.coax` through the API's routes. `everglade2-combat-v2.json` pins Everglade II's guard and monster frames (`g2 g3 h2 h3`, through `metaverse/everglade/server/creature-wire.coax`) and the arrows (`F a d`, through `metaverse/engine/net/projectile.coax`), checked by `coax/web/room/combat-profile.coax`; `aethyr-transport-v1.json` pins the WebTransport framing, checked through `metaverse/engine/net/transport.coax` by `coax/web/room/transport-profile.coax`. `room-relay-v2.json` pins the relay room's own frames (`y j l m` and the clock's ping and pong), checked through `metaverse/engine/net/relay-wire.coax` by `coax/web/room/relay-profile.coax`. The Everglade II familiar profiles and `everglade-healers-kit-v1.json` are checked by `coax/web/room/familiar-profile.coax`: the kit through `metaverse/everglade/server/kit-wire.coax`, which the room and the page both load, the familiar frames through the room's codec (the page still has its own); `realm-save-aesv-v1.json` holds a realm save's AESV containers, the browser's record of two saves and the post bodies, checked through `metaverse/engine/state/save.coax` by `save-profile.coax`, with the API's validator held to the same containers by `test_player.py` ([doc](../../docs/protocol/realm-save-aesv-v1.md)); `everglade-edits-v1.json` holds Everglade's city edits (`eg-edit 1`): the published list, lists the reader corrects, malformed ones, the publish body and the API's answers, checked through `verse/everglade/edits.coax` by `edits-profile.coax` ([doc](../../docs/protocol/everglade-edits-v1.md)); `realm-spec-v1.json` names every line of a realm's spec (`GET /api/playtest/realms/<slug>`) and holds specs as the server answers them, read through `metaverse/engine/editor/spec.coax` by `spec-goldens.coax`; `realm-board-v1.json` names the builder's board and pick lines and holds the plan's, the pick's and the make's bodies with the server's answers, held through `metaverse/engine/editor/board.coax` by `board-goldens.coax`; `realm-lists-v1.json` names a realm's other text answers (the feature list, an ask's and a revision's answers, the panes, the proposals, the listed and made rows, the card's want), read through `metaverse/engine/editor/lists.coax`, `listed.coax` and `spec.coax` by `lists-goldens.coax`; `realm-seat-v1alpha1.json` holds a seat's bodies (`openagents.verse.seat.v1alpha1`: the open request, the grant, the account's seats, kept, closed, what the API sends the runner, and the runner's first line and refusals) as a running API and a running runner wrote them, checked through `coax/lib/media/realm_seat_wire.coax` by `coax/web/api/seat-wire-goldens.coax`, which `coax/web/api/test_room.py` also runs on a running API's bodies; `ops-routes-v1alpha1.json` holds what the email and jobs routes answered on a running API, checked through `coax/web/api/email-wire.coax` and `jobs-wire.coax` by `coax/web/api/ops-wire-goldens.coax`, which `coax/web/api/test_jobs.py` also runs on every body of a run; `pack-session-v1alpha1.json` holds a private pack's sessions and refusals as a running API answered them, checked through `coax/lib/media/pack_session_wire.coax` by `coax/web/api/packs-wire-goldens.coax`. |
| `coder/` | `local-inventory-v1.json` and `dictation-v1.json`, the CLI's inventories and dictation's event lines as real runs printed them, checked through `coax/lib/encoding/inventory-wire.coax` and `dictation-wire.coax` by `coax/lib/local/local-goldens.coax`; `repo-v1alpha1.json`, the repo service's bodies (`openagents.repo.v1alpha1`), checked through `coax/lib/repo/wire.coax` by `wire-goldens.coax`; `session-log-v1.json`, the session log's lines byte for byte, checked through `coax/lib/agent/session/log.coax` by `log-profile.coax`; `golemancy-v1alpha1.json`, the AI-call ledger's and the next-issue decision's lines, checked through `coax/lib/agent/ledger.coax` by `ledger-goldens.coax`; `stream-v1.json`, Coder's stream records' lines (reply-stream, observability v1 and v2, route v2), checked through `coax/lib/agent/session/stream.coax` by `stream-goldens.coax`; `agent-managed-v1alpha1.json`, the hosted runner's lines, event batches, end bodies, next answers and sealed credential, checked through `coax/web/agent/runner-wire.coax` by `runner-wire-goldens.coax`; and JSON Schemas for voice input; `session-reader-v1.json`, replies `coder session-read` printed and the transcripts it read (`coax/lib/agent/observe/session-reader-goldens.coax`); `microcoder-journal-ajr1.json` and `microcoder-prompt-v1.json`, Microcoder's journal frames and the bytes of its prompt (`coax/lib/agent/journal-profile.coax`, `coax/lib/microcoder/prompt-profile.coax`); `consent-memory-ledgers-v1.json`, the consent ledger and the memory log as the Coder CLI wrote them (`coax/lib/agent/engine/ledger-profile.coax`); `router-v1alpha1.json`, the delegation router's requests and decisions (`openagents.router.v1alpha1`), checked through the generated mapper and `coax/lib/agent/router/wire.coax` by `wire-goldens.coax` |
| `psionic/` | `systemone-json-v1.json`, the System One JSON contract: requests as they are sent (the contract's documented example and the request files Psionic's guard checks send), answers doors gave, and what `/api/v1/systemone` answers for each status it refuses with; checked through `coax/lib/systemone/request.coax` (the one writer), `answers.coax` (the one reader) and `refusal.coax` by `coax/lib/systemone/json-profile.coax`. `executor-v1alpha1.json`, canonical JCS golden bytes, SHA-256 digests and malformed/secret refusal fixtures for all 12 `openagents.executor.v1alpha1` and `openagents.executor-release.v1` wire contracts, checked through `psionic/lib/executor-wire.coax` by `psionic/lib/executor-wire-goldens.coax` ([doc](../../docs/protocol/executor-v1alpha1.md)) |
| `aethyrforge/` | JSON Schemas for the Metaverse Engine's local commands and records. `scene-session-v1.schema.json`, the app's session file, is checked through `apps/metaverse-engine-desktop/scene-session.coax` by `scene-session-profile.coax`; `npcs-v1.schema.json`, the authored NPC document, through `metaverse/engine/editor/npc-document.coax` by `metaverse/engine/tools/npc-document-profile.coax` |
| `metaverse/engine/` | `physics-lab-v1.json`, the lab's records, checked by `metaverse/engine/lab/physics-lab-profile.coax`; `player-appearance-v1.json`, a player's look, class and level (`aethyr.player.appearance.v1`: CC2, CC3, CC4, and CC1 read), checked through `metaverse/engine/character/character-appearance.coax` by `metaverse/engine/tools/appearance-profile.coax` ([doc](../../docs/protocol/player-appearance-v1.md)) |

Use a profile, not a `.proto`, for a hand-packed frame: hot netcode, and
bytes that are signed, hashed or stored. A profile with no check pins nothing,
so each file here needs a registry row with a `check`, or a line in
[wire-allowlist.txt](wire-allowlist.txt) until its step adds one.

## Register a wire shape

A wire shape is any set of bytes that leaves one program for another, or
that a program stores and reads back later: a message, a frame, a file, a
line in a log. [registry.json](registry.json) has one row for each.
`coax/web/tool.sh wire-check` fails when the tree has a shape the registry
doesn't know.

A shape is compliant when all four hold:

1. **Registered.** It has a row.
2. **One codec.** One Coax file writes and reads it. Every producer and
   consumer loads that file. C calls it through a generated unit
   (`coax/web/api/agent-wire-unit.c` is the model).
3. **Pinned.** A fixture in `protocols/proto/` holds exact bytes, and a check writes
   and reads them through the codec.
4. **Schema.** Its fields are in a `.proto` in a `modules.json` profile, or,
   for a hand-packed frame, in a JSON profile such as
   `verse/everglade-session-v7.json`.

To add a shape:

1. Write the schema: a message in a `.proto` under `openagents/` (add the
   file to a profile in `modules.json` and run `scripts/proto.sh generate`),
   or a JSON profile under `verse/`, `coder/`, `aethyrforge/`, `aethyr/`, `world/` or `psionic/`.
2. Write the one codec file. Import the descriptor with `#import_proto`
   where you can ([coax/proto.md](../../vendor/coax/coax/proto.md)).
3. Add the fixture and the check that compares the codec's bytes with it.
4. Add the row to `registry.json`:

   ```json
   {"id": "openagents.example.v1", "kind": "proto", "owner": "coder",
    "schema": "proto/openagents/example/v1/example.proto#Record",
    "codec": "coder/tui/example-wire.coax",
    "check": "coax/bin/coax test coder/tui/example-wire.coax",
    "step": "C1",
    "files": ["coax/web/api/example.c"]}
   ```

5. Run `coax/web/tool.sh wire-check`.

Row fields:

| Field | Meaning |
| --- | --- |
| `id` | The schema id on the wire (`NAME.vN`), or a short name for a shape with no id. An id that ends in `*` is a family: every id that starts that way |
| `kind` | `proto` (a `.proto` message), `profile` (a JSON profile), `event` (a [domain event](#domain-events)), `diagnostic` (a [diagnostic code](#diagnostic-codes)), `external` (a third party's format; we write no schema for it, and its `codec` folder is an anticorruption layer—the only place that parses the format, translating it into our own record type) or `local` (one program writes and reads it) |
| `owner` | The bounded context that owns the shape and may change it ([`docs/architecture/contexts.md`](../../docs/architecture/contexts.md)); one of the context slugs below. Its `codec` must live inside the owner's folders |
| `schema` | The `.proto` file, with `#Message` when you name one, or the profile file |
| `codec` | The one file that may write the id. A folder (ending in `/`) for a family or a third party's adapter |
| `check` | The command that ties the schema to the bytes. `proto` and `profile` rows need one |
| `step` | The compliance plan's step that owns the shape. `unaudited`: outside the areas the plan audited; the row only records where the id lives today |
| `files` | Other files the row accounts for: API route files and room files that carry the shape through the codec |
| `tests` | Tests, fixtures and oracles outside test folders that name the id. On an unaudited row, every other file that carries the id today |
| `keys` | Files that keep the record's text under the id as a storage key and pass it unread (a page host's `localStorage` key). Such a file may name the id as a whole string, never after a `schema` key |
| `sql` | SQL files that build the shape. List one only when a test holds it to the codec's fixtures |
| `status` | `pending`: the row names the shape and its intended codec, but its schema or check is missing; it needs a `shape ID` line in the allowlist. `no-consumer`: a published schema that no product file imports |

`no_frames` in the registry lists the room files that build and read no wire
bytes of their own.

Owning contexts (`owner` slugs, from [`docs/architecture/contexts.md`](../../docs/architecture/contexts.md)):

| Slug | Context | Owned folders |
| --- | --- | --- |
| `combat-rules` | Combat rules (SRD) | `metaverse/rules/srd/`, `metaverse/rules/srd/` |
| `characters` | Characters and progression | `metaverse/everglade/model/` |
| `world` | World and zones | `metaverse/everglade/world/`, `metaverse/everglade/server/`, `metaverse/everglade/client/` |
| `creatures` | Creatures and encounters | `metaverse/everglade/model/`, `metaverse/everglade/server/` |
| `items` | Items and economy | `metaverse/everglade/model/`, `metaverse/engine/session/ledger.coax` |
| `quests` | Quests | `metaverse/everglade/model/` |
| `room-session` | Room session and replication | `metaverse/engine/session/` (except `ledger.coax`), `metaverse/engine/net/`, `coax/web/room/`, `metaverse/everglade/shared/everglade-wire.coax`, `metaverse/everglade/shared/everglade-link-wire.coax` |
| `realm-authoring` | Realm authoring | `metaverse/engine/editor/`, `apps/metaverse-engine-desktop/`, `metaverse/web/worldbuilder*`, `coax/web/api/worldbuilder.c`, `coax/web/api/realms.c` |
| `identity` | Identity and auth | `coax/web/api/auth*`, `coax/web/api/account-settings*`, `coax/native/account-*`, `coax/web/api/agent-wire.coax`, `coax/lib/workos/` |
| `payments` | Payments and wallet | `coax-libs/pay/`, `coax/lib/bitcoin/`, `coax/lib/lightning/`, `coax/lib/lnaddr/`, `coax/lib/nostr/vault-wallet.coax` |
| `coder` | Coder and agents | `coder/`, `apps/coder-desktop/`, `coax/lib/agent/`, `coax/lib/boat/`, `coax/lib/boat/`, `coax/lib/microcoder/`, `coax/lib/gateway/`, `coax/lib/repo/`, `coax/web/repo/`, `coax/web/agent/` |
| `chat` | Chat | `components/zeron/`, `metaverse/web/chat.coax`, `coax/web/api/chat.c`, `coax/web/api/chat-history*`, `coax/web/api/account-chat*`, `coax/web/api/environment*`, `coax/web/api/router*` (the chat's route to the delegation router) |
| `projects` | Projects | `coax/web/api/private.c`, `coax/web/api/drops.c`, `coax/web/project/` |
| `nostr` | Nostr | `protocols/nostr/`, `coax/lib/nostr/` |
| `psionic` | Psionic and inference | `psionic/`, `coax/lib/systemone/`, `coax/web/api/inference.c`, `coax/web/api/mesh*` (the System One door) |
| `engine` | Engine (the Metaverse Engine) | `metaverse/engine/` (outside `rules/`, `session/`, `net/`, `forge/`) |
| `realm-tools` | Realm import tools | `metaverse/worlds/tools/` |
| `realms` | Realms with records of their own | `metaverse/worlds/haunt*` (Haunted House), `metaverse/worlds/home.coax` (the iOS home), `metaverse/worlds/icecream/` (Ice Cream's checks), `metaverse/worlds/gpu/` (the native realm host) |
| `splice` | SPLICEBOTS | `metaverse/worlds/splice-bots/` |
| `protocol` | Protocol (published language) | `protocols/proto/` |
| `toolchain` | Coax toolchain | `coax/` (outside folders owned by a narrower context) |
| `ops` | Analytics, email, jobs, access | `coax/web/api/analytics.c`, `coax/web/api/email.c`, `coax/web/api/jobs.c`, `coax/web/api/access.c` |

[wire-allowlist.txt](wire-allowlist.txt) lists what is not compliant yet.
It only shrinks: each step of the plan takes its lines out. A new line fails
unless it ends with a reason and an issue number (`# why (#1234)`), and a
line that no longer excuses anything fails, so the list stays true.

| Line | It excuses |
| --- | --- |
| `id ID FILE` | `FILE` carries `ID` though it is not the id's codec: a second encoder or a reader with its own parser |
| `codec ID FILE` | `ID`'s codec `FILE` lives outside its `owner` context's folders |
| `route FILE` | An API file with a `*_route` function whose bodies no row covers |
| `room FILE` | A room file with frames of its own that no row covers |
| `profile FILE` | A profile or schema file with no check |
| `proto FILE` | A `.proto` in no profile that still has to match what ships |
| `shape NAME` | A shape that is not compliant yet: a pending row's id, or a shape with no id or file of its own |

What `wire-check` reads as a schema id: a string that ends in `.vN`, either
after a `schema` key or, for a registered id, as a whole quoted string.
Comments, `#test` blocks, test folders (`tests/`, `fixtures/`) and files
named `test_*`, `*-check.*` or `*-checks.*` don't count.

## Domain events

A domain event is a `registry.json` row with `"kind": "event"`, an `owner`
context slug, a `schema` and one `codec` file.

- **Name.** `<context>.<aggregate>.<past-tense-verb>.v<N>`—three lowercase
  `[a-z][a-z0-9-]*` words separated by dots, a past-tense verb ending in `ed`,
  and `.v` with a positive integer, such as `everglade.character.levelled.v1`
  (where `<context>` equals `owner` or is a known context slug).
- **Evolution.** A change is a new id, never an edit in place.
- **Payload.** Events carry typed ids and no display text; the client words
  them.
- **Delivery.** Publish through an outbox in the same transaction as the state
  change; consumers skip a sequence number they have seen (`ledger_consume` in
  `metaverse/engine/session/ledger.coax`).
- **Tick boundary.** Inside the tick, the rules' ring log stays; events cross
  a context boundary only at a checkpoint or outbox flush.

### The first events

Both are in [`verse/everglade-events-v1.json`](verse/everglade-events-v1.json),
with one codec, `metaverse/everglade/model/events.coax`.

| Event | Outbox | Written when |
| --- | --- | --- |
| `items.item.granted.v1` | `verse.item_outbox` rows with `op = 'grant'` (`LedgerEntry` in `metaverse/engine/session/ledger.coax`) | The item ledger applies a grant |
| `characters.character.levelled.v1` | `verse.character_outbox` (migration 0176) | A stored character record's level rises: at a seat ticket, an accepted checkpoint, or a ledger operation's XP claim |

To read an outbox, ask for the rows after the last sequence you took
(`verse.item_outbox_since`, `verse.character_outbox_since`), and take a row
only when its sequence is the next one (`ev_take`).

An event's id begins with its owning context's slug (`items`, `characters`),
not with the game's name.

## Diagnostic codes

A diagnostic code is a `registry.json` row with `"kind": "diagnostic"`, an
`owner` context slug, a `schema`, a `check` and one `codec` file (#13429). An
engine answers `why ID` with one: the first link that failed in the chain
state, spawned, view, drawn, asset, collider, system. A cap the engine applied
at run time (a budget reached, a pack refused) is a code too.

- **Name.** `<owner>.diagnostic.<name>.v<N>`, such as
  `engine.diagnostic.draw-dropped.v1`. `<name>` is a lowercase
  `[a-z][a-z0-9-]*` word.
- **Evolution.** A code's number, link and retry are never changed, and a
  number is never used again. A changed meaning is a new id (`.v2`) with a new
  number.
- **Payload.** An answer carries the code, the field that decided, the
  expected and actual values, and whether a retry can help. It carries no
  advice in prose: the tool that shows it words the fix.
- **One set.** Agents (`coax drive why`), the editor's inspector, alerts
  (#13297) and crash buckets (#13379) name these codes, not free text.

A realm operation's refusal carries a code too: `realm-authoring.diagnostic.stale-revision.v1`
and seven more, in [`world/result-v1.json`](world/result-v1.json), with one
codec, `metaverse/engine/editor/op-result.coax` ([the result shape](../../docs/protocol/realm-result-v1.md)).

The codes are in [`verse/engine-diagnostics-v1.json`](verse/engine-diagnostics-v1.json),
with one codec, `metaverse/engine/agent/why.coax`. Check them with
`coax/web/tool.sh metaverse/engine/tools/why-profile.coax proto/verse/engine-diagnostics-v1.json`.

| Number | Code | Link | Retry | Means |
| --- | --- | --- | --- | --- |
| 1 | `not-in-state` | state | no | Nothing in the realm's state or content has this id. Fix the id, or author the thing. |
| 2 | `spawn-pending` | spawned | yes | It is in the state, and the world builds it at its next commit. Ask again after a frame. |
| 3 | `spawn-refused` | spawned | no | The world had no free slot for it. Remove something or raise the world's capacity. |
| 4 | `despawned` | spawned | no | It was in the world and was removed: defeated, opened or deleted. It comes back only by a reset or an edit. |
| 5 | `not-in-view` | view | no | It stands outside what the camera sees. Move or turn the camera. |
| 6 | `draw-pending` | drawn | yes | Its draw rows are older than the state. The next frame writes them. |
| 7 | `draw-dropped` | drawn | no | The draw list or its store was full, and it was left out. Draw fewer things or raise the limit. |
| 8 | `draw-hidden` | drawn | no | The realm or its host hides it now: a mode that doesn't show it, or a host that draws this kind itself. |
| 9 | `asset-loading` | asset | yes | Its mesh, texture or pack is still arriving. |
| 10 | `asset-failed` | asset | no | Its asset was fetched and refused, or the fetch failed. |
| 11 | `asset-missing` | asset | no | Its kind names no asset. |
| 12 | `collider-missing` | collider | no | It should block or be touched, and has no collider. |
| 13 | `collider-open` | collider | no | It has a collider that doesn't block now. |
| 14 | `system-pending` | system | yes | The system that moves it hasn't run since it spawned. |
| 15 | `system-paused` | system | no | The system that moves it is stopped: a mode, a pause or a budget. |
| 16 | `budget-hit` | runtime | no | A budget was reached and work was dropped. The line names the limit and how much was dropped. |
| 17 | `pack-refused` | runtime | no | A pack was read and refused. |

## Check and generate

The standalone tools use protoc 29.3 and Python protobuf 5.29.3, pinned in
[toolchain.json](toolchain.json). Install the official protoc distribution for
your platform, then set its path. No dependencies are downloaded by the check.

```sh
python3 -m venv /tmp/openagents-proto-tools
/tmp/openagents-proto-tools/bin/pip install -r protocols/proto/tools/requirements.txt
export PROTO_PYTHON=/tmp/openagents-proto-tools/bin/python
export PROTOC=/path/to/protoc-29.3/bin/protoc
scripts/proto.sh list
scripts/proto.sh check
scripts/proto.sh generate
coax/web/tool.sh wire-check      # every wire shape is registered; needs no protoc
```

`check` verifies recovery/vendor/snapshot hashes, compiles every module with
its original include roots, checks all published descriptor baselines,
compiles each consumer profile, tests alpha presence/bounds and the real legacy
catalog migration, and checks generated outputs for drift. It creates no
network connection or app/service. `generate` updates current descriptors and
`data/asset-profiles.pb` and the app's checked-in `Home.pb` resource; it never modifies `compatibility/`.

Profiles in [modules.json](modules.json) select roots plus transitive imports;
they do not fork schemas or change field meanings. Engine paths now live under
`metaverse/`; published namespaces and descriptor/profile identifiers retain their
registered spelling. Root-owned APIs compile separately from each upstream
vendor module, avoiding import-name collisions.

## Coax adoption

Coax has supported [`#import_proto`](../../vendor/coax/coax/proto.md) for selected proto3
descriptor closures since 0.4.0. It generates actual Coax typed wire views, presence,
oneofs, repeated iterators and bounded caller-buffer codecs. The
[Nostr alpha profiles](protocols/nostr/README.md) are exercised against real fixture
bytes, with native C ABI round trips and pinned protoc interoperability. This
is not a signed JSON/JWS parser, signature verifier or general NIP implementation.
The reduced iOS home now imports the `ios-home` descriptor profile. Generated
Coax codecs read `openagents.metareal.home.v1alpha1.HomeConfiguration` and write
existing `openagents.engine.v1.HudInvocation` messages; the former hand-written
wire reader/writer is removed. Screen admission stays in Coax and retains its
closed schema-1 policy. `metaverse/worlds/test_home.py` checks actual app resources,
strict rejection rules and exact invocation bytes against protoc. Native
sanitizer and simulator touch/rotation/resume tests cover the actual host path.
The descriptor parser, validator and source generator are checked Coax in
`coax/lib/proto/importer.coax`; fingerprinting is Coax in
`coax/lib/proto/fingerprint.coax`, and the wire runtime is Coax source. They
compile to C11 inside the Python-free bootstrap. The C++ importer bridge
supplies file I/O and requested buffer allocation, with no C++ parser,
generator or hash fallback. Neither normal compilation nor generated target
code needs Python/protobuf libraries. Explicit test/reference and schema
maintenance tooling remains separate.

Further domain adapters, platform consumers and live service parity remain
separate work. See the [importer contract](../../vendor/coax/coax/proto.md) for strict
duplicate/oneof policy, unsupported shapes and memory budgets, and the
[Coax Nostr plan](../../vendor/coax/coax/nostr.md) for crypto/client/authority integration.
No generated Nostr view substitutes for signed-original verification or
domain admission.

The Python alpha validator is a fixture/reference checker, not app admission.
Production consumers still need limits before untrusted allocation, recursive
privacy/unknown-field rules, authenticated owners, revisions and actual
transport parity. A decoded message never grants authority.

## Compatibility

Reserve retired names and numbers. Keep every frozen snapshot's bytes. Do not
change published types such as REACH's integer protocol field or common
`ArtifactRef.schema` string. New incompatible representations need new versions
and explicit adapters. Metadata ID migration is separately versioned from
protobuf field layout; no signature, old stored record or existing host
protocol is rewritten by a brand rename.

Additional domains follow the specification's dependency order and start as
alpha only when their source mapping and actual consumer are ready. Stable
JSON does not automatically make a new protobuf representation stable.
