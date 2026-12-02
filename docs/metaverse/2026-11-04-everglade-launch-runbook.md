History: see metaverse/everglade/ARCHITECTURE.md.

# Everglade multiplayer launch runbook (2026-11-04)

This runbook takes Everglade multiplayer from tonight's deploy hold to a
launch with real players. It covers the deploy order, the capacity change for
#12717, the production checks to run after each step, the rollback for each
step, and the steps only the owner can do.

Epic: #12718. Spec: `docs/metaverse/2026-11-03-everglade-multiplayer-spec.md`.
All times are Chicago time.

## Before you start

- Run everything from a clean worktree of `origin/main`, never from the main
  checkout:

  ```sh
  cd ~/work/openagents
  git fetch -q origin
  git worktree add ../openagents-launch origin/main
  cd ../openagents-launch
  ```

- Every `gcloud` call uses the automation account:

  ```sh
  export CLOUDSDK_CONFIG=$HOME/work/.secrets/gcloud-sa-config
  ```

- Never print the seat-ticket key or a session cookie. The tools that need
  the key read it from Secret Manager into their own environment.
- One person runs each step. The lead runs `release.sh`.

### Local failure qualification before a release (#12842)

Before release authorization, run the four bounded local `mmo-fault-v2`
slices and the loopback pair `--faults` slice from the
[fault matrix record](../verification/2026-11-05-mmo-fault-matrix.md#repeatable-local-and-pre-release-qualification).
Use the candidate's source-identified native image and page artifacts, retain
their hashes and complete stdout/stderr, and stop on any failed assertion,
timeout or truncated report. The slices exercise scratch Postgres/API,
commit/reply crashes, ownership and deploy overlap, failed readiness, saturated
posters, slow clients and real browser reconnect/partial snapshots. Each
command has a deadline below 15 minutes; run them individually.

This local qualification accompanies the existing mandatory presentation-drift
gate owned by #12778. Preserve passing evidence when its exact source/profile
inputs are unchanged. It requires no production credentials or deployment.

### What production runs at the time of writing (2026-11-03, 20:30)

| Service | Live revision | Built from |
| --- | --- | --- |
| `oa-api` | `oa-api-00106-rll` | `978ef4f4c1` (includes migration 0118) |
| `oa-room` (shard 1) | `oa-room-00037-4kj` | `1fee391fc9` |
| `oa-room-2` to `oa-room-6` | `oa-room-K-00016-*` (listed under rollback) | `1fee391fc9` |
| Pages | release `978ef4f4c1` | `978ef4f4c1` |

Check these again before step 1, since another agent may have shipped since:

```sh
gcloud run services describe oa-api --region us-central1 --project openagentsgemini \
  --format='value(status.latestReadyRevisionName,spec.template.spec.containers[0].env)' \
  | tr ';' '\n' | grep -E 'oa-api-|OA_BUILD_SHA'
for k in 1 2 3 4 5 6; do s=oa-room; [ $k -gt 1 ] && s=oa-room-$k
  gcloud run services describe $s --region us-central1 --project openagentsgemini \
    --format='value(metadata.name,status.latestReadyRevisionName,spec.template.spec.containers[0].image)'
done
```

Write the revisions down. They are your rollback targets.

### What ships tomorrow

- **oa-room:** everything since `1fee391fc9` in `coax/web/room/` and in the
  page code the room links (`metaverse/web/`). This includes:
  - `4a3156c965`: events, levels and the Warlock's new spells.
  - `86808a350c`: a player's silent socket gives way to their new one.
  - `6a846432d2`: 256 players in 16 rooms hold, and a host stall no longer
    leaves seats 300 ms behind.
- **Pages:** everything since `978ef4f4c1`. This includes the abilities'
  batch 3 page half (`e73b4503a9`, `1fee391fc9`), the BLOCK smoke probes
  (`f696d556cb`), and the room-lost and rooms-full messages (`efdc754452`).
- **API:** nothing since `978ef4f4c1` at the time of writing. Migration 0118
  is already live. Step 1 is a no-op unless the check below finds new API
  commits or you take the capacity change (step 4).
- **API, added 2026-11-04 (#12719):** progress saves by revision, with
  migration 0119 (`0119_progress_revisions.sql`) and the new Coax policy
  `progress-policy.coax`, which `deploy.sh` compiles with the others. Step 1
  is no longer a no-op: deploy the API before the page release (step 3). The
  order is safe both ways (an old page names no revision and keeps working; a
  new page against the old API falls back to the old rule), but API first
  means the new pages save by revision from their first load.
- **API, added 2026-11-04 (#12762, #12763, #12764):** room chat moderation,
  with migration 0121 (`0121_room_chat_moderation.sql`). A kicked player's
  chat line is refused (403 `kicked`), blocked words in a chat line are masked
  with asterisks, and checks of one `pair-` mark read each other's lines. Its
  page half (the waiting-lines row, the KICKED note, wrapped lines) ships in
  step 3. Either order is safe: an old page treats the 403 as a sent line, and
  a new page against the old API never sees one. Deploy the API first so the
  kick holds in chat from the first new page.

- **API and oa-room, added 2026-11-04 (#12793, #12794):** room vitals count
  as saved only when the API sends a receipt, and WANTED is the room
  server's. Migration 0124 (`0124_room_vital_receipts.sql`) adds the
  operation table and `room_vitals.wanted_by`. The migrations to run are
  0119, 0121, 0122, 0123 and 0124. Ship oa-room (step 2) as soon after the
  API as you can: an API with 0124 signs `w1` to `w5` into the ticket of a
  player whom a new room saved as WANTED, and an old room refuses that
  ticket. Until step 2 lands no room writes WANTED, so no ticket carries it.
  A new room against an old API is safe: it takes the old `{"kept":N}`
  answer as saved. See [What a crash may lose](#what-a-crash-may-lose).

## Step 1: API

### Check what would ship

```sh
LIVE=978ef4f4c1   # OA_BUILD_SHA from the check above
git log --oneline $LIVE..origin/main -- coax/web/api
git diff --name-only $LIVE origin/main -- coax/web/api/migrations
```

If both are empty, skip to step 2.

### Check that every new migration is additive

The API applies each migration it doesn't find in `schema_migrations`, in
name order, when it starts. Read each new file in full, then run:

```sh
for f in $(git diff --name-only $LIVE origin/main -- coax/web/api/migrations); do
  echo "== $f"; grep -n -iE 'drop |truncate|delete from|rename|alter .* type|not null' "$f" | grep -v '^\s*--'
done
```

Additive means it only adds tables, columns (`ADD COLUMN IF NOT EXISTS`, with
no `NOT NULL` lacking a default), indexes, or `CREATE OR REPLACE FUNCTION`.
Stop and ask the owner before you deploy anything that drops, renames,
truncates or deletes.

The grep flags two lines in 0119, and both are expected:

- `ALTER FUNCTION verse.api(...) RENAME TO api_0057` renames a function, not
  data. Every migration that adds routes wraps `verse.api` this way (0010,
  0011, 0015, 0057).
- `rev bigint NOT NULL DEFAULT 0` and `marked boolean NOT NULL DEFAULT false`
  have defaults.

0119 keeps every save's bytes. It sets existing saves to revision 1 and
brings any save time later than now back to now. `DROP TRIGGER IF EXISTS
progress_count` drops only the trigger that the same file creates on the
next line.

The grep flags one line in 0121, and it is expected: `ALTER FUNCTION
verse.room(...) RENAME TO room_0110` wraps the 10-argument `verse.room` the
same way, guarded so that a second run skips it. 0121 adds functions only and
changes no table.

0124 adds a table, a nullable column and a function. The grep flags nothing.
Page-written WANTED rows stay in the table; a ticket ignores them because
their `wanted_by` is empty.

### Deploy

```sh
coax/web/api/deploy.sh
```

This deploys staging, runs staging's smoke, deploys production with the same
image, and runs production's smoke. It stops on the first failure.

### Checks after step 1

1. **Smoke:** `deploy.sh` ran it. It passes when the script ends without an
   error.
2. **Directory:** this prints `{"realm":"everglade"` followed by the
   instances:

   ```sh
   curl -s https://openagents.com/api/playtest/rooms/everglade | head -c 300
   ```

3. **Fan-out:**

   ```sh
   coax/web/tool.sh coax/web/room/fanout-check.coax https://openagents.com 17 5
   ```

   It passes when it prints the holding line and exits 0. That means all 17
   guests sat, instance 1 filled to 16 before instance 2 opened, the rooms
   list shows each instance on the shard its bots reached, and the list is
   empty once the bots leave.

4. **Progress by revision (#12719):** this prints `200 0` and then `409`:

   ```sh
   K=$(curl -s -X POST https://openagents.com/api/playtest/player -H 'Content-Type: application/json' -H 'X-Verse-Automation: launch-check' -d '{}' | sed 's/.*"key": *"\([^"]*\)".*/\1/')
   curl -s -X POST https://openagents.com/api/playtest/join -H "X-Verse-Player: $K" -H 'X-Verse-Automation: launch-check' \
     -H 'Content-Type: application/json' -d '{"email":"launch-check@example.com","how":"email"}' > /dev/null
   curl -s -o /dev/null -w '%{http_code} ' https://openagents.com/api/playtest/progress/launch-check/main -H "X-Verse-Player: $K"
   curl -s https://openagents.com/api/playtest/progress/launch-check/main -H "X-Verse-Player: $K" | grep -o '"rev": *[0-9]*' | grep -o '[0-9]*$'
   B=$(python3 -c 'import base64,zlib; h=b"AESV\x02\x02launch-check"; print(base64.b64encode(h+zlib.crc32(h).to_bytes(4,"little")).decode())')
   curl -s -o /dev/null -w '%{http_code}\n' -X POST https://openagents.com/api/playtest/progress/launch-check/main -H "X-Verse-Player: $K" \
     -H 'Content-Type: application/json' -d "{\"bytes\":\"$B\",\"rev\":0}"
   curl -s -o /dev/null -w '%{http_code}\n' -X POST https://openagents.com/api/playtest/progress/launch-check/main -H "X-Verse-Player: $K" \
     -H 'Content-Type: application/json' -d "{\"bytes\":\"$B\",\"rev\":0}"
   ```

   The first save from revision 0 is kept (`200`), and the second, still from
   0, is a `409`. If the second also answers `200`, the API is still on the
   old rule: roll back the page release too, and check the deploy.

5. **Vitals receipts and WANTED (#12793, #12794):** a page can't save
   WANTED. This prints `403`:

   ```sh
   K=$(curl -s -X POST https://openagents.com/api/playtest/player -H 'Content-Type: application/json' -H 'X-Verse-Automation: launch-check' -d '{}' | sed 's/.*"key": *"\([^"]*\)".*/\1/')
   curl -s -o /dev/null -w '%{http_code}\n' -X POST https://openagents.com/api/playtest/room-state -H "X-Verse-Player: $K" \
     -H 'Content-Type: application/json' -d '{"wanted":0}'
   ```

   After step 2, each shard's minute log has a `room: vitals posts` line.
   `failed` and `retried` rise while the API is down, and `players unsaved
   now` returns to 0 once it is back. `given up` and `evicted unsaved` stay
   at 0; anything above 0 is lost progress.

### Rollback for step 1

```sh
gcloud run services update-traffic oa-api --region us-central1 --project openagentsgemini \
  --to-revisions oa-api-00106-rll=100
```

Use the revision you wrote down. An additive migration stays in the database
after a rollback, and the old API ignores what it doesn't use. Don't write a
reverse migration under time pressure.

After 0119, a rolled-back API still saves progress: 0119 sends a save from an
older binary to the rule before 0119 (later by time wins), and the trigger
still gives it a new revision. While rolled back, a device's fast clock can
win again, as before #12719.

## Step 2: oa-room on all six shards

```sh
git pull -q --rebase origin main
coax/web/room/deploy.sh
```

`deploy.sh` first asks each shard's `/api/room/sK/health` for its world
events running. If any shard has a raid under way with players in it, the
script stops with `room: shard K has N world events running: not deploying`.
Wait for the raid to end, or set `OA_ROOM_DEPLOY_FORCE=1` to deploy anyway.

It builds one image and deploys it to `oa-room` and `oa-room-2` to `oa-room-6`
one shard at a time. Each shard must answer its health before the next is
replaced, so only one shard's rooms restart at once.

Before it replaces a shard, the script drains it (#12797). The shard stops
taking new seats, and the API's directory places nobody on it. It waits up to
`OA_ROOM_DRAIN_WAIT` seconds (300 by default, 0 with `OA_ROOM_DEPLOY_FORCE=1`)
for a raid under way to end. Then it shows every player `RESTARTING · BACK IN A
MOMENT`, and their pages join again on another shard about a second later. It
saves every seat's HP, XP and WANTED, and its health says `drain done` once the
API has them all. The script prints `room: shard K drained` and deploys the new
revision. That revision takes traffic only after its startup probe, `GET
/ready`, answers: the room's start check held, the realm's world came from the
API, and a room's world was built from it. Run the API deploy first: the rooms
name their process generation in the directory reports (`OA_ROOM_DIR_GEN=1`),
which needs migration 0133. It then checks the load
balancer rules,
and runs its own checks through `wss://openagents.com`, retrying for up to
5 minutes while the rule reaches every edge. Those checks are the room load
(4 players), `relay-check` (normal and slow), `sim-check`, `bridge-check`,
`rejoin-check`, the 32-player everglade load, the rooms list, every shard's health, `fanout-check`
with 17 guests, and the relay's p95. It ends with
`room: deployed IMAGE behind wss://openagents.com/api/room/`. Any other ending
is a failure.

Every page connected to a shard reconnects when its revision changes. Since
`efdc754452`, a page says LOST THE ROOM · REJOINING, then BACK IN THE ROOM, but
that message arrives only with step 3's page release. Deploy oa-room when few
players are on.

### Wire version 3, and pages from before it (#12783, #12788)

Since #12783 the room server and the page speak wire version 3
(`metaverse/web/everglade-wire.coax`, `WIRE_VERSION`). Every entity is
one `s` row, a delta against the last tick the page acknowledged, and the page
adds that tick (HEARD) to the end of each `I`. The versions don't mix, so the
page says its version in its hello (`H 3 ...`) and the room checks it (#12788):

- A hello with another version gets `r 0 version`, and the room closes that
  socket. A page from this release on shows A NEW VERSION IS OUT · RELOADING,
  opens no socket again, and reloads itself once (with `reload=1` in its
  address). If the reload still gets an old page from a cache, it shows
  A NEW VERSION IS OUT · RELOAD THE PAGE and stops.
- A page from before this release says `H 1`, and nothing in it can reload
  it: `host.js` navigates only on the page's own action 1 (FORK IT), a
  refusal only shows CAN'T · VERSION and rejoins on its backoff, and no
  field of the ticket, rooms or control answers makes it navigate. So the
  room keeps the old wire for that page until `WIRE_OLD_UNTIL_MS`,
  2026-11-12 00:00 Chicago (`coax/web/room/room-oldwire.coax`). Its hello
  seats it, and its state is cut from the same table as everyone else's, in
  the old entries (`D TICK ACK F`, then `p`, `n`, `f`, `c`, `a`, `w`,
  `x K ID`). Players on old pages stay in the same rooms as players on new
  pages, and each sees the other. A player who reloads, or opens the world
  again, gets the new page. You don't need to time step 3 against step 2 for
  old pages: they play on between the two steps.
- After `WIRE_OLD_UNTIL_MS`, an `H 1` hello is refused like any other
  version. A tab left open for over a week then shows CAN'T · VERSION until
  the player reloads it. A room control line `oldwire 0` closes the window
  early. The API doesn't send it, but a local room reads it from
  `dev/room-control.txt`.
- `rejoin-check` (deploy.sh runs it in step 2) then joins with a version 2
  hello. It passes only when that socket hears `r 0 version` and is closed
  (`"old_wire_refused":true,"old_wire_closed":true`). Last, it joins as an
  old page (`H 1`). Before `WIRE_OLD_UNTIL_MS` (by the clock in the room's
  `y`), it passes when that page is seated on the old wire and its inputs are
  acknowledged (`"page2_window":true,"page2_plays":true`). After that time,
  it passes when the page is refused and closed (`"page2_refused":true`).
- After 2026-11-12, delete `room-oldwire.coax`, its `#load` in `room.coax`,
  the three lines that call it (`eg_heard_hello`, `eg_heard_input` and
  `eg_send` in `room-everglade.coax`), and rejoin-check's `H 1` step.
- If you roll back either step, roll back both: shards and page together. A
  rolled-back room predates the check: it ignores the new page's hello rather
  than refusing it, so the new page stays joined and draws no one.

### A page's build, beside its wire (#12839)

A page also says which build it is, in a `P ENGINE RULES CONTENT` frame just
before its hello. The room admits the hello only when all of these hold
(`metaverse/engine/session/compat.coax`, `coax/web/room/room-everglade.coax`
`eg_admit`):

- The engine, rules and world numbers equal the room's (`WIRE_ENGINE`,
  `WIRE_RULES` and `WIRE_CONTENT` in `everglade-wire.coax`). A page from
  before `P` counts as build 1 1 1.
- The hello's wire is from `WIRE_MIN` to `WIRE_VERSION`.
- The saved data its ticket brings back (HP, XP, WANTED) is a format the room
  reads: `Ticket.schema` up to `RV_SCHEMA`.

Any other page gets `r 0 version`, as a page on another wire does, and
reloads into the build that is out. The room counts each refusal by its
reason (`refused engine`, `refused rules`, `refused content`,
`refused schema`, `refused version`), and its stats show the build it is
(`build engine=1 rules=1 content=1 wire=4-4 schema=1`).

Supported pairs and rollback limits:

| Page | Room | Result |
|---|---|---|
| same engine, rules and world; wire in the room's range | any | plays |
| from before `P`, wire 4 | build 1 1 1, wire 4 | plays |
| another engine, rules or world | any | refused, reloads |
| any | rolled back below the ticket's saved-data format | refused; roll forward |

- When you change what a page predicts, raise `WIRE_ENGINE`; what a cast or
  hit does, `WIRE_RULES`; the world the page draws, `WIRE_CONTENT`. Pages of
  the old build then reload once the new rooms are out.
- The content pin also carries the content tables' revision
  (`metaverse/everglade/content/everglade.content`, #13381). After you edit the tables,
  release the room and the page from the same commit: a page with the old
  tables is refused by a room with the new ones and reloads.
- A room always seats the wire version before its own, and writes that page
  what it reads, for one release
  ([the previous wire](../protocol/everglade-previous-wire.md), #13398). A
  change that raises `WIRE_VERSION` rewrites those writers in the same commit.
- Don't roll a room back past a change to `RV_SCHEMA`: every player whose
  ticket carries the newer format is refused until you roll forward.

The directory places a page on a shard that runs its build
(`migrations/0128_room_builds.sql`). The page asks for its ticket with
`&build=ENGINE.RULES.CONTENT`, and each shard's build comes from its stats
line, which it posts every 10 s. While shards run two builds, for example
during a rollout:

- A new page goes to an instance on a shard of its build, or to a new
  instance there. It skips an instance on a shard of another build, even one
  it asks for by name or sat in before.
- A player already seated plays on in their instance under its build until
  they leave or the shard drains.
- A shard that posted no stats for 60 s has an unknown build and takes any
  page.
- When no shard runs the page's build, the page is placed as before, the room
  refuses it with `r 0 version`, and it reloads into the build that is out.

Each saved character also records the build that last saved it
(`room_vitals.build`, `ENGINE.RULES.CONTENT/SCHEMA`). Before you roll a room
back, check that no row names a newer schema:

```sql
select build, count(*) from verse.room_vitals group by build;
```

After step 3, the vitals next to FPS show `NET x OF y KB/S`: what
the room sends you a second, against its byte budget (`WIRE_BUDGET`, 1000
bytes of rows a tick, about 29 KB/s). Locally, a 16-player room measured
19 KB/s per client (27 KB/s on version 2), and a 16-player raid 20.6 KB/s
(25.9 KB/s).

### Checks after step 2, in order

Export the seat-ticket key once for the checks that sign their own tickets:

```sh
export OA_ROOM_TICKET_KEY="$(gcloud secrets versions access latest --secret oa-room-ticket-key --project openagentsgemini)"
```

| # | Check | Command | Passes when |
| --- | --- | --- | --- |
| 1 | Smoke | `coax/web/room/everglade-proof.sh smoke` | Both pair runs (desktop, then phone) end in `holds`. Smoothness (#12731) is reported separately. Its result doesn't block this step. |
| 2 | Latency | `coax/web/room/everglade-proof.sh latency` | The round trip's p95 is under 250 ms (spec acceptance 1). The last measured p95 was about 145 ms. |
| 3 | Load | `coax/web/room/everglade-proof.sh load --players 64 --seconds 60 --shards 6` | Every socket opens. D arrives at 28 Hz or more in every room. Every seat sees every other. No ACK goes back. Input-to-ACK p95 is within 50 ms of the ping's p95. Every shard's everglade tick p95 is under 5 ms (spec acceptance 7). The proof ends with `everglade-proof: holds`. |
| 4 | Fan-out | `coax/web/tool.sh coax/web/room/fanout-check.coax https://openagents.com 17 5` | As in step 1. |
| 5 | Abilities | `coax/web/tool.sh coax/web/room/abilities-check.coax wss://openagents.com` | It prints `lifts`. Both sockets hear A's Reverse Gravity cast and get the server's cylinder. The server lifts A over 3 m within 3 s. B's own cylinder stands beside A's. A's second press ends only A's, and B's E ends B's. |
| 6 | Bridge | `coax/web/tool.sh coax/web/room/bridge-check.coax wss://openagents.com` | It prints `holds`. Both hear the same bridge pieces break. A walking over the broken deck is in the river on both sockets. After R, A walks over dry. |
| 7 | Shared world | `coax/web/tool.sh coax/web/room/sim-check.coax wss://openagents.com` | It prints `shares`. A's wolves, B's hits and the kill reach both sockets. The pack stays when A leaves. WANTED goes to B, not A. Breaks match up to the rebuild. Late joiner C has the broken town within 1 s. R is refused while the spell is fresh, then rebuilds. |
| 8 | Rejoin | `coax/web/tool.sh coax/web/room/rejoin-check.coax wss://openagents.com` | It prints `rejoins`. A walks off the gate, then A's socket goes silent without a close. A's new socket for the same player puts A back where A stood (within 1 m, not at the gate), and B hears A's old seat go and has one A. |

If `sim-check` fails only on `breaks_up` (A and B counting a different number
of breaks), run it once more. Tonight's investigation found no dropped frames.
The likely cause is the end-of-test window, where A closes 500 ms after the
rebuild while B listens for 800 ms more. A second failure is a real failure.

`everglade-pair` against production still runs the old page until step 3.
Steps 7 and 8b of the pair check skip or fall back where the old page lacks the
new probes. That is expected before step 3.

### Rollback for step 2

Put every shard back on the revision you wrote down. At the time of writing:

```sh
for p in oa-room:oa-room-00037-4kj oa-room-2:oa-room-2-00016-kbs oa-room-3:oa-room-3-00016-h8z \
         oa-room-4:oa-room-4-00016-kgd oa-room-5:oa-room-5-00016-trd oa-room-6:oa-room-6-00016-tw4; do
  gcloud run services update-traffic "${p%%:*}" --region us-central1 --project openagentsgemini \
    --to-revisions "${p#*:}=100" &
done; wait
```

Then run checks 4, 5 and 7 again. `deploy.sh` changes the load balancer only
by adding rules, so the rollback doesn't need to touch the URL map.

If step 2 fails, roll back the shards and hold step 3. The new pages expect the
new room server's events and level frames.

## Step 3: the page release

The lead runs this:

```sh
coax/web/release.sh
```

`release.sh` builds `origin/main` once, puts it on staging, runs `smoke.sh`
and the goldens' start check on staging and production, promotes the same
bytes, then runs the two checks again on production. It rolls back on its own
if production gets a new failure. It holds a lock across machines, so only one
release runs at a time.

### Checks after step 3, in order

| # | Check | Command | Passes when |
| --- | --- | --- | --- |
| 1 | Site smoke | `coax/web/smoke.sh https://openagents.com` | It exits 0. Every page and file answers with the right status, type and caching. |
| 2 | Pair, desktop | `coax/web/tool.sh everglade-pair` | It ends in `holds`. That covers steps 1 to 8 of the pair check: both join and see each other with names; the shared pack; B's kill and the same WANTED; move latency; the jump; Reverse Gravity cast with key 5 and ended; INVITE seating a third page in A's instance; and BLOCK hiding A at once and again after B reloads. Smoothness is reported, not judged here. |
| 3 | Pair, phone | `coax/web/tool.sh everglade-pair --phone` | The same checks as desktop at 390x844, DPR 3, touch. |
| 4 | Latency | `coax/web/room/everglade-proof.sh latency` | As in step 2. |
| 5 | Load | `coax/web/room/everglade-proof.sh load --players 64 --seconds 60 --shards 6` | As in step 2. |
| 6 | Abilities | the `abilities-check` command from step 2 | `lifts` |
| 7 | Events, START NOW and STOP | Owner only. See below. | See below. |

Then check by hand in one headless pair, or on two of your own devices:

- A Levitate (key 7) rises while held and hovers when let go.
- X sinks.
- Spell modes (Elementalism, Create or Destroy Water) look the same on both
  pages.
- Ice from Ray of Frost is slippery for both players.
- The Wind Wall icon counts up to 12 (`n/12`) and Wall of Stone up to 4. The
  count turns red when your oldest wall is replaced.

When steps 2 and 3 hold, post the evidence on #12733 and close it.

### What a local `everglade-pair` run can and can't show

Start a local room with `coax/web/tool.sh coax/web/room/local.coax` (#12773). It runs `bin/room
--dev coax/web/room/dev` and the page server with `--api`, so the page's
`/api/` requests go to the room. The room and the page then read the same world
document, `coax/web/room/dev/world-everglade.json`. In production both read
the API's `/api/playtest/world/everglade` (the room through `OA_ROOM_API`), the
realm the page plays since the swap (#12710). `everglade-5e` is the retired
copy from before the swap; nothing reads it.

Production step after the room that reads `everglade` is deployed (#12773):
open `https://openagents.com/api/playtest/world/everglade` and note its
`version` (22 when this was written). In the room's log, the world line says
the same document's size. Then, as an admin, place one thing in Everglade with
EDIT and press DONE: within a few seconds a second player in the same room
stands against it, and the version is one higher. No data is copied; the
published edits stay where they are.

Since #12774 the room is also the API's stand-in (`coax/web/room/room-dev.coax`):
it mints players, signs and checks seat tickets with names, reads levels, cap,
PvP and the event dials from `coax/web/room/dev/room-control.txt` every two
seconds, and brings HP and XP back from its own vitals. A local room plays as
production does, so the local skips in `everglade-pair` for names and the twin
check are gone; only BLOCK is still skipped (the stand-in keeps no blocks).

- Levels are on at cap 2 by default. `local.coax --levels off` plays Everglade's
  own character with the whole bar; `everglade-pair` casts high-level spells,
  so run it against `local.coax --levels off`.
- The room harnesses (`sim-check`, `abilities-check`, `bridge-check`,
  `rejoin-check`, `load.coax`) sign their own tickets: export the `KEY=` line
  that `local.coax` prints as `OA_ROOM_TICKET_KEY`. They sit as an admin and send
  the demo bit, so they cast the whole bar whatever the levels switch says.
- `room-proof.coax raid` runs the room with `--dev` too.
- The server starts every field at its declared default
  (`coax_default_t_RmServer`), and `build.sh` fails if `bin/room
  --start-check` finds a field off its default. With no Everglade row in
  `verse.room_events`, a production room plays levels on at cap 2.

Before #12773, a local run (a local page server plus a local `bin/room`, joined with
`?relay=ws://localhost:PORT`) had no API. So it has no seat tickets, no names,
no player ids, no directory and no blocks. Since `2cfde0ca03`, the pair
check skips the steps that need the API on a local relay instead of failing
them:

| Local failure (2026-11-03) | Real? | Why |
| --- | --- | --- |
| Nameplate names are `-` | No, local only | The room takes a name only from the API's seat ticket and never from the page's hello, so on a local relay everyone is `-`. Now skipped on `?relay=`. Production still checks it. |
| INVITE link doesn't seat C | No, harness only | The harness built C's link without `?relay=`, so C looked for the API and never joined. The link now keeps `?relay=`, and C sits in A's instance locally. |
| BLOCK doesn't hide A | No, local only | A nameplate opens the pane on a player id, and only a seat ticket gives one. Now skipped on `?relay=`. |
| Reverse Gravity has no cylinder and doesn't lift A | No | A fresh build of `main` passes it locally on desktop (A lifted to 317 cm) and on phone (462 cm), and production passed it on `978ef4f4c1`. The failing run served page builds it didn't rebuild (`--build true`) and added its own delay in the harness script. |
| Move latency misses the later trials | Yes, harness bug | The published world puts a crate about 1.5 m ahead of the spawn. Since `29a442405b` the room server lays it too, so walking into it stops the player on both sides, and later trials moved nobody. On production this starts the moment step 2 ships. Both pages now step right off the spawn before the trials. |

So after step 2, use the pair check from `main` (the harness runs from this
checkout, not from the release). An older harness reports false move-latency
misses.

### The drift check: offline against a room, frame by frame (#12778)

`coax/web/tool.sh everglade-drift` plays one scripted session in two headless
pages and fails on any per-frame difference between them:

- The offline page has its `/api/` sent nowhere, so it joins no room.
- The room page joins a local `bin/room --dev` through
  `coax/web/room/net-proxy.coax`, with three `drift-bots.coax` players
  around you.

The script walks into the crate, strafes along a wall, jumps, and casts
Reverse Gravity, Wall of Stone and Wind Wall from the bar. You are then held by
Hold Person: a bot casts it in the room, and the watch's spell holds you
offline. Last, the script watches the townsfolk walk. The raid segment then
plays each page's raid (offline `?raid=preview`, in the room the shortest
dials at cap 2) until both pages' stables fall and the room page's plate climbs
from LEVEL 1 to LEVEL 2.

Before you run it, build `coax/web/room/build.sh` and the page's
`everglade5e.wasm`: the check serves the built files with `--static`.

```sh
coax/web/tool.sh everglade-drift                      # local, 100 and 250 ms, then the raid
coax/web/tool.sh everglade-drift --profiles local --no-raid
```

The profiles are localhost, then a 100 ms and a 250 ms round trip, each with
30 ms of jitter and 2% of reads lost (resent after twice the round trip). It
uses ports 8960 to 8963 by default (`--port`) and refuses any range that
touches 8830 or 8872.

A failure prints the probe, the time, the step and how far apart the pages
were, for example:

```
DRIFT 100 Reverse Gravity particles: at 15677 ms (step rg): offline 303 against room 0, by 311 (703 frames off)
```

It then prints a table of probes by profile and ends with `holds` or `fails`.
Both pages' rows, their screenshots at the end of each step and the servers'
logs are saved in `coax/web/build/everglade-drift/STAMP/`.

`deploy.sh` runs the check before it builds the image. It prints its table,
and a failure stops the deploy; nothing skips it. Fix the drift, or find that
the check is wrong and fix the check, then deploy again.

On 2026-11-04 (`79a9fa7e90`, local profile) these probes drift:

| Probe | Offline | Room | Likely owner |
| --- | --- | --- | --- |
| Position, from the crate | walks through | stops at the crate | #12773 |
| Reverse Gravity particles | 303 to 311 | none | #12775, #12776 |
| Wall of Stone panels | 2 | 4 | #12775 |
| Hold Person on you | HELD · HOLD PERSON · 3 S, for 3 s | no status line, held 6 s or more | #12776 |
| Corrections | none | 112 over 5 cm in 60 s, the largest 483 mm | #12783, #12777 |
| Townsfolk walking in place | 8% of walking frames | 33% | #12783 |

The position difference came from the world source: the page asked
`/api/playtest/world/everglade` and the room `/api/playtest/world/everglade-5e`.
Since #12773 the room, its `--dev` stand-in and every local setup read
`everglade` (`coax/web/room/dev/world-everglade.json`). The check's offline page
sends its `/api/` to a second stand-in started with `--no-rooms`: it serves the
same world and player API and answers the rooms list and joins with 503, as
when the rooms can't be reached, so the offline page has the crate too.

### Rollback for step 3

```sh
coax/web/rollback.sh            # lists the kept releases
coax/web/rollback.sh <time>     # puts back the pages kept at <time>
```

Use the release `release.sh` printed as the one before this release. The
pages name only content-named files, so restoring the pages is the whole
rollback.

## Step 4: capacity, 3 rooms a shard (#12717)

### Choose: 3 rooms a shard, not 8 shards

| Option | Players | Added cost a month | Work |
| --- | --- | --- | --- |
| Today: 6 shards, 2 rooms each | 192 | $0 | none |
| **6 shards, 3 rooms each** | **288** | **$0** | one row change |
| 8 shards, 2 rooms each | 256 | up to about $100 | `deploy.sh shards=8`, two `room_shards` rows, load.coax's 6-shard limit, two new backends |

Cost basis: each shard is Cloud Run with 1 vCPU and 512 MiB,
`--no-cpu-throttling` and min 0 instances. It bills only while players are on
it, at about $0.068 an hour, or about $50 a month if it never sleeps.
Placement fills the lowest shard first. Three rooms a shard runs the same
services longer and uses fewer of them, so it never costs more than two rooms
a shard. Eight shards would add at most about $100 a month and lower
capacity, so they don't fit under the $1,500 GCP cap as well. Choose 3 rooms
a shard.

Headroom:
- After tonight's fixes, one local process ran 16 full rooms (256 players)
  with ACK p95 under 40 ms and 10.9 s of tick work a minute.
- On production, 2 full rooms tick at p95 3.9 ms on a shard (`f0d97831c8`).
- Memory is about 10 MB a room locally, against 512 MiB.

### Gate: one shard with three full rooms on production

Run this after step 2. Every room it opens goes to shard 1, on the old path
with tickets the tool signs itself:

```sh
coax/web/tool.sh coax/web/room/load.coax everglade wss://openagents.com 48 60
curl -s https://openagents.com/api/room/s1/health
```

Apply the change only if all of these hold:
- The load prints `holds`.
- Shard 1's everglade tick p95 is under 5 ms while the load runs.
- Memory stays under 400 MiB. The `load` step of `everglade-proof.sh` reads
  it from Cloud Monitoring.

If p95 is between 5 and 15 ms, the change still fits the 33 ms frame. Apply it
only with the owner's yes, since spec acceptance 7 sets 5 ms.

### Apply

Placement reads `verse.room_shards.rooms_cap` on every pick, so the change
takes effect without a room server deploy. Ship it as a migration, the way
0117 set it to 2. Add
`coax/web/api/migrations/0120_room_shard_cap_three.sql`:

```sql
-- Everglade instances on oa-room shards (#12717): three instances a shard. After the shared-seat
-- copy and the stall's owed ticks (6a846432d2), a shard ticks three full rooms well under the
-- 33 ms frame (gate: docs/metaverse/2026-11-04-everglade-launch-runbook.md, step 4). Six shards then
-- hold 18 instances (288 players). Placement reads rooms_cap each pick. Safe to run twice.
UPDATE verse.room_shards SET rooms_cap = 3 WHERE shard BETWEEN 1 AND 6 AND rooms_cap = 2;
```

In the same commit, change the comments that say "2 instances each" or "two
rooms a shard" in `coax/web/room/deploy.sh`, `coax/web/room/load.coax` and
`coax/web/room/everglade-proof.sh` to three. Then:

```sh
git add coax/web/api/migrations/0120_room_shard_cap_three.sql coax/web/room/deploy.sh \
  coax/web/room/load.coax coax/web/room/everglade-proof.sh
git commit -m "Everglade: three instances a shard (#12717)"
git pull -q --rebase origin main && git push -q origin HEAD:main
coax/web/api/deploy.sh
```

### Checks after step 4

1. **Fan-out across a shard's third room:**

   ```sh
   coax/web/tool.sh coax/web/room/fanout-check.coax https://openagents.com 40 10
   ```

   It passes when 40 guests fill instances 1, 2 and 3 at 16, 16 and 8, and
   the rooms list puts all three on shard 1.
2. **Load:** run the `everglade-proof.sh load` command from step 2 again. Its
   own packing still puts two rooms on a shard, so it checks that nothing
   regressed.

### Rollback for step 4

Add `0120_room_shard_cap_two.sql`, then deploy the API:

```sql
UPDATE verse.room_shards SET rooms_cap = 2 WHERE shard BETWEEN 1 AND 6 AND rooms_cap = 3;
```

Instances already open on a third slot stay open until they empty. New ones
go to the next shard with room.

## During a raid: the room vitals to watch (#12791)

Each shard reports its vitals every 10 seconds. Open
[openagents.com/admin/rooms](https://openagents.com/admin/rooms) (the admin
login). It shows each shard's numbers now, with a sparkline of the last 10
minutes, and a table of its seats. The same numbers for the last window are at
`curl -s https://openagents.com/api/room/s1/vitals` (shard 1), and the room's
log prints `room: vitals:` with the tick p95, input to ack p95 and the cost of
measuring once a window.

Watch these during a raid, in this order. A number past its alarm for two
windows in a row (20 seconds) is a real alarm.

| Number on /admin/rooms | Normal (16-player local raid) | Alarm | What to do |
| --- | --- | --- | --- |
| `ticks a second` | 30 | Under 28 | The shard is falling behind. Check `tick p99 ms` and which workload grew. Stop new instances on that shard (step 4's rollback). |
| `tick p95 ms` | 1.5 | Over 5 (spec acceptance 7) | Find the workload: `players`, `raiders`, `effects`, `folk`, `writing` or `sending` p95. |
| `tick p99 ms` | 1.7 (6.4 at the worst window) | Over 15 | A spike that players feel as a hitch. The workload's p99 names its cause. |
| `raiders p95 ms` | 0.15 | Over 2 | The raid's rules step. Lower the raid's size dial for the next raid. |
| `effects p95 ms` | 0.9 (1.9 at the worst window) | Over 2 | Spells and zones. Look at the `out D` entry lines. |
| `writing p95 ms` | 0.14 | Over 1.5 | Serialization. Compare `out bytes a second`. |
| `queue age ms most` | 0 | Over 500 | A socket isn't keeping up. Its row in the seats table has the queue. At 3000 ms (or 256 KB) the server closes it. |
| `queue bytes most` | 0 | Over 65536 | As above. |
| `input to ack p95 ms` | 12 before the fight, 30 during it (see below) | Over 250 (spec acceptance 1) | Check the seats table: one seat's round trip is the network; every seat's is the server. |
| `join burst ms most` | 70 | Over 2000 | A join's first whole snapshot took too long to reach the page. |
| `join burst bytes most` | 2691 | Over 131072 | The snapshot grew (many broken pieces or entities). |
| `rejoins seated` against `rejoins tried` | Equal | Seated under 90% of tried | Rejoins are failing. Check `refused` by reason. |
| `refused ticket`, `refused shard` | 0 | Any, for two windows | The directory or the ticket key disagrees with the shard. |
| `refused full`, `refused no room` | 0 | Rising | Rooms are full. Expected at capacity; check step 4. |
| `refused version` | 0 | Rising after the page release | Old pages are joining (#12788). They reload themselves. |
| `out bytes a second` divided by `players` | About 33000 | Over 65536 | Each player is sent too much. The `out D ... bytes a second` lines, one for each entry letter, name what. |
| `relevant entities most` | 70 | Over 150 | One seat sees too much. |
| `measuring % of tick` | 0.35 to 1.1 | Over 2 | The vitals cost too much. Report it on #12791. |

The normal column is from a 16-player local raid (`room-proof.coax raid` with
`RAID_MODE=fight RAID_CLASS=mix`, 120 seconds, on an M-series Mac). In that
raid `input to ack p95 ms` stays flat: 12 ms before the fight, 30 ms during
it. A seat earns one step for each 1/30 s of the server's clock, so a tick
that runs late costs it nothing, and the server holds at most 4 inputs past
what the seat has earned. A page that sends faster than 30 a second loses its
oldest inputs past those 4 instead of waiting behind them. Before this change
(#12718), the server stepped one input a tick and the bots sent every 33 ms,
so the queue filled and input-to-ack climbed to 528 ms. If every seat shows a
high value now, the server's ticks are slow, not the queue.

## Owner-only steps

These are in `NEEDS_OWNER.md` at the workspace root. Only the first two
matter for launch.

1. **Admin live-edit check (blocks only the pair check's step 9).** No agent
   identity is an Everglade admin. Do one of these, which takes about 2
   minutes:
   - Make the production test account an admin of the realm.
   - Or log in on openagents.com as an admin and save the `oa_session` cookie
     to `~/work/.secrets/everglade-admin-session.env` as
     `OA_EVERGLADE_ADMIN_SESSION=...`. Never paste it into chat.

   Then tell an agent that the smoke may publish one test edit to Everglade.
   The agent runs this from the openagents root:

   ```sh
   OA_EVERGLADE_ADMIN_SESSION=... coax/web/tool.sh everglade-pair --allow-public-edit
   ```

   It passes when the second page hears `e edit` and shows the placed thing
   within 2 s. The check doesn't undo its edit, so afterwards press
   **ORIGINAL** twice in **EDIT**, or ask the agent to remove the test thing.
2. **Events START NOW and STOP (needs an admin, after step 3).**
   1. On a computer signed in as an Everglade admin, open
      **openagents.com/worlds/everglade**.
   2. On a second device signed out (a guest), open the same page.
   3. On the admin page, open **EVENTS** (an admin's button in the top bar) and press
      **START NOW**. It passes when the admin page says THE RAID STARTS IN
      EVERY ROOM WITHIN 2 S, and both pages show the event banner within
      2 s.
   4. Press **STOP**. It passes when the admin page says THE RAID STOPS IN
      EVERY ROOM WITHIN 2 S, and the banner leaves both pages within 2 s.

   Leave the switches as they were before the test. The room logic has unit
   tests; this is the only production check of the admin path.
3. Not blocking the launch, still open for Everglade:
   - Approve the painted look at dawn and dusk, and check the pond woods on
     your phone.
   - Get two Quaternius packs for the townspeople and cats.
   - Check the Everglade link preview in iMessage and Slack.
   - Check the phone tier's look and speed (#10908).
   - Play Everglade natively on the 4080's screen.

## Interest selection gauges (#12840, first part)

The native `/api/room/vitals` report includes `interest scope=process latest
picks`, a live placed-seat count, and `interest {whole,health only,blocked,hidden}
{total,most}`. These read the actual production pick, not the old distance
estimate. They are process-wide gauges of each seat's most recent pick, not
rows delivered or bytes sent. `interest worst|ROOM|SEAT|WHOLE|HEALTH|BLOCKED|HIDDEN`
names the largest whole-plus-health selection; ties retain the first seat.
Compare the process totals with the per-category maxima to find concentration.
No universal alarm threshold is qualified yet; workload capacity determines it.

The additive #12840 observation report separates three boundaries:

- `interest` remains each live seat's latest production pick. Blocked/hidden
  are withheld categories, not sent rows. The health-only hook is not a claim
  that the current realm has attached a party roster to that channel.
- `rows serialized`, `row text bytes serialized` and `rows deferred` count
  production v3 output before relay admission. The row-text counter excludes
  separators and frame headers. `replication worst|ROOM|SEAT|ROWS|DEFERRED`
  names the largest latest serialized-plus-deferred seat.
- `out` counts every complete application frame accepted by an actual native
  socket queue, including its WebSocket header; the D header and entry
  subclasses partition it without sampling. Input includes the client mask.
  Actual kernel writes (including upgrade/control bytes), refused queues and
  queued bytes discarded on close have separate `transport` counters. None
  is a claim of remote delivery or display.

`saved|ROOM|SEAT|PROFILE|OWNER|PROCESS|ACCEPTED_REV|CAPTURE_AGE_MS|RECEIPT_AGE_MS|API_ACCEPTED_MS|LATEST_REV|PENDING|PAUSED`
is read from the actual producer. Unknown ages are `-1`, unknown revisions and
API times `0`. Profile 2 capture/receipt ages use this process's monotonic
clock; capture age can keep growing while an encounter is paused and is not
itself active gameplay lost. Legacy ages use the producer's wall clock and
have its uncertainty. An expired or abandoned legacy outbox entry is not an
accepted revision. The API acceptance timestamp is known only in profile 2.

The existing admin view adds replication, save and capacity series, separate
accepted-save/delivery tables, measurement scopes and named worst seats. It
retains existing tick, byte and seat charts. Its section capacity covers all
eight displayed shards. `report omitted lines` exposes any bounded report
truncation; `observation counter overflow` marks degraded counting. The new
`server queued ack` samples end when the final ACK frame is actually accepted
by the socket queue and exclude estimated network RTT. The older input-to-ACK
series keeps its historical RTT estimate; kernel RTT is also displayed
separately. The opt-in client trace below measures application/render delay
and retains clock-offset uncertainty separately.

| Reading | Action threshold |
| --- | --- |
| `checkpoint pending`, failures or retries | A rising count requires checking the persistence lane; HTTP transport completion alone does not settle it |
| `checkpoint capture age ms most` | At 30,000 ms the affected profile-2 encounter pauses; compare `checkpoint paused rooms` |
| `checkpoint healthy recovery target ms` | 60,000 ms is the healthy-service target, not an outage guarantee |
| Stale-owner refusals | Any increase should correspond to a known ownership transfer; check owner generation and accepted revision |
| Queue age/bytes, refused/discarded frames | Inspect the named seat and the existing 3 s / 256 KB slow-consumer bounds |
| Report omissions or counter overflow | Any nonzero value means the detailed observation is incomplete; do not treat missing values as zero |

`report generation us` measures the off-tick report. `observation measured
wall share %` includes timed path hooks and report generation as a share of
the reporting interval, including descheduling; it is not CPU utilization or
the total overhead. `observation timing scope` declares that inline serializer,
input and transport counters are outside those spans.
The older `measuring % of tick` retains its existing denominator. The paired
queue/save-observer workload is recorded in
`docs/verification/2026-11-05-room-observer-overhead.md`; its complete-harness
CPU measurement has a different scope and denominator. The integrated timing
record is `docs/verification/2026-11-05-room-latency.md`; check its exact compiler
and source scope before comparing a new build.

The capacity series reports native world slots, live/unused worlds, seated
connections, grace holds, initial placement gates and startup readiness.
Startup readiness is the actual `/ready` condition; check `capacity draining`
separately. These are native process gauges, not the API placement ceiling.
`process generation` names their producer, including during a deployment.

The admin `PLACEMENT CAPACITY` table reads the actual directory, configured
world caps and outstanding reservations. Holds already included among a
room's reported players and expired holds do not count again. Player and
invite holds stay separate. A startup-ready report is credited only within
30 seconds and only when its process generation matches the current directory.
Otherwise readiness is `unknown` and its sample age is `-1`; a directory or
build report alone cannot certify it. A current drain blocks placement even
when startup readiness remains true. Compare directory age, generation, drain,
build and native ready state together before admitting more traffic.

`ADMISSION` also shows completed reservation database requests: accepted,
redirected after the asked room was full, no capacity, and failed; invites
show returned holds, full rooms and absence from the room. These count requests,
including retries, rather than distinct players or HTTP ticket successes.
They are observations of the original returned operation, which they cannot
change. A failed observation write logs `room reservation observation lost`;
the persisted series cannot count an unavailable database. Native save failures
and the API service's availability must be checked alongside it. The counter's
independent transaction has a 50 ms PostgreSQL statement timeout and rolls back
on failure, preserving the already committed reservation and the caller's
session settings. This bounds a server statement, not network connection time.

For a bounded presentation diagnostic, build the `latency-client` companion,
add `roomtrace=1` to an owned local Everglade session and run
`coax/web/tool.sh coax/web/room/latency-browser-check.coax URL OUT.json trace`,
then `coax/web/tool.sh coax/web/room/latency-summary.coax OUT.json`.
The driver requires a live ACK/state and 50 completed observations within
60 seconds. The report separates input queue, movement, remaining simulation,
serialization, final socket queue, raw browser receipt, application, submission
and GPU completion. Interpolation delay remains separate. GPU completion is
not physical display scanout. Native timestamps and browser timestamps have
different epochs; use the reported intervals for cross-clock comparisons.

Inspect `coaxial.roomTrace()` for the last 64 complete rows and explicit
expired/refused/missing counts. Any increase requires inspecting socket/device
retirement, a two-second observation deadline, report delivery and the declared
100us quantization/100ppm drift/five-second freshness assumptions. Unknown or
inconsistent clocks stay unknown; signed lower bounds are retained. A local
50-sample run with any missing/refused observation or JavaScript error needs
investigation before comparison. Throttled links can legitimately expire
samples: retain the attempts and interval widths rather than reporting only
successful latency. A failed 50-sample collection is not a passing run.

The diagnostic sends at most four input samples and one clock sync per second,
with one input sample in flight. Ordinary sessions allocate no browser observer.
Optional reports remain included in the complete-byte `?` class. The timing
record retains normal and 100ms/jitter/loss traces, stale/save-failure evidence,
the final 658-check room suite and paired CPU measurements. Capacity and frame
budgets come from qualified workload profiles; these samples define no universal
latency or fleet-capacity threshold.

## What a crash may lose

Room vitals (HP, XP and WANTED) are saved through an outbox in each room
process (`coax/web/room/room-vitals.coax`, #12793):

- A room notes every seat every 10 s, when a seat leaves, and when the
  process gets SIGTERM. A changed note is a new revision with the operation
  ID (shard, process generation, player, revision).
- The API applies each revision once and answers with a receipt. Only a
  receipt marks a note saved. The room keeps an unsaved note in memory and
  sends it again after 0.5 to 30 s of backoff with jitter. It holds at most
  128 players and gives a revision up after 15 minutes.
- On SIGTERM the room flushes the outbox and waits up to 8 s for receipts,
  then logs `room: exit after N ms, M players' vitals with no receipt`.

So:

- **Healthy-service target:** a seat's HP, XP and WANTED are noted every 10 s,
  with a post taking up to 5 s. This is not a measured hard crash-loss bound:
  failed posts, retry backoff and a full outbox can extend it.
- **A crash while the API is down** can lose everything since the last
  accepted save. There is no finite bound during an unbounded outage; the
  outbox's 15-minute expiry does not cap the amount of gameplay lost.
- **A deploy** drains the shard first: it saves every seat and waits until
  the API has accepted each save (its receipts) before the shard is replaced.
  A SIGTERM without a drain tells the pages and waits up to 8 s. Only accepted
  final receipts prove saves survived; a timely HTTP answer alone does not
  prove acceptance.
- **Not saved at all:** the raid in progress and the town's broken pieces are
  in the room's memory only. A deploy waits for a raid to end, up to
  `OA_ROOM_DRAIN_WAIT`. Where each player stood is #12838's character
  checkpoints.

The additive [checkpoint-v1 receiver](character-checkpoints-v1.md) (#12838)
persists whole captures, but no room producer or restore ticket uses it yet.
Its receiver tests do not qualify live room restart recovery.

### Owner generations: only the newest ticket's room saves (#12834)

Each room ticket can carry the character's owner generation (`g` in its HP
field). The API issues the next one with each ticket it signs
(`verse.room_owner_next`, migration 0127), the room sends it at the end of
each vitals line, and the API refuses a line whose generation is older than
the character's newest (receipt letter `f`). So when a player opens a second
tab, moves to another room, or a paused room process resumes, only the room
that holds the newest ticket writes their HP, XP and WANTED. A line with no
generation applies as before.

The room also keeps one seat per character. A newer ticket takes over the
character's seat: in the same room, the new tab takes the seat; in another
room on the same shard, the old seat ends. An older ticket is refused. When
the API answers `f` and no newer ticket sits there, the room ends that seat
too. The page that lost its seat says "YOU'RE PLAYING ELSEWHERE · RELOAD TO
PLAY HERE" and doesn't rejoin by itself. The minute log counts these as
`fenced N (M seats ended)`, and the room view counts refused joins as
`elsewhere`.

A room from before #12834 refuses a ticket that carries a generation, so the
API signs one only when `OA_ROOM_OWNER_GEN=1`:

1. Deploy the API (migration 0127) and every oa-room shard from #12834 or
   later. Nothing changes yet.
2. Wait a day, so pages loaded before that release (which don't stop on
   "elsewhere") have reloaded. Then set `OA_ROOM_OWNER_GEN=1` on the API
   service and roll it.
3. Check: a new ticket's HP field ends in `g` and a number, and the room's
   minute log keeps counting applied vitals lines.

To roll back, unset `OA_ROOM_OWNER_GEN` first, then roll back the rooms.

## Known gaps at launch

- Smoothness while walking (#12731) belongs to the netcode work. The pair
  check reports it and doesn't judge it.
- REPORT and KICK in the moderation pane have no automated production check
  (#12714). REPORT files a real queue entry, and KICK needs an admin.
- Not yet run on the server: the 60 s regrow, the admin's realm edits, the
  rain's rise on the river, Water Breathing and the boats (spec section 13,
  item 5).
