# Build your own realm

You create and edit realms in the OpenAgents Metaverse Engine, the engine they run on
([the names](../naming/2026-11-12-metaverse-rename.md)).

The step after the Haunted House. When the house's quest is done, BUILD YOUR OWN REALM
(`realm.coax`, `BTN_OWN`) opens https://openagents.com/realms/new. The visitor says or types
the world they want, the page shows it as a short board with a checkbox per feature, and
MAKE IT makes a realm from only the checked features at `/realms/<slug>`, with no deploy,
and takes them into it.

## The flow

0. **Setup.** Before the prompt, a few questions one at a time, each with big tap choices (or the
   keys 1 to 6), SAY IT (TALK as a toggle; the words go to `POST /api/playtest/realms/pick
   {field, words}`, where the model picks one of that question's words under a schema of just
   those words, or "none") and SKIP (the model picks from the prompt):
   - 2D (side-on) or 3D;
   - the camera, 3D only: third person, first person or top-down. The owner asked for "first,
     second or third person"; second person isn't a game camera, so it's top-down instead;
   - the art style: low poly, painterly or flat;
   - the ground: meadow, forest, desert, snow, stone, beach;
   - the time of day: day, dawn, dusk, night.
   What you do there (explore, build, quest) isn't asked: there are no quests yet, and building is
   the board's own VISITORS CAN row. The answers go with every plan and MAKE IT as fixed fields
   (`setup {camera, style, ground, time}`; 2D is the side camera, 3D with no camera chosen is
   third person). The model is told they are fixed, and its board is held to them. The board shows
   the setup in a line with CHANGE, which goes through the questions again with its answers shown.
1. **Prompt.** TALK is a toggle (a tap or Space): it shows LISTENING and the words as they are
   heard; the next tap closes the microphone and sends them as one prompt. A pause between
   sentences doesn't send; four quiet seconds after words do, and 25 s with nothing heard closes
   it. The microphone is open only while TALK is on (`coax/web/voice.js` "on"/"end"; other realms
   keep push to talk). The page's `data-voice="haunted-house"` reuses that route of the
   voice host, facing "Realm builder" so the host leaves the turn to the page). The heard words, or
   typed ones (TYPE IT), go to `POST /api/playtest/realms/plan?as=lines`. What is typed wraps onto
   up to four lines (the field grows upward, its end in view), so a long prompt can be read back on a
   phone before SEND; a plan that fails (refused, unreached, too slow) puts typed words back in the
   field to send again.
2. **Board.** The server asks Gemini (`OA_BUILDER_MODEL`, default `gemini-2.5-flash` with its thinking off (0060: a board in 1 to 2 s; a try cut off at 3.5 s is tried once more), Vertex first,
   like the NPCs) under a fixed JSON schema built from the catalogue. It keeps only catalogue
   features with catalogue values and writes each row's words itself (`verse.builder_label`), so the
   board says only what the engine will build. No keyword matching: the model picks, the schema and
   the catalogue bound it.
3. **Toggles.** A tap checks a row on or off. Talking again sends the words, the plan and the
   switches: the model revises that board.
   Every revision says so: "Saved. The board shows it now.", or "Saved. The board already had all
   of that." when the board came back the same.
   Nothing asked for is dropped (0079): the planner names every thing asked for in `asked`, each
   with the feature that makes it or none, and each with none stays on the board as a `want THING`
   line, under ASKED FOR, NOT IN IT YET, marked NOT APPLIED YET (at most 24, carried through every
   revision). Every thing asked for is named, not only the main ones, and each says whether its feature
   draws it as asked (`same`, 0083): one a feature only stands in for (crows for owls, a pond for a sea)
   is a `want` line too, beside the stand-in. Each thing is said twice (0088): `said`, their words, and
   `thing`, the same without words about mood (friendly, cosy, spooky), so "friendly owls" drawn as owls
   never also stands as a wanted line. A whole place (a farm, a village, a cove) is feature `place`, wanted only when
   the features on the board don't make it; two kinds of animal are two herds. `coax/web/api/eval-builder.sh` scores forty prompts with a judge
   model (the share of things asked for that the board shows or lists, 100% the rule; the share drawn as
   asked; and wanted lines that repeat a drawn thing, 0 the rule). Each asked thing a feature draws
   also says `missing` (0092), the part of it the board does not draw as asked; its line still wanted
   is that part only, and none when it is empty ("a koi pond" drawn as a pond wants "koi"; "a giant
   tree" beside A giant tree wants nothing). A thing no feature draws (`none`) is wanted whole.
   Round 3 (2026-10-31, 0092), the forty prompts with the Gemini judge on a throwaway database:
   before (origin/main, 0089) 98.5% covered, 72.1% drawn as asked, 17 wanted lines repeating a
   drawn thing; with the new things, mist and `missing` for places only, 98.5%, 75.0% and 29; with
   `missing` for every drawn thing, 99.0%, 75.6% and 17. What still fails: a stream planned as a
   medium river, a lake as a frozen pond, and whole places the realm's name already says
   (cyberpunk city street, candy land, harbour town), which the judge counts as drawn.
   MAKE IT puts each on the realm's feature list as a waiting ask
   (`docs/metaverse/realm-edit.md`, "What you asked for"), where an agent can build it.
   OR DROP A DESIGN DOCUMENT (`coax/web/docs.js`, action 31) sends a .md, .txt, .pdf or .docx to
   `POST /api/playtest/realms/plan/doc?as=lines {name, data, setup}` (migrations/0080): the server
   takes its text out (a .docx's `word/document.xml`, inflated; a PDF the model reads itself) and
   the planner plans the board it describes, the same way.
4. **Make.** MAKE IT makes exactly what the board shows: words still typed are sent first, and
   while words said or typed are on their way to the planner it waits for that board, then makes
   it ("Making it once your last words are on the board."). MAKE IT sends `{plan, on: [...]}` to `POST /api/playtest/realms?as=lines`. The server
   takes the plan's stored board (the page never sends features, only switches by index), keeps the
   checked rows, makes the world `made-<slug>` owned by the player key (or the account), and writes
   `realms/<slug>`, `realms/<slug>/index.html`, `index.md` and `realms/made-slugs.txt` into the
   site's bucket (`drops_site_write`). The page then navigates there.
5. **In the realm.** `/realms/<slug>` loads `/realms/built`'s module (`myrealm.coax`) for the slug,
   which reads `GET /api/playtest/realms/<slug>` and lays the realm out from the slug.

## The catalogue (what the engine builds today)

`verse.builder_catalogue()` in `coax/web/api/migrations/0048_realm_builder.sql`:

| Feature | Values | Built from |
|---|---|---|
| land | hills, mountains, cliffs, floating, island, volcano | hills, snow-capped mountains or cliffs round the edge; a floating island (sky past its edge, small islands floating beyond); the sea all round; a volcano glowing and smoking on the skyline (0088) |
| building | cabin, barn, windmill, lighthouse, castle, tower, market, shop, saloon, temple, ruins, pagoda, longhouse (up to 4, one of each) | a log cabin, a red barn, a windmill whose sails turn, a banded lighthouse with its lamp lit, a stone castle (walls, a gate, four roofed towers, a keep), a stone tower, three market stalls ("A market of stalls"), a shop with an awning, a saloon behind a false front, a stepped temple, broken columns (0088); a pagoda of three red storeys under tiled roofs curling up at their corners, and a longhouse, long and low under a steep turf roof (0092) |
| water | small, medium, large; pond, river, frozen, lava | a pond, a bending river across the land, ice or glowing lava, drawn by `myrealm.wgsl` (0088) |
| trees | round, pine, dead, mixed, palm, blossom, autumn, acacia; 3 to 20 | the fixture pack's tree (dead: no leaves, tinted; blossom: pink; autumn: orange and red); palms built of a leaning trunk and fronds (0088); acacias, a forking trunk under two flat slabs of crown (0092) |
| bigtree | round, pine, dead | one giant tree standing alone, four times a tree's size (0083) |
| rocks | 2 to 16 | the fixture pack's rock |
| plants | fern, flower, mushroom, cactus, crystal; 4 to 24 | ferns; flowers on stems; mushrooms that glow after dark; cacti with arms; glowing crystals (0088) |
| lanterns | gold, orange, red, green, blue, violet, white; 4 to 16 | lights in cages on dark posts, a pool of light each after dark |
| flock | crow, bat, owl, parrot, gull, dragon, fairy, firefly, butterfly; 1 to 12 | wings circling low ahead of whoever walks (owls: tawny, broad, slow, a round pale-faced head; 0083); a dragon high and wide; fairies, fireflies and butterflies flit low, fairies and fireflies glowing (0088) |
| props | crates, barrels, wagon, fence, camp, campfire, boat, bridge, signpost, well, treasure, graves, tumbleweeds, statue, fountain, wall, wreck, dock (up to 8) | the fixture pack's props (two wagons: "Wagons"); a campfire with its light, boats on the water (sails at sea), a bridge across the river, a well, a chest and gold, gravestones, rolling tumbleweeds, a stone statue (0088); a fountain (a stone basin, water and glowing jets), a stone wall with a gap, a shipwreck (a broken hull on its side, ribs and a mast) (0092) |
| character | a name and a role (up to 4) | a figure (metaverse/engine/anim/figure.coax, drawn bone by bone as round cones: myrealm-shapes.coax) with its name and role |
| house | white, red, blue, green, yellow, brown, grey; small to large; 1 to 5 | walls, a gabled roof, a door and lit windows (0065); a small one is "a cottage" (0092) |
| herd | bison, deer, horse, sheep, goat, cow, pig, wolf, fox, dog, camel, chicken, dinosaur, elephant, giraffe, monkey, squirrel; 1 to 10; up to two herds (10 animals in all) | animals roaming their own patches of the land and stopping to graze (0079); elephants with trunks, tusks and big ears, giraffes with long patched necks, monkeys with pale faces, squirrels with bushy tails (0092) |
| mist | (on or off) | mist lying low over the land: the haze starts at once, four times as thick, and greys the horizon (0092; `uniforms[RAY_AT + 11]`) |
| dwellings | tepee, tent, hut; 1 to 8 | a camp, doors to its middle: tepees of hide on crossed poles, ridge tents, round thatched huts |
| village | 3 to 8 people | its people walking about the dwellings or the house (with neither, a few cottages round a well): plain figures in everyday colours, never a caricature |
| enclosure | stone, wood, palisade, hedge; small, medium, large | walls all round the middle with a gateway north and south: masoned stone with a coping, a rail fence, sharpened logs, or a clipped hedge (0097; see "The site") |
| centre | fountain, statue, well, campfire, tower, stones, tree, pond | the one thing in the very middle (0097) |
| layout | square, garden, clearing, ring, village | how the rest stands round the middle: paved flagstones, beds inside the walls, trees round open ground, a ring, or cottages round a green (0097) |
| path | stone, earth | flagstones or a trodden track from where you start through the middle (0097) |
| tool | build, fly, jump, map, talk, voice | what visitors may do (below) |

Cameras (`verse.builder_cameras()`, 0049; the spec's `camera` line, `myrealm.coax`):

| Camera | What you see | Controls |
|---|---|---|
| third | behind you and above (the first one built) | W/S walk, A/D turn, a drag turns |
| first | at eye height (1.6 m), your figure unseen | W/S walk, A/D turn, a drag looks round, up and down; on a phone the left thumb walks and the right looks |
| top | 17 m up and 10 m south of you, a fixed angle, north up | W/A/S/D, a thumb or a drag walk that way |
| side | 2D: side-on, orthographic (12 m tall, tilted 8° so the ground shows), a lane through the realm | A/D walk, W or Space jumps (always); trees and characters stop you, and you jump onto rocks, crates and barrels |

Palettes (0079, the spec's `palette` line): natural, pastel (pale and soft), vivid (bolder) and
muted (greyed); `myrealm.coax` tints every piece, the sky, the horizon and the ground with it, and
a pastel realm's textures are lifted pale in `myrealm.wgsl` (`paletted`) so wood and hide read soft.
An ask about colours, ground, time, style or camera is the setup (`asked` feature `setup`, 0081),
never a line still wanted.
A realm's revision in edit mode sets it too, and an ask's DELETE puts the one before back.

Grounds: meadow, forest, desert, snow, stone, beach. Times: day, dawn, dusk, night. Styles:
lowpoly, painterly and flat (photoreal is not built yet, so it is not offered). A painterly or flat
realm draws with `metaverse/worlds/style-preset.coax`: painterly is `STYLE_PAINTERLY`, flat is
`metaverse_style_flat(FLAT_GARDEN, tier)`, each at the realm's time of day (`metaverse_style_at`) and the
phone tier under 600 CSS pixels wide; `myrealm.wgsl` carries `metaverse/worlds/style.coax`'s functions
(`build.sh` splices them). Low poly draws as before.

## The site

A place built round a middle, such as a courtyard, walled garden, fort, village square or
clearing, is planned as one site (`0097_builder_layout.sql`, `myrealm-site.coax`). The planner
writes four typed features: `enclosure`, `centre`, `layout` and `path`. Each carries its kind in
its own `kind` field, because one enum of every variant over about 90 values is refused by the
model API with a 400. Holding a board copies `kind` into the feature's variant. A thing in the
middle is the centre only: the same thing as a prop, a tower building, a big tree or a pond is
dropped when the board is held.

The page lays the site out as follows:

- The middle stands in front of where you start. With walls, you start 7.5 m inside the south
  wall, so the camera 6 m behind you is inside too, and you face the centre.
- Walls are six segment colliders with gateways south and north. You walk out of either gate.
- Inside the walls only small things stand (under 0.75 m), so nothing large blocks the yard. The
  gateways, the open ground round the centre and the path stay clear.
- A layout draws what it promises even when nothing else was asked: a garden's beds and
  blossom trees, a clearing's ring of trees, a ring of low stones.
- A dock runs from the shore nearest you out over the water, with a boat tied to it.
- A realm without these features lays out exactly as before: the seeded draws are unchanged.

The layout eval scores what is laid out, not what the planner said. Run it with:

```sh
coax/web/api/eval-builder.sh --layout PLANS --set tune   # plans and makes each realm on a throwaway api
coax/web/tool.sh realm-layout-eval PLANS --why          # lays each spec out as the page does and scores it
```

`coax/web/api/eval_layout.tsv` holds 10 tuning prompts and 14 held-out prompts. Never tune on the
held-out set. The checks are: walls round the middle (48 of 64 rays meet a wall within 15 m), the
centre present and in the walls' middle (or in front of where you start), each layout's own
check, the path, the water, the dock, and that every realm is playable (you start clear and can
walk to the edge).

| Set | Before (0096) | After (0097) |
|---|---|---|
| Tuning, 10 realms | 45%, 19 of 42 checks | 100%, 42 of 42 |
| Held out, 14 realms | 49%, 27 of 56 checks | 95%, 53 of 56 |

Before, no realm had walls round its middle (0 of 12) and only 1 centre of 21 stood in the
middle. The held-out misses after: a stockade's lookout tower was planned as a building, not the
centre, and a standing-stone circle in a pine clearing was planned as a ring, not a clearing.

## Ownership and settings

- The owner is the player key that made it (`verse.worlds.owner_player`), or the account once the
  guest logs in: signing in moves a key's worlds to the account, so a guest claims their realm by
  logging in.
- Every rule is in SQL. `GET .../realms/<slug>` says `owner 1` only to the owner.
- SETTINGS (owner only, one pane): the tools visitors get. `POST .../<slug>/settings {tools}`; anyone
  else gets 403. The realm shows a tool's button only while it is on.
- BUILD: the owner's thing goes in at once. A visitor's (only while build is on) becomes a proposal.
  The owner sees N WAITING, and each card shows who, what, where and the count before and after,
  with ACCEPT and DECLINE (`POST .../proposals/<id>/accept|decline`; decided once).
- TALK: E by a character (within 3.5 m), or a tap on one, opens the talk: type and press Enter,
  BYE or Esc ends it, as walking 8 m away does. The question goes to the character chat Everglade's
  people use (`POST /api/playtest/npc/ask` with `realm` the slug; its memory of the player across
  visits), and the character knows the realm (its ground, time, features, the other characters) and
  the lore its owner wrote in EDIT. With TALK off a visitor gets no talk, and the server refuses them
  too (403, `migrations/0061_realm_talk.sql`); the owner always talks.
- VOICE (with TALK): HOLD TO TALK in the talk. The page's `data-voice="made-realm"` (realms.json's
  built, copied onto every made realm's page) is the voice host's route; holding faces the
  character, so the host leaves the turn to the page, which asks the character and hands the answer
  back to be spoken (`coax/web/voice.js` actions 7, 8 and 9).

## The document: revisions, moves, save, publish, fork

A made realm is a versioned document (`aethyr.realm`, version 1; `migrations/0093_realm_documents.sql`).
`GET .../<slug>/doc` answers `{doc, sha256}`; the spec carries `rev N`, `published N`, `listed 0|1`,
`from SLUG REV|NAME` for a fork, `moved ENTITY X Z` per moved entity and, for the owner, `undo N`.

Visitors see the revision published, not the latest save (`migrations/0094_realm_live_and_undo.sql`).
Making or forking a realm publishes its first revision. After that the owner's edits (saves, rows
switched, things placed, cards settled, revisions by talking) make new revisions that only the owner
and site admins see until PUBLISH. A visitor's spec, `/doc` and fork are all of the revision
published. Under the realm's name the owner reads which version is live and whether theirs differs:
"LIVE: VERSION 3", "LIVE: VERSION 3. NOT PUBLISHED: 5" or "LIVE: VERSION 3. NOT SAVED".

In the realm, the owner gets a row over the tools, each control shown only when it applies: MOVE
(the nearest thing: a tree, a rock, a prop, a building, a lantern, a house or a thing placed; a tap
picks another), PUT IT HERE (in front of you, further for a big thing; refused where any of it would
be in a rock or another thing, in the water or off the ground), UNDO, SAVE and PUBLISH; anyone who
may make realms gets FORK. Moves are `metaverse/engine/editor/edit.coax`'s typed operations with undo in the
page, and this browser keeps unsaved moves across a reload of the same revision. Every edit the
server keeps is one undo step too: with no unsaved moves left, UNDO asks `POST .../<slug>/undo`,
which puts back the revision before the newest step (64 steps kept).

| | |
| --- | --- |
| `POST .../<slug>/save {rev, moved}` | the owner; 200 `{rev, sha256}` the next revision; 409 `{error: "changed since", rev}` when the realm changed since `rev`; 400 a bad move (at most 64, `feature:index`, within 40 m) |
| `POST .../<slug>/publish {rev, listed?}` | the owner; 200 `{published, rev, sha256, listed}`; 409 a stale `rev` |
| `POST .../<slug>/undo {rev}` | the owner; 200 `{rev, undo}` the revision before the newest step, kept as the next revision; 409 a stale `rev` or nothing to undo |
| `POST .../<slug>/fork {name?}` | a copy at this revision, owned by you, `forked_from {slug, rev}`, named "NAME Fork"; `?as=lines` answers `slug`, `path`, `page` |

Each revision is kept in `verse.realm_revisions` with its hash.
A realm made or forked by a tool (the `verse-automation` cookie or `X-Verse-Automation`) is
unlisted: `noindex` and off `/og`'s rows. `coax/web/tool.sh editor-journey URL [--phone]` walks
the whole maker journey (make, move, undo, play, reload before saving, move a thing that isn't a
tree, save, reload, build and undo, publish, fork, the original unchanged), and checks that a visitor
gets the revision published.

## Limits

`OA_BUILDER_DAILY_CAP` model calls a day site-wide (3000), one plan per player every 2 s,
`OA_BUILDER_PER_DAY` realms a player a day (12), 200 placed things a realm, 50 waiting cards.
Made-realm slugs never take a built-in realm's address (`verse.builder_reserved`).

## Analytics

The builder's page is `realm-builder`: `builder-prompt` (via voice or typed, its length only,
revise), `builder-board` (rows, rows on), `builder-toggle` (feature, on), `builder-describe` (chars), `builder-make`,
`realm-made` (slug, page). The made realm's page is `realm-made`: `realm-enter` (slug, owner), `realm-talk-open` (owner), `realm-talk` (owner, voice),
`realm-setting`, `realm-place`, `realm-decide`. The team and admins are filtered out as on every
playtest page.

## Releases

Made realms live only in the bucket. `upload.py` never removes `realms/made-slugs.txt` or a listed
realm, and `release.sh` never copies staging's made realms over production's. `/realms/built`
(with no slug, a small realm of its own) and `/realms/new` have goldens.

## Files

`metaverse/web/builder.coax`, `builder-face.c`, `builder.wgsl`, `realms/new/`;
`myrealm.coax`, `myrealm-face.c`, `myrealm.wgsl`, `realms/built/`; `coax/web/api/realms.c`,
`migrations/0048_realm_builder.sql`, `0049_realm_builder_setup.sql`, `test_realm_builder.py`.

## Composition (myrealm-shapes.coax)

What was asked for stands where a first-time visitor sees it from where they start, on a phone
too: buildings, a hamlet, the giant tree and a camp take the headline places ahead of you
(`SLOT_A`, left and right, then straight ahead further off, then wider), and herds the near places
between you and them (`NEAR_A`). The ground has its own look whatever was asked: tufts of grass,
clumps of flowers and a few stones (dry tufts on sand and stone, stones on snow), broad patches of
warmer and cooler ground, and soft hills on the horizon (a floating island instead has islands in
sight and clouds at its edge). None of it is a feature or a listed line. People and animals are
metaverse/engine/anim/figure.coax rigs drawn bone by bone as round cones (myrealm.wgsl `round_vertex`); owls are
round with pale faces, three of them perched on the giant tree's branches; the rest are owl-sized
(about a metre of wing, broad plain plates tapering to a rounded tip). Owls and every other bird
but a dragon and the low fliers circle a round placed inside the view from where you start, on a
phone and a desktop alike, in front of the buildings rather than behind them (`owl_home`), climbing over anything that stands under or ahead of them (`roofs_out`,
a grid of how high what stands reaches), so they never fly into a building. A forest ground is a
wood (`wood`): trees either side of the first buildings, framing them, and a ring round the realm
with the view ahead kept open; a jungle (a forest with a temple, parrots or palms) is denser, with
palms, hanging vines and ferns at the trees' feet. Parrots are drawn round like owls: a body, head, beak, eyes, long tail and two-coloured wings. The palette sets the
sun's colour and the sky's mood (pastel rosy, vivid deep blue and golden light, muted grey haze),
and the day sky has drifting clouds.
