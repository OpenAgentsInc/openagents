# `coax/lib/convex-sync/` — Pure `#authority` Coax/C Convex WebSocket Sync Client

Zero-heap, allocation-bounded Convex Sync Protocol v1 client written in pure `#authority` Coax (modeled on `convex-esp32` and `convex-js/src/browser/sync/protocol.ts`) for OpenAgents Phase 5B (#14160). Compiles to a self-contained `< 100 KiB` C11 object for macOS, Linux, Windows, iOS, `apps/openagents-cli`, and `oa-worker`.

## Architecture & Modules

| File | Policy | Responsibility |
| --- | --- | --- |
| `ts.coax` | `#authority` | Canonical RFC 4648 LE-u64 base64 timestamp codec (`cxs_u64_to_b64` / `cxs_b64_to_u64`), RFC 4122 UUIDv4 formatting & validation, Convex deployment → WebSocket URL normalization (`/api/1.45.0/sync`), and deterministic exponential reconnect backoff with `FatalError` penalty floor |
| `wire.coax` | `#authority` | Wire encoders for all Client → Server frames (`Connect`, `Authenticate` (`User`/`Admin`/`None`), `ModifyQuerySet` (`Add`/`Remove` + optional `journal`), `Mutation`, `Action`) and zero-copy decoders for all Server → Client frames (`Transition` (`QueryUpdated`/`QueryRemoved`/`QueryFailed`), `TransitionChunk`, `MutationResponse`, `ActionResponse`, `AuthError`, `FatalError`, `Ping`) |
| `chunk.coax` | `#authority` | Multi-part `TransitionChunk` reassembler with strict in-order sequencing, consistent `transitionId`/`totalParts` enforcement, `CXS_CHUNK_MAX_PARTS` (64) ceiling, and direct JSON-unescaped overflow-checked writes into caller-owned buffers |
| `session.coax` | `#authority` | Sans-I/O `CxsSession` state machine: stable `sessionId`, monotonic `connectionCount` & `maxObservedTimestamp`, bounded tables (`CXS_MAX_SUBS=16`, `CXS_MAX_REQS=16`, `CXS_MAX_QUEUE=32`), duplicate/overflow query ID rejection, reconnect replay (`Connect` → `Authenticate` → full `ModifyQuerySet` with journals → `Mutation` `requestId` dedup replay + non-idempotent in-flight `Action` cancellation), `MutationResponse` deduplication, and `AuthError`/`FatalError` state transitions |
| `sync_token.coax` | `#authority` | Option A1 `POST /api/auth/sync-token` JSON decoder (`deploymentUrl`, `token`, `account`, `expiresAt`/`expiresIn`), compact 3-segment JWT structural validation, and proactive refresh policy |
| `transport.coax` | `#effects` | Thin cross-platform TLS/WebSocket transport adapter over `coax/lib/net/relay_conn.coax` (`socket-native.c` + `tls-native.c` + `entropy-foreign.c`) |
| `c_unit.coax` | `#export_c` | C11 ABI library compilation unit (`coax c ... --library --header convex_sync.h`) |
| `checks.coax` | `#authority` | End-to-end golden JSON vectors, 4-part `TransitionChunk` reassembly, Option A1 reconnect/dedup/error lifecycle, and deterministic truncation/mutation fuzz checks |
| `c_fuzz_check.c` | C11 test | Native C11 ASan/UBSan ABI & 5,000-frame adversarial fuzz harness |
| `verify.sh` | script | Runs `coax test`, `coax mutate` (0 surviving mutants), C11 ASan/UBSan fuzzing, and `< 100 KiB` object size gate |

## Verification

```bash
chmod +x coax/lib/convex-sync/verify.sh
./coax/lib/convex-sync/verify.sh
```

Or run Coax checks directly:

```bash
./coax/bin/coax test coax/lib/convex-sync/checks.coax
./coax/bin/coax mutate coax/lib/convex-sync/checks.coax \
  --unit coax/lib/convex-sync/ts.coax \
  --unit coax/lib/convex-sync/wire.coax \
  --unit coax/lib/convex-sync/chunk.coax \
  --unit coax/lib/convex-sync/session.coax \
  --unit coax/lib/convex-sync/sync_token.coax \
  --native
```

## CLI Integration (`apps/openagents-cli/`)

```bash
openagents sync token [--origin URL] [--json]
openagents sync status [--convex-url URL] [--sync-token JWT] [--json]
openagents sync conversations [--limit 20] [--timeout 10000]
openagents sync environments [--timeout 10000]
openagents sync query conversations:list --args '{"limit":10}'
openagents sync watch conversations:list --count 5 --timeout 60000
```
