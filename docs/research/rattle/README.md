# Rattle (`anthropics/rattle`) vs. Coax (`OpenAgentsInc/coax`)

Research audit and adaptation blueprint comparing Anthropic's **Rattle + AnTT + x86-model** research preview (`~/work/projects/repos/rattle`, commit `3237c1496`) against **Coax** (`OpenAgentsInc/coax`, `origin/main` commit `4a53909`, `coax0 0.53.0`).

| Document | Scope |
| --- | --- |
| [2026-12-18-rattle-vs-coax-analysis.md](2026-12-18-rattle-vs-coax-analysis.md) | Full architectural comparison (15-dimension matrix), deep dive into AnTT / MIR logic / verified O3 backend / threat-model scars, where Coax already leads, 7 prioritized adaptations mapped to `OpenAgentsInc/coax` issues `#18`–`#24`, and explicit anti-goals |

## TL;DR

Rattle and Coax start from the **same premise** — AI agents write most systems code, so the compiler must mechanically enforce correctness rather than relying on human line-by-line review — but make **opposite architectural bets**:

- **Rattle** bets on full deductive verification of a Rust-2024-scale surface language down to **x86-64 Linux ELF bytes** via a separate **Cartesian cubical proof assistant (`AnTT`)** (~12.48M lines across `.antt`, `.rt`, `.rs`, `.lean`, `.agda`; 2.19M lines of `.antt` proofs for 1.05M lines of compiler `.rt`).
- **Coax** (`coax0 0.53.0`) bets on **one small, unambiguous ML, GPU & verified-systems language** (~436k lines `.coax`) powering **Psionic** (`OpenAgentsInc/psionic` — our custom ML inference, training, and quantized GPU tensor framework written directly in Coax with zero Python or PyTorch) alongside `#authority`-checked sovereign/protocol/cryptography libraries, with zero external proof toolchains, always-on spatial/arithmetic checks, native C-compiled `#test` / bounded `#forall` / zero-survivor `#authority` mutation gates, transitive `#effects` & `#transaction` rollback, and native **C11 + Apple Metal 4 + NVIDIA CUDA + SPIR-V + WGSL + WebAssembly** code generation.

**Verdict:** Coax should **not** adopt a second proof-assistant language, Rust-scale trait/coercion complexity, x86-64 Linux lock-in, or an `--unproved` mode that strips spatial safety. Coax **should** adapt seven specific, high-ROI ideas and hard-won lessons from Rattle:

1. **Untrusted Heuristic / `#authority` Gatekeeper split + Twin-Decoder `#forall` idiom ([coax#18](https://github.com/OpenAgentsInc/coax/issues/18))** (from Rattle's verified `zlib` and `ray_tracer`).
2. **Machine-generated Trust & Axiom Manifest (`coax deps --trust` / `coax.trust.v1`, [coax#19](https://github.com/OpenAgentsInc/coax/issues/19))** (from `NAME.verdict.axioms` and `antt report`).
3. **Signature-vs-Body & Per-Symbol Read-Set Early-Cutoff Caching ([coax#20](https://github.com/OpenAgentsInc/coax/issues/20))** for `check-cache`, `coax test`, and `coax serve` — with AnTT's cache-soundness scars (atomic rename, binary build-ID binding, no mixed snapshots) baked in from day one.
4. **Single-language `#requires` / `#ensures` procedure contracts ([coax#21](https://github.com/OpenAgentsInc/coax/issues/21))** (reusing `#transaction` `old(...)` capture) + a **non-vacuity commit-path gate** on `#authority` procedures.
5. **Dual-body Reference-Twin Kernels (`#ref_of`, [coax#22](https://github.com/OpenAgentsInc/coax/issues/22))** pairing Psionic / `coax/lib/compute/` Metal 4, CUDA, and SIMD specialized kernels with scalar Coax reference bodies and automated boundary/$\varepsilon$-tolerance differential checks (from Rattle's `asm fn`).
6. **Target-lowered static stack & scratch bounds (`coax deps --stack` & `#stack_bound`, [coax#23](https://github.com/OpenAgentsInc/coax/issues/23))** — closing the vacuous stack-overflow loophole that Rattle's `IsCompiledFrom` theorem left open.
7. **Structured optimization/lowering fallback `--notes`, an adversarial compiler/spec red-team suite, and distilled agent workflow tables ([coax#24](https://github.com/OpenAgentsInc/coax/issues/24)).**
