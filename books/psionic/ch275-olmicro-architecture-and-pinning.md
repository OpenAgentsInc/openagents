# 275. Olmicro architecture, pins and tokenizer

Every language-model target in Psionic starts with an inert, digest-bound
contract before a single matrix multiplication runs
([chapter 7](ch007-reading-original-weights.md),
[chapter 9](ch009-text-becomes-a-model-request.md),
[chapter 52](ch052-tokenizers-and-chat-templates.md)). Part XXIX applies that
discipline to Ai2's **Olmicro** suite (`allenai/olmicro`, five Apache-2.0
hybrid base models from 275M to 2.7B parameters, 1,707 checkpoints across
three training stages, audited in
[Olmicro Assessment](../../docs/research/2026-11-30-olmicro-assessment.md) and
specified in [the Olmicro target document](../../psionic/docs/targets/olmicro.md)).

This chapter implements and proves the `#authority` architecture contract,
five-scale Hugging Face pin table, exact parameter and 64K context-memory
accounting, and OLMo 3 tokenizer canary gate in Coax
([`psionic/lib/olmicro-config.coax`](../../psionic/lib/olmicro-config.coax),
[`psionic/lib/olmicro-tokens.coax`](../../psionic/lib/olmicro-tokens.coax),
[`psionic/examples/olmicro-pin.coax`](../../psionic/examples/olmicro-pin.coax)). Chapters
[276](ch276-execute-olmicro-on-cpu-metal-and-cuda.md) through
[284](ch284-ship-local-olmicro-specialists-and-drafters.md) carry this
contract through native CPU/Metal/CUDA execution, reverse-mode
differentiation, from-scratch 3-stage training to Ai2 parity, Pylon swarm
training, zero-SFT and compiler-guided RLVR, depth/MoE/long-context
extensions, exact compiled cores, and local Desktop/Pylon deployment.

## The five-scale hybrid contract

Every Olmicro size uses the same block recipe; only width `d_model`, depth
`n_layers`, and head count `n_heads` scale:

| Size | `d_model` | `n_layers` | GDN / Full | `n_heads` / `n_kv` | `ffn_hidden` | Exact params | Non-embed params | Tensors | Checkpoints |
| --- | ---: | ---: | --- | --- | ---: | ---: | ---: | ---: | ---: |
| 275M | 640 | 10 | 8 / 2 | 8 / 8 | 5,120 | 275,493,760 | 211,268,480 | 192 | 212 |
| 450M | 768 | 15 | 12 / 3 | 8 / 8 | 6,144 | 454,166,976 | 377,096,640 | 286 | 230 |
| 810M | 1,024 | 15 | 12 / 3 | 16 / 8 | 8,192 | 810,354,816 | 707,594,368 | 286 | 300 |
| 1.4B | 1,280 | 20 | 16 / 4 | 16 / 8 | 10,240 | 1,422,110,720 | 1,293,660,160 | 380 | 327 |
| 2.7B | 1,536 | 30 | 24 / 6 | 16 / 8 | 12,288 | 2,688,613,632 | 2,534,472,960 | 568 | 638 |

Six invariants hold across every size in the suite:

- **4:1 hybrid schedule:** Layer `i` is full softmax attention iff
  `i >= 4 && i % 5 == 4` (layers `4, 9, 14, ...`); the remaining 80% of
  layers are Gated DeltaNet (GDN).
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
  (`eps = 1e-6`, `q` scaled by `1 / sqrt(128)`), mandatory FP32 (or FP64
  reference) recurrent state `[n_heads, 128, 256]`, and gated output RMSNorm
  (`eps = 1e-5`, SiLU gate).
- **Wide SwiGLU MLP and untied head:** `intermediate_size = 8 * d_model`,
  bias-free; untied `embed_tokens` and `lm_head` over padded
  `vocab_size = 100,352` (`100,278` active tokens, EOS `100257`, PAD `100277`,
  no BOS).

## Worked calculation: exact parameters, stage steps, and 64K context state

Before admitting a checkpoint, verify two exact numbers by hand for Olmicro
2.7B (`d_model = 1,536`, `n_layers = 30`, `n_heads = 16`, `n_kv_heads = 8`,
`6` full-attention layers, `24` GDN layers, `T = 65,536`):

1. **Exact tensor count, parameter count, and Stage 1 step budget:**
   - Global tensors (4): `embed_tokens` (`100,352 * 1,536 = 154,140,672`),
     `lm_head` (`154,140,672`), `embed_norm` (`1,536`), `norm` (`1,536`).
     Total global: `308,284,416`.
   - Per-layer SwiGLU MLP + 4 peri-norms (7 tensors/layer, 30 layers):
     `3 * 1,536 * 12,288 + 4 * 1,536 = 56,629,248` per layer,
     `30 * 56,629,248 = 1,698,877,440`.
   - Full-attention mixer (7 tensors/layer, 6 layers):
     `1,536 * (3 * 16 + 2 * 8) * 128 + 2 * 128 = 12,583,168` per layer,
     `6 * 12,583,168 = 75,499,008`.
   - GDN mixer (13 tensors/layer, 24 layers):
     `1,536 * 16 * (256 + 768 + 2) + 4 * 16 * (256 + 256) + 32 + 256 = 25,248,032`
     per layer, `24 * 25,248,032 = 605,952,768`.
   - Exact sum: `308,284,416 + 1,698,877,440 + 75,499,008 + 605,952,768 = 2,688,613,632`
     parameters across `4 + 24 * 20 + 6 * 14 = 568` tensors—matching
     `allenai/olmicro-2.7b-base` to the single parameter.
   - Non-embedding parameters: `2,688,613,632 - 154,140,672 = 2,534,472,960`.
   - Stage 1 100x Chinchilla token budget (`2,000` tokens/param):
     `2,000 * 2,534,472,960 = 5,068,945,920,000` (`5.069T` tokens). At
     `8,388,608` tokens/step (`ceil(5,068,945,920,000 / 8,388,608)`) this
     gives `604,266` steps—matching released `stage1-step0604266` exactly.
     Stages 2 and 3 each train on `100B` tokens (`11,921` and `23,842` steps).
2. **65,536-token context state (BF16 KV + FP32 GDN recurrent state):**
   - Full attention (6 layers, BF16):
     `6 * 2 * 8 * 128 * 65,536 * 2 B = 1,610,612,736 B = 1.500 GiB`.
   - GDN recurrent state (24 layers, FP32, `O(1)` in `T`):
     `24 * 16 * 128 * 256 * 4 B = 50,331,648 B = 48.0 MiB`.
   - GDN 3-tap conv1d state (24 layers, BF16):
     `24 * 3 * 16 * (256 + 256) * 2 B = 1,179,648 B = 1.125 MiB`.
   - Total hybrid context memory: `1,662,124,032 B` (`1.548 GiB`), versus
     `30 * 256 MiB = 8,053,063,680 B` (`7.500 GiB`) for an all-attention
     30-layer model—a `79.4%` reduction.
   - Repeating the same formula for 275M (`2` attention layers, `8` GDN
     layers, `8` heads): `536,870,912 + 8,388,608 + 196,608 = 545,456,128 B`
     (`520.2 MiB`), versus `2,684,354,560 B` (`2,560 MiB`) all-attention.

## The `#authority` configuration, pin table, and accounting contract

`psionic/lib/olmicro-config.coax` owns the `#authority` types, pinned Hugging
Face commits and SHA-256 digests for all five sizes, admission gate, branch
validator, and exact accounting calculator. Its types make every refusal
reason an explicit enum variant:

<!-- source: psionic/lib/olmicro-config.coax types -->
```jai
OlmicroSize :: enum u8 { m275; m450; m810; b1_4; b2_7; }
OlmicroSsmDtype :: enum u8 { f32; f64; bf16; f16; }
OlmicroStatus :: enum u8 {
    ok;
    shape;
    cadence;
    rope;
    expand_v;
    neg_eigval;
    norm_eps;
    ssm_dtype;
    vocab;
    tied_embed;
    branch;
}
OlmicroSpec :: struct {
    d_model: int;
    n_layers: int;
    n_heads: int;
    n_kv_heads: int;
    head_dim: int;
    gdn_k_heads: int;
    gdn_v_heads: int;
    gdn_k_dim: int;
    gdn_v_dim: int;
    conv_kernel: int;
    ffn_hidden: int;
    vocab_size: int;
    active_vocab_size: int;
    eos_token_id: int;
    pad_token_id: int;
    max_position_embeddings: int;
    has_rope: bool;
    allow_neg_eigval: bool;
    use_attention_gate: bool;
    use_head_qk_norm: bool;
    peri_norm: bool;
    tie_word_embeddings: bool;
    rms_norm_eps: f32;
    gdn_norm_eps: f32;
    ssm_dtype: OlmicroSsmDtype;
}
OlmicroAccounting :: struct {
    status: OlmicroStatus;
    attn_layers: int;
    gdn_layers: int;
    tensor_count: int;
    total_params: int;
    non_embed_params: int;
    bf16_weight_bytes: int;
    kv_cache_bytes: int;
    gdn_state_bytes: int;
    gdn_conv_bytes: int;
    total_context_bytes: int;
    all_attn_context_bytes: int;
    stage1_tokens: int;
    stage1_steps: int;
    stage2_steps: int;
    stage3_steps: int;
}
OlmicroPin :: struct {
    size: OlmicroSize;
    repo_id: string;
    hf_commit: string;
    config_sha256: string;
    tokenizer_sha256: string;
    weights_sha256: string;
    checkpoints: int;
    s1_batch_tokens: int;
    s2_batch_tokens: int;
    s3_batch_tokens: int;
    s1_final_step: int;
    s2_final_step: int;
    s3_final_step: int;
}
```

The contract procedures enforce every architectural rule before any tensor
is read—refusing RoPE injection, disabled negative eigenvalues, narrow
BF16/FP16 SSM state, tied embeddings, broken 4:1 cadence, wrong `expand_v`,
mismatched norm epsilons, wrong vocab/special IDs, and invalid stage/step
branches (such as `stage2-step0000000`, which does not exist because Stages
2 and 3 resume from the previous stage's final step):

<!-- source: psionic/lib/olmicro-config.coax contract -->
```jai
olmicro_is_full_attn :: (layer: int) -> bool #export_c #effects(all) {
    return layer >= 4 && layer % OLMICRO_ATTENTION_EVERY == OLMICRO_ATTENTION_EVERY - 1;
}

olmicro_spec :: (size: OlmicroSize) -> OlmicroSpec #export_c #effects(all) {
    d := 640; layers := 10; heads := 8;
    if size == OlmicroSize.m450 { d = 768; layers = 15; }
    if size == OlmicroSize.m810 { d = 1024; layers = 15; heads = 16; }
    if size == OlmicroSize.b1_4 { d = 1280; layers = 20; heads = 16; }
    if size == OlmicroSize.b2_7 { d = 1536; layers = 30; heads = 16; }
    return OlmicroSpec.{
        d_model = d,
        n_layers = layers,
        n_heads = heads,
        n_kv_heads = OLMICRO_KV_HEADS,
        head_dim = OLMICRO_HEAD_DIM,
        gdn_k_heads = heads,
        gdn_v_heads = heads,
        gdn_k_dim = OLMICRO_HEAD_DIM,
        gdn_v_dim = OLMICRO_HEAD_DIM * OLMICRO_GDN_V_EXPAND,
        conv_kernel = OLMICRO_CONV_KERNEL,
        ffn_hidden = d * OLMICRO_FFN_MULT,
        vocab_size = OLMICRO_VOCAB_PADDED,
        active_vocab_size = OLMICRO_VOCAB_ACTIVE,
        eos_token_id = OLMICRO_EOS_ID,
        pad_token_id = OLMICRO_PAD_ID,
        max_position_embeddings = 65536,
        has_rope = false,
        allow_neg_eigval = true,
        use_attention_gate = true,
        use_head_qk_norm = true,
        peri_norm = true,
        tie_word_embeddings = false,
        rms_norm_eps = 0.000001f32,
        gdn_norm_eps = 0.00001f32,
        ssm_dtype = OlmicroSsmDtype.f32
    };
}

olmicro_pin :: (size: OlmicroSize) -> OlmicroPin #export_c #effects(all) {
    tok_sha := "18e309ad7f9c60037eaf26aca401a96128187cad2bdfa01a508dca7526bf6300";
    if size == OlmicroSize.m275 {
        return OlmicroPin.{
            size = size, repo_id = "allenai/olmicro-275m-base",
            hf_commit = "04437a6ce781aa9fbd3063f74d372cf7e1999c06",
            config_sha256 = "1900e8c4d0650adc1a522f3f1267f33dc3bab0c1dd3bd35e8d8e967861593b45",
            tokenizer_sha256 = tok_sha,
            weights_sha256 = "bb77306893c698ce69e17d66c6eb855da8766147bf6ecff74f2b5afdbe31ff9d",
            checkpoints = 212,
            s1_batch_tokens = 2621440, s2_batch_tokens = 2621440, s3_batch_tokens = 2097152,
            s1_final_step = 161186, s2_final_step = 38147, s3_final_step = 47684
        };
    }
    if size == OlmicroSize.m450 {
        return OlmicroPin.{
            size = size, repo_id = "allenai/olmicro-450m-base",
            hf_commit = "24b0186980af347b9bad0ffc5b43363fef50892b",
            config_sha256 = "6f5c395d251680423ae7fa577fb6019e8fe7ef59e7c8dcf98ab7c68dfcbac67f",
            tokenizer_sha256 = tok_sha,
            weights_sha256 = "31dffca23a3a9c1d260f966943feef888b131919e9364d0cf3cf9a0e8fe78674",
            checkpoints = 230,
            s1_batch_tokens = 4194304, s2_batch_tokens = 2621440, s3_batch_tokens = 2097152,
            s1_final_step = 179814, s2_final_step = 38147, s3_final_step = 47684
        };
    }
    if size == OlmicroSize.m810 {
        return OlmicroPin.{
            size = size, repo_id = "allenai/olmicro-810m-base",
            hf_commit = "20b0f7e2f60945e1c301a59587f093e934395854",
            config_sha256 = "588ab87f890ba6fbea75be49734bf65943ae2b32d2dae0a8d4ba038135ff4c68",
            tokenizer_sha256 = tok_sha,
            weights_sha256 = "1db8f46856b6d6caaea68e2b4b278c8118100cc98977ad6f70a0471a1ecd3b83",
            checkpoints = 300,
            s1_batch_tokens = 5242880, s2_batch_tokens = 4194304, s3_batch_tokens = 4194304,
            s1_final_step = 269926, s2_final_step = 23842, s3_final_step = 23842
        };
    }
    if size == OlmicroSize.b1_4 {
        return OlmicroPin.{
            size = size, repo_id = "allenai/olmicro-1.4b-base",
            hf_commit = "fa0993b51e6b1d0152332f4988edb7ddf9c66aeb",
            config_sha256 = "9a7c16ad813a2569a48ec7c5914c59126cc082c1e032a3029f46eb6159d75111",
            tokenizer_sha256 = tok_sha,
            weights_sha256 = "4be36b5459eb8a0348f6ebf0536ec85854bee29f8fbd1cd74f021bd178305310",
            checkpoints = 327,
            s1_batch_tokens = 8388608, s2_batch_tokens = 8388608, s3_batch_tokens = 4194304,
            s1_final_step = 308433, s2_final_step = 11921, s3_final_step = 23842
        };
    }
    return OlmicroPin.{
        size = OlmicroSize.b2_7, repo_id = "allenai/olmicro-2.7b-base",
        hf_commit = "7a7826f1f95306b8e8f11da69a4ae6905dceab89",
        config_sha256 = "5945b9c4e4ce239790f21ca05e4479ad1407caf9383274c501fa1a40ced47d67",
        tokenizer_sha256 = tok_sha,
        weights_sha256 = "fea6c5fff8fa33771978cdc47eab87f0e2b8f28c284734dde29f5dbdb65ad64a",
        checkpoints = 638,
        s1_batch_tokens = 8388608, s2_batch_tokens = 8388608, s3_batch_tokens = 4194304,
        s1_final_step = 604266, s2_final_step = 11921, s3_final_step = 23842
    };
}

olmicro_admit :: (s: OlmicroSpec) -> OlmicroStatus #export_c #effects(all) {
    if s.has_rope { return OlmicroStatus.rope; }
    if !s.allow_neg_eigval { return OlmicroStatus.neg_eigval; }
    if s.ssm_dtype != OlmicroSsmDtype.f32 && s.ssm_dtype != OlmicroSsmDtype.f64 { return OlmicroStatus.ssm_dtype; }
    if s.tie_word_embeddings { return OlmicroStatus.tied_embed; }
    if s.n_layers < OLMICRO_ATTENTION_EVERY || s.n_layers % OLMICRO_ATTENTION_EVERY != 0 { return OlmicroStatus.cadence; }
    if s.gdn_k_dim < 1 || s.gdn_v_dim != s.gdn_k_dim * OLMICRO_GDN_V_EXPAND { return OlmicroStatus.expand_v; }
    if s.rms_norm_eps != 0.000001f32 || s.gdn_norm_eps != 0.00001f32 { return OlmicroStatus.norm_eps; }
    if s.vocab_size != OLMICRO_VOCAB_PADDED || s.active_vocab_size != OLMICRO_VOCAB_ACTIVE ||
       s.eos_token_id != OLMICRO_EOS_ID || s.pad_token_id != OLMICRO_PAD_ID {
        return OlmicroStatus.vocab;
    }
    if s.d_model < 64 || s.n_heads < 1 || s.n_kv_heads < 1 || s.n_heads % s.n_kv_heads != 0 ||
       s.head_dim < 1 || s.gdn_k_heads != s.n_heads || s.gdn_v_heads != s.n_heads ||
       s.conv_kernel != OLMICRO_CONV_KERNEL || s.ffn_hidden != s.d_model * OLMICRO_FFN_MULT ||
       s.max_position_embeddings < 1 || !s.use_attention_gate || !s.use_head_qk_norm || !s.peri_norm {
        return OlmicroStatus.shape;
    }
    return OlmicroStatus.ok;
}

olmicro_check_branch :: (stage: int, step: int) -> OlmicroStatus #export_c #effects(all) {
    if stage < 1 || stage > 3 { return OlmicroStatus.branch; }
    if stage == 1 {
        if step < 0 { return OlmicroStatus.branch; }
        return OlmicroStatus.ok;
    }
    if step < 1 { return OlmicroStatus.branch; }
    return OlmicroStatus.ok;
}

olmicro_ceil_div :: (num: int, den: int) -> int #effects(all) {
    return (num + den - 1) / den;
}

olmicro_account :: (s: OlmicroSpec, seq_len: int, s1_batch: int, s2_batch: int, s3_batch: int) -> OlmicroAccounting #export_c #effects(all) {
    st := olmicro_admit(s);
    if st != OlmicroStatus.ok { return OlmicroAccounting.{status = st}; }
    if seq_len < 1 || s1_batch < 1 || s2_batch < 1 || s3_batch < 1 {
        return OlmicroAccounting.{status = OlmicroStatus.shape};
    }
    n_attn := s.n_layers / OLMICRO_ATTENTION_EVERY;
    n_gdn := s.n_layers - n_attn;
    // 4 global tensors + 20 per GDN layer + 14 per full-attention layer.
    tensors := 4 + 20 * n_gdn + 14 * n_attn;

    d := s.d_model;
    h := s.n_heads;
    hkv := s.n_kv_heads;
    dk := s.gdn_k_dim;
    dv := s.gdn_v_dim;

    embed_params := s.vocab_size * d;
    global_params := 2 * embed_params + 2 * d;
    per_layer_mlp_norm := 3 * d * s.ffn_hidden + 4 * d;
    attn_mixer := d * (3 * h + 2 * hkv) * s.head_dim + 2 * s.head_dim;
    gdn_mixer := d * h * (2 * dk + 3 * dv + 2) + s.conv_kernel * h * (2 * dk + dv) + 2 * h + dv;

    total := global_params + s.n_layers * per_layer_mlp_norm + n_attn * attn_mixer + n_gdn * gdn_mixer;
    non_embed := total - embed_params;

    // Context memory: BF16 KV cache on attention layers, FP32/FP64 GDN state, BF16 (conv_kernel-1)-tap conv state.
    ssm_elem_bytes := 4;
    if s.ssm_dtype == OlmicroSsmDtype.f64 { ssm_elem_bytes = 8; }
    kv_per_layer := 2 * hkv * s.head_dim * seq_len * 2;
    kv_bytes := n_attn * kv_per_layer;
    gdn_state := n_gdn * h * dk * dv * ssm_elem_bytes;
    gdn_conv := n_gdn * (s.conv_kernel - 1) * h * (2 * dk + dv) * 2;
    all_attn_kv := s.n_layers * kv_per_layer;

    s1_tokens := non_embed * OLMICRO_TOKENS_PER_PARAM;
    return OlmicroAccounting.{
        status = OlmicroStatus.ok,
        attn_layers = n_attn,
        gdn_layers = n_gdn,
        tensor_count = tensors,
        total_params = total,
        non_embed_params = non_embed,
        bf16_weight_bytes = total * 2,
        kv_cache_bytes = kv_bytes,
        gdn_state_bytes = gdn_state,
        gdn_conv_bytes = gdn_conv,
        total_context_bytes = kv_bytes + gdn_state + gdn_conv,
        all_attn_context_bytes = all_attn_kv,
        stage1_tokens = s1_tokens,
        stage1_steps = olmicro_ceil_div(s1_tokens, s1_batch),
        stage2_steps = olmicro_ceil_div(OLMICRO_STAGE23_TOKENS, s2_batch),
        stage3_steps = olmicro_ceil_div(OLMICRO_STAGE23_TOKENS, s3_batch)
    };
}
```

## The OLMo 3 tokenizer canary gate

Although Olmicro's training configs reference `allenai/dolma2-tokenizer` by
name, every published `tokenizer.json` (identical SHA-256 `18e309ad7f9c...`
across all five sizes) uses the **OLMo 3 pre-tokenizer**
(`allenai/Olmo-3-1025-7B`) with left-to-right `\p{N}{1,3}` digit chunking.
On the four-digit string `"2024"`:

- OLMo 3 splits `"2024"` into `"202"` (`2366`) + `"4"` (`19`).
- A GPT-2 / Dolma-2 pre-tokenizer splits `"2024"` into `"20"` (`508`) + `"24"` (`1187`).

Silently running an Olmicro checkpoint with a GPT-2 pre-tokenizer corrupts
every multi-digit number without throwing an error. `psionic/lib/olmicro-tokens.coax`
makes the canary check and `\p{N}{1,3}` digit rule an `#authority` gate:

<!-- source: psionic/lib/olmicro-tokens.coax tokenizer -->
```jai
OlmicroTokStatus :: enum u8 {
    ok;
    bad_vocab;
    unexpected_bos;
    pretokenizer_mismatch;
    bad_digit_run;
    capacity;
}

OlmicroTokMeta :: struct {
    active_vocab: int;
    padded_vocab: int;
    eos_id: int;
    pad_id: int;
    has_bos: bool;
}

olmicro_admit_tokenizer :: (meta: OlmicroTokMeta, canary_2024: []int) -> OlmicroTokStatus #export_c #effects(all) {
    if meta.active_vocab != OLMICRO_VOCAB_ACTIVE || meta.padded_vocab != OLMICRO_VOCAB_PADDED ||
       meta.eos_id != OLMICRO_EOS_ID || meta.pad_id != OLMICRO_PAD_ID {
        return OlmicroTokStatus.bad_vocab;
    }
    if meta.has_bos { return OlmicroTokStatus.unexpected_bos; }
    if canary_2024.count != 2 || canary_2024[0] != OLMICRO_CANARY_202 || canary_2024[1] != OLMICRO_CANARY_4 {
        return OlmicroTokStatus.pretokenizer_mismatch;
    }
    return OlmicroTokStatus.ok;
}

// Implements OLMo 3's \p{N}{1,3} left-to-right digit pre-tokenizer rule over an ASCII digit run:
// "2024" -> [3, 1] ("202", "4"); "1234567" -> [3, 3, 1]. Returns chunk count or negative error.
olmicro_split_digits_olmo3 :: (digits: string, out_lens: []int) -> int #export_c #effects(all) {
    if digits.count < 1 { return -1; }
    for i: 0..<digits.count {
        ch := digits[i];
        if ch < 48 || ch > 57 { return -1; }
    }
    chunks := 0;
    pos := 0;
    while pos < digits.count {
        rem := digits.count - pos;
        take := rem;
        if take > 3 { take = 3; } // mutant: equivalent // when take == 3 assigning 3 is a no-op
        if chunks >= out_lens.count { return -2; }
        out_lens[chunks] = take;
        chunks += 1;
        pos += take;
    }
    return chunks;
}
```

## Runnable pin and refusal check

`psionic/examples/olmicro-pin.coax` prints the five-scale accounting ledger,
verifies the `1,707`-checkpoint sum, runs the OLMo 3 `"2024"` canary against
a GPT-2 counterexample, and exercises five deliberately broken configs:

<!-- source: psionic/examples/olmicro-pin.coax example -->
```jai
main :: () {
    sizes := [5]OlmicroSize.[OlmicroSize.m275, OlmicroSize.m450, OlmicroSize.m810, OlmicroSize.b1_4, OlmicroSize.b2_7];
    names := [5]string.["275M", "450M", "810M", "1.4B", "2.7B"];
    total_ckpts := 0;
    for i: 0..<5 {
        spec := olmicro_spec(sizes[i]);
        pin := olmicro_pin(sizes[i]);
        acc := olmicro_account(spec, 65536, pin.s1_batch_tokens, pin.s2_batch_tokens, pin.s3_batch_tokens);
        #assert acc.status == OlmicroStatus.ok;
        total_ckpts += pin.checkpoints;
        print("Olmicro %: params=% non_embed=% tensors=% ctx64k=% B (all_attn=% B) steps=%/%/% ckpts=%\n",
            names[i], acc.total_params, acc.non_embed_params, acc.tensor_count,
            acc.total_context_bytes, acc.all_attn_context_bytes,
            acc.stage1_steps, acc.stage2_steps, acc.stage3_steps, pin.checkpoints);
    }
    print("total released checkpoints across 5 sizes x 3 stages: %\n", total_ckpts);

    // Tokenizer admission and digit-splitting canary ("2024" -> "202" + "4").
    tok_meta := OlmicroTokMeta.{
        active_vocab = OLMICRO_VOCAB_ACTIVE, padded_vocab = OLMICRO_VOCAB_PADDED,
        eos_id = OLMICRO_EOS_ID, pad_id = OLMICRO_PAD_ID, has_bos = false
    };
    olmo3_2024 := [2]int.[OLMICRO_CANARY_202, OLMICRO_CANARY_4];
    gpt2_2024 := [2]int.[OLMICRO_GPT2_20, OLMICRO_GPT2_24];
    lens: [4]int;
    chunks := olmicro_split_digits_olmo3("2024", lens[..]);
    print("tokenizer olmo3 canary: % (\"2024\" digit chunks: % -> [%, %])\n",
        tok_status_name(olmicro_admit_tokenizer(tok_meta, olmo3_2024[..])), chunks, lens[0], lens[1]);
    print("tokenizer gpt2 refusal: %\n",
        tok_status_name(olmicro_admit_tokenizer(tok_meta, gpt2_2024[..])));

    // Deliberately broken config admissions.
    base := olmicro_spec(OlmicroSize.m275);
    rope_bad := base; rope_bad.has_rope = true;
    ssm_bad := base; ssm_bad.ssm_dtype = OlmicroSsmDtype.bf16;
    cad_bad := base; cad_bad.n_layers = 12;
    neg_bad := base; neg_bad.allow_neg_eigval = false;
    print("refusals: rope=% ssm_bf16=% cadence12=% neg_eigval=% stage2_step0=%\n",
        status_name(olmicro_admit(rope_bad)),
        status_name(olmicro_admit(ssm_bad)),
        status_name(olmicro_admit(cad_bad)),
        status_name(olmicro_admit(neg_bad)),
        status_name(olmicro_check_branch(2, 0)));
}
```

Run it in debug or release mode:

```shell
./coax/bin/coax run psionic/examples/olmicro-pin.coax
```

```text
Olmicro 275M: params=275493760 non_embed=211268480 tensors=192 ctx64k=545456128 B (all_attn=2684354560 B) steps=161186/38147/47684 ckpts=212
Olmicro 450M: params=454166976 non_embed=377096640 tensors=286 ctx64k=818184192 B (all_attn=4026531840 B) steps=179814/38147/47684 ckpts=230
Olmicro 810M: params=810354816 non_embed=707594368 tensors=286 ctx64k=831062016 B (all_attn=4026531840 B) steps=269926/23842/23842 ckpts=300
Olmicro 1.4B: params=1422110720 non_embed=1293660160 tensors=380 ctx64k=1108082688 B (all_attn=5368709120 B) steps=308433/11921/23842 ckpts=327
Olmicro 2.7B: params=2688613632 non_embed=2534472960 tensors=568 ctx64k=1662124032 B (all_attn=8053063680 B) steps=604266/11921/23842 ckpts=638
total released checkpoints across 5 sizes x 3 stages: 1707
tokenizer olmo3 canary: ok ("2024" digit chunks: 2 -> [3, 1])
tokenizer gpt2 refusal: pretokenizer_mismatch
refusals: rope=rope ssm_bf16=ssm_dtype cadence12=cadence neg_eigval=neg_eigval stage2_step0=branch
```

## Verification and mutation coverage

- **Independent oracle:** `python3 psionic/tests/olmicro_pin_oracle.py`
  recomputes all five scales from closed-form Python equations and diffs its
  9-line ledger byte-for-byte against `./coax/bin/coax run psionic/examples/olmicro-pin.coax`
  and `psionic/fixtures/olmicro-pin.out`.
- **Mutation checks (`#authority;`):** `./coax/bin/coax mutate psionic/lib/olmicro-config.coax --root-only`
  kills `298/298` mutants (`0` survived); `./coax/bin/coax mutate psionic/lib/olmicro-tokens.coax --root-only`
  kills `54/55` mutants (`0` survived, `1` marked equivalent).
- **Real checkpoint confirmation:** Against the downloaded
  `allenai/olmicro-275m-base@04437a6ce781aa9fbd3063f74d372cf7e1999c06`
  `model.safetensors`, `config.json`, and `tokenizer.json`, every SHA-256
  digest, the `192`-tensor / `275,493,760`-parameter count, and token IDs
  `2366` (`"202"`) and `19` (`"4"`) match the pinned contract exactly
  ([verification record](../../docs/verification/psionic-ch276-olmicro-2026-11-30.md)).
