# Post-Quantum Bitcoin: Definitive Cross-Repository Specification

**Date:** 2026-12-04  
**Status:** Phases 1–3 Implemented & Qualified (`OpenAgentsInc/coax`, `OpenAgentsInc/psionic`, `OpenAgentsInc/openagents`)  
**Repositories:**
- [`OpenAgentsInc/coax`](https://github.com/OpenAgentsInc/coax) (`coax/lib/crypto/`, `coax/lib/bitcoin/`, `coax/lib/nostr/`, `coax/tests/bitcoin/`)
- [`OpenAgentsInc/psionic`](https://github.com/OpenAgentsInc/psionic) (`proto/openagents/executor/`, `psionic/lib/peer/`, `psionic/platform/`)
- [`OpenAgentsInc/openagents`](https://github.com/OpenAgentsInc/openagents) (`protocols/bitcoin/`, `docs/books/bitcoin/`, `runtime/pay/`, `apps/cli/`, `protocols/proto/`)

---

## 1. Threat Model, Non-Goals & Architectural Invariants

### 1.1 Cryptographic Threat Tiers

Bitcoin's consensus and custody layers rely on two distinct mathematical assumptions:
1. **`SHA-256` / Symmetric Primitives (`AES-256`, `XChaCha20-Poly1305`, `SHA3`/`SHAKE256`):** Proof-of-work, Merkle trees, TapLeaf/TapBranch commitments, BIP-39/HKDF key stretching, and `scrypt` key derivation. Neither Shor's algorithm nor a hypothetical classical `P = BQP` collapse breaks `SHA-256` preimage or second-preimage resistance.
2. **Elliptic-Curve Discrete Logarithm on `secp256k1` (`ECDSA`, `BIP-340 Schnorr`, `BIP-32` unhardened `xpub`, `MuSig2`, `FROST`, `ElligatorSwift`, `NIP-44`):** Completely broken by a Cryptographically Relevant Quantum Computer (CRQC) or any polynomial-time classical discrete-log algorithm.
3. **Structured Lattice Assumptions (`Module-LWE` / `Module-SIS` in FIPS 203 `ML-KEM` and FIPS 204 `ML-DSA`):** Believed resistant to quantum and `P = BQP` attacks, though younger algebraic structure warrants defense-in-depth pairing with hash-based primitives for long-lived value custody.

### 1.2 Core Design Decisions

1. **Hash-first spend authorization (`SHRINCS` + `SLH-DSA-SHA2-128s`), optional hash+lattice hybrid (`ML-DSA-44`):** All primary Bitcoin spend paths rest on `SHA-256` alone — matching Bitcoin's proof-of-work assumption — via dual-mode `SHRINCS` (compact stateful XMSS + stateless `SLH-DSA` fallback under one 32-byte public key) and official NIST FIPS 205 `SLH-DSA-SHA2-128s`. High-value vaults may additionally require a NIST FIPS 204 `ML-DSA-44` signature in the same tapscript (`OP_CHECKSIGPQVERIFY ... OP_CHECKSIGPQ`).
2. **BIP-360 Pay-to-Merkle-Root (`P2MR`, SegWit v2, `bc1z`):** Removes Taproot's 32-byte `secp256k1` internal key and key-path spend so no public key ever appears on-chain prior to spending and spend verification never invokes `secp256k1`.
3. **Corallo "Commit-Now, Spend-Later" Hybrid Taproot (`P2TR`, `bc1p`) Bridge:** Supports committing `0xc2` post-quantum script leaves inside a standard Taproot output so wallets can pay 64-byte Schnorr fees while ECC holds and spend via the committed PQ leaf if ECC breaks or key-path spends are sunsetted.
4. **Master Seed Backup HNDL Closure (`vault-wallet-pq.coax`):** Classical `vault-wallet.coax` v1 allowed wrapping the 32-byte Vault Master Key (`VMK`) in a `secp256k1` NIP-44 `nostr` slot addressed to the user's public `npub`. Breaking `secp256k1` against a stored backup blob would expose `VMK -> DEK -> BIP-39 entropy`, compromising **even post-quantum Bitcoin addresses derived from that seed**. Version 2 (`wb_pq_slots_check` / `wb_pq_verify`) unconditionally refuses `secp256k1` `nostr` slots and provides a `hybrid-x25519-mlkem768-xchacha20poly1305` (`pqc_envelope`) replacement slot.
5. **Zero Regression on Bitcoin Core `ddea9196` Pinning:** All 21 standard Bitcoin Core verification flags (`bits 0..20`, mask `134677`) retain bit-for-bit identical behavior across legacy, SegWit v0, and BIP-341/342 v1 scripts. Post-quantum rules activate strictly under `SCRIPT_VERIFY_P2MR` (`1 << 21`) and `SCRIPT_VERIFY_PQ_TAPSCRIPT` (`1 << 22`).
6. **OpenAgents v1.0 UI Invariant:** OpenAgents v1.0 web, desktop, and mobile product UI displays **USD credits only** (`AGENTS.md`, 2026-11-27). No Bitcoin, Lightning, sats, or wallet links are added to v1 product chat/account UI; PQ Bitcoin lives in protocol libraries, CLI/daemon custody, Pylon settlement contracts, *Bitcoin From Scratch*, and `/sarah` PQC advisory knowledge.

---

## 2. Cryptographic & Consensus Wire Specifications (Phase 1 — `OpenAgentsInc/coax`)

### 2.1 `SHRINCS` Dual-Mode Hash Signatures (`coax/lib/crypto/shrincs.coax`)

Unifies a compact stateful XMSS tree and a stateless FIPS-205-structured `SLH-DSA` hypertree under a **single 32-byte public key**:

```text
Seed (48 B):       SK.seed (16 B) || SK.prf (16 B) || PK.seed (16 B)
Secret Key (80 B): SK.seed (16 B) || SK.prf (16 B) || PK.seed (16 B) || root_xmss (16 B) || root_slh (16 B)
Public Key (32 B): PK.seed (16 B) || T_dual(PK.seed, ADRS_DUAL_ROOT, root_xmss || root_slh)
```

| Path | Mode Byte | Parameters (`n = 16`, `w = 16`, `wots_len = 35`) | Signature Bytes | Wire Layout | State Requirement |
| --- | :---: | --- | ---: | --- | --- |
| **Compact Stateful** | `0x01` | `hp = 4` (16 WOTS+ leaves: spend + 15 RBF bumps), `layer = 0x53485201` | **659 B** | `0x01 \|\| leaf_be16(2) \|\| R(16) \|\| root_slh(16) \|\| wots(560) \|\| auth(64)` | `ShrincsState`: `initialized && !tainted && next_leaf < 16` |
| **Stateless Fallback** | `0x02` | `h = 18, d = 3, hp = 6, a = 8, k = 16` (`2^128` FORS security) | **4,321 B** | `0x02 \|\| root_xmss(16) \|\| root_slh(16) \|\| slh_core(4,288)` | **Zero state** (safe after BIP-39 restore) |

**`#authority` State-Safety Invariants:**
- `shrincs_sign_stateful` atomically increments `st[0].next_leaf` **before** deriving any WOTS+ secret chain and runs an internal fault-attack self-check (`chk_root == sk80[48..<64]`), zeroizing `sig_out` on mismatch.
- `shrincs_state_mark_restored` sets `tainted = true` and `next_leaf = 16` whenever a wallet restores from a stateless seed phrase; `shrincs_sign_auto` automatically switches to the 4,321-byte stateless fallback whenever `tainted` or `next_leaf >= 16`.

### 2.2 BIP-360 Pay-to-Merkle-Root (`P2MR`, `coax/lib/bitcoin/p2mr.coax`)

- **Witness Program (`SegWit v2`):** `scriptPubKey` (`34 bytes`) = `OP_2 (0x52) 0x20 <32-byte merkle_root>`.
- **Bech32m Encoding (BIP-350):** `bc1z...` (mainnet, 62 chars), `tb1z...` (testnet/signet, 62 chars), `bcrt1z...` (regtest, 64 chars).
- **Witness Stack:** `[stack_item_0, ..., stack_item_{k-1}, leaf_script, control_block, optional_annex(0x50...)]`.
- **Key-Path Absence:** Any witness with `< 2` non-annex items fails immediately with `SCRIPT_ERR_WITNESS_PROGRAM_MISMATCH` (`0` items fails with `SCRIPT_ERR_WITNESS_PROGRAM_WITNESS_EMPTY`).
- **Control Block (`1 + 32*m` bytes, `0 <= m <= 128`, max `4,097` bytes):**
  - Byte `0`: `leaf_version` (bit `0` MUST be `0`; odd byte `0` fails with `SCRIPT_ERR_WITNESS_PROGRAM_MISMATCH` via `P2MR_BAD_LEAF_VERSION`).
  - Bytes `1 .. 1 + 32*m`: `m` 32-byte sibling hashes folded via sorted `TapBranch` from `TapLeaf(leaf_version, leaf_script)` to `merkle_root`.

### 2.3 Post-Quantum Tapscript & Streaming Sighash (`0xc2`, `coax/lib/bitcoin/{pq_sighash,pq_tapscript,pq_script,pq_bridge}.coax`)

Activated under `SCRIPT_VERIFY_PQ_TAPSCRIPT` (`1 << 22`) for leaf version `PQ_LEAF_TAPSCRIPT = 0xc2` inside either BIP-360 `P2MR` (`OP_2`) or Hybrid `P2TR` (`OP_1`):

- **Opcodes:**
  - `OP_CHECKSIGPQ` (`0xbb`): `(sig pubkey -- bool)`
  - `OP_CHECKSIGPQVERIFY` (`0xbc`): `(sig pubkey -- )` or `SCRIPT_ERR_CHECKSIGVERIFY`
  - `OP_CHECKSIGPQADD` (`0xbd`): `(sig n pubkey -- n + (sig != "" ? 1 : 0))` for `k-of-n` threshold scripts
  - `0xbe .. 0xfe` (and unassigned `OP_SUCCESSx` outside `0xbb..0xbd`) retain BIP-342 `OP_SUCCESSx` upgrade semantics.
- **Domain-Tagged Public Keys & Signatures:**

| Tag | Constant | Tagged PubKey | Raw Signature | With Sighash Byte (`!= 0x00`) | Underlying Primitive |
| :---: | --- | ---: | ---: | ---: | --- |
| `0x01` | `PQ_KEY_SHRINCS` | `33 B` | `659 B` or `4,321 B` | `660 B` or `4,322 B` | `SHRINCS` dual-mode (`SHA-256`) |
| `0x02` | `PQ_KEY_SLH_128S` | `33 B` | `7,856 B` | `7,857 B` | NIST FIPS 205 `SLH-DSA-SHA2-128s` |
| `0x03` | `PQ_KEY_MLDSA_44` | `1,313 B` | `2,420 B` | `2,421 B` | NIST FIPS 204 `ML-DSA-44` |
| `> 0x03` | Future soft-fork key | `>= 1 B` | non-empty | — | Succeeds unless `DISCOURAGE_UPGRADABLE_PUBKEYTYPE` |

- **Sighash & Domain Context:** Signs the 32-byte BIP-342 `TapSighash` (`epoch = 0x00`, `ext_flag = 1`, `leaf_hash = TapLeaf(0xc2, script)`, `key_version = 0x00`, `codesep_pos`) using ECC-free streaming `pq_tapscript_sighash_vartime` (`pq_sighash.coax`, removing `sighash.coax`'s `4,096 B` `BT_TX` and `16`-input `BT_IO` limits while matching `si_tap_hashes` + `bt_sigmsg_taproot_parts` bit-for-bit on bounded transactions) under FIPS context string `"BIP360-PQ-Tapscript-v1"` (`22` bytes).
- **Resource & Validation Weight Limits:**
  - `PQ_MAX_SCRIPT_ELEMENT = 1,313 B` (accommodates `ML-DSA-44` tagged public keys in script pushes).
  - `PQ_MAX_WITNESS_ELEMENT = 17,089 B` (accommodates `SHRINCS`, `ML-DSA-44`, `SLH-DSA-128s`, and `SLH-DSA-128f` + sighash byte).
  - Validation weight budget: `pqs_witness_total_size(sc) + 50`, deducting `PQ_WEIGHT_PER_SIGOP = 300` per non-empty signature check.

### 2.4 Empirical Native Benchmark & Block Throughput (`pq_bitcoin.sh`, Apple Silicon `-O3`)

Measured on Apple Silicon (`clang -std=c11 -O3`, 200-iteration verification mean via `coax/tests/bitcoin/pq_bitcoin.sh`) and modeled for 1-in, 2-out `P2MR` spends (`135 B` non-witness) in a `4,000,000 WU` block (`pq_spend_weight_vartime`, `pq_block_mtps_vartime` in `pq_policy.coax`):

| Scheme | PubKey | Sig Bytes | Sign Latency (`-O3`) | Verify Latency (`-O3`) | Verify vs. Schnorr | Tx Weight (`scale=4`) | Max TPS (`scale=4`) | Max TPS (`scale=16` PQ discount) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `BIP-340 Schnorr` (baseline) | 32 B | 64 B | — | **18.21 µs** | 1.00× | 606 WU | ~11.00 TPS | — |
| `SHRINCS` Stateful (`0x01`) | 32 B | 659 B | **1.46 ms** | **45.73 µs** | **2.51×** | 1,274 WU | **5.23 TPS** | 9.21 TPS |
| `ML-DSA-44` (`FIPS 204`) | 1,312 B | 2,420 B | **0.17 ms** | **94.48 µs** | **5.19×** | 4,347 WU | **1.53 TPS** | 4.54 TPS |
| `SHRINCS` Stateless (`0x02`) | 32 B | 4,321 B | **20.15 ms** | **202.41 µs** | **11.12×** | 4,938 WU | **1.35 TPS** | **4.06 TPS** |
| `SLH-DSA-SHA2-128s` (`FIPS 205`) | 32 B | 7,856 B | **364.54 ms** | **444.25 µs** | **24.40×** | 8,473 WU | **0.79 TPS** | **2.64 TPS** |

### 2.5 Single-Seed Derivation, Agent Treasuries, Migration & P2P (`coax/lib/bitcoin/{pq_policy,pq_wallet,pq_bridge}.coax`)

1. **Hardened Single-Seed Derivation (`pq_derive_seed_ct` in `pq_wallet.coax`):** Derives `m/360'/<coin>'/<account>'/<branch>'/<index>'` (all 5 levels hardened using ECC-free `HMAC-SHA512` + `secp_scalar` mod-`n` arithmetic, differential-checked bit-for-bit against `bip32_master_ct` + `bip32_descend_ct`) from the user's 64-byte BIP-39 seed (`oneseed_seed_ct`), then expands `(priv32 || chain32)` via `HKDF-SHA256` (`"bitcoin.pq.shrincs.v1"`, `"bitcoin.pq.slh128s.v1"`, `"bitcoin.pq.mldsa44.v1"`), zeroizing all BIP-32/HKDF intermediates (`#assert crypto_zeroed`).
2. **Post-Quantum Agent Treasuries (`pq_policy.coax`, `pq_bridge.coax`):**
   - **Pure `P2MR` (`bc1z`, `pq_treasury_p2mr_vartime`):** 2-leaf Merkle tree (`Leaf 0`: `2-of-3 OP_CHECKSIGPQADD(Agent, Owner, Recovery)`; `Leaf 1`: `Recovery + CSV(delay)`), zero elliptic curves.
   - **Hybrid `P2TR` (`bc1p`, `pq_treasury_hybrid_tr_vartime`):** MuSig2 `(Agent, Owner)` key path + depth-2 classical `0xc0` leaves (`0, 1`) + depth-2 post-quantum `0xc2` backup leaves (`2, 3`).
   - **`#authority` Refill Policy (`pq_treasury_refill_admit_coins_vartime` / `pq_treasury_refill_admit_vartime`):** Refuses foreign inputs, third-party payment outputs, zero-refill sweeps, hot-wallet ceiling overflows (`hot_balance + refill > hot_ceiling`), and fee-cap violations.
3. **Commit-Reveal Legacy Migration (`pq_migration_commit_hash_vartime`, `pq_migration_verify_reveal_vartime` in `pq_policy.coax`):** Commits `SHA256("BIP360.migration.v1" || legacy_outpoint36 || dest_p2mr_spk34 || salt32)` at least `min_confs` blocks prior to revealing a legacy `P2PKH`/`P2WPKH` public key in the mempool, neutralizing fast-key-recovery fee-sniping.
4. **Hybrid BIP-324 P2P v2 Session Secret (`pq_v2_hybrid_secret` in `pq_wallet.coax`):** Mixes BIP-324 `ElligatorSwift` ECDH (`32 B`) with `pqc_kem768` (`X25519 + ML-KEM-768`, `32 B`) through `HKDF-SHA256` (`salt = "bitcoin_v2_pq_hybrid_s24" || magic4`, `info = "bitcoin_v2_pq_hybrid_v1"`) to initialize `v2_cipher_init` with post-quantum forward secrecy.

---

## 3. Cross-Repository Phased Implementation Plan

### Phase 1: `OpenAgentsInc/coax` (`168fcf1`) — Core Crypto, Consensus, Wallet & Backup Authorities (`2,788` Mutants, `0` Survivors — SHIPPED)

- [x] `coax/lib/crypto/shrincs.coax` (`#authority`, `429` mutants, `0` survived): Dual-mode `SHRINCS` (`659 B` stateful + `4,321 B` stateless under 32 B `pk32`) with monotonic counter and restore-taint enforcement.
- [x] `coax/lib/nostr/vault-wallet-pq.coax` (`#authority`, `65` mutants, `0` survived): Refuses `secp256k1` NIP-44 `nostr` seed-backup slots (`WB_PQ_FORBIDDEN_NOSTR`) and seals/opens VMK via `X25519 + ML-KEM-768` (`wb_pq_kem_slot_seal_det` / `wb_pq_kem_slot_open_seed`).
- [x] `coax/lib/bitcoin/p2mr.coax` (`#authority`, `362` mutants, `0` survived): BIP-360 `P2MR` (`OP_2 <32B>`, `bc1z`/`tb1z`/`bcrt1z`, `1 + 32*m` control blocks, witness builder).
- [x] `coax/lib/bitcoin/{pq_sighash,pq_tapscript,pq_script}.coax` (`#authority`, `1,327` mutants, `0` survived): ECC-free streaming BIP-342 `TapSighash` over >4 KB witnesses, `PQ_LEAF_TAPSCRIPT` (`0xc2`) `OP_CHECKSIGPQ*` (`0xbb..0xbd`) stack/opcode kernel, and cryptographic `SHRINCS` / `SLH-DSA-128s` / `ML-DSA-44` verifier.
- [x] `coax/lib/bitcoin/{pq_policy,pq_wallet,pq_bridge}.coax` (`#authority`, `605` mutants, `0` survived): ECC-free hardened `m/360'` single-seed derivation, pure `P2MR` & hybrid `P2TR` agent treasuries + refill admission, commit-reveal migration, weight/TPS calculator, hybrid BIP-324 v2 P2P key derivation, and classical `ScriptSpend` bridge.
- [x] `coax/tests/bitcoin/pq_bitcoin.sh` & `protocols/bitcoin/tests/pq-bitcoin-smoke.coax`: Native C11 ASan/UBSan qualification, `-O3` latency benchmark, `wasm32-wasip1` WASI reactor E2E qualification, and `openagents` workspace smoke test.

### Phase 2: `OpenAgentsInc/psionic` (`2173c0bc`) — PQ-Signed Releases, Bitcoin Payout Verdicts & GPU Batch Hashing (`2,957` Mutants, `0` Survivors — SHIPPED)

- [x] **Submodule Bump:** Advanced `vendor/coax` in `OpenAgentsInc/psionic` past `168fcf1` (`7f26dc4`).
- [x] **Hybrid Release Manifest Signing (`openagents.executor-release.v2`):** Added dual `BIP-340 + SLH-DSA-SHA2-128s / ML-DSA-65` manifest signing, `#authority` verification, store promotion, and `ER_POLICY_REQUIRE_HYBRID_V2` v1 downgrade refusal (`release.proto`, `executor-wire.coax`, `executor-release{,-verify,-sign,-store}.coax`, `executor-release-e2e.coax`).
- [x] **Post-Quantum Replay/Training Verdicts, Payout Intents & `pqc_envelope` Witnesses:** Versioned `ReplayVerdictV2`, `TrainingWindowVerdictV2`, `VerifiedPayoutIntentV2`, and `PrivateReplayWitnessV2` (`trace.proto`, `training.proto`, `settlement.proto`, `witness.proto`, `#authority` `executor-settlement.coax`, `#authority` `psionic/lib/mesh/witness{,-encode}.coax`).
- [x] **Metal 4 & CUDA `u32` Batch `SHA-256` / WOTS+ / FORS Kernels:** Shipped `#authority` `psionic/lib/device/pq-sha256-{kernels,plan}.coax` and `psionic/platform/pq-hash-{metal,cuda}.{h,c}`, verified bit-exact on Apple M5 Max Metal 4 (`SLH-DSA-128s` `1.82–2.36 ms` kernel vs `367.4 ms` CPU; `ConnectBlock` 64-witness stateful `SHRINCS` batch `0.28 ms` kernel / `11.8 µs/sig`) with clean `PC_ABSENT` / `PM_ABSENT` refusal and `PK.root` fault zeroization.

### Phase 3: `OpenAgentsInc/openagents` — Book Part XXI, UTXO Exposure Scanner, CLI Vault & Custody (`597` Mutants, `0` Survivors — SHIPPED)

- [x] **Submodule Sync & Runnable Qualification (`protocols/bitcoin/`):** Advanced `vendor/coax` (`eb63bf06d4`) and `vendor/psionic` (`2173c0bc`), synced mirrored v2 executor/mesh protobuf descriptors & `protocols/proto/registry.json`, and qualified all 5 Part XXI runnable examples + `.out` fixtures in debug and release modes.
- [x] ***Bitcoin From Scratch* Part XXI (`docs/books/bitcoin/ch126..ch130`):**
  - **Ch. 126:** *Hash-based signatures: SLH-DSA and dual-mode SHRINCS* (`shrincs-dual-mode.coax`).
  - **Ch. 127:** *Pay-to-Merkle-Root (BIP-360) and post-quantum tapscript* (`post-quantum-p2mr.coax`).
  - **Ch. 128:** *Block weight, witness discounts and throughput* (`pq-throughput.coax`).
  - **Ch. 129:** *One seed after elliptic curves* (`pq-one-seed.coax`).
  - **Ch. 130:** *Commit-reveal migration and post-quantum agent treasuries* (`pq-migration-treasury.coax`).
- [x] **Quantum-Exposed UTXO Classifier (`protocols/bitcoin/explorer/quantum-exposure.coax`):** `#authority` (`338` mutants, `0` survived) script/address/`addrindex` classifier categorizing UTXOs into `QX_EXPOSED_PUBKEY` (`P2PK`, `P2TR`, spent-from address reuse), `QX_HASH_PROTECTED_LEGACY` (never-spent `P2PKH`/`P2SH`/`P2WPKH`/`P2WSH`), and `QX_PQ_NATIVE` (`P2MR` `bc1z`), with reorg rollback fidelity.
- [x] **Product Custody, CLI Vault & `/sarah` Updates:**
  - Upgraded `apps/cli/vault.coax` to `openagents.sealed-file.v2` (`pqc_envelope` `hybrid-x25519-mlkem768-xchacha20poly1305` with chunk-index AAD binding and `SHA-256(pq_pub)` bucket routing, refusing classical v1 NIP-44 downgrades by default).
  - Enforced `wb_pq_slots_check` (`WB_PQ_FORBIDDEN_NOSTR`) across `#authority` `runtime/pay/wallet-vault.coax` (`45` mutants, `0` survived), `runtime/pay/wallet-vault-store.coax` (`4` mutants, `0` survived), and `runtime/pay/wallet-policy.coax` (`210` mutants, `0` survived), plus `#authority` `wp_p2mr_sweep` mainnet `bc1z` emergency Spark exit sweep policy.
  - Added BIP-360 (`P2MR` `bc1z`), dual-mode `SHRINCS` (`659 B` / `4,321 B`), `ML-DSA-44`, `m/360'` single-seed custody, and December 2026 Bitcoin PQ roadmap facts to `packages/shared/src/sarah-pqc.ts` (preserving the v1.0 USD-credits-only product UI invariant).
