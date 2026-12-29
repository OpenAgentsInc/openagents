#ifndef PMC_QWEN3_H
#define PMC_QWEN3_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct pmc_qwen3_ctx pmc_qwen3_ctx_t;

typedef struct {
    int32_t n_layers;
    int32_t d_model;
    int32_t d_ff;
    int32_t n_heads;
    int32_t n_kv_heads;
    int32_t head_dim;
    int32_t vocab_size;
    int32_t max_ctx;
    int64_t file_bytes;
    int64_t kv_bytes;
    bool    metal_active;
    char    device_name[128];
    char    model_name[128];
} pmc_qwen3_info_t;

typedef struct {
    int32_t max_tokens;
    float   temperature;
    float   top_p;
    float   repeat_penalty;
    bool    enable_thinking;
} pmc_qwen3_gen_opts_t;

typedef struct {
    int32_t prompt_tokens;
    int32_t generated_tokens;
    double  ttft_ms;
    double  total_ms;
    double  tokens_per_sec;
    bool    aborted;
} pmc_qwen3_gen_stats_t;

// Callback invoked on every decoded UTF-8 piece (is_thinking == true inside <think>...</think>).
// Return false to abort generation immediately.
typedef bool (*pmc_qwen3_token_cb)(const char *utf8_piece, bool is_thinking, void *user_data);

// Optional status progress callback during model load (stage label + 0..100 percent).
typedef void (*pmc_qwen3_progress_cb)(const char *stage, int percent, void *user_data);

// Loads a Qwen3 Q8_0 GGUF file via read-only mmap and initializes Metal GPU compute pipelines.
pmc_qwen3_ctx_t *pmc_qwen3_load(
    const char *gguf_path,
    int32_t max_ctx,
    pmc_qwen3_progress_cb progress_cb,
    void *progress_ud,
    char *err_buf,
    size_t err_cap
);

void pmc_qwen3_free(pmc_qwen3_ctx_t *ctx);

bool pmc_qwen3_get_info(const pmc_qwen3_ctx_t *ctx, pmc_qwen3_info_t *out_info);

// Cancels an in-flight generation cleanly (thread-safe).
void pmc_qwen3_request_abort(pmc_qwen3_ctx_t *ctx);

// Drains any in-flight Metal work cleanly before iOS backgrounding (0xdead10cc safe).
void pmc_qwen3_suspend_gpu(pmc_qwen3_ctx_t *ctx);
void pmc_qwen3_resume_gpu(pmc_qwen3_ctx_t *ctx);

typedef struct {
    pmc_qwen3_gen_opts_t base;
    const char *forced_prefix;     // Optional forced prefix prefilled in 0 decode steps (e.g. "<tool_call>\n{\"name\":\"read\",\"arguments\":")
    const char *json_schema;       // Optional #authority JsSchema JSON for Stage B arguments (NULL in prose mode)
    const char *stop_suffix;       // Optional suffix emitted once schema completes (e.g. "}\n</tool_call>")
    bool        forbid_tool_open;  // true in Stage C (FORCE_ANSWER): masks out <tool_call> token & literal "<tool_call"
} pmc_qwen3_constrained_opts_t;

// Runs full ChatML prompt tokenization + autoregressive generation with live streaming callback.
// `prompt_chatml` should already be formatted with <|im_start|>...<|im_end|> markers.
bool pmc_qwen3_generate_chatml(
    pmc_qwen3_ctx_t *ctx,
    const char *prompt_chatml,
    const pmc_qwen3_gen_opts_t *opts,
    pmc_qwen3_token_cb token_cb,
    void *token_ud,
    pmc_qwen3_gen_stats_t *out_stats,
    char *err_buf,
    size_t err_cap
);

// Stage A closed-enum logit scorer: evaluates exact log-probability of each candidate string
// in `choices[0..n_choices-1]` immediately after `prompt_chatml`, reusing KV-cache prefix `cached_ids`.
// Returns winning index in [0, n_choices - 1], or -1 on error/abort.
int32_t pmc_qwen3_score_choices(
    pmc_qwen3_ctx_t *ctx,
    const char *prompt_chatml,
    const char *const *choices,
    int32_t n_choices,
    float *out_logprobs,
    char *err_buf,
    size_t err_cap
);

// Stage B (JsSchema + jump-forward + repeat_penalty=1.0) & Stage C (forbid_tool_open) constrained generator.
bool pmc_qwen3_generate_constrained(
    pmc_qwen3_ctx_t *ctx,
    const char *prompt_chatml,
    const pmc_qwen3_constrained_opts_t *opts,
    pmc_qwen3_token_cb token_cb,
    void *token_ud,
    pmc_qwen3_gen_stats_t *out_stats,
    char *err_buf,
    size_t err_cap
);

// Internal Metal bridge structs shared between pmc_qwen3.c and pmc_qwen3_metal.m
#define PMC_Q3_MAX_LAYERS 48

// Supported GGML tensor quantization types for Metal compute dispatch
#define PMC_GGML_TYPE_F32  0u
#define PMC_GGML_TYPE_Q4_0 2u
#define PMC_GGML_TYPE_Q4_1 3u
#define PMC_GGML_TYPE_Q8_0 8u
#define PMC_GGML_TYPE_Q6_K 14u

typedef struct {
    uint64_t attn_norm_off;
    uint64_t attn_q_off;
    uint64_t attn_k_off;
    uint64_t attn_v_off;
    uint64_t attn_q_norm_off;
    uint64_t attn_k_norm_off;
    uint64_t attn_out_off;
    uint64_t ffn_norm_off;
    uint64_t ffn_gate_off;
    uint64_t ffn_up_off;
    uint64_t ffn_down_off;
    uint32_t attn_q_type;
    uint32_t attn_k_type;
    uint32_t attn_v_type;
    uint32_t attn_out_type;
    uint32_t ffn_gate_type;
    uint32_t ffn_up_type;
    uint32_t ffn_down_type;
} pmc_q3_layer_offs_t;

typedef struct {
    int32_t n_layers;
    int32_t d_model;
    int32_t d_ff;
    int32_t n_heads;
    int32_t n_kv_heads;
    int32_t head_dim;
    int32_t vocab_size;
    int32_t max_ctx;
    float   rms_eps;
    float   rope_theta;
    uint64_t tok_embd_off;
    uint64_t out_norm_off;
    uint64_t lm_head_off; // equals tok_embd_off when tied
    uint32_t tok_embd_type;
    uint32_t lm_head_type;
    pmc_q3_layer_offs_t layers[PMC_Q3_MAX_LAYERS];
} pmc_q3_metal_cfg_t;

typedef struct pmc_q3_metal_state pmc_q3_metal_state_t;

pmc_q3_metal_state_t *pmc_q3_metal_init(
    const void *mmap_base,
    size_t mmap_len,
    uint64_t tensor_data_offset,
    const pmc_q3_metal_cfg_t *cfg,
    char *device_name_out,
    size_t device_name_cap,
    char *err_buf,
    size_t err_cap
);

void pmc_q3_metal_free(pmc_q3_metal_state_t *st);
void pmc_q3_metal_reset_kv(pmc_q3_metal_state_t *st);
void pmc_q3_metal_suspend(pmc_q3_metal_state_t *st);
void pmc_q3_metal_resume(pmc_q3_metal_state_t *st);
void pmc_q3_metal_set_abort(pmc_q3_metal_state_t *st, bool aborted);

// Runs one forward step at `pos` for `token_id`. If `compute_logits` is true,
// returns pointer to `vocab_size` float32 logits owned by `st` (valid until next forward).
const float *pmc_q3_metal_forward_token(
    pmc_q3_metal_state_t *st,
    int32_t token_id,
    int32_t pos,
    bool compute_logits
);

// Runs batched prefill of `n_tokens` starting at `start_pos` inside a single command buffer,
// computing logits ONLY for the final token in the chunk.
const float *pmc_q3_metal_prefill_chunk(
    pmc_q3_metal_state_t *st,
    const int32_t *token_ids,
    int32_t n_tokens,
    int32_t start_pos,
    bool compute_last_logits
);

#ifdef __cplusplus
}
#endif

#endif
