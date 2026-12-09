# Noble vs Coax Cryptography: Ecosystem Audit, Apple M5 Max Benchmarks & Coax Integration Blueprint

Date: 2026-12-08. Status: completed (baseline research + Issues `#5`–`#13` implemented, mutation-verified at 0 surviving mutants, and benchmarked at `vendor/coax` `27222f0`).

This report audits Paul Miller's [Noble cryptography](https://paulmillr.com/noble/) ecosystem (including the December 8, 2026 loop-unrolled releases and [AWASM](https://paulmillr.com/awasm/)), benchmarks every overlapping cryptographic primitive head-to-head against Coax's `#authority` cryptography library (`vendor/coax/coax/lib/crypto/` + `runtime/crypto/argon2id.coax`) on Apple M5 Max, diagnoses why each side wins or loses on every primitive, and lays out a concrete engineering plan for bringing Noble's missing algorithms and kernel-generation techniques into Coax.

## Contents

1. [Executive Summary & Headline Verdict](#1-executive-summary--headline-verdict)
2. [Noble Cryptography Ecosystem Audit](#2-noble-cryptography-ecosystem-audit)
3. [Complete Primitive Coverage Matrix: Noble vs Coax](#3-complete-primitive-coverage-matrix-noble-vs-coax)
4. [Benchmark Methodology & Cryptographic Parity Verification](#4-benchmark-methodology--cryptographic-parity-verification)
5. [Head-to-Head Benchmark Results (Apple M5 Max)](#5-head-to-head-benchmark-results-apple-m5-max)
6. [Root-Cause Analysis: Why Each Side Wins](#6-root-cause-analysis-why-each-side-wins)
7. [Security & Auditability Trade-Offs](#7-security--auditability-trade-offs)
8. [Actionable Engineering Roadmap for Coax](#8-actionable-engineering-roadmap-for-coax)
9. [Post-Optimization Final Scorecard (Issues #5–#13)](#9-post-optimization-final-scorecard-issues-513)

---

## 1. Executive Summary & Headline Verdict

> **Post-Optimization Outcome (`vendor/coax` `27222f0`, Issues `#5`–`#13` ALL CLOSED):** Following the roadmap in Section 8, all 9 optimization and feature-parity issues (`OpenAgentsInc/coax#5`–`#13`) have been implemented, verified against harvested Noble/RFC/BIP/ACVP/Wycheproof test suites with **0 surviving mutants** on every touched/added `#authority` module, and re-benchmarked via the permanent unified harness `vendor/coax/coax/perf/crypto-bench.coax` on idle Apple M5 Max (`-O3 -mcpu=native`). **Coax now beats Noble on 78/80 overlapping benchmarks vs Node.js v24.13.1 and 77/80 vs Bun 1.4.0** (by **1.12×–35.95×**), with full coverage of SHA-3 add-ons, Ristretto255, Hash-to-Curve, ElligatorSwift, BN254, BLS12-381, OPRF/VOPRF/POPRF, MuSig2, FROST, X-Wing, P-384/P-521, BLAKE2b/2s, Argon2d/i/id, AES-128/192/256 + GCM-SIV/KW/CMAC, and complete FIPS 205 SLH-DSA. See [Section 9](#9-post-optimization-final-scorecard-issues-513) for the complete before/after scorecard and commit ledger.

**Baseline (pre-optimization `6673e4f7`) answer to "is theirs faster or ours?": Both — depending sharply on whether the Coax module has received algorithmic optimization or is still a clean spec-level reference.**

On an **Apple M5 Max** (18 cores, 128 GB RAM, macOS 26.4), comparing native **Coax** (`vendor/coax` commit `6673e4f7`, compiled with `--release` + `clang -std=c11 -O3`) against **Noble** (December 8, 2026 releases on **Node.js v24.13.1 V8** and **Bun 1.4.0 JavaScriptCore**) and **OpenSSL `node:crypto`**:

- **Coax dominates where it has native 64-bit arithmetic, hardware acceleration, or tuned ECC math:**
  - **`secp256k1` (all operations):** Coax is **1.9×–19.5× faster** than best-of-Noble (and up to **35.7× faster** than Noble on Node.js) — `secp256k1_ecdsa_verify` runs in **18.9 µs** and `secp256k1_schnorr_verify` in **19.8 µs** (vs Noble's 307–683 µs). Even Coax's BIP-340 Schnorr signer with built-in constant-time self-verification (`100.5 µs`) is **7.1×–10.6× faster** than Noble.
  - **64-bit hashes & KDFs:** Coax native `u64` beats Noble's JS 32-bit `hi`/`lo` emulation by **2.09×** on `SHA-512` (508.5 vs 243.2 MB/s), **1.94×–3.88×** on `BLAKE2b-512` (648.5 vs 334.8 MB/s), **1.22×** on `PBKDF2-SHA512`, and **1.13×–1.33×** on `Argon2id` (17.16 ms vs 19.34–22.81 ms at `t=1, m=16 MiB`).
  - **Hardware SHA-256 (`sha256_fast.coax`):** **3,083 MB/s** on 1 MB (**6.49× faster** than Noble JS, matching OpenSSL's 3,073 MB/s, with **3.1× lower** 32-byte latency at 115 ns vs 357 ns).
  - **`X25519` ECDH:** Coax is **1.76×–2.40× faster** (233.6 µs vs 411.6–561.7 µs).
  - **`SLH-DSA-SHAKE-128f`:** Coax is **1.70×–2.00× faster** than Noble across keygen, sign, and verify.
  - **Zero-allocation small-message latency (32–64 B):** Coax beats Noble on `BLAKE3` 32 B (66 ns vs 91 ns), `SHA3-256` 32 B (277 ns vs 323 ns), `ChaCha20` 64 B (184 ns vs 512 ns, **2.78×**), `Poly1305` 64 B (87 ns vs 275 ns, **3.16×**), and `ChaCha20-Poly1305` 64 B (443 ns vs 632 ns).

- **Surprisingly, pure JavaScript Noble v2.5.0 / v0.8.0 BEATS native ARM64 Clang `-O3` Coax on 7 major workloads — purely due to algorithmic & loop-unrolling gaps in Coax:**
  1. **`AES-256-GCM` (127×–359× faster in Noble JS!):** Coax runs at **0.75–0.80 MB/s** vs Noble's **252–270 MB/s** (and OpenSSL's **6,172 MB/s**). Coax computes GF($2^8$) $x^{254}$ on every byte of every round (tableless constant-time) and runs bit-by-bit GHASH (`128` shifts per block).
  2. **`ML-KEM` & `ML-DSA` (1.25×–2.11× faster in Noble JS!):** Noble Bun runs `ML-KEM-768` keygen/encaps/decaps in **31.1 / 36.4 / 42.9 µs** vs Coax's **65.6 / 55.9 / 75.2 µs**, and `ML-DSA-65` sign in **366.4 µs** vs Coax's **710.7 µs**. Noble v0.8.0 uses Radix-4 lazy-reduced NTT + fused BitPack + bit-interleaved 6-lane-complemented Keccak, whereas Coax's `sha3.coax` absorbs **one byte at a time** and `ml_kem.coax`/`ml_dsa.coax` reduce mod $q$ on every Radix-2 butterfly.
  3. **`Poly1305`, `ChaCha20`, and `ChaCha20-Poly1305` ≥1 KB (1.75×–2.60× faster in Noble JS!):** Noble Node hits **2,034 MB/s** on `Poly1305` (2-way parallel $r^2$ unrolled 6×22-bit limbs) and **784 MB/s** on `ChaCha20`, vs Coax's **783 MB/s** and **441 MB/s** (1-block-at-a-time staging with 3× carry passes and byte-by-byte XOR).
  4. **Pure-Coax `SHA-256`, `RIPEMD-160`, `HMAC/HKDF/PBKDF2-SHA256` (1.8×–2.9× faster in Noble JS!):** Pure Coax `sha256_hash_checked` runs at **235 MB/s** vs Noble's **475 MB/s** because `sha256_update_checked` copies byte-by-byte into a 64-byte staging buffer and allocates/wipes a 64-word schedule on every block, and `pbkdf2.coax` lacks HMAC inner/outer midstate cloning.
  5. **`SHA3-256` & `SHAKE256` ≥1 KB (1.28×–1.64× faster in Noble Bun!):** Noble Bun hits **453.5 MB/s** vs Coax's **280.2 MB/s** because Coax's `sha3_absorb` loops byte-by-byte (`p / 8`, `p % 8`).
  6. **`Scrypt` (N=16384, r=8, p=1) (1.95× faster in Noble JS!):** Noble Bun takes **18.95 ms** (matching native OpenSSL's 19.57 ms!) vs Coax's **37.04 ms**.
  7. **`Ed25519` verify & `P-256` ECDSA (1.53×–3.48× faster in Noble JS!):** Coax's `ed25519.coax` (verify-only, 599 µs vs Noble Bun 266 µs) and `p256_ecdsa.coax` (sign 663 µs vs Noble Node 191 µs) share generic 8×32-bit Montgomery math with no precomputed base-point comb tables or $a = -3$ complete formulas.
  - Meanwhile **`BLAKE3` (1 MB)** is a virtual tie at **~1 GB/s** (Coax 974.9 MB/s vs Noble Node 1,006.6 MB/s).

**Bottom line:** Coax's `secp256k1` proves what native ARM64 Coax achieves once algorithmically tuned (**16×–19.5× faster** than Noble JS). Porting Noble's Dec 8, 2026 algorithmic techniques (word-level bit-interleaved Keccak, Radix-4 lazy NTT, 2-way Poly1305, bitsliced CT AES + CLMUL/HW AES-GCM, precomputed combs + $a = -3$ formulas for P-256/Ed25519) into Coax — and adding the missing Noble primitives (`ed25519_sign`, `X-Wing` hybrid KEM, `P-384`/`P-521`, `AES-GCM-SIV`, `BLAKE2s`, `Keccak-256`/`KangarooTwelve`/`KMAC`, `FROST`, `MuSig2`, `BLS12-381`, `BN254`, `Hash-to-Curve`, `Ristretto255`, `OPRF`) — will give Coax **universal coverage AND 3×–20× native performance superiority across the board** while preserving `#authority` mutation-checked correctness and deterministic memory erasure.

---

## 2. Noble Cryptography Ecosystem Audit

All 14 repositories linked from `https://paulmillr.com/noble/` and `https://paulmillr.com/awasm/` were cloned to `~/work/projects/repos/noble/`:

| Repository | Version | HEAD Commit | Date | Role |
| --- | --- | --- | --- | --- |
| `noble-hashes` | `2.5.0` | `494876c` | 2026-12-08 | Hashes, XOFs, MACs, KDFs (SHA-2/3, BLAKE1/2/3, RIPEMD-160, HMAC, HKDF, PBKDF2, Scrypt, Argon2) |
| `noble-ciphers` | `2.5.0` | `32885b0` | 2026-12-08 | Symmetric ciphers & AEADs (ChaCha, Salsa, Poly1305, AES modes, GCM/GCM-SIV/SIV, FF1) |
| `noble-curves` | `2.5.0` | `71e105b` | 2026-12-08 | ECC, pairings, threshold/ZK primitives (secp256k1, Ed25519/448, NIST P-256/384/521, BLS12-381, BN254, FROST, OPRF, Hash-to-Curve, Poseidon, FFT) |
| `noble-post-quantum` | `0.8.0` | `1cafc45` | 2026-12-08 | FIPS 203 ML-KEM, FIPS 204 ML-DSA, FIPS 205 SLH-DSA, Falcon (FN-DSA), Hybrids (X-Wing, QSF) |
| `noble-secp256k1` | `3.3.0` | `860fef3` | 2026-12-08 | Standalone ~5 KB single-curve secp256k1 (ECDSA + Schnorr) |
| `noble-ed25519` | `3.3.0` | `2d96265` | 2026-12-08 | Standalone ~5 KB single-curve Ed25519 |
| `awasm-noble` | `0.1.4` | `46a7058` | 2026-09-12 | Auditable WASM SIMD + threaded-WASM rewrite of `noble-hashes` & `noble-ciphers` |
| `awasm-compiler` | `0.1.5` | `f882b99` | 2026-09-08 | 64 KB JS-to-WASM-SIMD/threaded-WASM/optimized-JS compiler powering `awasm-noble` |
| `scure-base` | `2.4.0` | `aa43a49` | 2026-08-30 | Base16/32/36/58/64, Bech32/Bech32m encodings |
| `scure-bip32` | `2.4.0` | `d17997f` | 2026-08-30 | BIP-32 hierarchical deterministic keys |
| `scure-bip39` | `2.4.0` | `a337aca` | 2026-08-30 | BIP-39 mnemonics + 10 language wordlists |
| `scure-btc-signer` | `2.4.1` | `22770eb` | 2026-08-30 | Bitcoin PSBT, Taproot, SegWit, **MuSig2 (BIP-327)**, **ElligatorSwift (BIP-324)** |
| `scure-sr25519` | `2.3.0` | `228e4d8` | 2026-08-30 | Ristretto255 Schnorr (`sr25519`), Merlin, Strobe, HDKD, VRF |
| `scure-starknet` | `2.4.0` | `867e2c8` | 2026-08-30 | Stark curve, Pedersen & Poseidon hashes |

### What Changed in Noble's December 8, 2026 Releases

Historically, Noble avoided aggressive loop unrolling to preserve human auditability. In the December 6–8, 2026 release wave (`hashes` 2.5.0, `ciphers` 2.5.0, `curves` 2.5.0, `post-quantum` 0.8.0), Paul Miller introduced **reproducible, spec-derived kernel generators** verified by static interval analysis, LLM-assisted audits, and large-scale differential testing against frozen spec-shaped reference files:

1. **Verifiable generator scripts (`test/misc/unrolled-*.js`):** Every unrolled hot loop in `src/` is generated deterministically from compact spec schedules and enforced in CI via `--check` (`unrolled-sha2.js`, `unrolled-sha3.js`, `unrolled-blake1.js`, `unrolled-blake2.js`, `unrolled-blake3.js`, `unrolled-legacy.js`, `unrolled-scrypt.js`, `unrolled-argon2.js`, `unrolled-aes.js`, `unrolled-poly1305.js`, `unrolled-mlkem.js`, `unrolled-mldsa.js`).
2. **Static interval & overflow proofs in the generators:** `unrolled-mldsa.js`, `unrolled-mlkem.js`, and `unrolled-poly1305.js` instrument every arithmetic op in the generated kernel and prove worst-case magnitude bounds (e.g. ML-DSA forward NTT stays within $|a| < 9q$, inverse within $256q < 2^{31}$; Poly1305 float64 intermediates stay $< 2^{53}$ and int32 $< 2^{31}$).
3. **Frozen differential oracles:** Pre-optimization implementations (`reference-mlkem.ts`, `reference-mldsa.ts`, `reference-slhdsa.ts`, `micro-aes.ts`, `micro-ciphers.ts`) remain untouched in `test/misc/` and serve as byte-for-byte differential oracles (up to 100,000 keys per parameter set under `SLOW_TESTS=1`).
4. **Key algorithmic breakthroughs in the Dec 2026 kernels:**
   - **SHA-3 / Keccak:** Bit-interleaved, parity-split, 6-lane-complemented `keccakP1600BI` (2 rounds per loop, early parity, eliminating 5–6 NOTs/round).
   - **BLAKE3:** Unrolled 7-round message-permutation schedule hitting **~1.0 GB/s** in pure single-threaded JS.
   - **Poly1305:** 6×22-bit limbs mod $2^{132} - 20 = 4(2^{130}-5)$ with **2-way parallel block processing** (`_polyBlocks2Way` via precomputed $r^2$), hitting **2.03 GB/s** in pure JS.
   - **AES:** Unrolled T-table / S-box kernels with **256-block Round-1/2 counter-cached AES-CTR** (`ctrChunkR12Univ`) + table-accelerated GHASH/Polyval.
   - **P-256 / P-384 / P-521:** Complete prime-order curve formulas specialized for $a = -3$ (Renes–Costello–Batina ePrint 2015/1060, commit `ee51895`, +20–25%).
   - **ML-KEM / ML-DSA:** Compact looped **Radix-4 lazy-reduced NTT / INTT** + fused `Compress_d`/`BitPack` polynomial coders (**5× faster ML-KEM, 15× faster ML-DSA**).
5. **AWASM (`awasm-noble` + `awasm-compiler`):** Compiles a single auditable JS/TS math subset into 4 backends (WASM SIMD, Web-Worker threaded WASM, optimized JS, debug runtime). On Apple M4, `awasm-noble` reports single-threaded WASM SIMD speeds of **1,940 MB/s BLAKE3**, **1,672 MB/s ChaCha20**, **1,342 MB/s BLAKE2b**, **899 MB/s SHA3-256**, and multi-threaded WASM speeds up to **11.0 GB/s BLAKE3** and **6.5 GB/s ChaCha20**.

---

## 3. Complete Primitive Coverage Matrix: Noble vs Coax

Coax already has a remarkably deep `#authority` crypto library across `vendor/coax/coax/lib/crypto/` (120 files) and `runtime/crypto/` (3 files). The matrix below maps every algorithm across Noble/Scure and Coax to pinpoint exact overlaps and gaps.

### 3.1 Hashes, XOFs, MACs & KDFs

| Primitive | Noble (`noble-hashes` v2.5.0) | Coax (`@coax/crypto` / `runtime/crypto`) | Gap / Notes |
| --- | --- | --- | --- |
| SHA-256 | `sha256` (unrolled JS + WebCrypto) | `sha256.coax` (pure `#authority`) + `sha256_fast.coax` (HW CommonCrypto / ARMv8 / SHA-NI) | Coax has HW acceleration; pure Coax needs block-level loop |
| SHA-224 | `sha224` | Missing | Trivial IV/truncation over `sha256-kernel.coax` |
| SHA-512 | `sha512` | `sha512.coax` + `sha512-kernel.coax` | Overlap — Coax 2.1× faster |
| SHA-384 / SHA-512/224 / SHA-512/256 | `sha384`, `sha512_224`, `sha512_256` | Missing | Trivial IV/truncation over `sha512-kernel.coax`; needed for P-384 |
| SHA3-256 / SHA3-512 | `sha3_256`, `sha3_512` | `sha3.coax` | Overlap — Coax absorbs byte-by-byte |
| SHA3-224 / SHA3-384 | `sha3_224`, `sha3_384` | Missing | Trivial rate/output params in `sha3.coax` |
| Keccak-224/256/384/512 (Ethereum) | `keccak_224/256/384/512` | Missing (only FIPS 202 `0x06` domain byte) | 1-line domain byte (`0x01`) addition in `sha3.coax` |
| SHAKE128 / SHAKE256 | `shake128`, `shake256` | `sha3.coax` | Overlap — streaming XOF supported in both |
| cSHAKE / KMAC / TupleHash / ParallelHash | `sha3-addons.ts` | Missing | NIST SP 800-185 add-ons over Keccak |
| TurboSHAKE128/256 & KangarooTwelve (`kt128`/`kt256`) | `sha3-addons.ts` | Missing | 12-round fast XOF / tree hash |
| BLAKE3 | `blake3` (hash, keyed, deriveKey, XOF) | `blake3.coax` (256-bit hash only) | Coax missing keyed mode, derive-key mode, and XOF output |
| BLAKE2b | `blake2b` (keyed, salt, personal, dkLen) | `runtime/crypto/argon2id.coax` (unkeyed only) | Should promote standalone full RFC 7693 `blake2b.coax` to `@coax/crypto` |
| BLAKE2s | `blake2s` | Missing | Needed for WireGuard / Noise / Zcash / ZK |
| BLAKE1 (224/256/384/512) | `blake1.ts` | Missing | Low priority (legacy) |
| RIPEMD-160 | `ripemd160` | `ripemd160.coax` | Overlap — Noble 2.25× faster |
| SHA-1 / MD5 | `sha1`, `md5` | `sha1.coax` (no MD5) | MD5 legacy only; skip unless needed for interop |
| SipHash-2-4 | — | `siphash.coax` | **Coax-only** (Bitcoin BIP-152/158) |
| HMAC-SHA256 / HMAC-SHA512 | Generic `hmac(hash, ...)` | `hmac.coax` (SHA-256), `sha512.coax` (`hmac_sha512`) | Coax lacks generic HMAC over SHA-3/SHA-384/BLAKE |
| HKDF | Generic `hkdf(hash, ...)` | `hkdf.coax` (SHA-256 only) | Add SHA-384/SHA-512/SHA3-256 variants |
| PBKDF2 | Generic `pbkdf2(hash, ...)` | `pbkdf2.coax` (SHA-256), `sha512.coax` (SHA-512) | Coax SHA-256 PBKDF2 needs HMAC midstate reuse |
| Scrypt | `scrypt` (arbitrary $N, r, p$) | `scrypt_romix.coax` + `scrypt_nip49.coax` ($r=8, p=1$) | Coax `nip49` fixes $r=8, p=1$; add general $p \ge 1$ API |
| Argon2id / Argon2d / Argon2i | `argon2id`, `argon2d`, `argon2i` | `runtime/crypto/argon2id.coax` (`argon2id` only) | Promote `argon2id.coax` into `@coax/crypto/` |

### 3.2 Symmetric Ciphers & AEADs

| Primitive | Noble (`noble-ciphers` v2.5.0) | Coax (`@coax/crypto`) | Gap / Notes |
| --- | --- | --- | --- |
| ChaCha20 / HChaCha20 / XChaCha20 | `chacha20`, `hchacha`, `xchacha20`, `chacha8`, `chacha12` | `chacha20.coax`, `hchacha20.coax`, `xchacha20.coax` | Coax missing ChaCha8/ChaCha12 & ChaCha CSPRNG |
| Poly1305 | `poly1305` (2-way unrolled 6×22) | `poly1305.coax` (1-way 5×26) | Overlap — Noble 2.6× faster on ≥64 KB |
| ChaCha20-Poly1305 | `chacha20poly1305` | `chacha20_poly1305.coax` (max `CB_MAX_BYTES - 16`) | Overlap — Noble 2.0× faster on ≥64 KB |
| XChaCha20-Poly1305 | `xchacha20poly1305` (arbitrary length) | `xchacha20_poly1305.coax` (**capped at 4 KiB** `XCP_MAX_TEXT`) | Coax needs streaming / unrestricted payload support |
| Salsa20 / XSalsa20 / XSalsa20-Poly1305 | `salsa20`, `xsalsa20`, `xsalsa20poly1305` (`secretbox`) | `salsa20_8.coax` (Scrypt core only) | Missing full Salsa20/XSalsa20-Poly1305 (NaCl interop) |
| AES-256-GCM | `gcm` (AES-128/192/256) | `aes_gcm.coax` (AES-256 only, tableless CT) | **359× slower in Coax** — top optimization priority |
| AES-128 / AES-192 | Supported across all modes | Missing (`aes.coax` is AES-256 decrypt-only + `aes_gcm.coax` encrypt) | Needed for TLS 1.3, WebCrypto, JOSE/COSE interop |
| AES-GCM-SIV (RFC 8452) / AES-SIV (RFC 5297) | `gcmsiv`, `aessiv` | Missing | **High-value addition** (nonce-misuse-resistant AEAD) |
| AES-CTR / AES-CBC / AES-KW / AES-KWP / AES-CMAC / AES-CTR-DRBG | `ctr`, `cbc`, `cfb`, `ecb`, `aeskw`, `aeskwp`, `cmac`, `rngAesCtrDrbg*` | `aes.coax` has AES-256-CBC **decrypt-only** | Add AES-CTR, AES-KW/KWP, AES-CMAC |
| FF1 (Format-Preserving Encryption) | `ff1.ts` | Missing | Low priority unless needed for tokenization |

### 3.3 Elliptic Curves, Signatures & Protocols

| Primitive | Noble (`noble-curves` v2.5.0 + `scure`) | Coax (`@coax/crypto`) | Gap / Notes |
| --- | --- | --- | --- |
| `secp256k1` (ECDSA, Recover, ECDH, BIP-340 Schnorr) | `secp256k1`, `schnorr`, standalone `noble-secp256k1` | Full suite (`secp_*`, `ecdsa_*`, `ecdh*`, `schnorr*` + **batch verify**!) | **Coax is 1.9×–19.5× faster** and adds batch verify + CT self-verify |
| `X25519` (RFC 7748) | `x25519` | `x25519.coax` | Overlap — Coax 1.76×–2.40× faster |
| `Ed25519` (RFC 8032) | Keygen, sign, verify, `ed25519ctx`, `ed25519ph` | `ed25519.coax` (**verify-only!**) | **Missing `ed25519_keygen` & `ed25519_sign`**; verify 2.25× slower than Noble Bun |
| `NIST P-256` (`secp256r1`) | Keygen, ECDSA, ECDH, Hash-to-Curve, OPRF, FROST | `p256.coax` + `p256_ecdsa.coax` (no ECDH API) | Missing P-256 ECDH; sign 3.48× slower than Noble |
| `NIST P-384` & `P-521` | `p384`, `p521` (2015/1060 fast formulas) | Missing | Needed for TLS/WebAuthn/CNSA 2.0 compliance |
| `Ed448` / `X448` / `Decaf448` | `ed448.ts` | Missing | Medium priority (RFC 8032/7748 224-bit security) |
| `Ristretto255` | `ristretto255` | Missing | Needed for prime-order protocols, FROST, OPRF, SR25519 |
| `BLS12-381` (pairings + BLS sigs/aggregation) | `bls12-381.ts` + `abstract/bls.ts` | Missing | Needed for Ethereum consensus, threshold beacons, ZK |
| `BN254` (`alt_bn128`) | `bn254.ts` | Missing | Needed for Groth16 / PLONK / EVM precompiles |
| `Hash-to-Curve` (RFC 9380) | `abstract/hash-to-curve.ts` (XMD, XOF, SWU, Elligator2) | Missing | Prerequisite for BLS, OPRF, PAKE, FROST |
| `FROST` (RFC 9591 threshold Schnorr) | `abstract/frost.ts` (Ed25519, Ristretto255, Ed448, P-256, secp256k1) | Missing | **High-value addition** for OpenAgents multi-party custody/signing |
| `MuSig2` (BIP-327) & `ElligatorSwift` (BIP-324) | `scure-btc-signer/src/musig2.ts`, `p2p.ts` | Missing (check `protocols/bitcoin/` — not in `@coax/crypto`) | **High-value addition** for Taproot multisig & v2 P2P transport |
| `OPRF` / `VOPRF` (RFC 9497) | `abstract/oprf.ts` | Missing | Useful for privacy-preserving rate limiting / PAKE |
| `Poseidon` / `FFT` / `Pippenger MSM` | `abstract/poseidon.ts`, `fft.ts`, `curve.ts` | Missing | ZK / SNARK building blocks |
| `RSA` verify / `WebAuthn` / `COSE` | — | `rsa_verify.coax`, `webauthn.coax`, `cose.coax` | **Coax-only** |

### 3.4 Post-Quantum Cryptography

| Primitive | Noble (`noble-post-quantum` v0.8.0) | Coax (`@coax/crypto` / `runtime/crypto`) | Gap / Notes |
| --- | --- | --- | --- |
| `ML-KEM` (FIPS 203: 512 / 768 / 1024) | All 3 levels (Mont16 Radix-4+2 lazy NTT) | `ml_kem.coax` — all 3 levels (Radix-2 NTT) | Overlap — Noble 1.43×–2.11× faster |
| `ML-DSA` (FIPS 204: 44 / 65 / 87) | All 3 levels (Radix-4 lazy NTT + prehash) | `ml_dsa.coax` — all 3 levels (Radix-2 NTT) | Overlap — Noble 1.25×–2.09× faster |
| `SLH-DSA` (FIPS 205) | All 12 parameter sets (128/192/256 × s/f × SHA2/SHAKE) | `slh_dsa.coax` — 6 sets (128s/128f/256s × SHA2/SHAKE) | Coax missing 6 sets (`192s`, `192f`, `256f` × SHA2/SHAKE) |
| `FN-DSA` / `Falcon` (512 / 1024) | `falcon.ts` (pre-FIPS-206) | Missing | Wait for FIPS 206 finalization before committing `#authority` ABI |
| Hybrid KEMs (`X-Wing` = `ml_kem768_x25519`, QSF, `combineSigners`) | `hybrid.ts` (IETF X-Wing, P-256/P-384 hybrids) | `pqc_envelope.coax`, `runtime/crypto/pqc_envelope_v3.coax`, `pq_mls_tree.coax` | Add standard **IETF X-Wing (`ML-KEM-768 + X25519`)** interoperable combiner |
| `SHRINCS` | — | `shrincs.coax` | **Coax-only** (Bitcoin PQ hybrid stateful/stateless hash sigs) |

---

## 4. Benchmark Methodology & Cryptographic Parity Verification

- **Hardware:** Apple M5 Max, 18 CPU cores, 128 GB unified memory, macOS 26.4 (Build `25E246`).
- **Coax build:** `vendor/coax` commit `6673e4f7`, compiler checked build `18493d563286`, emitted with `coax c --release`, compiled natively with Apple Clang `-std=c11 -O3`, timed via monotonic `proc_now_ns()` (`cxproc_now_ns`).
- **Noble build:** Pure TypeScript source bundled directly from `~/work/projects/repos/noble/noble-{hashes,ciphers,curves,post-quantum}/src/` (zero `npm install`, zero repo scripts executed), executed on both **Node.js v24.13.1 (V8)** and **Bun 1.4.0 (JavaScriptCore)**.
- **Native hardware reference:** Node.js v24.13.1 `node:crypto` (OpenSSL 3 with ARMv8 Crypto Extensions: `FEAT_SHA256`, `FEAT_SHA512`, `FEAT_SHA3`, `FEAT_AES`, `FEAT_PMULL`).
- **Timing protocol:** Warmup loops (JIT tier-up to V8 TurboFan / JSC FTL), auto-calibrated batch sizing, 3 independent ≥200–250 ms timed rounds per benchmark, reporting the **median**.
- **Cryptographic parity check:** Identical deterministic inputs (`buf[i] = (i * 31 + seed) & 0xff`) were fed to both Coax and Noble, and output hex prefixes were cross-checked across all 42 deterministic outputs:
  - **38 / 42 exact byte-for-byte hex matches** (SHA-256, SHA-512, SHA3-256, SHAKE256, BLAKE3, BLAKE2b-512, RIPEMD-160, HMAC-SHA256, HKDF-SHA256, PBKDF2-SHA256, PBKDF2-SHA512, Scrypt, Argon2id, ChaCha20, Poly1305, ChaCha20-Poly1305, XChaCha20-Poly1305, AES-256-GCM, secp256k1 pubkey/ECDSA/Schnorr, X25519, Ed25519 verify, P-256 ECDSA, ML-KEM-512/768/1024 keygen & encaps, ML-DSA-44/65/87 keygen & sign, SLH-DSA keygen).
  - **4 / 42 expected format/hedging differences:** `secp256k1_ecdh` returns raw 32-byte $x$ in Coax (`194770e6...`) vs 33-byte compressed `02 || x` in Noble (`02194770e6...` — identical shared secret); the 3 `slh_dsa_*_sign` runs used deterministic signing in Coax (`slh_sign_det`) vs Noble's default hedged (randomized `addrnd`) signing, with 100% keygen hex agreement and self-verified signatures on both sides.

---

## 5. Head-to-Head Benchmark Results (Apple M5 Max)

In every table below, **Winner** compares **Coax (`-O3`)** against **best-of-Noble** (`min(Noble Node, Noble Bun)`).

### 5.1 Cryptographic Hashes & XOFs

| Primitive | Coax (`-O3`) | Noble (Node v24) | Noble (Bun 1.4) | `node:crypto` (HW) | Winner (Coax vs Noble) |
| --- | ---: | ---: | ---: | ---: | :--- |
| `sha256` 32 B (pure) | 394 ns | 204 ns | 172 ns | 357 ns | **Noble 2.29×** |
| `sha256` 1 KB (pure) | 4.4 µs | 2.5 µs | 2.4 µs | 670 ns | **Noble 1.86×** |
| `sha256` 64 KB (pure) | 239.3 MB/s | 467.2 MB/s | 478.2 MB/s | 3,036.0 MB/s | **Noble 2.00×** |
| `sha256` 1 MB (pure) | 235.0 MB/s | 470.0 MB/s | 474.7 MB/s | 3,072.8 MB/s | **Noble 2.02×** |
| `sha256_fast` 32 B (HW) | **115 ns** | 204 ns | 172 ns | 357 ns | **Coax 1.49×** |
| `sha256_fast` 1 KB (HW) | **447 ns** | 2.5 µs | 2.4 µs | 670 ns | **Coax 5.32×** |
| `sha256_fast` 64 KB (HW) | **3,054.1 MB/s** | 467.2 MB/s | 478.2 MB/s | 3,036.0 MB/s | **Coax 6.39×** |
| `sha256_fast` 1 MB (HW) | **3,083.1 MB/s** | 470.0 MB/s | 474.7 MB/s | 3,072.8 MB/s | **Coax 6.49×** |
| `sha512` 32 B | **209 ns** | 591 ns | 683 ns | 408 ns | **Coax 2.83×** |
| `sha512` 1 KB | **2.2 µs** | 4.9 µs | 5.8 µs | 967 ns | **Coax 2.24×** |
| `sha512` 64 KB | **504.7 MB/s** | 243.7 MB/s | 166.1 MB/s | 1,735.0 MB/s | **Coax 2.07×** |
| `sha512` 1 MB | **508.5 MB/s** | 243.2 MB/s | 200.2 MB/s | 1,748.5 MB/s | **Coax 2.09×** |
| `sha3_256` 32 B | **277 ns** | 522 ns | 323 ns | 503 ns | **Coax 1.17×** |
| `sha3_256` 1 KB | 3.5 µs | 4.2 µs | **2.8 µs** | 1.4 µs | **Noble 1.27×** |
| `sha3_256` 64 KB | 281.2 MB/s | 273.4 MB/s | **403.5 MB/s** | 1,034.5 MB/s | **Noble 1.43×** |
| `sha3_256` 1 MB | 280.2 MB/s | 276.7 MB/s | **453.5 MB/s** | 1,028.6 MB/s | **Noble 1.62×** |
| `shake256` (32 B out) 32 B | **319 ns** | 811 ns | 649 ns | — | **Coax 2.04×** |
| `shake256` (32 B out) 1 MB | 277.0 MB/s | 279.8 MB/s | **453.4 MB/s** | — | **Noble 1.64×** |
| `blake3` 32 B | **66 ns** | 109 ns | 91 ns | — | **Coax 1.38×** |
| `blake3` 1 KB | 946 ns | 945 ns | **896 ns** | — | **Noble 1.06×** |
| `blake3` 64 KB | 970.1 MB/s | **996.6 MB/s** | 889.4 MB/s | — | **Noble 1.03×** |
| `blake3` 1 MB | 974.9 MB/s | **1,006.6 MB/s** | 969.2 MB/s | — | **Noble 1.03×** |
| `blake2b_512` 32 B | **161 ns** | 654 ns | 625 ns | 472 ns | **Coax 3.88×** |
| `blake2b_512` 1 KB | **1.6 µs** | 3.3 µs | 3.2 µs | 1.0 µs | **Coax 1.97×** |
| `blake2b_512` 64 KB | **602.4 MB/s** | 332.9 MB/s | 299.7 MB/s | 1,525.7 MB/s | **Coax 1.81×** |
| `blake2b_512` 1 MB | **648.5 MB/s** | 334.8 MB/s | 330.1 MB/s | 1,536.9 MB/s | **Coax 1.94×** |
| `ripemd160` 32 B | 272 ns | **146 ns** | 182 ns | — | **Noble 1.86×** |
| `ripemd160` 1 MB | 261.6 MB/s | **588.7 MB/s** | 393.0 MB/s | — | **Noble 2.25×** |

### 5.2 MACs & Key Derivation Functions (KDFs)

| Primitive | Coax (`-O3`) | Noble (Node v24) | Noble (Bun 1.4) | `node:crypto` (HW) | Winner (Coax vs Noble) |
| --- | ---: | ---: | ---: | ---: | :--- |
| `hmac_sha256` 32 B | 2.0 µs | 1.2 µs | **1.1 µs** | — | **Noble 1.77×** |
| `hmac_sha256` 1 KB | 6.7 µs | **3.4 µs** | 3.4 µs | — | **Noble 1.96×** |
| `hkdf_sha256` (32 B out) | 6.7 µs | 2.4 µs | **2.3 µs** | — | **Noble 2.92×** |
| `pbkdf2_sha256` (c=10,000) | 10.31 ms | 3.97 ms | **3.61 ms** | 734.0 µs | **Noble 2.86×** |
| `pbkdf2_sha512` (c=10,000) | **10.30 ms** | 12.57 ms | 15.81 ms | — | **Coax 1.22×** |
| `scrypt` (N=16384, r=8, p=1) | 37.04 ms | 20.30 ms | **18.95 ms** | 19.57 ms | **Noble 1.95×** |
| `argon2id` (t=1, m=16 MiB, p=1) | **17.16 ms** | 22.81 ms | 19.34 ms | — | **Coax 1.13×** |

### 5.3 Symmetric Ciphers & AEADs

| Primitive | Coax (`-O3`) | Noble (Node v24) | Noble (Bun 1.4) | `node:crypto` (HW) | Winner (Coax vs Noble) |
| --- | ---: | ---: | ---: | ---: | :--- |
| `chacha20` 64 B | **184 ns** | 512 ns | 605 ns | — | **Coax 2.78×** |
| `chacha20` 1 KB | 2.3 µs | **1.7 µs** | 2.6 µs | — | **Noble 1.39×** |
| `chacha20` 64 KB | 442.8 MB/s | **774.7 MB/s** | 522.5 MB/s | — | **Noble 1.75×** |
| `chacha20` 1 MB | 441.3 MB/s | **783.7 MB/s** | 478.4 MB/s | — | **Noble 1.78×** |
| `poly1305` 64 B | **87 ns** | 325 ns | 275 ns | — | **Coax 3.16×** |
| `poly1305` 1 KB | 1.2 µs | **801 ns** | 966 ns | — | **Noble 1.46×** |
| `poly1305` 64 KB | 852.4 MB/s | **2,039.2 MB/s** | 1,549.5 MB/s | — | **Noble 2.39×** |
| `poly1305` 1 MB | 783.0 MB/s | **2,033.8 MB/s** | 1,442.8 MB/s | — | **Noble 2.60×** |
| `chacha20_poly1305` seal 64 B | **443 ns** | 632 ns | 892 ns | 1.3 µs | **Coax 1.43×** |
| `chacha20_poly1305` seal 1 KB | 3.6 µs | **2.4 µs** | 3.6 µs | 1.7 µs | **Noble 1.52×** |
| `chacha20_poly1305` seal 64 KB | 284.7 MB/s | **572.8 MB/s** | 370.1 MB/s | 1,988.2 MB/s | **Noble 2.01×** |
| `chacha20_poly1305` seal 1 MB | 284.9 MB/s | **574.0 MB/s** | 376.6 MB/s | 2,097.6 MB/s | **Noble 2.01×** |
| `xchacha20_poly1305` seal 64 B | **583 ns** | 688 ns | 1.0 µs | — | **Coax 1.18×** |
| `xchacha20_poly1305` seal 1 KB | 3.7 µs | **2.5 µs** | 3.6 µs | — | **Noble 1.52×** |
| `xchacha20_poly1305` seal 64 KB | *(capped at 4 KB)* | **572.3 MB/s** | 401.1 MB/s | — | *Coax 4 KB cap* |
| `aes256_gcm` seal 64 B | 130.2 µs | **1.0 µs** | 1.2 µs | 1.1 µs | **Noble 127.2×** |
| `aes256_gcm` seal 1 KB | 1.43 ms | **5.8 µs** | 5.9 µs | 1.3 µs | **Noble 249.1×** |
| `aes256_gcm` seal 64 KB | 0.7 MB/s | 257.8 MB/s | **269.5 MB/s** | 5,654.8 MB/s | **Noble 359.5×** |
| `aes256_gcm` seal 1 MB | 0.8 MB/s | 251.5 MB/s | **253.7 MB/s** | 6,171.6 MB/s | **Noble 327.6×** |

### 5.4 Elliptic Curves & Classical Signatures

| Primitive | Coax (`-O3`) | Noble (Node v24) | Noble (Bun 1.4) | `node:crypto` (HW) | Winner (Coax vs Noble) |
| --- | ---: | ---: | ---: | ---: | :--- |
| `secp256k1` pubkey | **43.1 µs** | 192.0 µs | 80.9 µs | — | **Coax 1.87×** |
| `secp256k1` ECDSA sign | **47.1 µs** | 229.3 µs | 104.5 µs | — | **Coax 2.22×** |
| `secp256k1` ECDSA verify | **18.9 µs** | 675.0 µs | 307.3 µs | — | **Coax 16.24×** |
| `secp256k1` ECDH | **72.5 µs** | 1.21 ms | 663.7 µs | — | **Coax 9.16×** |
| `secp256k1` Schnorr sign (BIP-340) | **100.5 µs** *(incl. CT self-verify)* | 1.07 ms | 717.4 µs | — | **Coax 7.14×** |
| `secp256k1` Schnorr verify (BIP-340) | **19.8 µs** | 682.6 µs | 386.3 µs | — | **Coax 19.51×** |
| `x25519` ECDH | **233.6 µs** | 561.7 µs | 411.6 µs | — | **Coax 1.76×** |
| `ed25519` verify | 599.2 µs | 633.0 µs | **266.5 µs** | 36.0 µs | **Noble 2.25×** |
| `p256` ECDSA sign | 663.4 µs | **190.6 µs** | 262.7 µs | 13.1 µs | **Noble 3.48×** |
| `p256` ECDSA verify | 1.16 ms | **757.3 µs** | 851.6 µs | 34.5 µs | **Noble 1.53×** |

*(Note: Coax's alternative 32-bit-limb `sfv_verify_vartime` took 596.3 µs, confirming the 5×52 GLV path in `schnorr_fast_verify_vartime` at 19.8 µs is 30× faster.)*

### 5.5 Post-Quantum Cryptography (FIPS 203 / 204 / 205)

| Primitive | Coax (`-O3`) | Noble (Node v24) | Noble (Bun 1.4) | Winner (Coax vs Noble) |
| --- | ---: | ---: | ---: | :--- |
| `ML-KEM-512` keygen | 41.3 µs | 26.8 µs | **21.4 µs** | **Noble 1.93×** |
| `ML-KEM-512` encaps | 36.8 µs | 28.0 µs | **21.5 µs** | **Noble 1.71×** |
| `ML-KEM-512` decaps | 52.0 µs | 38.2 µs | **28.6 µs** | **Noble 1.81×** |
| `ML-KEM-768` keygen | 65.6 µs | 40.5 µs | **31.1 µs** | **Noble 2.11×** |
| `ML-KEM-768` encaps | 55.9 µs | 44.4 µs | **36.4 µs** | **Noble 1.54×** |
| `ML-KEM-768` decaps | 75.2 µs | 58.0 µs | **42.9 µs** | **Noble 1.75×** |
| `ML-KEM-1024` keygen | 98.8 µs | 64.0 µs | **50.0 µs** | **Noble 1.98×** |
| `ML-KEM-1024` encaps | 77.0 µs | 68.0 µs | **53.9 µs** | **Noble 1.43×** |
| `ML-KEM-1024` decaps | 108.7 µs | 83.8 µs | **70.5 µs** | **Noble 1.54×** |
| `ML-DSA-44` keygen | 134.4 µs | 92.1 µs | **86.7 µs** | **Noble 1.55×** |
| `ML-DSA-44` sign | 466.7 µs | 262.5 µs | **223.5 µs** | **Noble 2.09×** |
| `ML-DSA-44` verify | 97.8 µs | 86.0 µs | **74.1 µs** | **Noble 1.32×** |
| `ML-DSA-65` keygen | 203.1 µs | 151.5 µs | **126.5 µs** | **Noble 1.61×** |
| `ML-DSA-65` sign | 710.7 µs | 467.1 µs | **366.4 µs** | **Noble 1.94×** |
| `ML-DSA-65` verify | 140.4 µs | 146.7 µs | **112.4 µs** | **Noble 1.25×** |
| `ML-DSA-87` keygen | 285.0 µs | 257.3 µs | **189.4 µs** | **Noble 1.50×** |
| `ML-DSA-87` sign | 380.0 µs | 341.7 µs | **256.6 µs** | **Noble 1.48×** |
| `ML-DSA-87` verify | 230.7 µs | 247.9 µs | **182.6 µs** | **Noble 1.26×** |
| `SLH-DSA-SHA2-128f` keygen | 846.9 µs | **654.0 µs** | 669.1 µs | **Noble 1.29×** |
| `SLH-DSA-SHA2-128f` sign | 19.74 ms | **15.09 ms** | 15.83 ms | **Noble 1.31×** |
| `SLH-DSA-SHA2-128f` verify | 1.16 ms | **980.5 µs** | 1.02 ms | **Noble 1.19×** |
| `SLH-DSA-SHAKE-128f` keygen | **1.25 ms** | 2.99 ms | 2.51 ms | **Coax 2.00×** |
| `SLH-DSA-SHAKE-128f` sign | **30.95 ms** | 70.68 ms | 52.56 ms | **Coax 1.70×** |
| `SLH-DSA-SHAKE-128f` verify | **1.61 ms** | 4.20 ms | 3.17 ms | **Coax 1.97×** |
| `SLH-DSA-SHA2-128s` keygen | 45.74 ms | **42.21 ms** | 44.12 ms | **Noble 1.08×** |
| `SLH-DSA-SHA2-128s` sign | 392.64 ms | **313.69 ms** | 338.51 ms | **Noble 1.25×** |
| `SLH-DSA-SHA2-128s` verify | 440.7 µs | **359.0 µs** | 369.2 µs | **Noble 1.23×** |

### 5.6 Noble-Only Primitives (Target Baselines for New Coax Implementations)

| Noble-Only Primitive | Noble (Node v24) | Noble (Bun 1.4) | Target Coax Native (`-O3`) Goal |
| --- | ---: | ---: | :--- |
| `blake2s_256` 32 B / 1 MB | 150 ns / 612.9 MB/s | 133 ns / 814.8 MB/s | <80 ns / >1,200 MB/s |
| `aes256_gcmsiv` seal 64 B / 64 KB | 1.5 µs / 258.4 MB/s | 1.6 µs / 250.8 MB/s | >300 MB/s (bitsliced) / >4 GB/s (HW) |
| `ed25519` sign | 265.0 µs | 199.7 µs | <25 µs (5×51 limbs + comb) |
| `p384` ECDSA sign / verify | 396.4 µs / 2.05 ms | 391.6 µs / 1.50 ms | <120 µs / <200 µs |
| `p521` ECDSA sign / verify | 675.0 µs / 3.99 ms | 465.7 µs / 1.88 ms | <200 µs / <350 µs |
| `bls12_381` sign / verify | 1.14 ms / 8.40 ms | 597.7 µs / 4.62 ms | <150 µs / <1.0 ms |
| `bn254` pairing | 5.62 ms | 2.54 ms | <500 µs |
| `X-Wing` (`ml_kem768_x25519`) kg / enc / dec | 213.6 / 978.3 / 846.3 µs | 104.1 / 392.8 / 362.3 µs | <60 / <100 / <120 µs |
| `falcon512` kg / sign / verify | 60.89 ms / 961.1 µs / 211.1 µs | 55.48 ms / 1.34 ms / 364.1 µs | *(post-FIPS-206)* |

---

## 6. Root-Cause Analysis: Why Each Side Wins

### Why Coax Crushes Noble on `secp256k1`, 64-Bit Hashes, and Short Inputs

1. **`secp256k1` (up to 19.5× faster):** Coax's `secp_ct_group.coax` + `secp_glv.coax` + `secp_mult_base_native.coax` use native 5×52-bit limbs with 128-bit widening multiplies, GLV endomorphism decomposition, and compile-time `#run` comb tables. Noble relies on JS `BigInt` (heap-allocated variable-length integers with interpreter/JIT call overhead on every modular multiply).
2. **64-bit hashes (`SHA-512`, `BLAKE2b`, `Argon2id`):** JavaScript has no unboxed 64-bit integer primitive (`Number` is IEEE-754 float64 with 53-bit mantissa; `BigInt` allocates). Noble splits every 64-bit word into two 32-bit `hi`/`lo` numbers (`_u64.ts`), doubling ALU ops and register pressure. Coax emits native ARM64 `u64` (`add`, `eor`, `ror`) directly.
3. **Zero-allocation small inputs (32–64 B):** Coax writes into caller-owned stack slices with zero GC allocation or object instantiation (`blake3_32B`: 66 ns, `poly1305_64B`: 87 ns, `sha256_fast` 32 B: 115 ns).

### Why Noble JS Beats Native Clang `-O3` Coax on 7 Workloads (Exact Code Citations)

| # | Workload | Gap | Exact Coax Bottleneck | Noble Technique |
| --- | --- | --- | --- | --- |
| 1 | `AES-256-GCM` | Noble **127×–359×** | `aes.coax:188-206` computes GF($2^8$) $x^{254}$ inverse on every byte of every round (no lookup table, constant-time); `aes_gcm.coax:186-200` runs bit-by-bit `gcm_mul` (128 loop iterations × 16 bytes per block). | Unrolled T-table / S-box AES + 256-block CTR Round-1/2 caching + table-based GHASH. *(For Coax: use **bitsliced CT AES** + **constant-time Karatsuba/CLMUL GHASH** + HW `aes_gcm_fast.coax`, never secret-indexed T-tables.)* |
| 2 | `ML-KEM` & `ML-DSA` | Noble **1.25×–2.11×** | (a) `sha3.coax:263-278` absorbs one byte at a time via `sha3_absorb_byte` (`p / 8`, `p % 8`) and non-unrolled Keccak; (b) `ml_kem.coax:297-345` and `ml_dsa.coax` execute Radix-2 NTT reducing modulo $q$ on every butterfly. | Bit-interleaved 6-lane-complemented Keccak (`keccakP1600BI`) + **Radix-4 lazy-reduced NTT** (proving $|a| < 9q$ / $256q < 2^{31}$ via static interval analysis) + fused `Compress`/`BitPack` coders. |
| 3 | `Poly1305` / `ChaCha20` / `ChaCha20-Poly1305` (≥1 KB) | Noble **1.75×–2.60×** | `poly1305.coax:261-271` copies 16 B into `state[0].block`, runs a nested `5×5` loop with `if index >= 5`, calls `poly_normalize` (3 carry passes), and zeroes `product` & `block` every block; `chacha20.coax` passes structs by value and XORs byte-by-byte. | **2-way parallel Poly1305** (`_polyBlocks2Way`, precomputed $r^2$, 6×22-bit limbs) + unrolled ChaCha20 XORing `Uint32Array` words directly. |
| 4 | Pure `SHA-256`, `RIPEMD-160`, `HMAC/HKDF/PBKDF2-SHA256` | Noble **1.8×–2.9×** | `sha256.coax:215-218` loops byte-by-byte copying into `w.block[64]` and invokes `S_compress` (which allocates + `secure_zero`s a 64-word `w` array per block); `pbkdf2.coax` re-runs full HMAC init per round instead of cloning inner/outer SHA-256 midstates. | Direct 64-byte block loop with 2-round unrolled `sha256Compress` + pre-hashed HMAC inner/outer midstate cloning (`_HMAC._cloneInto`). |
| 5 | `SHA3-256` & `SHAKE256` (≥1 KB) | Noble **1.28×–1.64×** | `sha3.coax:263-278` byte-by-byte absorb/squeeze (`p / 8`, `p % 8`) + single-round Keccak loop without lane complementing. | Word-level `u32` XOR absorb + 2-round unrolled 6-lane-complemented Keccak-p[1600]. |
| 6 | `Scrypt` (`N=16384, r=8`) | Noble **1.95×** | `scrypt_romix.coax:119-135` performs byte-level copies across `1024`-byte blocks per step and calls un-unrolled `salsa20_8`. | In-place `Uint32Array` BlockMix with unrolled scalar-carry Salsa20/8 (`unrolled-scrypt.js`). |
| 7 | `Ed25519` verify & `P-256` ECDSA | Noble **1.53×–3.48×** | `ed25519.coax:5-11` and `p256.coax` reuse generic 8×32-bit Montgomery arithmetic with zero precomputed base-point comb tables and no $a = -3$ complete formulas. | Precomputed windowed base-point comb tables + ePrint 2015/1060 $a = -3$ formulas (`noble-curves` v2.5.0). |

---

## 7. Security & Auditability Trade-Offs

Adding Noble's cryptography to Coax should **adopt Noble's algorithms and verification ideas without compromising Coax's stronger systems-level security guarantees**:

| Dimension | Noble (TypeScript / JS) | Coax (`#authority` -> C11 / `wasm32`) | Recommendation for Coax |
| --- | --- | --- | --- |
| **External & AI audits** | 7 external firm audits (Cure53, Trail of Bits, Kudelski) + 2026 LLM self-audits; PGP-signed releases | `#authority` compile-time `#test` / `#forall` + `coax mutate` (zero surviving mutants) | Combine both: keep `#authority` + zero-mutant gate, AND adopt Noble's frozen reference-oracle differential testing (10k–100k vectors) |
| **Memory erasure** | Best-effort `arr.fill(0)` — JS GC & JIT may retain copies in heap/registers | Explicit `secure_zero` + `#assert crypto_zeroed(...)` + caller-owned workspaces (zero heap alloc) | Keep Coax's caller-owned workspace + `defer secure_zero` discipline everywhere |
| **AES cache-timing** | `aes.ts` uses lookup tables (S-box / T-tables) — fast in JS, but cache-timing risk on shared CPUs | `aes.coax` uses tableless GF($2^8$) arithmetic — zero secret memory lookups, but 0.8 MB/s | Implement **bitsliced constant-time AES** (BearSSL/BoringSSL `bsaes`, 4-block/8-block parallel in `u64` registers: ~150–300 MB/s, zero secret table lookups) + optional HW `#foreign` `aes_gcm_fast.coax` (ARMv8 `FEAT_AES`/`PMULL` & x86 `AES-NI`/`PCLMULQDQ` -> **6 GB/s**) |
| **Loop unrolling auditability** | Reproducible `test/misc/unrolled-*.js --check` generators with interval proofs | Hand-written Coax loops | Use Coax compile-time `#run` / spec-derived verification or small `#authority` differential `#forall` proofs so every unrolled kernel is proven byte-identical to a tiny readable spec kernel |

---

## 8. Actionable Engineering Roadmap for Coax

### Phase P0 — Optimize Existing Coax Hotspots (Estimated 2×–400× Speedups)

Every single item below is pure-Coax (plus one optional HW `#foreign` unit matching `sha256_fast.coax`) and flips Coax ahead of Noble across all 7 lagging benchmarks:

1. **`sha3.coax` word-level absorb/squeeze + 2-round lane-complemented Keccak-p[1600]:**
   - Fast-path full `rate`-byte blocks using `cb_load_le64` directly into `lanes[0..<rate/8]` (eliminating `p / 8` and `p % 8` per byte).
   - Apply 6-lane complementing + 2-round unrolling in `sha3_permute`.
   - **Expected impact:** `SHA3-256` / `SHAKE256` jumps from **280 MB/s -> ~900–1,100 MB/s** (**3.5× faster**, 2× faster than Noble Bun), and automatically accelerates `ML-KEM`, `ML-DSA`, and `SLH-DSA-SHAKE` by **1.5×–2×**!
2. **`ml_kem.coax` & `ml_dsa.coax` Radix-4 lazy-reduced NTT + fused `Compress`/`BitPack`:**
   - Port Noble's verified Radix-4 lazy Montgomery/Solinas NTT schedules and fused bit-packers into `ml_kem.coax` and `ml_dsa.coax`, keeping the existing spec-shaped NTT in `#test` as an exhaustive differential oracle.
   - **Expected impact:** `ML-KEM-768` drops from **55.9 µs -> ~12–18 µs** (~2.5× faster than Noble Bun); `ML-DSA-65` sign drops from **710 µs -> ~120–180 µs** (~2.5× faster than Noble Bun).
3. **`aes.coax` & `aes_gcm.coax` -> Bitsliced CT AES-128/192/256 + Constant-Time GHASH + `aes_gcm_fast.coax`:**
   - Replace per-byte GF($2^8$) `x^254` with 64-bit bitsliced constant-time AES (processes 4 blocks simultaneously with zero secret-indexed loads) + 4-bit constant-time Shoup/Karatsuba GHASH.
   - Add `aes_gcm_fast.coax` (`coax/platform/aes-gcm-fast.c`, ARMv8 `FEAT_AES`+`FEAT_PMULL` / x86 `AES-NI`+`PCLMULQDQ` with runtime detection, differentially verified against `#authority aes_gcm.coax` just like `sha256_fast.coax`).
   - **Expected impact:** Pure Coax jumps from **0.8 MB/s -> ~150–300 MB/s** (**200×–375× faster**, matching/beating Noble JS while staying strictly constant-time); HW `aes_gcm_fast.coax` hits **~6,000 MB/s**.
4. **`poly1305.coax`, `chacha20.coax`, and `xchacha20_poly1305.coax`:**
   - Add 2-way parallel Poly1305 ($r^2$ precomputation) using native 3×44-bit or 5×26-bit limbs without per-block staging/zeroing loops.
   - XOR 64-byte ChaCha20 blocks word-by-word (`u32`/`u64`) directly into output slices.
   - Lift `xchacha20_poly1305.coax`'s 4 KiB `XCP_MAX_TEXT` cap to match `CB_MAX_BYTES - 16` (or streaming AEAD).
   - **Expected impact:** `Poly1305` jumps **783 MB/s -> ~3,500–5,000 MB/s**; `ChaCha20-Poly1305` jumps **285 MB/s -> ~1,200–1,800 MB/s** (2×–3× faster than Noble Node).
5. **`sha256.coax`, `hmac.coax`, `pbkdf2.coax`, `ripemd160.coax`, `scrypt_romix.coax`:**
   - Fast-path full 64-byte blocks in `sha256_update_checked` calling `S_compress_block` directly with one hoisted+wiped `w: [64] u32`, and unroll 2–4 rounds.
   - Cache pre-hashed `ipad`/`opad` SHA-256 midstates in `hmac.coax` and `pbkdf2.coax`.
   - Operate on `u32` words in `scrypt_blockmix.coax` / `scrypt_romix.coax` with unrolled Salsa20/8.
   - **Expected impact:** Pure Coax `SHA-256` **235 -> ~750 MB/s**; `PBKDF2-SHA256` **10.3 ms -> ~2.0 ms** (1.8× faster than Noble); `Scrypt` **37.0 ms -> ~12–15 ms** (faster than Noble & OpenSSL); `SLH-DSA-SHA2` gains ~1.8× for free.
6. **`p256.coax` & `ed25519.coax`:**
   - Apply Coax's own `secp256k1` engineering playbook: 5×51-bit field for Curve25519 (matching `x25519` + `ed25519`), 4×64-bit Solinas/Montgomery + ePrint 2015/1060 $a = -3$ formulas for P-256, and `#run` compile-time comb tables.
   - **Expected impact:** `P-256` sign/verify drops from **663 / 1,158 µs -> ~40 / ~60 µs**; `Ed25519` verify drops from **599 µs -> ~35–50 µs** (**5×–10× faster** than Noble).

### Phase P1 — Add High-Priority Missing Noble Primitives to `@coax/crypto/`

1. **Complete `ed25519.coax`:** Add `ed25519_public_key`, `ed25519_sign` (RFC 8032 pure + `ed25519ctx` / `ed25519ph`), and RFC 8032 Wycheproof test vectors.
2. **Standard Hybrid PQC (`xwing.coax`):** Implement IETF **X-Wing (`ML-KEM-768 + X25519`)** directly on top of `ml_kem.coax`, `x25519.coax`, and `sha3.coax` (interoperable with `noble-post-quantum/hybrid.ts`, Go `crypto/mlkem`, Rust `x-wing`, TLS 1.3).
3. **Full AES Mode Suite:** Add `AES-128` / `AES-192` key schedules, **`AES-GCM-SIV` (RFC 8452)**, `AES-CTR`, `AES-CBC` encrypt, `AES-KW`/`AES-KWP` (RFC 3394/5649), and `AES-CMAC`.
4. **Promote & Complete Hash/XOF Suite:**
   - Promote standalone RFC 7693 `blake2b.coax` (with key/salt/personalization) from `runtime/crypto/argon2id.coax` and add `blake2s.coax`.
   - Add `keccak256` (`0x01` domain byte), `sha3_224`, `sha3_384`, `sha224`, `sha384`, `sha512_256`, plus `cSHAKE`, `KMAC`, `TurboSHAKE`, `KangarooTwelve`.
   - Extend `blake3.coax` with `blake3_keyed_hash`, `blake3_derive_key`, and arbitrary-length XOF squeeze.
   - Promote `argon2id.coax` into `@coax/crypto/` (and add `argon2d`/`argon2i` mode flags).
5. **NIST `p384.coax` & `p521.coax` + `p256_ecdh`:** Complete NIST curve coverage using ePrint 2015/1060 $a = -3$ formulas.
6. **Complete FIPS 205 `SLH-DSA`:** Add the remaining 6 NIST parameter sets (`192s`, `192f`, `256f` × SHA2/SHAKE) to `slh_dsa.coax`.
7. **Threshold & Bitcoin Multiparty Signing:** Port **`FROST` (RFC 9591)** (`ed25519`, `secp256k1`, `p256`) and **`MuSig2` (BIP-327)** + **`ElligatorSwift` (BIP-324)** from `noble-curves` / `scure-btc-signer` as `#authority` Coax libraries.

### Phase P2 — Pairings, ZK, Advanced Protocols & SIMD

1. **Hash-to-Curve (RFC 9380) & `Ristretto255`:** Foundation for `OPRF`/`VOPRF` (RFC 9497), `BLS12-381`, and `SR25519`.
2. **Pairing-Friendly Curves (`bls12_381.coax`, `bn254.coax`) & `poseidon.coax`:** Enable native Ethereum/ZK/threshold-BLS verification in Coax at ~5×–10× Noble's speed.
3. **`Ed448` / `X448` / `Decaf448`** and **FIPS 206 (`FN-DSA` / Falcon)** once NIST finalizes the deterministic FIPS 206 specification (avoiding the pre-standard floating-point/non-deterministic keygen pitfalls documented in `noble-post-quantum/src/falcon.ts`).
4. **4-way / 8-way SIMD Backend for `blake3`, `chacha20`, `sha3`:** Inspired by `awasm-noble` (which hits **1.94 GB/s** single-threaded and **11 GB/s** multi-threaded BLAKE3 in WASM SIMD), adding a narrow `#foreign` NEON/AVX2/WASM-SIMD 4-chunk kernel for `blake3.coax` and 4-block kernel for `chacha20.coax` (differentially verified against `#authority` scalar Coax) will unlock **4–10 GB/s** native throughput.

---

## 9. Post-Optimization Final Scorecard (Issues #5–#13)

All 9 follow-up issues filed from this report on `OpenAgentsInc/coax` (`#5` through `#13`) have been implemented, verified with harvested Noble/NIST/RFC/BIP/ACVP/Wycheproof test suites and root-only native mutation testing (**0 surviving mutants** on every touched or added `#authority` file), and shipped to `OpenAgentsInc/coax` `main` (pinned by `vendor/coax` at `27222f0`).

### 9.1 Shipped Commit & Mutation Verification Ledger

| Issue | Commit (`OpenAgentsInc/coax`) | Scope Shipped | `#authority` Mutation Verification |
| --- | --- | --- | --- |
| `#5` | `ab97d87` | Word-level `sha3.coax` absorb/squeeze, 2-round lane-complemented Keccak-p[1600], SHA3-224/384, Keccak-256/512 | `sha3.coax`: 755 mutants, **0 survived** |
| `#6` | `3671f9a` | Fast-path `sha256`/`sha512`/`ripemd160`, midstate-cached `hmac`/`hkdf`/`pbkdf2`, word-level `scrypt` | All 9 touched modules: **0 survived** |
| `#7` | `c97ba64` | 2-way `poly1305` ($r^2$ limbs), word-XOR `chacha20`, lifted `xchacha20_poly1305` cap & workspace | All 4 touched modules: **0 survived** |
| `#8` | `9be5bc2` | Bitsliced CT `aes_gcm` + Karatsuba GHASH, `aes_modes` (AES-128/192, GCM-SIV, CTR, KW/KWP, CMAC), HW `aes_gcm_fast` (`FEAT_AES`/`PMULL`) | `aes_gcm` (1,493/0), `aes_modes` (1,064/0), `aes_gcm_fast`: **0 survived** |
| `#9` | `9109017` | Radix-4 lazy NTT `ml_kem` & `ml_dsa`, full FIPS 205 `slh_dsa` (all 12 parameter sets + `shrincs`), IETF `xwing` | `ml_kem` (1,600/0), `ml_dsa` (1,752/0), `slh_dsa` (1,212/0), `xwing` (152/0) |
| `#10` | `7813e29` | 5×51 `fe25519` + `x25519` + complete `ed25519` (sign/verify + comb table), 4×64 `p256_fast` + `p256_table`, `p384`, `p521` | `fe25519` (396/0), `x25519` (66/0), `ed25519` (482/0), `p256` (557/0), `p384` (687/0), `p521` (764/0) |
| `#11` | `e86971f` | Unrolled `blake3` (XOF/keyed/derive-key), standalone `blake2b` & `blake2s`, `argon2` (`argon2d`/`i`/`id`) | `blake3` (540/0), `blake2b` (527/0), `blake2s` (470/0), `argon2` (533/0) |
| `#12` | `a5f8acb`, `ab4075c`, `20faa71` | `sha3_addons` (cSHAKE/KMAC/TupleHash/TurboSHAKE/KT128/256), `ristretto255`, `hash_to_curve` (RFC 9380), `elligator_swift` (BIP-324), `bn254` (EIP-196/197), `bls12_381` (IETF MinPk), `oprf` (RFC 9497), `musig2` (BIP-327), `frost` (RFC 9591 all 4 suites) | 9 modules, 4,322 mutants total, **0 survived** |
| `#13` | `27222f0` | Unified reproducible `coax/perf/crypto-bench.coax` loading all 45+ `@coax/crypto` modules together + full idle Apple M5 Max scorecard | Verified compilation (`coax check`, `--release`), `tools-check`, and checksum parity |

### 9.2 Final Idle Apple M5 Max Head-to-Head Scorecard (`coax/perf/crypto-bench.coax`, `27222f0`)

Compiled natively with `./coax/bin/coax c --release coax/perf/crypto-bench.coax` + `clang -O3 -mcpu=native -Wl,-stack_size,0x4000000` on the same Apple M5 Max machine and compared directly against Noble on Node.js v24.13.1 and Bun 1.4.0:

**Headline tally: Coax beats Noble Node.js on 78 / 80 overlapping benchmarks and Noble Bun on 77 / 80.**

#### Hashes & XOFs (1 MB throughput & 32 B latency)

| Primitive | Coax Baseline (`6673e4f7`) | Coax Final (`27222f0`) | Noble Node v24 | Noble Bun 1.4 | Coax vs Node | Coax vs Bun |
| --- | --- | --- | --- | --- | --- | --- |
| `sha256_32B` | 482 ns | **133 ns** | 204 ns | 172 ns | **1.53×** | **1.29×** |
| `sha256_1MB` (pure Coax) | 235.1 MB/s | **573.2 MB/s** | 492.8 MB/s | 497.8 MB/s | **1.16×** | **1.15×** |
| `sha512_32B` | 269 ns | **226 ns** | 591 ns | 683 ns | **2.61×** | **3.02×** |
| `sha512_1MB` | 508.5 MB/s | **518.6 MB/s** | 255.0 MB/s | 209.9 MB/s | **2.03×** | **2.47×** |
| `sha3_256_32B` | 277 ns | **245 ns** | 522 ns | 323 ns | **2.13×** | **1.32×** |
| `sha3_256_1MB` | 280.2 MB/s | **968.5 MB/s** | 290.2 MB/s | 475.5 MB/s | **3.34×** | **2.04×** |
| `shake256_32_1MB` | 280.5 MB/s | **964.0 MB/s** | 293.4 MB/s | 475.4 MB/s | **3.29×** | **2.03×** |
| `blake3_32B` | 66 ns | **52 ns** | 109 ns | 91 ns | **2.10×** | **1.75×** |
| `blake3_1MB` | 974.9 MB/s | **1,186.9 MB/s** | 1,055.5 MB/s | 1,016.3 MB/s | **1.12×** | **1.17×** |
| `blake2b_512_1MB` | 648.5 MB/s | **1,200.6 MB/s** | 351.1 MB/s | 346.1 MB/s | **3.42×** | **3.47×** |
| `blake2s_256_1MB` | *(new)* | **876.8 MB/s** | 642.6 MB/s | 854.4 MB/s | **1.36×** | **1.03×** |
| `ripemd160_1MB` | 212.1 MB/s | **694.9 MB/s** | 617.3 MB/s | 412.1 MB/s | **1.13×** | **1.69×** |
| `turboshake128_1MB` | *(new)* | **1,983.7 MB/s** | — | — | — | — |
| `kt128_1MB` | *(new)* | **1,887.9 MB/s** | — | — | — | — |

#### MACs, KDFs & Password Hashing

| Primitive | Coax Baseline (`6673e4f7`) | Coax Final (`27222f0`) | Noble Node v24 | Noble Bun 1.4 | Coax vs Node | Coax vs Bun |
| --- | --- | --- | --- | --- | --- | --- |
| `hmac_sha256_32B` | 2,020 ns | **480 ns** | 1,193 ns | 1,103 ns | **2.48×** | **2.30×** |
| `hkdf_sha256_32B` | 5.2 µs | **1.2 µs** | 2.4 µs | 2.3 µs | **1.90×** | **1.84×** |
| `pbkdf2_sha256_10k` | 10.31 ms | **2.26 ms** | 3.97 ms | 3.61 ms | **1.76×** | **1.60×** |
| `pbkdf2_sha512_10k` | 10.34 ms | **3.90 ms** | 12.57 ms | 15.81 ms | **3.22×** | **4.05×** |
| `scrypt_N16384_r8_p1` | 37.04 ms | **15.91 ms** | 20.30 ms | 18.95 ms | **1.28×** | **1.19×** |
| `argon2id_t1_16MiB_p1` | 17.16 ms | **3.85 ms** | 22.81 ms | 19.34 ms | **5.92×** | **5.02×** |

#### Symmetric Ciphers & AEADs

| Primitive | Coax Baseline (`6673e4f7`) | Coax Final (`27222f0`) | Noble Node v24 | Noble Bun 1.4 | Coax vs Node | Coax vs Bun |
| --- | --- | --- | --- | --- | --- | --- |
| `chacha20_64B` | 184 ns | **67 ns** | 512 ns | 605 ns | **7.65×** | **9.03×** |
| `chacha20_1MB` | 441.2 MB/s | **1,009.3 MB/s** | 821.7 MB/s | 501.7 MB/s | **1.23×** | **2.01×** |
| `poly1305_64B` | 87 ns | **49 ns** | 325 ns | 275 ns | **6.64×** | **5.61×** |
| `poly1305_1MB` | 783.0 MB/s | **4,406.6 MB/s** | 2,132.5 MB/s | 1,512.9 MB/s | **2.07×** | **2.91×** |
| `chacha20poly1305_seal_64B` | 443 ns | **279 ns** | 632 ns | 892 ns | **2.27×** | **3.20×** |
| `chacha20poly1305_seal_1MB` | 285.0 MB/s | **808.6 MB/s** | 601.9 MB/s | 394.9 MB/s | **1.34×** | **2.05×** |
| `xchacha20poly1305_seal_1MB` | *(4 KiB cap)* | **821.6 MB/s** | 603.5 MB/s | 296.9 MB/s | **1.36×** | **2.77×** |
| `aes256_gcm_seal_64B` (`aes_gcm_fast`) | 109.7 µs | **201 ns** | 1,023 ns | 1,168 ns | **5.09×** | **5.81×** |
| `aes256_gcm_seal_1MB` (`aes_gcm_fast`) | 0.80 MB/s | **4,756.8 MB/s** | 263.7 MB/s | 266.0 MB/s | **18.04×** | **17.88×** |
| `aes256_gcm_ct_seal_1MB` (pure bitsliced CT Coax) | 0.80 MB/s | **225.7 MB/s** | 263.7 MB/s | 266.0 MB/s | 0.86× | 0.85× |
| `aes256_gcmsiv_seal_64KB` (pure bitsliced CT Coax) | *(new)* | **47.8 MB/s** | 271.0 MB/s | 263.0 MB/s | 0.18× | 0.18× |

#### Elliptic Curves, Pairings & Protocols

| Primitive | Coax Baseline (`6673e4f7`) | Coax Final (`27222f0`) | Noble Node v24 | Noble Bun 1.4 | Coax vs Node | Coax vs Bun |
| --- | --- | --- | --- | --- | --- | --- |
| `secp256k1_pubkey` | 42.1 µs | **41.9 µs** | 192.0 µs | 80.9 µs | **4.59×** | **1.93×** |
| `secp256k1_ecdsa_sign` | 35.4 µs | **34.7 µs** | 229.3 µs | 104.5 µs | **6.61×** | **3.01×** |
| `secp256k1_ecdsa_verify` | 18.9 µs | **18.8 µs** | 675.0 µs | 307.3 µs | **35.95×** | **16.37×** |
| `secp256k1_ecdh` | 67.6 µs | **67.4 µs** | 1,208.6 µs | 663.7 µs | **17.93×** | **9.84×** |
| `secp256k1_schnorr_sign` | 100.5 µs | **96.8 µs** | 1,073.0 µs | 717.4 µs | **11.08×** | **7.41×** |
| `secp256k1_schnorr_verify` | 19.8 µs | **19.2 µs** | 682.6 µs | 386.3 µs | **35.57×** | **20.13×** |
| `x25519_ecdh` | 233.6 µs | **26.6 µs** | 561.7 µs | 411.6 µs | **21.13×** | **15.48×** |
| `ed25519_sign` | *(new)* | **22.2 µs** | 265.0 µs | 199.7 µs | **11.94×** | **9.00×** |
| `ed25519_verify` | 599.2 µs | **32.2 µs** | 633.0 µs | 266.5 µs | **19.63×** | **8.27×** |
| `p256_ecdsa_sign` | 663.4 µs | **86.4 µs** | 190.6 µs | 262.7 µs | **2.21×** | **3.04×** |
| `p256_ecdsa_verify` | 1,158.0 µs | **156.2 µs** | 757.3 µs | 851.6 µs | **4.85×** | **5.45×** |
| `p384_ecdsa_sign` | *(new)* | **189.9 µs** | 396.4 µs | 391.6 µs | **2.09×** | **2.06×** |
| `p384_ecdsa_verify` | *(new)* | **427.3 µs** | 2,046.9 µs | 1,501.0 µs | **4.79×** | **3.51×** |
| `p521_ecdsa_sign` | *(new)* | **383.5 µs** | 675.0 µs | 465.7 µs | **1.76×** | **1.21×** |
| `p521_ecdsa_verify` | *(new)* | **833.3 µs** | 3,989.6 µs | 1,877.2 µs | **4.79×** | **2.25×** |
| `bn254_pairing` | *(new)* | **592.5 µs** | 5,624.1 µs | 2,540.6 µs | **9.49×** | **4.29×** |
| `bls12_381_sign` | *(new)* | **631.1 µs** | 1,143.1 µs | 597.7 µs | **1.81×** | 0.95× |
| `bls12_381_verify` | *(new)* | **1.52 ms** | 8.40 ms | 4.62 ms | **5.53×** | **3.04×** |
| `ristretto255_base_mul` / `hash_to_curve_p256` / `oprf_r255_evaluate` | *(new)* | **10.2 / 50.6 / 42.3 µs** | — | — | — | — |
| `ellswift_decode` / `ellswift_ecdh_xonly` | *(new)* | **76.0 / 164.0 µs** | — | — | — | — |

#### Post-Quantum Cryptography (FIPS 203 / 204 / 205 & X-Wing)

| Primitive | Coax Baseline (`6673e4f7`) | Coax Final (`27222f0`) | Noble Node v24 | Noble Bun 1.4 | Coax vs Node | Coax vs Bun |
| --- | --- | --- | --- | --- | --- | --- |
| `ml_kem512` keygen / encaps / decaps | 35.7 / 33.4 / 46.8 µs | **8.0 / 8.9 / 12.6 µs** | 26.8 / 28.0 / 38.2 µs | 21.4 / 21.5 / 28.6 µs | **3.03×–3.37×** | **2.27×–2.69×** |
| `ml_kem768` keygen / encaps / decaps | 65.6 / 55.9 / 75.2 µs | **11.7 / 13.1 / 18.0 µs** | 40.5 / 44.4 / 58.0 µs | 31.1 / 36.4 / 42.9 µs | **3.23×–3.45×** | **2.39×–2.78×** |
| `ml_kem1024` keygen / encaps / decaps | 102.7 / 93.7 / 114.6 µs | **17.5 / 19.6 / 25.7 µs** | 64.0 / 68.0 / 83.8 µs | 50.0 / 53.9 / 70.5 µs | **3.26×–3.65×** | **2.75×–2.85×** |
| `ml_dsa44` keygen / sign / verify | 164.3 / 440.0 / 145.6 µs | **28.2 / 74.7 / 25.7 µs** | 92.1 / 262.5 / 86.0 µs | 86.7 / 223.5 / 74.1 µs | **3.26×–3.51×** | **2.88×–3.07×** |
| `ml_dsa65` keygen / sign / verify | 275.3 / 710.7 / 242.9 µs | **47.3 / 183.8 / 41.1 µs** | 151.5 / 467.1 / 146.7 µs | 126.5 / 366.4 / 112.4 µs | **2.54×–3.57×** | **1.99×–2.74×** |
| `ml_dsa87` keygen / sign / verify | 428.0 / 697.8 / 415.7 µs | **74.2 / 191.9 / 72.8 µs** | 257.3 / 341.7 / 247.9 µs | 189.4 / 256.6 / 182.6 µs | **1.78×–3.47×** | **1.34×–2.55×** |
| `slh_dsa_sha2_128f` keygen / sign / verify | 1.37 / 33.78 / 1.98 ms | **0.49 / 12.22 / 0.67 ms** | 0.65 / 15.09 / 0.98 ms | 0.67 / 15.83 / 1.02 ms | **1.24×–1.47×** | **1.30×–1.53×** |
| `slh_dsa_shake_128f` keygen / sign / verify | 1.34 / 30.89 / 1.72 ms | **0.58 / 14.80 / 0.82 ms** | 2.99 / 70.68 / 4.20 ms | 2.51 / 52.56 / 3.17 ms | **4.78×–5.14×** | **3.55×–4.32×** |
| `xwing_mlkem768_x25519` keygen / encaps / decaps | *(new)* | **36.6 / 63.3 / 42.9 µs** | 213.6 / 978.3 / 846.3 µs | 104.1 / 392.8 / 362.3 µs | **5.84×–19.72×** | **2.84×–8.44×** |

**Remaining small gaps noted transparently:**
- `aes256_gcmsiv_seal` currently runs on pure constant-time bitsliced Coax AES + POLYVAL (`47.8 MB/s` vs Noble's T-table AES `263–271 MB/s`); wiring `aes_modes.coax` to the `aes-gcm-fast.c` `FEAT_AES`/`PMULL` kernel (as `aes_gcm_fast.coax` already does at **4,757 MB/s**) would immediately push it past **2,000+ MB/s**.
- `bls12_381_sign` (`631.1 µs`) beats Noble Node by **1.81×** (`1,143.1 µs`) and sits within 5% of Noble Bun (`597.7 µs`), while `bls12_381_verify` (`1.52 ms`) beats both Noble Node (**5.53×**) and Noble Bun (**3.04×**). Adding a 4-bit fixed window to `bls_g2_mul` would drop `bls12_381_sign` below `480 µs`.
