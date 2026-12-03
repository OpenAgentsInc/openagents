# Bounded contexts and context map

This page documents the bounded contexts of `OpenAgentsInc/openagents` in its
post-extraction 8-directory layout (`apps/`, `packages/`, `runtime/`,
`protocols/`, `docs/`, `evals/`, `scripts/`, `vendor/`), matching the
machine-checked ownership rules in [`contexts.txt`](../../contexts.txt)
(`./vendor/coax/coax/web/tool.sh layer-check`) and wire-codec ownership in
[`protocols/proto/registry.json`](../../protocols/proto/registry.json)
(`./vendor/coax/coax/web/tool.sh wire-check`).

For shared domain terms and naming rules, see the
[glossary](../books/glossary.md). For per-context invariants, see
[INVARIANTS.md](../../INVARIANTS.md).

## Bounded contexts

Every context is classified as **Core** (primary product differentiator),
**Supporting** (product domain capability built for OpenAgents), or **Generic**
(general-purpose language/compiler runtime, external protocol standard, or
authentication plumbing).

| Context (`contexts.txt` slug) | Owned paths | Class | Allowed `#load` targets (`may load:`) | Responsibilities |
| --- | --- | --- | --- | --- |
| **`coder`** | `apps/cli/`, `apps/daemon/`, `apps/desktop/`, `apps/ios/`, `apps/android/`, `runtime/agent/`, `runtime/boat/`, `runtime/inky/`, `runtime/microcoder/`, `runtime/gateway/`, `runtime/rlm/`, `runtime/repo/`, `runtime/lean/`, `runtime/tbench/`, `runtime/gbench/`, `runtime/dictation/`, `runtime/local/`, `runtime/convex-sync/`, `runtime/tui/`, `vendor/coax/coax/lib/microcoder/`, `vendor/coax/coax/lib/gateway/` | Core | `psionic`, `nostr`, `protocol`, `toolchain`, `agent-core`, `identity`, `chat`, `projects`, `payments` | Coding agent runtime (`oa-worker`), `openagents` CLI, `openagents-host` daemon, delegation router, paired environments, session/trajectory readers, local dictation, and evaluation runners ([apps/INVARIANTS.md](../../apps/INVARIANTS.md), `docs/books/coder/`). |
| **`agent-core`** | `runtime/agent/core/` | Core (shared kernel) | `protocol`, `toolchain` | Low-level pure agent member, turn, and message primitives shared across `coder` and `chat` without upward dependencies. |
| **`web`** | `apps/web/`, `packages/` (`@openagentsinc/{shared,ui,agent,voice,effect-acp,effect-3d}`) | Core | `toolchain` | Unified Apache-2.0 TypeScript / Effect v4 / `@effect/ui` product UI, Effect MCP 2026 server, Confect/Convex control plane, USD `creditLedger` conservation, and mobile WebUI bundle. |
| **`chat`** | `runtime/cloud/account-chat*`, `runtime/cloud/project-chat-policy.coax`, `runtime/cloud/tool-wire.coax` | Supporting | `coder`, `identity`, `projects`, `protocol`, `toolchain`, `agent-core` | Durable account and project conversation/turn/event codecs (`openagents.chat.*.v2alpha1`) and turn admission policies. |
| **`projects`** | `runtime/project/`, `runtime/cloud/projects-chat-wire.coax` | Supporting | `identity`, `payments`, `nostr`, `psionic`, `toolchain` | Account-owned Projects, instructions, knowledge bindings, landing folds, and publication codecs (`openagents.projects.*.v1alpha1`). |
| **`identity`** | `runtime/workos/`, `runtime/access/`, `runtime/cloud/agent-wire.coax`, `runtime/cloud/auth-policy.coax`, `runtime/cloud/agent-policy.coax` | Generic | `nostr`, `toolchain` | WorkOS authentication flows, device/session tokens, account settings, access phrases, and Nostr identity rotation (`openagents.account.identity.*`). |
| **`payments`** | `runtime/pay/`, `protocols/bitcoin/`, `vendor/psionic/psionic/lib/peer/executor-settlement.coax`, `vendor/coax/coax/lib/{bitcoin,lightning,lnaddr}/`, `vendor/coax/coax/lib/nostr/{nipkeys*,vault-wallet.coax}`, `protocols/nostr/examples/{agent-treasury.coax,checks/agent-treasury.coax}`, `protocols/nostr/tools/treasury.coax` | Supporting | `nostr`, `identity`, `toolchain` | `#authority` money, Spark wallet, Lightning Address, voice-metering, referral/promo-credit, capability-payout, and Bitcoin protocol/explorer modules ([runtime/pay/INVARIANTS.md](../../runtime/pay/INVARIANTS.md), [protocols/bitcoin/INVARIANTS.md](../../protocols/bitcoin/INVARIANTS.md)). |
| **`psionic`** | `vendor/psionic/psionic/`, `vendor/coax/coax/lib/systemone/` | Core (submodule `OpenAgentsInc/psionic`) | `nostr`, `protocol`, `payments`, `toolchain` | Pure-Coax ML tensors, autodiff, Metal/CUDA kernels, System One / Decisions API wire, Parakeet/Whisper ASR, Pylon mesh, and Executor Network ([vendor/psionic/psionic/INVARIANTS.md](../../vendor/psionic/psionic/INVARIANTS.md)). |
| **`nostr`** | `protocols/nostr/`, `vendor/coax/coax/lib/nostr/` | Generic | `toolchain` | Nostr protocol implementations, NIP-06/42/44/59/98, client journals, Nostr relay (`protocols/nostr/relay/`), and pinned NIP specifications ([protocols/nostr/INVARIANTS.md](../../protocols/nostr/INVARIANTS.md)). |
| **`protocol`** | `protocols/proto/` | Supporting (published language) | *(none)* | Canonical `.proto` contracts, frozen `compatibility/*.pb` baselines, compiled `descriptors/*.pb`, and `registry.json` wire catalog. |
| **`toolchain`** | `vendor/coax/coax/` (including `base58.coax`, `hash160.coax`, `hash.coax`, `consent.coax`) | Generic (submodule `OpenAgentsInc/coax`) | *(none)* | Coax compiler, mutation engine, standard library (`@coax/*`), TLS host bridge, and repository check tools (`layer-check`, `wire-check`, `tools-check`, `prepush`). |

## Context map

Arrows point from downstream consumer to upstream supplier (`DOWNSTREAM --> UPSTREAM`).

```mermaid
flowchart LR
  WEB["web (apps/web + packages/@openagentsinc/*)"]
  CODER["coder (apps/{cli,daemon,desktop,ios,android} + runtime/agent/*)"]
  ACORE["agent-core (runtime/agent/core)"]
  CHAT["chat (runtime/cloud/account-chat*)"]
  PROJ["projects (runtime/project)"]
  AUTH["identity (runtime/workos + runtime/access)"]
  PAY["payments (runtime/pay + protocols/bitcoin)"]
  PSI["psionic (vendor/psionic + @coax/systemone)"]
  NOSTR["nostr (protocols/nostr + @coax/nostr)"]
  PROTO[("protocol (protocols/proto/registry.json)")]
  TOOL["toolchain (vendor/coax)"]

  CODER --> ACORE
  CODER --> CHAT
  CODER --> PROJ
  CODER --> AUTH
  CODER --> PAY
  CODER --> PSI
  CODER --> NOSTR
  CODER --> PROTO
  CODER --> TOOL

  CHAT --> ACORE
  CHAT --> CODER
  CHAT --> AUTH
  CHAT --> PROTO
  CHAT --> TOOL

  PROJ --> AUTH
  PROJ --> PAY
  PROJ --> NOSTR
  PROJ --> PSI
  PROJ --> TOOL

  PAY --> AUTH
  PAY --> NOSTR
  PAY --> TOOL

  PSI --> PAY
  PSI --> NOSTR
  PSI --> PROTO
  PSI --> TOOL

  AUTH --> NOSTR
  AUTH --> TOOL
  NOSTR --> TOOL
  ACORE --> PROTO
  ACORE --> TOOL
  WEB --> TOOL
```

## Dependency direction rules

1. **Toolchain and protocol sit at the bottom.** `toolchain` (`vendor/coax/coax/`) and
   `protocol` (`protocols/proto/`) load zero OpenAgents product contexts. Base58 and
   SHA-256/RIPEMD-160 (`base58.coax`, `hash160.coax`, `hash.coax`) belong to
   `toolchain` so BIP-32/NIP-06 key derivation in `nostr`/`toolchain` never depends
   upward on `payments`.
2. **Longest-prefix ownership wins in `contexts.txt`.** Specific file or subfolder
   prefixes (such as `runtime/agent/core/` under `agent-core`, or
   `vendor/coax/coax/lib/bitcoin/` under `payments` vs `base58.coax` under
   `toolchain`) override shorter parent prefixes cleanly.
3. **One registered codec per wire shape.** Every cross-process or persisted payload
   is registered in `protocols/proto/registry.json` with an `owner` context whose
   folders contain its single `codec` file (`./vendor/coax/coax/web/tool.sh wire-check`),
   while third-party formats (`external` rows: Claude Code JSONL, Codex JSON-RPC,
   MCP, provider HTTP bodies, Nostr NIPs) are parsed exclusively inside their
   designated anticorruption-layer folders.
4. **Support code never ships in product modules.** Product files in `runtime/cloud/`
   and `runtime/pay/` never `#load` test/check files directly; module checks attach
   via `#load "FILE" #test;` so normal compilation emits zero test code.

## The Payments folder (`runtime/pay/`)

Every product policy that decides money, metering, or promotional discounts lives in
`runtime/pay/` under `#authority` with zero surviving mutants:

| Rule | File |
| --- | --- |
| Spark wallet send, receive, and Bitcoin-only buy state machines | `runtime/pay/wallet.coax` |
| Read-only native wallet balance admission & wire codec (`openagents.wallet.balance.v1`) | `runtime/pay/wallet-balance-policy.coax`, `runtime/pay/wallet-balance-wire.coax` |
| Local loopback wallet RPC spend gate (`openagents.desktop.wallet-rpc.v1`) | `runtime/pay/wallet-rpc.coax` |
| Wallet backup card, vault encryption policy, and daily spend limits | `runtime/pay/wallet-backup.coax`, `runtime/pay/wallet-vault.coax`, `runtime/pay/wallet-vault-store.coax`, `runtime/pay/wallet-policy.coax` |
| Lightning Addresses (`openagents.payment.v1alpha1`) | `runtime/pay/lnaddr-policy.coax` |
| Maker tips and upgrades paid directly to a maker's address | `runtime/pay/makerpay-policy.coax` |
| Realtime voice free-tier and per-turn metering | `runtime/pay/voice-meter.coax` |
| Capability-economy satoshi pricing, signed call receipts, and exact-conservation payouts | `runtime/pay/price-policy.coax`, `runtime/pay/receipt-policy.coax`, `runtime/pay/payout-policy.coax` |
| Referral attribution, GitHub eligibility, milestone caps, kickbacks, and promo-credit spend order | `runtime/pay/referral-policy.coax` |

Generic cryptographic and Bitcoin/Lightning wire primitives (`@coax/bitcoin/*`,
`@coax/lightning/*`, `@coax/lnaddr/*`, `@coax/x402/*`) live in `vendor/coax/coax/lib/`
so protocol libraries remain reusable across standalone `OpenAgentsInc/coax` consumers,
while managed USD `creditLedger` ACID transactions for OpenAgents v1.0 Cloud live in
`apps/web/confect/` ([runtime/pay/INVARIANTS.md](../../runtime/pay/INVARIANTS.md)).
