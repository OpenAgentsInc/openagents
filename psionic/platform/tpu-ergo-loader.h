/* Firm reason: 5 (pure-C11 streaming safetensors shard reader and TP-sharded PJRT
   uploader for Amazon-FMR/Ergo onto Cloud TPU devices; zero Python; matches exact
   tensor names, layouts, and TP sharding rules from psionic/lib/tpu/ergo-graph.coax
   and psionic/platform/ergo-tp16-fast.cu). */
#ifndef PSIONIC_TPU_ERGO_LOADER_H
#define PSIONIC_TPU_ERGO_LOADER_H

#include "tpu-host.h"

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* Exact @main input argument indices for psionic/lib/tpu/ergo-graph.coax. */
enum {
    PT_ERGO_ARG_TOK_IDS = 0,
    PT_ERGO_ARG_POS = 1,
    PT_ERGO_ARG_ROPE_COS = 2,
    PT_ERGO_ARG_ROPE_SIN = 3,
    PT_ERGO_ARG_K_LOCAL = 4,
    PT_ERGO_ARG_V_LOCAL = 5,
    PT_ERGO_ARG_K_GLOBAL = 6,
    PT_ERGO_ARG_V_GLOBAL = 7,
    PT_ERGO_ARG_TOK_EMB = 8,
    PT_ERGO_ARG_FINAL_NORM = 9,
    PT_ERGO_ARG_LM_HEAD = 10,
    PT_ERGO_ARG_L0_ATTN_NORM = 11,
    PT_ERGO_ARG_L0_WQKV = 12,
    PT_ERGO_ARG_L0_Q_NORM = 13,
    PT_ERGO_ARG_L0_K_NORM = 14,
    PT_ERGO_ARG_L0_WO = 15,
    PT_ERGO_ARG_L0_POST_ATTN = 16,
    PT_ERGO_ARG_L0_ATTN_BG = 17,
    PT_ERGO_ARG_L0_ATTN_RG = 18,
    PT_ERGO_ARG_L0_FFN_NORM = 19,
    PT_ERGO_ARG_L0_UP = 20,
    PT_ERGO_ARG_L0_DN = 21,
    PT_ERGO_ARG_L0_POST_FFN = 22,
    PT_ERGO_ARG_L0_FFN_BG = 23,
    PT_ERGO_ARG_L0_FFN_RG = 24,
    PT_ERGO_ARG_M_ATTN_NORM = 25,
    PT_ERGO_ARG_M_WQKV = 26,
    PT_ERGO_ARG_M_Q_NORM = 27,
    PT_ERGO_ARG_M_K_NORM = 28,
    PT_ERGO_ARG_M_WO = 29,
    PT_ERGO_ARG_M_POST_ATTN = 30,
    PT_ERGO_ARG_M_ATTN_BG = 31,
    PT_ERGO_ARG_M_ATTN_RG = 32,
    PT_ERGO_ARG_M_FFN_NORM = 33,
    PT_ERGO_ARG_M_ROUTER_W = 34,
    PT_ERGO_ARG_M_ROUTER_B = 35,
    PT_ERGO_ARG_M_UP_P = 36,
    PT_ERGO_ARG_M_UP_S = 37,
    PT_ERGO_ARG_M_DN_P = 38,
    PT_ERGO_ARG_M_DN_S = 39,
    PT_ERGO_ARG_M_ENORM = 40,
    PT_ERGO_ARG_M_SH_UP = 41,
    PT_ERGO_ARG_M_SH_DN = 42,
    PT_ERGO_ARG_M_SH_NORM = 43,
    PT_ERGO_ARG_M_POST_FFN = 44,
    PT_ERGO_ARG_M_FFN_BG = 45,
    PT_ERGO_ARG_M_FFN_RG = 46,
    PT_ERGO_NUM_ARGS = 47
};

typedef struct {
    int64_t n_layers;        /* 2..64 (layer 0 dense, layers 1..n_layers-1 MoE) */
    int64_t hidden;          /* 8192 */
    int64_t q_heads;         /* 64 */
    int64_t kv_heads;        /* 8 */
    int64_t head_dim;        /* 128 */
    int64_t dense_inter;     /* 32768 */
    int64_t moe_inter;       /* 4096 */
    int64_t shared_inter;    /* 8192 */
    int64_t experts;         /* 256 */
    int64_t vocab;           /* 262144 */
    int64_t local_window;    /* 512 */
    int64_t global_every;    /* 4 */
    int64_t max_global_seq;  /* e.g. 2048 */
    int64_t tp_ways;         /* 1..64 addressable PJRT devices */
    double rope_theta;       /* 1000000.0 (if <= 0, defaults to 1000000.0) */
} PtErgoLoaderConfig;

typedef struct {
    PtErgoLoaderConfig cfg;
    PtReplicatedBuffer slots[PT_ERGO_NUM_ARGS]; /* slots 2..46 populated on load */
    size_t bytes_per_device;                    /* total weight+rope+KV bytes uploaded/dev */
    double load_seconds;
} PtErgoModel;

/* Precompute F32 branch_gate & residual_gate from F32 residual.scale in float64. */
void pt_ergo_precompute_residual_gate(const float *weight, size_t n,
                                      float *out_bg, float *out_rg);

/* Precompute interleaved RoPE cos/sin tables [max_seq, head_dim/2] in float64 -> F32. */
void pt_ergo_precompute_rope(int64_t max_seq, int64_t head_dim, double rope_theta,
                             float *out_cos, float *out_sin);

/* Stream Amazon-FMR/Ergo safetensors shards from model_dir directly onto cfg->tp_ways
   PJRT devices, precomputing RoPE tables & residual gate constants and allocating
   zero-initialized local/global KV caches. Zero Python. */
PtStatus pt_ergo_load_safetensors(const char *model_dir, const PtErgoLoaderConfig *cfg,
                                  PtErgoModel *out, char *err_buf, size_t err_cap);

/* Zero-reset KV caches (slots 4..7) without reloading weights. */
PtStatus pt_ergo_reset_kv_caches(PtErgoModel *model);

/* Destroy all replicated device buffers owned by model. */
PtStatus pt_ergo_model_destroy(PtErgoModel *model);

#ifdef __cplusplus
}
#endif

#endif /* PSIONIC_TPU_ERGO_LOADER_H */
