# 275. Olmicro architecture, pins and tokenizer

> **Status: unimplemented — design draft.** This chapter specifies the
> Olmicro target contract, five-scale architecture registry, context-memory
> accounting, and OLMo 3 tokenizer admission rule for Part XXIX. No Olmicro
> pin manifest, tokenizer profile, or weight loader is implemented yet.

Every language-model target in Psionic starts with an inert, digest-bound
contract before a single matrix multiplication runs
([chapter 7](ch007-reading-original-weights.md),
[chapter 9](ch009-text-becomes-a-model-request.md),
[chapter 52](ch052-tokenizers-and-chat-templates.md)). Part XXIX applies that
discipline to Ai2's **Olmicro** suite (`allenai/olmicro`, five Apache-2.0
hybrid base models from 275M to 2.7B parameters, 1,707 checkpoints across
three training stages, audited in
[Olmicro Assessment](../../docs/research/2026-11-30-olmicro-assessment.md) and
specified in [the Olmicro target document](../docs/targets/olmicro.md)).

This chapter is both the architectural contract and the experiment ledger for
Part XXIX. Chapters [276](ch276-execute-olmicro-on-cpu-metal-and-cuda.md)
through [284](ch284-ship-local-olmicro-specialists-and-drafters.md) carry
this contract through native CPU/Metal/CUDA inference, reverse-mode
differentiation, from-scratch 3-stage training to Ai2 parity, Pylon swarm
training, zero-SFT and compiler-guided RLVR, depth/MoE/long-context
extensions, exact compiled cores, and local Desktop/Pylon deployment.

## The five-scale hybrid contract

Every Olmicro size uses the same block recipe; only width `d_model`, depth
`n_layers`, and head count `n_heads` scale:

- **4:1 hybrid schedule:** Layer `i` is full softmax attention iff
  `i % 5 == 4` (layers `4, 9, 14, ...`); the remaining 80% of layers are
  Gated DeltaNet (GDN).
- **NoPE everywhere:** Full-attention layers carry zero positional encodings
  (`rope_parameters = {"rope_theta": null}`). Causal GDN recurrence and
  4-tap depthwise convolutions supply positional structure.
- **Peri-norm on every sub-block:** Both GDN and full-attention blocks wrap
  each mixer and SwiGLU MLP with pre-norm and post-norm using standard
  multiplicative RMSNorm (`weight * rsqrt(mean(x^2) + 1e-6)`, bias-free):

```text
h0 = embed_norm(embed_tokens(id) * sqrt(d_model))
h  = h + post_attention_layernorm(mixer(input_layernorm(h)))
h  = h + post_feedforward_layernorm(mlp(ffn_layernorm(h)))
```

- **Full attention (`i % 5 == 4`):** `head_dim = 128`, `n_kv_heads = 8`
  (MHA on 275M/450M, 2:1 GQA on 810M/1.4B/2.7B), per-head QK RMSNorm of
  width `128`, and an elementwise FP32 sigmoid output gate
  `sigmoid(attn_gate(x_norm))` applied before `o_proj`.
- **Gated DeltaNet (`i % 5 != 4`):** `n_k_heads = n_v_heads = n_heads`,
  `head_k_dim = 128`, `expand_v = 2.0` (`head_v_dim = 256`), separate
  `q/k/v/a/b/g/o` projections, three 4-tap causal depthwise `conv1d` + SiLU
  layers, **`allow_neg_eigval = true` (`beta = 2.0 * sigmoid(b)`)**, decay
  `g = -exp(A_log) * softplus(a + dt_bias)`, L2-normalized `q` and `k`
  (`eps = 1e-6`, `q` scaled by `1 / sqrt(128)`), FP32 recurrent state
  `[n_heads, 128, 256]`, and gated output RMSNorm (`eps = 1e-5`, SiLU gate).
- **Wide SwiGLU MLP and untied head:** `intermediate_size = 8 * d_model`,
  bias-free; untied `embed_tokens` and `lm_head` over padded
  `vocab_size = 100,352` (`100,278` active tokens, EOS `100257`, PAD `100277`,
  no BOS).

## Worked calculation: parameter and 64K context memory accounting

Before admitting a checkpoint, verify two exact numbers by hand for Olmicro
2.7B (`d_model = 1536`, `n_layers = 30`, `n_heads = 16`, `n_kv_heads = 8`,
`6` full-attention layers, `24` GDN layers, `T = 65,536`):

1. **Embedding vs. non-embedding parameters:**
   - Input embedding table: `100,352 * 1,536 = 154,140,672` parameters.
   - Total parameters recorded in `allenai/olmicro-2.7b-base`: `2,688,613,632`.
   - Non-embedding parameters (used to compute the 100x Chinchilla Stage 1
     budget of `2,000` tokens/param): `2,688,613,632 - 154,140,672 = 2,534,472,960`.
   - Stage 1 token budget: `2,000 * 2,534,472,960 = 5,068,945,920,000`
     (`5.069T` tokens), which at `8,388,608` tokens/step equals
     `604,265.4 -> 604,266` steps—matching released `stage1-step0604266`
     exactly.
2. **65,536-token context state (BF16 KV + FP32 GDN recurrent state):**
   - Full attention (6 layers):
     `6 * 2 * 8 * 128 * 65,536 * 2 B = 1,610,612,736 B = 1.500 GiB`.
   - GDN recurrent state (24 layers, FP32, O(1) in `T`):
     `24 * 16 * 128 * 256 * 4 B = 50,331,648 B = 48.0 MiB (0.047 GiB)`.
   - GDN 3-tap conv1d state (24 layers, BF16):
     `24 * 3 * (2048 + 2048 + 4096) * 2 B = 1,179,648 B = 1.125 MiB`.
   - Total hybrid context memory: `1.548 GiB` (~`1.55 GiB`), compared with
     `30 * 256 MiB = 7.500 GiB` for a 30-layer all-attention equivalent
     (a `79.4%` reduction).
   - Repeating the same formula for 275M (`2` attention layers, `8` GDN
     layers, `8` heads): `512 MiB (KV) + 8 MiB (GDN) + 0.19 MiB (conv) = 520.2 MiB (0.51 GiB)`.

## Tokenizer and pin admission refusals

The pin manifest in `psionic/lib/model-pins.coax` and
`psionic/fixtures/models/pins/olmicro-*.json` must refuse four failure modes
atomically before loading any weight tensor:

- **Pre-tokenizer drift:** Training configs name `allenai/dolma2-tokenizer`,
  but training tokens used the OLMo 3 pre-tokenizer (`allenai/Olmo-3-1025-7B`).
  Admission runs a frozen canary check: `"2024"` must split into the OLMo 3
  tokens for `"202"` and `"4"`, never GPT-2's `"20"` and `"24"`. A mismatched
  pre-tokenizer refuses with `tokenizer_pretokenizer_mismatch`.
- **Silent RoPE injection:** Any checkpoint config whose `rope_parameters`
  sets a non-null `rope_theta` or `rope_scaling` is refused with
  `unexpected_rope_config`.
- **Stage/step branch mismatch:** Loading an intermediate branch
  (`stage<k>-step<7 digits>`) or Olmo-core bucket checkpoint requires
  verifying `SHA256SUMS` and binding `(size, stage, step, sha256)` into the
  run ledger.
- **Wrong layer cadence or head dims:** Any layer map that breaks `i % 5 == 4`
  or omits `expand_v = 2.0` (`dv = 256`) or `allow_neg_eigval = true` is
  refused with `invalid_olmicro_shape`.

## Proposed Coax ownership and promotion gate

| Proposed owner | Responsibility |
| --- | --- |
| `psionic/lib/model-pins.coax` | Add `olmicro-275m-base` through `olmicro-2.7b-base` manifests (`psionic.model-pin.v1`) |
| `psionic/lib/olmicro-config.coax` | `#authority` config validator, parameter/context-memory calculator, and tensor-name map |
| `psionic/lib/olmicro-tokens.coax` | OLMo 3 `tokenizer.json` loader and numeric/tab canary gate |
| `psionic/examples/olmicro-pin.coax` | Offline example verifying all 5 scale tables, 64K memory math, and 4 refusal cases |

To promote this draft to `implemented`: ship the `#authority` config and
tokenizer admission units with zero surviving mutants, commit the offline
`olmicro-pin.coax` example and exact transcript, demonstrate all four
deliberately broken admissions with checked exit codes, and cross-check the
parameter/layer counts against an independent Python oracle reading the
committed pin manifests.
