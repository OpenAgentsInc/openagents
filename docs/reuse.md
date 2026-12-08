# Reuse what exists

Owner rule, 2026-11-11: **never hand-roll something the repository already
has.** Before you write a UI control, theme token, agent session loop, voice
capture pipeline, protocol parser, hash, or `#authority` policy, find the shared
owner in the table below and use it. If it falls short, extend the shared module
so every surface gets the fix. Never write a second copy, and never write a
"small local version for now".

If nothing fits, say so in your commit message and put the new code in the
lowest reusable layer (`packages/*` for TypeScript/Effect UI, `runtime/*` for
OpenAgents Coax product logic, `protocols/*` for Bitcoin/Nostr/wire schemas, or
`vendor/coax` / `vendor/psionic` upstream when generic), never inside a single
route or screen.

## Product UI, Agent & Effect Workspace (`packages/*` + `apps/*`)

Every TypeScript workspace package uses the `@openagentsinc/*` npm scope. Zero
frontend Coax UI lives in this repository.

| You need | Use | Where |
| --- | --- | --- |
| Buttons, inputs, dialogs, menus, tabs, tables, badges, markdown/prose, code blocks, diffs, composer, sidebar, settings primitives, or theme tokens across Web, Desktop, iOS, and Android | Shared `@effect/ui` component library and design system | `packages/ui/` (`@openagentsinc/ui`) |
| Shared domain schemas, provider/model catalogs, billing/credit types, turn routing schemas, or isomorphic zero-`.wasm` `OA3E` post-quantum E2EE (`X25519 + ML-KEM-768`, `Ed25519 + ML-DSA-65`, Passkey PRF / Recovery Kit / SAS key hierarchy, PQ-MLS TreeKEM) | Shared Effect v4 schemas, catalogs & PQC E2EE core ([05-implementation-reference.md](encryption/05-implementation-reference.md)) | `packages/shared/` (`@openagentsinc/shared`: `e2ee-v3.ts`, `e2ee-v3-browser.ts`, `e2ee-key-hierarchy.ts`, `pq-mls-team.ts`) |
| Embedded coding agent runtime, `@opencode/sdk/effect` + `@opencode/plugin/effect` orchestration, BYOK / Psionic / SubQ / Fireworks provider adapters, local sidecar routing, or Layer 1 local disk field encryption (`oa_loc1:`) | Shared Effect agent package & `localFieldCipher` | `packages/agent/` (`@openagentsinc/agent`: `localFieldCipher.ts`) |
| Server-side Cloud KMS envelope encryption (`oa_v2:`), per-tenant 5-minute RAM DEK cache, or Enterprise BYOK/CMEK (`423 Locked` kill-switch) | Canonical KMS & vault crypto services ([05-implementation-reference.md](encryption/05-implementation-reference.md)) | `apps/web/src/server/crypto/` (`VaultCryptoV2.ts`, `CloudKmsProvider.ts`, `EncryptionKeyService.ts`) |
| Gemini Live / realtime voice UI, audio capture controls, and voice tool bindings | Shared Effect voice package | `packages/voice/` (`@openagentsinc/voice`) |
| Agent Client Protocol (ACP) client/server framing, session lifecycle, and TCK-verified Effect v4 streams | Standalone Effect ACP SDK | `packages/effect-acp/` (`@openagentsinc/effect-acp`) |
| WebGL / WebGPU 3D viewport primitives inside `@effect/ui` surfaces | Shared Effect 3D package | `packages/effect-3d/` (`@openagentsinc/effect-3d`) |
| Full OpenAgents web application, mobile WebUI bundle (`pnpm build:mobile`), Effect MCP 2026 server, Confect/Convex control plane, USD `creditLedger` conservation, or open sandbox bridge | Canonical web & cloud app | `apps/web/` (`@openagentsinc/web`) |
| Cross-platform Electron desktop shell, preload IPC bridge, updater, and bundled Psionic sidecar staging | Canonical Desktop app | `apps/desktop/` (`apps/desktop/script/stage-psionic.ts`, `apps/desktop/build.sh`) |
| iOS WKWebView shell (`Generated/WebUI/`, zero `.wasm`) or Android native wrapper | Mobile app shells | `apps/ios/`, `apps/android/` |

## OpenAgents Coax Runtime, CLI & Daemon (`runtime/*` + `apps/{cli,daemon}/`)

In-repo `.coax` files import generic Coax and Psionic libraries via `@coax/*`
and `@psionic/*` (`coax.toml`).

| You need | Use | Where |
| --- | --- | --- |
| `openagents` command-line verbs (account, chat, projects, tasks, environments, dictate, transcribe, pylon, executor, relay, mcp, sync) | Canonical Coax CLI | `apps/cli/` (`apps/cli/build.sh`) |
| Resident `openagents-host` daemon, workspace/task broker, scheduled-task evaluation, wake catch-up, and webhook replay dedupe | Daemon host & `#authority` desktop policies | `apps/daemon/` (`host.coax`), `runtime/agent/desktop/scheduled.coax`, `runtime/agent/desktop/webhook-auth.coax` |
| Sandbox/worker turn loop, unconditional 8-core-tool mounting, and System One repo-aware auto routing | OpenAgents worker runtime | `runtime/agent/runtime/oa-worker.coax`, `runtime/agent/core/` |
| Desktop worktrees, local chat library sync, signed app update verification, and `#authority` embedded browser URL/scheme confinement | Portable desktop runtime & policies | `runtime/agent/desktop/`, `runtime/agent/chat-library*.coax`, `runtime/agent/workspace/` |
| Paired/remote environment enrollment, task preparation, chunked input, live SDK model offers, and verified transcript capture | Environment execution contracts & codecs | `runtime/agent/environment/` |
| Delegation router (`RouteRequest` / `RouteDecision`) across connected machines, coding harnesses, and models | Router policy & wire codecs | `runtime/agent/router/`, `runtime/agent/engine/route.coax` |
| Read-only foreign session reader (`coder_session_read`), `ATIF-v1.8` trajectory conversion, redaction, and session logs (`openagents.session.v1`) | Session & observability readers | `runtime/agent/observe/` (`claude-history.coax`, `atif-convert.coax`), `runtime/agent/session/`, `runtime/agent/redact-trajectory.coax` |
| Agent working memory (deduplicated file reads, findings, edits, staleness tracking, finish gate) or Coax compiler-intelligence queries (`coax query`/`check`/`deps`) | Workmem & compiler intel | `runtime/agent/workmem/`, `runtime/agent/intel/` |
| iOS Simulator management (`oasim` Unix socket helper & MCP tools — never raw `simctl` in product code) | Device simulator library | `runtime/agent/device/` |
| Local Parakeet dictation (`#authority` hold/silence/slice policy, CoreAudio device UID pinning, code-aware text rewrite, streaming wire) | Dictation & local inventory libraries | `runtime/dictation/`, `runtime/local/` |
| WorkOS authentication flows, PKCE/device/session state, account settings, and Nostr identity rotation codecs | WorkOS & identity runtime | `runtime/workos/`, `runtime/access/` |
| Durable cloud/project chat wire codecs, NIP-98 HTTP auth helpers, and Convex live sync client | Cloud, project & Convex sync libraries | `runtime/cloud/`, `runtime/project/`, `runtime/convex-sync/`, `runtime/repo/`, `runtime/boat/` |
| Recursive Language Models (safe Python-subset context programming) or benchmark harnesses (Terminal-Bench, GBench, Lean) | RLM & evaluation runtimes | `runtime/rlm/`, `runtime/tbench/`, `runtime/gbench/`, `runtime/lean/` |
| Spark/Lightning wallet policies, loopback wallet RPC, LNURL, maker tips, voice metering, capability-economy sat splits/receipts/payouts, and referral/promo-credit `#authority` rules | Payments context (`#authority`, 0 surviving mutants) | `runtime/pay/` ([runtime/pay/INVARIANTS.md](../runtime/pay/INVARIANTS.md)) |

## Protocols, Wire Contracts, `@coax/*` & `@psionic/*` (`protocols/*` + `vendor/*`)

| You need | Use | Where |
| --- | --- | --- |
| Wire or stored shapes (protobuf descriptors, JSON profiles, domain events, third-party ACLs) | Canonical schema tree & wire registry (`./vendor/coax/coax/web/tool.sh wire-check`, `scripts/proto.sh check`) | `protocols/proto/` (`protocols/proto/registry.json`, `protocols/proto/modules.json`; [README](../protocols/proto/README.md)) |
| Bitcoin P2P, script, chainstate, write-back coin cache, address/tx index, mempool, PSBT, descriptors, Lightning, or LNURL | Bitcoin & Lightning protocol libraries | `@coax/bitcoin/*`, `@coax/lightning/*`, `@coax/lnaddr/*` (`vendor/coax/coax/lib/`), `protocols/bitcoin/` |
| Nostr events, Schnorr/BIP-340, NIP-06, NIP-42, NIP-44, NIP-59/client journal, NIP-98, NIP-X402, or Coax Nostr relay | Nostr libraries & relay | `@coax/nostr/*`, `@coax/x402/*` (`vendor/coax/coax/lib/`), `protocols/nostr/` (`protocols/nostr/relay/`) |
| Cryptography (SHA-256/512, HMAC, HKDF, ChaCha20-Poly1305, secp256k1, Ed25519, X25519, FIPS 202/203 ML-KEM hybrid envelopes) | Coax crypto stdlib | `@coax/crypto/*` (`vendor/coax/coax/lib/crypto/`) |
| JSON (`jv_*`, `jo_*`, closed shapes), protobuf `#import_proto`, CSV, UTF-8/base64/hex, HTTP, WebSocket, TLS (`// tool.sh: tls`), files, processes, clocks, or native sanitizer test runners | Coax stdlib | `@coax/json/*`, `@coax/proto/*`, `@coax/text/*`, `@coax/net/*`, `@coax/sys/*`, `@coax/mcp/*` (`vendor/coax/coax/lib/`) |
| System One / Gemini Decisions API wire requests, answers, and fallback routing | System One client | `@coax/systemone/*` (`vendor/coax/coax/lib/systemone/`), `@coax/gateway/*` |
| Tensors, autodiff, Metal/CUDA kernels, GGUF/quantized inference, Parakeet/Whisper ASR, Pylon mesh, Executor Network settlement, or local Inkling/Ergo sidecars | Psionic ML engine (`OpenAgentsInc/psionic`) | `@psionic/*` (`vendor/psionic/psionic/lib/`) |

## How to check before writing

1. Search for existing implementations by capability rather than guessing a file name:
   - TypeScript / Effect UI: `rg -n "pattern" packages/ apps/web/src/`
   - Coax runtime / stdlib: `rg -n "pattern" runtime/ protocols/ vendor/coax/coax/lib/ vendor/psionic/psionic/lib/`
2. Read the shared module's header comment, exports, and `#test` / `*.test.ts` suite before adding surface area.
3. Prefer extending the lowest shared owner (`packages/ui/` or `packages/shared/` over `apps/desktop/`; `@coax/*` or `runtime/*` over `apps/cli/`) while respecting `contexts.txt` (`./vendor/coax/coax/web/tool.sh layer-check`).
4. When registering any new wire or persisted JSON/protobuf shape, add its schema and single owning codec to `protocols/proto/registry.json` and verify `./vendor/coax/coax/web/tool.sh wire-check`.
