# Rattle vs. Coax: Architectural Audit, Verification Tradeoffs, and What Coax Should Adapt

*Audited 2026-12-18 against `anthropics/rattle` commit `3237c1496` (local read-only reference clone at `~/work/projects/repos/rattle`) and `OpenAgentsInc/coax` `origin/main` commit `4a53909` (`coax0 0.53.0`).*

---

## 1. Executive Summary & Core Thesis

Anthropic's **Rattle** (`anthropics/rattle`) and OpenAgents' **Coax** (`OpenAgentsInc/coax`) were built for the exact same regime: **autonomous coding agents writing performance-critical systems code faster than humans can audit it line by line.** Both reject external C++/Python/SMT sprawling runtime dependencies in favor of self-hosted toolchains with mechanical verification gates.

From that shared starting point, the two projects made **opposite architectural bets**:

1. **Rattle's Bet — Full Deductive Refinement Across Two Languages Down to One Target (`x86-64 Linux`):**
   Keep almost all of Rust 2024's surface expressiveness (lifetimes, traits, `dyn`, closures, coroutines, `Pin`, `unsafe`, macros, inline AVX-512 assembly), lift MIR into an Iris/RustBelt/RefinedRust program logic hosted inside a brand-new **Cartesian cubical proof assistant (`AnTT`)**, and prove a CompCert-style backend theorem (`IsCompiledFrom`) down to an operational model of x86-64-v3 + Linux 6.18 (`x86-model`).
2. **Coax's Bet — One Unified ML, GPU & Verified-Systems Language Powering Psionic Across Metal 4, CUDA, CPU & Web:**
   Build a full custom ML inference, training, and GPU tensor framework (**Psionic**, `OpenAgentsInc/psionic` — zero Python, zero PyTorch) and verified systems/protocol stack in **one small, unambiguous language**: constrain the surface grammar so code has one obvious spelling and zero hidden control flow (no variable shadowing `E0303`, no implicit casts, no operator overloading, no `Deref` magic, always-on bounds/overflow/cast/tag traps in both debug and release), express executable checks (`#assert`, `#test`, bounded exhaustive `#forall`) and policy gates (`#authority` + zero-survivor `coax mutate`, `#effects`, `#transaction`, generational `Handle(T)`, physical units/frames, strict IEEE math) **in Coax itself**, compile checks and mutants natively via C11 in milliseconds, and emit **C11, Apple Metal / Metal 4 M5 TensorOps (`MPPTensorOpsMatMul2d`), NVIDIA CUDA PTX/MMA, SPIR-V, WebGPU WGSL, and WebAssembly** from the same checked tree. *(Note: earlier 3D world/Verse experiments have been retired and Bitcoin Core / crypto-rail tracks are postponed; Psionic ML/GPU compute and `#authority` sovereign/protocol systems are Coax's flagship workloads.)*

### Bottom-Line Verdict

**Do not turn Coax into Rattle, and do not bolt a separate dependent/cubical proof assistant onto Coax.** Rattle proves that LLM-assisted deductive verification *can* verify an Embree-class multi-threaded SIMD ray tracer and a `libdeflate`-beating AVX-512 `zlib` — an impressive milestone in mechanized verification. However, Rattle's own remarkably candid threat model (`rattle/docs/THREAT_MODEL_DETAILS.md`) and AnTT soundness log (`antt/docs/overview.md`) expose the steep price of its architecture:

- **A ~2.1:1 proof-to-code tax** in the compiler (`2.19M` lines of `.antt` for `1.05M` lines of `.rt`) plus 4–6 hour bootstraps.
- **An unverified, Rust-complex frontend** with dozens of silent method-resolution miscompilations and **>80 documented "Contracts that mislead" footguns** caused by the semantic impedance mismatch between `.rt` code and `.antt` specifications.
- **A 502k-LOC proof-assistant TCB (`AnTT`)** whose kernels and elaborator are days old and logged **591 historical "wrong yeses"** (including 31 false statements checked, **21 of them caused by proof-cache invalidation/race bugs**).
- **Hard lock-in to x86-64 Linux userspace** (zero macOS/ARM64/iOS, zero Metal/CUDA/WGSL/Wasm, zero FFI theorem composition) and a **vacuous stack/heap exhaustion loophole** where an executable that immediately stack-overflows satisfies every `#[total]` and `ensures` theorem.

At the same time, **Rattle contains seven genuinely high-leverage ideas — and hard-won engineering scars — that fit Coax's single-language, zero-external-prover architecture cleanly** and will make `coax0` measurably stronger across `ROADMAP.md` phases `R0`, `R1`, `R3`, `R9`, `R11`, `R14`, `R21`, `R25`, and `R27`.

---

## 2. Scale & Repository Anatomy

### 2.1 Audited Codebase Metrics

| Metric | Anthropic `rattle` (`3237c1496`) | OpenAgents `coax` (`4a53909`, `coax0 0.53.0`) |
| --- | --- | --- |
| **Total tracked files** | **59,151** | **4,205** |
| **Primary implementation LOC** | `1,394,465` lines `.rt` (8,002 files) | `436,329` lines `.coax` (1,950 files) |
| **Proof / separate spec LOC** | `9,691,398` lines `.antt` (41,131 files)<br/>`107,788` lines `.lean` (689 files)<br/>`8,533` lines `.agda` (166 files) | `0` separate proof-assistant files (checks, `#forall`, and `#authority` live inline in `.coax`) |
| **Host / bootstrap toolchain LOC** | `1,277,528` lines `.rs` (2,057 files, `antt/`) | `34,782` lines `.cpp` (`coax/src/`, 23 files)<br/>`27,429` lines `.c` (`coax/bootstrap/`, 10 seeds) |
| **Compiler implementation vs. proof** | `1,048,782` LOC `.rt` + `2,191,031` LOC `.antt` | ~`40k` LOC `.coax` (`coax/lib/compiler/`) + `34.8k` LOC `.cpp` |
| **Standard / domain libraries** | `206,328` LOC `.rt` (`core`, `alloc`, `std`, Mimalloc port) + `435,390` LOC `.antt` | `357,026` LOC `.coax` (`compute` Metal 4 TensorOps & CUDA PTX/MMA for Psionic, `nn`, `gpu`, `bittorrent` BEP-52 model swarm, `crypto` incl. PQ HQC/ML-KEM/Sphinx, `nostr` incl. `sov/` `#authority`, `p2p`, `mcp`, `net`) |
| **Mathlib / external ports** | `5,909,038` LOC `.antt` (~230k Lean Mathlib theorems + GRH translation) | Standard cryptographic & protocol conformance vectors (`NIST/ACVP`, `Ed25519`, `NIPs`, `Tor`) |
| **Clean bootstrap wall time** | **4–6 hours** (12 cores, 32 GiB RAM, x86-64 Linux + Rust 1.99 nightly + Bazelisk) | **Seconds** from SHA-256-verified release cache (`./build.sh`), or **<1–2 min** from C11/C++20 bootstrap seeds on macOS/Linux |
| **License & status** | Apache-2.0; unmaintained research preview | Apache-2.0; active production compiler powering **Psionic** (custom ML framework), BEP-52 Swarm, and `#authority` systems/protocols |

### 2.2 Verification & Compilation Pipelines

```mermaid
flowchart TB
  subgraph Rattle["Rattle Pipeline (x86-64 Linux ELF Only)"]
    direction LR
    RS[".rt / .rs Source\n+ Inline AnTT Clauses"] -->|"Trusted Frontend\n(Unverified, Rust-scale)"| MIR["Rattle MIR\n+ Polonius Borrow Facts"]
    MIR -->|"Untrusted Derivation\n+ Proof Generator"| GOALS["Generated AnTT Modules\n(goals / needs / given)"]
    SPECS["specs/*.antt\n+ proofs/*.antt\n(Hand/Agent Lemmas)"] --> ANTT["AnTT Elaborator + Kernel\n(502k LOC Rust, Cubical TT)"]
    GOALS --> ANTT
    MIR -->|"Verified Quick / O3 Passes\n(IsCompiledFrom)"| X86["x86-64 Linux ELF\n(Refines x86-model)"]
    X86 -.->|"Proof of backend"| ANTT
  end

  subgraph Coax["Coax Pipeline (Multi-Target CPU + GPU + Web)"]
    direction LR
    CS[".coax Source\n(#test, #forall, #authority,\n#effects, #transaction, units)"] -->|"Checked Lexer/Parser/Checker\n(coax/lib/compiler/*.coax)"| IR["Typed Graph + Borrow Summary\n+ Transitive Effects + Layout"]
    IR -->|"emit_check_binary_c\n+ Evaluator Oracle"| NCHK["Native Checks & Mutants\n(Zero-Survivor #authority Gate)"]
    IR -->|"Target Codegen"| OUT["C11 (macOS/Linux/iOS)\nMetal / Metal 4 TensorOps\nCUDA PTX/MMA · SPIR-V\nWebGPU WGSL · WebAssembly"]
  end
```

---

## 3. Head-to-Head Technical Comparison (15 Dimensions)

| Dimension | Rattle (`anthropics/rattle`) | Coax (`coax0 0.53.0`) | Advantage / Assessment |
| --- | --- | --- | --- |
| **1. Surface Language Design** | Near-full Rust 2024 clone (`trait`, `dyn`, HRTBs, lifetimes, closures, `async`, `Pin`, declarative macros, `unsafe`, `.rs` dialect). | Constrained Jai-inspired systems & GPU compute language: one declaration form, no shadowing (`E0303`), no implicit casts, no operator overloading, no exceptions, exhaustive `switch`. | **Coax** for agent authoring & frontend auditability; **Rattle** for porting existing Rust crates directly. |
| **2. Specification Language** | **Two languages**: `.rt` implementation + `.antt` (predicative Cartesian cubical TT with Unicode mixfix `◌+◌`, explicit universe levels `{𝓁}`, unary vs native `ℕ`). Requires `twin` mirrors of Rattle functions. | **One language**: `#assert`, `#test`, `#forall`, and reference oracles are ordinary `.coax` procedures evaluated at compile time or compiled to native check binaries. | **Coax** on ergonomics, velocity, and zero cross-language semantic drift; **Rattle** on mathematical expressiveness (real numbers $\mathbb{R}$, infinite sets, higher inductive types). |
| **3. Verification Strength** | **Unbounded deductive proof** over MIR: proves functional equivalence, race-freedom, lock-order deadlock-freedom, and termination (`#[total]`) for all inputs & thread schedules. | **Bounded exhaustive checking (`#forall`) + 100% syntactic mutation kill (`#authority` + `coax mutate`)** + differential C/ASan/UBSan & reference-vector oracles. | **Rattle** on unbounded universal guarantees; **Coax** on cost-per-line (~50x cheaper) and immunity to vacuous specs when paired with mutation testing. |
| **4. Spatial & Arithmetic Safety** | Proof obligation in `.rt` (zero runtime check in proved builds!). **Danger:** `rattle build --unproved` strips checks so *even safe code can corrupt memory*. | **Always-on runtime & compile-time traps** (`E0410` bounds, checked casts, tag checks, checked arithmetic unless explicit `--arithmetic wrapping`) in **every** debug and release build. | **Coax** for defense-in-depth and safe fast iteration; **Rattle** only when 100% proved (elides bounds checks in hot loops). |
| **5. Temporal Memory Safety & Ownership** | Full Rust borrow checker (Polonius) + Iris/RustBelt separation logic (`requires*` / ghost ownership) verifying even raw-pointer `unsafe` blocks and Mimalloc. | No raw pointers yet; generational `Handle(T)` / `Store(T)` (retires exhausted slots without wrapping), `borrow-summary.coax` (`E0383` local/retained borrow escape), scoped `#lease` host/GPU buffer regions & `#unsafe` roadmap (`memory-safety.md`, `R3`). | **Rattle** is ahead on verified raw-pointer/allocator interiors; **Coax** avoids most temporal bugs by excluding raw pointers and using generational handles. |
| **6. Effects, Determinism & Rollback** | Ad-hoc mechanisms (`limited_to`, `specs/Allows.antt`, `always io` syscall trace predicates, `#[total]`, `panics_only_if`). Listed in Rattle's own README as an open unification problem. | Unified `#effects(computes, reads, writes, traps, io, foreign, unsafe, clock)` enforced transitively with shortest-witness call paths + `coax.effects.v1` + `#transaction` automatic write-log rollback on `err`/`none`. | **Coax** — cleaner, already unified in `0.52`/`0.53`, and includes transactional state rollback. |
| **7. Target Platforms & GPU Compute** | **x86-64 Linux userspace only** (no glibc, no macOS, no ARM64, no Windows, no WASM, no GPU shaders). | **C11** (macOS ARM64, Linux x86-64/ARM64, iOS), **Apple Metal / Metal 4 M5 `MPPTensorOpsMatMul2d`**, **NVIDIA CUDA PTX/MMA**, **SPIR-V**, **WebGPU WGSL**, **WebAssembly**. | **Decisively Coax** — Rattle cannot target Apple Silicon, GPUs, browsers, or mobile. |
| **8. Low-Level SIMD / Kernel Verification** | `asm fn` (`rattle/logic/assembly/`): inline x86-64 / AVX2 / AVX-512 machine code paired with a Rattle reference body, both proved equal against `x86-model`. | First-class typed GPU/SIMD compute intrinsics (`coax/lib/compute/{mma,apple}.coax`, quantized `i8xi4`/`q4k_bf16` tiles, barriers, `__restrict__`) tested via CPU `#test` references and hardware parity suites. | **Rattle** for formal x86 ISA equivalence; **Coax** for portable multi-vendor GPU tensor codegen. (**Adaptable!** See §6 P5.) |
| **9. Resource, Stack & OOM Guarantees** | **Major theorem hole:** `IsCompiledFrom` permits stack overflow at *any* call and OOM on allocation; O3/dev specialization inflates stack frames 3x–10x+. | Explicit evaluator step/memory budgets (`budget.coax`, `#steps`), fixed-capacity pools/leases in host transports (`INVARIANTS.md`), and `R14` roadmap for static loop & target stack bounds. | **Coax** philosophically, and can close Rattle's exact stack hole cleanly via `-fstack-usage` + `effects.cpp` (§6 P6). |
| **10. Incremental Build & Proof Speed** | AnTT checks ~230k Mathlib theorems in ~6m cold / <1s warm via opaque-by-default unfolding + per-symbol read-set cutoff (`packaging.md`). Rattle crate edits still reprove the whole crate (~1k LOC split rule). | `coax serve` resident compiler (`serve.cpp`), `native-checks` (78.8s evaluator → <1s native C), `native-mutants` (90m → <2s native pre-filter + chunked evaluator confirmation). | Complementary strengths — **Coax** should adopt AnTT's per-declaration read-set cutoff (§6 P3). |
| **11. Compiler Bootstrap & Provenance** | 5-stage bootstrap (`Cargo` → `AnTT` → AnTT-hosted reference compiler → 3 self-host stages ending in byte-identical Stage 4/5 O3). Final `rattle` binary is *unverified* (statically links Rust `antt` + `musl`). | Published SHA-256 + `source-fingerprint` checked binary (`provenance.sh verify`) + portable C11/C++20 seed refresh (`coax/bootstrap/`), zero surviving mutants on `#authority` compiler kernels (`lexer`, `parser`, `checker`, `borrow-summary`). | **Coax** on build ergonomics and cross-platform reproducibility; **Rattle** on stage-4/5 byte-for-byte self-hosted O3 fixed point. |
| **12. Trusted Computing Base (TCB)** | Trusts: Rust `rustc` + `antt` (`502k` LOC, un-audited kernel/elaborator/cache), entire Rattle frontend (`source → MIR`), theorem/spec statements, `x86-model`, Bazel rules/caches. | Trusts: `coax0` frontend/C emitter (`~35k` C++ + checked `.coax` kernels), host C11/GPU compilers (`clang`, `metal`, `nvcc`), and explicit `#foreign` shims. Honest non-proof framing (`books/coax/ch23-verification-boundaries.md`). | **Coax** has a much smaller, clearer surface-to-IR TCB; **Rattle** eliminates the C/LLVM backend from its TCB for pure x86-64 Linux binaries. |
| **13. FFI / Native Boundary** | `extern` contracts become unverified axioms that void *all* guarantees if wrong, **but** Rattle prints every assumed FFI contract into `NAME.verdict.axioms`. | `#foreign` restricted to scalar/borrowed-nonretained ABI (`emit_c.cpp`) + mandatory `#effects(foreign, ...)` bounds + `#boundary` module isolation (`memory-safety.md`). | Coax's ABI restriction is safer by default; Rattle's `.verdict.axioms` manifest is cleaner for audits (§6 P2). |
| **14. Physical World, Math & Units** | Dedekind reals $\mathbb{R}$, Lebesgue/hemisphere integrals, and IEEE 754 `Near` error lemmas in AnTT (`ray_tracer`), but zero built-in dimensional analysis in `.rt`. | Built-in physical units & dimensional algebra (`unit-algebra.coax`, `QUANTITIES.md`), spatial coordinate frames (`SPATIAL.md`), typed clocks (`clock.coax`), and deterministic IEEE `strict-math.coax`. | **Coax** for robotics, simulation, games, and deterministic cross-host replay; **Rattle** for continuous real-analysis convergence proofs. |
| **15. Agent Diagnostics & Tooling** | Stable goal naming (`f-GOAL`), copy-pasteable open-goal stubs in `.dev` runs, O3 `--notes` for missed optimizations, and compact `SKILL.md` playbooks. | Stable `E0xxx` error codes with `fix:` lines, `--json` diagnostics, `coax explain CODE`, `coax vocab`, `coax query`, `coax serve`, and `books/coax/ch22-agents.md`. | **Coax** leads on CLI/JSON diagnostics; **Rattle**'s `--notes` and `large.md` proof-shaping workflow are worth adopting (§6 P1, P7). |

---

## 4. Deep Dive: How Rattle Works (and Where Its Scars Are)

Understanding *why* specific parts of Rattle succeeded or bled in practice prevents us from Cargo-culting surface syntax while letting us extract the real mechanisms.

### 4.1 AnTT: Agent-Oriented Cubical Type Theory & Cache Scars

AnTT (`antt/`) is not Lean or Coq. Anthropic built a custom Rust proof assistant implementing **predicative Cartesian cubical type theory** (`cooltt`-style cofibrations/extension types + Cavallo-Harper indexed higher inductive types) with four deliberate choices aimed at LLM agents (`antt/README.md`, `antt/docs/overview.md`):

1. **Proofs are terms, never mutable tactic scripts:** `omega`, `grind`, `grind_qf`, `simp (a, b)`, `rw`, and `cc` are bidirectional type-checking/synthesis terms rather than stateful Lean `by ...` monadic scripts. There is no hidden goal-state mutation across semicolons.
2. **Opaque-by-default definitions ("Definitions are shut"):** Unlike Lean or Agda, a definition `f` does *not* unfold during conversion/normalization—even later in the *same file*—unless the theorem explicitly declares `unfolding f` under its signature (or `f` is marked `abbrev`). Outside its module, `f` cannot be unfolded unless marked `unfoldable pub`.
   - *Why it matters:* Unintended unfolding is the #1 cause of exponential normalizer blowups and brittle proof caches in proof assistants. Keeping definitions shut makes equality checks cheap syntactic head comparisons and isolates downstream modules from body edits.
3. **Fine-grained Read-Set Early-Cutoff Caching (`antt/docs/packaging.md` Formats 19–65):**
   - Each compiled `.antt` artifact records exact **per-spelling `named` reads** (which symbols an importer actually looked up in an imported module's export table) plus separate kernel interface vs. body hashes.
   - Warm runs validate kept artifacts **"judged apart"** (`Format 26`) using only the digest-sealed file head and owner show-lists without loading unopened modules into memory (`0.49s–0.77s` across 851 modules at `77–125 MB` peak RAM).
4. **Where AnTT Bled (`antt/docs/overview.md` §How it has been attacked):**
   - Anthropic ran relentless automated AI red-teaming against AnTT (planting 7,081 faults in the main kernel, 1,553 in the old kernel, and 112 in the elaborator, plus running 270k mutated texts nightly).
   - Since August 31, 2026, they logged **591 "wrong yeses"** on trunk, including **31 checked proofs of false statements (`⊥`)**:
     - `4` in the new fast kernel (including 32-bit counter wrapping under multi-GiB inputs and premature speed optimizations);
     - `5` in the elaborator (operator fixity/scope misreads, mount shadowing, context-dependent implicit filling inside axioms);
     - **`21` in the incremental cache** (in-place file overwrite races before switching to atomic `rename`, mixing cached parts from two source snapshots, stale interface files, and host binary relinks reusing stale cache artifacts before linker `Build ID` stamping was enforced).

> **Lesson for Coax:** Caching verification verdicts gives 20x–100x speedups, **but the cache becomes the #1 soundness attack surface.** Every cached check/mutant verdict in Coax must be keyed by the compiler binary's SHA-256 / `source-fingerprint`, written exclusively via atomic temp-file + `rename(2)`, and bound to a single source snapshot Merkle root.

### 4.2 MIR Program Logic & Ownership/Value Separation

Rattle's best prover idea lives in `rattle/compiler/proving/derivation/`:

- **Borrow checker handles ownership; humans/agents only prove values:** For safe references (`&T` and `&mut T`), Rattle lifts Polonius borrow-checker facts directly into Iris/RustBelt separation-logic derivations automatically. Mutable borrows use RefinedRust/RustHornBelt-style **prophecy values** (`x.old` on entry, `x.new` when the borrow ends), so returning `&mut u8` from `last_mut(&mut List)` requires **zero separation logic** from the user — just pure functional equations over `List` (`ensures { list.new ≡ specs.set_last list.old result.new }`).
- Separation logic (`requires*` / `ensures*` / `Invariants.antt` `Owns`) only surfaces when verifying `unsafe` raw-pointer code by hand (`rattle/docs/BY_HAND.md`).

### 4.3 Why Rattle's Frontend & Two-Language Boundary Became Its Weakest Link

Because Rattle tried to accept full Rust 2024 syntax while writing specifications in AnTT, **two severe chasms opened**:

1. **Unverified Frontend Miscompilations (`THREAT_MODEL.md` §Known bugs in the front end, `tests/dialect/README.md`):**
   - Rattle's proofs apply to **MIR**, not `.rt` source. Because Rust's trait resolution, `Deref` coercions, associated-type bounds, and drop order are intricate, Rattle's frontend silently picks different trait methods or drop orders than `rustc` in ~45 documented cases — and *still stamps the binary "verified"* because it proved the wrong MIR!
2. **>80 "Contracts That Mislead" (`THREAT_MODEL_DETAILS.md` lines 110–202):**
   - In AnTT clauses embedded inside `.rt` files:
     - `Some LIMIT`, `Some 1u8`, `Some -1`, `Some Color::Red` (on `Option<&Color>`), and `x∷[]` (missing spaces around `∷`) **silently bind fresh pattern variables** and match *any* `Some` or *any* list with zero warning!
     - A struct `S { a: u8 }` has `u8` values $\ge 256$ in universal quantifiers `(s : types.S) → ...` unless range facts are manually conjoined, making premises silently `⊥` and the whole `ensures` vacuously true!
     - Equality `result ≡ a` on `Cell`, `RefCell`, `Mutex`, `RwLock`, `OnceLock`, `Atomic*`, `MaybeUninit` (`None`), or `Waker` **ignores the interior value completely**, so returning an arbitrary `Cell` proves `result ≡ a`!
     - `--` after a tab (`\t--`) does *not* start an AnTT comment, allowing crafted source to hide `main` visually while verifying a decoy.

> **Why Coax is structurally immune to almost all of these:** Coax forbids variable shadowing (`E0303`), requires explicit `.Variant(binding)` syntax in `switch`, uses fixed-width checked types everywhere (never converting `u8` to unbounded $\mathbb{N}$), and writes checks in **the exact same Coax language and type checker** as the implementation!

### 4.4 What Rattle Got Right in `zlib` and `ray_tracer`

Rattle's two flagship demos (`rattle/examples/zlib/` and `rattle/examples/ray_tracer/`) showcase three verification design patterns of lasting value:

1. **The Heuristic / Gatekeeper Split (`zlib/deflate/src/planned.rt` + `zlib/blocks/src/lib.rt`):**
   - LZ77 backward-DP match pricing (`plan`) and BVH Surface Area Heuristic splitting (`ray_tracer/fast/src/cuts.rt`) have **no functional `ensures` contract at all**.
   - Instead, `zlib`'s match planner emits tokens exclusively through `Blocks::repeat(distance, len)`, whose `requires` demands `IsMatch` — discharged at the call site by a cheap runtime `checked(...)` comparison against the input buffer, falling back to `blocks.literal(data[at])`. A bug in the heuristic can degrade compression ratio by 2%, **never** corrupt the output stream.
2. **Dual-Body Verified Assembly (`asm fn` in `zlib` and `ray_tracer`):**
   - Six AVX-512 kernels in `zlib` (e.g., `hash_pass` using `vpermb`/`vpmullq`) and the wide BVH traversal kernels in `ray_tracer` are written as `asm fn` declarations containing *both* the machine-code block and a 6-line scalar Rattle loop. Both are checked against the same specification; unproved/portable builds execute the scalar reference body.
3. **$\varepsilon$-Tolerant Non-Deterministic Specification (`ray_tracer/optics/specs/Solids.antt`):**
   - Rather than trying to prove IEEE-754 `f32` ray-sphere/box intersections bit-identical to `f64` or $\mathbb{R}$, the spec models shapes with an $\varepsilon$-thick boundary zone (`Passes` outside `grown shape 0`, `Touches` inside `grown shape ε`, with $\varepsilon = 3 \cdot 10^{-5}$). Graze rays may legally either hit or miss regardless of FMA/SIMD rounding direction, decoupling fast 8-wide AVX2/AVX-512 float math from exact real-number proofs—and surfacing 64 real z-fighting bugs in their own demo scenes!

---

## 5. Where Coax Already Leads (What We Must Preserve)

Before listing adaptations, we should be explicit about where `coax0 0.53.0` is **already ahead of Rattle** for OpenAgents' real workloads:

1. **Proven at Production ML Framework Scale via Psionic (Zero Python / Zero PyTorch):**
   OpenAgents built its entire custom ML framework **Psionic** (`OpenAgentsInc/psionic` — quantized `int8_t × int4b_format` / `uint4b_format` / `Q4_K` / `Q6_K` / `Q8_0` GEMM & GEMV, Apple Silicon M5 Metal 4 `MPPTensorOpsMatMul2d` Neural Accelerator kernels hitting 77–121 TOPS and 543–611 GB/s, NVIDIA Confidential H100 CUDA PTX/MMA kernels, MoE/GDN/QSA attention, CSM voice kernels, and BEP-52 model distribution) directly in Coax. Coax compiles those GPU/CPU compute kernels and `#authority` policy modules from **one language** (`OpenAgentsInc/coax` Invariant 1) with zero Rust nightly, Bazel, Lean, or 9.7M-line `.antt` proof shadow tree.
2. **True Heterogeneous Compute Sovereignty (CPU + Apple Metal 4 + CUDA + WebGPU + Wasm):**
   Coax compiles verified/checked modules directly to C11, Apple Metal 4 (`coax/lib/compute/apple.coax`), NVIDIA CUDA PTX/MMA (`coax/lib/compute/mma.coax`), SPIR-V (`spirv.coax`), WGSL (`wgsl.coax`), and Browser/Wasm (`coax/web/`). Rattle is strictly x86-64 Linux CPU userspace and cannot target GPUs or Apple Silicon at all.
3. **Always-On Spatial & Arithmetic Safety Without an `--unproved` Cliff:**
   In Coax, bounds checks (`E0410`), checked casts, union tag checks, and checked arithmetic (unless `--arithmetic wrapping`) never compile out, and `native-checks` (`coax/docs/native-checks.md`) + `native-mutants` (`coax/docs/native-mutants.md`) run checks in milliseconds via `-O0` C11 binaries. Developers and agents never trade away memory safety for iteration speed.
4. **Mutation-Tested Non-Vacuity (`#authority` + `coax mutate --changed`):**
   Deductive proofs pass whenever a specification has a subtle tautology or weak postcondition (Rattle's #1 threat-model warning). Coax's `#authority` mutation gate actively mutates every operator, branch, constant, and return in changed procedures and **refuses the build unless existing checks kill every mutant** (or carry a reviewed `// mutant: equivalent` rationale).
5. **Physical Units, Frames, Clocks & Transactional Rollback Built Into the Type Checker:**
   `unit-algebra.coax`, `SPATIAL.md`, `clock.coax`, `strict-math.coax`, and `#transaction` give Coax first-class domain guarantees for robotics, physics, media, and financial/custody state machines (`coax/lib/nostr/sov/{custody,lifecycle,treasury}.coax`) that Rattle cannot express natively.

---

## 6. What Coax Should Learn & Adapt from Rattle (Prioritized Roadmap)

Each item below extracts a concrete mechanism from Rattle, adapts it to **Coax's single-language, zero-external-prover rules**, and names the exact files in `OpenAgentsInc/coax` and roadmap phases (`coax/ROADMAP.md`) it builds on.

### P1. Codify the "Untrusted Heuristic / `#authority` Gatekeeper" Split & Twin-Decoder Idiom
- **Inspired by:** `rattle/examples/zlib/` (`planned.rt` vs. `blocks/src/lib.rt`, `format/src/zlib.rt` round-trip) and `skills/rattle/references/large.md` Rules 3–4.
- **Problem in Coax today:** When authors put `#authority;` on a whole compression, routing, scheduling, or quantization-search module, `coax mutate` mutates heuristic scoring weights (e.g., cost-table constants or beam thresholds). Because heuristic tweaks still produce *valid* (slightly larger or slower) outputs, dozens of mutants survive, forcing authors either to write brittle heuristic-pinning tests or to omit `#authority;` on the module altogether.
- **What to adapt in Coax:**
  1. **Architectural split (`books/coax/ch23-verification-boundaries.md`, `ch37-provenance-and-rule-modules.md`):** Keep search/pricing/scheduling/partitioning heuristics in non-`#authority` modules (`#effects(reads, writes, traps)`), and funnel every state transition or output token through a compact `#authority;` **Gatekeeper / Certificate Emitter** module (e.g., `emit_match`, `admit_schedule`, `apply_delta`) that validates invariants against source state and falls back safely on invalid hints.
  2. **Compact Reference-Decoder ("Twin") Differential Pattern:** For every binary/wire codec in `coax/lib/{bittorrent,nostr,proto,p2p,encoding,x402}/`, pair optimized encoders/decoders against a minimal (~100–250 line) `#authority;` reference decoder using bounded `#forall` round-trip and malformed-prefix checks:
     ```jai
     // In codec_authority.coax (#authority;)
     emit_backref :: (src: []u8, pos: int, dist: int, length: int, out: []Token) -> bool #effects(reads, writes, traps) {
       if dist <= 0 || dist > pos || length < 3 || pos + length > src.count { return false; }
       for k: 0..<length {
         if src[pos + k] != src[pos - dist + k] { return false; }
       }
       // Validated against actual input; heuristic caller cannot corrupt stream
       out[0] = Token{ kind = .Backref, dist = dist, length = length };
       return true;
     }
     ```
- **Cost / Phase:** Immediate documentation + library idiom (`R0` / ongoing `#authority` hygiene). Zero compiler changes required.

---

### P2. Machine-Generated Trust & Axiom Manifest (`coax deps --trust` / `coax.trust.v1`)
- **Inspired by:** Rattle's `NAME.verdict.axioms` (`rattle/docs/THREAT_MODEL.md` §With foreign code) and `antt report` (`antt/docs/overview.md`).
- **Build on in Coax:** `coax/src/effects.cpp`, `coax/lib/compiler/effect-contract.coax`, `coax/lib/compiler/provenance.coax`, `coax/memory-safety.md` (`#boundary`, `#unsafe "reason"`).
- **Problem in Coax today:** Coax has ~1,100 `#foreign` declarations across ~184 files, `--arithmetic wrapping` opt-outs, and `// mutant: equivalent` annotations. While `coax deps --effects` (`coax.effects.v1`) inventories effect bits per procedure, reviewers of critical roots (such as Psionic confidential serving hosts, BEP-52 swarm admission, or sovereign `#authority` modules in `coax/lib/nostr/sov/`) lack a **single deterministic trust receipt** listing every unverified assumption reachable from `main` or `#export_c`.
- **What to build ([OpenAgentsInc/coax#19](https://github.com/OpenAgentsInc/coax/issues/19)):**
  Add `coax deps ROOT.coax --trust [--proc NAME]` emitting a canonical, sorted `coax.trust.v1` JSON manifest of the transitive call closure:
  - Every reachable `#foreign` signature, physical file/line, and declared `#effects(...)`;
  - Every reachable `#unsafe "reason"` block (once A1 lands from `memory-safety.md`);
  - Every loaded unit compiled under `--arithmetic wrapping` or non-default profile;
  - Every `// mutant: equivalent` site and its stated reason inside reachable `#authority` units;
  - Source SHA-256 Merkle root + `coax0` `source-fingerprint`.
- **Why it wins:** Turns TCB review on PRs/commits into a 10-line deterministic diff — directly matching Rattle's best audit artifact without any external prover.
- **Roadmap fit:** `R0` / `R3` / `R11`.

---

### P3. Signature-vs-Body & Per-Symbol Read-Set Early-Cutoff Caching (with AnTT's Cache-Soundness Guards)
- **Inspired by:** `antt/docs/packaging.md` (`Formats 19, 24–26, 32, 35, 45, 63`) **and** AnTT's 21 cache-soundness postmortems (`antt/docs/overview.md` line 79).
- **Build on in Coax:** `coax/src/serve.cpp`, `coax/src/native_run.cpp`, `coax/src/native_mutants.cpp`, `coax/lib/compiler/query-projection-cache.coax`, `coax/lib/compiler/mutation-schedule.coax`.
- **What to build:**
  1. **Separate `interface_hash` vs. `body_hash` per Coax declaration:**
     - `interface_hash(P)` covers signature, parameter/return layout (`CK_Access`), `#effects` bound, and compile-time constants in the signature.
     - `body_hash(P)` covers `P`'s lowered AST/IR plus the transitive `body_hash` Merkle root of procedures `P` calls (or evaluates via `#run`).
  2. **Per-symbol `named` Read-Set Cutoff in `coax serve` (`R27`):**
     - Record which specific declarations a `#load` / `#module` unit resolved during type-checking (`CK_run`). Editing or adding an unreferenced procedure in a shared library module invalidates **zero** downstream typechecks when `interface_hash` of referenced symbols is unchanged.
  3. **Transitive Call-Closure Cutoff for `native-checks` and `coax mutate`:**
     - `emit_check_binary_c` already computes each `#test`/`#forall`'s exact procedure call closure! Cache passing check verdicts and `--killers` entries keyed by `(compiler_source_fingerprint, check_flags, closure_body_merkle_root)`. In a 50-file `#load` tree, editing one leaf procedure re-runs **only** the checks whose call closure reaches that procedure.
  4. **Mandatory Cache-Safety Invariants (Learned from AnTT's 21 Soundness Failures):**
     - **Key includes producer identity:** `coax0` `source-fingerprint` + binary SHA-256 + `$COAX_CC` version/flags + arithmetic/profile flags.
     - **Atomic publication only:** Write all cache/killer/receipt files to `path.tmp.<pid>.<nonce>` and `rename(2)` — *never* overwrite in place.
     - **Single-snapshot rule:** Reject cache hits if any loaded source's SHA-256 mismatches the run's in-memory snapshot; `coax test --no-cache` (and strict release `COAX_MUTATION_FULL=1`) bypasses cached verdicts cleanly.
- **Roadmap fit:** `R1` expansion / `R27` (`books/coax/ch46-resident-compilation.md`).

---

### P4. Single-Language Procedure Contracts (`#requires` / `#ensures`) + `#authority` Non-Vacuity Gate
- **Inspired by:** Rattle's signature-level `requires` / `ensures` + `.old`/`.new` borrow state (`rattle/README.md`, `derivation/README.md`), redesigned to eliminate Rattle's two-language "Contracts that mislead" bugs.
- **Build on in Coax:** `coax/checked-state.md` (`#effects`, `#transaction` before-image capture in `transaction-runtime.coax`), `coax/src/emit_c.cpp`, `coax/src/verify.cpp`.
- **What to build:**
  1. **Coax-native `#requires(expr)` and `#ensures(expr)` clauses on procedures:**
     ```jai
     transfer :: (acct: []Account, amount: s64) -> Result(void, Err)
       #effects(reads, writes, traps)
       #requires(acct.count == 2 && amount >= 0)
       #ensures(is_err(result) || acct[0].bal + acct[1].bal == old(acct[0].bal + acct[1].bal))
     {
       if acct[0].bal < amount { return err(.Insufficient); }
       acct[0].bal -= amount;
       acct[1].bal += amount;
       return ok();
     }
     ```
     - Written in **ordinary pure Coax boolean expressions** (`#effects(computes, reads)` — no I/O, no mutation, no foreign calls, no shadowing).
     - `old(expr)` evaluates `expr` on procedure entry using the exact value-snapshot machinery Coax already built for `#transaction` (`coax/lib/compiler/transaction-runtime.coax`), and `result` names the return value!
     - **Always-on semantics:** Compiles to entry/exit trap assertions in C11, the compile-time evaluator, `native-checks`, and `native-mutants` — so contracts are checked on every live run, every `#forall` case, and every mutant!
  2. **Commit-Path Non-Vacuity Gate on `#authority` Procedures:**
     - Rattle's threat model warns that a procedure that always traps, aborts, or returns `Err` vacuously satisfies conditional postconditions.
     - Extend `emit_check_binary_c`'s existing procedure-entry coverage array (`coax/docs/native-checks.md`) with a **second bit per procedure**: `completed_commit_path` (returned normally, and if return type is `Result(T, E)` or `T?`, returned `ok` / `some` at least once across the suite). `#authority` refuses any procedure whose checks only ever hit error/trap paths (unless explicitly marked `#trap_only`).
- **Roadmap fit:** `R3` / `R11`.

---

### P5. Dual-Body Reference-Twin Kernels (`#ref_of` + Differential GPU/SIMD Harness)
- **Inspired by:** Rattle's `asm fn` dual-body architecture (`rattle/logic/assembly/README.md`) and `ray_tracer`'s IEEE `Near` $\varepsilon$-tolerance discipline (`rattle/examples/ray_tracer/README.md`).
- **Build on in Coax:** `coax/docs/gpu-compute-codegen-primitives.md`, `coax/lib/compute/{apple,mma}.coax`, `coax/strict-math.coax`, `coax/verification-differential.md`.
- **Problem in Coax today:** Coax's fastest kernels — e.g., Apple Metal 4 M5 `MPPTensorOpsMatMul2d` `i8xi4` / `i8xi8` / `q4k_bf16` cooperative tiles with fast tail-tile paths (`commits 6a57e8b, 81f4ad1, 35793d0, 17b4e71`) and CUDA PTX MMA kernels — have subtle boundary conditions (`M, N, K` non-multiples of `SUB_M`/`GK`, `T=1` stride-0 broadcast, subnormals, `-0.0`, NaN propagation). Today, pairing a specialized GPU/SIMD kernel with its scalar CPU reference requires boilerplate test harnesses per kernel.
- **What to build:**
  Allow a target-specialized compute kernel to bind directly to a pure scalar Coax reference procedure with identical logical parameters and an explicit equivalence contract (`exact` for integers/quantized bit-ops, or `abs_tol` / `ulp_tol` for relaxed `bf16`/`f16`/`f32` reductions):
  ```jai
  matmul_i8xi4_m5 :: (a: []i8, b_packed: []u8, scales: []f16, out: &[]f32, m: int, n: int, k: int)
    #ref_of(matmul_i8xi4_scalar_ref, ulp = 2, abs_tol = 1e-4)
  {
    // Metal 4 MPPTensorOpsMatMul2d + SRAM tail-tile fast path
  }
  ```
  - In the Coax compile-time evaluator (`#run`) or on hosts without that accelerator, calls can execute `matmul_i8xi4_scalar_ref`.
  - `coax test` automatically generates **adversarial shape + value matrices** (`1x1`, `T=1` stride-0, `GK-1`, `GK+1`, `2*SUB_M+3`, min/max `i8`/`i4` saturation corners, `-0.0`) and checks every element of `out` against `matmul_i8xi4_scalar_ref`!
- **Roadmap fit:** `R9` / `R21`–`R23`.

---

### P6. Target-Lowered Static Stack & Scratch Accounting (`#stack_bound`, Closing Rattle's Biggest Hole)
- **Inspired by:** Closing the exact stack-overflow vacuity hole documented in `rattle/compiler/backend/refinement/README.md` ("an executable that overflows immediately therefore satisfies the theorem").
- **Build on in Coax:** `coax/src/effects.cpp` (call-graph construction + cycle detection), `coax/EFFECTS.md` (`R14` roadmap), `coax/src/emit_c.cpp`.
- **What to build:**
  1. When compiling with `clang`/`gcc` under `coax deps ROOT.coax --stack [--proc NAME]` (or enforcing `#stack_bound(bytes)` on `R14` bounded-control / `#authority` entrypoints, [OpenAgentsInc/coax#23](https://github.com/OpenAgentsInc/coax/issues/23)), pass `-fstack-usage` to `$COAX_CC` during C compilation.
  2. Join the compiler-emitted `.su` per-procedure frame sizes (exact bytes on the target ABI, distinguishing `static` vs. `dynamic`/`bounded` frames) with `effects.cpp`'s concrete call graph (which already resolves generic instances and flags recursion cycles!).
  3. Refuse any `#stack_bound(N)` root that reaches recursion, dynamic `alloca`/VLAs, unqualified `#foreign` stack usage without a reviewed bound, or a worst-case call-DAG path exceeding `N` bytes.
- **Why it wins:** Gives Coax a **machine-checked target-ABI stack guarantee** in ~300 lines of compiler code — something Rattle's 2.19M-line verified backend still lacks!
- **Roadmap fit:** `R14` (`books/coax/ch31-bounded-control.md`, `ch41-compile-budgets.md`).

---

### P7. Structured Optimization/Lowering `--notes`, Adversarial Spec Red-Teaming, and Skill Playbook Upgrades
- **Inspired by:** `rattle/compiler/backend/fallback/` (`--notes`), `antt/docs/overview.md` (planted-fault red-teaming), and `skills/rattle/{SKILL.md,references/large.md}`.
- **What to build:**
  1. **`coax build --notes [--json]` (`coax/src/emit_c.cpp`, `shader.cpp`, `native_checks.cpp`):**
     Emit structured performance/lowering notes whenever the compiler silently chooses a slower or fallback path instead of leaving agents to read generated C/MSL:
     - Native check fell back to tree-walking evaluator (naming reason: `#run`, >64 `#forall` bindings, non-constant bounds);
     - GPU kernel parameter omitted `__restrict__` due to potential slice aliasing, or missed static `extents<GK, SUB_M>` fast path;
     - `#transaction` before-image capture exceeded inline threshold or conservatively refused uninitialized locals.
  2. **Adversarial Compiler & Spec Red-Team Suite (`coax/tests/redteam/`):**
     Following Rattle's audit playbook, add targeted negative tests for:
     - Unicode bidi-override (`U+202A..U+202E`, `U+2066..U+2069`), zero-width/homoglyph bytes, and `\t` / `\r` comment boundary handling in `coax/lib/compiler/lexer.coax` (refuse bidi/invisible confusables outside explicit byte escapes);
     - Provenance / cache spoofing attempts against `provenance.sh` and `native_mutants` `--killers` hints (verifying that a corrupted killer hint never causes a false kill, since the evaluator confirms every kill — and adding a regression check locking that invariant!).
  3. **Agent Skill Distillation (`.agents/skills/coax-pitfalls/SKILL.md`):**
     Add a compact 20-row **"Rust / C / TypeScript Habits to Drop in Coax"** table and Rattle's **"From Simple Reference to Fast `#authority` Code"** workflow (1. settle claim & failure cases → 2. write `#test`/`#forall` + tiny `#authority` gatekeeper → 3. write plain reference → 4. optimize/vectorize behind `#ref_of` → 5. run `coax mutate --changed` + plant a deliberate bug to confirm kill).
- **Roadmap fit:** `R0` / `R25`.

---

## 7. Summary Priority Table

| Priority | Issue | Adaptation | Target Area in `OpenAgentsInc/coax` | Effort | Payoff |
| --- | --- | --- | --- | --- | --- |
| **P1** | [coax#18](https://github.com/OpenAgentsInc/coax/issues/18) | Untrusted Heuristic / `#authority` Gatekeeper split + Twin-Decoder `#forall` idiom | `books/coax/ch22`, `ch23`, `ch37`, `coax/lib/*` codecs & schedulers | **S** (Docs + stdlib pattern) | Eliminates heuristic-mutant noise while keeping 100% `#authority` safety on outputs |
| **P2** | [coax#19](https://github.com/OpenAgentsInc/coax/issues/19) | `coax deps --trust` deterministic `coax.trust.v1` TCB & axioms receipt | `coax/src/{main,effects}.cpp`, `provenance.coax` | **S–M** (~300–500 LOC) | 1-page auditable TCB diff (`#foreign`, `#unsafe`, `wrapping`, equivalent mutants) per binary |
| **P3** | [coax#20](https://github.com/OpenAgentsInc/coax/issues/20) | Signature-vs-body & `named` read-set early-cutoff cache + atomic-rename/fingerprint guards | `main.cpp` (`check-cache`), `serve.cpp`, `native_run.cpp`, `query-projection-cache.coax` | **M** (~800–1,200 LOC) | Order-of-magnitude faster incremental `#authority` & `coax serve` rebuilds with zero stale-cache holes |
| **P4** | [coax#21](https://github.com/OpenAgentsInc/coax/issues/21) | Coax-native `#requires` / `#ensures` (`old(...)` via `#transaction`) + commit-path non-vacuity gate | `parser.coax`, `checker.coax`, `emit_c.cpp`, `verify.cpp` | **M–L** (~1,200–1,800 LOC) | Modular self-documenting contracts checked at compile time, `#forall`, `mutate`, and runtime — zero second language |
| **P5** | [coax#22](https://github.com/OpenAgentsInc/coax/issues/22) | `#ref_of` dual-body CPU-reference + GPU/SIMD kernel differential harness | `coax/lib/compute/{apple,mma}.coax`, `emit_c.cpp`, `native_checks.cpp` | **M** (~700–1,000 LOC) | Catches tail-tile, stride-0, quantization, and FMA rounding bugs across Psionic Metal 4 & CUDA kernels automatically |
| **P6** | [coax#23](https://github.com/OpenAgentsInc/coax/issues/23) | `coax deps --stack` & `#stack_bound` static stack verification (`-fstack-usage` + `effects.cpp` call DAG) | `main.cpp`, `effects.cpp`, `emit_c.cpp`, `R14` control modules | **S–M** (~350–500 LOC) | Closes the stack-overflow vacuity hole that even Rattle's 2.19M-LOC proof left open |
| **P7** | [coax#24](https://github.com/OpenAgentsInc/coax/issues/24) | `coax build --notes`, `coax/tests/redteam/` (Unicode/bidi/cache), and `coax-pitfalls` skill tables | `lexer.coax`, `emit_c.cpp`, `native_run.cpp`, `.agents/skills/coax-pitfalls/` | **S** (~300 LOC + docs) | Faster agent optimization loops and hardened lexer/provenance boundary |

---

## 8. Explicit Anti-Goals (What Coax Must Reject)

1. **No second specification/proof language (`.antt`, Lean, Agda, Coq, or Z3/SMT solver dependencies).**
   Splitting implementation and specification across two type systems created Rattle's >80 "Contracts that mislead" footguns, a 2:1 proof-to-code ratio, and a 502k-LOC proof-assistant TCB. Every specification in Coax stays executable Coax.
2. **No Rust-2024 trait/coercion/macro surface sprawl.**
   Implicit `Deref` chains, overlapping blanket impls, HRTB associated-type projections, and unrestricted procedural/declarative macros made Rattle's frontend practically impossible to verify and riddled with ~45 silent dispatch traps. Coax's "one way to write it, nothing happens off the line you're reading" rule (`books/coax/ch22-agents.md`) is a decisive advantage for agents and compilers alike.
3. **No `--unproved` build mode that strips spatial or arithmetic safety.**
   Fast iteration in Coax comes from `coax serve`, `-O0` C11 compilation, and `native-checks` — never from turning off bounds or tag traps in safe code.
4. **No single-target x86-64 ELF lock-in (preserve `R28` backend discipline).**
   Per `books/coax/ch47-backends.md`, C11 + first-class GPU shader emission (Metal 4, CUDA, SPIR-V, WGSL, Wasm) gives Coax universal hardware reach across Apple Silicon, NVIDIA Confidential GPUs, mobile, Linux, and browsers; custom machine-code backends remain strictly gated on profiled whole-loop bottlenecks.
