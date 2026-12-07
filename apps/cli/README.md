# openagents CLI

The OpenAgents command line, in Coax. The plan for v1.0.0 is
[docs/cli/2026-11-01-openagents-cli-v1.md](../../docs/cli/2026-11-01-openagents-cli-v1.md).
Its domains include `nostr`, your NIP-06 identity and a relay client;
`pylon`, which starts and stops this computer's Pylon; `project`, the
project queue at openagents.com/projects/SLUG; `projects`, account-owned private
Projects, instructions, knowledge and saved chats; `transcribe`, speech to
text on this computer; and `labs`, repeatable shots, clips, decks, cuts and
playtests.

## Build

```sh
coax/build.sh                    # the compiler, once
apps/cli/build.sh     # about 10 seconds; writes apps/cli/build/openagents
ln -sf "$PWD/apps/cli/build/openagents" ~/.local/bin/openagents
```

macOS and Linux. The build needs the Coax compiler and the system C
compiler; on Linux, TLS comes from the system's OpenSSL 3 (on Ubuntu and
Debian, `apt install libssl-dev`), or from OpenSSL through Nix where there is
none and on NixOS ([coax/platform/tls-env.sh](../../coax/platform/tls-env.sh);
`coax/web/tool.sh coax/tests/net/tls-env.coax` checks which it picks). A binary
linked with Nix's OpenSSL carries Nix's glibc and does not start on an ordinary
distribution.

To build for macOS while doing Coax compilation on the build pool, emit portable
C there and link it here against Apple's SDK:

```sh
coax/remote/remote.sh run -- apps/cli/build.sh --emit-c
coax/remote/remote.sh run --local -- apps/cli/build.sh --link-c
```

## Help

```sh
openagents help            # one line per command, at most 8 words each
openagents help chat       # that command's verbs and flags; `openagents chat --help` is the same
openagents help all        # every command's detail, and the exit codes
```

The top-level list is the table `HELP_NAMES` and `HELP_WORDS` in `main.coax`. A
test there holds each description to 8 words. Keep protocol, engine and hosting
names in a command's own detail.

## Durable chat

The new `chat` domain uses the durable v2alpha1 service and the existing account
profile. It requires the service/runner deployment; it does not start a local
model. Existing `projects chat` commands retain their v1 behavior.

```sh
openagents chat list
openagents chat new --file question.txt --operation-id first-question
openagents chat follow "$TURN_ID"
openagents chat show "$CONVERSATION_ID"
openagents chat send "$CONVERSATION_ID" --rev 1 --file followup.txt --operation-id followup
openagents chat stop "$TURN_ID" --operation-id stop-turn
openagents chat events "$TURN_ID" --after 3
openagents chat context "$TURN_ID"
openagents chat input "$TURN_ID"
openagents chat native-input "$TURN_ID"
openagents chat task "$TURN_ID"
```

For a Project, pass `--project "$P" --project-rev N` to both `new` and `send`.
To copy a legacy account chat on creation, add `--legacy-thread "$T"` and
`--legacy-rev N`. Reuse the exact operation/input/revisions after a lost response.
`new` and `send` return the saved conversation, turn and revision immediately;
`follow` restores that turn then applies contiguous event pages. Interrupting it
leaves execution with the resident worker; follow again to reconcile. `--json`
follow emits a snapshot and subsequent event pages as JSON Lines. `show` uses
`next_cursor` as its next `--after`; list uses `next_cursor` as `--cursor`.
Stop requests cancellation; inspect/follow the turn for its authoritative result.
`native-input` reads the complete canonical context/history captured when the
turn was admitted. `task` reads its immutable native task association when one
exists; it returns 404 before association. Both use the same private account
profile as the other chat commands. Neither command starts work.

With native dispatch deployed, an admitted coding turn can start work on a
connected computer through the server's automatic router. The server pins the
actual engine/account/model/effort and admitted Project context before Start.
Use `chat task "$TURN_ID"` to read `binding.host_pubkey` and `binding.task_id`,
then use the `tasks` commands below for native progress, full tool history and
permissions. `chat stop` forwards the retained cancellation to that same task.
A lost Start reply or a new worker rejoins the original task. Changing a
computer enrollment does not transfer it; the immutable association remains
readable while native reads/controls require the original current enrollment.

## Native task controls

`tasks` addresses an already admitted native task on an enrolled computer.
It uses the account API and its existing login profile, without broker keys.
The account must own the task's saved conversation/turn and have an exclusive
connection to its current HOST grant.

```sh
openagents tasks show "$HOST_PUBKEY" "$TASK_ID"
openagents tasks models "$HOST_PUBKEY" --engine claude --provider-account system
openagents tasks models "$HOST_PUBKEY" --engine codex
openagents tasks transcript "$HOST_PUBKEY" "$TASK_ID" --out session.jsonl
openagents tasks approve "$HOST_PUBKEY" "$TASK_ID" --rev 3 --interaction "$REQUEST_ID" --command-file approve.json
openagents tasks deny "$HOST_PUBKEY" "$TASK_ID" --rev 3 --interaction "$REQUEST_ID" --command-file deny.json
openagents tasks stop "$HOST_PUBKEY" "$TASK_ID" --command-file stop.json
openagents tasks retry "$HOST_PUBKEY" --file stop.json
```

Use the task status's exact `revision` and `interaction_id` to approve or deny.
`tasks models` warms the selected native SDK without sending a task prompt and
waits for a typed offer or failure. It prints actual model IDs and supported
efforts under the account's exclusive enrolled connection. These engine/account
flags are for scripts and diagnostics; product flows select automatically.
An explicit `--operation-id` reuses one probe; changed engine/account reuse is
refused. Probes expire after 30 seconds. A failed offer contains no model list
and does not create a task. The [offer contract](../../docs/protocol/engine-offer-v1alpha1.md)
documents bounds and current discovery refusals.

The transcript command exports the complete, hash-verified inert session log
to a private file and prints its captured TaskStatus and digest. It preserves
full tool inputs/results and their call IDs. Refresh it to observe later work;
an export's `complete` page means the capture was read, not that the task ended.
Its default reader is stable per machine/profile/API/task; concurrent viewers
can choose distinct `--reader-id` values. A failed read preserves the old file.

For manual reconnect, use the same reader/read IDs, digest and byte cursor:

```sh
openagents tasks transcript-page "$HOST_PUBKEY" "$TASK_ID" --reader-id "$READER_ID" --read-id "$READ_ID"
openagents tasks transcript-page "$HOST_PUBKEY" "$TASK_ID" --reader-id "$READER_ID" --read-id "$READ_ID" --sha256 "$SHA256" --after "$NEXT_OFFSET"
```

Captures have a 30-second renewable lease. A fresh `--read-id` starts a new
capture for that reader; a stale continuation requires a fresh capture.
See the [complete transcript contract](../../docs/protocol/task-transcript-v1alpha1.md).

Each control requires a command file: its complete original TaskRequest is
saved privately and synced before HTTP. Repeating the same command and file
reuses its ID, timestamps and decision; changing any input is refused locally.
`retry` sends the saved bytes unchanged, including after the original request
window expires, so the resident can reconcile an existing receipt. An expired
command without a receipt is refused. Keep command files until reconciled.

HTTP success means the resident accepted the command, not that a running task
has completed. Inspect `state`, `stop_requested`, `error_code` and
`native_session_id`. Stop remains available after funding is removed; existing
account freeze and limited-session rules still apply. This bridge exposes no
public Start operation. Automatic router dispatch and phone integration remain
tracked by [#13620](https://github.com/OpenAgentsInc/openagents/issues/13620).

## Account Projects

Log in to a named profile; approve its device link while signed into the desired
account. Use a separate profile for staging. Keys remain in the existing private
CLI store; requests use NIP-98 with the exact URL, method and body hash.

```sh
openagents --profile personal login --machine 'Projects CLI'
openagents --profile personal whoami --json
openagents --profile personal projects list --json
openagents --profile personal projects create 'Research' --instructions instructions.md
```

Use the returned Project ID as `P` below. `--rev` is its current revision; writes
to metadata, instructions, knowledge and chat associations advance it. Successful
output is complete API JSON, with IDs and revisions preserved. `projects list`
returns up to 32 Projects; pass `--cursor` with `next_cursor` for the next page.

```sh
openagents projects show "$P"
openagents projects update "$P" --rev 1 --description 'Working notes'
openagents projects instructions "$P" --rev 2 --file instructions.md
openagents projects instructions "$P"
openagents projects knowledge add "$P" --rev 3 --title Notes --file notes.md
openagents projects knowledge list "$P"
openagents projects knowledge show "$P" "$K"
openagents projects chat new "$P" --rev 4 --file question.txt --operation-id research-first
openagents projects chats "$P"
openagents projects chat show "$P" "$T"
openagents projects chat send "$P" "$T" --rev 5 --thread-rev 2 --file followup.txt
openagents projects context "$P" "$COMPLETION_OPERATION_ID"
openagents projects knowledge remove "$P" "$K" --rev 5
```

All commands accept `--profile NAME` and `--origin URL`; omitted values use the
existing profile and its saved server. For staging, log in with
`--profile staging --origin https://staging.openagents.com`. The default profile
is `default`. The `personal` examples above require retaining `--profile personal`
or setting `OPENAGENTS_PROFILE=personal` for the commands that follow.

`--file -` reads stdin. Knowledge `attach` uses `--file-id` for an existing owned,
scanned text/Markdown Drop. `--unselected` keeps a source out of context.
`chat link P T --rev N` links an existing account thread. `chat new` and `chat send`
save the user turn, complete it through the metered API, then reopen the saved
transcript. Add `--save-only` to stop after saving; use
`chat complete P T --rev N --thread-rev N` to complete explicitly. The existing
team beta inference gate applies. Completion waits at most five minutes;
`--timeout MS` can lower it.

Every write prints its operation ID to stderr before HTTP. Preserve it, the
revision and the exact input bytes. After an uncertain response, repeat the
same command with `--operation-id ID`; the API replays the committed result.
The new/send commands derive their completion operation from the same ID, so
retrying the whole command cannot create duplicate chats or model attempts.
A changed request under the same ID conflicts. An admitted pending/failed model
attempt cannot be redispatched: reopen the saved chat to inspect its result.
Exit 3 means login required, 4 forbidden, 5 revision/operation conflict and 6 not
found. `project` (singular) remains the existing public work queue.

`projects legacy list` reads the existing member/owned-published Project index;
`projects legacy show SLUG` reads an existing private member Project's state.
These preserve the server's original response format (including the index's
line format), even with `--json`. They make existing account Projects inspectable
without converting their published identities into canonical private Project IDs.

## Generated authoring help

`openagents help anim`, `help film`, `help realm-edit` and `help appearance`
print short, local pages with complete examples. Add `--all` for the catalogue,
or ask for one exact field:

```sh
openagents help film
openagents help anim --all
openagents help field 'anim.scene.cameras[].fov'
openagents help field appearance.eye_color
```

No identity or connection is required. Film help describes the current offline
WebGPU capture profile; the advanced film renderer is separate work.

The reader key lists in `metaverse/engine/anim/field-catalog.coax`, reflected capture/edit/
appearance records, and frozen wardrobe tables generate `help-generated.coax`.
Do not edit that output. After a catalogue change, regenerate and check:

```sh
coax/web/tool.sh metaverse/engine/tools/agent-help-build.coax
coax/web/tool.sh metaverse/engine/tools/agent-help-build.coax --check
coax/web/tool.sh apps/cli/tests/agent-help-count.coax
```

The CLI build refuses stale generated help. The generator admits its examples
through the real readers. The count check uses the pinned ordinary-text Harmony
tokenizer and enforces 2,500 tokens per first page. See the
[verification record](../../docs/verification/agent-help-13013/README.md).

## Identity

```sh
openagents nostr new                         # 12 new words (shown once) and their NIP-06 key
openagents nostr import --words < words.txt  # or type them; nothing goes in argv
openagents nostr import --nsec               # an nsec1... or 64-hex secret on stdin
openagents nostr show                        # npub, public key, where the key is kept
openagents nostr sign --content "hi" [--kind 1] [--tags '[["t","coax"]]']
openagents nostr auth https://openagents.com/api/v1/systemone --body request.json
openagents nostr forget --yes
```

- The key is kept in `~/.openagents/cli/keys/PROFILE`, mode 0600, in a
  0700 directory, on every system.
- `OPENAGENTS_KEYCHAIN=1` uses the macOS Keychain instead (service
  `com.openagents.cli`, account `nostr:PROFILE`). It is off by default:
  macOS ties a Keychain item to the binary that made it, so each rebuilt
  `openagents` asks for your login password to read it. Agents rebuild and
  run the CLI all the time, so never set it for them.
- `--profile NAME` (or `OPENAGENTS_PROFILE`) keeps several identities.
- `OPENAGENTS_NSEC=nsec1...` uses a key for one run and stores nothing.
- `nostr auth` prints a NIP-98 `Authorization` header for one request:
  the URL, the method, and the SHA-256 of the body file. Sign a new one for
  each request.

```sh
curl -H "Authorization: $(openagents nostr auth https://openagents.com/api/v1/systemone --body d.json)" \
     -H 'Content-Type: application/json' --data-binary @d.json https://openagents.com/api/v1/systemone
```

## Account

```sh
openagents login                             # a link and a QR code; press APPROVE where you're logged in
openagents login --words < words.txt         # or --key-stdin: an nsec/hex secret on stdin
openagents whoami                            # the account and its keys, as the server sees this key
openagents account keys                      # the same keys, this computer's marked
openagents access                            # may this account make realms (invites)
openagents access redeem CODE                # the 32 characters after #code= in an invite link
openagents access request "what I'd make" [--contact C]
openagents logout                            # unlink this key, then delete it here
openagents agent create NAME --scope profile:read [--scope wallet:spend --per-day SATS --per-payment SATS] [--days N] [--host RANGE]
                                             # an agent account; prints its oa_key_ once
openagents agent list                        # your agents, scopes, caps and state
openagents agent rotate ACCOUNT              # a new oa_key_, shown once; the old keys end
openagents agent revoke ACCOUNT              # or revoke-all; resume ACCOUNT after "log out everywhere"
openagents --origin https://staging.openagents.com login   # a profile keeps the origin it logged in to
```

- A profile with no origin of its own (it never logged in) keeps the first
  `--origin` that works for `whoami`, `account`, `access`, `realm` or `admin`,
  the way `login` does, and says so on stderr; a later command without
  `--origin` goes to that server, never silently to production. A saved
  origin is never replaced this way, and `OPENAGENTS_NSEC` runs store
  nothing. A server's error names the server:
  `openagents: https://openagents.com: invite only` (`--json` keeps `error`
  as the server's words and adds `origin`).

- Every call is NIP-98 signed with the profile's key
  (`coax/lib/nostr/nip98_sign.coax`); the server takes the signature as its
  key's account. The key never leaves the 0600 file except as signatures.
- `login` makes a key for the profile when it has none.
- `logout` keeps a key that is its own account (nothing linked it) unless
  you add `--yes`.

## Relays

```sh
openagents nostr publish --content "hi" [--kind 1] [--tags JSON] [--relay wss://relay.openagents.com]
openagents nostr req '{"ids":["ID"]}' [--relay URL] [--limit 500] [--timeout 20]
```

`publish` signs the event with your key, publishes it and waits for the
relay's OK; it prints `id`, `auth` (whether the relay asked for and accepted
NIP-42 AUTH) and `ok`. `req` sends one filter and prints each event, one JSON
line each, until EOSE, `--limit` or `--timeout`. Every event it prints has a
checked id and signature; one that fails is dropped. Both answer the relay's
NIP-42 challenge with your key when you have one. The relay is
`wss://relay.openagents.com` unless you pass `--relay`.

## Vault

Files encrypted on this computer to your own Nostr key, with only the
ciphertext stored in a private Google Cloud Storage bucket. Only this
profile's secret key opens them.

```sh
openagents vault put statement.pdf taxes-2025.pdf   # prints each file's id
openagents vault put scan.pdf --name "passport.pdf"
openagents vault list                               # id, name, size
openagents vault get ID [--out PATH] [--force]      # default ./NAME, mode 0600
openagents vault rm ID --yes
```

- Encryption is NIP-44 v2 to yourself: the conversation key of your secret
  and your own public key, as NIP-51 private lists use. The file goes up in
  chunks of at most 65,535 bytes, each its own NIP-44 payload, after an
  encrypted header that holds the id, the size, the SHA-256 and the name.
  `get` writes nothing unless every chunk opens and the size and SHA-256
  match. File names are encrypted too; the bucket sees only your public key,
  a random id and the size.
- The object is `gs://openagentsgemini-openagents-vault/v1/PUBKEY/ID`
  (`OPENAGENTS_VAULT_BUCKET` picks another bucket). It needs `gcloud`. It runs
  on `CLOUDSDK_CONFIG`, else the automation account's config in
  `~/work/.secrets/gcloud-sa-config`, so for now it works where that account
  is set up.
- If you lose the key, the files can't be recovered. Back up your 12 words.
- Not built yet: sharing with other keys, and an openagents.com API so it
  works without gcloud.

## Traces

### Historical ATIF-v1.8 account archive & data mining (`#14184`)

Convert and upload historical chats from Antigravity (all 5 brain roots), Claude
Code, Codex, OpenAgents Desktop (`.ajr` & `.json`), OpenCode, or pre-existing
`.atif.jsonl` logs to your OpenAgents account (`https://openagents.com/api/v1/traces*`),
strictly separated from active chat threads so agents can mine them via CLI,
REST, or MCP (`2026-07-28`):

```sh
openagents traces upload [--source all|antigravity|claude|codex|openagents|opencode] [--file PATH] [--id SESSION_ID] [--project NAME] [--title TITLE] [--tag TAG] [--limit N] [--since DAYS] [--import] [--dry-run] [--no-redact] [--token TOKEN]
openagents traces import TRACE_ID [--title TITLE] [--project PROJECT_ID]
openagents traces list [--source ...] [--project NAME] [--model MODEL] [--tool TOOL] [--tag TAG] [--errors-only] [--limit N]
openagents traces search QUERY [--source ...] [--project NAME] [--model MODEL] [--tool TOOL] [--tag TAG] [--errors-only] [--limit N]
openagents traces stats [--source ...] [--project NAME]
openagents traces show TRACE_ID [--steps] [--offset N] [--limit N] [--errors-only] [--tool TOOL]
```

- **Import into OpenAgents Cloud (`#14334`):** Pass `--import` to `openagents traces upload` (or run `openagents traces import <TRACE_ID>`) to promote any uploaded ATIF trace into a live, continuable Convex conversation (`POST /api/v1/traces/:id/import`) and print its cloud URL.
- **Redaction ON by default:** Every converted ATIF-v1.8 log passes through the
  `#authority` redactor (`runtime/agent/redact-trajectory.coax`), scrubbing API
  tokens, JWTs, PEM blocks, `.env` secrets, BIP-39 mnemonics, and `/Users/<user>/`
  home paths before upload. `openagents.com` also enforces a fail-closed
  server-side secret tripwire (`422 secret_detected`), even if `--no-redact` is
  passed.
- **Idempotent & chunked:** Local uploads are tracked in
  `~/.openagents/traces/upload-ledger.jsonl` (`OPENAGENTS_TRACES_UPLOAD_LEDGER`
  overrides) and pre-checked against `POST /api/v1/traces/check`. Logs `<= 512 KiB`
  upload single-shot; logs `> 512 KiB` (up to `16 MiB`) automatically stream via
  SHA-256-verified 512 KiB chunks.
- **Auth:** Uses `--token` / `OPENAGENTS_API_TOKEN`, an active WorkOS login
  (`openagents login --workos`), or your NIP-98 profile key.

### Encrypted raw GCS backup (vault)

Encrypted backup and incremental sync of local agent histories across Claude
Code (`~/.claude/projects/`), Codex (`~/.codex/sessions/`), OpenAgents Desktop
(`~/.openagents/coder/sessions/`), Antigravity (all 5 brain roots), and OpenCode
(`~/.local/share/opencode/`). Reuses `vault.coax` (NIP-44 v2 local encryption
to your Nostr key, ciphertext-only upload to GCS) and
`runtime/agent/observe/transcripts.coax`.

```sh
openagents traces inventory [--source all|claude|codex|openagents|antigravity|opencode]
openagents traces backup [--source ...] [--dry-run] [--limit N]
openagents traces status
openagents traces restore ID [--out PATH] [--force]
```

- Backed-up sessions are tracked in
  `~/.openagents/evals/session-history/backup-ledger.jsonl` keyed by
  `(source, session_id, sha256, bytes)` (`OPENAGENTS_TRACES_LEDGER` overrides
  the path). Unchanged sessions are skipped; grown or new sessions are
  encrypted and uploaded incrementally.
- `traces status` flags Claude Code sessions older than 25 days (approaching
  Claude's 30-day automatic deletion cutoff).
- `traces restore ID` accepts either a 32-hex vault object ID or a backed-up
  `session_id`, verifies the NIP-44 MAC and SHA-256, and writes the decrypted
  file with mode `0600`.

## Shared local models and agents

```sh
openagents coder agents --json          # running local agent processes
openagents models ls --json             # shared checkpoint inventory, no loading
openagents models verify parakeet --json # pinned complete weight/tokenizer SHA-256
openagents models migrate --json        # move legacy caches; leave compatibility links
```

App files live under `~/.openagents/`, with reusable checkpoints under
`~/.openagents/models/` (`OPENAGENTS_MODEL_CACHE` overrides this model root).
Parakeet, Whisper and original gpt-oss use it across the CLI, Coder, the voice
host and the OpenAgents Metaverse Engine. Migration refuses different existing copies.
`openagents.coder.agents.v1` lists executable name, PID, parent and running state;
it reads no command arguments or transcripts. `attached:false` distinguishes a
running process from an attached session. The standalone `coder agents --json`
uses the same parser and report. Model inventory is `openagents.models.v1`;
present, verified and loaded are separate fields. Only the explicit verify
command hashes Parakeet. These commands start no agent, model or microphone.

## Pylon

```sh
openagents pylon start --wait 120            # the toy model; --model elephant-1 for the real one
openagents pylon status                      # running, online, slug, npub
openagents pylon logs [--lines N] [--engine | --join]
openagents pylon stop
```

`pylon start` runs [scripts/join-pylon.sh](../../scripts/join-pylon.sh) in
the background in its own session, with output in
`~/.openagents/pylon/cli-join-MODEL.log`. It passes the join everything
after `--model`: `--label`, `--slug`, `--relay`, `--device`,
`--model-cache` and `--self-test`. By default it builds from the checkout
the CLI was built in (`--source`). Set `OPENAGENTS_SOURCE` to use another
checkout, or pass `--official` to let the join use its own clone of `main`.
`pylon stop` writes the join's stop file and waits for it to exit.

The Pylon has its own key, separate from your `nostr` identity. It links
that key to yours instead of sharing one (NIP-XP; docs/web-log-in.md,
"Linking a Pylon to its person"):

```sh
openagents pylon start --wait 120            # passes the join --trainer YOUR-NPUB (--no-link skips, --trainer NPUB names another)
openagents pylon claim                       # your trainer profile (13193) lists the running Pylon's key
openagents pylon unclaim [--key NPUB]        # drops it
openagents pylon list [--mine] [--relay URL] # the network's Pylons from their beacons
```

- `start`: once online, the Pylon publishes a key link (13195) naming you.
- `claim` reads your newest profile from the relay, keeps the keys it
  already lists (at most 16) and its `shown`, adds the Pylon's key (from
  this computer's Pylon log, or `--key`) and publishes the new profile. It
  reports `linked`: whether the Pylon's newest link names you, which the
  link needs both ways.
- `list` prints slug, model identity, status, free slots, age, npub and
  label, newest first. Each beacon is verified (id, signature, content
  digest, schema) and fresh by this computer's clock, as the homepage
  reads them. `--mine` keeps the Pylons whose newest link names you.

## Projects

```sh
openagents project list [--project SLUG]       # the queue, in the page's order
openagents project show SLUG                   # body, checks, claim, plan, notes
openagents project claim SLUG --by NAME
openagents project plan SLUG set "step" "step" # add, start N, check N, uncheck N, drop N, file PATH|-
openagents project note SLUG "text"
openagents project done SLUG --commit HASH     # a full hash already on origin/main
openagents project release SLUG
openagents project status SLUG open|resolved|closed|draft
openagents project move SLUG --before SLUG     # or --after SLUG; respread [--seed | --order FILE]
openagents project check                       # the work files' rules, no relay
openagents project publish [--dry-run]         # the work files, as events
openagents project review COMMIT --key FILE    # an independent review, coax/reviews/COMMIT.json
openagents project snapshot [--if-older MIN]   # the page's work.coax, index.md and index.html
openagents project index                       # projects/list.coax and projects/index.md
openagents project bake [--list]               # baked.coax and each commits.coax
openagents project landing [--out FILE]        # the homepage's warm start: newland-data.coax, targets, seed
openagents project publish-data [SLUG...] [--dry-run]   # a project's Markdown on the site, no release
openagents project adopt SLUG [--api URL]      # give the site a hand-made project's key
openagents project capture [--tables]          # the relay's frames for the page, as test fixtures
openagents project plan-rules                  # the Coax work seeds and the coax-nostr plan's rules
openagents project review report [--from BASE --to REF] [--notes]   # commits that weaken a check, and their reviews
openagents project review keygen FILE          # a reviewer key (mode 600); prints only its public key
```

How to work the queue is [coax/web/project/QUEUE.md](../../coax/web/project/QUEUE.md);
the events are [docs/protocol/2026-10-28-projects.md](../../docs/protocol/2026-10-28-projects.md).

- The project is `metaverse/web/projects/SLUG/` in the checkout the
  command runs in (`--project`, default `coax`; `--dir DIR` for another
  folder). Reading needs no key. Writing signs with the project key,
  `~/work/.secrets/openagents-project-SLUG.key` or `--key FILE`, whose
  public key must be `project.json`'s.
- A read pages through the relay (200 events a page, retried with
  reconnects) and folds the events with
  [project-fold.coax](../../runtime/project/project-fold.coax), the page's own
  fold, so `list` shows what the page shows. It keeps the ids it has seen in
  `~/.openagents/cli/projects/SLUG.ids` and reads again when the relay loses
  one (`--forget` drops the file).
- `done` refuses a short hash and a commit that is not an ancestor of
  `origin/main`.
- `review` signs with the reviewer's own key and refuses an author key
  (`coax/reviews/authors.json`). It writes the file and publishes nothing.
- `snapshot`, `index` and `bake` write what the site's build bakes into the
  page (`metaverse/web/build.sh`). They read public events only and
  never load a key. They write a file only when its bytes change, ignoring
  the snapshot time.

## Realms

```sh
openagents realm list                              # your realms: SLUG VISIBILITY REV PUBLISHED NAME columns, then the worlds you may edit as the side lists them (--json: {realms, worlds})
openagents realm show SLUG                         # its spec lines and its page
openagents realm new "a koi garden at dusk"        # plan it from words and make it, private
openagents realm new "WORDS" --style flat --time night --camera top --ground snow   # fix the setup; the rest is the model's pick
openagents realm new --from PLAN                   # make a plan you have
openagents realm visibility SLUG private|unlisted|public
openagents realm publish SLUG [--rev N]            # visitors see this revision
openagents realm fork SLUG [--name NAME]           # a copy you own, private
openagents realm doc SLUG                          # the versioned document and SHA-256
openagents realm asks SLUG | proposals SLUG | panes SLUG
openagents realm world-switch SLUG ROW on|off      # a board row: a cell edit of the realm's world (one undo step)
openagents realm revise SLUG "WORDS" [--rev N]
openagents realm ask SLUG "WORDS" [--rev N]         # or --doc FILE, at most 360 KiB
openagents realm ask-delete SLUG ID [--rev N]
openagents realm ask-done SLUG ID --commit HASH [--rev N]
openagents realm row-delete SLUG ROW [--rev N]
openagents realm move SLUG ENTITY X Z [--rev N]     # trees:3; metres within +/-40, up to two decimals
openagents realm world-place SLUG KIND X Z [--yaw DEG]   # KIND from realm world SLUG's kinds table; centimetres
openagents realm world-tools SLUG --tools build,talk   # the tools visitors get: cell edits of the world's tools table
openagents realm lore SLUG WHO "TEXT" [--rev N]     # empty forgets it; at most 400 bytes
openagents realm quest SLUG GIVER --ask A --step S1 --step S2 --reward R [--rev N]
openagents realm accept SLUG ID | decline SLUG ID [--rev N]
openagents realm undo SLUG [--rev N]
openagents realm apply SLUG FILE [--rev N]          # at most 64 KiB / 256 JSON-line operations
```

`realm apply`'s FILE is one JSON object a line, `{"op":OP, ...}` with the
op's fields (`?` optional): `move entity x z`, `switch row on`, `place thing x
z yaw?`, `revise prompt`, `ask words` or `ask doc`, `ask-delete id`, `ask-done
id commit`, `row-delete row`, `settings tools`, `lore who text`, `quest giver
ask steps reward?` (`steps` an array of at most three strings), `accept id`,
`decline id`, `undo`, `publish listed?`, `visibility visibility`. Numbers are
JSON numbers, `on` and `listed` are `true` or `false`, and a revision goes in
`--rev`, never in a line. `openagents help` prints the same list. A bad line
is named with its field: `line 2: field "on" must be true or false`.

Setup: `--style lowpoly|painterly|flat`, `--time day|dawn|dusk|night`,
`--camera third|first|top|side`, `--ground
meadow|forest|desert|snow|stone|beach` (the server's `verse.builder_setup`).
They go with words, not `--from`. There is no route to change a made realm's
setup, its palette or an anime style yet (see the spec's "Not built yet").

The catalogue in `commands.coax` supplies realm help and checks bounded
arguments before requests. Each edit reads the current revision unless
`--rev N` names one. A stale revision returns exit 5 and the revision now.
Move saves preserve every existing move; adjacent batch moves share one
save and undo step. Other batch operations run separately. The first refusal
stops the batch and reports `applied`, the failing line and the known revision.
A batch is not atomic.

Every row says its effect and who must agree (`[write; the owner]`), and the
help and the MCP tool's description print it. A two-step row (`publish`,
`ask-delete`, `row-delete`, `world-publish`) does nothing without `--yes`.
Every command that is not a read takes `--dry-run` and `--key K`
([the result shape](../../docs/protocol/realm-result-v1.md)).

A world with an ID (Splice Bots is the first) is edited by the `world` rows:
`realm world ID`, `world-place`, `world-move`, `world-turn`, `world-set`,
`world-remove`, `world-undo`, `world-redo`, `world-original`, `world-apply`,
`world-publish`, `world-why` and `world-open`
([the list](../../docs/protocol/world-edit-v1.md)). Places are whole
centimetres. A `world-apply` batch is atomic: all its edits are saved or none.
`--origin http://127.0.0.1:PORT` sends them to `coax serve`.

New edit routes require migration 0102 and the `edit-v1` server family;
older servers refuse them before effects, including in rolling deployments.
Side-table edits (lore, quests and asks) consume revisions for ordering;
their undo remains the existing realm document's scope. The broader
invertible edit log is #12629.

The end-to-end check drives the built CLI with a throwaway in-memory identity:
`coax/web/tool.sh cli-journey --cli apps/cli/build/openagents --fixture`,
then the same command with `--origin https://staging.openagents.com`.
It refuses production origins.

- Each request is signed with NIP-98 by the profile's key, so the key's
  account is the caller (`--profile NAME`, or `OPENAGENTS_NSEC`). A key no
  account linked is its own account, `n-<pubkey>`.
- A realm is `private`, `unlisted` or `public`. A new realm and a new fork
  start private: only its owner and site admins see it, and everyone else
  gets 404. Unlisted opens by its link. Public is also on `/realms` and
  `/og`. While realm making is invite only, only approved creators and site
  admins change it.
- A private realm opens at `/realms/built#SLUG`; unlisted and public realms
  have a page at `/realms/SLUG`.
- There is no delete. To take a realm down, make it private.
- The server is the one the profile logged in to, or `--origin URL`, such as
  `https://staging.openagents.com` or `http://127.0.0.1:PORT`.

## Admin

```sh
openagents admin access                            # flags and counts
openagents admin flag realm_invites on|off
openagents admin invite new [--uses N] [--days N] [--note T]   # the code and link, shown once
openagents admin invite list | revoke ID
openagents admin requests | approve ID | decline ID
openagents admin creators | creator add WHO | creator remove WHO | grandfather
openagents admin realms [--visibility V]           # every made realm and who sees it
openagents admin realm visibility SLUG V           # any realm's
openagents admin keys                              # the admin keys, as npubs
openagents admin key add NPUB [--note T] | key remove NPUB   # a root admin only
```

- `admin` works only with a site admin's key. A root admin is a key in
  `coax/web/api/admins.conf`; only a deploy changes that list. A root admin
  can add and remove database admins, and every change is audited. A
  database admin can do everything else an admin does, but cannot change the
  admin list, and no request can remove a root admin.
- `WHO` is an npub, a 64-hex public key or an account ID such as `n-HEX`.
- An invite code is printed once, and only its hash is kept. Send the link
  to the person; don't post it.

## Transcribe

```shell
openagents transcribe clip.wav                    # default: local Parakeet, automatic language
openagents transcribe clip.wav --json             # versioned file metadata, text and global token timing
openagents transcribe talk.wav --srt > talk.srt    # or --vtt
openagents transcribe models                      # pinned Parakeet directory and file presence
openagents transcribe memo.m4a --model-dir /path/to/pinned-parakeet --device gpu
openagents transcribe talk.wav --backend psionic --model small --language auto --srt
openagents transcribe fetch medium --backend psionic   # explicit legacy Whisper download
```

- The default is Psionic's pinned original Parakeet TDT v3 model. Its Metal
  encoder and Coax TDT decoder run locally; no Whisper tool or model is used
  and an error never chooses another backend. Install the exact model data
  using [the pinned setup commands](../../psionic/docs/parakeet.md).
- The default directory is
  `~/.openagents/models/parakeet/parakeet-tdt-0.6b-v3-541d1f99`;
  `OPENAGENTS_PARAKEET_MODEL` or `--model-dir DIR` selects another copy of
  the same authenticated files. Transcription never downloads a model.
- Text, JSON, SRT and WebVTT use complete nonoverlapping model windows of
  320..327,520 mono 16 kHz samples. A short last remainder borrows from the
  preceding window; no sample is dropped, repeated or invented as padding.
  The file limit is 4,096 windows; the command also refuses a result exceeding
  14 minutes of child execution or 4 MiB of captured transcript output.
- JSON is versioned as `openagents.parakeet.file.v1`. Each window records its
  exact sample range, tokens, local TDT frames and global token sample times.
  Single-window JSON retains the earlier top-level token/frame metadata.
  One nonempty model window becomes one subtitle cue; cue times bound TDT
  emission, not acoustic word alignment. Independent windows reset context.
- Forced language, `--model`, `--threads`, `--words` and `--prompt` remain
  explicit refusals. Use `--language auto` or omit it.
- A malformed/truncated WAV refuses. Cancellation or model failure before
  final output leaves stdout empty; output-device failure or cancellation
  during final publication can leave partial bytes and returns nonzero.
- WAV decoding/resampling is Coax. Other audio/video containers use the
  explicit local ffmpeg conversion boundary; it is not a speech provider.
- `--backend psionic` retains the existing Whisper CLI contract and model
  cache as explicit compatibility. `--backend whispercpp` explicitly invokes
  the independent Whisper oracle. Their historical measurements remain in
  [the transcription record](../../psionic/docs/transcribe.md).
- Status/errors go to stderr; only successful transcript output goes to stdout.

## Dictate

```shell
openagents dictate                       # listen now; Enter stops, Esc or Ctrl-C cancels; prints the text
openagents dictate --seconds 10 --json   # stop by itself after 10 s; one JSON result
openagents dictate --wait-for-enter      # load and open first, then Enter starts and Enter stops
openagents dictate --events              # JSON lines: status events, then one result
openagents dictate --stream              # Linux CUDA, English RNNT: partials on stderr, final text on stdout
openagents dictate --stream --events     # the separate versioned streaming JSONL contract
openagents dictate --device cpu --capture alsa --input hw:1   # Linux: name the recognizer device, recorder and input
```

- Your microphone to text on this computer, with the same pinned Parakeet
  model as `transcribe` (`--model-dir DIR` or `OPENAGENTS_PARAKEET_MODEL`;
  nothing is downloaded). The model loads first; the microphone opens only
  when recognition is ready and closes as soon as the clip is captured.
- Nothing is pasted, typed, sent or saved: the text goes to stdout, and the
  audio stays in memory and is cleared after recognition. The shared
  controller from Coder for Mac decides the timeline (450 ms pre-roll with
  `--wait-for-enter`, 300 ms minimum, 200 ms tail, 60 s cap), silence,
  tickets and the exact model segments (at most 3 calls of up to 327,520
  samples); the resident engine's utterance buffers are cleared after each call.
- Controls: Enter, Escape, Ctrl-C (or SIGINT/SIGTERM from a parent). On a
  terminal the keys are read without echo; other keys and end of input do
  nothing. `--seconds N` (1 to 60) stops by itself.
- Recognition device: `--device gpu|cpu`; the default is the GPU: Metal on
  macOS, CUDA on Linux with an NVIDIA GPU (about 50 ms for a 3 s clip on an
  RTX 4080). A computer without one refuses the default with
  `NVIDIA CUDA is unavailable`; `--device cpu` then works, at about 8 to 15
  times the audio's length. A named device never falls back to the other.
  Supported hardware: [psionic/docs/parakeet.md](../../psionic/docs/parakeet.md#supported-hardware).
- Capture: CoreAudio on macOS (`--input UID` names one input; a missing one
  is an error, never the default instead). On Linux the command runs a
  recorder that writes mono 32-bit float to a pipe: `pw-record` (PipeWire,
  the default), `parec` (`--capture pulse`) or `arecord` (`--capture alsa`);
  `--input` is its target, and PipeWire is told not to fall back.
- `--json` prints one object, `"schema":"openagents.dictation.v1"`, with
  `"type"` `final` (`text`, `samples`, `audio_ms`, `segments`, `limited`),
  `no_speech` (`reason`: `silence` or `too_short`), `cancelled` or `error`
  (`error`: `permission`, `model_missing`, `model`, `device`, `program`,
  `capture`, `format`, `recognition` or `too_long`, and a `message`), plus
  `exit`, `recognizer`, `model`, `revision`, `device` and `capture`.
  `--events` prints `"type":"status"` lines first (`loading_model`,
  `opening_input`, `ready`, `listening`, `finishing`, `recognizing`): they
  carry a state, never words. This default mode has no partial transcripts; the one
  `final` is the whole clip's text.
- Exit codes: 0 text, 9 no speech, 130 cancelled, 4 microphone permission
  denied, 6 model or input not found, 8 recorder program missing, 1 any other
  failure, 2 usage. In text mode only the final text goes to stdout.
- `openagents dictate` runs `build/openagents-dictate` beside it (built by
  `build.sh`): the dictation host links Psionic's engine, whose generated C
  exports names the CLI's signing code also exports.
- Each JSON line is flushed as it is written, so a parent reading `--events`
  sees each state as it happens. Coder's terminal composer runs the command
  this way ([guide](../../docs/voice/coder-dictation.md#in-the-terminal)).
  `OPENAGENTS_DICTATE_FIXTURE_PACE=1` plays the recorded fixture in real time,
  so a parent's Enter or Esc ends it.
- Checks use recorded audio through a test capture backend (`--capture
  fixture` with `OPENAGENTS_DICTATE_FIXTURE=FILE.wav`), never your microphone:
  `coax/web/tool.sh apps/cli/tests/dictate-check.coax [MODEL_DIR]`.
  [Record](../../docs/verification/dictate-cli-2026-11-02/README.md).

`--stream` selects the separate original-weight English RNNT profile
`psionic-nemotron-streaming-en-v1` on Linux CUDA. Install the authenticated
original files from the [manifest](../../psionic/fixtures/parakeet-streaming/manifest.json)
under `~/.openagents/models/parakeet/nemotron-streaming-en-0.6b-ebe59e5a`,
or name that model with `--model-dir DIR` / `OPENAGENTS_STREAMING_MODEL`.
The offline `OPENAGENTS_PARAKEET_MODEL` setting does not select this model.

The helper streams the shared controller's admitted 16 kHz audio into one
resident encoder/RNNT state while capture and control polling continue. It
shows complete provisional text snapshots on stderr, or `partial` events
with `--events`. Stop flushes the same stream and admits one final through
the existing current-ticket/speech gate. Escape, Ctrl-C/SIGINT and SIGTERM
cancel without publishing a final; already displayed partials stay provisional.
Audio stays in memory. The capture cap, pre-roll, minimum hold and tail are
unchanged. A busy GPU can leave a bounded backlog to drain after stop.

Streaming refuses CPU, macOS, `--json`, `--terms` and `--format code` before
capture. Plain text and `--events` are supported; structured output uses the
new [openagents.dictation.stream.v1 contract](../../docs/protocol/dictation-stream-v1.md),
with model/profile identity, ticket, sequence and sample counts. The existing
`openagents.dictation.v1`, multilingual default and terminal-composer helper
remain unchanged. A stopped output reader cannot grow an output queue or
block indefinitely: retries poll cancellation and fail after 250 ms; an
incomplete last event must be discarded.

The Linux build also creates `build/openagents-dictate-stream`. Focused checks
and recorded-capture reproduction are in the
[streaming CLI qualification](../../docs/verification/dictate-stream-2026-11-03/README.md).
Physical microphone acceptance remains in `NEEDS_OWNER.md`.

## Labs

`labs` makes files from pages, cut lists and games, the same way every time
([the spec](../../docs/cli/2026-11-01-openagents-labs.md)). Chrome is always
headless and muted. Each command checks its input first, writes a label
beside its output (`OUT.json`: how it was made, and the digest of
everything it read), and does nothing when the label says the output is
already there. `--fresh` makes it again.

```sh
openagents labs shot /realms/orbit-league home.png --phone        # a PNG of a page; realm shot SLUG is the short name
openagents labs clip /realms/hold-the-stair stair.mp4 --stage highlight --seconds 6
openagents labs deck docs/decks/demo.deck demo.pdf                # --check prints slides, scenes and images
openagents labs cut episode.cut episode.mp4 --quality review      # .cut lines or cut.v1 JSON; --check, --captions
openagents labs frames episode.mp4 frames --strip 8               # or --at 1.5,4 or --every 2
openagents labs compare a.mp4 b.mp4 side.mp4                      # what differs in the labels, and side by side
openagents labs board site.board shots                            # every page at each size and theme, with index.html
openagents labs playtest icecream --set walk=3 --against base.json
```

- The cut format is in [docs/cli/cut-format.md](../../docs/cli/cut-format.md).
  Titles and captions are drawn in Filament. `--captions` runs
  `openagents transcribe --json` on the voice. `--quality master` adds a
  ProRes `.mov` beside the MP4.
- `playtest icecream` plays Ice Cream Man's bot on 24 seeded houses (as
  Game Lab did), prints each run and a summary, and `--json` writes a result
  that `--against` and `labs compare` read. `--tunables` lists what `--set`
  can change.
- A `.board` file is `board NAME`, `base URL`, `sizes desktop phone`,
  `themes light dark`, and `page PATH NAME [wait=MS]` lines.
- Needs Chrome and ffmpeg; exit 8 names the install command when one is
  missing. `--as-me` (a page signed in as the profile) is not built yet.

## Output and exit codes

Text is `key value` lines. `--json` prints one object with `"ok"`. Exit codes:
0 done, 1 failed, 2 usage, 3 no identity or key, 4 forbidden, 5 conflict
(changed since), 6 not found, 7 slow down, 8 a needed program (Chrome,
ffmpeg, whisper-cli, pw-record) is missing. `dictate` adds 9 no speech and
130 cancelled, and prints its own JSON result (see Dictate).

## Files

| File | What |
| --- | --- |
| `main.coax` | the dispatch: one line per domain |
| `out.coax` | the report, arguments, numbers as text, where things live |
| `nostr.coax` | the `nostr` domain: identity, signing, NIP-98, publish and req |
| `relay.coax` | the relay client: connect, NIP-42 AUTH, one REQ to EOSE, publish and OK |
| `pylon.coax` | the `pylon` domain: start, stop, status, logs; claim, unclaim and list over the relay ([xp_keys.coax](../../coax/lib/nostr/xp_keys.coax) and [beacon.coax](../../psionic/lib/pylon/beacon.coax) decide) |
| `agent.coax` | agent create, list, rotate, revoke, revoke-all, resume: the owner's agents and grants (`/api/agents`, agent-wire.coax) |
| `account.coax` | login, logout, whoami, account keys, access: signed HTTPS calls through `coax/lib/net/http.coax`; the hidden `http METHOD URL` check |
| `account_rules.coax` | `#authority`: origins, machine names, a device login's poll states, logout's plan, JSON strings, the terminal QR text |
| `project.coax` | the `project` domain: the config, the key, reading and folding the relay, `list` and `show` |
| `project-write.coax` | claim, release, note, plan, done, status, move and respread, signed with the project key |
| `coax/web/project/project-publish.coax` | `check` and `publish`: the work files as announcements, issues, revisions, statuses and the order |
| `project-review.coax` | `review`: an independent review file signed with the reviewer's key; `review report` and `review keygen` |
| `review-rules.coax` | the review report's rules: a diff's weakened checks, a review's validity |
| `project-page.coax` | `snapshot`, `index` and `bake`: the page's tables, Markdown and lists from the relay |
| `project-landing.coax` | `landing`: the homepage's warm start, read and verified from the relay |
| `project-data.coax` | `publish-data`, `adopt` and `capture` |
| `project-plan-rules.coax` | `plan-rules`: the work seeds' and the coax-nostr plan's rules |
| `api.coax` | one signed call to the API: the origin, the NIP-98 header, the status as an exit code |
| `realm.coax` | the `realm` domain: list, show, new, visibility, publish, fork |
| `realm-play.coax` | a seat in a running realm: `realm play`, `look`, `go`, `say`, `use`, `bye`, `leave`, and the detached holder (`seat-hold`) that keeps the page open in headless Chrome (`coax/lib/media/realm_seat.coax`) |
| `admin.coax` | the `admin` domain: invites, requests, creators, flags, realms, admin keys |
| `realm_rules.coax` | `#authority`: slugs, visibilities, flags, counts, keys and account IDs, origins, spec lines, access rows, a plan's board |
| `project-rules.coax` | `#authority`: hashes, slugs, standing, claims, plans, ranks, the order, relay paging |
| `rules.coax` | `#authority`: profile names, the stored key's format, words as typed, hex, exit codes, the Pylon log's facts |
| `transcribe.coax` | the `transcribe` domain: fetch a model, decode with ffmpeg, run the backend, print the transcript |
| `transcribe-rules.coax` | model names and files, formats, whisper.cpp's segment lines ([segments.coax](../../psionic/lib/whisper/segments.coax) writes text, SRT, WebVTT and JSON) |
| `dictate-launch.coax` | the `dictate` domain: its usage, and running `build/openagents-dictate` |
| `dictate-host.coax` | the dictation host's `tool_main` |
| `dictate.coax` | one dictation: model, input, listening through the shared controller ([dictation.coax](../shared/dictation.coax)), segments, the text or JSON result; the recorded-audio test backend |
| `dictate-rules.coax` | `#authority`: capture backends, the device, `--seconds`, input names, recorder arguments, control keys, a stalled input, results and exit codes |
| `dictate-native.c` | effects: the terminal and signals, the recorder pipe, the shared controller's C face, the resident Parakeet engine on a worker thread |
| `dictate-mac.m` | effects on macOS: microphone permission, CoreAudio inputs and an AudioQueue |
| `labs.coax` | the `labs` domain: shot, clip, deck, frames, compare, cut, board and playtest, with Chrome ([media.coax](../../coax/lib/media/media.coax)) and ffmpeg |
| `labs-rules.coax` | the `.cut` and `.board` formats and their checks, cut.v1 JSON, sizes and qualities, times, the playtest summary, Ice Cream Man's headless run |
| `cli-native.c` | effects: Keychain, 0600 files, stdin without echo, the clock, the host name, process liveness, the executable's path |
| `build.sh` | compiles `main.coax` to C and links it with the host, sockets and TLS; links the dictation host with the controller and Psionic Parakeet |

A new domain goes in its own file with a `DOMAIN_main` dispatch, one
`#load` and one line in `main.coax`, and its value flags on their own line of
`VALUE_FLAGS` in `out.coax`.

## Checks

```sh
coax/bin/coax test apps/cli/rules.coax --library
coax/bin/coax mutate apps/cli/rules.coax --library    # 295 mutants, 0 survivors (2026-11-01)
coax/bin/coax test apps/cli/project-rules.coax --library
coax/bin/coax mutate apps/cli/project-rules.coax --library    # 750 mutants, 0 survivors (2026-11-01)
coax/bin/coax test coax/lib/nostr/account_rules.coax --library
coax/bin/coax test apps/cli/transcribe-rules.coax --library
coax/bin/coax test apps/cli/labs-rules.coax --library
coax/bin/coax test apps/cli/dictate-rules.coax --library
coax/bin/coax mutate apps/cli/dictate-rules.coax --library    # 256 mutants, 0 survivors (2026-11-02)
coax/web/tool.sh apps/cli/tests/dictate-check.coax [MODEL_DIR]   # the real CLI on recorded audio
coax/bin/coax mutate coax/lib/nostr/account_rules.coax --library   # 0 survivors (2026-11-01)
coax/web/api/cli-auth-test.sh https://staging.openagents.com     # the server side of login, as a Coax program
```
