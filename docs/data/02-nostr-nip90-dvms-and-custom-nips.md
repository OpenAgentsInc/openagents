# Protocol & Schema Audit: Nostr, NIP-90 DVMs, `NIP-DS` (v1 & v2), `NIP-MKT` & OpenAgents NIPs

**Scope:** Complete wire-protocol, event-kind, tag-schema, cryptographic, and settlement specification audit across every Nostr and data-market generation in `OpenAgentsInc/openagents` (`2024` through `2026-12-18`).

---

## 1. Master Nostr Event Kind Registry Across All Eras

Across its history, OpenAgents used standard Nostr NIPs, Block Buzz NIPs, early custom DVM/marketplace kinds, Immortal `396xx` market kinds, and a single-owner-checked 44-kind Gen-2 OpenAgents registry (`3184–33301`). Every kind touching data, trajectories, markets, DVMs, payments, or swarms is indexed below:

| Kind(s) | Protocol / NIP | Storage Class | Meaning & Era Status |
| --- | --- | --- | --- |
| `13`, `14`, `15`, `1059` | **NIP-17 / NIP-59** | Rumor / Seal / Gift Wrap | Private text (`14`), AES-GCM file (`15` w/ `x`/`ox`), seal (`13`), and recipient-gated gift wrap (`1059`). Active across `NIP-DS v1`, `NIP-MKT v0.1`, and Nostr Book. |
| `40`–`44` | **NIP-28** | Regular / Metadata | Public channels; linked via `["e", "<id>", "<relay>", "discussion"]` in `NIP-DS v1` (`DS-Chat`) dataset Q&A rooms (`0ac6ed65d3`). |
| `1063` | **NIP-94** | Regular | File metadata (`url`, `m`, `x` SHA-256, `ox`, `size`). Used in `crates/marketplace` (`discover.rs`), `NIP-DS v1` previews/manifests, and Coax `nip94.coax`. |
| `1985` | **NIP-32** | Regular | Labels (`L` namespace, `l` mark). Used for `dataset/{license,sensitivity,quality,trust}` (`NIP-DS` v1/v2), `openagents.pylon` verdicts, and `NIP-SKILL` reviews. |
| `2003`, `2004`, `2005` | **NIP-35 + NostrFace** | Regular | BitTorrent index (`2003`: `x` btih + `i` `btmh:1220...` BEP-52 Merkle root + `modelType: "model" \| "dataset"`), comment (`2004`), and NostrFace swarm health (`2005`). **LIVE on `HEAD`** (`nostrface-nip35.coax`, `nostrfaceClient.ts`). |
| `3184`–`3186`, `30184`–`30185` | **NIP-EXT / NIP-REG** | Regular + Addressable | Immutable extension/eval-suite package releases (`3184`), revocations (`3185`), namespace migrations (`3186`), and discovery heads (`30184`). |
| `3187`, `30186` | **NIP-RUN** | Regular + Addressable | Encrypted hash-chained JCS durable run journals and fenced controller heads. |
| **`3188`** | **`contracts.md` (`PRIVATE_ARTIFACT`)** | Regular (Recipient-Gated) | Normative NIP-44 v2 private envelope (`t: oa:artifact:v1`, 1 `p`, random `h`) carrying JCS payloads (`<= 1 MiB`) for `NIP-MKT v1`, `NIP-LAB`, `NIP-DS v2`, `NIP-ATIF`, `NIP-VAULT`, and `FROSTR` Bifrost. |
| `3189`, `3195` | **NIP-EVAL** | Regular | Public two-arm (with vs. without) capability evaluation declarations (`3189`) and Coder Gym result publications (`3195`). |
| **`3190`, `3191`, `30190`** | **NIP-KB** | Regular + Addressable | Shared knowledge base: immutable entry version (`3190`, `x == sha256(doc)`), irreversible withdrawal (`3191`), and current head (`30190`). *(Note: `523455934d` briefly reused `3191` for peer FROST Spark delivery before Wave 1 deletion.)* |
| **`3192`, `30192`** | **NIP-MKT v1** | Regular + Addressable | Clean-slate Negotiated Markets: immutable JCS public offering (`3192`) and `active \| paused \| withdrawn` head (`30192`); all RFQs/quotes/orders travel inside `3188`. |
| `3193`–`3197`, `13193`, `30193`–`30194` | **NIP-XP** | Mixed | Non-monetary verified outcome awards (`eval-check`, `eval-adopt`), playtest receipts, and frozen quest heads. |
| **`3198`, `3199`** | **NIP-ATIF** | Regular (Immutable) | Public `ATIF-v2.0` (and archival `ATIF-v1.8`) trajectory manifest declaration (`3198`) and ordered chunk (`3199`); private by default on `3188`. **LIVE export on `HEAD`** (`AtifPrivacyService.ts`). |
| `3201`, `30200`, `30201` | **NIP-PYLON** | Regular + Addressable | Buyer-signed service receipt (`3201`), Pylon presence/swarm beacon (`30200`, **LIVE on `HEAD`** in `/api/mesh/v1/pylons/announce` & `pylon-swarm-discovery.coax`), and pool aggregate (`30201`). |
| `3202`, `3203`, `30202`, `30203` | **NIP-ATT** | Regular + Addressable | TEE attested workload release (`3202`), independent Rekor rebuild (`3203`), notice-delayed release head (`30202`), and attested endpoint (`30203`). |
| `3204`, `30187` | **NIP-AGENT** | Regular + Addressable | Portable public agent definition (`30187`, **LIVE on `HEAD`** `/api/identity/nip-agent/*`) and owner-selected gateway receipt (`3204`). |
| `3514` | Early WASM Plugin PR (`066.md`) | Regular | First community Nostr WASM plugin discovery prototype (`2024-01-31`, deferred). |
| **`5000`–`5999` / `6000`–`6999` / `7000`** | **NIP-90 Data Vending Machines** | Regular | Request (`5xxx`), Result (`5xxx + 1000`), and Feedback (`7000`: `payment-required`, `processing`, `partial`, `success`, `error`). Frozen for new markets `2026-08-04`. |
| `5050` / `6050` | **NIP-90 Text Generation** | Regular | Core Pylon compute inference job (`autopilot-desktop`, `apps/pylon`, Coax `psionic/lib/pylon/text.coax`, Sovereign `nip90ComputeDvm.ts`). |
| `5103` / `6103` | **`oa.embeddings.v1`** (`074320b10b`) | Regular | OpenAgents DSRs Swarm Embeddings DVM job (`crates/protocol/src/jobs/embeddings.rs`). |
| `5930`–`5933` / `6930`–`6933` | **Bazaar Coding Jobs** (`2f79b307d6`) | Regular | `5930` `SandboxRun`, `5931` `RepoIndex`, `5932` `PatchGen`, `5933` `CodeReview` routed to `ClaudeCodeBackend`. |
| `5934` / `6934` | **NIP-LBR v1** (`3cae2a2a7c`) | Regular | Ref-only agentic coding labor job & output-only delivery (`#4730`, `#4777` 1-sat settled job). |
| `5940` / `6940` | **RLM Sub-Query** (`e71358a39e`) | Regular | Recursive Language Model distributed sub-query job (`pylon rlm`, Ep `203`). |
| **`5960` / `6960` / `7000`** | **`NIP-DS v1` (`DS-DVM`)** | Regular | **Dataset Access Request (`5960`), Dataset Access Result (`6960`), and Feedback/Invoice (`7000`)** under profile `openagents.ds-dvm.v1` (legacy `openagents.data-vending.v1`). |
| `9734`, `9735` | **NIP-57** | Regular | Lightning Zap request & preimage-verified receipt. |
| `9736` | **Sovereign NIP-90 Proof** (`321c356084`) | Regular | 2-of-3 FROSTR BIP-341 Taproot spend-intent payment proof for `nip90ComputeDvm.ts` (deleted in Wave 1 `4e8ff27cb4`). |
| `15128`, `35128` | **NIP-5A** | Replaceable / Addressable | Static websites (`nsite`) mapping URL paths to SHA-256 Blossom digests. |
| `24200` | **Block NIP-AO** | Ephemeral | Live agent observer telemetry frames (RAM-only fan-out; never persisted). |
| `24242`, `10063` | **NIP-B7 (Blossom)** | Auth / Replaceable | Content-addressed SHA-256 blob server list (`10063`) and signed upload/get auth (`24242`). |
| **`25900`–`27020`** | **NIP-CJ / NIP-DEC** | Ephemeral | Ephemeral NIP-44 v2 jobs replacing NIP-90 for live Coder work: Conversation (`25900/26900/27000`), System One Decision (`25910/26910/27010`), Execution (`25920/26920/27020`). |
| `27235` | **NIP-98** | Ephemeral | HTTP Auth header Schnorr event (**LIVE on `HEAD`** `/api/auth/nostr/nip98`). |
| `30017`, `30018` | **NIP-15** | Addressable | Merchant stalls & products (`DS-Market` wrapper in `6b8189dc54`; Coax `nip15.coax` refuses Cashu/URL checkout). |
| `30078` | **NIP-78** | Addressable | Arbitrary app KV state (`088.md` WASM plugin; author-only relay visibility). |
| `30174` | **Block NIP-AE** | Addressable | Agent encrypted memory engrams with HMAC-blinded `d` slugs (`nipae.coax`). |
| `30180`–`30183`, `30188` | **NIP-CAP / PRG / SKILL** | Addressable | Capability heads (`30180`, extended by `NIP-X402`), program heads (`30182`), and reviewed skill listings (`30188`). |
| `30402`, `30403` | **NIP-99** | Addressable | Classified listings & drafts (`DS-Market` human-readable wrapper in `de4da589c8`; Coax `nip99.coax` BTC/sats-only due rule). |
| **`30404`, `30405`, `30406`, `30407`** | **`NIP-DS v1` & `v2`** | Addressable | **Dataset Listing (`30404`)**, **Draft Listing (`30405`)**, **Dataset Offer (`30406`)**, and **Dataset Access Contract (`30407`)** (`30404` retained in `NIP-DS v2`; `30407` dropped in `v2` due to buyer/amount leakage). |
| `31989`, `31990` | **NIP-89** | Addressable | Handler recommendations & provider capability announcements (`["k", "5960"]`, `["t", "dataset"]`). |
| `33400`–`33411` | **NIP-SKL** (Gen 1) | Addressable / Ephemeral | Early Skill Manifest (`33400`), Version Log (`33401`), and PoP challenge (`33410/11`); superseded by `NIP-EXT` + `NIP-SKILL`. |
| `38000`–`38005`, `38030` | Sovereign / Spark Vault | Addressable | Used in Dec 2025 (`ca0755cb1e` migrated away from NIP-87 `38000` collision) and briefly in Dec 15, 2026 (`523455934d` `thresholdSparkVault.ts`, deleted Dec 17). |
| `38383` | **NIP-69** | Addressable | P2P orderbook (`nip69.coax`: settles mainnet `onchain \| lightning \| spark` only). |
| `39200`–`39260` | **NIP-SA / NIP-AC** (Gen 1) | Addressable | Gen-1 Sovereign Agents (`39230` Trajectory Session, `39231` Trajectory Event) & Agent Credit (`39240–39246`). Retired in Gen 2 because addressable events overwrite ordered trajectory history (`NIP-ATIF` `3198`/`3199` replaced them). |
| `39500`–`39530` | **NIP-TRN** (Gen 1) | Addressable | Decentralized DiLoCo training windows, receipts, and validator verdicts (draft only). |
| **`39600`–`39660`** | **Immortal `NIP-MKT v0.1`** | Addressable + NIP-59 | Provider (`39600`), Offering (`39601`), Profile (`39602`), Receipt (`39603`), NIP-59 wrapped `RFQ` (`39604`), `Quote` (`39605`), `Order` (`39606`), `Status` (`39607`), `Cancel` (`39608`), `Close` (`39609`), plus `MKT-SWP` (`39610`), `P2P` (`39620`), `PFI` (`39630`), `MINT` (`39640`), `LSP` (`39650`), `INTENT` (`39660`). Replaced in Gen 2 by `3192`/`30192`/`3188`. |
| `65001`–`65007` | Vendata Interop (`nostr.rs`) | Regular | Legacy `vendata.io` DVM interop kinds mapped in early `crates/web/client/src/nostr.rs`. |

---

## 2. NIP-90 Data Vending Machines: Implementation, Hardening & Freeze

### 2.1 Core Wire Mechanics Across Rust, Effect & Coax
Across `crates/nostr/core/src/nip90.rs` (`937b6c51cc`), `@openagentsinc/nip90` (`ec5beb6779`), `crates/nostr/src/domain/vending.rs` (`7496608907`), and `#authority` `vendor/coax/coax/lib/nostr/nip90.coax` (`ecbc007083`, `822` LOC, **`793/793` mutants killed**):

1. **Job Request (`5000–5999`):**
   - Inputs `["i", "<data>", "<input-type>", "<relay?>", "<marker?>"]` where `<input-type>` is strictly `url | event | job | text` (Coax `n90_request` refuses undocumented types such as `file`).
   - Optional `["output", "<lowercase-mime>"]`, `["param", "<key>", "<val>"]`, `["bid", "<msats>"]` (non-negative integer), `["relays", ...]`, and `["p", "<provider_pubkey>"]` (targeted dispatch).
   - **Encryption hardening:** Official NIP-90 specified legacy NIP-04 (`?iv=`) for `encrypted` requests. Pre-Nuke Rust `vending.rs` checked framing without decrypting on the relay, whereas post-Nuke Coax `n90_private` **explicitly refuses NIP-04 (`N90_NIP04`) and admits only NIP-44 v2** (verifying HMAC-SHA256 before decryption).
2. **Job Feedback (`7000`):**
   - `["status", "payment-required | processing | partial | success | error", "<extra-info?>"]`, `["e", "<req_id>"]`, `["p", "<buyer_pubkey>"]`, and `["amount", "<msats>", "<bolt11?>"]`.
   - Price-cap enforcement (`n90_invoice` / `n90_price`): parses BOLT11 HRP (`bc`, `tb`, `tbs`, `bcrt` only) and multiplier (`m`, `u`, `n`, `p`), demands `bolt11_msat == amount_tag_msat`, and transitions to `too dear` (refusing payment) if `ask > bid` or if no `bid` was authorized.
3. **Job Result (`6000–6999`, strictly `request.kind + 1000`):**
   - Must carry `["e", "<req_id>"]`, `["p", "<buyer_pubkey>"]`, and `["request", "<stringified-signed-request-json>"]`.
   - **Anti-swap verification (`vending.rs` & `n90_match`):** Re-parses the embedded `request` JSON, recomputes its Nostr event ID and BIP-340 Schnorr signature (`validate_crypto()`), and refuses any result whose embedded request does not match `req.id` and `req.pubkey`.
4. **Customer State Machine (`n90_step`):**
   - `sent -> payment required -> working -> done | failed | too dear | expired`, locking onto the **first accepted provider** so competing providers on public relays cannot hijack a job mid-flight (`nip90_compute_semantics.rs` winner-selection & `nip90.coax`).

### 2.2 Why OpenAgents Froze NIP-90 on August 4, 2026 (`NIP90-MIGRATION.md`)
On `2026-07-24` (`6f25d8f769`), an upstream NIP index audit flagged that upstream Nostr had marked **`NIP-90` (`90.md`) as `unrecommended`**. Combined with empirical pain from running paid compute, data, and labor over NIP-90 (`March–June 2026`) and the **August 3, 2026 Boltz shutdown** (`266.md`), OpenAgents published `docs/nips/NIP90-MIGRATION.md` (`2026-08-04`):
- **Public correlation leakage:** NIP-90 `5xxx`/`6xxx`/`7000` events expose buyer pubkeys, provider pubkeys, BOLT11 invoice amounts, and access patterns on public relays.
- **No commercial order semantics:** A generic DVM job request/result has no distinction between an indicative price hint, a capacity-reserving firm quote, a bilaterally signed order, an independent verification verdict, or a refund/dispute transition.
- **Policy:** NIP-90 was frozen as a compatibility-only protocol (omitted from `NIP-11` `supported_nips`, restricted on Coax Pylon to bounded `bid=0` public-text `5050` probes in `598d0677ee`), while all commercial markets migrated to **`NIP-MKT`**, **`NIP-CJ`**, **`NIP-X402`**, and **`NIP-DS v2`**.

---

## 3. `NIP-DS v1`: Datasets & the `DS-DVM` Profile (`crates/nostr/nips/DS.md`)

Authored in March 2026 (`5587292826`..`7a1db3a88a`, implemented in `crates/nostr/core/src/nip_ds.rs`, `crates/nostr/core/src/nip90/data_vending.rs`, and `@openagentsinc/nip90`), **`NIP-DS v1`** introduced a canonical dataset primitive separating **catalog identity** (`DS Core`) from **checkout/transport profiles** (`DS-DVM`, `DS-Market`, `DS-Chat`).

### 3.1 Canonical Dataset Identity & Deterministic Manifest Digest
- **Addressable Coordinate:** `30404:<seller_pubkey>:<d-tag>`
- **Pinned Versioned Scope ID:** `dataset_scope_id = 30404:<seller_pubkey>:<d-tag>:<sha256_digest>`
- **Digest Rule (`x` tag):**
  - Single-file dataset: `x = SHA256(file_bytes)` (64 lowercase hex).
  - Multi-file bundle (`scripts/autopilot/data_market_package.py`, `38a290cd9e`): rejects symlinks, sorts members deterministically by relative `package_path`, records `{path, size, mime, sha256}` per member (omitting local `source_path` for machine independence), and sets `x = SHA256(canonical_manifest_bytes)`.

### 3.2 `NIP-DS v1` Core Event Schemas
1. **`kind:30404` — Dataset Listing** (`kind:30405` = Draft/Inactive Listing):
   - Required tags: `["d", "<slug>"]`, `["title", "..."]`, `["x", "<64-hex-sha256>"]`, `["published_at", "<unix_secs>"]`.
   - Metadata tags: `summary`, `version`, `dataset_kind` (`table | corpus | image_collection | audio_corpus | video_corpus | conversation_bundle | documentation_bundle | embedding_set | eval_bundle | mixed`), `m` (MIME), `size` (bytes), `records` (count), `license`, `access` (`open | paid | quote | targeted | subscription | negotiated`), repeated `delivery` (`download | nip90 | nip94 | blossom | giftwrap | dm | torrent | manual`), `t` (`dataset`), `e` (`manifest | preview | payload | discussion` markers), `a` (`offer | market` markers).
   - `.content`: Markdown description of dataset contents, assembly, and redaction posture.
2. **`kind:30406` — Dataset Offer**:
   - Required tags: `["d", "<offer-id>"]`, `["a", "30404:<seller_pubkey>:<d-tag>", "<relay>"]`, `["status", "active | inactive | revoked | expired"]`, and `>= 1` `["delivery", "..."]`.
   - Commercial tags: `["policy", "open_offer | targeted_request | licensed_bundle | subscription | manual_review"]`, `["price", "<amount>", "SAT"]`, `["payment", "ln | zap | ..."]`, optional `["p", "<buyer_pubkey>"]` (absent = open offer; present = targeted offer), `["expiration", "<ts>"]`, `["license", "..."]`.
3. **`kind:30407` — Dataset Access Contract (`7a1db3a88a`)**:
   - Relay-native post-sale state head published by the seller to eliminate centralized database dependence (`1e3869f710`).
   - Required tags: `["d", "<contract-id>"]`, `["a", "30404:...", "<relay>", "listing"]`, `["e", "<5960-req-id>", "<relay>", "request"]`, `["status", "payment-required | paid | delivered | revoked | expired | refunded"]`, `["p", "<buyer_pubkey>"]`.
   - Optional tags: `["a", "30406:...", "<relay>", "offer"]`, `["e", "<6960-res-id>", "<relay>", "result"]`, `["e", "<payment-ref>", "", "payment"]`, `["amount", "<msats>", "<bolt11>"]`, `["delivery", "..."]`, `["delivery_ref", "..."]`, `["x", "<sha256>"]`, `["expires_at", "<ts>"]`, `["reason_code", "..."]`.

### 3.3 `DS-DVM` Profile (`openagents.ds-dvm.v1`: `5960` / `7000` / `6960`) & Encrypted Pointer Envelope
- **`kind:5960` Request (`DataVendingRequest`):** Carries `["a", "30404:..."]`, optional `["a", "30406:..."]`, `["p", "<seller>"]`, `["bid", "<msats>"]`, `["output", "application/json"]`, and `param` tags (`oa_profile = openagents.ds-dvm.v1`, `oa_listing_ref`, `oa_offer_ref`, `oa_delivery_mode = encrypted_pointer | delivery_bundle_ref | inline_preview`, `oa_preview_posture`, `oa_scope`).
- **`kind:7000` Feedback (`DataVendingFeedback`):** Emits `payment-required` with `["amount", "<msats>", "<spark_bolt11>"]` or domain errors (`dataset-not-available`, `offer-revoked`, `quote-required`, `scope-mismatch`).
- **`kind:6960` Result (`DataVendingResult`):** Embeds `["request", "<5960-json>"]`, `["x", "<sha256>"]`, and delivers either a JSON delivery descriptor or an **encrypted pointer envelope**:
  ```json
  {
    "schema_version": "oa.data_market.encrypted_pointer.v1",
    "sender_pubkey": "<seller-xonly-hex>",
    "ciphertext": "<nip44-v2-ciphertext>",
    "delivery_digest": "sha256:<64-hex>",
    "manifest_refs": ["..."]
  }
  ```
  Decrypted locally by the buyer via `nostr::nip44::decrypt` (or fetched from `giftwrap://<event_id>`) and verified byte-for-byte against `x` before writing files to disk.

### 3.4 Local/Kernel Protobuf Projection (`proto/openagents/data/v1/data.proto`, `3a43b950c0`)
Defined `PermissionPolicy`, `NostrPublicationRef`, `DataAsset`, `AccessGrant`, `DeliveryBundle`, `RevocationReceipt`, `DataMarketSummary`, `DataMarketSnapshot`, and idempotent receipted mutations (`RegisterDataAsset`, `CreateAccessGrant`, `AcceptAccessGrant`, `IssueDeliveryBundle`, `RevokeAccessGrant`). After `1e3869f710` (`2026-03-22`), these structs were projected purely from relay events cached in `data-market-relay-replica.json`.

---

## 4. `NIP-MKT` Negotiated Markets, `NIP-X402` & `NIP-DS v2` Pay-to-Decrypt

### 4.1 `NIP-MKT v0.1` (`39600–39609`) vs. Clean-Slate `NIP-MKT v1` (`3192` / `30192` / `3188`)
- **Gen-1 Immortal `NIP-MKT v0.1` (`2026-08-04`):** Used public replaceable `39600–39602` discovery + public `39603` receipts, and wrapped independently signed `39604–39609` (`RFQ`, `Quote`, `Order`, `Status`, `Cancel`, `Close`) inner rumors inside `NIP-59` (`1059`) gift wraps, paired with `MKT-SWP` (`39610` HTLC/Taproot verify-before-fund atomic swaps).
- **Gen-2 Clean-Slate `NIP-MKT v1` (`2026-09-26`, `nips/openagents/NIP-MKT.md` + Coax `Ch 80` `mkt/order.coax`):**
  - **Public Discovery:** Immutable regular `kind:3192` (`openagents.market-offering.v1`, `t: oa:market-offering:v1`, `x: <sha256>`) + addressable `kind:30192` head (`active | paused | withdrawn`). Changing a `30192` head never mutates or cancels an existing quote or order.
  - **Private Bilateral Negotiation (`kind:3188`):** Every commercial message travels inside a NIP-44 v2 `3188` envelope (`openagents.market-record.v1`) with per-issuer monotonic `(seq, prev)` hash-chaining across 16 closed record types (`rfq`, `quote`, `order`, `order_ack`, `profile`, `status_request`, `status`, `cancel`, `cancel_ack`, `dispute`, `payment_instruction`, `payment_attempt`, `payment_result`, `payment_received`, `refund_offer`, `refund_accept`, `close`, `close_ack`). Equivocation (two different JCS digests for `(buyer, market, issuer, seq)`) halts automatic transitions immediately.

### 4.2 `NIP-DS v2` on `NIP-MKT` with Atomic Pay-to-Decrypt (`951d2ac1e0`, `2026-10-13`)
Specified in `docs/pro/nostr.md` (`951d2ac1e0`) to resolve the two fatal flaws of `NIP-DS v1` (public `30407` buyer/amount leakage and NIP-90 deprecation) and the data-specific flaw of `NIP-MKT`'s default post-acceptance Lightning profile (*"MKT's pay-after-acceptance doesn't work for data: once someone has the bytes, they can't give them back"*):

| Dimension | `NIP-DS v1` (`2026-03-21`) | `NIP-DS v2` (`2026-10-13` Plan) |
| --- | --- | --- |
| **Public Listing** | `kind:30404` (`d`, `title`, `x` manifest SHA-256, `dataset_kind`, `size`, `records`, `license`, previews) + `NIP-32` (`1985`) labels | **Kept unchanged** (`30404` + deterministic manifest + `NIP-32` namespaces). |
| **Dropped Surfaces** | `5960`/`6960`/`7000` (`NIP-90`), public `30407` Access Contract, `Cashu`/`Fedimint` tags, `NIP-15`/`99`/`28` wrappers | **All dropped** (eliminates public buyer/price correlation and non-Bitcoin rails). |
| **Negotiation Envelope** | Public `5960` DVM job or NIP-17 DM | **`NIP-MKT v1`** (`openagents.data-access.v1`) over private `3188` records pinning listing & `x` digest. |
| **Fixed-Price Settlement** | Seller Spark BOLT11 invoice via `kind:7000` | **`NIP-X402`** (`x402 serve` upfront BOLT11 + description-hash binding + SHA-256 preimage proof). |
| **Negotiated Settlement** | Buyer pays Spark invoice -> trusts online seller watchdog to publish `6960` | **Atomic `pay-to-decrypt`:** (1) Seller delivers **encrypted bundle first**; (2) Buyer pays BOLT11 invoice whose **payment preimage cryptographically releases/derives the symmetric decryption key**; (3) If plaintext `!= x`, **`(released key + ciphertext + seller sig on x)` is objective third-party fraud proof**. |
| **First Target Product** | `psionic-intro-v0.2` & redacted Codex JSONL | Redacted coding traces as **`ATIF` `conversation_bundle`** datasets via `openagents data publish\|list\|describe\|buy\|deliver`. |
| **Monetization Split** | Protocol-only | **Free:** CLI, `30404` listings, self-hosted `x402 serve`, 500 relay events/day. **Pro (`USD 20/mo`):** Hosted Blossom storage, always-on cloud RFQ/quote agents, hosted NIP-46 signer bunker, hosted pay-to-decrypt seller tools. **Usage:** MKT settlement fee + metered credits. |

---

## 5. Trajectory, Knowledge, Vault, Swarm & Monetary Guardrail Contracts

1. **`NIP-ATIF` (`3198`, `3199`, `3188` — `nips/openagents/NIP-ATIF.md` & Coax `Ch 78`):**
   - Carries Harbor RFC 0001 `ATIF-v1.8` (`.atif.jsonl` log form or `.atif.json` document form) with three distinct digests: JCS `artifact.digest` (`sha256:<64hex>`), ATIF sorted-key `steps_digest` (invariant across re-export timestamps), and per-step digest.
   - Replaces Gen-1 `NIP-SA` `39230`/`39231` because addressable `392xx` coordinates allow silent history replacement; `3198` (manifest `openagents.atif-manifest.v1` tracking `derivation: null | {kind: "redacted"|"truncated"|"converted", source}`) and `3199` (ordered chunks) are **regular and immutable**, while default carriage is owner-encrypted (`3188` / `AES-256-GCM` on `HEAD`).
2. **`NIP-KB` (`3190`, `30190`, `3191` — Coax `Ch 84` & `knowledge-v1alpha1.json`):**
   - Shared knowledge entries where `3190` pins immutable document versions (`x == sha256(doc)`), `3191` performs irreversible withdrawal, equivocating versions are both hidden, and third-party entries stay capped at `candidate` until backed by `NIP-EVAL` (`3189`) adoption evidence.
3. **`NIP-ATT` & `NIP-VAULT` (`3202`, `30202`, `30203`, `3188` — Coax `Ch 83` & `oaciSwarmDispatch.ts`):**
   - Four assurance tiers (`open`, `hardened`, `tee`, `tee-cloud`) binding endpoint keys (`SHA-256("openagents.att.v1" || 0x00 || endpoint || release_id)`) into Intel TDX / AMD SEV-SNP + NVIDIA H100 CC hardware quotes, paired with `NIP-VAULT` chunked `AES-256-GCM` key hierarchies (`user` NIP-44 slot, `sealed` attested HPKE `mode_psk`, `operator` audited custody) and crypto-shredding key indexes.
4. **PirateFace BEP-52 + NostrFace `NIP-35` Interop (`protocols/proto/coder/nostrface-nip35-interop-v1.json`, LIVE on `HEAD`):**
   - Combines `NIP-35` `kind:2003` (`x` v1 `btih` + `i` `btmh:1220<64hex>` BEP-52 v2 Merkle root + per-file `piecesRoot` & `sha256` + `modelType: "model" | "dataset"`), `kind:2005` tracker-scrape swarm health, and `kind:30200` `NIP-PYLON` `["btmh", ...]` peer announcements so models and datasets replicate across BitTorrent v2 + Hugging Face HTTP `Range` fallback without trusting any single host.
5. **Protocol Monetary Guardrail (Bitcoin-Only on Protocol Rails; USD Credits Only in v1.0 UI):**
   - Across `docs/pro/nostr.md`, `openagents-protocol-spec.md` §26, and Coax *Nostr From Scratch* **Ch 74** (`ch074-cashu-and-fedimint-are-excluded.md`), Cashu/nutzaps/Fedimint (`NIP-60`, `NIP-61`, `NIP-87`) and altcoins/stablecoins are **explicitly parsed only to emit policy refusals** (`nip15.coax`, `nip69.coax`); protocol-level crypto rails permit only Bitcoin (`lightning`, `onchain`, `spark`, `taproot_asset`). Meanwhile, per owner rule (`2026-11-27`, `AGENTS.md`), **all OpenAgents v1.0 product UIs display and settle strictly in USD credits (`openagents.pay.usd-credit.v1`, integer `usd_micros`)**.
