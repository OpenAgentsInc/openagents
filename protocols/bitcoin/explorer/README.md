# Bitcoin explorer

A Coax/WebGPU interface over the node's read-only
[HTTP v1 projection](../../../docs/protocol/bitcoin-explorer-v1.md). It shows the
network, committed snapshot and pow-only profile. Search accepts a block
height or hash, full txid or address. Blocks link to transactions;
transactions link to their block, previous transactions, output addresses
and spending transactions. Address pages show confirmed balances, history
and output states. Balances include immature coinbase outputs.

Build from the repository root:

```sh
coax/web/tool.sh bitcoin/explorer/build.coax
```

Build the full-chain native service:

```sh
coax/web/tool.sh bitcoin/explorer/native-build.coax
```

Fetch headers through our P2P sync, then admit raw block files and build the
complete explorer state. `BLOCK_DIRECTORY` can be a Core `blocks` directory;
Core is an import source, never the query backend. The node checks every
active body through its own header, Merkle, witness and light-coin rules.

```sh
coax/web/tool.sh protocols/bitcoin/examples/live/sync-node.coax --chain signet --now UNIX_SECONDS --peer HOST:PORT --blocks 1 --headers-out HEADERS --seconds 660
bitcoin/explorer/build/native-release/explorer-node signet STATE BLOCK_DIRECTORY HEADERS UNIX_SECONDS 8822 protocols/bitcoin/explorer
```

The optional trailing arguments are `ARENA_BYTES OVERFLOW_DIRECTORY
SEGMENT_BYTES BUDGET_MS`. The default arena capacity is 128 GiB of virtual address
space, committed as needed; a small fixture can use 268435456 bytes. Journal
segments target one GiB and preserve the unchanged KV v1 format. New segments
can use a dedicated overflow directory on another filesystem; existing
segments are found in either configured directory. The writer exclusively
locks state and overflow storage. An atomic frame can exceed a smaller
configured segment target. Files and names require exclusive ownership;
raw imported records must remain immutable. A partial interior journal never
becomes a repaired prefix. The node keeps its own `STATE.headers` archive.

Port zero runs one import slice and exits. Each slice has a thirteen-minute
budget. Port zero exits 75 at a synced checkpoint when more blocks remain.
A listening service retains its arena and serves unavailable data while
paused; update `STATE.continue` to resume the next slice. Restart replay also
uses bounded slices, advancing at whole-frame boundaries without rebuilding
the retained prefix. A port-zero restart can exit 75 during replay; use a
listener for large journals so continuation retains that work. The optional
budget is milliseconds from 1 to 780000. Segment names must form a contiguous
inventory; an unavailable archive target refuses the restart. Each owned
directory is bounded at 4,096 names.
A complete durable cursor reads query bodies on demand through its block
receipts. Raw-file cataloging runs when another block needs admission.
A missing body returns unavailable data for its route; restoring the same
immutable file recovers that route without changing the cursor.
The node also notices a header-feed replacement made during initial import. No data pages are served before the admitted tip
reaches the preferred known header. Once serving, the node watches atomic
replacements of `HEADERS` and follows reorgs using its retained headers and
raw block directory. A reorg is one state frame; the bounded workspace
refuses branches larger than 4,096 blocks, 128 MiB of bodies or a 64 MiB
state frame. Parser bounds are 30,000 inputs, 120,000 outputs, 100,000 witness
items per transaction and 70,000 transactions per block; the header tree
holds 600,000 entries. Exceeding a bound refuses explicitly.

For the smaller chapter-125 teaching adapter, populate an address-index
state, then serve both API and page:

```sh
coax/web/tool.sh protocols/bitcoin/examples/live/explorer-api.coax regtest STATE BLOCKFILE 8822 0 protocols/bitcoin/explorer
```

Use `signet` for signet state. The listener is loopback. `0` disables the
test connection limit. The final argument enables this repository-local
page: its index, compiled Wasm and generated shader are served beside an
exact allowlist of unchanged shared browser-host modules from `coax/web/`.
No arbitrary path is served. Use the same root layout when packaging it.
Without the final argument the process serves only the API.

The browser updates its tip every ten seconds and refreshes the complete
page when the hash changes, including a same-height reorg. Failed requests
clear visible data; recovery requests a fresh page. Navigation cancels old
requests, and response ownership prevents late replies from replacing newer
snapshots. Engine replacement reissues effects canceled by the host.

Lists show twenty rows per page, with previous/next controls. Hashes and
addresses wrap fully; public identifiers can be copied. `/` focuses search;
Enter submits, Escape leaves it. Text supports caret movement, selection,
paste and copy through the shared keyboard adapter. Tab reaches the mirrored
controls and the canvas draws their focus. The fallback describes the API
when WebGPU is unavailable.

The browser bounds one reply at 16 MiB and 65,536 JSON nodes. A reply that
does not fit becomes unavailable data; it is never presented as a complete
truncated history. The service has its own documented finite bounds. The
full native service is qualified at frozen signet height 329,338 against
Core/Electrs references, with typed searches and desktop/mobile visual
review. The [reference record](../../../docs/verification/bitcoin-explorer-reference-2026-11-03.md)
states the sampled coverage and retains the results and screenshots.

Checks:

```sh
coax/bin/coax mutate protocols/bitcoin/explorer/model.coax --root-only --jobs 8
coax/bin/coax mutate coax/lib/bitcoin/explorer-assets.coax --root-only --jobs 8
coax/web/tool.sh wgsl-module bitcoin/explorer/gpu.coax bitcoin/explorer/explorer.wgsl bitcoin/explorer/gpu.module --check
python3 coax/tests/bitcoin/explorer-browser.py --sanitize-with coax/bin/coax
```

The independent fixture oracle computes balances from raw blocks and drives
the real durable writer and API. The headless browser checks search,
transaction spent/unspent states, links, keyboard focus, desktop/mobile,
both reorg directions, unavailable state and recovery. Screenshots are
written under ignored `build/verification/`. See the
[verification record](../../../docs/verification/bitcoin-explorer-ui-2026-11-03.md).

Native storage and process checks:

```sh
coax/web/tool.sh bitcoin/explorer/native-build.coax --sanitize
python3 coax/tests/bitcoin/explorer-node.py --node bitcoin/explorer/build/native-sanitized/explorer-node --browser
python3 coax/tests/bitcoin/kvstream.py --coax coax/bin/coax --mode sanitized
coax/bin/coax mutate coax/lib/bitcoin/addrindex-private.coax --root-only --jobs 8
coax/bin/coax mutate coax/lib/bitcoin/kvstream.coax --root-only --jobs 8
```

The retained Core 32.1/Electrs 0.11.0 fixtures also check real validated
regtest branches through the native node and one open browser:

```sh
python3 coax/tests/bitcoin/explorer-core-browser.py --node bitcoin/explorer/build/native-release/explorer-node --fixture protocols/bitcoin/fixtures/explorer-core-reorg
```

The oracle records Core and Electrs on the same frozen chain, then compares
the own-node service without either reference running. The public signet
record is `protocols/bitcoin/fixtures/explorer-signet-329338.json`:

```sh
python3 coax/tests/bitcoin/explorer-reference.py --fixture protocols/bitcoin/fixtures/explorer-signet-329338.json --api http://127.0.0.1:8822
```

See [the reference record](../../../docs/verification/bitcoin-explorer-reference-2026-11-03.md)
for provenance, coverage and the completed full-signet acceptance results.

The MEMPOOL page shows bounded local unconfirmed observations, their exact
fees and serialized virtual-size rates. It labels them unvalidated, reports
received/omitted counts and refreshes every ten seconds. Confirmed balances
remain confirmed-only. This is chapter 82's partial explorer profile;
script execution and full acceptance/relay policy remain planned.

The native service reads an atomically replaced `STATE.mempool` feed. The
Coax collector records new P2P announcements during a bounded interval:

```sh
coax/web/tool.sh protocols/bitcoin/examples/live/mempool-peer.coax signet HOST PORT UNIX_SECONDS STATE.mempool 660
```

No feed means unavailable observations. The
[separate protocol](../../../docs/protocol/bitcoin-mempool-v1.md) documents
parent resolution, conflicts, limits and the observation timestamp. The
independent check uses Core's retained public fee references:

```sh
python3 coax/tests/bitcoin/mempool.py --fixture protocols/bitcoin/fixtures/explorer-core-reorg --node bitcoin/explorer/build/native-release/explorer-node --peer coax/web/build/tools/mempool-peer-COMPILER_SHA256
```

Build the collector once through `tool.sh`; its binary name includes the
compiler's SHA-256. Use `--skip-peer` for the additional sanitized native
profile after the unchanged wire collector has passed. See the
[mempool verification record](../../../docs/verification/bitcoin-explorer-mempool-2026-11-03.md).
