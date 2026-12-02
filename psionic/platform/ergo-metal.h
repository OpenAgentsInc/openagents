/* Firm reason: 5 (pure-C11 API header for Apple Metal 4 zero-copy 65-shard Ergo Sub-MoE + Ergo-dspark engine shared by ergo-metal.c and ergo_metal_test.c) */
#ifndef PSIONIC_ERGO_METAL_H
#define PSIONIC_ERGO_METAL_H

#include "ergo-qpack.h"
#include "metal-host.h"
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct ErgoMetalEngine ErgoMetalEngine;

typedef struct {
    const char *model_dir;          /* directory containing shard-00.qpack .. shard-NN.qpack */
    const char *dspark_path;        /* optional path to dspark.qpack (auto-detected in model_dir if NULL) */
    const char *kernel_metal_path;  /* path to coax metal-compute output of metal-kernels.coax */
    int         recipe_id;          /* ErQuantRecipe (default 5 = maya_s) */
    int         max_seq;            /* default 32768 (or smaller in unit tests) */
    int         local_ring_slots;   /* default 2048 (>= 512 local window + Turn-2 rewind margin) */
    int         prefill_chunk;      /* default 64 */
    int         spec_k;             /* 0 = B=1 baseline, 1..7 = Ergo-dspark speculative verify */
    bool        dynamic_dl_gate;    /* true = apply ch102 dl_choose expected-gain draft length gate */
    double      bound_kl;           /* QzBound max KLD (default 0.35) */
    double      bound_agreement;    /* QzBound min top-1 agreement (default 0.50) */
} ErgoMetalConfig;

typedef struct {
    int      n_prompt;
    int      cached_prefix;
    int      generated;
    int      cycles;
    int      accepted_drafts;
    int      total_draft_trials;
    int      chosen_k_last;
    double   prefill_ms;
    double   decode_ms;
    double   decode_tok_s;
    double   avg_draft_ms;
    double   avg_verify_ms;
    double   avg_accept;
    double   mean_pred_alpha;
    double   emp_step_alpha;
    double   ch102_expected_toks;
} ErgoGenStats;

typedef bool (*ErgoTokenCallback)(int32_t token_id, double step_sec, void *user);

void ergo_metal_default_config(ErgoMetalConfig *cfg);

int ergo_metal_open(const ErgoMetalConfig *cfg, ErgoMetalEngine **out_eng, char *err, size_t err_cap);
void ergo_metal_close(ErgoMetalEngine *eng);

/* Reset prefix KV cache state (used between independent benchmark runs). */
void ergo_metal_reset_kv(ErgoMetalEngine *eng);

/* Dynamically adjust spec_k (0..7), ch102 gate, and OpenAI repetition penalties without unmapping shards! */
void ergo_metal_set_spec(ErgoMetalEngine *eng, int spec_k, bool dynamic_dl_gate);
void ergo_metal_set_penalties(ErgoMetalEngine *eng, float freq_penalty, float pres_penalty, float rep_penalty);

/* Query model metadata & device telemetry */
int      ergo_metal_num_layers(const ErgoMetalEngine *eng);
int      ergo_metal_num_experts(const ErgoMetalEngine *eng);
int      ergo_metal_vocab_size(const ErgoMetalEngine *eng);
int      ergo_metal_max_seq(const ErgoMetalEngine *eng);
bool     ergo_metal_has_dspark(const ErgoMetalEngine *eng);
uint64_t ergo_metal_weights_bytes(const ErgoMetalEngine *eng);
uint64_t ergo_metal_kv_bytes(const ErgoMetalEngine *eng);

/* Greedy autoregressive / DSpark speculative generation with automatic prefix KV cache reuse. */
int ergo_metal_generate(
    ErgoMetalEngine   *eng,
    const int32_t     *prompt_ids,
    int                n_prompt,
    int                max_new_tokens,
    int32_t           *out_ids,
    int               *out_n_gen,
    ErgoGenStats      *out_stats,
    ErgoTokenCallback  on_token,
    void              *on_token_user,
    char              *err,
    size_t             err_cap
);

/* Direct Metal 4 kernel test entry points for psionic/tests/ergo_metal_test.c */
int ergo_metal_test_matvec(
    const char    *kernel_metal_path,
    uint32_t       qtype,
    int            rows,
    int            cols,
    int            nb,
    const uint8_t *w_bytes,
    size_t         w_len,
    const uint8_t *scales_bytes,
    size_t         scales_len,
    const float   *x_in,
    float         *y_out,
    char          *err,
    size_t         err_cap
);

int ergo_metal_test_prefill_mm(
    const char    *kernel_metal_path,
    uint32_t       qtype,
    int            rows,
    int            cols,
    int            n_tok,
    const uint8_t *w_bytes,
    size_t         w_len,
    const uint8_t *scales_bytes,
    size_t         scales_len,
    const float   *x_in,
    float         *y_out,
    char          *err,
    size_t         err_cap
);

int ergo_metal_test_fp8_kv_attn(
    const char  *kernel_metal_path,
    int          seq_len,
    int          q_heads,
    int          kv_heads,
    const float *qkv_seq,
    const float *q_norm,
    const float *k_norm,
    float       *attn_out,
    char        *err,
    size_t       err_cap
);

#ifdef __cplusplus
}
#endif

#endif /* PSIONIC_ERGO_METAL_H */
