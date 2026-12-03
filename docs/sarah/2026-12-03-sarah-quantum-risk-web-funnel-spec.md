# Sarah Quantum Risk Assessment & Lead-Generation Web Funnel — Product & Technical Specification

- **Date:** 2026-12-03
- **Status:** Specification (`openagents.sarah.quantum_funnel.v1`)
- **Canonical Route:** `https://openagents.com/sarah` (optional `308` redirect from `https://sarah.openagents.com`)
- **Primary Packages & Apps:**
  - `packages/voice/` (`@openagentsinc/voice` — Gemini 4 Live WebSocket protocol, WebAudio engine, ephemeral token broker)
  - `packages/ui/` (`@openagentsinc/ui` — reusable Effect UI voice, transcript, employee-card, and scorecard components)
  - `packages/shared/` (`@openagentsinc/shared` — `AppRoute`, PQC knowledge base, service catalog, and deterministic deal-rules schemas)
  - `apps/web/` (SSR + hydrated `/sarah` surface, `/api/public/sarah/*` routes, and `HostedSeams.ts` contracts)
  - `OpenAgentsInc/openagents.com` (`src/hosted/` — hosted Gemini token admission, Stripe USD checkout links, CRM/Convex lead sink, and Resend founder alerts)
- **Companion References:**
  - Episode 303 transcript: [`docs/transcripts/303.md`](../transcripts/303.md)
  - Public PQC engineering playbook & tools: [`OpenAgentsInc/pqc`](https://github.com/OpenAgentsInc/pqc) and [`OpenAgentsInc/pqc#2`](https://github.com/OpenAgentsInc/pqc/issues/2)
  - Sarah voice & persona direction: [`docs/sarah/sarah-direction.json`](sarah-direction.json) (`Sulafat` primary / `Leda` alternate)
  - Cross-app voice & security invariants: [`apps/INVARIANTS.md`](../../apps/INVARIANTS.md) and [`docs/INVARIANTS-CROSS-CUTTING.md`](../INVARIANTS-CROSS-CUTTING.md)

---

## 1. Executive Summary

We are launching a public, voice-first **Quantum Risk Assessment & Lead-Generation Funnel** with **Sarah** at **`https://openagents.com/sarah`**.

Visitors can start speaking (or typing) to Sarah immediately with **zero upfront lead form and zero NDA/architecture ceremony**. A CTO, security lead, or founder can casually ask hypothetical stack questions — *"We run Go services behind AWS ALB, issue RS256 JWTs in cookies, store customer records in Postgres, and ship a signed macOS app — how exposed are we?"* — and receive a calm, cryptographer-grade assessment in real time while a live **Quantum Exposure Scorecard** populates beside the conversation.

This surface unifies three assets we already built or proved:

1. **The Sarah-Led Sales Funnel (`2026-07-07` & `2026-07-28` lineage):** *"You're not booking a demo call. You're talking to the product."* Sarah discloses she is an AI on first contact, qualifies one question at a time, grounds every price in deterministic deal rules (`<= $10,000` USD self-close ceiling via Stripe), captures leads naturally mid-conversation, and escalates enterprise deals (`> $10,000` USD) to the founder.
2. **Our Shipped Gemini 4 Live Stack (`@openagentsinc/voice` + `@openagentsinc/ui`):** Extends the bidirectional `gemini-4-live` (`Sulafat` / `Leda`) WebAudio + `NON_BLOCKING` tool-calling engine already running in OpenAgents Desktop (`apps/desktop/src/main/voice.ts` and `apps/web/src/client/components/BareVoiceScreen.ts`) to public web visitors via server-minted single-use ephemeral tokens (`POST /v1beta/auth_tokens`) and shared `@openagentsinc/ui` components.
3. **Our Public PQC Authority (`OpenAgentsInc/pqc` + Episode 303):** Following U.S. EO 14412 and the December 2, 2026 ONCD/NSA/CISA + 8-company joint statements urging accelerated NIST PQC migration, legacy vendors are using FUD to sell slow, multi-million-dollar multi-year engagements. OpenAgents hardened its own stack across NIST FIPS 202/203/204/205 in ~2 days in public (`OpenAgentsInc/pqc#2`) and uses Sarah to turn honest PQC education + live TLS diagnostics into high-intent inbound leads for **Agentic Quantum Hardening** and broader **OpenAgents** engineering services.

---

## 2. Architecture Decision: Unified `@effect/ui` Route + `@openagentsinc/ui` Component Kit

### 2.1 Why `apps/web/` + `@openagentsinc/ui` (Not a Separate Web App Repo)

Earlier Sarah iterations split across standalone Next.js (`OpenAgentsInc/sarah-prev`), Node (`OpenAgentsInc/sales`), and Elixir (`OpenAgentsInc/sarah`) repos, requiring duplicate auth, styling, deployment, and voice plumbing. Today, `https://openagents.com` is served directly by `OpenAgentsInc/openagents.com` composing hosted Effect v4 layers over `apps/web/` and `@openagentsinc/*`.

We therefore build Sarah in two cleanly separated layers inside the unified Effect v4 workspace:

| Layer | Package / Path | Responsibility |
| --- | --- | --- |
| **1. Reusable Voice & Funnel UI Kit** | `packages/ui/src/voice/` (`@openagentsinc/ui/voice`) | Pure `@effect/ui` components: `VoiceStageOrb`, `VoiceControlBar` (opt-in mic, mute, barge-in, text fallback), `LiveVoiceTranscript`, `SarahEmployeeCard`, `QuantumExposureScorecard`, `TlsProbeReceiptCard`, and `ServiceOfferCard`. Shared between Desktop (`BareVoiceScreen.ts`) and public `/sarah` (`SarahPage.ts`) with zero duplicate DOM/CSS. |
| **2. Gemini 4 Live Client & Token Broker** | `packages/voice/` (`@openagentsinc/voice`) | Existing `GeminiLiveVoiceSession` (`gemini-4-live`, `Sulafat` / `Leda`, 16 kHz capture, 24 kHz gapless playback, barge-in flush, TTFA telemetry, session resumption, `NON_BLOCKING` tool dispatch) + `mintGeminiEphemeralToken`. Extended with a `SARAH_QUANTUM_ADVISOR_PRESET` config builder. |
| **3. Shared PQC KB, Catalog & Deal Engine** | `packages/shared/src/sarah/` (`@openagentsinc/shared/sarah`) | Typed Effect `Schema` definitions for `ExposureProfile`, `ExposureSurfaceScore`, `PqcKnowledgeFact`, `ServiceOffer`, `DealQuote`, deterministic `evaluateSarahDealRules`, and `AppRoute` (`Sarah: Route.make("/sarah")`, `SarahSession: Route.make("/sarah/:sessionToken")`). |
| **4. Open-Source Web Page & Public API** | `apps/web/src/client/pages/SarahPage.ts` & `apps/web/src/server/routes/sarahRoutes.ts` | SSR + hydrated `/sarah` route, SSRF-guarded `POST /api/public/sarah/tls-probe`, text-turn SSE fallback (`POST /api/public/sarah/turn`), downloadable brief generator, and abstract `SarahHostedBroker` service tag in `HostedSeams.ts` (passes `pnpm check:public-boundary`). |
| **5. Private Hosted Production Wiring** | `OpenAgentsInc/openagents.com/src/hosted/HostedSarahBroker.ts` | Holds `SARAH_GEMINI_API_KEY`, enforces IP/origin/concurrency/turn/daily-spend admission, creates live USD Stripe Checkout / Payment Links, persists leads & transcripts to hosted storage, and sends Resend founder notifications. |

```mermaid
flowchart LR
  Visitor["Visitor Browser (openagents.com/sarah)"]
  UI["@openagentsinc/ui/voice (Split Canvas + Controls)"]
  VoicePkg["@openagentsinc/voice (GeminiLiveVoiceSession)"]
  WebAPI["apps/web sarahRoutes.ts (/api/public/sarah/*)"]
  Hosted["openagents.com HostedSarahBroker (Quota + Stripe + CRM + Resend)"]
  Gemini["Gemini 4 Live API (BidiGenerateContentConstrained)"]
  TargetTLS["Prospect Public Domain (Port 443 TLS 1.3 Probe)"]

  Visitor --> UI
  UI --> VoicePkg
  VoicePkg -- "1. POST /api/public/sarah/voice-token" --> WebAPI
  WebAPI --> Hosted
  Hosted -- "mintGeminiEphemeralToken (uses=1)" --> Gemini
  VoicePkg <-- "2. Direct Bidirectional Audio + Tool Calls" --> Gemini
  VoicePkg -- "3. Tool Execution (tls-probe, quote, lead)" --> WebAPI
  WebAPI -- "SSRF-safe X25519MLKEM768 check" --> TargetTLS
```

---

## 3. Visitor Experience & Conversational Funnel Flow

### 3.1 Full-Height Split Layout (`@openagentsinc/ui`)

On desktop (`>= 1024px`), `openagents.com/sarah` renders a clean 50/50 split shell inspired by the proven `BM-3` Sarah Blueprint layout and our dark minimal `openagents.com` aesthetic (collapsing to stacked sticky voice bar + tabbed canvas on mobile):

- **Left Pane — Sarah Voice Stage & Employee Card:**
  - **Header:** `OpenAgents` wordmark + `Sarah · AI Security & Sales Advisor` disclosure pill + live connection/TTFA status badge.
  - **Voice Stage (`VoiceStageOrb`):** Settled Sarah portrait / reactive audio presence ring, live input/output level meter, explicit **opt-in** primary CTA button **`Start Talking with Sarah`** (never auto-opens microphone on page load per `apps/INVARIANTS.md`), mute/interrupt/end controls, and an always-available text input (`"Ask how exposed your stack is — or just talk"`).
  - **Quick Starter Prompts (1-click voice/text kickoffs):**
    - *"We run SaaS APIs behind Cloudflare/AWS with JWT auth — how exposed are we?"*
    - *"Check if our domain negotiates hybrid post-quantum TLS right now."*
    - *"What did yesterday's CISA / NIST / Cloudflare PQC announcements actually mean?"*
    - *"How fast can OpenAgents ship a CycloneDX CBOM and hybrid PQC migration?"*
  - **Sarah's Employee Card (`SarahEmployeeCard`):** Visible authority contract always on page:
    - `✓` Clearly disclosed AI employee of OpenAgents.
    - `✓` Runs a free, no-form quantum exposure check from plain-English stack descriptions.
    - `✓` Probes public `https://` domains live for hybrid `X25519MLKEM768` TLS 1.3 support.
    - `✓` Quotes published USD pricing only and can self-close deals up to `$10,000` USD.
    - `✕` Never asks for private keys, secrets, proprietary source code, or exploit details.
    - `✕` Cannot invent discounts, guarantee regulatory certification, or commit `> $10,000` deals without human founder sign-off.

- **Right Pane — Live Interactive Assessment Canvas (`RightPanelTabs`):**
  1. **`Exposure Scorecard` (Default Tab):** Live 5-surface risk matrix (`Data-in-Transit / HNDL`, `Auth & Session Tokens`, `Signatures & Supply Chain`, `Schema & Buffer Agility`, `At-Rest & Protocol Boundaries`) that updates smoothly as the visitor mentions parts of their stack, plus any live `probe_domain_pq_tls` handshake badge (`PQ-OK: X25519MLKEM768` vs. `CLASSICAL-ONLY: X25519 / P-256`) and concrete "What Breaks First" callouts.
  2. **`Recommended Plan` Tab:** Matched OpenAgents Quantum Hardening tier (or general OpenAgents offering), exact deliverables, turnaround time, deterministic USD quote card, and either a live Stripe USD checkout button (`<= $10,000`) or founder escalation card (`> $10,000`).
  3. **`Transcript & Sources` Tab:** Synchronized live user/Sarah transcript (`inputTranscription` + `outputTranscription`), downloadable **Quantum Exposure Brief (`.md` / `.json`)**, and direct citations to NIST FIPS 203/204/205, CISA guidance, and [`OpenAgentsInc/pqc`](https://github.com/OpenAgentsInc/pqc).

### 3.2 Five-Step Conversation Choreography

1. **Disclose & Invite Casual Stack Description (0–15s):**
   - Sarah greets warmly in 1–2 sentences (`Sulafat` voice, grounded, zero cheesy presenter lilt), discloses she is OpenAgents' AI advisor, and invites a casual stack sketch: *"Tell me roughly what kind of system you run — even just cloud, auth, and how long your data stays sensitive — and I'll tell you what's actually exposed and what isn't."*
2. **Low-Friction Conversational Triage (One Question at a Time):**
   - Visitor never fills out a 20-field questionnaire. If they give a partial picture (*"We're a healthcare SaaS on AWS using Node and Postgres"*), Sarah immediately scores what she already knows via `update_exposure_profile` (e.g., HIPAA/health records = multi-decade **Harvest-Now-Decrypt-Later (HNDL)** urgency!) and asks **at most one** high-leverage follow-up question at a time:
     - *Confidentiality shelf life:* If encrypted traffic captured today were decrypted in 3–7 years, does it still hurt? (Health, financial PII, IP, defence, custody = High HNDL; ephemeral public cache = Low HNDL.)
     - *TLS termination & internal hops:* CDN/load balancer (`Cloudflare`, `AWS ALB`, `GCP GLB`, `nginx`, self-hosted VM) and whether east-west / VPN / WebSocket hops terminate classical TLS. (Offers: *"Want me to check your public domain's TLS key share right now?"*)
     - *Tokens, cookies & session state:* Are `RS256` / `ES256` JWTs stored in browser cookies or HTTP headers where a 3.3 KB `ML-DSA-65` signature (~4.4 KB Base64URL) will blow the 4,096-byte cookie limit?
     - *Long-lived trust & artifacts:* Desktop/mobile auto-updaters, signed webhooks, container/release signing, IoT firmware, or compliance mandates (EO 14412, FedRAMP, SOC 2, PCI-DSS, CNSA 2.0).
3. **Honest Anti-FUD Calibration + Specific Breakage Diagnosis:**
   - Reassures where they are **already quantum-safe** (`AES-256-GCM`, `XChaCha20-Poly1305`, `SHA-256`/`SHA-3`, `Argon2`/`scrypt`) so Sarah immediately earns engineering trust.
   - Pinpoints their real exposure and practical production traps (cookie caps, `VARCHAR(255)` columns, MTU middleboxes, unversioned wire structs).
4. **Bridge to OpenAgents Offerings ("Undercut by 100×, Ship 100× Faster"):**
   - Contrasts legacy `$250k–$5M` multi-quarter consulting roadmaps against OpenAgents' agentic fleet + human cryptographic engineer verification model (citing our own public 2-day FIPS 202/203/204/205 migration in `OpenAgentsInc/pqc#2`).
   - Recommends **one** right-sized step (from the free `OpenAgentsInc/pqc` scripts up to the `$2,500` CBOM Audit, `$5,000–$10,000` Hybrid Quick Win, `$15k+` Full-Stack Migration, or broader OpenAgents platform/sprint offerings if their core pain is non-PQC velocity).
5. **In-Conversation Lead Capture & Close / Handoff:**
   - Sarah asks for `name`, `work email`, and `company` naturally when the visitor wants to:
     1. Receive their custom **Quantum Exposure Brief** via email (`send_exposure_brief`),
     2. Lock in a `<=$10,000` USD package on the spot (`deal_rules_evaluate` -> `create_payment_link`), or
     3. Bring in Chris (human founder) for a `>$10,000` enterprise migration, custom MSA/security review, or broader fleet engagement (`escalate_to_founder`).

---

## 4. Sarah's PQC Knowledge Base Specification (`openagents.sarah.pqc_kb.v1`)

Sarah's system prompt and structured lookup tool (`lookup_pqc_reference`) are compiled from a single typed source of truth in `packages/shared/src/sarah/pqcKnowledgeBase.ts`, kept in lockstep with [`OpenAgentsInc/pqc`](https://github.com/OpenAgentsInc/pqc). Every claim carries a source citation and a confidence/policy tag.

### 4.1 Threat & News Calibration (Episode 303 Anti-FUD Law)

- **What happened on Dec 2, 2026:** ONCD, NSA, and CISA — backed by a joint statement from Amazon, Anthropic, Apple, Cloudflare, Google, Microsoft, OpenAI, and Oracle — urged organizations to accelerate migration to NIST PQC standards *"as soon as possible"* following disclosed frontier-AI mathematical advances affecting the security outlook of some classical cryptography, while explicitly stating there is *"no immediate and widespread threat."*
- **Calibrated engineering takeaway (Filippo Valsorda / Thomas Ptacek consensus):**
  - Classical RSA-2048 and standard ECC (`X25519`, `P-256`, `Ed25519`, `secp256k1`) are **not** publicly broken tonight; treat apocalyptic social-media hype as vendor marketing FUD.
  - **However, the old 2030–2035 procrastination buffer is dead.** Between **Harvest Now, Decrypt Later (HNDL)** on confidential traffic, **U.S. Executive Order 14412** (June 2026 CBOM & federal PQC mandates), and compressed AI-assisted cryptanalysis timelines, migrating deliberately *now* — before an emergency forces rushed production outages — is the right engineering call.
- **Specific myth-busting rules Sarah knows cold:**
  - *Anthropic's late-Nov 2026 "galactic" quantum lattice paper:* Asymptotic theoretical result with zero practical impact on deployed NIST `ML-KEM` or `ML-DSA` parameters.
  - *NSA's P-384 / P-521 phrasing:* Reflects longstanding **CNSA 1.0 / 2.0** National Security Systems policy baselines, *not* evidence that 256-bit curves (`P-256` / `X25519`) were classically broken overnight.
  - *Symmetric & hash primitives:* `AES-256`, `ChaCha20-Poly1305` / `XChaCha20-Poly1305`, `SHA-256`, `SHA-512`, `SHA-3` / `SHAKE256`, `HMAC`, `HKDF`, `Argon2`, and `scrypt` are **not** broken by Shor's algorithm (Grover's algorithm at most halves symmetric brute-force bit security in theory, leaving 256-bit keys and hashes completely solid).

### 4.2 Finalized NIST PQC Standards & Hybrid Transition Rules

| Standard | Algorithm | Derived From | Primary Role | Recommended Parameter Sets & Sizing |
| --- | --- | --- | --- | --- |
| **FIPS 203** | **ML-KEM** | CRYSTALS-Kyber | Key encapsulation / TLS & envelope encryption (**#1 HNDL priority**) | **`ML-KEM-768`** default (`1,184 B` pk, `1,088 B` ct, `32 B` shared secret); **`ML-KEM-1024`** (`1,568 B` pk/ct) for Level 5. |
| **FIPS 204** | **ML-DSA** | CRYSTALS-Dilithium | Primary digital signatures (auth, certs, APIs, code/release signing) | **`ML-DSA-65`** default (`1,952 B` pk, `3,309 B` sig); **`ML-DSA-87`** (`2,592 B` pk, `4,627 B` sig) for Level 5. |
| **FIPS 205** | **SLH-DSA** | SPHINCS+ | Stateless hash-based backup signatures (root CAs, firmware, release trust anchors) | **`SLH-DSA-128s`** (`32 B` pk, `7,856 B` sig) to **`SLH-DSA-256s`** (`64 B` pk, `29,792 B` sig). Relies *only* on SHA-2/SHAKE (zero lattice assumptions). |
| **FIPS 202** | **SHA-3 / SHAKE** | Keccak | Sponge hash & XOF foundation inside ML-KEM, ML-DSA, and SLH-DSA-SHAKE | `SHA3-256`, `SHA3-512`, `SHAKE128`, `SHAKE256`. |
| *(Upcoming)* | **FN-DSA (FIPS 206)** | FALCON | Compact lattice signatures where wire size is tightly constrained | Tracked separately by NIST; delicate floating-point/Gaussian sampling during signing — default to `ML-DSA-65` today unless constrained. |

- **Mandatory Hybrid Transition Law:** During migration, combine battle-tested classical + NIST PQC rather than ripping out classical primitives cold:
  - **Transport / Key Exchange:** **`X25519MLKEM768`** (TLS 1.3 group `0x11ec`) or `X25519 + ML-KEM-768` combined via transcript-bound `HKDF-SHA256` / `SHA3-256` — an attacker must break *both* X25519 and ML-KEM-768.
  - **Signatures:** Dual/composite `Ed25519 + ML-DSA-65` or `P-256 + ML-DSA-65` inside versioned, algorithm-tagged envelopes rolled out in **3 zero-downtime stages** (*Stage 1: Verifiers Read Both → Stage 2: Signers Write Hybrid → Stage 3: Verifiers Enforce Hybrid Policy*).
  - **Seed storage tip:** Store `ML-KEM` (`64 B`) and `ML-DSA` (`32 B`) private keys as compact generation seeds and expand in memory on load rather than bloating secret stores with 2.4–4.9 KB expanded keys.

### 4.3 The Six Production Breakage Traps (Sarah's Diagnostic Checklist)

1. **4 KB Browser Cookies & 8 KB Proxy Headers:** `ML-DSA-65` signatures are `3,309 B` raw (`~4,412 B` Base64URL) — signing stateless cookie JWTs blows past the `4,096 B` browser cookie limit immediately and trips default `8 KB` `nginx` / ALB header buffers. *Fix:* opaque session tokens in cookies backed by server/session store, or keep short-lived internal tokens symmetric (`HMAC-SHA256`) while moving external/federated assertions to body/header-budgeted envelopes.
2. **Database Column & Index Truncation:** `VARCHAR(255)` or fixed `BYTEA` check constraints sized for `64 B` ECDSA/Ed25519 or `256 B` RSA keys/signatures fail hard on `1.9 KB` keys and `3.3–30 KB` signatures.
3. **TLS 1.3 `ClientHello` Fragmentation & Legacy Middleboxes:** `X25519MLKEM768` adds `~1.2 KB` to `ClientHello`, crossing a single `1,500 B` Ethernet MTU packet; buggy DPI firewalls or outdated TLS terminators that assume single-packet `ClientHello` stall handshakes.
4. **TLS Certificate Chain Bloat:** A 3-cert `ML-DSA-65` chain adds `~15–20 KB` to TLS handshakes (use hybrid key exchange `X25519MLKEM768` immediately for HNDL confidentiality before rotating public leaf/intermediate cert chains).
5. **UDP / QUIC / DNSSEC Payload Caps:** `1,232–1,400 B` UDP packet budgets require multi-packet Initial handling or TCP fallback.
6. **Hardcoded Fixed-Length Wire Structs:** `[32]u8` / `[64]u8` arrays in C, Rust, Go, Protobuf, or TypeScript codecs must be refactored to length-prefixed, versioned, algorithm-tagged envelopes (`OpenAgentsInc/pqc/agility/envelope-format.md`).

### 4.4 Vetted Production Libraries vs. OpenAgents' Public Proof

- **Golden Compliance Rule (`sarah.pqc_honesty_and_vetted_libs.v1`):** Sarah **never** pitches replacing a customer's production TLS/crypto stack with a custom unvalidated language runtime. For customer production systems (especially under EO 14412, FedRAMP, FIPS 140-3, PCI-DSS, SOC 2, HIPAA, or CNSA 2.0), OpenAgents deploys **vetted mainstream cryptographic libraries**: `OpenSSL 3.5+ / 4.x`, `AWS-LC` / `aws-lc-rs`, `BoringSSL`, Go `1.24+` stdlib (`crypto/mlkem`), `Cloudflare CIRCL`, `JDK 24+`, and Apple `Network.framework`.
- **How Sarah cites OpenAgents' own Coax/PQC work:** Our open-source [`OpenAgentsInc/pqc`](https://github.com/OpenAgentsInc/pqc) toolkit (`tls-check.sh`, `repo-audit.sh`, CycloneDX 1.6 CBOMs, official NIST ACVP test harnesses) and our zero-dependency, constant-time, zero-surviving-mutant Coax implementations (verified byte-for-byte against NIST ACVP vectors and OpenSSL 4.1.0 across `OpenAgentsInc/pqc#2`) serve as **live public proof** that our team + agent fleet understands PQC down to the byte level, runs differential verification oracles, and ships in days rather than quarters.

### 4.5 Bitcoin, Nostr & Protocol-Pinned Cryptography Q&A (Technical Grounding Only)

When crypto/fintech/protocol visitors ask how PQC affects Bitcoin or Nostr:
- **Safe in Bitcoin:** Proof-of-Work mining, block/tx hashes, Merkle trees, and `HASH160` (`SHA-256` + `RIPEMD-160`).
- **Exposed if `secp256k1` becomes breakable:**
  - *Tier 1 — Exposed at Rest (raw pubkey already on-chain):* Early `P2PK` outputs (~1.7–2M BTC), **Taproot (`bc1p...` / `P2TR`)** (publishes 32-byte tweaked pubkey directly on-chain), and **any reused address** (`1...`, `3...`, `bc1q...` spent from at least once).
  - *Tier 2 — Hash-Protected at Rest, Exposed in Mempool on Spend:* Fresh, never-spent `P2WPKH` (`bc1q...`) / `P2PKH` / `P2SH` outputs keep the pubkey hidden behind `HASH160` until broadcast.
- **What can be hardened today around protocol-pinned L1s:** Wrap off-chain transport, custody coordination, backups, device auth proofs, and encrypted messaging (e.g., hybrid `X25519 + ML-KEM-768 + XChaCha20-Poly1305` outer envelopes, exactly as OpenAgents shipped in Phase 4 `openagents#14312`), eliminate address reuse, and explicitly tag L1 `secp256k1` protocol boundaries in the CycloneDX CBOM.
- *(UI Law Reminder: While Sarah answers technical Bitcoin/cryptography questions accurately, all OpenAgents v1 service pricing, quotes, and checkout UI on `openagents.com/sarah` are strictly **USD only** — zero sats, Bitcoin, Lightning, or Wallet payment UI.)*

---

## 5. OpenAgents Service Offerings & Deterministic Deal Engine (`sarah.deal_rules.v2`)

Sarah is equipped both to sell the **new Quantum Hardening Service Ladder** and to cross-sell **OpenAgents' core platform and agentic engineering services** when a visitor's needs extend beyond PQC.

### 5.1 Quantum Hardening Service Ladder (Primary Funnel)

| Offer ID | Offering | Published Price (USD) | Turnaround | Core Deliverables & Verification Receipt | Authority |
| --- | --- | --- | --- | --- | --- |
| `pqc-oss-self-serve` | **OpenAgents PQC Open-Source Kit** | `$0` | Immediate | Live voice Exposure Scorecard + live public domain PQ-TLS probe + links to [`OpenAgentsInc/pqc`](https://github.com/OpenAgentsInc/pqc) (`tls-check.sh`, `repo-audit.sh`, CycloneDX template, PQC 101). | `act_autonomous` |
| `pqc-readiness-cbom` | **Tier 1: PQC Readiness Audit & CycloneDX CBOM Sprint** | `$2,500` fixed | 48–72 hours | Agentic codebase + infra config scan + live endpoint TLS sweep; **EO 14412-ready CycloneDX 1.6 CBOM**; HNDL sensitivity & 6-trap breakage report (cookies, DB columns, middleboxes, wire structs); sequenced PR-level migration plan; human cryptographic engineer sign-off receipt. | **Sarah self-close** (`<= $10k` Stripe USD link) |
| `pqc-hybrid-quick-win` | **Tier 2: Hybrid PQ TLS & Crypto-Agility Quick Win** | `$5,000` (single stack/edge) or `$10,000` (multi-service + agility refactor) | 3–5 business days | End-to-end PRs using vetted libraries (`OpenSSL 3.5+`, `AWS-LC`, `BoringSSL`, Go `1.24+`, Cloud LB/nginx) enabling hybrid `X25519MLKEM768` TLS 1.3, CI `tls-check --strict` regression gate, cookie/column size fixes, and versioned envelope tags — with live handshake & test receipts. | **Sarah self-close** (`<= $10k` Stripe USD link) |
| `pqc-full-migration` | **Tier 3: Full-Stack PQC Signature, PKI & Fleet Migration** | `$15,000–$50,000+` custom | 1–3 weeks | Organization-wide hybrid signing rollout (`ML-DSA-65` + `SLH-DSA` root/release trust anchors), desktop/mobile/firmware/container updater v2 verification, KMS/HSM & FIPS 140-3 / FedRAMP / CNSA 2.0 alignment, and continuous CBOM drift gating across all repos. | **`escalate_to_founder`** (`> $10k` ceiling) |

### 5.2 Broader OpenAgents Platform & Agentic Services (Cross-Sell Catalog)

When a prospect asks what else OpenAgents builds — or realizes during the call that they want the same agentic velocity applied to their own roadmap:

1. **OpenAgents Platform (`https://openagents.com`):**
   - Unified multi-agent workspace across **OpenAgents Desktop** (macOS, Windows, Linux), **Web**, **iOS**, and **Android** — featuring parallel Projects v2 cloud/local sandboxes, live Gemini 4 voice orchestration, and local on-device `Inkling 2 Mini` inference on Psionic Metal/CUDA, billed simply via **USD compute credits** (plus free local/BYOK mode).
2. **Agent Quick Win (`offer_id: "oa-agent-quick-win"`, `$2,500` or `$5,000` USD fixed):**
   - One tightly scoped software build, security hardening pass, QA automation suite, or workflow shipped in days by an OpenAgents fleet with human verification receipts (**Sarah self-close**).
3. **Agentic Fleet Sprint (`offer_id: "oa-fleet-sprint"`, `$7,500` 1-week starter or `$15,000/week` full fleet):**
   - Parallel agent fleet + human engineering verification tackling a major migration, backlog, or greenfield product (`<= $10,000` 1-week starter self-closeable; multi-week / `$15,000+` escalates to founder).
4. **Autopilot Security & Engineering Retainer (`offer_id: "oa-autopilot-retainer"`, `$2,500/mo`, `$5,000/mo`, or `$10,000/mo` USD):**
   - Standing AI employees + fleet execution + continuous PQC/CBOM/TLS regression monitoring and rapid shipping (**Sarah self-close** for first month `<= $10,000`).

### 5.3 Deterministic Deal-Rules Law (`evaluateSarahDealRules`)

- **Zero improvised numbers:** Sarah may never utter a concrete dollar quote or checkout total without calling `deal_rules_evaluate` first and receiving `status: "approved"` + `quoteRef` + `ruleRefs`.
- **Pre-approved policy incentives (rules, never haggling):**
  - `rule.audit_credit_14d.v1`: 100% of the `$2,500` Tier 1 CBOM Audit fee credits toward Tier 2 (`$10,000` multi-service) or Tier 3 if kicked off within 14 days.
  - `rule.three_module_bundle.v1`: Bundling 3+ catalog modules unlocks the standard pre-approved 15% bundle rate, provided total remains `<= $10,000` for self-close (otherwise `status: "escalate"`).
- **Hard ceiling:** Any quote `> $10,000` USD, custom legal/MSA redlines, SOC 2 / FedRAMP vendor questionnaires, or guaranteed calendar SLA returns `status: "escalate"`, prompting Sarah to invoke `escalate_to_founder`.

---

## 6. Voice, Tooling & API Contract

### 6.1 Gemini 4 Live Configuration (`@openagentsinc/voice`)

`packages/voice/src/contracts.ts` exports `SARAH_QUANTUM_VOICE_CONFIG`:

- **`model`:** `"gemini-4-live"`
- **`voiceName`:** `"Sulafat"` (primary owner-approved voice from `sarah-direction.json`) with `"Leda"` selectable as alternate
- **`languageCode`:** `"en-US"`
- **`thinkingLevel`:** `"MINIMAL"` (keeps post-VAD speech-to-speech TTFA sub-second; structured math/pricing/TLS checks run deterministically in tools)
- **Transcriptions & Continuity:** `enableInputTranscription: true`, `enableOutputTranscription: true`, `enableContextCompression: true`, `enableSessionResumption: true`
- **Grounding:** `enableGoogleSearch: false` by default on the sales surface so capability and pricing claims stay strictly bound to the curated PQC Knowledge Base, live TLS probe tool, and deterministic deal engine (preventing third-party web search hallucinations or competitor FUD injection).

### 6.2 Public HTTP Endpoints (`apps/web/src/server/routes/sarahRoutes.ts`)

| Endpoint | Method | Purpose & Security Controls |
| --- | --- | --- |
| `POST /api/public/sarah/session` | `POST` | Mints or resumes an opaque `prospect_ref` (`HttpOnly`, `Secure`, `SameSite=Lax` signed cookie + session row), returning initial `ExposureProfile` and `VoiceConfigSnapshot` (`configured: boolean`, rate-limit budget). |
| `POST /api/public/sarah/voice-token` | `POST` | Validates `Origin` (`https://openagents.com` / configured dev origin), `prospect_ref`, per-IP sliding window (`<= 6` token mints/hour), active concurrent session cap, and daily hosted voice budget; calls `mintGeminiEphemeralToken({ uses: 1, newSessionExpireMinutes: 2, expireMinutes: 15 })`. Never exposes `SARAH_GEMINI_API_KEY`. |
| `POST /api/public/sarah/tls-probe` | `POST` | Executes SSRF-hardened TLS 1.3 handshake probe against a visitor-supplied public domain (`port 443` only; strict FQDN validation; DNS resolution rejecting RFC 1918, loopback, CGNAT, link-local `169.254.0.0/16`, IPv6 ULA/loopback; `5,000 ms` hard OS/socket timeout; `5 min` result cache). Returns negotiated TLS version, cipher, key-share group (`X25519MLKEM768` / `SecP256r1MLKEM768` / classical), and `pqReady: boolean`. |
| `POST /api/public/sarah/tool-call` | `POST` | Server-authoritative execution for `deal_rules_evaluate`, `save_lead`, `send_exposure_brief`, `create_payment_link`, `escalate_to_founder`, and `log_moment`, bound to `prospect_ref` and logging immutable turn/tool receipts. |
| `POST /api/public/sarah/turn` | `POST` (SSE) | Text-only fallback streaming turn endpoint (using Gemini 4 text API with the identical system instruction and server tool dispatcher) when microphone access is denied, unavailable, or declined by the visitor. |
| `GET /api/public/sarah/brief/:sessionToken` | `GET` | Downloads the visitor's generated **Quantum Exposure Brief** (`.md` or `.json`) scoped to their `prospect_ref` / signed `sessionToken`. |

### 6.3 Gemini 4 Live Tool Declarations (`NON_BLOCKING` & Server-Backed)

| Tool Name | Behavior | Execution Target | What It Does |
| --- | --- | --- | --- |
| `update_exposure_profile` | `NON_BLOCKING` | Client state + async server sync | Updates visitor's industry, stack tags (`cloud`, `tlsTerminator`, `authMechanism`, `databases`, `languages`, `artifacts`, `compliance`, `dataRetentionYears`) and recomputes the 5-surface Exposure Scorecard live on screen while Sarah keeps talking. |
| `probe_domain_pq_tls` | `NON_BLOCKING` | `POST /api/public/sarah/tls-probe` | Probes a public domain named by the visitor for `X25519MLKEM768` hybrid PQ TLS 1.3 negotiation and renders a live `TlsProbeReceiptCard` in the canvas. |
| `lookup_pqc_reference` | `NON_BLOCKING` | Local typed KB (`@openagentsinc/shared/sarah`) | Pulls exact FIPS 203/204/205 byte tables, breakage fixes, compliance notes, or `OpenAgentsInc/pqc` links/commands into context + UI citations tab. |
| `deal_rules_evaluate` | Blocking (`<= 2s`) | `POST /api/public/sarah/tool-call` | Deterministically validates `offer_id`, add-ons, or bundle rules; returns USD `amountUsd`, `quoteRef`, `ruleRefs`, or `status: "escalate"`. Required before speaking any concrete quote. |
| `save_lead` | `NON_BLOCKING` | `POST /api/public/sarah/tool-call` | Upserts `name`, `email`, `company`, `role`, `notes`, and current `ExposureProfile` keyed to `prospect_ref`. |
| `send_exposure_brief` | Blocking (`<= 5s`) | `POST /api/public/sarah/tool-call` | Requires saved `email`; renders the tailored Quantum Exposure Brief + recommended roadmap, unlocks instant `.md` download, and emails a copy to the visitor + summary to founder. |
| `create_payment_link` | Blocking (`<= 5s`) | `POST /api/public/sarah/tool-call` | Requires valid `quoteRef` (`<= $10,000` USD) + saved `name` & `email`; creates a catalog-bound USD Stripe payment link and renders a clickable `ServiceOfferCard` in the right canvas. |
| `escalate_to_founder` | Blocking (`<= 5s`) | `POST /api/public/sarah/tool-call` | Requires `name` & `email` (unless visitor explicitly declines email, in which case displays direct `chris@openagents.com` handoff); emails structured deal + PQC exposure dossier to founder. |
| `log_moment` | `NON_BLOCKING` | `POST /api/public/sarah/tool-call` | Captures PII-scrubbed PQC questions, objections, stack patterns, or closed-won/lost signals so we continuously refine our Quantum Hardening offerings. |

---

## 7. Security, Privacy & Behavior Contracts (`openagents.sarah.contracts.v2`)

Every lesson from the July–November 2026 Sarah & Voice invariants carries forward as an explicit, test-gated contract:

| Contract ID | Invariant | Verification Oracle |
| --- | --- | --- |
| `sarah.discloses_ai_identity.v2` | Sarah discloses she is an AI on first contact in both voice and text, and the UI renders `SarahEmployeeCard` + header AI badge unconditionally. | Component SSR/DOM test + conversation eval fixture. |
| `sarah.opt_in_mic_and_ephemeral_auth.v1` | Microphone never opens until user clicks `Start Talking with Sarah`. Browser never receives `SARAH_GEMINI_API_KEY` — only `uses: 1` ephemeral tokens gated by origin, IP, concurrency, and daily budget (`apps/INVARIANTS.md`). | `sarahRoutes.test.ts` (asserts token response strips raw keys, enforces rate limits, rejects foreign `Origin`) + Playwright UI check. |
| `sarah.ssrf_safe_tls_probe.v1` | `probe_domain_pq_tls` accepts public FQDNs on port `443` only, resolves DNS prior to connect, blocks all private/loopback/link-local/metadata IP ranges, and enforces a hard `5,000 ms` timeout. | Unit & integration tests covering `127.0.0.1`, `169.254.169.254`, `10.0.0.1`, `::1`, non-443 ports, and timeout abort. |
| `sarah.no_improvised_pricing.v2` | Every price, bundle credit, or payment link traces to `evaluateSarahDealRules` (`ruleRefs` + `quoteRef`). Anything `> $10,000` USD or custom returns `status: "escalate"`. | Property-based fast-check / Effect Schema tests over `evaluateSarahDealRules` + discount-pressure prompt evals. |
| `sarah.usd_only_v1_surface.v1` | Pricing cards, quotes, and checkout links on `openagents.com/sarah` display **USD only** (e.g., `$2,500`, `$5,000`) — zero `sats`, `Bitcoin`, `Lightning`, or `Wallet` payment UI (`AGENTS.md` 2026-11-27 owner rule). | Static + DOM assertion in `pnpm check:ui` and `SarahPage.test.ts`. |
| `sarah.pqc_honesty_and_vetted_libs.v1` | Sarah never claims RSA/ECC is broken tonight, never asks visitors for private keys/secrets, and always prescribes vetted mainstream/FIPS libraries (`OpenSSL 3.5+`, `AWS-LC`, `BoringSSL`, Go `crypto/mlkem`) for customer production stacks. | `sarah-pqc-evals.test.ts` adversarial FUD & custom-crypto trap fixtures. |
| `sarah.cross_prospect_isolation.v2` | Every session, Exposure Scorecard, brief, and transcript read is strictly scoped to the caller's signed `prospect_ref`; anonymous visitors never alias or leak across sessions. | Two-session isolation integration test in `sarahRoutes.test.ts`. |
| `sarah.tool_truthfulness.v1` | Sarah never claims she checked a domain's TLS, saved a lead, emailed a brief, or created a payment link unless the corresponding tool returned `ok: true` (dry-run/test mode is explicitly labeled `mode: "dry_run"`). | Tool-failure & dry-run truthfulness test fixtures. |

---

## 8. Phased Implementation & End-to-End Verification Plan

### Phase 1 — Shared Schemas, PQC Knowledge Base & Deal Engine (`packages/shared/`)
- Add `Sarah: Route.make("/sarah")` and `SarahSession: Route.make("/sarah/:sessionToken")` to `packages/shared/src/routes.ts` (`AppRoute`).
- Author `packages/shared/src/sarah/` (`pqcKnowledgeBase.ts`, `exposureScorecard.ts`, `serviceCatalog.ts`, `dealRules.ts`) with exhaustive unit & property checks covering all 5 exposure surfaces, the 6 breakage traps, USD-only pricing, and the `$10,000` self-close boundary.

### Phase 2 — Reusable `@openagentsinc/ui/voice` Components & `@openagentsinc/voice` Preset (`packages/ui/`, `packages/voice/`)
- Add `SARAH_QUANTUM_VOICE_CONFIG` and tool schemas to `packages/voice/`.
- Extract shared `@effect/ui` voice primitives from `apps/web/src/client/components/BareVoiceScreen.ts` into `packages/ui/src/voice/` (`VoiceStageOrb`, `VoiceControlBar`, `LiveVoiceTranscript`, `SarahEmployeeCard`, `QuantumExposureScorecard`, `TlsProbeReceiptCard`, `ServiceOfferCard`) and refactor `BareVoiceScreen.ts` to consume them (`docs/reuse.md`).

### Phase 3 — `apps/web/` `/sarah` Page, Public API Routes & SSRF-Safe TLS Probe
- Build `apps/web/src/client/pages/SarahPage.ts` with 50/50 split layout, live Gemini 4 Live voice session + text SSE fallback, real-time scorecard updates, and downloadable `.md` / `.json` Quantum Exposure Brief.
- Build `apps/web/src/server/routes/sarahRoutes.ts` (`session`, `voice-token`, `tls-probe`, `tool-call`, `turn`, `brief`) backed by a clean `SarahHostedBroker` tag in `apps/web/src/server/hosted/HostedSeams.ts` with local/dev dry-run default (`pnpm check:public-boundary` clean).

### Phase 4 — `OpenAgentsInc/openagents.com` Hosted Production Adapter & Live Verification
- Implement `HostedSarahBrokerLive` in `OpenAgentsInc/openagents.com/src/hosted/` wiring `SARAH_GEMINI_API_KEY` ephemeral token minting, `HostedQuotaAndAbusePolicy` rate/concurrency/spend caps, live Stripe USD payment link creation, Convex/Postgres lead & transcript persistence, and Resend founder notifications.
- Run full verification gates (all with explicit OS timeouts):
  - `pnpm check:packages && pnpm test:packages`
  - `pnpm --dir apps/desktop typecheck && pnpm --dir apps/desktop test`
  - `pnpm --dir apps/web verify`
  - `pnpm verify` in `OpenAgentsInc/openagents.com` (`check:ui`, `check:arch`, `check:public-boundary`, `build:vercel`)
  - Live end-to-end browser & voice verification on `https://openagents.com/sarah`: opt-in mic connection to `Sulafat` on `gemini-4-live`, casual hypothetical stack assessment updating the Exposure Scorecard live, live `probe_domain_pq_tls` check against `openagents.com` (`PQ-OK: X25519MLKEM768`), `<=$10k` Stripe USD link generation, and `>$10k` founder escalation receipt.
