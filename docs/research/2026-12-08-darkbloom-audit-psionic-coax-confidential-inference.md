# Darkbloom Audit & Architectural Synthesis: Device-Agnostic Confidential Inference Built Directly Into Psionic + Coax

**Date:** 2026-12-08  
**Status:** Research & Architecture Proposal (Read-Only Upstream Audit + Codebase Synthesis)  
**Upstream Repositories Audited (Read-Only, Cloned to `~/work/projects/repos/darkbloom/`):**
- `https://github.com/Layr-Labs/d-inference` @ `848b9ee` (2026-12-04) — Darkbloom Apple Silicon provider, threat model, encryption/attestation specs, and academic/patent drafts
- `https://github.com/Layr-Labs/darkbloom-halo-repro` @ `be5a9c5` (2026-12-04) — Darkbloom AMD Ryzen AI Halo attested encrypted inference demo (`sealbox` X-Wing HPKE, AMD Pluton TPM 2.0, signed dual-boot UKI + `dm-verity`)
- `https://github.com/Layr-Labs/deterministic-inference` @ `5d7eef7` (2026-05-06) — Seeded EigenAI determinism demo
- Upstream Layr-Labs MLX/TEE companion repos audited via GitHub metadata/PRs: `Layr-Labs/mlx`, `Layr-Labs/mlx-c` (PR `#15`: `all_sum_sealed` / `reduce_scatter_sealed` / `all_gather_sealed`), `Layr-Labs/mlx-swift`, `Layr-Labs/mlx-swift-lm`, `Layr-Labs/eigenx-kms`, `Layr-Labs/eigencompute-containers`

**Target Codebases Audited:**
- `~/work/psionic` (`OpenAgentsInc/psionic` @ `3f6fa462`, 2026-12-06) — `psionic/lib/{cache-security,l3-cache,serve-split}.coax`, `psionic/lib/peer/*`, `psionic/lib/fleet/*`, `psionic/platform/{psionic-serve-security.h,qwen4-serve.c,qwen4-metal.c,qwen4-cuda.c,deepseek-*}`
- `~/work/coax` (`OpenAgentsInc/coax` @ `168fcf1`, 2026-12-04) — `coax/lib/crypto/` (120 files), `coax/lib/nostr/att.coax`, `coax/src/{emit_c,compute,shader,spirv,lease,effects,verify}.cpp`, `coax/docs/gpu-compute-codegen-primitives.md`
- `~/work/openagents-os` (`OpenAgentsInc/openagents-os` @ `289089a`, 2026-12-05; all 17 epic issues `#1`–`#17` shipped & verified) — Profile A `bare/` (zero-Linux UEFI Ring-0 OS + NVIDIA `GA10x`/`AD10x` GSP-RM driver + `.coaxgpu` SASS verifier + bare-metal Qwen4-35B-A3B), Profile B `linux/` (immutable A/B NixOS `image.repart`, `lockdown=integrity`, TPM2 `oa-signer`, `coax c --bpf` `oa-lsm`/`oa-sched-ext`, KVM microVMs), and M7 `research/sel4/` (real seL4 Microkit 2.4.0 prototype)
- `OpenAgentsInc/openagents` (`origin/main` @ `4a83fa8101`, 2026-12-08) — `protocols/nostr/nips/openagents/NIP-ATT.md`, `runtime/crypto/pqc_envelope_v3.coax` (`OA3E`), `runtime/agent/q_split_routing.coax`, `docs/agent-q/CLOUD_GPU_TUNNEL_SPEC.md`

**Related Tracking Issues Across the Three Repositories:**
- `OpenAgentsInc/coax`: `#4` (GPU compute codegen primitives), `#6`–`#13` (Noble-speed `#authority` crypto kernels: fast ChaCha20-Poly1305, bitsliced CT AES-GCM + AES-GCM-SIV, Radix-4 NTT ML-KEM/ML-DSA + IETF X-Wing, Ed25519 + fast P-256/P-384, unrolled BLAKE3, FROST/MuSig2/OPRF)
- `OpenAgentsInc/psionic`: `#1200` (`IR1`–`IR7` Inference Routing Master Roadmap), `#1195` (`IR3` continuous batching `B > 1` + wide EP), `#1191` / `#1192` (DeepSeek-V4.1 workstation & Cloud TPU), `#1212` (`#1206`–`#1211` Surgical LoRA / Behavioral Surgery)
- `OpenAgentsInc/openagents`: `#14548` (Open Behavioral Surgery marketplace primitive + PirateFace BEP 52 + `--lora` hot-swap), `#14531` (Autonomous Fleet/Pylon reliability triage), plus shipped foundations `#11241` / `#11251` / `#11252` / `#11746` (`NIP-ATT`) and `#14414` / `#14415` (Non-Tailscale Ephemeral E2EE Cloud GPU Tunnels + TDX/SEV-SNP/NVIDIA CC quote binding)

---

## 1. Executive Summary & Strategic Verdict

Darkbloom (`Layr-Labs/d-inference` + `Layr-Labs/darkbloom-halo-repro`) is the most mature open-source engineering attempt to turn **untrusted consumer hardware** into a private LLM inference network. Studying both repositories side-by-side reveals a striking architectural lesson: **Darkbloom is not one unified system, but two completely separate engineering stacks forced apart by multi-language and hardware-vendor boundaries.**

- On **Apple Silicon (`d-inference`)**, Darkbloom relies on *"Software Access Path Elimination"* inside a single Hardened-Runtime Swift binary embedding a **four-repository fork of MLX** (`mlx`, `mlx-c`, `mlx-swift`, `mlx-swift-lm`), Apple App Attest (macOS 27+ only), Secure Enclave keys, NaCl Box (`X25519 + XSalsa20-Poly1305`), and APFS/Keychain-bound `DBK3` encrypted SSD KV caches. Even after months of hardening, its own `docs/threat-model.yaml` candidly documents severe structural holes: **GPU-side MLX buffers are never zeroed between requests (`TB-003`/`TB-007`)**, Swift/tokenizer/C++ host copies are not zeroed, the default coordinator path decrypts plaintext in memory, weight hashes are fail-open (`SEC-007`), and macOS ≤ 26 and every non-Apple GPU are excluded.
- To support even **one** non-Apple consumer box (**AMD Ryzen AI Halo**, `darkbloom-halo-repro`), Layr-Labs had to write a **separate Rust codebase** (`poc-rs`), upgrade the wire cryptography from NaCl Box to **RFC 9180 HPKE with X-Wing (`ML-KEM-768 + X25519`) + TPM-bound PSK mode**, and ship a **9.4 GB signed dual-boot Linux appliance** (`root.erofs` + `dm-verity` + AMD Pluton TPM 2.0 PCR measurements) just to wrap Debian, systemd, ROCm, and `llama.cpp`.

**Strategic Verdict for OpenAgents (Psionic + Coax):**

1. **First, be completely honest about hardware physics.** Owning both the compiler (`Coax`) and the ML runtime (`Psionic`) does **not** let software conjure hardware memory encryption out of thin air against a root/physical adversary on an ordinary mutable Linux PC. No language can prevent a root attacker with `insmod` or `/dev/mem` on an unmeasured OS from reading host RAM or discrete GPU VRAM. A device-agnostic confidential inference system MUST therefore remain **evidence-graded** (extending `NIP-ATT`'s honest trust ladder: `open` → `hardened-os` → `measured-appliance` → `tee` → `tee-gpu / tee-cloud`) rather than claiming uniform hardware secrecy on every box.
2. **Second, owning both `Coax` and `Psionic` in one language unlocks 8 structural superpowers that Darkbloom's multi-language, forked-MLX stack cannot practically achieve:**
   - **Zero-FFI single-binary TCB across every target** (Apple Metal 4, NVIDIA CUDA/CC, AMD ROCm/Vulkan, Google Cloud TPU, and CPU) — eliminating the Swift/C++/Metal/libsodium/Go/Python seams, canonical JSON mismatches, and 4-repo MLX fork tax.
   - **Blind-by-default post-quantum E2EE already superior to both Darkbloom tracks:** OpenAgents *already* ships `#authority` `runtime/crypto/pqc_envelope_v3.coax` (`OA3E`: X-Wing `X25519 + ML-KEM-768/1024`, BLAKE3 key commitment, streaming chunked XChaCha20-Poly1305-CTX / AES-256-GCM, optional `Ed25519 + ML-DSA-65/87` signatures) and zero-DB OpenTunnel relays (`#14415`). Adding Halo-style hardware-key PSK binding and power-of-2 chunk padding puts **every** Psionic endpoint ahead of both `d-inference` and `darkbloom-halo-repro` with zero centralized plaintext coordinator.
   - **Compiler-enforced host AND GPU memory hygiene (closing Darkbloom's `TB-003` & `TB-007`):** Coax's `#lease` regions, `#effects(...)` capability masks, `secret-flow.coax` static constant-time auditing, and **Coax-compiled GPU zeroing epilogue kernels** (Metal, CUDA, SPIR-V, TPU) let Psionic scrub KV caches, GDN/SSM states, scratch activations, and logits **on-device at HBM bandwidth (< 0.5 ms)** between requests — critical for multi-tenant continuous batching (`B > 1`, `psionic#1195`).
   - **GPU-resident AEAD & device-agnostic sealed collectives:** Because Coax compiles the exact same `#authority` crypto/tensor logic to CPU C11, Metal, CUDA, and SPIR-V, Psionic can ship **one** `ps_sealed_collective` layer across Thunderbolt, NVLink/RoCE/TCP, and TPU ICI (zero MLX forks) AND **encrypt/decrypt KV pages directly on the GPU** before PCIe/SSD L3 spillover (`l3-cache.coax` → `PSQ4ENC3`).
   - **Full OS-level control via `OpenAgents OS` (`~/work/openagents-os`, all 17 epic issues `#1`–`#17` shipped) unlocks three options Darkbloom cannot replicate:**
     1. **Zero-Linux UEFI bare-metal confidential appliance (`Profile A / openagents-os-bare`):** Boots straight from UEFI Secure Boot (`BOOTX64.EFI`) into Ring-0 Coax + native NVIDIA `GA10x`/`AD10x` GSP-RM driver + statically audited `.coaxgpu` SASS + full `Qwen4-35B-A3B` — **~1,000× smaller TCB than Darkbloom Halo's 9.4 GB Debian rootfs**, with zero Linux kernel, zero shell, zero `ptrace`, hardware `gmmu_v2` key-aperture isolation, and `0xC7B5` DMA VRAM zeroing.
     2. **Daily-driver hardened Linux workstation (`Profile B / openagents-os-linux`):** Immutable A/B `image.repart` (`tmpfs` `/`, RO `/nix/store`, zero setuid, locked `loader.conf`, `lockdown=confidentiality`) + `#authority` `coax c --bpf` `oa-lsm.coax` hooks (`ptrace`/`/proc/mem` denial) + `oa-sched-ext.coax` + TPM2-sealed `oa-signer` gives Linux a genuine counterpart to macOS SIP + Hardened Runtime (*"Both, me first"* confidential serving on Linux!).
     3. **Formally verified microkernel key custody (`M7 / seL4 Microkit`):** Already booted in QEMU (`301 KiB` freestanding Coax `oa_signer` PD, `0 libc`, `> 1,000×` TCB reduction vs Linux Domain 0, `~2–5 µs` bare-metal IPC), physically unmapping attestation and `OA3E` keys from Linux even under a Domain 0 kernel LPE!
   - **Fail-closed weight/LoRA binding & compute verification:** Combining `PirateFace` BEP 52 Merkle-verified weight loading (`#14370`), Surgical LoRA adapter digests (`#14548`), `executor-release.coax` dual PQ manifests, and `psionic/lib/peer/audit.coax` + `IR7` sampled top-128 logit verification (`#1199`) closes both Darkbloom's fail-open weight gap (`SEC-007`) and its admitted *"attestation does not prove correct inference"* gap.
3. **Third, ~60–70% of the cryptographic, serving, OS-isolation, and attestation plumbing already exists across `coax`, `psionic`, `openagents-os`, and `openagents`.** Building `psionic-conf` is not a greenfield detour; it is the natural unification of `coax#4`, `coax#6`–`#13`, `psionic#1193`/`#1195`/`#1196`/`#1199`, `openagents-os#1`–`#17`, `NIP-ATT`, `OA3E`, and `#14414`/`#14415`.

---

## 2. Forensic Audit of Layr-Labs / Darkbloom

### 2.1 Track A: `Layr-Labs/d-inference` (Apple Silicon Provider)

Audited directly from `README.md`, `papers/dginf-private-inference.tex`, `papers/provisional-patent-draft.md`, `docs/architecture/security/{encryption,attestation,identity-binding}.md`, `docs/provider/attestation.md`, `docs/reference/{ssd-kv-cache,protocol-messages}.md`, and `docs/threat-model.yaml`.

#### Core Mechanism: Software Access Path Elimination
Because Apple Silicon's Secure Enclave only performs P-256 signing and ECIES key wrapping — not general-purpose memory encryption — Darkbloom adapts Apple Private Cloud Compute's (PCC) philosophy to an **adversarial host owner** (`ADV-001` with root and physical exterior access):

1. **Single Hardened Process:** Embeds `mlx-swift-lm` in-process inside one Developer-ID-signed Swift executable (`Darkbloom.app`), eliminating localhost HTTP servers (`tcpdump`) and subprocess IPC.
2. **Startup Hardening (`DarkbloomProcessHardening` / `AntiDebug.swift` / `SecurityHardening.swift`):**
   - Invokes raw `ptrace(PT_DENY_ATTACH, 0, nil, 0)` (fatal on non-zero return) + `sysctl` `P_TRACED` check.
   - Disables core dumps (`setrlimit(RLIMIT_CORE, 0)`), fixes main-thread stack at 8 MiB, scrubs 13 loader/malloc environment variables (`DYLD_INSERT_LIBRARIES`, `LD_PRELOAD`, `MallocStackLogging`, etc.).
   - Code-signed with Hardened Runtime and **without** `com.apple.security.get-task-allow`, so macOS denies `task_for_pid()` and `mach_vm_read()` even from root.
   - Verifies System Integrity Protection (`SIP`), Full Secure Boot, and Authenticated Root Volume (`ARV`). Because disabling SIP requires rebooting into Recovery OS (which terminates the process and wipes volatile RAM), Darkbloom proves **SIP Runtime Immutability** (`Theorem 1` in `dginf-private-inference.tex`): once verified at startup, SIP cannot be disabled for the life of that process without kernel exploits.
3. **Attestation Evolution (MDM/MDA/APNs → App Attest v3):**
   - The April 2026 paper and provisional patent draft describe a 4-layer Apple chain: persistent Secure Enclave P-256 key (`io.darkbloom.provider.attestation-signing.v2`), MDM `SecurityInfo` (MicroMDM), Apple Managed Device Attestation (MDA X.509 cert chain bound to the SE key via `DeviceAttestationNonce`), and APNs push code-identity challenges.
   - By November 2026 (`docs/provider/attestation.md`, `docs/architecture/security/identity-binding.md`), Darkbloom **retired MDM/MDA entirely** and moved exclusively to **Apple App Attest v3 on macOS 27+**, binding the ephemeral process X25519 key `K`, account scope, and reported runtime metadata into DeviceCheck's `clientHash`. Because stuck Apple `devicecheckd` callbacks can wedge inference, they also built a default-off `--app-attest-worker-v1` supervised child process authenticated via kernel `LOCAL_PEERTOKEN` audit tokens.

#### Transport Encryption & Blind Requests
- **Standard Path (Plaintext Coordinator):** Uses NaCl Box (`X25519 + XSalsa20-Poly1305`) on all hops (`NodeKeyPair.swift` + Go `golang.org/x/crypto/nacl/box`). The coordinator (hosted in an AMD SEV-SNP CVM) **decrypts prompts in memory** to parse, route, check cache affinity, and bill, then re-seals to the provider's ephemeral process X25519 key `K`. Response chunks are sealed with a nonce of `16B random prefix || be64(chunk_index)`, and `inference_complete` seals terminal fields + usage under the final chunk index (`ResponseFrameSealer.swift`).
- **Blind Requests (`blind_protocol: 1`, `protocol-messages.md:1548–1675`):** Eliminates coordinator plaintext visibility:
  - Consumer seals the request directly to the provider's X25519 key `K`.
  - Coordinator signs a compact Ed25519 JWS (`typ: "darkbloom-inference-request+jws"`) committing to `sealed_body_sha256`, `meta_sha256`, `max_tokens`, `prompt_token_bound`, `traits`, `seal_set`, and `client_public_key`.
  - Provider runs a strict 17-step fail-closed admission checklist (`BlindAdmission.swift`) — checking posture *before* opening the ciphertext, rejecting small-order X25519 points, enforcing a 600 s anti-replay window, collapsing post-decrypt client errors into an opaque `content_unsupported` signed refusal (`blind_refusal`), and returning an SE-signed `blind_usage` committing to `frames_sha256` (SHA-256 over all raw `nonce || box` frames in order) and `sealed_usage_sha256`.

#### Encrypted SSD Prefix Cache (`DBK3`, `docs/reference/ssd-kv-cache.md`)
Darkbloom's SSD KV-cache design is genuinely well-engineered and contains several patterns worth generalizing cleanly:
- **Chunked AES-256-GCM (`DBKV` v3):** Per-file `12B file_IV`, per-file DEK wrapped by a Secure-Enclave-rooted KEK (`io.darkbloom.kv.kek.v2`, actively deleting retired `v1` Keychain items on load), per-chunk nonces via `HKDF-Expand(DEK, "dbkv-chunk-v3" || file_IV || be32(chunk_idx), 12)`, canonical sorted-key JSON metadata authenticated as AAD.
- **Zero Token IDs on Disk:** Filenames are truncated 16-byte `HMAC-SHA256(K_lookup, "dbkv3-name-v1" || ...)` tags; complete checkpoints store only a keyed `prefixDigest` (`HMAC-SHA256`) instead of raw token IDs and explicitly zero out MTP token tensors, reconstructing them from the incoming prompt on restore.
- **Volume & Descriptor Hardening:** Pins local APFS volume UUID, enforces APFS encryption on external drives, uses descriptor-relative `O_NOFOLLOW` + `O_NONBLOCK` opens (preventing symlink/FIFO attacks), and tracks a 25-hour rolling write-budget ledger (`.write-budget`).
- **Two-Mac Cluster Isolation (`all_sum_sealed`):** To support two-Mac Thunderbolt clusters without leaking activations on the cable, Darkbloom forked **`mlx`, `mlx-c`, `mlx-swift`, and `mlx-swift-lm`** (`Layr-Labs/mlx-c#15`) to add `all_sum_sealed`, `reduce_scatter_sealed`, and `all_gather_sealed` with process-wide monotonic counters, batch/scope/shape/dtype bindings, and per-tenant prefix cache partitions (`SHA-256("darkbloom-cluster-prefix-tenant-v1|" || scope)`).

#### Candid Gaps Admitted in `d-inference/docs/threat-model.yaml`
| Gap ID / Source | Exact Limitation Documented by Darkbloom | Root Cause |
| :--- | :--- | :--- |
| **`TB-003` & `TB-007` (GPU Memory Residue)** | *"GPU-side MLX buffers (Metal allocations for activations, KV-cache, logits) are not explicitly zeroed between requests. Residual inference data from one consumer may be readable by a subsequent consumer's batch if MLX reuses allocations."* | MLX is an opaque C++/Metal third-party framework; Swift cannot enforce per-slot device zeroization inside MLX's allocator. |
| **`TB-003` (Partial Host Zeroization)** | *"Only buffers that `NodeKeyPair` creates and the handler's gathered response text are zeroed; copies made by other layers are not."* (Tokenizer string copies, Swift `String`s, Foundation JSON buffers remain in heap.) | Multi-language boundary (Swift + ObjC/Foundation + C++ + libsodium) with no region/lease compiler tracking. |
| **`SEC-007` (Fail-Open Weight Integrity)** | *"Weight hash enforcement is fail-open: omitting `weight_hash` never fails admission"* and weights sit mutable in `~/.cache/huggingface`. | External HuggingFace directory model without Merkle-verified tensor loading. |
| **Apple macOS 27+ Lock-In** | Literally refuses macOS ≤ 26 (`MacOSUpgradeNotice.swift`); zero CUDA, ROCm, TPU, or Linux support in `d-inference`. | Reliance on Apple App Attest, Secure Enclave, Swift, and Metal/MLX. |
| **No Compute Verification** | `encryption.md:106`: *"No inference result is proven correct merely by attesting its executable."* | Binary attestation verifies code identity at launch, not numerical fidelity per forward pass. |
| **Cross-Language Canonicalization Drift** | Repeated bugs aligning Swift `JSONEncoder` vs Go `encoding/json` (`U+2028`/`U+2029` escaping, sorted mixed-case map keys). | Separate Go coordinator and Swift provider without a shared `#authority` schema/codec. |
| **Classical-Only Wire Crypto (Mac)** | NaCl Box (`X25519 + XSalsa20-Poly1305`) has no post-quantum KEM protection against harvest-now-decrypt-later (HNDL) adversaries and no forward secrecy within a process lifetime. | Legacy libsodium wire format on the Mac track. |

---

### 2.2 Track B: `Layr-Labs/darkbloom-halo-repro` (AMD Ryzen AI Halo — Linux/ROCm)

`darkbloom-halo-repro` is equally instructive because it shows **what Layr-Labs had to build the moment they left macOS**:

- **Measured Dual-Boot Appliance ("Node OS"):** Because mutable Linux lets root defeat process hardening at will, Darkbloom installs a separate MOK-signed Unified Kernel Image (`UKI`, 23.6 MB) on the EFI System Partition alongside the factory shim (total 25.5 MB inside a 110 MB EFI budget). The UKI embeds partition UUIDs and `dm-verity` root hashes in its signed command line, mounts the owner's Btrfs partition read-only, opens two verified EROFS images with a volatile RAM overlay, and takes the owner's normal Linux OS completely offline during serving:
  - `root.erofs`: **9.404 GB** (Debian + systemd + ROCm + `llama.cpp` inference stack) + `74.06 MB` `root.verity`
  - `models.erofs`: **18.557 GB** (model weights) + `146.13 MB` `models.verity`
- **Hardware Root of Trust (AMD Pluton TPM 2.0):** Pure-Rust crates (`poc-rs/crates/{tpm2,tpmdev,tpmattest,release}`) verify the AMD Pluton EK certificate chain against pinned AMD ICA roots (`certs/amd-pluton/`), run `MakeCredential` activation, replay the TCG UEFI/boot event log against PCRs, and verify quotes against DSSE-signed release manifests with transparency-log inclusion proofs.
- **Dramatically Stronger Wire Cryptography (`poc-rs/crates/sealbox/src/lib.rs`):**
  - **RFC 9180 HPKE with X-Wing (`ML-KEM-768 + X25519`, KEM ID `0x647a`) + HKDF-SHA256 + ChaCha20-Poly1305**, binding coordinator routing metadata as HPKE AAD so the provider refuses jobs whose sealed parameters disagree with routed terms.
  - **TPM-Bound HPKE PSK Mode (`seal_request_bound` / `open_request_bound`):** Mixes an ephemeral P-256 ECDH share computed against a **TPM-resident P-256 key** (gated by a PCR policy!) into HPKE PSK mode. Result: even a cold RAM dump yielding the software HPKE secret key **cannot decrypt recorded requests** without live access to the TPM in the exact measured boot state!
  - **Traffic-Analysis Padding:** Chunked ChaCha20-Poly1305 result stream with monotonic sequence numbers, final-chunk flag, and **power-of-2 bucket padding (`PAD_BUCKET = 256 KiB`)** capping length leakage to coarse size classes.
- **Honest Limitations:** As `darkbloom-halo-repro/README.md:85` states plainly, *"The serving kernel and GPU stack remain trusted; the hardware does not provide SEV-SNP or a demonstrated GPU TEE."* And maintaining a **9.4 GB** Debian+systemd+ROCm rootfs makes reproducible builds and security auditing heavy.

### 2.3 Other Relevant Layr-Labs Repositories

- **`Layr-Labs/mlx`, `mlx-c`, `mlx-swift`, `mlx-swift-lm`:** Maintaining custom NAX Metal kernels, `MLX_QMV_BATCH_INVARIANT` (batch-size-invariant quantized matvec for deterministic numerics across `c1..c16`), `CollectedLogprobs`, and sealed JACCL collectives (`mlx-c#15`) forces Layr-Labs to continuously rebase and merge four large upstream C++/Swift forks with dedicated `fork.yaml` diff gates.
- **`Layr-Labs/deterministic-inference`:** Frontend demo contrasting seeded deterministic inference (`EigenAI`) against standard non-deterministic OpenAI sampling — illustrating the user demand for reproducible/verifiable outputs alongside privacy.
- **`Layr-Labs/eigenx-kms`, `eigencompute-containers`, `go-tpm-tools`, `guest-components`, `kata-containers`:** Cloud TEE infrastructure (GCP Confidential Space, AMD SEV-SNP/Intel TDX, Kata Confidential Containers) supporting the coordinator and cloud TEE workloads — written across Go, Rust, C, and TypeScript.

---

## 3. Honest Physics & Threat-Model Analysis: What Owning Coax + Psionic Can (and Cannot) Guarantee

Before designing a device-agnostic confidential mode for Psionic, we must draw a razor-sharp boundary between **what compiler/runtime ownership unlocks** and **what hardware physics still dictates**.

### 3.1 What a Compiler Cannot Defeat Alone
No programming language — not Coax, not Rust, not Swift — can defend process memory against an **unconstrained Ring-0 / physical host adversary** on an ordinary mutable OS without a hardware root of trust:
- On an **unmeasured desktop Linux box** where the operator holds `root` and an unlocked kernel, the operator can load a kernel module, read `/proc/kcore` or `/dev/mem`, instrument GPU command queues inside `nvidia.ko` / `amdgpu.ko`, or tap PCIe traffic regardless of how clean the userspace inference binary is.
- **Cryptographic obfuscation of inference (FHE / naive activation masking / split-layer heuristics) is NOT a substitute for isolation at interactive LLM speeds:**
  - **FHE** remains $10^4\text{–}10^5\times$ too slow for interactive 30B–125B autoregressive decoding.
  - **Naive activation permutation / orthogonal rotation / split-model (`Embedding + L0` on client, middle layers on untrusted host):** Although `psionic/lib/peer/trust.coax` (`wr_sees`) already models which pipeline stages observe raw tokens, representation-inversion attacks (e.g., Vec2Text and gradient/linear-probe inversion of intermediate transformer hidden states) reconstruct prompt text from intermediate activations with high fidelity. Sending unencrypted middle-layer activations to an untrusted host therefore **does not** provide cryptographic privacy; split execution only helps when combined with 2PC/MPC (prohibitive WAN communication for 30B+ models) or when every stage itself runs inside an attested isolation boundary.

### 3.2 Evidence-Graded Device-Agnostic Trust Ladder (Extending `NIP-ATT`)
Because hardware capabilities differ across devices, a truly **device-agnostic** confidential inference architecture built into Psionic MUST preserve **one uniform wire protocol, one encryption engine, one memory-hygiene runtime, and one client-verified trust ladder** (`protocols/nostr/nips/openagents/NIP-ATT.md` + `coax/lib/nostr/att.coax`) that grades each endpoint strictly by cryptographic evidence — never by provider self-claims:

| Trust Tier (`AtLevel`) | Supported Hardware / OS Targets | Root of Trust & Evidence | Isolation Mechanism | Residual Adversary / Honest Limits |
| :--- | :--- | :--- | :--- | :--- |
| **`open`** | Any CPU / Metal / CUDA / ROCm / TPU machine | None (ephemeral `OA3E` E2EE + `--zdr` only) | Wire E2EE (`OA3E`) + encrypted L3 SSD (`PSQ4ENC3`) + GPU/host zeroing | Protects against relays, network observers, and post-hoc disk forensics; **host root can inspect live RAM/VRAM**. |
| **`hardened-os`** | **macOS 27+ Apple Silicon** (Metal 4), **`openagents-os-linux` Profile B** (immutable A/B NixOS + `lockdown=confidentiality` + `oa-lsm.coax`), **Windows 11 VBS/HVCI + Pluton**, **iOS / Android** | Apple App Attest v3 + SE P-256; TPM 2.0 PCR quote + signed UKI (`openagents-os-linux`); Windows TPM 2.0 + VBS; Android Key Attestation | Single static Coax+Psionic binary, `PT_DENY_ATTACH` / `oa-lsm` BPF-LSM `ptrace`+`/proc/mem` denial, Hardened Runtime / kernel lockdown, SIP / Secure Boot, zero IPC; optional **seL4** `oa_signer` PD | Requires kernel exploit (or physical RAM/PCIe probing on socketed-DIMM PCs); on soldered-RAM SoCs (Apple Silicon, unified APUs) matches Apple PCC & Darkbloom Mac. |
| **`measured-appliance`** | **Linux + TPM 2.0 + Secure Boot** (Darkbloom Halo 9.4 GB Debian/ROCm, or minimal Linux UKI) | TPM 2.0 EK cert chain + `MakeCredential` + PCR quote + TCG event log + `NIP-ATT` `3202`/`3203` manifest | Signed UKI + `dm-verity` + read-only rootfs + RAM overlay (owner OS offline) | Full Linux kernel + vendor GPU driver remain in TCB; discrete GPU PCIe/VRAM bus remains vulnerable to physical hardware interposers. |
| **`measured-bare-metal`** | **`openagents-os-bare` Profile A (`BOOTX64.EFI`)** on UEFI Secure Boot + TPM 2.0 x86_64/ARM64 hardware (NVIDIA `GA10x`/`AD10x`, future RDNA3/Blackwell) | UEFI Secure Boot + TPM 2.0 PCR 4/7 quote over `BOOTX64.EFI`, `.coaxgpu` audited SASS pack, and `COAX-MODEL-DATA` Merkle root | **Zero Linux, zero multi-user OS, zero shell/syscalls/SSH:** Ring-0 freestanding Coax + private CR3/GMMU v2 key isolation + IOMMU + `0xC7B5` VRAM wipe | Eliminates the 30M-LOC OS kernel TCB completely; residual trust is UEFI/SMM, GPU GSP firmware (`gsp_ga10x.bin`), and physical DRAM/PCIe bus probing (negligible on soldered-RAM unified SoCs like Strix Halo / DGX Spark; still present on socketed-DIMM discrete PCIe rigs). |
| **`tee`** | Provider-owned **AMD SEV-SNP**, **Intel TDX**, or **ARM CCA** servers (CPU or pass-through GPU; optionally running `openagents-os` guest) | Hardware-signed SEV-SNP report / TDX quote binding `report_data = SHA256(oa3e_pk || sid)` | Hardware AES-XTS CPU RAM encryption + integrity | Physical bus interposers (on owner-held box), side channels, silicon vendor root; GPU VRAM outside TEE unless GPU CC is active. |
| **`tee-gpu` / `tee-cloud`** | **Intel TDX / AMD SEV-SNP + NVIDIA CC** (H100 / H200 / B200 / Blackwell), **GCP Confidential Space**, confidential Cloud TPU enclaves | CPU TEE quote **+** NVIDIA NRAS GPU attestation JWT **+** cloud-datacenter identity (`tee-cloud`) | Hardware-encrypted CPU RAM **+** encrypted PCIe bounce buffers / GPU memory isolation + facility physical security | Silicon vendors (Intel/AMD/NVIDIA) + cloud facility physical root + microarchitectural side channels. |

### 3.3 Product & Marketplace Inference Tiers (Cheap Software-Only → Verified OS Hash → Confidential Silicon)

Practically, this trust ladder turns directly into **multiple priced inference tiers** on the OpenAgents / `NIP-PYLON` marketplace — all speaking the **exact same `OA3E` protocol and `Psionic` engine**, with the **client's own disclosure policy (`NIP-POL`)** verifying evidence before sealing a prompt so providers can never spoof a higher tier:

| Product Tier | Underlying `AtLevel` | Provider Setup | Cost / Supply Profile | What the Buyer Cryptographically Verifies | Best Workload Fit |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Tier 1: Standard Encrypted** *(Software-Only)* | `open` | Any box running `psionic-*-serve` (Mac, Linux, Windows, Spot GPU) — no special OS, no reboot | **Cheapest / largest supply** (maximum Pylon liquidity) | `OA3E` PQ wire E2EE (relays/coordinators never see plaintext) + `--zdr` / GPU slot zeroing + `PSQ4ENC3` encrypted SSD cache; **host root is NOT ruled out** | Public coding, batch evals, synthetic data, bulk agent loops, or your own trusted hardware |
| **Tier 2: Hardened OS** *(Software-Hardened Daily Driver)* | `hardened-os` | macOS 27+ Apple Silicon (`App Attest v3` + SIP) **OR** `openagents-os-linux` (`lockdown=confidentiality` + `oa-lsm.coax` BPF-LSM + TPM 2.0) | **Low-to-mid cost** (idle consumer Macs & Linux workstations serving *"Both, me first"*) | Hardware root (Apple App Attest or TPM 2.0) proves exact signed Psionic/OS hash & lockdown posture; root cannot attach a debugger or read process memory without rebooting (killing RAM & invalidating keys) | Everyday private chat, personal coding repos, interactive agents |
| **Tier 3: Verified Bare-Metal OS** *(Hardware-Measured Unmodified OS Hash)* | `measured-bare-metal` | **`openagents-os-bare` (`BOOTX64.EFI`)** on UEFI Secure Boot + TPM 2.0 (dual-boot or dedicated node; zero Linux) | **Mid cost** (commodity non-Apple GPUs: RTX 4080/5090, AMD Halo, DGX Spark — no \$14k+ enterprise TEE tax) | **TPM 2.0 PCR 4/7 quote** proves the machine booted **only** the exact unmodified `openagents-os-bare` hash + audited `.coaxgpu` SASS + model Merkle root (matching public `NIP-ATT` `3202`/`3203` rebuilds), with `OA3E` keys PCR-sealed and zero OS/shell/root attack surface *(Note: proves unmodified OS hash at hardware level; soldered-RAM unified SoCs approach Apple PCC physical parity, while discrete PCIe/socketed-DIMM rigs still exclude physical bus interposers)* | Sensitive proprietary code, private multi-agent teams, high-assurance consumer-priced inference |
| **Tier 4: Confidential Silicon** *(Hardware-Encrypted RAM & GPU)* | `tee` / `tee-gpu` / `tee-cloud` | `openagents-os` / `psionic-*-serve` on AMD SEV-SNP / Intel TDX + NVIDIA CC (H100/H200/B200/Blackwell) in attested datacenter | **Premium / highest assurance** (enterprise TEE hardware) | Silicon vendor hardware quote (TDX/SEV-SNP + NVIDIA NRAS) proves **both** the exact unmodified OS/Psionic/model hash **and** hardware-encrypted RAM/PCIe bounce buffers against even physical-access host operators | Regulated enterprise, medical/legal/financial data, secret-bearing production vaults (`NIP-VAULT`) |

**Key commercial & engineering takeaway:** Buyers do not have to overpay for enterprise H100 TEEs on routine workloads, and providers do not need a \$14,000 server just to join the network. Anyone can supply **Tier 1 (software-only)** immediately for maximum cheap capacity; Mac and `openagents-os-linux` daily drivers unlock **Tier 2**; booting our hash-verified, zero-Linux **`openagents-os-bare`** upgrades commodity GPUs to **Tier 3** (hardware-measured unmodified OS hash); and enterprise Confidential Computing hardware fills **Tier 4** — all unified behind one client-side `NIP-ATT` verifier and one `OA3E` encrypted wire contract.

---

## 4. Inventory of Existing OpenAgents / Psionic / Coax Foundations

A major finding of this audit is that **OpenAgents already possesses ~60% of a strictly stronger, post-quantum, device-agnostic Darkbloom stack** across `coax`, `psionic`, and `openagents`:

| Capability Area | Darkbloom (`d-inference` + `halo-repro`) | Existing OpenAgents / Psionic / Coax Primitive (Verified) | Status & Advantage |
| :--- | :--- | :--- | :--- |
| **Wire E2EE Envelope** | Mac: NaCl Box (classical X25519, no PQ, no key commitment). Halo: Rust `sealbox` (X-Wing HPKE + ChaCha20 + TPM PSK). | `runtime/crypto/pqc_envelope_v3.coax` (`OA3E`, `#authority`, 0 mutants): **X25519 + ML-KEM-768/1024**, **BLAKE3-Keyed 32B key commitment**, streaming `XChaCha20-Poly1305-CTX` / `AES-256-GCM` with `be64(k) + is_final`, optional `Ed25519 + ML-DSA-65/87` signatures; plus `coax/lib/crypto/pqc_envelope.coax` and PQ TLS (`X25519MLKEM768` in `coax/platform/tls-native.c`). | **Already surpasses both tracks** on PQ + key commitment. Needs TPM/SE PSK binding + power-of-2 padding. |
| **Stateless Blind Relay** | Centralized Go coordinator in SEV-SNP CVM (plaintext by default; blind mode bolted on via 17-step JWS dance). | `docs/agent-q/CLOUD_GPU_TUNNEL_SPEC.md` (`#14415` OpenTunnel Synthesis) + `apps/daemon/host-tunnel.coax` + Nostr `NIP-ATT` (`30203`) / `NIP-PYLON` (`30200`). | **Zero-DB, zero-plaintext relay** already shipped; clients verify endpoints directly without a trusted coordinator. |
| **Attestation Contracts & Client Verifier** | Proprietary JSON/WebSocket protocol; separate Go verifier for App Attest and Rust `tpmattest` for Pluton TPM. | `protocols/nostr/nips/openagents/NIP-ATT.md` (`3202` release, `3203` independent rebuilds, `30202` rollback-safe head, `30203` endpoint), `coax/lib/nostr/att.coax` (`#authority`), `runtime/agent/q_split_routing.coax` (`q_split_admit_cloud_attestation`, `#14414`). | **Client-computed trust ladder** & rollback-protected release heads already specified and partially in pure Coax (`att.coax` needs signature/cert-chain verifiers wired in). |
| **Encrypted Prefix / L3 SSD Cache** | `DBK3` (Swift, AES-256-GCM, SE-wrapped KEK, zero token IDs on disk, APFS UUID pin, 25h write budget). | `psionic/lib/cache-security.coax` (`#authority`, `PSQ4ENC2`: HKDF-SHA256 per-tenant salt + 4 KiB XChaCha20-Poly1305), `psionic/lib/l3-cache.coax` (2,048-tok salted chained SHA-256 + 24-bucket SSD P/E ring `PSL3RNG1`), `psionic/platform/psionic-serve-security.h` (`--zdr`, `0700`/`0600`, `psionic_wipe_and_unlink`). | **Device-agnostic core already shipped (`#1193`, `#1196`).** Needs zero-token-ID envelopes, hardware-wrapped KEKs, and `O_NOFOLLOW`/`O_NONBLOCK`. |
| **Multi-Node Sealed Collectives** | 4-repo MLX fork (`mlx-c#15`: `all_sum_sealed`, `reduce_scatter_sealed`, `all_gather_sealed` over Thunderbolt JACCL). | `psionic/lib/peer/link.coax` (XChaCha20-Poly1305 directional peer framing), `psionic/lib/serve-split.coax` (`dg-split-v1` PD snapshots), Coax GPU compute backends (`--metal`, `--cuda`, SPIR-V). | **Ready to unify in pure Coax** across Metal, CUDA, ROCm, and TPU with zero third-party forks. |
| **Signed Releases & Weight Integrity** | Mac: `SEC-007` fail-open weight hashes. Halo: DSSE + tlog + `dm-verity` over 18.6 GB `models.erofs`. | `psionic/lib/peer/executor-release.coax` (dual classical BIP-340 + PQ `ML-DSA-65`/`SLH-DSA` signed manifests), `PirateFace` BEP 52 Merkle piece-verified distribution (`#14370`), Surgical LoRA manifests (`#14548`). | **Ready for fail-closed Merkle weight + LoRA root binding** directly into endpoint attestation. |
| **Compute Integrity Verification** | Admitted non-goal (`encryption.md:106`). | `coax/lib/compiler/strict-math.coax`, `psionic/lib/peer/audit.coax` (Ch 195), `psionic/lib/peer/executor-audit.coax`, `IR7 #1199` sampled top-128 Pylon logit audit (`783ffd3e`, `~1.03×` overhead). | **Unique OpenAgents advantage:** proves both *who ran the model* and *that the logits match*. |
| **Memory & Secret-Flow Safety** | Manual `memset_s` on 2 Swift buffers; GPU buffers unzeroed (`TB-003`/`TB-007`). | `coax/lib/crypto/{secret-flow,secret-types,erasure,zeroize,zeroize_large}.coax`, `coax/src/lease.cpp` (`#lease`), `coax/src/effects.cpp` (`#effects`), `coax/src/emit_c.cpp` (`--freestanding`, `--bpf`, `--metal`, `--cuda`). | **Compiler-level control** over both host regions and GPU kernel epilogues. |

---

## 5. Architecture: Device-Agnostic Confidential Inference Built Into Psionic + Coax (`psionic-conf`)

```mermaid
flowchart TD
    C["Client / Agent Q / OpenAgents Desktop, Web, iOS, CLI<br/>(@coax/nostr/att + runtime/crypto/pqc_envelope_v3 OA3E)"]
    R["Untrusted Transport<br/>Stateless Zero-DB OpenTunnel Relay OR Nostr NIP-ATT / NIP-PYLON"]

    subgraph NODE ["Single Static Coax + Psionic Binary (psionic-*-serve --confidential)"]
        direction TB
        H["OS / Appliance Hardening Layer<br/>macOS: Hardened Runtime + PT_DENY_ATTACH + SIP<br/>Linux Appliance: Coax --freestanding PID-1 + --bpf LSM/seccomp<br/>Cloud/TEE: SEV-SNP / TDX / NVIDIA CC / Confidential Space"]
        ATT["Pluggable Hardware Attestation Adapter (@coax/att)<br/>App Attest v3 | TPM 2.0 Pluton/dTPM | TDX/SEV-SNP | NVIDIA NRAS"]
        E2E["In-Process OA3E Blind Session Engine (#authority, secret-flow audited)<br/>X-Wing (X25519+ML-KEM-768) + optional HW-Key PSK + BLAKE3 Commit + Bucket Padding"]
        LEASE["#lease Plaintext Request Arena (#effects: NO log, NO disk, NO net)<br/>Tokenizer -> Continuous Batching (B >= 1) -> Detokenizer"]
        GPU["Coax-Compiled Device Runtime (Metal 4 | CUDA .ptxb | Vulkan/ROCm | TPU StableHLO)<br/>1. Merkle-verified weights + Surgical --lora digest bound to attestation<br/>2. On-GPU AEAD (ChaCha20-Poly1305 / BLAKE3) for L3 spill & sealed collectives<br/>3. Mandatory GPU Epilogue Kernel: ps_zero_slot_kv_and_act() on slot retirement"]
        L3["Device-Agnostic PSQ4ENC3 L3 Prefix Cache (optional, off in --zdr)<br/>HW-wrapped KEK (SE / TPM2 / TEE) + Zero Token IDs on Disk + O_NOFOLLOW/O_NONBLOCK"]
        AUD["Verifiable Execution Hook (audit.coax + IR7)<br/>Signed blind usage + frames_sha256 + optional sampled top-128 logit commitment"]
    end

    C -->|"1. Verify 3202/30202/30203 -> compute AtLevel<br/>2. Seal prompt to OA3E pk (+ HW PSK)"| R
    R -->|"Ciphertext + routing AAD only"| E2E
    H -.->|"Enforces process / kernel isolation"| NODE
    ATT -->|"Binds OA3E pk + model/lora Merkle root into quote"| E2E
    E2E --> LEASE
    LEASE --> GPU
    GPU <-->|"Encrypted KV chunks"| L3
    GPU --> AUD
    AUD -->|"Sealed padded chunks + signed receipt"| E2E
    E2E --> R
    R --> C
```

Below are the **eight concrete architectural pillars** unlocked specifically because both `Coax` and `Psionic` are written in the same language under our compiler's control.

---

### Pillar 1: Blind-First `OA3E` In-Process Sealing + Hardware-PSK Binding (Zero Plaintext Coordinator)

Instead of Darkbloom's two-track crypto split (NaCl Box with a plaintext coordinator on Mac vs Rust `sealbox` on Halo), embed `runtime/crypto/pqc_envelope_v3.coax` (`OA3E`) directly inside `psionic-*-serve` as a native `#authority` transport listener (`--confidential`):

1. **Always Blind to Intermediaries:** Every request is sealed directly from the client to the Psionic process's ephemeral in-memory hybrid keypair (`X25519 + ML-KEM-768`, suite `0x0201`, or `ML-KEM-1024`, suite `0x0202`), with routing/billing bounds (`model_merkle_root`, `lora_sha256`, `max_tokens`, `prompt_token_bound`, `cache_policy`, `zdr_required`, `request_id`, `session_id`) bound as `OA3E` AAD. Relays (`OpenTunnel` `#14415` or Nostr `NIP-PYLON`) route purely on AAD metadata and never hold decryption keys.
2. **Adopt Halo's Strongest Cryptographic Trick — Hardware-Bound PSK Mode (`OA3E` Flag `0x0004`):**
   - Extend `OA3E` with an optional hardware-bound ECDH PSK input (matching `darkbloom-halo-repro`'s `seal_request_bound`): the client performs an ephemeral P-256 ECDH with the endpoint's hardware-resident key (Apple Secure Enclave on macOS/iOS, TPM 2.0 PCR-policy-locked P-256 key on Linux/Windows, or TEE sealing key on TDX/SEV-SNP) and mixes the resulting 32-byte shared secret into `OA3E`'s BLAKE3/HKDF key schedule.
   - **Security payoff:** Even if a forensic attacker later extracts the running process's RAM and obtains the software `X25519 + ML-KEM-768` private key, **recorded ciphertext transcripts cannot be decrypted without live hardware-enclave access under the exact attested PCR/entitlement posture**.
3. **Adopt Halo's Traffic-Analysis Padding + Darkbloom's Sealed Stream Accounting:**
   - Pad streamed `OA3E` response frames (or token batches) to configurable size buckets (e.g., 256 B / 1 KiB per SSE flush for interactive text, or 256 KiB power-of-2 buckets for media/bulk outputs) to blunt token-length fingerprinting.
   - Adopt Darkbloom's `frames_sha256` + `sealed_usage_sha256` + hardware-signed `blind_usage` / opaque `blind_refusal` receipt contract (`protocol-messages.md:1627–1675`) so billing and dispute resolution work over `NIP-PYLON` / `NIP-X402` without exposing prompt/output plaintext or leaking specific post-decrypt refusal details.
4. **Zero Cross-Language Serialization Drift:** Both client (desktop/web/CLI compiled from Coax or verified against Coax JCS vectors) and server (`psionic-*-serve`) execute the **exact same `#authority` `coax/lib/nostr/jcs.coax` and `pqc_envelope_v3.coax` code**, eliminating Swift/Go/Rust JSON canonicalization bugs (`U+2028`, map key ordering) by construction.

---

### Pillar 2: Unified Pluggable Attestation Adapter (`@coax/att`) Behind `NIP-ATT`

Complete `coax/lib/nostr/att.coax` (which already implements `#authority` release/head/endpoint parsing, rollback checks, and binding recomputation) into a device-agnostic pure-Coax verifier and provider-side adapter suite:

- **One Canonical Binding Formula Across All Hardware:**
  $$\text{binding} = \text{SHA-256}\Big(\texttt{"openagents.att.v2\textbackslash 0"} \parallel \text{endpoint\_pk} \parallel \text{oa3e\_pub\_hash} \parallel \text{hw\_psk\_pk} \parallel \text{release\_id} \parallel \text{model\_merkle\_root} \parallel \text{lora\_sha256}\Big)$$
  Notice the crucial addition over both Darkbloom and `NIP-ATT` v1: **`model_merkle_root` and `lora_sha256` enter the hardware-quoted binding directly**, binding *not just the executable* but the exact model weights and hot-swapped Surgical LoRA (`#14548`) into the hardware quote.
- **Pluggable Verification Modules (Powered Directly by Coax Open Issues `#6`–`#11`):**
  - **Apple App Attest v3 + SE (`hardened-os`):** Uses Coax's existing `cbor.coax`, `p256_ecdsa.coax` (accelerated by `coax#10`), and X.509 cert-chain parsing against Apple's App Attest Root CA.
  - **TPM 2.0 + TCG Event Log (`measured-appliance`):** Port `darkbloom-halo-repro`'s pure-verification logic (`ekchain`, `credential`, `quote`, `eventlog`, `boundkey`) into `#authority` Coax using `p256_ecdsa.coax`, `rsa_verify.coax`, and `P-384` (from `coax#10`) — supporting AMD Pluton, Intel PTT, and discrete Infineon/Nuvoton TPM 2.0 chips on any Linux/Windows host.
  - **Intel TDX / AMD SEV-SNP (`tee`) & NVIDIA CC NRAS (`tee-gpu`) & GCP Confidential Space (`tee-cloud`):** Pure-Coax quote/report + RS256/ES384 JWT signature verification (upgrading `coax/lib/nostr/att.coax`'s missing step 3 and wiring into `runtime/agent/q_split_routing.coax:q_split_admit_cloud_attestation` from `#14414`).
- **Decentralized Release Transparency (`3202` + `3203` + `30202`):** Unlike Darkbloom's centralized coordinator binary-hash database (`A-011`), `NIP-ATT` publishes signed release manifests (`3202`), independent third-party rebuilds (`3203`), and rollback-monotonic release heads (`30202`) over Nostr + RFC 9162 transparency checkpoints — verified locally by every client.

---

### Pillar 3: Compiler-Enforced Host & GPU Memory Hygiene (Closing Darkbloom's `TB-003` & `TB-007`)

This is the single cleanest example of what owning **both** the language compiler (`Coax`) and the GPU ML engine (`Psionic`) gives us that an MLX-based Swift wrapper cannot match.

#### 3.1 Host-Side `#lease` + `#effects` Plaintext Quarantine
In `d-inference`, plaintext prompts pass through Swift `String`, Foundation `JSONDecoder`, C++ `mlx-swift-lm`, and tokenizer wrappers, making exhaustive zeroization impossible. In Coax + Psionic:
1. **Scoped `#lease` Request Arena (`coax/src/lease.cpp`):** Each incoming request decrypts into a fixed, pre-allocated request arena bound to a `#lease` block. Coax's borrow/lease checker statically forbids views of decrypted prompt bytes, token IDs, or output buffers from escaping into global/static storage or outliving the request.
2. **Compile-Time `#effects(...)` Information-Flow Firewall (`coax/src/effects.cpp`):** The request-handling pipeline (`decrypt -> tokenize -> schedule -> detokenize -> seal`) carries an explicit `#effects` boundary that **excludes** filesystem writes, logging, telemetry, and arbitrary network I/O. An agent or contributor literally **cannot compile** a debug `printf` or telemetry hook that touches a leased prompt buffer.
3. **Guaranteed `defer` Volatile Zeroization (`coax/lib/crypto/zeroize.coax` / `zeroize_large.coax`):** Every request arena exit (normal completion, cancellation, error, or blind refusal) executes a compiler-emitted volatile wipe barrier before returning the slab to the pool.
4. **Static Constant-Time Audit (`coax/lib/crypto/secret-flow.coax`):** All `OA3E` decap/seal/open and key-derivation procedures run through Coax's own static secret-flow analyzer, rejecting secret-dependent branches (`SC_BRANCH`), table indices (`SC_INDEX`), variable shifts (`SC_SHIFT`), and vartime calls (`SC_VARTIME`).

#### 3.2 GPU-Side Zeroization Epilogue Kernels (Fixing Darkbloom's Unzeroed GPU Buffers)
Recall Darkbloom's `threat-model.yaml` `TB-007` admission: *"Residual inference data from one consumer may be readable by a subsequent consumer's batch if MLX reuses allocations."* Psionic today similarly zeroes GDN/SSM/draft buffers in `qwen4_session_reset()` (`qwen4-metal.c:5729`), but does not yet scrub paged attention KV blocks, scratch activation slabs, or logit buffers across Metal, CUDA, and TPU.

Because Coax compiles Psionic's GPU kernels directly (`--metal`, `--cuda`, SPIR-V, StableHLO), Psionic can enforce **deterministic device-side memory hygiene** across every backend:

- **Dedicated `ps_zero_slot_state` Device Kernel:** On slot retirement, cancellation, or `--zdr` request completion, enqueue a Coax-compiled vectorized `uint4` zero-fill kernel (`am_store_u32x4` / `cu_st_u32x4`) on the **exact same GPU command buffer / CUDA stream / TPU HLO executable** as the final decode step, overwriting:
  1. Every paged KV block owned by the retiring slot (`slot_page_table[0..n_pages]`) when `cache_policy == memory_only` or `--zdr` is active.
  2. All recurrent states (`gdn_ssm_buf`, `gdn_conv_buf`, `ple_conv_buf`, `mtp_h_nextn`).
  3. The slot's intermediate activation scratchpad and output logit row.
- **Measured Performance Cost:** Zeroing a 128 MiB per-request KV+activation footprint at modern unified/HBM bandwidth (Apple M4/M5 Max/Ultra: 400–819 GB/s; RTX 5090/Pro 6000: 1,792 GB/s; H100/TPU v6e: 1,600–3,350 GB/s) takes **0.04 ms to 0.32 ms** — completely negligible compared to a single decode step, while **completely eliminating cross-tenant GPU slab residue** under `IR3 #1195` continuous batching (`B > 1`)!
- **Slot-Indexed Batch Isolation (`B > 1`):** Under `psionic#1195` multi-slot continuous batching, enforce Coax `#authority` page-table disjointness (`serve-pages.coax`) + per-slot bounds guards so slot $i$ can never read KV pages belonging to slot $j$, and verify with `#forall` proofs that retiring slot $i$ zeroes all pages before returning them to the free list.
- **Immediate GPU Cancellation Fence:** Darkbloom admits (`TB-007`) that cancellation waits for an active GPU forward pass to finish. Because Psionic owns the command-buffer / CUDA-graph submission loop directly, checking an atomic cancel word between layer groups (or inside persistent decode kernels) terminates cancelled confidential requests in **< 2 ms** and immediately triggers `ps_zero_slot_state`.

---

### Pillar 4: Device-Agnostic `PSQ4ENC3` L3 Prefix Cache & GPU-Resident AEAD Offload

Psionic already has `#authority` `psionic/lib/cache-security.coax` (`PSQ4ENC2`: HKDF-SHA256 tenant isolation + 4 KiB XChaCha20-Poly1305) and `psionic/lib/l3-cache.coax` (2,048-token salted chained SHA-256 + 24-bucket SSD P/E endurance ring `PSL3RNG1`). Combining our existing base with Darkbloom's strongest `DBK3` ideas — and pushing **past** Darkbloom using Coax GPU codegen — yields `PSQ4ENC3`:

1. **Zero Token IDs on Disk (DBK3 Lesson, Generalized):** Replace any stored prompt token arrays in `.q4p` / L3 checkpoints with a keyed `BLAKE3-Keyed(K_lookup, "psionic-l3-prefix-v3" || tokens)` digest and zeroed MTP token rows, verified and rebuilt from the incoming prompt on restore. Filenames use truncated keyed `BLAKE3` tags so disk observers cannot link turns or infer shared prefixes across tenants.
2. **Device-Agnostic Hardware KEK Hierarchy:**
   - **macOS / iOS:** Secure Enclave ECIES-wrapped KEK in Keychain with generation retirement (dropping old generations on upgrade for instant cryptographic purge).
   - **Linux / Windows (TPM 2.0):** `TPM2_Seal` KEK locked to the measured boot PCRs (impossible to unwrap after rebooting into a non-attested OS!).
   - **Cloud TEE (TDX / SEV-SNP):** Hardware-derived sealing key (`MSG_KEY_REQ` / TDX `TDG.MR.REPORT` sealing key) or ephemeral RAM-only KEK (default for `--zdr`).
   - **OS Filesystem Hardening:** Port `O_NOFOLLOW` + `O_NONBLOCK` descriptor-relative opens and volume-UUID pinning into `psionic/platform/psionic-serve-security.h` across POSIX/Linux/macOS/Windows.
3. **Coax Superpower — GPU-Resident AEAD for L3 Offload & PCIe Bounce Protection:**
   - Because Coax compiles `chacha20_poly1305` / `aes_gcm` / `blake3` from single-source Coax to `--metal`, `--cuda`, and SPIR-V, Psionic can run **chunked XChaCha20-Poly1305 encryption and decryption directly on the GPU** before DMA-copying L3 KV checkpoints out of VRAM (and immediately after DMA-copying them back in)!
   - **Why this matters:**
     - **Throughput:** Encrypting a 64 MiB KV checkpoint on-GPU at hundreds of GB/s takes **< 0.5 ms** instead of burning 8–16 CPU cores and saturating host RAM bandwidth during `IR4` Skip-DRAM L1↔L3 streaming (`#1196`).
     - **Security:** Plaintext KV tensors **never pass through host CPU RAM or PCIe DMA bounce buffers in the clear** during SSD offload! On NVIDIA Confidential Computing GPUs (where GPU VRAM is hardware-isolated), this keeps KV state encrypted everywhere outside GPU silicon; on non-TEE GPUs, it still eliminates unzeroed host-RAM plaintext copies entirely.

---

### Pillar 5: Device-Agnostic Sealed Collectives (`ps_sealed_collective`) Without a 4-Repo MLX Fork

Darkbloom's `Layr-Labs/mlx-c#15` (`all_sum_sealed`, `reduce_scatter_sealed`, `all_gather_sealed`) proves that multi-node consumer clusters (e.g., two Macs over Thunderbolt 5, two RTX 5090 workstations over 100GbE/RoCE, or multi-node pipeline-parallel Pylons) need **authenticated, replay-proof encrypted tensor collectives** — because cleartext RDMA/TCP leaks intermediate activations across the wire.

With Coax + Psionic, we avoid maintaining four forked framework repositories:
- Build **`psionic/lib/sealed-collective.coax`** (`#authority`, 0 mutants) directly atop `psionic/lib/peer/link.coax` + `psionic/lib/serve-split.coax` + Coax's GPU compute AEAD kernels:
  - **Mutual Attested Link Handshake:** Both ranks verify each other's `NIP-ATT` endpoint evidence (or out-of-band 6-digit SAS pairing code for local multi-box clusters), run an ephemeral `OA3E` (`X25519 + ML-KEM-768`) key agreement, and pin the peer's hardware identity + exact `model_merkle_root` + build digest before admitting any tensor traffic.
  - **Deterministic Record Binding:** Every collective record (`all_sum`, `reduce_scatter`, `all_gather`, or `IR7` asymmetric L0–20 Prefill→Decode KV handoff!) binds `(membership_epoch, plan_id, batch_ordinal, op_kind, layer_idx, rank_src, rank_dst, shape, dtype, chunk_idx, directional_seq)` as AEAD AAD. Any replay, truncation, wrong scope, or 1-bit tamper immediately fences the session with zero plaintext fallback.
  - **Transport-Agnostic Execution:** The exact same Coax protocol runs over Thunderbolt/RDMA (Apple Silicon), NVLink/UCX/RoCE/TCP (NVIDIA CUDA), ROCm RCCL/TCP (AMD Halo), and TPU ICI/gRPC — with GPU-side AEAD keeping encryption off the CPU critical path.

---

### Pillar 6: Full OS-Level Control via `OpenAgents OS` (`~/work/openagents-os`)

Earlier sections asked how far owning **Coax + Psionic** takes us as a userspace/runtime stack. Auditing **`~/work/openagents-os` (`OpenAgentsInc/openagents-os` @ `289089a`, where all 17 epic issues `#1`–`#17` are already implemented and verified on real hardware)** reveals that owning the **operating system itself** unlocks three distinct, non-Apple confidential execution options that neither Darkbloom Mac nor Darkbloom Halo can match.

#### 6.1 Option A — Zero-Linux UEFI Bare-Metal Confidential Appliance (`openagents-os-bare`)
`openagents-os-bare` (`bare/`, issues `#5`, `#6`, `#7`, `#8`, `#16`) already boots straight from UEFI (`BOOTX64.EFI`) into Ring-0 freestanding Coax (`coax c --freestanding`) with **zero Linux kernel, zero Windows, zero systemd, zero glibc, zero CUDA runtime, zero shell, and zero SSH** — driving physical NVIDIA Ampere (`GA10x`) and Ada (`AD10x`, verified on RTX 4080) silicon via a pure-Coax GSP-RM driver (`bare/drivers/nvidia_gsp/`) and running full `Qwen4-35B-A3B` (`Q4_K_M`, 3-tier VRAM/RAM/NVMe streaming) + Ring-0 HTTP/SSE (`bare/llm/qwen4_bare.coax`, `bare/drivers/net/`).

Pairing `openagents-os-bare` with `OA3E` + TPM 2.0 attestation unlocks a **`measured-bare-metal` tier** with properties impossible on any Linux- or macOS-hosted runtime:

1. **Literal Access-Path Non-Existence (~1,000×–10,000× TCB Collapse vs Darkbloom Halo):**
   - Darkbloom Mac asks macOS's kernel (`SIP` + `PT_DENY_ATTACH`) to deny root; Darkbloom Halo boots a **9.404 GB** Debian + Linux + systemd + ROCm + `llama.cpp` `root.erofs` image.
   - `openagents-os-bare` has **no multi-user OS, no root shell, no syscall table, no `ptrace`, no `/proc`, no loadable kernel modules, and no other process**. The entire OS + GPU driver + NIC stack + `OA3E` crypto + Psionic engine is a single signed, UEFI-measured PE32+ `BOOTX64.EFI` binary (**~few MB**) measured directly into TPM 2.0 PCR 4 & PCR 7!
2. **Hardware Page-Table (`CR3` + `GMMU v2`) & IOMMU Key Isolation:**
   - Because Ring-0 Coax directly owns both the x86_64 4-level CR3 page tables (`bare/boot/efi_entry.c`) and the 48-bit NVIDIA GMMU v2 page tables (`bare/drivers/nvidia_gsp/gmmu_v2.coax`), `OA3E` private keys and host prompt buffers can reside on **CPU-only physical pages never mapped into GMMU aperture 2 (sysmem) or NIC DMA rings**, while Intel VT-d / AMD-Vi IOMMU locks PCIe bus mastering exclusively to the GPU and NIC. Neither a rogue Thunderbolt peripheral nor a compromised NIC DMA descriptor can read host secrets.
   - Between requests, Ring-0 Coax issues a direct hardware `0xC7B5` DMA Copy Engine fill to zero VRAM KV/activation regions deterministically, and wipes all conventional RAM on reboot/fault.
3. **Statically Audited GPU Machine Code (`.coaxgpu` + `sass-audit-policy.coax`):**
   - Unlike Darkbloom Mac (opaque compiled Metal shaders) or Darkbloom Halo (opaque ROCm/`llama.cpp`), `openagents-os-bare` packs every Psionic kernel into a SHA-256-pinned `.coaxgpu` blob whose raw 128-bit `SM86`/`SM89` SASS instructions are statically verified by `#authority` `core/policy/sass-audit-policy.coax` (checked against `nvdisasm`) before launch — closing runtime JIT/shader-cache tampering completely.
4. **Zero-Repartition Dual-Boot Serving (`bootctl set-oneshot`):**
   - Using `docs/DUAL-BOOT-AND-MIGRATION.md`'s existing `bootctl set-oneshot` mechanism, any idle PC/workstation can reboot cleanly into signed `BOOTX64.EFI` (`openagents-os-bare` confidential serving mode), take the owner's ordinary OS completely offline, measure `BOOTX64.EFI` + `.coaxgpu` + `COAX-MODEL-DATA` Merkle root into TPM 2.0 PCRs (binding the `OA3E` hardware-PSK key to that exact PCR state), and serve attested Pylon traffic until rebooted back.

#### 6.2 Option B — Daily-Driver Hardened Linux Workstation (`openagents-os-linux`, Profile B)
Darkbloom Mac's killer consumer UX is **"Both, me first"** — letting a Mac owner keep using their workstation normally while serving confidential inference in the background, enforced by macOS SIP + Hardened Runtime + `PT_DENY_ATTACH`. Ordinary desktop Linux cannot do this safely because root can trivially bypass userspace hardening.

**`openagents-os-linux` (`linux/`, issues `#2`, `#4`, `#9`, `#10`, `#11`, `#12`, `#14`, `#17`) already built the exact Linux equivalent of macOS SIP + Hardened Runtime + App Attest:**

1. **Linux "SIP Runtime Immutability" (`openagents-os-image.nix`):**
   - Already ships immutable A/B `image.repart` (`tmpfs` `/`, read-only `/nix/store`, signed `systemd-sysupdate` A/B upgrades + boot-counted rollback), **zero `setuid`/`setgid` binaries**, `security.sudo.enable = false`, `kernel.unprivileged_userns_clone = 0`, locked `systemd-boot` `loader.conf` (`editor no`, `auto-entries no`, `auto-firmware no`), TPM2-encrypted LUKS2 `/home`, no listening `sshd`, and **`CONFIG_SECURITY_LOCKDOWN_LSM=y` + `CONFIG_LOCK_DOWN_KERNEL_FORCE_INTEGRITY=y` + `CONFIG_MODULE_SIG_ALL=y`**.
   - Upgrading the confidential profile's kernel flag one notch from `lockdown=integrity` to **`lockdown=confidentiality`** (which blocks `/dev/mem`, `/dev/kcore`, `kexec`, `bpf_probe_read` of kernel memory, and unsigned kernel modules) + signed UKI + TPM2 PCR-sealed `OA3E` hardware-PSK keys creates a **Linux Runtime Immutability property analogous to Darkbloom's Theorem 1**: even an administrator cannot disable lockdown or load an unsigned module without rebooting into a different kernel/UKI, which changes TPM PCR 4/7/9 and causes the TPM to refuse unwrapping the `OA3E` key!
2. **Coax `--bpf` Kernel Enforcement (`linux/bpf/oa-lsm.coax` & `oa-sched-ext.coax`, `#12`):**
   - `oa-lsm.coax` already compiles `#authority` `core/policy/lsm-policy.coax` into Linux BPF-LSM hooks (`lsm/file_open`, `lsm/bprm_check_security`, `lsm/socket_connect`).
   - Adding two hooks for the `psionic-conf` domain — **`lsm/ptrace_access_check`** (unconditionally denying `ptrace` / `process_vm_readv` against the confidential Psionic PID, Linux's kernel-enforced `PT_DENY_ATTACH`) and **`lsm/file_open` blocking `/proc/<psionic-pid>/mem`** + locking BPF program detachment — enforces Hardened Runtime isolation directly inside the Linux kernel from mutation-tested Coax!
   - Simultaneously, `oa-sched-ext.coax` (`sched_ext` BPF scheduler) guarantees 16.6 ms interactive compositor frames and local user priority over background Pylon serving — unlocking **true "Both, me first" confidential serving on Linux workstations**.
3. **TPM2-Isolated `oa-signer` (`linux/signer/`) & KVM MicroVM / CVM Isolation (`linux/vmm/`):**
   - `oa-signer` already seals Nostr and wallet keys to `/dev/tpmrm0` under a dedicated UID with `explicit_bzero` and `#authority` `signer-policy.coax` (`0` mutants), and can directly host `NIP-ATT` hardware-PSK ECDH operations.
   - `oa-vmm.coax` already spawns sub-1.5s KVM microVMs over `AF_VSOCK` + SSRF-blocking `oa-egress-proxy.coax` + `VirtioFS` secret masking — isolating untrusted agent workrooms/Pylon jobs from Domain 0, and cleanly upgrading into **AMD SEV-SNP / Intel TDX Confidential VMs** on TEE-capable hosts.

#### 6.3 Option C — Formally Verified Microkernel Key Custody (`M7 / seL4 Microkit`, `#13`)
Even on hardened Linux Domain 0 (Profile B), the ~30M-LOC Linux kernel remains in the TCB of `oa-signer` and in-process encryption keys. `openagents-os/docs/SEL4-STUDY.md` (`research/sel4/`) **already proved and live-booted a working seL4 Microkit 2.4.0 prototype** running native freestanding Coax (`coax c --freestanding --no-float`, zero libc, zero Linux):
- **`oa_signer` PD (`301.2 KiB` ELF):** Runs `signer-policy.coax` (`#authority`, 0 mutants) + constant-time `@coax/crypto/*` with its private key vault unmapped from every other domain by static CapDL capability proofs (`> 1,000×` TCB reduction: `~21.5k LOC` total vs `> 30M LOC` Linux; `~2–5 µs` projected bare-metal IPC).
- **Confidential Inference Unlock:** Hosting `OA3E` long-term attestation identity, hardware-PSK unwrapping, and `NIP-ATT` key custody inside an seL4 Protection Domain (alongside Linux via an IOMMU/SMMU hypervisor split, or directly mediating a bare-metal Psionic PD) prevents **even a full Linux Domain 0 kernel LPE** from exfiltrating long-term attestation or session-sealing keys!

#### 6.4 Honest Hardware Boundary: What OS Control Unlocks vs What Still Needs Silicon TEEs
Controlling the OS via `openagents-os` **dramatically shifts the security curve** on non-Apple hardware, but we must keep the physical threat model crystal clear:

| Hardware Form Factor Running `openagents-os` | What OS Control Defeats | What Remains Vulnerable (Honest Limit) |
| :--- | :--- | :--- |
| **Unified-Memory / Soldered-RAM SoC** (e.g., AMD Strix Halo, NVIDIA DGX Spark, ARM SoCs) running **`openagents-os-bare`** or **`openagents-os-linux` (`lockdown=confidentiality`)** | Root software access, debuggers, kernel modules, `/dev/mem`, IPC snooping, mutable rootfs, shader/JIT tampering, and (on `bare`) **the entire 30M-LOC Linux kernel TCB** | UEFI/SMM + GPU GSP firmware; physical memory probing requires destructive SoC package/interposer attack — **matching or exceeding Apple PCC / Darkbloom Mac's security posture on non-Apple silicon!** |
| **Discrete PCIe GPU + Socketed DDR5 Desktop** (e.g., consumer RTX 4080/5090 PC) running **`openagents-os-bare`** or **`openagents-os-linux`** | Every **software** attack by a malicious root owner (zero shell/SSH/ptrace/modules; TPM2 PCR-sealed keys; audited `.coaxgpu` SASS) | **Physical hardware attacks:** an adversarial owner with physical custody can attach a DDR5 DIMM interposer or PCIe x16 bus sniffer to read plaintext DRAM / GPU transfers. Physical-bus immunity on discrete GPUs still requires **AMD SEV-SNP / Intel TDX + NVIDIA Confidential Computing** (`tee-gpu` / `tee-cloud`). |

#### Summary Comparison: Darkbloom Halo Appliance vs `OpenAgents OS` Confidential Modes

| Metric / Component | Darkbloom Halo (`darkbloom-halo-repro`) | `openagents-os-linux` (Profile B, Daily Driver) | **`openagents-os-bare` (Profile A, Zero-Linux)** |
| :--- | :--- | :--- | :--- |
| **Userspace / OS TCB** | **9.404 GB `root.erofs`** (Debian + systemd + Python + ROCm + `llama.cpp`) | Immutable A/B NixOS (`tmpfs` `/`, RO `/nix/store`, zero setuid, `lockdown=confidentiality`, stripped kernel) | **~few MB static PE32+ `BOOTX64.EFI`** (zero Linux, zero systemd, zero libc, zero shell/SSH) |
| **Kernel Access-Path Lock** | No SSH/shell in rootfs (normal Linux OS offline) | `lockdown=confidentiality` + **Coax `--bpf` `oa-lsm.coax`** (`ptrace` & `/proc/mem` denial) + `oa-sched-ext.coax` | **No OS kernel/syscalls/processes exist**; Ring-0 Coax directly owns CR3 + GMMU v2 + IOMMU |
| **Daily-Driver ("Both, Me First")?** | No (dual-boot offline only) | **Yes** (`oa-compositor` + `oa-sched-ext` + KVM microVMs) | Dual-boot via `bootctl set-oneshot` (dedicated max-security serving mode) |
| **GPU Kernel Integrity** | Opaque ROCm / `llama.cpp` | Signed `/nix/store` + Merkle weights | **`.coaxgpu` SHA-256 pack + `#authority` `sass-audit-policy.coax` static SASS verification** |
| **Key Custody & Attestation** | Rust `tpmdev` + Pluton TPM 2.0 | TPM2-sealed `oa-signer` (+ **optional M7 seL4 PD**, `301 KiB`, `> 1,000×` TCB cut) | UEFI Secure Boot + TPM 2.0 PCR 4/7 + hardware-only CR3/GMMU unmapped key pages |
| **Independent Rebuilds (`NIP-ATT` `3203`)** | Heavy multi-GB Debian container build | Reproducible Nix flake + signed `systemd-sysupdate` A/B manifests | Tiny deterministic single-binary PE32+ + `.coaxgpu` build |

---

### Pillar 7: Fail-Closed Merkle Weight & Surgical LoRA Binding (Closing Darkbloom's `SEC-007`)

Darkbloom's `threat-model.yaml` notes that weight hashes are fail-open (`SEC-007`) and model weights sit mutable in `~/.cache/huggingface`. OpenAgents already has the exact building blocks to close this completely:

1. **BEP 52 / BLAKE3 Merkle Weight Verification (`PirateFace` `#14370` + `coax#11`):** Every GGUF / Safetensors weight file is addressed by its content-addressed Merkle root (`model_merkle_root`). `psionic-*-serve` verifies every page/block hash as weights are mapped/streamed into pinned RAM/VRAM (never trusting an unverified directory scan), and pins the verified weights read-only (`mlock` / `PROT_READ` / `dm-verity`).
2. **Surgical LoRA Adapter Binding (`#14548` & `psionic#1212`):** When a hot-swappable attention-only Behavioral Surgery LoRA (`~30–100 MiB`) is mounted via `--lora`, its `adapter_sha256` and `base_model_sha256` are folded into the attested endpoint's `binding` and `OA3E` request AAD. A malicious provider cannot silently swap in an adversarial, censored, or poisoned LoRA without invalidating the attestation quote and every request's AEAD AAD.
3. **Dual Post-Quantum Release Signing (`psionic/lib/peer/executor-release.coax`):** Signed manifests require **both** classical BIP-340 Schnorr and post-quantum `ML-DSA-65` / `SLH-DSA-SHA2-128s`, refusing downgrade to classical-only manifests under `ER_POLICY_REQUIRE_HYBRID_V2`.

---

### Pillar 8: Verifiable Compute Integrity on Top of Privacy (Closing Darkbloom's Attestation Gap)

Darkbloom candidly states (`encryption.md:106`): *"No inference result is proven correct merely by attesting its executable."* Even inside a genuine hardened process, bugs, thermal bit-flips, or subtle runtime flags can degrade output quality, and on `open` or `hardened-os` nodes a client still wants economic/cryptographic assurance that the claimed model actually ran.

Psionic + Coax already built the primitives to pair **confidentiality** with **verifiable compute**:

1. **Deterministic & Batch-Invariant Numerical Profiles:** Combine `coax/lib/compiler/strict-math.coax` (fixed CPU transcendental math) with an opt-in batch-invariant GPU kernel flag in Coax's Metal/CUDA codegen (analogous to Layr-Labs' `MLX_QMV_BATCH_INVARIANT` in `mlx#41`, ensuring `batch=1` and `batch=N` produce identical reduction trees).
2. **Encrypted Execution Commitments & Sampled Top-128 Logit Audit (`psionic/lib/peer/audit.coax` + `IR7 #1199`):**
   - For non-blind / auditable Pylon traffic, `IR7` (`783ffd3e`) already performs **sampled top-128 logit verification** at `~1.03×` overhead.
   - For **blind / confidential (`OA3E`) traffic**, privacy forbids handing a user's prompt to a random third-party auditor. Instead, `psionic-conf` supports two privacy-preserving integrity modes:
     - **Client-Owned Spot-Check Receipts:** The provider includes an encrypted `logit_commit` (SHA-256 over the top-128 logits at client-chosen positions, sealed inside `OA3E` to the client only) inside the hardware-signed `blind_usage` statement. A client (or enterprise gateway) can re-run a sampled 1% of its own prompts on a trusted local/reference box and cryptographically prove any silent model-downgrade fraud!
     - **Honeypot / Synthetic Canary Probes (`#14531`):** Because blind requests hide prompt content from relays and cannot be distinguished from real user prompts before decryption, the Pylon network can dispatch synthetic canary prompts sealed identically via `OA3E` and verify returned `logit_commit` digests against exact ground-truth Psionic runs — slashing or derouting misbehaving nodes without ever touching real user prompts!

---

## 6. Comparative Architecture Matrix

| Dimension | Darkbloom Mac (`d-inference`) | Darkbloom Halo (`halo-repro`) | Tinfoil (Cloud TEE) | **Psionic + Coax (`psionic-conf`)** | **+ `OpenAgents OS` (`bare` / `linux` / `seL4`)** |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Target Hardware** | macOS 27+ Apple Silicon only | AMD Ryzen AI Halo (`gfx1151`) only | Cloud NVIDIA H100/B200 + Intel TDX / SEV-SNP | **Device-agnostic:** Apple Metal 4, NVIDIA CUDA / CC, AMD ROCm/Vulkan, Cloud TPU, CPU | **Full OS-controlled non-Apple silicon:** NVIDIA `GA10x`/`AD10x` bare-metal, Linux workstations, future RDNA3/Blackwell & ARM seL4 |
| **Language / TCB Stack** | Swift + 4 forked MLX C++/Metal repos + libsodium + Go + TS | Rust + Python + Debian (9.4 GB) + systemd + ROCm + `llama.cpp` | Go/Rust + vLLM/SGLang + Linux CVM | **Single language (`Coax`)** compiling wire, crypto, policy, scheduler, `--bpf`, `--freestanding`, and GPU kernels | **Zero-Linux Ring-0 Coax (`~few MB` `BOOTX64.EFI`)** or immutable A/B Linux + **seL4 `301 KiB` `oa_signer` PD** |
| **Wire Encryption** | NaCl Box (`X25519 + XSalsa20-Poly1305`, classical) | RFC 9180 HPKE `X-Wing` (`ML-KEM-768 + X25519`) + TPM PSK + 256 KiB padding | TLS / HPKE to enclave | **`OA3E` (`#authority`):** `X25519 + ML-KEM-768/1024` + BLAKE3 key commit + optional HW-PSK + bucket padding | Same `OA3E` + TPM2 PCR-bound HW-PSK (and seL4-isolated key custody immune to Linux LPEs) |
| **Coordinator / Relay Visibility** | Plaintext by default; blind via 17-step JWS (`blind_protocol: 1`) | Blind relay (`sealbox` AAD) | Blind proxy to enclave | **Blind by construction** (zero-DB OpenTunnel relay `#14415` or Nostr `NIP-ATT`/`NIP-PYLON`) | Same blind relay + Ring-0 NIC stack (`bare/drivers/net/`) or `oa-egress-proxy` SSRF firewall |
| **Trust Model** | Centralized coordinator verdict | Mock coordinator + Pluton TPM + tlog | Tinfoil-verified cloud TEE | **Client-computed `NIP-ATT` ladder** (`open` / `hardened-os` / `measured-appliance` / `tee` / `tee-cloud`) | Adds **`measured-bare-metal`** (zero Linux!) and Linux **`hardened-os`** ("Both, me first" via `lockdown=confidentiality` + `oa-lsm`) |
| **Host Memory Zeroization** | 2 Swift buffers (`memset_s`); tokenizer/String copies unzeroed | Rust `zeroize` in `wire`/`sealbox`; `llama.cpp` C++ unverified | Hardware RAM encryption (TDX/SEV-SNP) | **Coax `#lease` + `#effects` quarantine + `defer zeroize`** + `secret-flow.coax` CT audit | Hardware **CR3 + GMMU v2 unmapped key pages** + IOMMU DMA lock (`bare`) + seL4 CapDL VSpace isolation |
| **GPU Buffer Zeroization** | **None** (`TB-003`/`TB-007` admitted gap) | None (ROCm/`llama.cpp`) | Hardware GPU CC (H100+) | **Coax-compiled `ps_zero_slot_state` epilogue kernels** on Metal/CUDA/SPIR-V/TPU (< 0.5 ms) | Direct hardware **`0xC7B5` DMA Copy Engine VRAM wipe** + statically verified `.coaxgpu` SASS (`sass-audit-policy.coax`) |
| **Encrypted SSD KV Cache** | `DBK3` (AES-GCM, SE KEK, zero token IDs, APFS-only) | Not implemented | RAM-only | **`PSQ4ENC3`** (HKDF + XChaCha20, zero token IDs, SE/TPM/TEE KEK, **on-GPU AEAD offload**) | TPM2-sealed LUKS2 `/home` (`linux`) or raw NVMe `PSQ4ENC3` (`bare`) |
| **Multi-Node Collectives** | 4-repo MLX fork (`all_sum_sealed` over Thunderbolt) | Single-node only | Cloud NVLink / TEE | **Pure-Coax `ps_sealed_collective`** across Thunderbolt, NVLink/RoCE/TCP, TPU ICI | Same pure-Coax sealed collectives directly over Ring-0 `RTL8125`/2.5GbE+ NIC rings (`bare`) or KVM/host links |
| **Weight / LoRA Integrity** | Fail-open (`SEC-007`) | `dm-verity` over 18.6 GB `models.erofs` | Container image measurement | **Fail-closed BEP 52 Merkle root + Surgical `--lora` SHA-256 bound into quote & AAD** | Raw `COAX-MODEL-DATA` Merkle root + `.coaxgpu` SHA-256 bound directly into UEFI/TPM2 PCR attestation |
| **Compute Verification** | None (`encryption.md:106`) | None | None | **Deterministic math + `IR7` top-128 logit commits + blind canary probes** | Same + statically verified GPU SASS (no opaque JIT divergence) |

---

## 7. Phased Implementation Roadmap (Aligned With Active Open Issues)

Every phase below builds directly on existing Coax (`#4`, `#6`–`#13`), Psionic (`#1200`, `#1195`, `#1212`), and OpenAgents (`#14548`, `#14531`) workstreams with `#authority` zero-survivor mutation gates.

### Phase P0 — Immediate Wins Inside `psionic-*-serve` (1–2 Weeks, Zero New Dependencies)
1. **GPU Slot Zeroization Kernels (`psionic/lib/gpu-zero.coax` + `qwen4-{metal,cuda}.c`, `deepseek-{metal,cuda,tpu}-*`):**
   - Implement `ps_zero_slot_kv_and_act()` compiled via Coax `--metal` and `--cuda` (leveraging `coax#4`'s 128-bit vector store / fast-loop hoisting).
   - Wire into `qwen4_session_reset()`, `--zdr` request completion, cancellation paths, and `IR3 #1195` continuous-batching slot retirement.
   - **Verification gate:** Device readback test confirming 100% zeroed KV/SSM/scratch bytes after request retirement on Metal 4 and CUDA with `< 0.5 ms` p99 overhead.
2. **OS Process Hardening Shared Header (`psionic/platform/psionic-process-hardening.h`):**
   - Apply at the very first statement of `main()` in all `psionic-*-serve` binaries when `--confidential` is set: `PT_DENY_ATTACH` + `RLIMIT_CORE=0` + `DYLD_*` env scrubbing + SIP/Secure Boot check on macOS; `PR_SET_DUMPABLE=0` + `RLIMIT_CORE=0` + `LD_PRELOAD` scrubbing + `seccomp-bpf` deny-`ptrace` on Linux; `PROCESS_MITIGATION_DYNAMIC_CODE_POLICY` on Windows.
3. **Upgrade `PSQ4ENC2` → `PSQ4ENC3` (`psionic/lib/cache-security.coax`, `psionic/lib/l3-cache.coax`, `psionic/platform/psionic-serve-security.h`):**
   - Remove raw token IDs from `.q4p` / L3 checkpoints (replace with keyed `BLAKE3` prefix digest + zeroed MTP token rows), add `O_NOFOLLOW | O_NONBLOCK` descriptor-relative I/O, and add pluggable KEK wrapping hooks (Secure Enclave on macOS, TPM 2.0 on Linux/Windows, ephemeral RAM-only under `--zdr`).

### Phase P1 — Native In-Process `OA3E` Blind Inference Listener & HW-PSK Mode (2–3 Weeks)
1. **Extend `runtime/crypto/pqc_envelope_v3.coax` (`OA3E`) with HW-PSK Binding (`flag 0x0004`) & Bucketed Chunk Padding:**
   - Leverage `coax#7` (2-way Poly1305 + word-XOR ChaCha20), `coax#9` (Radix-4 NTT ML-KEM/ML-DSA + IETF X-Wing), `coax#10` (fast P-256/Ed25519), and `coax#11` (unrolled BLAKE3) so `OA3E` handshake + streaming overhead stays **< 2 ms per request**.
2. **Mount In-Process `OA3E` Engine Inside `psionic-*-serve`:**
   - Decrypt directly into a `#lease`-scoped plaintext arena (`#effects` forbidding log/disk/net), stream padded `OA3E` response chunks, and emit hardware-signed `blind_usage` (with `frames_sha256`, `sealed_usage_sha256`, and optional encrypted `logit_commit`) or opaque `blind_refusal`.
   - Wire directly into `apps/daemon/host-tunnel.coax` (`#14415` OpenTunnel) and `NIP-PYLON` so relays never see plaintext.

### Phase P2 — Complete `@coax/att` Multi-Backend Verifier & Merkle Weight/LoRA Binding (3–4 Weeks)
1. **Complete `coax/lib/nostr/att.coax` (Closing Step 3):**
   - Add pure-Coax `#authority` signature and certificate-chain verification (using `coax#10` P-256 / P-384 + `rsa_verify.coax`) for:
     - GCP Confidential Space JWTs (`tee-cloud`)
     - Raw Intel TDX quotes & AMD SEV-SNP reports (`tee`)
     - NVIDIA CC NRAS JWTs (`tee-gpu`)
     - Apple App Attest v3 (`hardened-os`)
     - TPM 2.0 EK chains + quotes + TCG event log replay (`measured-appliance`)
2. **Fail-Closed Merkle Weight & Surgical LoRA Binding:**
   - Bind `model_merkle_root` (`PirateFace` BEP 52) and `lora_sha256` (`#14548`) into the `NIP-ATT` v2 endpoint `binding` hash and fail closed on any unverified weight page or adapter mismatch.

### Phase P3 — On-GPU AEAD Offload & Device-Agnostic `ps_sealed_collective` (3–4 Weeks)
1. **Coax GPU Compute Crypto Kernels (`coax/lib/crypto/gpu_aead.coax`):**
   - Compile chunked ChaCha20-Poly1305 and BLAKE3 directly to `--metal` and `--cuda` (using `coax#4` primitives), verified bit-exact against CPU `#authority` oracles via `#test`/`#forall`.
   - Plug into `IR4 #1196` Skip-DRAM L1↔L3 cache streaming so KV blocks leave VRAM already encrypted.
2. **`psionic/lib/sealed-collective.coax` (`#authority`, 0 mutants):**
   - Unify authenticated tensor collectives (`all_sum`, `reduce_scatter`, `all_gather`, and `IR7` asymmetric PD KV handoff) over Thunderbolt, NVLink/RoCE/TCP, and TPU ICI with attested peer pinning and monotonic replay-proof AADs.

### Phase P4 — `OpenAgents OS` Confidential Modes (`Profile B` Hardened Linux, `Profile A` Zero-Linux Bare-Metal, & `M7` seL4) (4–6 Weeks)
1. **Profile B Hardened Daily-Driver Serving (`openagents-os-linux`):**
   - Add a `confidential_serving` profile in `openagents-os-image.nix` (`lockdown=confidentiality` + signed UKI + TPM2 PCR-bound `oa-signer` HW-PSK ECDH) and extend `linux/bpf/oa-lsm.coax` with `lsm/ptrace_access_check` and `/proc/<psionic-pid>/mem` denial for the `psionic-conf` domain.
   - Enables Darkbloom-style *"Both, me first"* confidential Pylon serving on Linux workstations scheduled cleanly by `oa-sched-ext.coax`.
2. **Profile A Zero-Linux Bare-Metal Confidential Appliance (`openagents-os-bare`):**
   - Wire `OA3E` blind request handling + TPM 2.0 PCR 4/7 quote generation directly into `bare/drivers/net/m3_os_main.coax` and `bare/llm/qwen4_bare.coax`, isolate `OA3E` private key pages out of `gmmu_v2` aperture 2, and enforce `0xC7B5` VRAM zeroing between requests.
   - Package `bootctl set-oneshot` dual-boot switching so idle NVIDIA (`GA10x`/`AD10x`, and future RDNA3/Blackwell) machines boot a `~few MB` signed `BOOTX64.EFI` + `.coaxgpu` audited SASS pack (vs Halo's 9.4 GB Debian image), published as `NIP-ATT` kind `3202`/`3203` releases.
3. **Horizon `M7` seL4 Key-Custody Split (`research/sel4/`):**
   - Extend the verified `301 KiB` freestanding Coax `oa_signer` seL4 PD with `OA3E` decapsulation / `NIP-ATT` attestation key custody so even a Linux Domain 0 kernel LPE cannot extract long-term keys.

### Phase P5 — Blind Canary Probes & Fleet Telemetry Integration (Ongoing with `#14531`)
1. Integrate blind `OA3E` canary prompts + `logit_commit` verification into `#14531` (Autonomous Fleet/Pylon Reliability Triage) and `psionic/lib/fleet/dlb-route.coax` (`#1197`) so nodes that fail attestation freshness, zeroization invariants, or logit fidelity are automatically derouted.

---

## 8. Open Research Questions, Residual Risks & Clean-Room Hygiene

1. **Continuous Batching Side Channels (`B > 1`, `psionic#1195`):** Even with zeroed GPU slabs and disjoint page tables, co-scheduling two tenants' decode steps in one GPU batch creates timing side channels (prefill chunk duration, MoE expert routing contention, KV-cache hit timing). High-sensitivity `tee-cloud` or `memory_only` requests may need an explicit `--isolate-batch` (single-tenant batching) or constant-rate token pacing option, priced via `serve-price.coax`.
2. **Token-Count & Timing Leakage:** Power-of-2 chunk padding hides exact byte lengths per chunk, while streaming inter-token latency and total chunk count still reveal coarse response length and reasoning depth. Optional batched-flush pacing or fixed-budget response padding should be evaluated for high-privacy tiers.
3. **Discrete Consumer GPU Physical Bus Threat:** On consumer x86/ARM boxes with discrete PCIe GPUs (RTX 4090/5090, RX 9070, etc.) lacking NVIDIA CC, a physical adversary with a PCIe interposer can sniff host↔GPU transfers even under a measured Linux appliance (`measured-appliance`). This is why `NIP-ATT` MUST strictly separate `measured-appliance` from `tee-gpu` / `tee-cloud` and never overclaim physical-bus immunity on non-CC discrete GPUs.
4. **Vendor Attestation Root Fragility & Offline Resilience:** Darkbloom's operational logs (`docs/provider/attestation.md`) show how brittle live vendor attestation services (Apple `devicecheckd` stalls, LaunchServices `is_supported_false` after self-update) can be in production. Psionic's attestation runner MUST run off the inference critical path (supervised worker / async lease renewal with strict deadlines) so a stalled vendor endpoint never hangs active generation.
5. **Clean-Room & Patent Awareness:** `Layr-Labs/d-inference/papers/provisional-patent-draft.md` contains a provisional patent draft (Eigen Labs / Gajesh Naik) specifically claiming Apple-ecosystem MDM `SecurityInfo` + Apple MDA `DeviceAttestationNonce` SE key binding + `csrutil` SIP verification + Rust/PyO3 Python `sys.path` locking. OpenAgents' architecture does **not** use MDM, MDA, ACME `device-attest-01`, or embedded Python/PyO3; it independently builds on our prior open `NIP-ATT` (v1 Oct 2026), `OA3E` PQ envelopes, `PSQ4ENC2`, `OpenTunnel`, standard UEFI/TPM 2.0/TDX/SEV-SNP/NVIDIA CC attestation, and single-language Coax+Psionic compilation. Implementations of any macOS `hardened-os` adapter should stick strictly to standard public Apple App Attest / Hardened Runtime / `NIP-ATT` interfaces without copying Darkbloom's retired MDM/MDA nonce-binding workflow or source code.

---

## 9. Conclusion

Darkbloom proved that consumer hardware can participate in a private inference network — and simultaneously exposed the steep engineering ceiling of bolting privacy onto third-party ML runtimes across five languages and four forked MLX repositories.

Because OpenAgents owns **not only** the systems/crypto/GPU compiler (`Coax`) and the zero-Python multi-backend ML engine (`Psionic`), **but also the operating system itself (`OpenAgents OS` — zero-Linux bare-metal `BOOTX64.EFI`, hardened A/B Linux with Coax BPF-LSM, and verified seL4 Microkit key isolation)**, we do not need to port Darkbloom's Apple-specific workaround or maintain a 9.4 GB Debian Linux appliance. By unifying our already-shipped `#authority` building blocks — **`OA3E` PQ-hybrid envelopes**, **`NIP-ATT` client-verified trust tiers**, **`PSQ4ENC2`/`l3-cache` encrypted prefix caching**, **`OpenTunnel` stateless relays**, **`PirateFace` Merkle weights**, **`IR7` top-128 logit auditing**, **Coax `--metal`/`--cuda`/`--freestanding`/`--bpf` + `#lease`/`#effects`**, and **`OpenAgents OS` Profiles A/B/M7** — we can deliver a **device-agnostic, post-quantum, GPU-zeroing, verifiable confidential inference stack** spanning everything from an M5 MacBook and a bare-metal RTX 4080/5090 or AMD Halo appliance to hardened daily-driver Linux workstations, NVIDIA Confidential Computing clusters, and Google Cloud TPUs.
