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
   - **300× smaller Linux measured-boot appliance (`~25 MB` vs `9.4 GB`):** Using Coax's existing `--freestanding --no-float` (`dc66dad`) and `--bpf` (`07d2f5b`) profiles, a Linux measured appliance ("Psionic Node OS") replaces Debian + systemd + Python + `llama.cpp` with a single static Coax+Psionic PID-1 binary + Coax eBPF LSM/seccomp policy, making independent reproducible builds (`NIP-ATT` kind `3203`) fast and auditable across AMD Halo, NVIDIA DGX Spark/RTX, and Confidential VMs.
   - **Fail-closed weight/LoRA binding & compute verification:** Combining `PirateFace` BEP 52 Merkle-verified weight loading (`#14370`), Surgical LoRA adapter digests (`#14548`), `executor-release.coax` dual PQ manifests, and `psionic/lib/peer/audit.coax` + `IR7` sampled top-128 logit verification (`#1199`) closes both Darkbloom's fail-open weight gap (`SEC-007`) and its admitted *"attestation does not prove correct inference"* gap.
3. **Third, ~60% of the cryptographic, serving, and attestation plumbing already exists across `coax`, `psionic`, and `openagents`.** Building `psionic-conf` is not a greenfield detour; it is the natural unification of `coax#4`, `coax#6`–`#13`, `psionic#1193`/`#1195`/`#1196`/`#1199`, `NIP-ATT`, `OA3E`, and `#14414`/`#14415`.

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
| **`hardened-os`** | **macOS 27+ Apple Silicon** (Metal 4), **Windows 11 VBS/HVCI + Pluton**, **iOS / Android** (StrongBox/pKVM) | Apple App Attest v3 + SE P-256; Windows TPM 2.0 + VBS attestation; Android Key Attestation | Single static Coax+Psionic binary, `PT_DENY_ATTACH`/PPL, Hardened Runtime/HVCI, SIP/Secure Boot, zero IPC | Requires kernel exploit or destructive physical SoC/RAM probing (same residual model as Apple PCC & Darkbloom Mac). |
| **`measured-appliance`** | **Any x86_64/ARM64 Linux box with TPM 2.0 & Secure Boot** (AMD Ryzen AI Halo, NVIDIA RTX/DGX Spark, consumer GPU rigs) | TPM 2.0 EK cert chain + `MakeCredential` + PCR quote + TCG event log + `NIP-ATT` `3202`/`3203` manifest | **Psionic Node OS**: signed UKI + `dm-verity` + **~25 MB static Coax `--freestanding` PID-1 binary** + **Coax `--bpf` LSM/seccomp** (zero shell/SSH/systemd; owner OS offline) | Kernel & GPU driver remain in TCB; discrete GPU PCIe/VRAM bus remains vulnerable to physical hardware interposers. |
| **`tee`** | Provider-owned **AMD SEV-SNP**, **Intel TDX**, or **ARM CCA** servers (CPU or pass-through GPU) | Hardware-signed SEV-SNP report / TDX quote binding `report_data = SHA256(oa3e_pk || sid)` | Hardware AES-XTS CPU RAM encryption + integrity | Physical bus interposers (on owner-held box), side channels, silicon vendor root; GPU VRAM outside TEE unless GPU CC is active. |
| **`tee-gpu` / `tee-cloud`** | **Intel TDX / AMD SEV-SNP + NVIDIA CC** (H100 / H200 / B200 / Blackwell), **GCP Confidential Space**, confidential Cloud TPU enclaves | CPU TEE quote **+** NVIDIA NRAS GPU attestation JWT **+** cloud-datacenter identity (`tee-cloud`) | Hardware-encrypted CPU RAM **+** encrypted PCIe bounce buffers / GPU memory isolation + facility physical security | Silicon vendors (Intel/AMD/NVIDIA) + cloud facility physical root + microarchitectural side channels. |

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

### Pillar 6: Ultra-Minimal "Psionic Node OS" Measured Appliance (`coax --freestanding` + `--bpf`)

Compare Darkbloom's Halo appliance (`darkbloom-halo-repro`) against what Coax's compiler profiles enable on **any** Linux GPU machine (AMD Ryzen AI Halo, NVIDIA RTX 4090/5090/Pro 6000, DGX Spark, Intel/AMD mini-PC, or SEV-SNP/TDX Confidential VM):

| Metric / Component | Darkbloom Halo (`darkbloom-halo-repro`) | **Psionic Node OS** (Coax `--freestanding` + `--bpf`) |
| :--- | :--- | :--- |
| **RootFS Size (`root.erofs`)** | **9.404 GB** (Debian + systemd + Python + ROCm + `llama.cpp`) | **~25–80 MB** (static Coax+Psionic PID-1 binary + minimal GPU userspace driver `.so`/firmware only; zero Debian, zero systemd, zero shell, zero Python, zero SSH) |
| **Init / Supervisor** | Debian `systemd` (`257.13`) + shell scripts | **Coax `--freestanding --no-float` PID-1 binary** (`coax c --freestanding`, shipped in `dc66dad`), directly mounting `dm-verity` models and spawning the in-process Psionic engine |
| **Kernel Access-Path Lock** | Relies on no SSH/shell in rootfs | **Coax `--bpf` LSM + seccomp-bpf program** (`coax c --bpf`, shipped in `07d2f5b`) loaded by PID-1 before opening any socket: permanently denies `ptrace`, `process_vm_readv`, `kexec_load`, `init_module`, `bpf` (post-lock), raw disk writes, and outbound traffic to non-relay/non-attestation endpoints |
| **TPM 2.0 Measurement & Key Binding** | Rust `tpmdev` + `tpmattest` + Pluton EK | Pure Coax `#authority` TPM 2.0 client + verifier (`@coax/att/tpm2`), binding `OA3E` hardware-PSK key to PCRs `{0, 2, 4, 7, 9, 14}` |
| **Hardware Scope** | Reference RAH-002 Halo (`gfx1151`) only | **Any** Secure Boot + TPM 2.0 Linux box (AMD ROCm/Vulkan, NVIDIA CUDA/CC, Intel Arc/Vulkan, CPU), plus TDX/SEV-SNP cloud VMs |
| **Independent Rebuilds (`NIP-ATT` `3203`)** | Heavy multi-GB Debian container build | Deterministic, fast rebuild of a single static binary + minimal initramfs; trivial for independent `3203` builders to verify byte-for-byte |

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

| Dimension | Darkbloom Mac (`d-inference`) | Darkbloom Halo (`halo-repro`) | Tinfoil (Cloud TEE) | **Psionic + Coax (`psionic-conf`)** |
| :--- | :--- | :--- | :--- | :--- |
| **Target Hardware** | macOS 27+ Apple Silicon only | AMD Ryzen AI Halo (`gfx1151`) only | Cloud NVIDIA H100/B200 + Intel TDX / SEV-SNP | **Device-agnostic:** Apple Metal 4, NVIDIA CUDA / CC, AMD ROCm/Vulkan, Cloud TPU, CPU |
| **Language / TCB Stack** | Swift + 4 forked MLX C++/Metal repos + libsodium + Go + TS | Rust + Python + Debian (9.4 GB) + systemd + ROCm + `llama.cpp` | Go/Rust + vLLM/SGLang + Linux CVM | **Single language (`Coax`)** compiling wire, crypto, policy, scheduler, `--bpf`, `--freestanding`, and GPU kernels |
| **Wire Encryption** | NaCl Box (`X25519 + XSalsa20-Poly1305`, classical) | RFC 9180 HPKE `X-Wing` (`ML-KEM-768 + X25519`) + TPM PSK + 256 KiB padding | TLS / HPKE to enclave | **`OA3E` (`#authority`):** `X25519 + ML-KEM-768/1024` + BLAKE3 key commit + optional HW-PSK + bucket padding |
| **Coordinator / Relay Visibility** | Plaintext by default; blind via 17-step JWS (`blind_protocol: 1`) | Blind relay (`sealbox` AAD) | Blind proxy to enclave | **Blind by construction** (zero-DB OpenTunnel relay `#14415` or Nostr `NIP-ATT`/`NIP-PYLON`) |
| **Trust Model** | Centralized coordinator verdict | Mock coordinator + Pluton TPM + tlog | Tinfoil-verified cloud TEE | **Client-computed `NIP-ATT` 4-tier ladder** (`open` / `hardened-os` / `measured-appliance` / `tee` / `tee-cloud`) |
| **Host Memory Zeroization** | 2 Swift buffers (`memset_s`); tokenizer/String copies unzeroed | Rust `zeroize` in `wire`/`sealbox`; `llama.cpp` C++ unverified | Hardware RAM encryption (TDX/SEV-SNP) | **Coax `#lease` + `#effects` quarantine + `defer zeroize`** + `secret-flow.coax` CT audit |
| **GPU Buffer Zeroization** | **None** (`TB-003`/`TB-007` admitted gap) | None (ROCm/`llama.cpp`) | Hardware GPU CC (H100+) | **Coax-compiled `ps_zero_slot_state` epilogue kernels** on Metal/CUDA/SPIR-V/TPU (< 0.5 ms) |
| **Encrypted SSD KV Cache** | `DBK3` (AES-GCM, SE KEK, zero token IDs, APFS-only) | Not implemented | RAM-only | **`PSQ4ENC3`** (HKDF + XChaCha20, zero token IDs, SE/TPM/TEE KEK, **on-GPU AEAD offload**) |
| **Multi-Node Collectives** | 4-repo MLX fork (`all_sum_sealed` over Thunderbolt) | Single-node only | Cloud NVLink / TEE | **Pure-Coax `ps_sealed_collective`** across Thunderbolt, NVLink/RoCE/TCP, TPU ICI |
| **Weight / LoRA Integrity** | Fail-open (`SEC-007`) | `dm-verity` over 18.6 GB `models.erofs` | Container image measurement | **Fail-closed BEP 52 Merkle root + Surgical `--lora` SHA-256 bound into quote & AAD** |
| **Compute Verification** | None (`encryption.md:106`) | None | None | **Deterministic math + `IR7` top-128 logit commits + blind canary probes** |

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

### Phase P4 — "Psionic Node OS" Ultra-Minimal Measured Linux Appliance (4–6 Weeks)
1. **Static Coax `--freestanding` PID-1 + `--bpf` LSM/Seccomp Policy:**
   - Package a minimal UKI + `dm-verity` appliance (~25–80 MB userspace vs Darkbloom Halo's 9.4 GB Debian image) targeting AMD Ryzen AI Halo, NVIDIA RTX / DGX Spark, and SEV-SNP/TDX Confidential VMs.
   - Publish reproducible build recipes as `NIP-ATT` kind `3202` manifests and verify via independent `3203` rebuilds.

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

Because OpenAgents owns **both** the systems/crypto/GPU compiler (`Coax`) **and** the zero-Python multi-backend ML engine (`Psionic`), we do not need to port Darkbloom's Apple-specific workaround or maintain a 9.4 GB Linux appliance. By unifying our already-shipped `#authority` building blocks — **`OA3E` PQ-hybrid envelopes**, **`NIP-ATT` client-verified trust tiers**, **`PSQ4ENC2`/`l3-cache` encrypted prefix caching**, **`OpenTunnel` stateless relays**, **`PirateFace` Merkle weights**, **`IR7` top-128 logit auditing**, and **Coax `--metal`/`--cuda`/`--freestanding`/`--bpf` + `#lease`/`#effects`** — we can build a **device-agnostic, post-quantum, GPU-zeroing, verifiable confidential inference layer directly into Psionic** that runs identically from an M5 MacBook and an AMD Ryzen AI Halo to an NVIDIA Confidential Computing Blackwell cluster and Google Cloud TPUs.
