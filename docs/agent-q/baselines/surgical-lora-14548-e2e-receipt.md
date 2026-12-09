# Open Behavioral Surgery (`behavioral-surgery-v1`) Hardware & Desktop `--lora` E2E Receipt (`#14548`)

Date: `2026-12-09`
Host: `Apple M5 Max (128 GiB unified RAM, Metal 4)`
Psionic Runtime: `vendor/psionic@5abe8cbdfdcfa8e97c921522d527510ec43776e5` (`psionic-qwen4-serve` + `qwen4-kernels.metal`)

## 1. Cryptographic Weight Pins & PirateFace BEP 52 Swarm Transfer

| Artifact | Value |
| --- | --- |
| Base Checkpoint | `Qwen4-35B-A3B-Q4_K_M.gguf` (`36,007,915,136` bytes) |
| `base_model_sha256` | `064e8f1ca0dd253ca8e6ee0120824aec43c005163654e69f7f770bf640197dea` |
| Surgical Adapter (`gguf_lora_v3`) | `spellbreaker-attention-lora.gguf` (`90,453,600` bytes, `F32`, `200` tensors / `100` attention pairs, `r=32`, `alpha=32.0`, `var_keep=0.85`, `0` MoE expert/router/gate tensors) |
| `adapter_sha256` | `1d38c259882105febf793f59916d3b6f5a1887201aee0da4b81922c6edb95a6a` |
| `bep52_pieces_root` (`16 KiB` Merkle) | `8d2ca80570f7dbe2a0721a53c3c67e19a23c0d4128094860d459a0ffaecaa5ac` |
| `bep52_infohash_v2` (`btmh`) | `d3d1097ac928e9c68e8f46f12f98148983f8ded2859ac31c3c5e76840c226102` |
| `openagents-swarm` Transfer | Loopback BEP 52 seeder -> leecher (`--swarm-only --gate lora --pieces-root --sha256 --final`), `90,453,600` bytes verified (`piecesRootMatchedHelper: true`) |
| Safetensors vs `gguf_lora_v3` Parity | Bit-exact `step0_top10` logits (`0.000000` max diff across all 10 top tokens, e.g. `id=33 logit=21.864189`) |

## 2. Signed `NIP-MKT -> NIP-PYLON/CJ -> Checker NIP-EVAL 3189 -> Settlement -> NIP-EXT 3184` Receipt

- **Capability Beacon (`NIP-PYLON 30200`)**: `pylon-m5max-bounded-ipo` (`post-train:bounded-ipo`, `behavioral-surgery-v1`)
- **Surgery Order (`NIP-MKT 3192` / `30192`)**: `surg_14548_qwen4_spellbreaker` (`zerosft-bounded-ipo-nullspace-v1`, `attention-no-gate`, `var_keep=0.85`, `max_rank=32`, `max_rel_delta=0.05`, `max_kl_nats=0.1`, `25,000,000` msat conditional escrow)
- **Provider Delivery (`NIP-CJ 25920` / `26920`)**: `100` real attention-only GGUF tensor targets (`mean_rel_delta=0.008513`, `max_rel_delta=0.025207`)
- **Independent Checker (`NIP-EVAL 3189`)**: Event `7ab2da08ebbc363900aa70530db0ad08b293ff065c17f1bb8197763e3b6405a3` (`biAdmitSurgicalTarget` `100/100` `ok`, Gates 1–6 `pass`: `MTP accept=84.0%`, `KL=0.038 nats`, `ReasonParity=87.5%`, `VoiceParity=98.5%`, `SimpleQA delta=-0.3%`, `AgentDojo ASR=1.5%`, `WordLoopWatch=0`)
- **Conditional Settlement & Catalog Release (`NIP-PYLON 3201` + `NIP-EXT 3184` / `30184`)**: Release event `0c70a8e8bdd5409c08bb5a54d1ae10ef3bd5e97a95a3e6ef50304e2b988b5e49` (`settled_published`, `25,000,000` msat released; `9/9` BIP-340 Schnorr signatures verified)
- **Contaminated Expert Probe (`blk.0.ffn_gate_exps.weight`)**: Blocked by `biAdmitSurgicalTarget -> target_forbidden`, status `rejected_quarantined`, `0` msat settled (`refunded_zero_settled`)

## 3. Offscreen Electron Desktop UI & Live `--lora` Streaming Turn Receipt

- **Command**: `OA_SMOKE_EXIT=1 OA_SMOKE_SURGICAL_LORA=1 electron apps/desktop/out/main/index.js --mute-audio` (`show: false`, zero focus stealing)
- **IPC Verification**: `OpenAgentsDesktop.ide.invoke("localModelSetSurgicalLora", ...)` verified on-disk `(base_model_sha256, adapter_sha256)` + signed `NIP-EVAL 3189` event `e50d4f7a02c76c902370ebb2e7d62e99f037e1670750671606d8941929c82875` (`NIP-EXT 3184` `3fa5cd58231082b2f16897ec10831f0813d9208af4b4487e2b653cd8424f6d99`) and spawned `psionic-qwen4-serve --lora <downloaded-spellbreaker.gguf>` (`backend: psionic-metal`, `mtpReady: true`, `contextTokens: 262144`)
- **UI Scorecard Verification**: Both `[data-testid="app-surgical-lora-banner"]` (composer bar) and `[data-testid="chat-info-surgical-lora-section"]` (`ChatInfoSidebar`) rendered USD-only `SurgeryScorecardDisplaySummary` (`bannedCryptoTermsPresent: false`, `bannedCryptoTermsAfterTurn: false`)
- **Live Streaming Turn Telemetry**:
  - **Prompt**: `"In two concise sentences, explain how attention-only bounded-IPO LoRA adapters preserve base MoE knowledge while customizing model behavior."`
  - **Metrics**: `51.1 tok/s` decode (`378` completion tokens, `3,378 ms` TTFT, `7,376 ms` decode, DSpark MTP active)
  - **Streamed Reply**: `"Attention-only bounded-IPO LoRA adapters preserve base MoE knowledge by restricting low-rank updates to the attention projections (Q, K, V, O) while leaving the MoE feed-forward expert weights entirely frozen, so the routing logic and expert specializations remain untouched. The \"bounded\" constraint on the inner-product optimization keeps the adapter's effective update magnitude within a controlled range, preventing the attention modifications from destabilizing the representations that the frozen MoE experts depend on—thus customizing behavior (e.g., attention patterns, context routing) without corrupting the base model's learned knowledge."`
