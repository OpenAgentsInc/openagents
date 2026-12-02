# Every realm edits the same way

Build your own realm ([realm-builder.md](realm-builder.md)) gave a made realm a board, its owner's
settings and the ACCEPT/DECLINE cards. Every realm now has them (the settings, the board's switches and
placing now in the editor shell, #13506; the cards in the shell's agent strip, #13527): Everglade, Hecate's Cemetery, the
Grid, Fairy Forest, Dead Gears, Ice Cream Man, the Haunted House and every made realm. If you can
edit a realm, EDIT opens the same list in each one, FEATURES, with OPEN THE EDITOR under it;
everything else is edited in the editor shell (EDIT's panes are gone, #13530).

## Who may edit

The server decides, for any realm slug (`coax/web/api/migrations/0050_realm_edit.sql`,
`verse.edit_role`):

- **owner**: a made realm's maker (its player key or account), or a hand-built realm's owner account.
- **admin**: a site admin (`admins.conf`: logged in at /login, signed in at /api/admin/login,
  whose cookie reaches /api/playtest too, or signing with NIP-98; `realms.c` asks `admin_who` and
  passes the answer to SQL), or an account in the realm's admins.
- **visitor**: anyone else.

Each hand-built realm in `metaverse/web/realms.json` has an `edit` block: `owner` (an
account), `admins` (accounts), `tools` (the visitor tools its code honours), `things` (what may be
placed there) and `rows` (what its code can switch: `id`, `label`, `says`). The migration seeds
`verse.realm_rights` from it; `test_realm_rights.py` fails when the two disagree. A new hand-built
realm, or a new row, takes a migration that adds or updates its row.

Owners and admins switch rows, change the settings, place things at once and settle cards. A
visitor's thing, while BUILD is on, waits as a card. Everyone else gets 403.

## The routes

All under `/api/playtest/realms/<slug>`, for a made or a hand-built realm:

| | |
|---|---|
| `GET` | the spec, a line each: `role`, `owner 0/1`, `tool NAME 0/1`, `thing NAME`, `row KEY 0/1 LABEL`, `placed THING X Z YAW`, `waiting N` (owners and admins) |
| `POST /revise {prompt}` | talking or typing revises the board: the model answers under a schema whose enums are this realm's row ids (a made realm: the builder's catalogue), and its answer is the realm now. `?as=lines` answers the rows as lines |
| `GET /proposals`, `POST /proposals/<id>/accept\|decline` | the cards; ACCEPT places the thing as the owner's own world edit (one step of the world's undo log, #13515). The editor shell's agent strip reads and decides them (below, "A visitor's idea in the agent strip") |
| `GET /panes` | everyone: `lore WHO\|TEXT` and `quest GIVER\|ASK\|STEP\|STEP\|STEP\|REWARD`, a line each |
| `POST /lore {who, text}` | a character's lore (400 characters; `""` forgets it). The CLI's `realm lore` still posts it; the editor writes lore as a world edit (below) |
| `POST /quest {giver, ask, steps, reward}` | the quest a character gives, one each (`""` ask takes it away). The CLI's `realm quest` still posts it; the editor writes quests as world edits |

A made realm keeps the rows switched off in `made_realms.off`, so they can come back on.
Revisions are rows in `verse.realm_plans` (with its `slug`), under the builder's daily cap and its
one-a-player-every-2-seconds pace. No words are matched anywhere: the model picks under a schema.

## The layer

`metaverse/worlds/edit/edit.coax` (checks: `coax/bin/coax test metaverse/worlds/edit/edit_test.coax`). A realm keeps one
`RealmEdit` (`ed: [1] RealmEdit`) and wires small hooks:

- each frame: `redit_start(ed, SLUG)`, `redit_step(ed, time, width, height, dpr)`;
- input: `redit_key` (0 not ours, 1 used; the layer takes no typing, so `redit_typing` is false), `redit_pointer`;
- drawing: `redit_hud(ed, out, at, anchor)` draws EDIT in the box the realm gives and, open,
  FEATURES under it; the realm draws `plate_box[0..<plate_n]` with its own `plate`;
- actions: `redit_take_action(ed, outbox)` first in the realm's action (action 34: words for the
  editor's agent strip, below);
- the editor shell's realm steps: `redit_realm(ed, text)` for message 530 (`REDIT_MSG_REALM`), and
  `redit_asks_to(ed, world)` each frame, which reads the asks for the shell's model;
- the C face: `edit-face.h` (`edit_face_drain`, `edit_face_message`, and `EDIT_FACE_SHELL` for the
  editor shell, below).

The realm reads `redit_row_on(ed, "robots")` where its code draws the thing, `redit_tool(ed,
"map")` for a visitor's tool, `placed_*` for what was accepted, and `redit_changed(ed)` when the
server's answer changed it.

An owner's or admin's page reads the spec again every second (`REDIT_WATCH`), so a row switched
from the CLI (`openagents realm world-switch SLUG ROW off`), Coder or another tab shows up in about a
second. An unchanged spec changes nothing (`redit_same_spec`).

## The editor shell on a realm's page

A realm's board and settings are also a world (`/api/worlds/SLUG`, kind `realm`;
[world-edit-v1.md](../protocol/world-edit-v1.md), "A realm's world"). The page of a realm opened
with `?edit` by someone who may edit it shows the editor shell
(`metaverse/engine/editor/shell.coax`) over the realm (#13478):

- The layer follows the realm's world on the dev lane, its only lane
  (`metaverse/worlds/edit/realm-page.coax`, the module a made realm uses too, on
  `metaverse/engine/editor/world-follow.coax`): the world's state, then its content tables, then its
  events once a second. Any event, or a new spec, reads the state and the tables again. Requests carry the player's
  key (HTTP flag 8), since a maker with no account is known to a realm's world only by it.
- It tells the shell the board and the tools as two lists of switches (`editor.model.v1`:
  `atonce`, `list rows on Features`, `list tools on Tools visitors get`, a `sw` line each row).
- A press on a switch in the shell comes back as message 520, a `world.edit.v1` batch with one
  `cell` edit. The layer sends it as the page's own write. The realm's own SQL carries it out, so
  the refusals are the ones `/switch` gives, and the step can be undone and redone from the shell.
- The realm's code still reads `redit_row_on` and `redit_tool` from the spec, which the page reads
  again every second, so a switch made in the shell shows in the realm within about a second.
- The shell also shows the world's scripts table. A made realm runs those scripts; the other realm
  pages do not run them yet.

A page whose visitor may not edit, or that was not opened with `?edit`, asks the world for
nothing. The host opens the shell only when the page says the visitor may edit
(`coaxial_edit_own`), which is the role the realm's server gave in the spec. On the dev server
the host opens it for anyone, and the layer still follows the world only for an owner or admin. The world's server
decides every write again.

A realm's face adds one line, `EDIT_FACE_SHELL(ed(state))` (`edit-face.h`), which exports
`coaxial_edit_rev`, `coaxial_edit_model`, `coaxial_edit_model_len` and `coaxial_edit_own`.
`edit_face_drain` sends the world's one request beside the layer's. Dead Gears, Fairy Forest, Ice
Cream Man, The Grid (`newland`), Haunted House (`realm`), Hecate's Cemetery (`villa`) and
Watchtower have it. A made realm (`myrealm`) follows its world itself, with the same module.
Everglade's page does not: its board belongs with its own world (#13477).

Placing is an edit too (#13506). The world's `kinds` and `things` tables are what the realm places
and what stands; the shell lists them, selects one (521), takes it away (a `despawn` batch) and adds
some (523, `add KIND COUNT`), planned with `metaverse/engine/editor/place.coax` from where the player
stands. Each realm hands that spot over every frame with `redit_here(ed, x, z)` (Dead Gears, Fairy
Forest and Hecate's Cemetery do; a made realm calls `rp_here` itself). See
[world-edit-v1.md](../protocol/world-edit-v1.md), "Placed things", for the IDs and the one undo log.

So the layer's own SETTINGS pane is gone, and a tap on a FEATURES row switches nothing: the rows and
the visitors' tools are switched in the shell. FEATURES shows OPEN THE EDITOR, which opens this page
again with `?edit`. The layer's own placing
(`redit_place`, which posted to `/place`) is gone; no realm called it.

A row switched, the visitors' tools and a thing placed are world edits only (#13514): the routes
`/switch`, `/settings` and `/place` are gone (migration 0194). The layer's voice switch reads the
world's revision and sends a `cell` edit of the `rows` table (`redit_world_ask`); a made realm's
BUILD sends a `spawn` through its world follower, and its UNDO and REDO take the newest step this
page made from the log it went to (the world's for places, the realm document's own for saves; with
none of its own, the realm's own log first). The CLI's are `realm world-switch`, `realm world-tools`
and `realm world-place`. Whether a spawn or a despawn may stand (owners and admins, 200 things, 40 m
on a made realm and 400 m on a hand-built one, a made realm's 64 changes) is
`coax/web/api/realm-place-policy.coax`; SQL only writes the rows (0193). Everglade has no realm
world, so its board's voice switch has no route until its board moves into its own world (#13477).

What was left of the layer's EDIT, and where each went (#13515). With all of it moved, the EDIT pane
is gone (#13530): the layer's one button, EDIT, opens FEATURES (the board's rows and OPEN THE
EDITOR) with no tabs over them.

| Item | Becomes | State |
|---|---|---|
| A visitor's proposal | a pending world batch the owner accepts in the shell's agent strip | built: a visitor's spawns on the realm's world are kept as cards (202, `rpp_propose`: building on, fewer than 50 waiting), and ACCEPT is the owner's own spawn in the world (0195). A world UNDO of it takes the thing away; the card stays decided. Each card is a turn of the agent strip (#13527, below) |
| The asks (ADD, revise, DELETE, a document) | tools of the shell's agent strip: `ask`, `revise`, `unask`, `unrow`, and a document opened first | built (#13528): below, "The asks and the voice in the agent strip" |
| The realm's voice (HOLD TO TALK, the selector) | the agent strip's composer, with Talk | built (#13528): a spoken switch is a `switch` step, a `cell` edit of the rows table; show and look are tools of the turn |
| A character's lore and quests | content tables of the realm's world and `cell` edits, as the rows are | built (#13526): the world's `lore` and `quests` tables, a row edited whole by its cell `*` (`verse.edit_lore`, `verse.edit_quest`; one step of the world's undo log), and the shell's Characters card for the character the player is by. The layer's LORE and QUEST panes are gone. Left: the CLI's `realm lore` and `realm quest` still post `/lore` and `/quest`, and those routes stay until they move |
| YOUR COMPUTER, YOUR AGENT | Settings, This machine, beside the local agents' switch | built (#13529): "Your computer" below, and docs/metaverse/realm-seat.md "The agent pane" |

### A visitor's idea in the agent strip

The layer's EDIT has no IDEAS pane (#13527). A visitor's proposal waits for the owner in the editor
shell instead:

1. The realm's page (`metaverse/worlds/edit/realm-page.coax`) reads `GET .../proposals` for its owner and
   admins only: after the world's tables, after any event of the world, and every 5 seconds, since
   a proposal is no world event. The server answers `""` to anyone else.
2. It tells the shell each card as a `card ID X Z THING` line and a `from WHO` line of the model
   (`editor.model.v1`, [editor-model-v1.md](../protocol/editor-model-v1.md)). The shell's Agent
   button says how many wait ("Agent: 2 ideas wait").
3. The shell tells the conversation in its foot the same lines in the world it hands over
   (`world.turn.v1`, [world-turn-v1.md](../protocol/world-turn-v1.md)).
4. The conversation (`metaverse/web/chat/chat-ideas.coax`) shows each card as a turn: "Visitor
   ab12 proposes a barrel", where it would stand, and ACCEPT and DECLINE. ACCEPT posts
   `.../proposals/ID/accept` as the owner. The server carries it out as a spawn in the realm's
   world, one step of its undo log, under its rules, and the world's next event brings the thing
   to the page and the shell. DECLINE posts `.../decline`. The turn then says what came of it:
   "Accepted: the barrel is in the world.", "Declined: the barrel.", "Someone already decided that
   one." (409), or the server's refusal in its own words.

A made realm knows its maker by the player key, so the conversation's asks to
`/api/playtest/realms/` carry `X-Verse-Player` as the page's own do (`coax/web/dom-host.js`).

## The asks and the voice in the agent strip

The asks and the realm's voice are the editor's agent strip now (#13528,
[world-turn-v1.md](../protocol/world-turn-v1.md)). The layer's EDIT has no ADD, DELETE, revise,
document picker or HOLD TO TALK.

- The page tells the shell the realm's asks in its model (`asks`, `q`;
  [editor-model-v1.md](../protocol/editor-model-v1.md)). The layer reads them once the page follows
  its world (`redit_asks_to`), and again after each change and each new spec, so an ask made from
  the CLI or Coder shows too.
- The shell tells the strip's conversation the realm's lists and asks with every turn
  (`world.turn.v1`: `l`, `w`, `asks`, `q`). An agent on your computer reads them in words, with the
  names of its realm tools (`realm_ask`, `realm_revise`, `realm_ask_delete`, `realm_row_delete`,
  `realm_world_switch`). A hosted turn plans with the same tools as typed steps: `switch`, `show`,
  `ask`, `revise`, `unask`, `unrow` and `look`.
- A hosted turn's realm steps come back from the shell as message 530, a step a line. The layer
  sends each, in order, as its owner's own request (`/asks`, `/revise`, `/asks/ID/delete`,
  `/rows/KEY/delete`, `/look` with the frame drawn), and writes what came of it as action 34: words
  the browser host shows in the strip as the agent's answer.
- To add from a design document, attach it to the world (the shell's Files pane) and ask the
  strip. The model opens the attachment, then adds an ask for each feature or change it asks for.
- The strip's composer has **Talk** where the page has a voice. Talk holds the page's voice for
  the strip: what you say is sent as a message and the answer is spoken. Which tools a spoken
  message uses is the model's typed answer under the turn's schema, so no words are matched.
  A spoken switch is a `switch` step: a `cell` edit of the rows table, the edit a switch in the
  shell makes (#13514).
- "Show" means the shell's own panes: Files, Scripts, Code, Revisions and Assets.

The server's routes for asks and looks are the same; only who calls them changed. The look route
(`POST /api/playtest/realm/<slug>/look`, migration 0105) takes the question and HTTP flag 32
(`coax/web/HTTP.md`): the host adds the next frame drawn, as base64 JPEG at most 1024 wide, to the
body's `image`. Gemini answers from the picture in one to three sentences, `200 {edit: "chat",
reply}`. Looks are paced and counted with voice edits; the picture is never stored.

## The realm's voice

Every realm with rows takes its owner's and admins' voice, not only Everglade (migration 0106,
openagents#12643). `POST /api/playtest/realm/<slug>/edit {sentence}` serves any realm with
`verse.realm_rights` rows or a made realm (its rows are its board: `verse.edit_made_board`, keyed
by `verse.edit_key` as the board is). A realm without a voice catalogue gets the shared verbs
only, under a typed enum:

| Verb | Fields | What the page does |
| --- | --- | --- |
| `switch` | `row`, `on` | switches the row (`redit_heard`, then a `cell` edit of the rows table, #13514) |
| `show` | `panel`: edit, settings, ideas, close | opens or closes that pane; one already open stays open. Settings and ideas open the editor |
| `look` | | asks again at `.../look` with the frame on screen |
| `ask` | | puts the words on the realm's list (`POST .../asks`) |
| `chat` | `reply` | the answer, said as it is |

A realm with a catalogue (Everglade) keeps its own verbs and prompt; `ask` is only for a realm
without one. A fork speaks with its base's catalogue and switches its own rows. Who may speak is
checked as for edits: a site admin, or the realm's owner or admins by `X-Verse-Player`
(`verse.edit_may`, made realms included).

The selector's route still serves Everglade's own voice edits (`everglade-voice.coax`), which hand
its answer to `redit_heard(ed, word, row, on, pane, out)`. The other realm pages no longer call it:
their owners talk to the agent strip (above). `redit_heard` and `redit_switch` stay for those
callers and for a made realm's spoken commands for screen readers.

FEATURES is all EDIT opens (#13530): the board's rows, below, and OPEN THE EDITOR. A visitor's
proposal waits in the editor's agent strip (#13527).
Your computer and Your agent are in Settings, This machine (below, "Your computer").

Lore and quests (ff-panes, migration 0055; #13526): a realm says, each frame, which of its
characters you are by (`redit_near(ed, key, name)`), and the layer hands it to the realm's world
page (`rp_near`). The editor shell then shows that character's lore and quest as a card of fields
(Lore, Asks, Step 1-3, Reward); Enter in one saves the character's whole row as one world edit, so
one UNDO takes it back. EDIT by a character opens the board. A realm that plays them calls
`redit_read_panes_too(ed)` and reads `redit_lore(ed, key)`, `redit_quest(ed, key)` and
`redit_quest_part(ed, q, part)`; the layer reads `/panes` again when the world's lore or quests
change. Fairy Forest is the first (metaverse/web/fairy/fairyquest.coax):
its creatures know their lore when you talk to them, and give their quests when you come near.

## What each realm can switch

Only what its code really switches; a feature that something else needs (Everglade's people and
quest board, a game's creatures, Dead Gears' support engineer, whom the fight's rules reach for) is
not offered (migration 0052 took the engineer's row back off).

| Realm | Rows | Visitor tools | Placed |
|---|---|---|---|
| Everglade | flock, floats, undergrowth, daycycle, guards (off: the watch never gives chase), invincible (off by default; on: the owner and admins take no harm, visitors still do) | map (its page honours no BUILD since #13506: placing is a world edit, an owner's or admin's) | crate, barrel, bench, fence, stall |
| The Grid (the homepage's module walked, `newland-walk.coax`; 0082) | walkers (everyone else walking it), names (each project's name over its tree); EDIT left of HOME, under GALAXY on a phone | | |
| Hecate's Cemetery | flight (off: a visit starts at the gate), fireflies, trail, tips, others | | |
| Fairy Forest | sparkles, grass, ridges | fly (her wing beats in the air) | |
| Dead Gears | alarms, radar, sparks (EDIT pauses the fight) | | |
| Ice Cream Man | minions, weapons (at once: minions off melts the enemy ones), backrooms (from the next house); EDIT shows while a card is up | | |
| Haunted House | others, sounds, scares, chat; on a phone the open pane has the screen to itself | map (the big map), voice (VOICE) | |
| a made realm | its features (the builder's catalogue) | build, fly, jump, map, talk, voice | the builder's things |

## Everglade

Everglade's own edit mode (everglade-edit.coax: the hotbar, UNDO, REDO, ORIGINAL, picking and
moving things, HOLD TO TALK voice edits) stays; the layer's EDIT stands where its EDIT was and opens
both, the board and SETTINGS under EDIT and the hotbar along the bottom. DONE closes both. The
board is typed there (TYPE IT): Everglade's HOLD TO TALK is its voice edits. The realm's owner and
admin accounts get edit mode as a site admin does, and the server lets them publish its world
(player.c: a hand-built realm's world routes). A visitor gets no edit mode: its BUILD
(each thing sent as a card through `redit_place`) went with the layer's own placing (#13506). Everglade
has no world of its own, so its page tells the shell no cards. A card still waiting from before
then is decided with `openagents realm accept everglade ID` or `decline`; the server settles it
(`verse.edit_decide`), and the page no longer puts it into the city by hand (#13527). Its owner and admin
accounts make voice edits (HOLD TO TALK, `/api/playtest/realm/everglade/edit`, npc.c) as a site
admin does; theirs are paced and counted under their key's hash.

## What you asked for: the feature list

FEATURES, all EDIT opens in every realm, lists the board's rows (what the realm's code
switches; the editor shell switches it, #13506), each IN IT or NOT IN IT YET, and OPEN THE EDITOR.
A list too long for the pane says how many more the editor has. The asks live in the editor's agent
strip (#13528, above): it adds, revises and deletes them, and a hosted turn sees each ask's state.

The server keeps the list per realm, for its owner and admins only (`migrations/0078_realm_asks.sql`,
`verse.realm_asks`). An ask goes the way talking to the board always went: the model answers under
a schema whose enums are this realm's rows (a made realm's: the builder's catalogue), under the
builder's daily cap and pace, and no words are matched anywhere. What the answer changed is kept
with the ask, each changed row as it was before and after (and a made realm's ground and time).

| | |
|---|---|
| `GET /asks` | `ask ID applied\|waiting\|removing ask\|remove WORDS`, newest first; `""` for a visitor |
| `POST /asks {words}` | ADD: lines `ask ID applied\|waiting`, `plan N`, then the board's rows |
| `POST /asks/<id>/delete` | DELETE an ask: `{deleted, reverted}`, or `{state: removing}` for one built in code |
| `POST /rows/<key>/delete` | DELETE a board's row: `{deleted}` (a made realm), or `{ask, state: waiting}` (a hand-built one) |
| `POST /asks/<id>/done {commit}` | a site admin (an agent signing NIP-98): built in code, or its code taken out |
| `POST /asks/doc {name, data}` | a design document: a line for each thing it asks for (below) |

How DELETE cleans up:

- **An applied ask**: each row it changed that is still as it left it goes back to what it was
  before (a hand-built row's entry leaves `realm_edit.switched` when it had none; a made realm's
  feature it added leaves `features` and `off` altogether), and the ask is deleted. A row changed
  again since belongs to that later change and is left alone.
- **A waiting ask** (NOT APPLIED: the realm's code can't do it yet): it is deleted.
- **A made realm's row**: its feature is data, so it leaves the realm's `features` and `off` at
  once, and an ask whose only change it was goes with it.
- **A hand-built realm's row** is code: it is switched off now and a `remove` ask waits ("Take out
  ..."). The agent that takes its code out (and the row out of `realms.json` and `realm_rights`, in
  a migration) marks it done with the pushed commit, and the ask is gone. DELETE on that remove ask
  instead puts the row back on.
- **An ask built in code** (marked done with its commit): DELETE makes it REMOVING; its code comes
  out the way it went in (reverting that commit, with tests), and done with that commit removes it.

`POST /asks/doc` (the CLI's `openagents realm ask SLUG --doc FILE`) sends a design document, .md, .txt, .pdf or .docx, at
most 360 KB: `POST /asks/doc {name, data}` (migrations/0080_realm_docs.sql). The server takes its
text out (a .docx's `word/document.xml`, inflated with zlib; a PDF goes to the model as itself),
and the model answers the board as an ADD does, naming every feature or change the document asks
for, each with the feature (or row) that makes it. Each becomes its own line on the list: APPLIED
with just what it changed (so its DELETE takes back only that), or NOT APPLIED, waiting for code.
What the answer changed that no line names is one more line ("The rest of NAME"); a document that
named nothing still waits as one line. The answer: `doc N A applied W waiting`, then the rows.

`metaverse/worlds/SKILL.md` ("Asks waiting on code") is how an agent works the waiting ones.

## Your computer

Your computer lets a world's owner build it with their own Coder, on their own computer, with their
own Claude Code or Codex login (openagents#12640, #12642, #13529). It is in Settings, This machine,
beside the local agents' switch, with Your agent under it (docs/metaverse/realm-seat.md "The agent
pane"). Both show once someone is logged in. It works the same on a desktop and a phone browser.

A job builds in the world Settings was opened from. The world's editor opens Settings as
`/settings/models?world=ID`, and the request (`thread.run {text, realm}`) names that world. Settings
opened from /chat names none: Your computer still pairs and forgets, but says "Open Settings from a
world's editor to ask Coder to build in it." and takes no request, and Your agent offers no Start.

What the owner sees, one view at a time:

| View | What it says and does |
| --- | --- |
| Unpaired | "On your computer, run:" `coder host` (Copy), then a field for the key it shows, and Pair. |
| Asking | "Allow this browser on your computer", with `coder host allow` (Copy) and this browser's name ("Chrome on Mac"). Cancel takes the ask back. |
| Allowed | Whether the computer answers, a field for a request, Send, and Forget this computer (a second tap within 4 s). |
| Denied, expired | What happened, Ask again, or another computer. An ask lasts ten minutes. |
| Not answering | "Your computer isn't answering. On it, run:" `coder host`; a request already sent waits. |
| Running | What was asked, the job's steps as they come, and Stop. |
| Stopped, failed, done | What was asked, its steps, the reason a job failed, and New request. |

The world's own page reloads by itself as the job's edits land.

How it works:

- `metaverse/worlds/edit/computer.coax` is the state and nothing else (checks:
  `coax/bin/coax test metaverse/worlds/edit/computer_test.coax`). `rc_next_op` names the one request to send
  next; `rc_reply` reads the computer's answers as plain lines from the wire.
- `metaverse/web/machine-web.coax` draws Your computer and Your agent with the kit on the mono
  skin. Settings holds it as a module of its own (`k_module`, `data-module`): `dom-host.js` loads
  `machine-web.wasm` into that node only when Settings, This machine is drawn, so chat-web's own module
  stays small, and the module stops when its node leaves the page.
- `metaverse/worlds/edit/computer-wire.coax` is its own wasm unit, linked beside machine-web (its signing
  tables are computed at compile time, so `build.sh` builds `machine-web.wasm` with
  `COAXIAL_RUN_STEPS=250000000`). It keeps this browser's key, signs NIP-42 AUTH for
  `wss://relay.openagents.com`, and seals each request with the NIP-HOST browser codec
  (`coax/lib/nostr/host/browser.coax`) as a kind 3188 private artifact for the computer, NIP-44
  encrypted, after subscribing to its reply's mailbox. A reply counts only when it opens for this
  key, is signed by the computer the owner pasted, names our request and event, and answers our
  operation. Asking the same thing again within 50 s resends the exact signed event. Checks:
  `coax/bin/coax test metaverse/worlds/edit/computer-wire.coax --library --run-steps 250000000 --only "wire: "`.
- `metaverse/web/machine-web-face.c` moves the bytes: the record in IndexedDB (namespace
  `openagents.computer`, key `browser`: the browser's secret key, the grant, the computer's key and
  the ask; a browser paired before keeps its pairing), the relay socket, the browser's random bytes
  and the clock. `coax/web/dom-wire.js` gives a module those imports; `dom-host.js` loads it only for
  a module that imports them. The socket opens only while the browser is paired, asking or forgetting.

The operations are NIP-HOST "Browser device grants" (`nostr/nips/openagents/NIP-HOST.md`):
`browser.request {key, label}` to pair, `browser.status {request}` while asking and, once allowed,
every 20 s to check that the computer answers; `thread.run {text, realm}`, `thread.read {thread,
after}` every 1.5 s while the job runs, `thread.stop {thread}`, and `browser.forget`. Only the person
at the computer allows a browser; the browser never makes a code. A request unanswered for 15 s
means the computer isn't answering. A refusal that says the browser's grant is gone (revoked,
stale, expired) pairs again.

To try it against a computer on this machine, open Settings with `?relay=ws://localhost:PORT`. The
wire takes only that form; any other `relay=` keeps `wss://relay.openagents.com`. The headless check
plays the whole flow in Chrome (no window opens) at 1440×900 and 390×844: pair, allow, a job's steps,
a reload, and Forget. It is a Coax tool on the DevTools library (`coax/web/computer-flow.coax`). It
opens Settings from a world on staging with this checkout's chat-web and machine-web modules swapped
in, holds the page's writes in the browser, reads Your computer's view from its group's `data-state`
(`MW_VIEWS`) and presses the page's own buttons. Run it from the repository's root:

    nostr/relay/build.sh /tmp/relay && /tmp/relay --listen 127.0.0.1 --port 7777 --url ws://localhost:7777
    OPENAGENTS_NIP_HOST_RELAY=ws://localhost:7777 CODER_HOME=/tmp/host-home coder/tui/coder.sh host --engine echo
    coax/web/wasm.sh metaverse/web/chat-web.coax metaverse/web/chat-web-face.c /tmp/b/chat-web.wasm
    COAXIAL_RUN_STEPS=250000000 coax/web/wasm.sh metaverse/web/machine-web.coax metaverse/web/machine-web-face.c \
      /tmp/b/machine-web.wasm metaverse/worlds/edit/computer-wire.coax coax/lib/crypto/entropy.coax
    CODER_HOME=/tmp/host-home BROWSER=/usr/bin/true coax/web/tool.sh computer-flow ws://localhost:7777 /tmp/b [SHOTS_DIR]

`--local` runs the same flow with nothing remote (#12640). This checkout's pages are served by
`local-origin`, and the flow answers every `/api` request itself. The world's spec is a local file,
read again on every request, with the owner's lines after it. Other reads get 404 and writes get
204. With `coder host --engine claude` and a stand-in `claude` (`coder/tui/claude_standin.coax`,
which edits that file the way the realm tool does), it also checks three things. The job's edit lands
in the world Settings named: the spec's revision goes up by one. That world's own page shows it: the
made realm's revision, `realm_probe` 2, is the spec's. And Stop stops a long job while it runs. No
Claude or Codex login is used:

    nostr/relay/build.sh /tmp/relay && /tmp/relay --listen 127.0.0.1 --port 7777 --url ws://localhost:7777
    printf '#!/bin/sh\nexec %s/coax/web/tool.sh %s/coder/tui/claude_standin.coax "$@"\n' "$PWD" "$PWD" > /tmp/bin/claude && chmod 755 /tmp/bin/claude
    printf 'realm\nname Pine Test\nground forest\ntime day\nrev 1\nfeature trees pine 6\n' > /tmp/spec.txt
    PATH=/tmp/bin:$PATH CLAUDE_STANDIN_SPEC=/tmp/spec.txt OPENAGENTS_NIP_HOST_RELAY=ws://localhost:7777 \
      CODER_HOME=/tmp/host-home coder/tui/coder.sh host --engine claude
    coax/web/wasm.sh metaverse/web/myrealm.coax metaverse/web/myrealm-face.c /tmp/myrealm.wasm
    coax/web/tool.sh local-origin --listen 47999 --api http://127.0.0.1:9 --module /tmp/myrealm.wasm
    CODER_HOME=/tmp/host-home BROWSER=/usr/bin/true coax/web/tool.sh computer-flow ws://localhost:7777 \
      --local http://127.0.0.1:47999 /tmp/spec.txt /tmp/b [SHOTS_DIR] [--require-hardware]

What a job from the browser may do is decided on the computer. `coder/tui/host_grants.coax`
holds the grants. `coax/lib/agent/engine/ceiling.coax` holds the read ceiling with the realm tools, under which
a shell command or a file write is refused, and the refusal shows as a step. Both are `#authority`
with no surviving mutants. On Codex the ceiling is also a read-only sandbox.
