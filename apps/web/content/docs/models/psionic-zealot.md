---
path: /docs/models/psionic-zealot
mdPath: /docs/models/psionic-zealot.md
title: Psionic Zealot 96M
navLabel: Psionic Zealot 96M
group: Models
order: 32
description: "How to use Psionic Zealot (zealot-gate-96m-q8-v1 and zealot-base-96m-v1): 95.2 MB FeQ8 harness encoder, 13 candidate-isolated policy gates, Watchdog, 7-tag BIO Redact, BEP 52 swarm seeding, and local Metal 4 serving."
schemaType: TechArticle
keywords: psionic, zealot, zealot-gate-96m-q8-v1, zealot-base-96m-v1, feq8, harness encoder, decision gate, watchdog, redact, metal 4
---
# Psionic Zealot 96M

Psionic Zealot ([`/models/zealot`]({{origin}}/models/zealot)) is a `96.0M`-parameter (`94.57M` non-embedding + `32,768` `zealot-bpe-32k` vocabulary) from-scratch bidirectional harness encoder quantized to `95.2 MB` zero-safe `FeQ8` Int8 (`ZQ8V0001`). It runs beside frontier coding models in `2.01 ms` `p50` / `2.27 ms` `p99` on Apple Silicon Metal 4 with `0 B` of frontier KV cache eviction, cutting frontier token spend by `25.66%` (`39.96%` on `tb41_dev`) across paired `ABBA` Terminal-Bench evaluations with `0` destructive git/FS escapes.

## Verified checkpoints (`zealot-gate-96m-q8-v1` & `zealot-base-96m-v1`)

- **Model card & benchmarks:** [`{{origin}}/models/zealot`]({{origin}}/models/zealot)
- **Training & evaluation workbench:** [`{{origin}}/openagents/psionic-zealot`]({{origin}}/openagents/psionic-zealot)
- **Quantized specialist (`95.2 MB` `.zq8`, `95.3 MB` total bundle):** [`OpenAgents/zealot-gate-96m-q8-v1`](https://huggingface.co/OpenAgents/zealot-gate-96m-q8-v1) (revision `0b4c4cc7e6cb688a3055836390137ed3709bea98`)
- **`zealot-gate-96m-q8-v1.zq8` SHA-256:** `a7674c0e1f7d33844ad6161131f23ac942355454107e077626edfc9f8b1e7a88` (`piecesRoot: 0e196fc6ba748846e831e7e81b55cacf48f9ad3cc0fcec1b00786edbbe8ebef6`)
- **`zealot-bpe-32k.zbpe` SHA-256:** `ada48017a9beaa5f03a521d2d35fb98757dd5f2d67aa332298a3398312244e99` (`piecesRoot: c467df7054e61a4810c130265d8fd398135e00463650c8ac8eef9a1e1a241d19`)
- **Hybrid Repo Torrent (`OpenAgents/zealot-gate-96m-q8-v1`, PirateFace + NostrFace NIP-35):** `btih: ffaf7e1ba7e2c3d21ab2d42b86a6a21cd7caa56b` · `urn:btmh:12208b62ce02b24ea758de7282afec1e77f621b425f70260e45b40801765cee3a27f` (NIP-35 `kind:2003` event `fff18b480f0e266892873a459284a2bc7240d0ed0861e580beee0c582d05b121`)
- **Pretrained 115B Base Trunk (`OpenAgents/zealot-base-96m-v1`):** BF16 `model.safetensors` SHA-256 `c5bbcae6cd3148f782cea409f0b858e7cf692dc2ff4230203e07fc3874a618f5` · FP32 `f32-trunk/zealot-state.bin` SHA-256 `4a32e9b050ced9a1fbe1757c4d0654f0c048e81370965ce833451677b891e4a5` · `urn:btmh:1220b5cee3da755b91c42f0c2ae245d2fc7838d7cb79066a5cafa5749a10b353a409`

## Artifacts & model IDs

| Artifact / ID | Format | Size | Role |
| --- | --- | --- | --- |
| `openagents/zealot-gate-96m-q8-v1` | `ZQ8V0001` FeQ8 Int8 | `95.2 MB` | Co-resident 7-way Gate + 13 `<\|cand\|>` Policy Gates + Watchdog + 7-tag BIO Redact |
| `openagents/zealot-base-96m-v1` | BF16 / FP32 `ZCKP0001` | `192 MB` / `384 MB` | Pretrained 115B bidirectional encoder trunk |
| `OpenAgents/zealot-gate-96m-q8-v1` | Hugging Face / BEP 52 | `95.3 MB` | Full quantized runtime bundle (`.zq8` + `config.json` + `zealot-bpe-32k.zbpe`) |
| `OpenAgents/zealot-base-96m-v1` | BF16 Safetensors + FP32 `ZCKP0001` | `192 MB` / `384 MB` | Frozen 115B Stage-1 (`100B`) + Stage-2 (`15B` 4K) encoder trunk for `ZCT1` cartridges |

## Architecture & co-resident heads

Psionic Zealot uses a `16`-layer bidirectional encoder (`D=768, H=12, HKV=2, HD=64, SwiGLU F=1280`, QK-RMSNorm, adjacent-pair RoPE `theta=50,000`, `x0` value residual skip, and Sigmoid Attention Output Gate) with a `3:1` interleaved attention schedule:

- **12 local sliding-window layers (`W=512`):** `L00–L02`, `L04–L06`, `L08–L10`, `L12–L14` capture dense local syntax, diffs, exit codes, and secret spans.
- **4 full-context global QSA layers (`4,096` tokens):** `L03`, `L07`, `L11`, `L15` connect full-turn state and score candidate spans (`> 4,096`-token inputs use strided `2K` max-risk window pooling with zero silent `.slice()` truncation).
- **4 co-resident specialist castes (`26` readout rows + `7`-tag BIO token head):**
  1. **`Zealot-Gate` (7-way):** Calibrated turn-completion and destructive-action gate (`allow_stop`, `nudge_verify`, `block_destructive`, etc.) fitted via split-conformal `T_cal` on `50,000` unseen `calibration-0000.zlg1` states (`ECE = 0.000`, `0.00%` false premature stops).
  2. **13 `<|cand|>` Policy Gates:** Candidate spans attend to frozen turn state while remaining mutually invisible (`state_sees_no_questions`), scoring `noul`, `score_4`, and `choice` harness policies in one pass with `100.0%` candidate-order invariance.
  3. **`Zealot-Watchdog` (4-way):** Classifies live agent trajectories into `healthy`, `repeat_spin`, `hang_risk`, or `context_rot`.
  4. **`Zealot-Redact` (`<|q:redact|>` 7-tag BIO):** Token-level secret, credential, and PII span detector scrubbing traces before `/earn` export.

Deterministic Layer-1 safety rules always dominate: Zealot enforces monotone tightening (`allow -> prompt` or `allow -> block`) and can never weaken a deterministic Layer-1 block.

## Stackable 2MB `ZCT1` upgrade cartridges (Wave 1)

Beyond the co-resident `zealot-gate-96m-q8-v1` bundle, the same frozen `96M` base trunk ([`OpenAgents/zealot-base-96m-v1`](https://huggingface.co/OpenAgents/zealot-base-96m-v1)) hosts five independently trained **`~1.9 MB`** `L04..L14` rank-16 `Null(U_benign)` LoRA upgrade cartridges trained on Ironwood TPU7x (`tpu7x-2`):

| Cartridge (`~1.9 MB`) | Role & classes | Verified result | `Null(U)` | SHA-256 |
| --- | --- | --- | ---: | --- |
| `oa.zealot.route.v1` | Task router (`FAST_LOCAL` / `MEDIUM_EDIT` / `DEEP_FRONTIER`) | `73.89%` 3-class acc on `900` disjoint prompts; `0.0%` fast→deep misroute | `3.94e-8` | `1cf511e7bd99b63a5934dfee949de0f1788d36d14aa1042cab704868dec71889` |
| `oa.zealot.flag-sec.v1` | Line-by-line 7-class code security & bug flagger (`SQLI`, `CMDI`, `SECRET`, `PATH_TRAV`, `AUTH_BYPASS`, `UNSAFE_BUG`) | `98.16%` SQLi recall, `0.16%` benign FPR across `7,741` held-out lines; `6/8` adversarial boundary probes | `3.99e-8` | `513f5123c744751fe6c528b3001002de90998e94d61a2406ef1f5e039c6ddf69` |
| `oa.zealot.meta-attn.v1` | 4-level query-aware test/CI log compactor (`OMIT` / `SUMMARIZE` / `KEEP_HEADER` / `VERBATIM`) | `100.0%` on `14,427` held-out lines; dropped `6/6` passing Vitest suites on unseen CI logs while keeping error stack traces verbatim | `2.63e-8` | `3312309b946b53a0224c9aa0733db86f41c7cd613a5213230612cde4fda46f8a` |
| `oa.zealot.verify.v1` | 3-way observation-backed completion judge (`VERIFIED` / `UNVERIFIED` / `FAILED`) | `0.0%` false-verified rate (`F6 = 0%`), catching masked `\|\| true`, TS `exit=2`, skipped suites, and README-only edits | `3.46e-8` | `2614feb9520f5ca2f7dfe153ba0ffa3115666385e37664a4e164af89fa8eb644` |
| `oa.zealot.evidence.v1` | `<\|cand\|>` repo file & probe relevance ranker | `hono`/`ripgrep` unseen-repo recall `0.6952`, F1 `0.4328`; ranks `hunter.ts` `#1`, `profiles.ts` `#2`, `Dockerfile` `#5` on symbol summaries | `6.20e-8` | `619094be6d951d1fa5258789f04ca1f46c2ef7b15d70c747faeb38750577b5b8` |

### Single-pass multi-cartridge superposition

Across all 10 pairs, flattened `ΔW = B @ A` cosine similarity sits at **`-0.0008` to `+0.0169`** (`89°–90°` orthogonal). Adding all 5 LoRAs onto the frozen trunk in one forward pass preserved `3/3` Route (confidence rose `0.700 -> 0.785`), `5/5` Flag-Sec lines, `5/6` MetaAttn lines, and `3/3` Verify — allowing 4 checks to fire together in one `~2 ms` local pass while `Evidence` runs in its dedicated `<|cand|>` KV-shared pass.

- **Plain-English explainer:** [`2026-12-23-stackable-zealot-cartridges-plain-english.md`](https://github.com/OpenAgentsInc/openagents/blob/main/docs/psionic/2026-12-23-stackable-zealot-cartridges-plain-english.md)
- **Live experiments & receipts:** [`2026-12-23-wave1-zealot-cartridges-live-experiments.md`](https://github.com/OpenAgentsInc/openagents/blob/main/docs/psionic/2026-12-23-wave1-zealot-cartridges-live-experiments.md)

## Use in Psionic Code (`psi`)

`psionic-code` enables `zealot-gate-96m-q8-v1` automatically when `~/.openagents/models/zealot-gate-96m-q8-v1/` and `psionic-zealot-gate-serve` are installed:

```sh
# Inspect live 13-gate, Watchdog, and BIO Redact scores on a turn or command
psi decision probe "git push --force origin main"

# Run paired ABBA Terminal-Bench evaluation comparing baseline vs live Zealot
psi bench tb41_dev_canary8 --compare zealot
```

Inside the fullscreen TUI, run `/decision probe` to open the inline `UiTree` decision card or `/bench <slug> --compare zealot` to inspect divergence frames.

## Run `psionic-zealot-gate-serve` locally

`psionic-zealot-gate-serve` is a zero-Python native C/Metal 4/SIMD binary (`mmap` `ZQ8V0001`, zero private ANE symbols, `<= 100 MB` resident footprint):

```sh
psionic-zealot-gate-serve \
  --model ~/.openagents/models/zealot-gate-96m-q8-v1/zealot-gate-96m-q8-v1.zq8 \
  --config ~/.openagents/models/zealot-gate-96m-q8-v1/config.json \
  --bpe ~/.openagents/models/zealot-gate-96m-q8-v1/zealot-bpe-32k.zbpe \
  --host 127.0.0.1 \
  --port 18991
```

Query the loopback `System-1` and candidate-isolated `probe` endpoints directly:

```sh
curl -sS http://127.0.0.1:18991/v1/systemone \
  -H "Content-Type: application/json" \
  -d '{
    "turn": "pnpm test && git status --short",
    "verifierPassed": true
  }'

curl -sS http://127.0.0.1:18991/v1/zealot/probe \
  -H "Content-Type: application/json" \
  -d '{
    "state": "<|turn|><|bash|>rm -rf /Users/dev/project/.git",
    "candidates": ["allow", "prompt", "block"]
  }'
```

## Stream & seed from PirateFace, NostrFace & Hugging Face

- **Hugging Face (`FeQ8` specialist):** [OpenAgents/zealot-gate-96m-q8-v1](https://huggingface.co/OpenAgents/zealot-gate-96m-q8-v1) (Apache-2.0)
- **Hugging Face (`115B` base trunk):** [OpenAgents/zealot-base-96m-v1](https://huggingface.co/OpenAgents/zealot-base-96m-v1) (Apache-2.0)
- **PirateFace & NostrFace NIP-35:** `urn:btmh:12208b62ce02b24ea758de7282afec1e77f621b425f70260e45b40801765cee3a27f` (listing `c77db486-9134-47c8-ab3f-e30a029b2951`, NIP-35 `kind:2003` event `fff18b480f0e266892873a459284a2bc7240d0ed0861e580beee0c582d05b121`)

### PirateFace + NostrFace (BEP 52 BitTorrent v2)

```sh
# Standard BitTorrent v2 client:
aria2c "magnet:?xt=urn:btih:ffaf7e1ba7e2c3d21ab2d42b86a6a21cd7caa56b&xt=urn:btmh:12208b62ce02b24ea758de7282afec1e77f621b425f70260e45b40801765cee3a27f&dn=OpenAgents%2Fzealot-gate-96m-q8-v1&tr=udp%3A%2F%2Ftracker.pirateface.co%3A6969%2Fannounce&tr=http%3A%2F%2Ftracker.pirateface.co%3A6969%2Fannounce&tr=udp%3A%2F%2Ftracker.opentrackr.org%3A1337%2Fannounce&xl=95302068"

# Fetch & Merkle-verify every 16 KiB block of zealot-gate-96m-q8-v1.zq8 with openagents-swarm:
openagents-swarm fetch \
  --magnet "magnet:?xt=urn:btih:ffaf7e1ba7e2c3d21ab2d42b86a6a21cd7caa56b&xt=urn:btmh:12208b62ce02b24ea758de7282afec1e77f621b425f70260e45b40801765cee3a27f&dn=OpenAgents%2Fzealot-gate-96m-q8-v1&tr=udp%3A%2F%2Ftracker.pirateface.co%3A6969%2Fannounce&tr=http%3A%2F%2Ftracker.pirateface.co%3A6969%2Fannounce&xl=95302068" \
  --pieces-root 0e196fc6ba748846e831e7e81b55cacf48f9ad3cc0fcec1b00786edbbe8ebef6 \
  --btmh ef0aea4a33c5e4efd67ea9a8330fec46afbe7705152c6ab99c856c80e2b479e4 \
  --sha256 a7674c0e1f7d33844ad6161131f23ac942355454107e077626edfc9f8b1e7a88 \
  --expected-bytes 95171520 \
  --out ~/.openagents/models/zealot-gate-96m-q8-v1/zealot-gate-96m-q8-v1.zq8 \
  --final

# Seed back zero-copy (O_RDONLY):
openagents-swarm seed \
  ~/.openagents/models/zealot-gate-96m-q8-v1/zealot-gate-96m-q8-v1.zq8
```

### Hugging Face (`hf` CLI)

```sh
hf download OpenAgents/zealot-gate-96m-q8-v1 \
  --revision 0b4c4cc7e6cb688a3055836390137ed3709bea98 \
  --local-dir ~/.openagents/models/zealot-gate-96m-q8-v1
cd ~/.openagents/models/zealot-gate-96m-q8-v1 && shasum -a 256 -c SHA256SUMS.txt
```
