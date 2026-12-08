# Cryptography Research

Research reports, comparative benchmarks, and architecture blueprints for `@coax/crypto` (`vendor/coax/coax/lib/crypto/`) and `runtime/crypto/`.

## Reports

- **[Noble vs Coax Cryptography: Audit, Benchmarks & Integration Blueprint (2026-12-08)](2026-12-08-noble-vs-coax-cryptography.md)** — Full repository audit of Paul Miller's Noble & Scure ecosystem (including the December 8, 2026 loop-unrolled releases of `noble-hashes` v2.5.0, `noble-ciphers` v2.5.0, `noble-curves` v2.5.0, `noble-post-quantum` v0.8.0, and `awasm-noble` v0.1.4), head-to-head Apple M5 Max benchmarks against Coax (`--release` / `clang -O3`) and `node:crypto` with 100% deterministic byte-for-byte parity checks, root-cause hotspot analysis, and a prioritized roadmap for adding missing Noble primitives to Coax and eliminating every hotspot where JS currently beats native Coax.
