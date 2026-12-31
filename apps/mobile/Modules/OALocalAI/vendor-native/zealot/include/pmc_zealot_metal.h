/* Firm reason: 5 (C/ObjC Metal 4 / 3.1 compute host + iOS 0xdead10cc background drain bridge
   for apps/psionic-mobile Zealot Gym, Issue #15059; zero private AppleNeuralEngine.framework). */
#ifndef PSIONIC_MOBILE_PMC_ZEALOT_METAL_H
#define PSIONIC_MOBILE_PMC_ZEALOT_METAL_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct PmcZgMetalEngine PmcZgMetalEngine;

typedef struct {
    const float  *norms;     /* [1666]: rms_a[768], rms_f[768], rms_q[64], rms_k[64], x0_alpha[1], pad[1] */
    const float  *scales;    /* [5132]: wqkv_sc[1024], wo_sc[768], wgate_sc[12], wffgu_sc[2560], wfd_sc[768] */
    const int8_t *wqkv_i8;   /* [1024, 768] */
    const int8_t *wo_i8;     /* [768, 768] */
    const int8_t *wgate_i8;  /* [12, 768] */
    const int8_t *wffgu_i8;  /* [2560, 768] */
    const int8_t *wfd_i8;    /* [768, 1280] */
} PmcZgMetalLayerView;

PmcZgMetalEngine *pmc_zg_metal_open(char *err, size_t errcap);
void pmc_zg_metal_close(PmcZgMetalEngine *eng);
const char *pmc_zg_metal_device_name(const PmcZgMetalEngine *eng);
int pmc_zg_metal_has_m4(const PmcZgMetalEngine *eng);
size_t pmc_zg_metal_scratch_bytes(const PmcZgMetalEngine *eng);

/* Releases all transient Metal activation/scratch buffers immediately (called during iOS background drain). */
void pmc_zg_metal_drain_scratch(PmcZgMetalEngine *eng);

int pmc_zg_metal_bind_zq8(
    PmcZgMetalEngine *eng,
    uint32_t window,
    float rope_theta,
    float eps,
    const int8_t *emb_codes,
    const float  *emb_scales,
    const PmcZgMetalLayerView *layers,
    const float  *final_norm,
    const float  *w_heads,
    const float  *b_heads,
    char *err,
    size_t errcap
);

int pmc_zg_metal_forward_ex(
    PmcZgMetalEngine *eng,
    const int32_t *token_ids,
    const int32_t *doc_ids,
    const int32_t *cand_ids,
    const int32_t *rope_pos,
    int n_tokens,
    int state_len,
    int ffn_dim,
    float *out_logits,
    double *out_gpu_ms,
    char *err,
    size_t errcap
);

int pmc_zg_metal_forward(
    PmcZgMetalEngine *eng,
    const int32_t *token_ids,
    const int32_t *doc_ids,
    const int32_t *cand_ids,
    const int32_t *rope_pos,
    int n_tokens,
    int state_len,
    float *out_logits,
    double *out_gpu_ms,
    char *err,
    size_t errcap
);

int pmc_zg_metal_copy_last_norm_f32(
    PmcZgMetalEngine *eng,
    int n_tokens,
    float *out_xn
);

#ifdef __cplusplus
}
#endif

#endif
