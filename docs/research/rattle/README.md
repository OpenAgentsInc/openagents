# Rattle (`anthropics/rattle`) vs. Coax (`OpenAgentsInc/coax`)

Research audit and adaptation blueprint comparing Anthropic's **Rattle + AnTT + x86-model** research preview (`~/work/projects/repos/rattle`, commit `3237c1496`) against **Coax** (`OpenAgentsInc/coax`, `origin/main` commit `4a53909`, `coax0 0.53.0`).

| Document | Scope |
| --- | --- |
| [2026-12-18-rattle-vs-coax-analysis.md](2026-12-18-rattle-vs-coax-analysis.md) | Full architectural comparison (15-dimension matrix), deep dive into AnTT / MIR logic / verified O3 backend / threat-model scars, where Coax already leads, 7 prioritized adaptations mapped to Coax files and `ROADMAP.md` phases, and explicit anti-goals |

## TL;DR

Rattle and Coax start from the **same premise** — AI agents write most systems code, so the compiler must mechanically enforce correctness rather than relying on human line-by-line review — but make **opposite architectural bets**:

- **Rattle** bets on full deductive verification of a Rust-2024-scale surface language down to **x86-64 Linux ELF bytes** via a separate **Cartesian cubical proof assistant (`AnTT`)** (~12.48M lines across `.antt`, `.rt`, `.rs`, `.lean`, `.agda`; 2.19M lines of `.antt` proofs for 1.05M lines of compiler `.rt`).
- **Coax** (`coax0 0.53.0`) bets on **one small, unambiguous systems + GPU language** (~436k lines `.coax`) with zero external proof toolchains, always-on spatial/arithmetic checks, native C-compiled `#test` / bounded `#forall` / zero-survivor `#authority` mutation gates, transitive `#effects` & `#transaction` rollback, physical units/frames, and native **C11 + Apple Metal 4 + NVIDIA CUDA + SPIR-V + WGSL + WebAssembly** code generation.

**Verdict:** Coax should **not** adopt a second proof-assistant language, Rust-scale trait/coercion complexity, x86-64 Linux lock-in, or an `--unproved` mode that strips spatial safety. Coax **should** adapt seven specific, high-ROI ideas and hard-won lessons from Rattle:

1. **Untrusted Heuristic / `#authority` Gatekeeper split + Twin-Decoder `#forall` idiom** (from Rattle's verified `zlib` and `ray_tracer`).
2. **Machine-generated Trust & Axiom Manifest (`coax inspect --trust` / `NAME.trust.json`)** (from `NAME.verdict.axioms` and `antt report`).
3. **Signature-vs-Body & Per-Symbol Read-Set Early-Cutoff Caching** for `coax serve`, `native-checks`, and `native-mutants` — with AnTT's cache-soundness scars (atomic rename, binary build-ID binding, no mixed snapshots) baked in from day one.
4. **Single-language `#requires` / `#ensures` procedure contracts** (reusing `#transaction` `old(...)` capture) + a **non-vacuity commit-path gate** on `#authority` procedures.
5. **Dual-body Reference-Twin Kernels (`#ref_of`)** pairing Metal 4 / CUDA / SIMD specialized kernels with scalar Coax reference bodies and automated boundary/$\varepsilon$-tolerance differential checks (from Rattle's `asm fn`).
6. **Target-lowered static stack & scratch bounds (`#stack_bound` via `-fstack-usage` + `effects.cpp` call DAGs, R14)** — closing the vacuous stack-overflow loophole that Rattle's `IsCompiledFrom` theorem left open.
7. **Structured optimization/lowering fallback `--notes`**, an adversarial **compiler/spec red-team suite**, and distilled agent workflow tables in `.agents/skills/coax-pitfalls/SKILL.md`.
