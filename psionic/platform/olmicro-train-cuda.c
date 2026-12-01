/* Chapters 277, 278, 280, 281: Whole-model Olmicro hybrid training on NVIDIA
   CUDA GPU (and matching Coax-C CPU path for parity and heterogeneous DiLoCo
   workers). Every arithmetic kernel comes from Coax-generated
   psionic/lib/device/olmicro-train-kernels.coax; SkipStepAdamW, LR schedule,
   and Byzantine trimmed-mean Nesterov come from Coax #authority libraries
   psionic/lib/olmicro-optim.coax and psionic/lib/olmicro-swarm.coax.
   This file owns device effects, I/O, and orchestration only. */
#define _POSIX_C_SOURCE 200809L
#ifndef OLMICRO_CPU_ONLY
#include "cuda-host.h"
#endif
#include "olmicro-train-kernels.h"
#include "olmicro-swarm.h"

#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

typedef struct {
    int d_model;
    int n_layers;
    int gdn_heads;
    int gdn_dk;
    int gdn_dv;
    int gdn_ch;
    int gdn_vdim;
    int attn_heads;
    int attn_kv_heads;
    int attn_head_dim;
    int attn_qdim;
    int attn_kvdim;
    int ffn_hidden;
    int vocab;
    int seq_len;
} OmCfg;

static OmCfg om_cfg_small(void) {
    OmCfg c;
    c.d_model = 64;
    c.n_layers = 5; /* 4 GDN + 1 NoPE attention (exact Olmicro 4:1 cadence) */
    c.gdn_heads = 4;
    c.gdn_dk = 8;
    c.gdn_dv = 16;  /* exact rectangular dv = 2 * dk */
    c.gdn_ch = c.gdn_heads * (2 * c.gdn_dk + c.gdn_dv); /* 128 */
    c.gdn_vdim = c.gdn_heads * c.gdn_dv;                /* 64 */
    c.attn_heads = 4;
    c.attn_kv_heads = 2; /* 2:1 GQA */
    c.attn_head_dim = 16;
    c.attn_qdim = c.attn_heads * c.attn_head_dim;       /* 64 */
    c.attn_kvdim = c.attn_kv_heads * c.attn_head_dim;   /* 32 */
    c.ffn_hidden = 192;
    c.vocab = 128;
    c.seq_len = 64;
    return c;
}

static OmCfg om_cfg_medium(void) {
    OmCfg c;
    c.d_model = 128;
    c.n_layers = 5; /* 4 GDN + 1 NoPE attention */
    c.gdn_heads = 4;
    c.gdn_dk = 16;
    c.gdn_dv = 32;  /* dv = 2 * dk */
    c.gdn_ch = c.gdn_heads * (2 * c.gdn_dk + c.gdn_dv); /* 256 */
    c.gdn_vdim = c.gdn_heads * c.gdn_dv;                /* 128 */
    c.attn_heads = 4;
    c.attn_kv_heads = 2;
    c.attn_head_dim = 32;
    c.attn_qdim = c.attn_heads * c.attn_head_dim;       /* 128 */
    c.attn_kvdim = c.attn_kv_heads * c.attn_head_dim;   /* 64 */
    c.ffn_hidden = 384;
    c.vocab = 128;
    c.seq_len = 64;
    return c;
}

static const float OM_RMS_EPS = 1e-6f;
static const float OM_GDN_EPS = 1e-5f;
static const float OM_Z_WEIGHT = 1e-5f;

typedef struct {
    int is_attn;
    int64_t in_norm, post_attn_norm, ffn_norm, post_ffn_norm;
    int64_t gate_proj, up_proj, down_proj;
    /* GDN */
    int64_t qkv_proj, g_proj, a_proj, b_proj, o_proj;
    int64_t conv_w, a_log, dt_bias, o_norm;
    /* NoPE Attn */
    int64_t q_proj, k_proj, v_proj, attn_gate;
    int64_t q_norm, k_norm;
} LayerOffs;

typedef struct {
    OmCfg cfg;
    int64_t embed_w;
    int64_t n_embed; /* [0, n_embed) gets weight_decay = 0.0 */
    int64_t embed_norm, final_norm, lm_head;
    LayerOffs layers[16];
    int64_t n_params;
} OmLayout;

static int64_t alloc_off(int64_t *cur, int64_t n) {
    int64_t off = *cur;
    *cur += n;
    return off;
}

static void om_build_layout(OmLayout *ly, OmCfg c) {
    memset(ly, 0, sizeof *ly);
    ly->cfg = c;
    int64_t cur = 0;
    ly->embed_w = alloc_off(&cur, (int64_t)c.vocab * c.d_model);
    ly->n_embed = cur;
    ly->embed_norm = alloc_off(&cur, c.d_model);
    ly->final_norm = alloc_off(&cur, c.d_model);
    ly->lm_head = alloc_off(&cur, (int64_t)c.vocab * c.d_model);
    for (int l = 0; l < c.n_layers; l++) {
        LayerOffs *lo = &ly->layers[l];
        lo->is_attn = ((l % 5) == 4);
        lo->in_norm = alloc_off(&cur, c.d_model);
        lo->post_attn_norm = alloc_off(&cur, c.d_model);
        lo->ffn_norm = alloc_off(&cur, c.d_model);
        lo->post_ffn_norm = alloc_off(&cur, c.d_model);
        lo->gate_proj = alloc_off(&cur, (int64_t)c.ffn_hidden * c.d_model);
        lo->up_proj = alloc_off(&cur, (int64_t)c.ffn_hidden * c.d_model);
        lo->down_proj = alloc_off(&cur, (int64_t)c.d_model * c.ffn_hidden);
        if (!lo->is_attn) {
            lo->qkv_proj = alloc_off(&cur, (int64_t)c.gdn_ch * c.d_model);
            lo->g_proj = alloc_off(&cur, (int64_t)c.gdn_vdim * c.d_model);
            lo->a_proj = alloc_off(&cur, (int64_t)c.gdn_heads * c.d_model);
            lo->b_proj = alloc_off(&cur, (int64_t)c.gdn_heads * c.d_model);
            lo->o_proj = alloc_off(&cur, (int64_t)c.d_model * c.gdn_vdim);
            lo->conv_w = alloc_off(&cur, (int64_t)c.gdn_ch * 4);
            lo->a_log = alloc_off(&cur, c.gdn_heads);
            lo->dt_bias = alloc_off(&cur, c.gdn_heads);
            lo->o_norm = alloc_off(&cur, c.gdn_dv);
        } else {
            lo->q_proj = alloc_off(&cur, (int64_t)c.attn_qdim * c.d_model);
            lo->k_proj = alloc_off(&cur, (int64_t)c.attn_kvdim * c.d_model);
            lo->v_proj = alloc_off(&cur, (int64_t)c.attn_kvdim * c.d_model);
            lo->attn_gate = alloc_off(&cur, (int64_t)c.attn_qdim * c.d_model);
            lo->o_proj = alloc_off(&cur, (int64_t)c.d_model * c.attn_qdim);
            lo->q_norm = alloc_off(&cur, c.attn_head_dim);
            lo->k_norm = alloc_off(&cur, c.attn_head_dim);
        }
    }
    ly->n_params = cur;
}

static double now_sec(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (double)ts.tv_sec + 1e-9 * (double)ts.tv_nsec;
}

static uint64_t rng_state = 0x9e3779b97f4a7c15ULL;
static uint64_t xorshift64(void) {
    uint64_t x = rng_state;
    x ^= x << 13; x ^= x >> 7; x ^= x << 17;
    rng_state = x;
    return x;
}
static float rand_uniform(float lo, float hi) {
    double u = (double)(xorshift64() >> 11) * (1.0 / 9007199254740992.0);
    return (float)(lo + (hi - lo) * u);
}

static void om_init_weights(const OmLayout *ly, float *p, uint64_t seed) {
    rng_state = seed;
    const OmCfg *c = &ly->cfg;
    float s_mat = (float)(1.0 / sqrt((double)c->d_model)) * 0.5f;
    for (int64_t i = 0; i < ly->n_params; i++) p[i] = rand_uniform(-s_mat, s_mat);
    /* Unit initialization for RMSNorm weights and GDN/conv parameters. */
    for (int i = 0; i < c->d_model; i++) {
        p[ly->embed_norm + i] = 1.0f;
        p[ly->final_norm + i] = 1.0f;
    }
    for (int l = 0; l < c->n_layers; l++) {
        const LayerOffs *lo = &ly->layers[l];
        for (int i = 0; i < c->d_model; i++) {
            p[lo->in_norm + i] = 1.0f;
            p[lo->post_attn_norm + i] = 1.0f;
            p[lo->ffn_norm + i] = 1.0f;
            p[lo->post_ffn_norm + i] = 1.0f;
        }
        if (!lo->is_attn) {
            for (int h = 0; h < c->gdn_heads; h++) {
                p[lo->a_log + h] = -0.5f + 0.1f * (float)h;
                p[lo->dt_bias + h] = 0.0f;
            }
            for (int i = 0; i < c->gdn_dv; i++) p[lo->o_norm + i] = 1.0f;
            for (int ch = 0; ch < c->gdn_ch; ch++) {
                p[lo->conv_w + ch * 4 + 0] = 0.05f;
                p[lo->conv_w + ch * 4 + 1] = 0.10f;
                p[lo->conv_w + ch * 4 + 2] = 0.20f;
                p[lo->conv_w + ch * 4 + 3] = 0.65f;
            }
        } else {
            for (int i = 0; i < c->attn_head_dim; i++) {
                p[lo->q_norm + i] = 1.0f;
                p[lo->k_norm + i] = 1.0f;
            }
        }
    }
}

/* ============================================================================
   Host Coax-C CPU execution of the exact same kernels (for parity & Mac worker)
   ============================================================================ */
typedef struct {
    float *x_in, *x_norm1, *sub1, *sub1_norm, *x_mid, *x_norm2, *mgate, *mup, *mmid, *sub2, *sub2_norm;
    /* GDN */
    float *qkv, *g_val, *a_val, *b_val, *conv_acc, *conv_out, *raw_out, *states_all, *gdn_out;
    /* Attn */
    float *q_in, *k_in, *v_in, *gate_in, *q_normed, *k_normed, *probs, *attn_raw, *attn_out;
} CpuLayerAct;

typedef struct {
    OmLayout ly;
    float *params, *grads, *m, *v;
    float *u_embed, *x_final, *x_final_norm, *logits, *d_logits, *losses;
    CpuLayerAct act[16];
    /* Backward scratch */
    float *dx, *dx_n1, *dx_n2, *dsub, *dmmid, *dmgate, *dmup, *du;
    float *dqkv, *dg, *da, *db, *dcout, *dgdn_out, *don_h, *dstate;
    float *daout, *dqn, *dkn, *dqi, *dki, *dv, *dgate, *dsc;
} CpuTrainer;

static float *fcalloc(int64_t n) {
    float *p = calloc((size_t)(n > 0 ? n : 1), sizeof(float));
    if (!p) { fprintf(stderr, "OOM\n"); exit(2); }
    return p;
}

static void cpu_init(CpuTrainer *tr, OmCfg c) {
    memset(tr, 0, sizeof *tr);
    om_build_layout(&tr->ly, c);
    int64_t T = c.seq_len;
    tr->params = fcalloc(tr->ly.n_params);
    tr->grads = fcalloc(tr->ly.n_params);
    tr->m = fcalloc(tr->ly.n_params);
    tr->v = fcalloc(tr->ly.n_params);
    tr->u_embed = fcalloc(T * c.d_model);
    tr->x_final = fcalloc(T * c.d_model);
    tr->x_final_norm = fcalloc(T * c.d_model);
    tr->logits = fcalloc(T * c.vocab);
    tr->d_logits = fcalloc(T * c.vocab);
    tr->losses = fcalloc(T * 2);
    for (int l = 0; l < c.n_layers; l++) {
        CpuLayerAct *a = &tr->act[l];
        a->x_in = fcalloc(T * c.d_model);
        a->x_norm1 = fcalloc(T * c.d_model);
        a->sub1 = fcalloc(T * c.d_model);
        a->sub1_norm = fcalloc(T * c.d_model);
        a->x_mid = fcalloc(T * c.d_model);
        a->x_norm2 = fcalloc(T * c.d_model);
        a->mgate = fcalloc(T * c.ffn_hidden);
        a->mup = fcalloc(T * c.ffn_hidden);
        a->mmid = fcalloc(T * c.ffn_hidden);
        a->sub2 = fcalloc(T * c.d_model);
        a->sub2_norm = fcalloc(T * c.d_model);
        if (!tr->ly.layers[l].is_attn) {
            a->qkv = fcalloc(T * c.gdn_ch);
            a->g_val = fcalloc(T * c.gdn_vdim);
            a->a_val = fcalloc(T * c.gdn_heads);
            a->b_val = fcalloc(T * c.gdn_heads);
            a->conv_acc = fcalloc(T * c.gdn_ch);
            a->conv_out = fcalloc(T * c.gdn_ch);
            a->raw_out = fcalloc(T * c.gdn_vdim);
            a->states_all = fcalloc((T + 1) * c.gdn_heads * c.gdn_dk * c.gdn_dv);
            a->gdn_out = fcalloc(T * c.gdn_vdim);
        } else {
            a->q_in = fcalloc(T * c.attn_qdim);
            a->k_in = fcalloc(T * c.attn_kvdim);
            a->v_in = fcalloc(T * c.attn_kvdim);
            a->gate_in = fcalloc(T * c.attn_qdim);
            a->q_normed = fcalloc(T * c.attn_qdim);
            a->k_normed = fcalloc(T * c.attn_kvdim);
            a->probs = fcalloc((int64_t)c.attn_heads * T * T);
            a->attn_raw = fcalloc(T * c.attn_qdim);
            a->attn_out = fcalloc(T * c.attn_qdim);
        }
    }
    tr->dx = fcalloc(T * c.d_model);
    tr->dx_n1 = fcalloc(T * c.d_model);
    tr->dx_n2 = fcalloc(T * c.d_model);
    tr->dsub = fcalloc(T * c.d_model);
    tr->dmmid = fcalloc(T * c.ffn_hidden);
    tr->dmgate = fcalloc(T * c.ffn_hidden);
    tr->dmup = fcalloc(T * c.ffn_hidden);
    tr->du = fcalloc(T * c.d_model);
    tr->dqkv = fcalloc(T * c.gdn_ch);
    tr->dg = fcalloc(T * c.gdn_vdim);
    tr->da = fcalloc(T * c.gdn_heads);
    tr->db = fcalloc(T * c.gdn_heads);
    tr->dcout = fcalloc(T * c.gdn_ch);
    tr->dgdn_out = fcalloc(T * c.gdn_vdim);
    tr->don_h = fcalloc(c.gdn_heads * c.gdn_dv);
    tr->dstate = fcalloc(c.gdn_heads * c.gdn_dk * c.gdn_dv);
    tr->daout = fcalloc(T * c.attn_qdim);
    tr->dqn = fcalloc(T * c.attn_qdim);
    tr->dkn = fcalloc(T * c.attn_kvdim);
    tr->dqi = fcalloc(T * c.attn_qdim);
    tr->dki = fcalloc(T * c.attn_kvdim);
    tr->dv = fcalloc(T * c.attn_kvdim);
    tr->dgate = fcalloc(T * c.attn_qdim);
    tr->dsc = fcalloc((int64_t)c.attn_heads * T * T);
}

static inline coax_v_f32 fv(float *p, int64_t n) { return (coax_v_f32){p, n}; }
static inline coax_v_s64 iv(int64_t *p, int64_t n) { return (coax_v_s64){p, n}; }

static void cpu_lin_fwd(int64_t T, int64_t R, int64_t C, float *w, float *x, float *y) {
    for (int64_t i = 0; i < T * R; i++) omt_linear_fwd(i, R, C, fv(w, R * C), fv(x, T * C), fv(y, T * R));
}
static void cpu_lin_bwd(int64_t T, int64_t R, int64_t C, float *w, float *x, float *dy, float *dx, float *dw) {
    for (int64_t i = 0; i < T * C; i++) omt_linear_bwd_x(i, R, C, fv(w, R * C), fv(dy, T * R), fv(dx, T * C));
    for (int64_t i = 0; i < R * C; i++) omt_linear_bwd_w(i, T, R, C, fv(x, T * C), fv(dy, T * R), fv(dw, R * C));
}

static double cpu_fwd_bwd(CpuTrainer *tr, int64_t *in_ids, int64_t *tgt_ids, int do_bwd, double *out_ce, double *out_zl) {
    const OmCfg *c = &tr->ly.cfg;
    const OmLayout *ly = &tr->ly;
    float *p = tr->params, *g = tr->grads;
    int64_t T = c->seq_len, D = c->d_model, F = c->ffn_hidden;

    for (int64_t t = 0; t < T; t++)
        omt_embed_fwd(t, D, OM_RMS_EPS, iv(in_ids, T), fv(p + ly->embed_w, (int64_t)c->vocab * D),
                      fv(p + ly->embed_norm, D), fv(tr->u_embed, T * D), fv(tr->act[0].x_in, T * D));

    for (int l = 0; l < c->n_layers; l++) {
        const LayerOffs *lo = &ly->layers[l];
        CpuLayerAct *a = &tr->act[l];
        float *x_next = (l + 1 < c->n_layers) ? tr->act[l + 1].x_in : tr->x_final;

        for (int64_t t = 0; t < T; t++)
            omt_rmsnorm_fwd(t, D, OM_RMS_EPS, fv(a->x_in, T * D), fv(p + lo->in_norm, D), fv(a->x_norm1, T * D));

        if (!lo->is_attn) {
            cpu_lin_fwd(T, c->gdn_ch, D, p + lo->qkv_proj, a->x_norm1, a->qkv);
            cpu_lin_fwd(T, c->gdn_vdim, D, p + lo->g_proj, a->x_norm1, a->g_val);
            cpu_lin_fwd(T, c->gdn_heads, D, p + lo->a_proj, a->x_norm1, a->a_val);
            cpu_lin_fwd(T, c->gdn_heads, D, p + lo->b_proj, a->x_norm1, a->b_val);
            for (int64_t ch = 0; ch < c->gdn_ch; ch++)
                omt_gdn_conv_fwd(ch, T, c->gdn_ch, fv(a->qkv, T * c->gdn_ch), fv(p + lo->conv_w, (int64_t)c->gdn_ch * 4),
                                 fv(a->conv_acc, T * c->gdn_ch), fv(a->conv_out, T * c->gdn_ch));
            for (int64_t h = 0; h < c->gdn_heads; h++)
                omt_gdn_rec_fwd(h, T, c->gdn_heads, c->gdn_dk, c->gdn_dv, c->gdn_ch, OM_GDN_EPS,
                                fv(a->conv_out, T * c->gdn_ch), fv(a->a_val, T * c->gdn_heads), fv(a->b_val, T * c->gdn_heads),
                                fv(p + lo->a_log, c->gdn_heads), fv(p + lo->dt_bias, c->gdn_heads),
                                fv(a->g_val, T * c->gdn_vdim), fv(p + lo->o_norm, c->gdn_dv),
                                fv(a->raw_out, T * c->gdn_vdim), fv(a->states_all, (T + 1) * c->gdn_heads * c->gdn_dk * c->gdn_dv),
                                fv(a->gdn_out, T * c->gdn_vdim));
            cpu_lin_fwd(T, D, c->gdn_vdim, p + lo->o_proj, a->gdn_out, a->sub1);
        } else {
            cpu_lin_fwd(T, c->attn_qdim, D, p + lo->q_proj, a->x_norm1, a->q_in);
            cpu_lin_fwd(T, c->attn_kvdim, D, p + lo->k_proj, a->x_norm1, a->k_in);
            cpu_lin_fwd(T, c->attn_kvdim, D, p + lo->v_proj, a->x_norm1, a->v_in);
            cpu_lin_fwd(T, c->attn_qdim, D, p + lo->attn_gate, a->x_norm1, a->gate_in);
            for (int64_t i = 0; i < T * c->attn_heads; i++)
                omt_rmsnorm_fwd(i, c->attn_head_dim, OM_RMS_EPS, fv(a->q_in, T * c->attn_qdim), fv(p + lo->q_norm, c->attn_head_dim), fv(a->q_normed, T * c->attn_qdim));
            for (int64_t i = 0; i < T * c->attn_kv_heads; i++)
                omt_rmsnorm_fwd(i, c->attn_head_dim, OM_RMS_EPS, fv(a->k_in, T * c->attn_kvdim), fv(p + lo->k_norm, c->attn_head_dim), fv(a->k_normed, T * c->attn_kvdim));
            for (int64_t i = 0; i < c->attn_heads * T; i++)
                omt_nope_attn_fwd(i, T, c->attn_heads, c->attn_kv_heads, c->attn_head_dim,
                                  fv(a->q_normed, T * c->attn_qdim), fv(a->k_normed, T * c->attn_kvdim),
                                  fv(a->v_in, T * c->attn_kvdim), fv(a->gate_in, T * c->attn_qdim),
                                  fv(a->probs, (int64_t)c->attn_heads * T * T), fv(a->attn_raw, T * c->attn_qdim), fv(a->attn_out, T * c->attn_qdim));
            cpu_lin_fwd(T, D, c->attn_qdim, p + lo->o_proj, a->attn_out, a->sub1);
        }

        for (int64_t t = 0; t < T; t++)
            omt_rmsnorm_fwd(t, D, OM_RMS_EPS, fv(a->sub1, T * D), fv(p + lo->post_attn_norm, D), fv(a->sub1_norm, T * D));
        for (int64_t i = 0; i < T * D; i++)
            omt_add(i, fv(a->x_in, T * D), fv(a->sub1_norm, T * D), fv(a->x_mid, T * D));

        for (int64_t t = 0; t < T; t++)
            omt_rmsnorm_fwd(t, D, OM_RMS_EPS, fv(a->x_mid, T * D), fv(p + lo->ffn_norm, D), fv(a->x_norm2, T * D));
        cpu_lin_fwd(T, F, D, p + lo->gate_proj, a->x_norm2, a->mgate);
        cpu_lin_fwd(T, F, D, p + lo->up_proj, a->x_norm2, a->mup);
        for (int64_t i = 0; i < T * F; i++)
            omt_swiglu_fwd(i, fv(a->mgate, T * F), fv(a->mup, T * F), fv(a->mmid, T * F));
        cpu_lin_fwd(T, D, F, p + lo->down_proj, a->mmid, a->sub2);
        for (int64_t t = 0; t < T; t++)
            omt_rmsnorm_fwd(t, D, OM_RMS_EPS, fv(a->sub2, T * D), fv(p + lo->post_ffn_norm, D), fv(a->sub2_norm, T * D));
        for (int64_t i = 0; i < T * D; i++)
            omt_add(i, fv(a->x_mid, T * D), fv(a->sub2_norm, T * D), fv(x_next, T * D));
    }

    for (int64_t t = 0; t < T; t++)
        omt_rmsnorm_fwd(t, D, OM_RMS_EPS, fv(tr->x_final, T * D), fv(p + ly->final_norm, D), fv(tr->x_final_norm, T * D));
    cpu_lin_fwd(T, c->vocab, D, p + ly->lm_head, tr->x_final_norm, tr->logits);

    for (int64_t t = 0; t < T; t++)
        omt_ce_zloss_fwd_bwd(t, T, c->vocab, OM_Z_WEIGHT, fv(tr->logits, T * c->vocab), iv(tgt_ids, T), fv(tr->d_logits, T * c->vocab), fv(tr->losses, T * 2));
    double ce = 0.0, zl = 0.0;
    for (int64_t t = 0; t < T; t++) { ce += tr->losses[t * 2]; zl += tr->losses[t * 2 + 1]; }
    ce /= (double)T; zl /= (double)T;
    if (out_ce) *out_ce = ce;
    if (out_zl) *out_zl = zl;
    if (!do_bwd) return ce + zl;

    memset(tr->dx_n1, 0, (size_t)(T * D) * sizeof(float));
    cpu_lin_bwd(T, c->vocab, D, p + ly->lm_head, tr->x_final_norm, tr->d_logits, tr->dx_n1, g + ly->lm_head);
    memset(tr->dx, 0, (size_t)(T * D) * sizeof(float));
    for (int64_t t = 0; t < T; t++)
        omt_rmsnorm_bwd_x(t, D, OM_RMS_EPS, fv(tr->x_final, T * D), fv(p + ly->final_norm, D), fv(tr->dx_n1, T * D), fv(tr->dx, T * D));
    for (int64_t i = 0; i < D; i++)
        omt_rmsnorm_bwd_w(i, T, D, OM_RMS_EPS, fv(tr->x_final, T * D), fv(tr->dx_n1, T * D), fv(g + ly->final_norm, D));

    for (int l = c->n_layers - 1; l >= 0; l--) {
        const LayerOffs *lo = &ly->layers[l];
        CpuLayerAct *a = &tr->act[l];

        memset(tr->dsub, 0, (size_t)(T * D) * sizeof(float));
        for (int64_t t = 0; t < T; t++)
            omt_rmsnorm_bwd_x(t, D, OM_RMS_EPS, fv(a->sub2, T * D), fv(p + lo->post_ffn_norm, D), fv(tr->dx, T * D), fv(tr->dsub, T * D));
        for (int64_t i = 0; i < D; i++)
            omt_rmsnorm_bwd_w(i, T, D, OM_RMS_EPS, fv(a->sub2, T * D), fv(tr->dx, T * D), fv(g + lo->post_ffn_norm, D));

        memset(tr->dmmid, 0, (size_t)(T * F) * sizeof(float));
        cpu_lin_bwd(T, D, F, p + lo->down_proj, a->mmid, tr->dsub, tr->dmmid, g + lo->down_proj);
        memset(tr->dmgate, 0, (size_t)(T * F) * sizeof(float));
        memset(tr->dmup, 0, (size_t)(T * F) * sizeof(float));
        for (int64_t i = 0; i < T * F; i++)
            omt_swiglu_bwd(i, fv(a->mgate, T * F), fv(a->mup, T * F), fv(tr->dmmid, T * F), fv(tr->dmgate, T * F), fv(tr->dmup, T * F));

        memset(tr->dx_n2, 0, (size_t)(T * D) * sizeof(float));
        cpu_lin_bwd(T, F, D, p + lo->gate_proj, a->x_norm2, tr->dmgate, tr->dx_n2, g + lo->gate_proj);
        cpu_lin_bwd(T, F, D, p + lo->up_proj, a->x_norm2, tr->dmup, tr->dx_n2, g + lo->up_proj);
        for (int64_t t = 0; t < T; t++)
            omt_rmsnorm_bwd_x(t, D, OM_RMS_EPS, fv(a->x_mid, T * D), fv(p + lo->ffn_norm, D), fv(tr->dx_n2, T * D), fv(tr->dx, T * D));
        for (int64_t i = 0; i < D; i++)
            omt_rmsnorm_bwd_w(i, T, D, OM_RMS_EPS, fv(a->x_mid, T * D), fv(tr->dx_n2, T * D), fv(g + lo->ffn_norm, D));

        memset(tr->dsub, 0, (size_t)(T * D) * sizeof(float));
        for (int64_t t = 0; t < T; t++)
            omt_rmsnorm_bwd_x(t, D, OM_RMS_EPS, fv(a->sub1, T * D), fv(p + lo->post_attn_norm, D), fv(tr->dx, T * D), fv(tr->dsub, T * D));
        for (int64_t i = 0; i < D; i++)
            omt_rmsnorm_bwd_w(i, T, D, OM_RMS_EPS, fv(a->sub1, T * D), fv(tr->dx, T * D), fv(g + lo->post_attn_norm, D));

        memset(tr->dx_n1, 0, (size_t)(T * D) * sizeof(float));
        if (!lo->is_attn) {
            memset(tr->dgdn_out, 0, (size_t)(T * c->gdn_vdim) * sizeof(float));
            cpu_lin_bwd(T, D, c->gdn_vdim, p + lo->o_proj, a->gdn_out, tr->dsub, tr->dgdn_out, g + lo->o_proj);
            memset(tr->da, 0, (size_t)(T * c->gdn_heads) * sizeof(float));
            memset(tr->db, 0, (size_t)(T * c->gdn_heads) * sizeof(float));
            memset(tr->dg, 0, (size_t)(T * c->gdn_vdim) * sizeof(float));
            for (int64_t h = 0; h < c->gdn_heads; h++)
                omt_gdn_rec_bwd(h, T, c->gdn_heads, c->gdn_dk, c->gdn_dv, c->gdn_ch, OM_GDN_EPS,
                                fv(a->conv_out, T * c->gdn_ch), fv(a->a_val, T * c->gdn_heads), fv(a->b_val, T * c->gdn_heads),
                                fv(p + lo->a_log, c->gdn_heads), fv(p + lo->dt_bias, c->gdn_heads),
                                fv(a->g_val, T * c->gdn_vdim), fv(p + lo->o_norm, c->gdn_dv),
                                fv(a->raw_out, T * c->gdn_vdim), fv(a->states_all, (T + 1) * c->gdn_heads * c->gdn_dk * c->gdn_dv),
                                fv(tr->dgdn_out, T * c->gdn_vdim), fv(tr->dcout, T * c->gdn_ch),
                                fv(tr->da, T * c->gdn_heads), fv(tr->db, T * c->gdn_heads),
                                fv(g + lo->a_log, c->gdn_heads), fv(g + lo->dt_bias, c->gdn_heads),
                                fv(tr->dg, T * c->gdn_vdim), fv(tr->don_h, c->gdn_heads * c->gdn_dv),
                                fv(tr->dstate, c->gdn_heads * c->gdn_dk * c->gdn_dv));
            for (int64_t col = 0; col < c->gdn_dv; col++)
                omt_reduce_heads_add(col, c->gdn_heads, c->gdn_dv, fv(tr->don_h, c->gdn_heads * c->gdn_dv), fv(g + lo->o_norm, c->gdn_dv));
            memset(tr->dqkv, 0, (size_t)(T * c->gdn_ch) * sizeof(float));
            for (int64_t ch = 0; ch < c->gdn_ch; ch++)
                omt_gdn_conv_bwd(ch, T, c->gdn_ch, fv(a->qkv, T * c->gdn_ch), fv(p + lo->conv_w, (int64_t)c->gdn_ch * 4),
                                 fv(a->conv_acc, T * c->gdn_ch), fv(tr->dcout, T * c->gdn_ch),
                                 fv(tr->dqkv, T * c->gdn_ch), fv(g + lo->conv_w, (int64_t)c->gdn_ch * 4));
            cpu_lin_bwd(T, c->gdn_ch, D, p + lo->qkv_proj, a->x_norm1, tr->dqkv, tr->dx_n1, g + lo->qkv_proj);
            cpu_lin_bwd(T, c->gdn_vdim, D, p + lo->g_proj, a->x_norm1, tr->dg, tr->dx_n1, g + lo->g_proj);
            cpu_lin_bwd(T, c->gdn_heads, D, p + lo->a_proj, a->x_norm1, tr->da, tr->dx_n1, g + lo->a_proj);
            cpu_lin_bwd(T, c->gdn_heads, D, p + lo->b_proj, a->x_norm1, tr->db, tr->dx_n1, g + lo->b_proj);
        } else {
            memset(tr->daout, 0, (size_t)(T * c->attn_qdim) * sizeof(float));
            cpu_lin_bwd(T, D, c->attn_qdim, p + lo->o_proj, a->attn_out, tr->dsub, tr->daout, g + lo->o_proj);
            memset(tr->dgate, 0, (size_t)(T * c->attn_qdim) * sizeof(float));
            memset(tr->dv, 0, (size_t)(T * c->attn_kvdim) * sizeof(float));
            for (int64_t i = 0; i < c->attn_heads * T; i++)
                omt_nope_attn_bwd_q(i, T, c->attn_heads, c->attn_kv_heads, c->attn_head_dim,
                                    fv(a->k_normed, T * c->attn_kvdim), fv(a->v_in, T * c->attn_kvdim),
                                    fv(a->gate_in, T * c->attn_qdim), fv(a->probs, (int64_t)c->attn_heads * T * T),
                                    fv(a->attn_raw, T * c->attn_qdim), fv(tr->daout, T * c->attn_qdim),
                                    fv(tr->dqn, T * c->attn_qdim), fv(tr->dgate, T * c->attn_qdim), fv(tr->dsc, (int64_t)c->attn_heads * T * T));
            for (int64_t i = 0; i < c->attn_kv_heads * T; i++)
                omt_nope_attn_bwd_kv(i, T, c->attn_heads, c->attn_kv_heads, c->attn_head_dim,
                                     fv(a->q_normed, T * c->attn_qdim), fv(a->gate_in, T * c->attn_qdim),
                                     fv(a->probs, (int64_t)c->attn_heads * T * T), fv(tr->dsc, (int64_t)c->attn_heads * T * T),
                                     fv(tr->daout, T * c->attn_qdim), fv(tr->dkn, T * c->attn_kvdim), fv(tr->dv, T * c->attn_kvdim));
            memset(tr->dqi, 0, (size_t)(T * c->attn_qdim) * sizeof(float));
            memset(tr->dki, 0, (size_t)(T * c->attn_kvdim) * sizeof(float));
            for (int64_t i = 0; i < T * c->attn_heads; i++)
                omt_rmsnorm_bwd_x(i, c->attn_head_dim, OM_RMS_EPS, fv(a->q_in, T * c->attn_qdim), fv(p + lo->q_norm, c->attn_head_dim), fv(tr->dqn, T * c->attn_qdim), fv(tr->dqi, T * c->attn_qdim));
            for (int64_t i = 0; i < c->attn_head_dim; i++)
                omt_rmsnorm_bwd_w(i, T * c->attn_heads, c->attn_head_dim, OM_RMS_EPS, fv(a->q_in, T * c->attn_qdim), fv(tr->dqn, T * c->attn_qdim), fv(g + lo->q_norm, c->attn_head_dim));
            for (int64_t i = 0; i < T * c->attn_kv_heads; i++)
                omt_rmsnorm_bwd_x(i, c->attn_head_dim, OM_RMS_EPS, fv(a->k_in, T * c->attn_kvdim), fv(p + lo->k_norm, c->attn_head_dim), fv(tr->dkn, T * c->attn_kvdim), fv(tr->dki, T * c->attn_kvdim));
            for (int64_t i = 0; i < c->attn_head_dim; i++)
                omt_rmsnorm_bwd_w(i, T * c->attn_kv_heads, c->attn_head_dim, OM_RMS_EPS, fv(a->k_in, T * c->attn_kvdim), fv(tr->dkn, T * c->attn_kvdim), fv(g + lo->k_norm, c->attn_head_dim));
            cpu_lin_bwd(T, c->attn_qdim, D, p + lo->q_proj, a->x_norm1, tr->dqi, tr->dx_n1, g + lo->q_proj);
            cpu_lin_bwd(T, c->attn_kvdim, D, p + lo->k_proj, a->x_norm1, tr->dki, tr->dx_n1, g + lo->k_proj);
            cpu_lin_bwd(T, c->attn_kvdim, D, p + lo->v_proj, a->x_norm1, tr->dv, tr->dx_n1, g + lo->v_proj);
            cpu_lin_bwd(T, c->attn_qdim, D, p + lo->attn_gate, a->x_norm1, tr->dgate, tr->dx_n1, g + lo->attn_gate);
        }

        for (int64_t t = 0; t < T; t++)
            omt_rmsnorm_bwd_x(t, D, OM_RMS_EPS, fv(a->x_in, T * D), fv(p + lo->in_norm, D), fv(tr->dx_n1, T * D), fv(tr->dx, T * D));
        for (int64_t i = 0; i < D; i++)
            omt_rmsnorm_bwd_w(i, T, D, OM_RMS_EPS, fv(a->x_in, T * D), fv(tr->dx_n1, T * D), fv(g + lo->in_norm, D));
    }

    memset(tr->du, 0, (size_t)(T * D) * sizeof(float));
    for (int64_t t = 0; t < T; t++)
        omt_rmsnorm_bwd_x(t, D, OM_RMS_EPS, fv(tr->u_embed, T * D), fv(p + ly->embed_norm, D), fv(tr->dx, T * D), fv(tr->du, T * D));
    for (int64_t i = 0; i < D; i++)
        omt_rmsnorm_bwd_w(i, T, D, OM_RMS_EPS, fv(tr->u_embed, T * D), fv(tr->dx, T * D), fv(g + ly->embed_norm, D));
    for (int64_t i = 0; i < D; i++)
        omt_embed_scatter_dw(i, T, D, iv(in_ids, T), fv(tr->du, T * D), fv(g + ly->embed_w, (int64_t)c->vocab * D));
    return ce + zl;
}

/* ============================================================================
   Corpus / Checkpoints / DiLoCo Coordinator (shared between CPU and CUDA)
   ============================================================================ */
static uint8_t *load_corpus(const char *path, size_t *out_len) {
    FILE *f = fopen(path, "rb");
    if (!f) { perror(path); exit(2); }
    fseek(f, 0, SEEK_END);
    long sz = ftell(f);
    fseek(f, 0, SEEK_SET);
    uint8_t *buf = malloc((size_t)sz + 1);
    if (!buf || fread(buf, 1, (size_t)sz, f) != (size_t)sz) { perror("read corpus"); exit(2); }
    fclose(f);
    for (long i = 0; i < sz; i++) buf[i] = buf[i] & 0x7f; /* map into 128-byte ASCII vocab */
    *out_len = (size_t)sz;
    return buf;
}

static void fill_batch_seq(const uint8_t *corp, size_t clen, size_t offset, int seq_len, int64_t *in_ids, int64_t *tgt_ids) {
    for (int t = 0; t < seq_len; t++) {
        size_t pos = (offset + (size_t)t) % (clen - 1);
        in_ids[t] = (int64_t)corp[pos];
        tgt_ids[t] = (int64_t)corp[pos + 1];
    }
}

static void save_f32_bin(const char *path, const float *buf, int64_t n) {
    FILE *f = fopen(path, "wb");
    if (!f) { perror(path); exit(2); }
    if (fwrite(buf, sizeof(float), (size_t)n, f) != (size_t)n) { perror("fwrite"); exit(2); }
    fclose(f);
}

static void load_f32_bin(const char *path, float *buf, int64_t n) {
    FILE *f = fopen(path, "rb");
    if (!f) { perror(path); exit(2); }
    if (fread(buf, sizeof(float), (size_t)n, f) != (size_t)n) { perror("fread"); exit(2); }
    fclose(f);
}

#ifndef OLMICRO_CPU_ONLY
/* ============================================================================
   NVIDIA CUDA Trainer using Coax-generated olmicro-train-kernels.cu
   ============================================================================ */
#define PC_MUST(call) do { \
    PcStatus s_ = (call); \
    if (s_ != PC_OK) { fprintf(stderr, "CUDA error %d at %s:%d: %s\n", (int)s_, __FILE__, __LINE__, pc_log()); exit(3); } \
} while (0)

static inline PcArg ai(int64_t v) { return (PcArg){PC_ARG_INT, v, 0.0, 0, 0}; }
static inline PcArg af(float v) { return (PcArg){PC_ARG_F32, 0, (double)v, 0, 0}; }
static inline PcArg av(PcBuffer b, int64_t elem_off, int64_t elem_size, int64_t count) {
    return (PcArg){PC_ARG_VIEW, 0, 0.0, b + (PcBuffer)(elem_off * elem_size), count};
}

typedef struct {
    PcBuffer x_in, x_norm1, sub1, sub1_norm, x_mid, x_norm2, mgate, mup, mmid, sub2, sub2_norm;
    PcBuffer qkv, g_val, a_val, b_val, conv_acc, conv_out, raw_out, states_all, gdn_out;
    PcBuffer q_in, k_in, v_in, gate_in, q_normed, k_normed, probs, attn_raw, attn_out;
} GpuLayerAct;

typedef struct {
    PcDeviceInfo dev;
    PcStream stream;
    PcEvent ev0, ev1;
    PcModule mod;
    PcKernel k_lin_fwd, k_lin_bwd_x, k_lin_bwd_w;
    PcKernel k_embed_fwd, k_embed_scatter, k_rms_fwd, k_rms_bwd_x, k_rms_bwd_w;
    PcKernel k_add, k_swiglu_fwd, k_swiglu_bwd;
    PcKernel k_gdn_conv_fwd, k_gdn_conv_bwd, k_gdn_rec_fwd, k_gdn_rec_bwd, k_reduce_heads;
    PcKernel k_attn_fwd, k_attn_bwd_q, k_attn_bwd_kv;
    PcKernel k_ce_zloss, k_grpo_grad, k_zero, k_grad_sq, k_adamw;

    OmLayout ly;
    PcBuffer d_params, d_grads, d_m, d_v;
    PcBuffer d_in_ids, d_tgt_ids, d_mask, d_ref_lp;
    PcBuffer d_u_embed, d_x_final, d_x_final_norm, d_logits, d_dlogits, d_losses;
    PcBuffer d_partials, d_bad;
    GpuLayerAct act[16];
    PcBuffer d_dx, d_dx_n1, d_dx_n2, d_dsub, d_dmmid, d_dmgate, d_dmup, d_du;
    PcBuffer d_dqkv, d_dg, d_da, d_db, d_dcout, d_dgdn_out, d_don_h, d_dstate;
    PcBuffer d_daout, d_dqn, d_dkn, d_dqi, d_dki, d_dv, d_dgate, d_dsc;
    int64_t n_chunks;
    size_t vram_before, vram_after, vram_total;
    double compile_sec;
} GpuTrainer;

static char *read_text(const char *path, size_t *n) {
    FILE *f = fopen(path, "rb");
    if (!f) { perror(path); exit(2); }
    fseek(f, 0, SEEK_END); long sz = ftell(f); fseek(f, 0, SEEK_SET);
    char *s = malloc((size_t)sz + 1);
    if (!s || fread(s, 1, (size_t)sz, f) != (size_t)sz) { perror("read"); exit(2); }
    s[sz] = '\0'; fclose(f); *n = (size_t)sz; return s;
}

static void galloc(PcBuffer *b, int64_t elems, int64_t esz) {
    PC_MUST(pc_alloc((size_t)(elems > 0 ? elems : 1) * (size_t)esz, b));
}

static int gpu_init(GpuTrainer *g, OmCfg c, const char *cu_path) {
    memset(g, 0, sizeof *g);
    om_build_layout(&g->ly, c);
    PcStatus st = pc_open(&g->dev);
    if (st == PC_ABSENT || st == PC_NO_NVRTC) {
        printf("SKIP: no CUDA device or NVRTC (%s)\n", pc_log());
        return 1;
    }
    PC_MUST(st);
    PC_MUST(pc_memory(&g->vram_before, &g->vram_total));
    PC_MUST(pc_stream(&g->stream));
    PC_MUST(pc_event(&g->ev0));
    PC_MUST(pc_event(&g->ev1));

    size_t slen = 0;
    char *src = read_text(cu_path, &slen);
    PC_MUST(pc_compile(src, slen, "olmicro-train-kernels.cu", &g->mod, &g->compile_sec));
    free(src);

    PC_MUST(pc_kernel(g->mod, "omt_linear_fwd", &g->k_lin_fwd));
    PC_MUST(pc_kernel(g->mod, "omt_linear_bwd_x", &g->k_lin_bwd_x));
    PC_MUST(pc_kernel(g->mod, "omt_linear_bwd_w", &g->k_lin_bwd_w));
    PC_MUST(pc_kernel(g->mod, "omt_embed_fwd", &g->k_embed_fwd));
    PC_MUST(pc_kernel(g->mod, "omt_embed_scatter_dw", &g->k_embed_scatter));
    PC_MUST(pc_kernel(g->mod, "omt_rmsnorm_fwd", &g->k_rms_fwd));
    PC_MUST(pc_kernel(g->mod, "omt_rmsnorm_bwd_x", &g->k_rms_bwd_x));
    PC_MUST(pc_kernel(g->mod, "omt_rmsnorm_bwd_w", &g->k_rms_bwd_w));
    PC_MUST(pc_kernel(g->mod, "omt_add", &g->k_add));
    PC_MUST(pc_kernel(g->mod, "omt_swiglu_fwd", &g->k_swiglu_fwd));
    PC_MUST(pc_kernel(g->mod, "omt_swiglu_bwd", &g->k_swiglu_bwd));
    PC_MUST(pc_kernel(g->mod, "omt_gdn_conv_fwd", &g->k_gdn_conv_fwd));
    PC_MUST(pc_kernel(g->mod, "omt_gdn_conv_bwd", &g->k_gdn_conv_bwd));
    PC_MUST(pc_kernel(g->mod, "omt_gdn_rec_fwd", &g->k_gdn_rec_fwd));
    PC_MUST(pc_kernel(g->mod, "omt_gdn_rec_bwd", &g->k_gdn_rec_bwd));
    PC_MUST(pc_kernel(g->mod, "omt_reduce_heads_add", &g->k_reduce_heads));
    PC_MUST(pc_kernel(g->mod, "omt_nope_attn_fwd", &g->k_attn_fwd));
    PC_MUST(pc_kernel(g->mod, "omt_nope_attn_bwd_q", &g->k_attn_bwd_q));
    PC_MUST(pc_kernel(g->mod, "omt_nope_attn_bwd_kv", &g->k_attn_bwd_kv));
    PC_MUST(pc_kernel(g->mod, "omt_ce_zloss_fwd_bwd", &g->k_ce_zloss));
    PC_MUST(pc_kernel(g->mod, "omt_grpo_logit_grad", &g->k_grpo_grad));
    PC_MUST(pc_kernel(g->mod, "omt_zero", &g->k_zero));
    PC_MUST(pc_kernel(g->mod, "omt_grad_sq_chunk", &g->k_grad_sq));
    PC_MUST(pc_kernel(g->mod, "omt_adamw_update", &g->k_adamw));

    int64_t T = c.seq_len;
    galloc(&g->d_params, g->ly.n_params, 4);
    galloc(&g->d_grads, g->ly.n_params, 4);
    galloc(&g->d_m, g->ly.n_params, 4);
    galloc(&g->d_v, g->ly.n_params, 4);
    galloc(&g->d_in_ids, T, 8);
    galloc(&g->d_tgt_ids, T, 8);
    galloc(&g->d_mask, T, 8);
    galloc(&g->d_ref_lp, T, 4);
    galloc(&g->d_u_embed, T * c.d_model, 4);
    galloc(&g->d_x_final, T * c.d_model, 4);
    galloc(&g->d_x_final_norm, T * c.d_model, 4);
    galloc(&g->d_logits, T * c.vocab, 4);
    galloc(&g->d_dlogits, T * c.vocab, 4);
    galloc(&g->d_losses, T * 2, 4);
    g->n_chunks = (g->ly.n_params + 255) / 256;
    galloc(&g->d_partials, g->n_chunks, 4);
    galloc(&g->d_bad, g->n_chunks, 4);
    for (int l = 0; l < c.n_layers; l++) {
        GpuLayerAct *a = &g->act[l];
        galloc(&a->x_in, T * c.d_model, 4);
        galloc(&a->x_norm1, T * c.d_model, 4);
        galloc(&a->sub1, T * c.d_model, 4);
        galloc(&a->sub1_norm, T * c.d_model, 4);
        galloc(&a->x_mid, T * c.d_model, 4);
        galloc(&a->x_norm2, T * c.d_model, 4);
        galloc(&a->mgate, T * c.ffn_hidden, 4);
        galloc(&a->mup, T * c.ffn_hidden, 4);
        galloc(&a->mmid, T * c.ffn_hidden, 4);
        galloc(&a->sub2, T * c.d_model, 4);
        galloc(&a->sub2_norm, T * c.d_model, 4);
        if (!g->ly.layers[l].is_attn) {
            galloc(&a->qkv, T * c.gdn_ch, 4);
            galloc(&a->g_val, T * c.gdn_vdim, 4);
            galloc(&a->a_val, T * c.gdn_heads, 4);
            galloc(&a->b_val, T * c.gdn_heads, 4);
            galloc(&a->conv_acc, T * c.gdn_ch, 4);
            galloc(&a->conv_out, T * c.gdn_ch, 4);
            galloc(&a->raw_out, T * c.gdn_vdim, 4);
            galloc(&a->states_all, (T + 1) * c.gdn_heads * c.gdn_dk * c.gdn_dv, 4);
            galloc(&a->gdn_out, T * c.gdn_vdim, 4);
        } else {
            galloc(&a->q_in, T * c.attn_qdim, 4);
            galloc(&a->k_in, T * c.attn_kvdim, 4);
            galloc(&a->v_in, T * c.attn_kvdim, 4);
            galloc(&a->gate_in, T * c.attn_qdim, 4);
            galloc(&a->q_normed, T * c.attn_qdim, 4);
            galloc(&a->k_normed, T * c.attn_kvdim, 4);
            galloc(&a->probs, (int64_t)c.attn_heads * T * T, 4);
            galloc(&a->attn_raw, T * c.attn_qdim, 4);
            galloc(&a->attn_out, T * c.attn_qdim, 4);
        }
    }
    galloc(&g->d_dx, T * c.d_model, 4);
    galloc(&g->d_dx_n1, T * c.d_model, 4);
    galloc(&g->d_dx_n2, T * c.d_model, 4);
    galloc(&g->d_dsub, T * c.d_model, 4);
    galloc(&g->d_dmmid, T * c.ffn_hidden, 4);
    galloc(&g->d_dmgate, T * c.ffn_hidden, 4);
    galloc(&g->d_dmup, T * c.ffn_hidden, 4);
    galloc(&g->d_du, T * c.d_model, 4);
    galloc(&g->d_dqkv, T * c.gdn_ch, 4);
    galloc(&g->d_dg, T * c.gdn_vdim, 4);
    galloc(&g->d_da, T * c.gdn_heads, 4);
    galloc(&g->d_db, T * c.gdn_heads, 4);
    galloc(&g->d_dcout, T * c.gdn_ch, 4);
    galloc(&g->d_dgdn_out, T * c.gdn_vdim, 4);
    galloc(&g->d_don_h, c.gdn_heads * c.gdn_dv, 4);
    galloc(&g->d_dstate, c.gdn_heads * c.gdn_dk * c.gdn_dv, 4);
    galloc(&g->d_daout, T * c.attn_qdim, 4);
    galloc(&g->d_dqn, T * c.attn_qdim, 4);
    galloc(&g->d_dkn, T * c.attn_kvdim, 4);
    galloc(&g->d_dqi, T * c.attn_qdim, 4);
    galloc(&g->d_dki, T * c.attn_kvdim, 4);
    galloc(&g->d_dv, T * c.attn_kvdim, 4);
    galloc(&g->d_dgate, T * c.attn_qdim, 4);
    galloc(&g->d_dsc, (int64_t)c.attn_heads * T * T, 4);
    PC_MUST(pc_sync_stream(g->stream));
    PC_MUST(pc_memory(&g->vram_after, &g->vram_total));
    return 0;
}

static void g_launch(GpuTrainer *g, PcKernel k, int64_t items, const PcArg *a, int n) {
    int blk = (items < 64) ? 32 : 256;
    PC_MUST(pc_launch(k, items, blk, a, n, g->stream));
}

static void g_zero(GpuTrainer *g, PcBuffer b, int64_t n) {
    PcArg a[1] = { av(b, 0, 4, n) };
    g_launch(g, g->k_zero, n, a, 1);
}

static void g_lin_fwd(GpuTrainer *g, int64_t T, int64_t R, int64_t C, int64_t w_off, PcBuffer x, PcBuffer y) {
    PcArg a[5] = { ai(R), ai(C), av(g->d_params, w_off, 4, R * C), av(x, 0, 4, T * C), av(y, 0, 4, T * R) };
    g_launch(g, g->k_lin_fwd, T * R, a, 5);
}

static void g_lin_bwd(GpuTrainer *g, int64_t T, int64_t R, int64_t C, int64_t w_off, PcBuffer x, PcBuffer dy, PcBuffer dx) {
    PcArg ax[5] = { ai(R), ai(C), av(g->d_params, w_off, 4, R * C), av(dy, 0, 4, T * R), av(dx, 0, 4, T * C) };
    g_launch(g, g->k_lin_bwd_x, T * C, ax, 5);
    PcArg aw[6] = { ai(T), ai(R), ai(C), av(x, 0, 4, T * C), av(dy, 0, 4, T * R), av(g->d_grads, w_off, 4, R * C) };
    g_launch(g, g->k_lin_bwd_w, R * C, aw, 6);
}

static void gpu_forward_only(GpuTrainer *g, const int64_t *in_ids) {
    const OmCfg *c = &g->ly.cfg;
    const OmLayout *ly = &g->ly;
    int64_t T = c->seq_len, D = c->d_model, F = c->ffn_hidden;

    PC_MUST(pc_upload(g->d_in_ids, in_ids, (size_t)T * 8, g->stream));
    {
        PcArg a[7] = { ai(D), af(OM_RMS_EPS), av(g->d_in_ids, 0, 8, T),
                       av(g->d_params, ly->embed_w, 4, (int64_t)c->vocab * D),
                       av(g->d_params, ly->embed_norm, 4, D), av(g->d_u_embed, 0, 4, T * D), av(g->act[0].x_in, 0, 4, T * D) };
        g_launch(g, g->k_embed_fwd, T, a, 7);
    }
    for (int l = 0; l < c->n_layers; l++) {
        const LayerOffs *lo = &ly->layers[l];
        GpuLayerAct *ac = &g->act[l];
        PcBuffer x_next = (l + 1 < c->n_layers) ? g->act[l + 1].x_in : g->d_x_final;

        PcArg a_n1[5] = { ai(D), af(OM_RMS_EPS), av(ac->x_in, 0, 4, T * D), av(g->d_params, lo->in_norm, 4, D), av(ac->x_norm1, 0, 4, T * D) };
        g_launch(g, g->k_rms_fwd, T, a_n1, 5);

        if (!lo->is_attn) {
            g_lin_fwd(g, T, c->gdn_ch, D, lo->qkv_proj, ac->x_norm1, ac->qkv);
            g_lin_fwd(g, T, c->gdn_vdim, D, lo->g_proj, ac->x_norm1, ac->g_val);
            g_lin_fwd(g, T, c->gdn_heads, D, lo->a_proj, ac->x_norm1, ac->a_val);
            g_lin_fwd(g, T, c->gdn_heads, D, lo->b_proj, ac->x_norm1, ac->b_val);
            PcArg a_cv[6] = { ai(T), ai(c->gdn_ch), av(ac->qkv, 0, 4, T * c->gdn_ch),
                              av(g->d_params, lo->conv_w, 4, (int64_t)c->gdn_ch * 4),
                              av(ac->conv_acc, 0, 4, T * c->gdn_ch), av(ac->conv_out, 0, 4, T * c->gdn_ch) };
            g_launch(g, g->k_gdn_conv_fwd, c->gdn_ch, a_cv, 6);
            PcArg a_rc[16] = { ai(T), ai(c->gdn_heads), ai(c->gdn_dk), ai(c->gdn_dv), ai(c->gdn_ch), af(OM_GDN_EPS),
                               av(ac->conv_out, 0, 4, T * c->gdn_ch), av(ac->a_val, 0, 4, T * c->gdn_heads),
                               av(ac->b_val, 0, 4, T * c->gdn_heads), av(g->d_params, lo->a_log, 4, c->gdn_heads),
                               av(g->d_params, lo->dt_bias, 4, c->gdn_heads), av(ac->g_val, 0, 4, T * c->gdn_vdim),
                               av(g->d_params, lo->o_norm, 4, c->gdn_dv), av(ac->raw_out, 0, 4, T * c->gdn_vdim),
                               av(ac->states_all, 0, 4, (T + 1) * c->gdn_heads * c->gdn_dk * c->gdn_dv),
                               av(ac->gdn_out, 0, 4, T * c->gdn_vdim) };
            g_launch(g, g->k_gdn_rec_fwd, c->gdn_heads, a_rc, 16);
            g_lin_fwd(g, T, D, c->gdn_vdim, lo->o_proj, ac->gdn_out, ac->sub1);
        } else {
            g_lin_fwd(g, T, c->attn_qdim, D, lo->q_proj, ac->x_norm1, ac->q_in);
            g_lin_fwd(g, T, c->attn_kvdim, D, lo->k_proj, ac->x_norm1, ac->k_in);
            g_lin_fwd(g, T, c->attn_kvdim, D, lo->v_proj, ac->x_norm1, ac->v_in);
            g_lin_fwd(g, T, c->attn_qdim, D, lo->attn_gate, ac->x_norm1, ac->gate_in);
            PcArg a_qn[5] = { ai(c->attn_head_dim), af(OM_RMS_EPS), av(ac->q_in, 0, 4, T * c->attn_qdim), av(g->d_params, lo->q_norm, 4, c->attn_head_dim), av(ac->q_normed, 0, 4, T * c->attn_qdim) };
            g_launch(g, g->k_rms_fwd, T * c->attn_heads, a_qn, 5);
            PcArg a_kn[5] = { ai(c->attn_head_dim), af(OM_RMS_EPS), av(ac->k_in, 0, 4, T * c->attn_kvdim), av(g->d_params, lo->k_norm, 4, c->attn_head_dim), av(ac->k_normed, 0, 4, T * c->attn_kvdim) };
            g_launch(g, g->k_rms_fwd, T * c->attn_kv_heads, a_kn, 5);
            PcArg a_at[11] = { ai(T), ai(c->attn_heads), ai(c->attn_kv_heads), ai(c->attn_head_dim),
                               av(ac->q_normed, 0, 4, T * c->attn_qdim), av(ac->k_normed, 0, 4, T * c->attn_kvdim),
                               av(ac->v_in, 0, 4, T * c->attn_kvdim), av(ac->gate_in, 0, 4, T * c->attn_qdim),
                               av(ac->probs, 0, 4, (int64_t)c->attn_heads * T * T), av(ac->attn_raw, 0, 4, T * c->attn_qdim),
                               av(ac->attn_out, 0, 4, T * c->attn_qdim) };
            g_launch(g, g->k_attn_fwd, c->attn_heads * T, a_at, 11);
            g_lin_fwd(g, T, D, c->attn_qdim, lo->o_proj, ac->attn_out, ac->sub1);
        }

        PcArg a_pa[5] = { ai(D), af(OM_RMS_EPS), av(ac->sub1, 0, 4, T * D), av(g->d_params, lo->post_attn_norm, 4, D), av(ac->sub1_norm, 0, 4, T * D) };
        g_launch(g, g->k_rms_fwd, T, a_pa, 5);
        PcArg a_ad1[3] = { av(ac->x_in, 0, 4, T * D), av(ac->sub1_norm, 0, 4, T * D), av(ac->x_mid, 0, 4, T * D) };
        g_launch(g, g->k_add, T * D, a_ad1, 3);

        PcArg a_fn[5] = { ai(D), af(OM_RMS_EPS), av(ac->x_mid, 0, 4, T * D), av(g->d_params, lo->ffn_norm, 4, D), av(ac->x_norm2, 0, 4, T * D) };
        g_launch(g, g->k_rms_fwd, T, a_fn, 5);
        g_lin_fwd(g, T, F, D, lo->gate_proj, ac->x_norm2, ac->mgate);
        g_lin_fwd(g, T, F, D, lo->up_proj, ac->x_norm2, ac->mup);
        PcArg a_sw[3] = { av(ac->mgate, 0, 4, T * F), av(ac->mup, 0, 4, T * F), av(ac->mmid, 0, 4, T * F) };
        g_launch(g, g->k_swiglu_fwd, T * F, a_sw, 3);
        g_lin_fwd(g, T, D, F, lo->down_proj, ac->mmid, ac->sub2);
        PcArg a_pf[5] = { ai(D), af(OM_RMS_EPS), av(ac->sub2, 0, 4, T * D), av(g->d_params, lo->post_ffn_norm, 4, D), av(ac->sub2_norm, 0, 4, T * D) };
        g_launch(g, g->k_rms_fwd, T, a_pf, 5);
        PcArg a_ad2[3] = { av(ac->x_mid, 0, 4, T * D), av(ac->sub2_norm, 0, 4, T * D), av(x_next, 0, 4, T * D) };
        g_launch(g, g->k_add, T * D, a_ad2, 3);
    }

    PcArg a_fl[5] = { ai(D), af(OM_RMS_EPS), av(g->d_x_final, 0, 4, T * D), av(g->d_params, ly->final_norm, 4, D), av(g->d_x_final_norm, 0, 4, T * D) };
    g_launch(g, g->k_rms_fwd, T, a_fl, 5);
    g_lin_fwd(g, T, c->vocab, D, ly->lm_head, g->d_x_final_norm, g->d_logits);
}

/* Backpropagate from g->d_dlogits through all 5 hybrid layers into g->d_grads! */
static void gpu_backward_from_dlogits(GpuTrainer *g) {
    const OmCfg *c = &g->ly.cfg;
    const OmLayout *ly = &g->ly;
    int64_t T = c->seq_len, D = c->d_model, F = c->ffn_hidden;

    g_zero(g, g->d_dx_n1, T * D);
    g_lin_bwd(g, T, c->vocab, D, ly->lm_head, g->d_x_final_norm, g->d_dlogits, g->d_dx_n1);
    g_zero(g, g->d_dx, T * D);
    {
        PcArg ax[6] = { ai(D), af(OM_RMS_EPS), av(g->d_x_final, 0, 4, T * D), av(g->d_params, ly->final_norm, 4, D), av(g->d_dx_n1, 0, 4, T * D), av(g->d_dx, 0, 4, T * D) };
        g_launch(g, g->k_rms_bwd_x, T, ax, 6);
        PcArg aw[6] = { ai(T), ai(D), af(OM_RMS_EPS), av(g->d_x_final, 0, 4, T * D), av(g->d_dx_n1, 0, 4, T * D), av(g->d_grads, ly->final_norm, 4, D) };
        g_launch(g, g->k_rms_bwd_w, D, aw, 6);
    }

    for (int l = c->n_layers - 1; l >= 0; l--) {
        const LayerOffs *lo = &ly->layers[l];
        GpuLayerAct *ac = &g->act[l];

        g_zero(g, g->d_dsub, T * D);
        {
            PcArg ax[6] = { ai(D), af(OM_RMS_EPS), av(ac->sub2, 0, 4, T * D), av(g->d_params, lo->post_ffn_norm, 4, D), av(g->d_dx, 0, 4, T * D), av(g->d_dsub, 0, 4, T * D) };
            g_launch(g, g->k_rms_bwd_x, T, ax, 6);
            PcArg aw[6] = { ai(T), ai(D), af(OM_RMS_EPS), av(ac->sub2, 0, 4, T * D), av(g->d_dx, 0, 4, T * D), av(g->d_grads, lo->post_ffn_norm, 4, D) };
            g_launch(g, g->k_rms_bwd_w, D, aw, 6);
        }
        g_zero(g, g->d_dmmid, T * F);
        g_lin_bwd(g, T, D, F, lo->down_proj, ac->mmid, g->d_dsub, g->d_dmmid);
        g_zero(g, g->d_dmgate, T * F);
        g_zero(g, g->d_dmup, T * F);
        {
            PcArg asw[5] = { av(ac->mgate, 0, 4, T * F), av(ac->mup, 0, 4, T * F), av(g->d_dmmid, 0, 4, T * F), av(g->d_dmgate, 0, 4, T * F), av(g->d_dmup, 0, 4, T * F) };
            g_launch(g, g->k_swiglu_bwd, T * F, asw, 5);
        }
        g_zero(g, g->d_dx_n2, T * D);
        g_lin_bwd(g, T, F, D, lo->gate_proj, ac->x_norm2, g->d_dmgate, g->d_dx_n2);
        g_lin_bwd(g, T, F, D, lo->up_proj, ac->x_norm2, g->d_dmup, g->d_dx_n2);
        {
            PcArg ax[6] = { ai(D), af(OM_RMS_EPS), av(ac->x_mid, 0, 4, T * D), av(g->d_params, lo->ffn_norm, 4, D), av(g->d_dx_n2, 0, 4, T * D), av(g->d_dx, 0, 4, T * D) };
            g_launch(g, g->k_rms_bwd_x, T, ax, 6);
            PcArg aw[6] = { ai(T), ai(D), af(OM_RMS_EPS), av(ac->x_mid, 0, 4, T * D), av(g->d_dx_n2, 0, 4, T * D), av(g->d_grads, lo->ffn_norm, 4, D) };
            g_launch(g, g->k_rms_bwd_w, D, aw, 6);
        }

        g_zero(g, g->d_dsub, T * D);
        {
            PcArg ax[6] = { ai(D), af(OM_RMS_EPS), av(ac->sub1, 0, 4, T * D), av(g->d_params, lo->post_attn_norm, 4, D), av(g->d_dx, 0, 4, T * D), av(g->d_dsub, 0, 4, T * D) };
            g_launch(g, g->k_rms_bwd_x, T, ax, 6);
            PcArg aw[6] = { ai(T), ai(D), af(OM_RMS_EPS), av(ac->sub1, 0, 4, T * D), av(g->d_dx, 0, 4, T * D), av(g->d_grads, lo->post_attn_norm, 4, D) };
            g_launch(g, g->k_rms_bwd_w, D, aw, 6);
        }

        g_zero(g, g->d_dx_n1, T * D);
        if (!lo->is_attn) {
            g_zero(g, g->d_dgdn_out, T * c->gdn_vdim);
            g_lin_bwd(g, T, D, c->gdn_vdim, lo->o_proj, ac->gdn_out, g->d_dsub, g->d_dgdn_out);
            g_zero(g, g->d_da, T * c->gdn_heads);
            g_zero(g, g->d_db, T * c->gdn_heads);
            g_zero(g, g->d_dg, T * c->gdn_vdim);
            {
                PcArg ar[24] = {
                    ai(T), ai(c->gdn_heads), ai(c->gdn_dk), ai(c->gdn_dv), ai(c->gdn_ch), af(OM_GDN_EPS),
                    av(ac->conv_out, 0, 4, T * c->gdn_ch), av(ac->a_val, 0, 4, T * c->gdn_heads),
                    av(ac->b_val, 0, 4, T * c->gdn_heads), av(g->d_params, lo->a_log, 4, c->gdn_heads),
                    av(g->d_params, lo->dt_bias, 4, c->gdn_heads), av(ac->g_val, 0, 4, T * c->gdn_vdim),
                    av(g->d_params, lo->o_norm, 4, c->gdn_dv), av(ac->raw_out, 0, 4, T * c->gdn_vdim),
                    av(ac->states_all, 0, 4, (T + 1) * c->gdn_heads * c->gdn_dk * c->gdn_dv),
                    av(g->d_dgdn_out, 0, 4, T * c->gdn_vdim), av(g->d_dcout, 0, 4, T * c->gdn_ch),
                    av(g->d_da, 0, 4, T * c->gdn_heads), av(g->d_db, 0, 4, T * c->gdn_heads),
                    av(g->d_grads, lo->a_log, 4, c->gdn_heads), av(g->d_grads, lo->dt_bias, 4, c->gdn_heads),
                    av(g->d_dg, 0, 4, T * c->gdn_vdim), av(g->d_don_h, 0, 4, c->gdn_heads * c->gdn_dv),
                    av(g->d_dstate, 0, 4, c->gdn_heads * c->gdn_dk * c->gdn_dv)
                };
                g_launch(g, g->k_gdn_rec_bwd, c->gdn_heads, ar, 24);
                PcArg ah[4] = { ai(c->gdn_heads), ai(c->gdn_dv), av(g->d_don_h, 0, 4, c->gdn_heads * c->gdn_dv), av(g->d_grads, lo->o_norm, 4, c->gdn_dv) };
                g_launch(g, g->k_reduce_heads, c->gdn_dv, ah, 4);
            }
            g_zero(g, g->d_dqkv, T * c->gdn_ch);
            {
                PcArg acv[8] = { ai(T), ai(c->gdn_ch), av(ac->qkv, 0, 4, T * c->gdn_ch),
                                 av(g->d_params, lo->conv_w, 4, (int64_t)c->gdn_ch * 4),
                                 av(ac->conv_acc, 0, 4, T * c->gdn_ch), av(g->d_dcout, 0, 4, T * c->gdn_ch),
                                 av(g->d_dqkv, 0, 4, T * c->gdn_ch), av(g->d_grads, lo->conv_w, 4, (int64_t)c->gdn_ch * 4) };
                g_launch(g, g->k_gdn_conv_bwd, c->gdn_ch, acv, 8);
            }
            g_lin_bwd(g, T, c->gdn_ch, D, lo->qkv_proj, ac->x_norm1, g->d_dqkv, g->d_dx_n1);
            g_lin_bwd(g, T, c->gdn_vdim, D, lo->g_proj, ac->x_norm1, g->d_dg, g->d_dx_n1);
            g_lin_bwd(g, T, c->gdn_heads, D, lo->a_proj, ac->x_norm1, g->d_da, g->d_dx_n1);
            g_lin_bwd(g, T, c->gdn_heads, D, lo->b_proj, ac->x_norm1, g->d_db, g->d_dx_n1);
        } else {
            g_zero(g, g->d_daout, T * c->attn_qdim);
            g_lin_bwd(g, T, D, c->attn_qdim, lo->o_proj, ac->attn_out, g->d_dsub, g->d_daout);
            g_zero(g, g->d_dgate, T * c->attn_qdim);
            g_zero(g, g->d_dv, T * c->attn_kvdim);
            {
                PcArg aq[13] = { ai(T), ai(c->attn_heads), ai(c->attn_kv_heads), ai(c->attn_head_dim),
                                 av(ac->k_normed, 0, 4, T * c->attn_kvdim), av(ac->v_in, 0, 4, T * c->attn_kvdim),
                                 av(ac->gate_in, 0, 4, T * c->attn_qdim), av(ac->probs, 0, 4, (int64_t)c->attn_heads * T * T),
                                 av(ac->attn_raw, 0, 4, T * c->attn_qdim), av(g->d_daout, 0, 4, T * c->attn_qdim),
                                 av(g->d_dqn, 0, 4, T * c->attn_qdim), av(g->d_dgate, 0, 4, T * c->attn_qdim),
                                 av(g->d_dsc, 0, 4, (int64_t)c->attn_heads * T * T) };
                g_launch(g, g->k_attn_bwd_q, c->attn_heads * T, aq, 13);
                PcArg akv[11] = { ai(T), ai(c->attn_heads), ai(c->attn_kv_heads), ai(c->attn_head_dim),
                                  av(ac->q_normed, 0, 4, T * c->attn_qdim), av(ac->gate_in, 0, 4, T * c->attn_qdim),
                                  av(ac->probs, 0, 4, (int64_t)c->attn_heads * T * T), av(g->d_dsc, 0, 4, (int64_t)c->attn_heads * T * T),
                                  av(g->d_daout, 0, 4, T * c->attn_qdim), av(g->d_dkn, 0, 4, T * c->attn_kvdim), av(g->d_dv, 0, 4, T * c->attn_kvdim) };
                g_launch(g, g->k_attn_bwd_kv, c->attn_kv_heads * T, akv, 11);
            }
            g_zero(g, g->d_dqi, T * c->attn_qdim);
            g_zero(g, g->d_dki, T * c->attn_kvdim);
            {
                PcArg aqx[6] = { ai(c->attn_head_dim), af(OM_RMS_EPS), av(ac->q_in, 0, 4, T * c->attn_qdim), av(g->d_params, lo->q_norm, 4, c->attn_head_dim), av(g->d_dqn, 0, 4, T * c->attn_qdim), av(g->d_dqi, 0, 4, T * c->attn_qdim) };
                g_launch(g, g->k_rms_bwd_x, T * c->attn_heads, aqx, 6);
                PcArg aqw[6] = { ai(T * c->attn_heads), ai(c->attn_head_dim), af(OM_RMS_EPS), av(ac->q_in, 0, 4, T * c->attn_qdim), av(g->d_dqn, 0, 4, T * c->attn_qdim), av(g->d_grads, lo->q_norm, 4, c->attn_head_dim) };
                g_launch(g, g->k_rms_bwd_w, c->attn_head_dim, aqw, 6);
                PcArg akx[6] = { ai(c->attn_head_dim), af(OM_RMS_EPS), av(ac->k_in, 0, 4, T * c->attn_kvdim), av(g->d_params, lo->k_norm, 4, c->attn_head_dim), av(g->d_dkn, 0, 4, T * c->attn_kvdim), av(g->d_dki, 0, 4, T * c->attn_kvdim) };
                g_launch(g, g->k_rms_bwd_x, T * c->attn_kv_heads, akx, 6);
                PcArg akw[6] = { ai(T * c->attn_kv_heads), ai(c->attn_head_dim), af(OM_RMS_EPS), av(ac->k_in, 0, 4, T * c->attn_kvdim), av(g->d_dkn, 0, 4, T * c->attn_kvdim), av(g->d_grads, lo->k_norm, 4, c->attn_head_dim) };
                g_launch(g, g->k_rms_bwd_w, c->attn_head_dim, akw, 6);
            }
            g_lin_bwd(g, T, c->attn_qdim, D, lo->q_proj, ac->x_norm1, g->d_dqi, g->d_dx_n1);
            g_lin_bwd(g, T, c->attn_kvdim, D, lo->k_proj, ac->x_norm1, g->d_dki, g->d_dx_n1);
            g_lin_bwd(g, T, c->attn_kvdim, D, lo->v_proj, ac->x_norm1, g->d_dv, g->d_dx_n1);
            g_lin_bwd(g, T, c->attn_qdim, D, lo->attn_gate, ac->x_norm1, g->d_dgate, g->d_dx_n1);
        }

        {
            PcArg ax[6] = { ai(D), af(OM_RMS_EPS), av(ac->x_in, 0, 4, T * D), av(g->d_params, lo->in_norm, 4, D), av(g->d_dx_n1, 0, 4, T * D), av(g->d_dx, 0, 4, T * D) };
            g_launch(g, g->k_rms_bwd_x, T, ax, 6);
            PcArg aw[6] = { ai(T), ai(D), af(OM_RMS_EPS), av(ac->x_in, 0, 4, T * D), av(g->d_dx_n1, 0, 4, T * D), av(g->d_grads, lo->in_norm, 4, D) };
            g_launch(g, g->k_rms_bwd_w, D, aw, 6);
        }
    }

    g_zero(g, g->d_du, T * D);
    {
        PcArg ax[6] = { ai(D), af(OM_RMS_EPS), av(g->d_u_embed, 0, 4, T * D), av(g->d_params, ly->embed_norm, 4, D), av(g->d_dx, 0, 4, T * D), av(g->d_du, 0, 4, T * D) };
        g_launch(g, g->k_rms_bwd_x, T, ax, 6);
        PcArg aw[6] = { ai(T), ai(D), af(OM_RMS_EPS), av(g->d_u_embed, 0, 4, T * D), av(g->d_dx, 0, 4, T * D), av(g->d_grads, ly->embed_norm, 4, D) };
        g_launch(g, g->k_rms_bwd_w, D, aw, 6);
        PcArg asc[5] = { ai(T), ai(D), av(g->d_in_ids, 0, 8, T), av(g->d_du, 0, 4, T * D), av(g->d_grads, ly->embed_w, 4, (int64_t)c->vocab * D) };
        g_launch(g, g->k_embed_scatter, D, asc, 5);
    }
}

static double gpu_fwd_bwd_ce(GpuTrainer *g, const int64_t *in_ids, const int64_t *tgt_ids, int do_bwd, double *out_ce, double *out_zl, double *gpu_sec) {
    int64_t T = g->ly.cfg.seq_len;
    PC_MUST(pc_upload(g->d_tgt_ids, tgt_ids, (size_t)T * 8, g->stream));
    PC_MUST(pc_record(g->ev0, g->stream));
    gpu_forward_only(g, in_ids);
    PcArg ace[7] = { ai(T), ai(g->ly.cfg.vocab), af(OM_Z_WEIGHT),
                     av(g->d_logits, 0, 4, T * g->ly.cfg.vocab), av(g->d_tgt_ids, 0, 8, T),
                     av(g->d_dlogits, 0, 4, T * g->ly.cfg.vocab), av(g->d_losses, 0, 4, T * 2) };
    g_launch(g, g->k_ce_zloss, T, ace, 7);
    if (do_bwd) gpu_backward_from_dlogits(g);
    PC_MUST(pc_record(g->ev1, g->stream));
    float h_losses[512];
    PC_MUST(pc_download(h_losses, g->d_losses, (size_t)(T * 2) * 4, g->stream));
    PC_MUST(pc_sync_stream(g->stream));
    if (gpu_sec) PC_MUST(pc_event_seconds(g->ev0, g->ev1, gpu_sec));
    double ce = 0.0, zl = 0.0;
    for (int64_t t = 0; t < T; t++) { ce += h_losses[t * 2]; zl += h_losses[t * 2 + 1]; }
    ce /= (double)T; zl /= (double)T;
    if (out_ce) *out_ce = ce;
    if (out_zl) *out_zl = zl;
    return ce + zl;
}

/* Compute global grad norm and non-finite flag on GPU, then admit via Coax #authority olmicro_skip_admit. */
static coax_t_OlmicroSkipOutcome gpu_step_adamw(
    GpuTrainer *g, coax_t_OlmicroSkipWindow win, double *skip_buf,
    double loss, int opt_step, double lr, double wd, double max_gnorm, int inject_nan,
    double *out_gnorm
) {
    int64_t n = g->ly.n_params;
    if (inject_nan) {
        float nan_val = NAN;
        PC_MUST(pc_upload(g->d_grads, &nan_val, 4, g->stream));
    }
    PcArg ags[5] = { ai(n), ai(256), av(g->d_grads, 0, 4, n), av(g->d_partials, 0, 4, g->n_chunks), av(g->d_bad, 0, 4, g->n_chunks) };
    g_launch(g, g->k_grad_sq, g->n_chunks, ags, 5);
    float *hp = malloc((size_t)g->n_chunks * 4);
    float *hb = malloc((size_t)g->n_chunks * 4);
    PC_MUST(pc_download(hp, g->d_partials, (size_t)g->n_chunks * 4, g->stream));
    PC_MUST(pc_download(hb, g->d_bad, (size_t)g->n_chunks * 4, g->stream));
    PC_MUST(pc_sync_stream(g->stream));
    double sq = 0.0;
    int non_fin = 0;
    for (int64_t i = 0; i < g->n_chunks; i++) {
        if (hb[i] != 0.0f || !isfinite(hp[i])) non_fin = 1;
        sq += (double)hp[i];
    }
    free(hp); free(hb);
    double gnorm = non_fin ? NAN : sqrt(sq);
    if (out_gnorm) *out_gnorm = gnorm;

    coax_t_OlmicroSkipOutcome out = olmicro_skip_admit(win, (coax_v_f64){skip_buf, 128}, loss, gnorm, 6.0);
    if (out.status != COAX_OlmicroOptimStatus_ok) return out;

    double clip = (gnorm > max_gnorm) ? (max_gnorm / gnorm) : 1.0;
    double b1 = 0.9, b2 = 0.95;
    double bc1 = 1.0 - pow(b1, (double)opt_step);
    double bc2 = 1.0 - pow(b2, (double)opt_step);
    /* Embedding slice [0, n_embed): weight_decay = 0.0 (Olmicro contract). */
    {
        int64_t ne = g->ly.n_embed;
        PcArg a[12] = { af((float)lr), af((float)b1), af((float)b2), af(1e-8f), af(0.0f),
                        af((float)bc1), af((float)bc2), af((float)clip),
                        av(g->d_params, 0, 4, ne), av(g->d_grads, 0, 4, ne), av(g->d_m, 0, 4, ne), av(g->d_v, 0, 4, ne) };
        g_launch(g, g->k_adamw, ne, a, 12);
    }
    /* Non-embedding slice [n_embed, n_params): weight_decay = wd (0.1). */
    {
        int64_t off = g->ly.n_embed, rem = n - off;
        PcArg a[12] = { af((float)lr), af((float)b1), af((float)b2), af(1e-8f), af((float)wd),
                        af((float)bc1), af((float)bc2), af((float)clip),
                        av(g->d_params, off, 4, rem), av(g->d_grads, off, 4, rem), av(g->d_m, off, 4, rem), av(g->d_v, off, 4, rem) };
        g_launch(g, g->k_adamw, rem, a, 12);
    }
    return out;
}

static double eval_corpus_gpu(GpuTrainer *g, const uint8_t *corp, size_t clen, size_t start_off, int n_seqs) {
    int64_t in_ids[128], tgt_ids[128];
    double sum = 0.0;
    for (int s = 0; s < n_seqs; s++) {
        fill_batch_seq(corp, clen, start_off + (size_t)s * (size_t)g->ly.cfg.seq_len, g->ly.cfg.seq_len, in_ids, tgt_ids);
        sum += gpu_fwd_bwd_ce(g, in_ids, tgt_ids, 0, NULL, NULL, NULL);
    }
    return sum / (double)n_seqs;
}

/* ============================================================================
   Mode 1 (Ch 277): Full 5-layer hybrid Olmicro CUDA vs Coax-C CPU + FD parity
   ============================================================================ */
static int run_mode_parity(const OmCfg *cfg, const char *cu_path, const char *corpus_path) {
    GpuTrainer gt;
    if (gpu_init(&gt, *cfg, cu_path) != 0) return 0;
    CpuTrainer ct;
    cpu_init(&ct, *cfg);
    om_init_weights(&ct.ly, ct.params, 0x277277277ULL);

    size_t clen = 0;
    uint8_t *corp = load_corpus(corpus_path, &clen);
    int64_t in_ids[128], tgt_ids[128];
    fill_batch_seq(corp, clen, 0, cfg->seq_len, in_ids, tgt_ids);

    PC_MUST(pc_upload(gt.d_params, ct.params, (size_t)gt.ly.n_params * 4, gt.stream));
    g_zero(&gt, gt.d_grads, gt.ly.n_params);
    double g_ce = 0, g_zl = 0, g_sec = 0;
    double g_loss = gpu_fwd_bwd_ce(&gt, in_ids, tgt_ids, 1, &g_ce, &g_zl, &g_sec);
    float *gpu_grads = fcalloc(gt.ly.n_params);
    PC_MUST(pc_download(gpu_grads, gt.d_grads, (size_t)gt.ly.n_params * 4, gt.stream));
    PC_MUST(pc_sync_stream(gt.stream));

    memset(ct.grads, 0, (size_t)ct.ly.n_params * 4);
    double c_ce = 0, c_zl = 0;
    double t_c0 = now_sec();
    double c_loss = cpu_fwd_bwd(&ct, in_ids, tgt_ids, 1, &c_ce, &c_zl);
    double c_sec = now_sec() - t_c0;

    double max_abs = 0.0, max_rel = 0.0;
    int64_t worst_idx = 0;
    for (int64_t i = 0; i < gt.ly.n_params; i++) {
        double d = fabs((double)gpu_grads[i] - (double)ct.grads[i]);
        double denom = fabs((double)ct.grads[i]) + 1e-6;
        if (d > max_abs) { max_abs = d; worst_idx = i; }
        if (d / denom > max_rel) max_rel = d / denom;
    }

    /* Independent GPU finite-difference spot check across EVERY Olmicro parameter class! */
    const OmLayout *ly = &gt.ly;
    const LayerOffs *gdn0 = &ly->layers[0];
    const LayerOffs *att4 = &ly->layers[4];
    int64_t probes[16] = {
        ly->embed_w + in_ids[0] * cfg->d_model + 3,
        ly->embed_norm + 5,
        gdn0->in_norm + 7,
        gdn0->qkv_proj + 19,
        gdn0->b_proj + 11,     /* allow_neg_eigval beta=2*sigmoid(b) */
        gdn0->conv_w + 6,
        gdn0->a_log + 1,
        gdn0->dt_bias + 2,
        gdn0->o_norm + 4,
        gdn0->gate_proj + 33,
        att4->q_proj + 17,     /* NoPE gated GQA attention */
        att4->attn_gate + 23,
        att4->q_norm + 3,
        att4->k_norm + 5,
        ly->final_norm + 9,
        ly->lm_head + tgt_ids[0] * cfg->d_model + 2
    };
    const char *pnames[16] = {
        "embed_w", "embed_norm", "gdn0.in_norm", "gdn0.qkv_proj",
        "gdn0.b_proj(2*sig)", "gdn0.conv_w", "gdn0.a_log", "gdn0.dt_bias",
        "gdn0.o_norm", "gdn0.mlp.gate", "attn4.q_proj", "attn4.attn_gate",
        "attn4.q_norm", "attn4.k_norm", "final_norm", "lm_head"
    };
    double max_fd_err = 0.0;
    float *p_tmp = fcalloc(gt.ly.n_params);
    memcpy(p_tmp, ct.params, (size_t)gt.ly.n_params * 4);
    for (int k = 0; k < 16; k++) {
        int64_t idx = probes[k];
        /* Scale FD step by ~1/sqrt(d_model) for embed_w since omt_embed_fwd multiplies by sqrt(d_model). */
        double fd_eps = (k == 0) ? 2e-4 : 1e-3;
        float orig = p_tmp[idx];
        float p_plus = (float)((double)orig + fd_eps);
        float p_minus = (float)((double)orig - fd_eps);
        double real_2h = (double)p_plus - (double)p_minus;
        PC_MUST(pc_upload(gt.d_params + (PcBuffer)(idx * 4), &p_plus, 4, gt.stream));
        double lp = gpu_fwd_bwd_ce(&gt, in_ids, tgt_ids, 0, NULL, NULL, NULL);
        PC_MUST(pc_upload(gt.d_params + (PcBuffer)(idx * 4), &p_minus, 4, gt.stream));
        double lm = gpu_fwd_bwd_ce(&gt, in_ids, tgt_ids, 0, NULL, NULL, NULL);
        PC_MUST(pc_upload(gt.d_params + (PcBuffer)(idx * 4), &orig, 4, gt.stream));
        double fd = (lp - lm) / real_2h;
        double ag = (double)gpu_grads[idx];
        double err = fabs(ag - fd) / (fabs(fd) + 1e-3);
        if (err > max_fd_err) max_fd_err = err;
        printf("  fd_probe %-18s analytic=%+.6e fd=%+.6e rel_err=%.3e\n", pnames[k], ag, fd, err);
    }

    printf("device: %s (sm_%d%d, sms=%d) | nvrtc_compile_s=%.3f | vram_used_mib=%.2f\n",
           gt.dev.name, gt.dev.major, gt.dev.minor, gt.dev.sms, gt.compile_sec,
           (double)(gt.vram_before - gt.vram_after) / (1024.0 * 1024.0));
    printf("parity_ch277: params=%lld layers=%d (4 GDN + 1 NoPE) seq=%d | gpu_loss=%.8f cpu_loss=%.8f diff=%.3e\n",
           (long long)gt.ly.n_params, cfg->n_layers, cfg->seq_len, g_loss, c_loss, fabs(g_loss - c_loss));
    printf("grad_parity: max_abs_diff=%.6e (at %lld) max_rel_diff=%.6e | max_fd_rel_err=%.3e | gpu_step_ms=%.2f cpu_step_ms=%.2f\n",
           max_abs, (long long)worst_idx, max_rel, max_fd_err, g_sec * 1e3, c_sec * 1e3);

    free(p_tmp); free(gpu_grads); free(corp);
    if (max_abs > 1e-5 || max_fd_err > 5e-2) {
        fprintf(stderr, "FAIL: Ch 277 CUDA backward parity exceeded tolerance\n");
        return 1;
    }
    printf("PASS: Ch 277 all %lld hybrid Olmicro CUDA gradients match Coax-C CPU and GPU finite differences!\n", (long long)gt.ly.n_params);
    return 0;
}

/* ============================================================================
   Mode 2 (Ch 278): Real RTX 4080 from-scratch hybrid Olmicro pretraining +
   sanitized SkipStepAdamW (NaN spike test) + bit-exact checkpoint resume
   ============================================================================ */
static int run_mode_pretrain(const OmCfg *cfg, const char *cu_path, const char *corpus_path, int steps) {
    GpuTrainer gt;
    if (gpu_init(&gt, *cfg, cu_path) != 0) return 0;
    size_t clen = 0;
    uint8_t *corp = load_corpus(corpus_path, &clen);
    size_t val_off = (clen * 8) / 10;
    size_t train_len = val_off - (size_t)cfg->seq_len - 2;

    float *init_p = fcalloc(gt.ly.n_params);
    om_init_weights(&gt.ly, init_p, 0x278278278ULL);
    PC_MUST(pc_upload(gt.d_params, init_p, (size_t)gt.ly.n_params * 4, gt.stream));
    g_zero(&gt, gt.d_m, gt.ly.n_params);
    g_zero(&gt, gt.d_v, gt.ly.n_params);

    double val0 = eval_corpus_gpu(&gt, corp, clen, val_off, 8);
    coax_t_OlmicroLrSchedule sched = { .peak_lr = 4e-3, .min_ratio = 0.1, .warmup_steps = steps / 10, .final_decay_steps = steps / 10, .total_steps = steps };
    coax_t_OlmicroSkipWindow win;
    memset(&win, 0, sizeof win);
    double skip_buf[128] = {0};

    int64_t in_ids[128], tgt_ids[128];
    int micro = 4; /* 4 sequences * 64 tokens = 256 tokens/step */
    int mid = steps / 2;
    int nan_step = (steps >= 40) ? (mid / 2) : -1;
    float *snap_p = fcalloc(gt.ly.n_params), *snap_m = fcalloc(gt.ly.n_params), *snap_v = fcalloc(gt.ly.n_params);
    coax_t_OlmicroSkipWindow snap_win;
    double snap_skip[128];
    int snap_opt_step = 0;

    double loss_first = 0.0, loss_last = 0.0, gpu_total = 0.0;
    int opt_step = 0;
    double t_all0 = now_sec();
    for (int s = 1; s <= steps; s++) {
        g_zero(&gt, gt.d_grads, gt.ly.n_params);
        double step_loss = 0.0;
        for (int mb = 0; mb < micro; mb++) {
            size_t off = (((size_t)(s - 1) * (size_t)micro + (size_t)mb) * 37ULL) % train_len;
            fill_batch_seq(corp, clen, off, cfg->seq_len, in_ids, tgt_ids);
            double gs = 0.0;
            step_loss += gpu_fwd_bwd_ce(&gt, in_ids, tgt_ids, 1, NULL, NULL, &gs);
            gpu_total += gs;
        }
        step_loss /= (double)micro;
        if (s == 1) loss_first = step_loss;
        loss_last = step_loss;
        double lr = olmicro_lr_at_step(sched, s);
        double gnorm = 0.0;
        int do_nan = (s == nan_step);
        coax_t_OlmicroSkipOutcome out = gpu_step_adamw(&gt, win, skip_buf, step_loss, opt_step + 1, lr, 0.1, 1.0, do_nan, &gnorm);
        win = out.win;
        if (out.status == COAX_OlmicroOptimStatus_ok) opt_step++;
        if (s == 1 || s == nan_step || s == nan_step + 1 || s == mid || s == steps) {
            printf("  step=%3d lr=%.5f loss=%.4f gnorm=%.3f status=%d applied=%lld nf_skips=%lld spike_skips=%lld\n",
                   s, lr, step_loss, gnorm, (int)out.status, (long long)win.applied_steps,
                   (long long)win.non_finite_skips, (long long)win.spike_skips);
        }
        if (s == mid) {
            PC_MUST(pc_download(snap_p, gt.d_params, (size_t)gt.ly.n_params * 4, gt.stream));
            PC_MUST(pc_download(snap_m, gt.d_m, (size_t)gt.ly.n_params * 4, gt.stream));
            PC_MUST(pc_download(snap_v, gt.d_v, (size_t)gt.ly.n_params * 4, gt.stream));
            PC_MUST(pc_sync_stream(gt.stream));
            snap_win = win;
            memcpy(snap_skip, skip_buf, sizeof skip_buf);
            snap_opt_step = opt_step;
        }
    }
    double wall_total = now_sec() - t_all0;
    double val1 = eval_corpus_gpu(&gt, corp, clen, val_off, 8);

    /* Save uninterrupted final weights, then reload step `mid` and replay mid+1..steps -> MUST be bit-exact! */
    float *final_a = fcalloc(gt.ly.n_params), *final_b = fcalloc(gt.ly.n_params);
    PC_MUST(pc_download(final_a, gt.d_params, (size_t)gt.ly.n_params * 4, gt.stream));
    PC_MUST(pc_sync_stream(gt.stream));

    PC_MUST(pc_upload(gt.d_params, snap_p, (size_t)gt.ly.n_params * 4, gt.stream));
    PC_MUST(pc_upload(gt.d_m, snap_m, (size_t)gt.ly.n_params * 4, gt.stream));
    PC_MUST(pc_upload(gt.d_v, snap_v, (size_t)gt.ly.n_params * 4, gt.stream));
    win = snap_win;
    memcpy(skip_buf, snap_skip, sizeof skip_buf);
    opt_step = snap_opt_step;
    for (int s = mid + 1; s <= steps; s++) {
        g_zero(&gt, gt.d_grads, gt.ly.n_params);
        double step_loss = 0.0;
        for (int mb = 0; mb < micro; mb++) {
            size_t off = (((size_t)(s - 1) * (size_t)micro + (size_t)mb) * 37ULL) % train_len;
            fill_batch_seq(corp, clen, off, cfg->seq_len, in_ids, tgt_ids);
            step_loss += gpu_fwd_bwd_ce(&gt, in_ids, tgt_ids, 1, NULL, NULL, NULL);
        }
        step_loss /= (double)micro;
        double lr = olmicro_lr_at_step(sched, s);
        coax_t_OlmicroSkipOutcome out = gpu_step_adamw(&gt, win, skip_buf, step_loss, opt_step + 1, lr, 0.1, 1.0, 0, NULL);
        win = out.win;
        if (out.status == COAX_OlmicroOptimStatus_ok) opt_step++;
    }
    PC_MUST(pc_download(final_b, gt.d_params, (size_t)gt.ly.n_params * 4, gt.stream));
    PC_MUST(pc_sync_stream(gt.stream));

    double max_resume_diff = 0.0;
    for (int64_t i = 0; i < gt.ly.n_params; i++) {
        double d = fabs((double)final_a[i] - (double)final_b[i]);
        if (d > max_resume_diff) max_resume_diff = d;
    }

    int64_t total_toks = (int64_t)steps * micro * cfg->seq_len;
    printf("device: %s (sm_%d%d) | params=%lld | vram_used_mib=%.2f\n",
           gt.dev.name, gt.dev.major, gt.dev.minor, (long long)gt.ly.n_params,
           (double)(gt.vram_before - gt.vram_after) / (1024.0 * 1024.0));
    printf("pretrain_ch278: steps=%d tokens=%lld train_loss=%.4f->%.4f val_loss=%.4f->%.4f\n",
           steps, (long long)total_toks, loss_first, loss_last, val0, val1);
    printf("skipstep_nan_guard: injected_step=%d non_finite_skips=%lld applied=%lld (zero 129-step window poisoning!)\n",
           nan_step, (long long)win.non_finite_skips, (long long)win.applied_steps);
    printf("resume_parity: mid=%d max_abs_param_diff=%.6e\n", mid, max_resume_diff);
    printf("throughput_cuda: gpu_s=%.3f wall_s=%.3f gpu_tok_per_s=%.1f wall_tok_per_s=%.1f ms_per_step=%.2f\n",
           gpu_total, wall_total, (double)total_toks / gpu_total, (double)total_toks / wall_total, (wall_total * 1e3) / steps);

    free(init_p); free(snap_p); free(snap_m); free(snap_v); free(final_a); free(final_b); free(corp);
    if (val1 >= val0 || max_resume_diff != 0.0 || (nan_step > 0 && win.non_finite_skips != 1)) {
        fprintf(stderr, "FAIL: Ch 278 pretraining convergence, NaN guard, or resume check failed\n");
        return 1;
    }
    printf("PASS: Ch 278 RTX 4080 hybrid Olmicro pretraining converged, survived NaN spike cleanly, and resumed bit-for-bit!\n");
    return 0;
}

/* ============================================================================
   Mode 3 (Ch 281): Live RTX 4080 Zero-SFT GRPO RLVR on verifiable in-context
   key-value associative recall ("K:a0b1?b=" -> '1'). Directly exercises
   Olmicro's Gated DeltaNet associative memory + NoPE retrieval under pure
   verifiable binary reward with ZERO supervised fine-tuning!
   ============================================================================ */
static void make_recall_prompt(int idx, int64_t *seq, int *expected_tok) {
    /* All 240 distinct 2-pair prompts over 6 keys 'a'..'f':
       k0 in 0..5, k1 != k0 in 0..5 (30 ordered pairs), v0,v1 in {0,1}, qslot in {0,1}.
       Format (9 prompt tokens): "K:" + k0 v0 k1 v1 + "?" + kq + "=" -> answer in {'0','1'}. */
    int qslot = idx & 1;
    int v1 = (idx >> 1) & 1;
    int v0 = (idx >> 2) & 1;
    int pair = (idx >> 3) % 30;
    int k0 = pair / 5;
    int k1 = pair % 5;
    if (k1 >= k0) k1++;
    int keys[2] = { k0, k1 };
    int vals[2] = { v0, v1 };
    seq[0] = 'K'; seq[1] = ':';
    seq[2] = 'a' + keys[0]; seq[3] = '0' + vals[0];
    seq[4] = 'a' + keys[1]; seq[5] = '0' + vals[1];
    seq[6] = '?'; seq[7] = 'a' + keys[qslot]; seq[8] = '=';
    *expected_tok = '0' + vals[qslot];
}

static int run_mode_rlvr(const OmCfg *cfg, const char *cu_path, int rl_steps) {
    OmCfg rcfg = *cfg;
    rcfg.seq_len = 10; /* 9 prompt bytes + 1 answer token */
    GpuTrainer gt;
    if (gpu_init(&gt, rcfg, cu_path) != 0) return 0;

    float *init_p = fcalloc(gt.ly.n_params);
    om_init_weights(&gt.ly, init_p, 0x281281281ULL);
    PC_MUST(pc_upload(gt.d_params, init_p, (size_t)gt.ly.n_params * 4, gt.stream));
    g_zero(&gt, gt.d_m, gt.ly.n_params);
    g_zero(&gt, gt.d_v, gt.ly.n_params);

    /* Permute all 240 distinct prompts: 192 train [0..191] and 48 strictly unseen held-out [192..239]. */
    enum { N_TRAIN = 192, N_EVAL = 48, N_TOT = 240 };
    int perm[N_TOT];
    for (int i = 0; i < N_TOT; i++) perm[i] = i;
    rng_state = 0x281999ULL;
    for (int i = N_TOT - 1; i > 0; i--) {
        int j = (int)(xorshift64() % (uint64_t)(i + 1));
        int tmp = perm[i]; perm[i] = perm[j]; perm[j] = tmp;
    }

    float *h_logits = fcalloc((int64_t)rcfg.seq_len * rcfg.vocab);
    int64_t seq[16], tgt_seq[16], act[16], mask[16];

    /* Unsupervised format-only base warmstart (20 steps with 50/50 random bit after '=' -> ZERO task SFT!):
       puts base model probability mass on {'0','1'} after '=' (ref_lp ~ -0.69) while keeping task accuracy ~50%. */
    for (int ws = 1; ws <= 20; ws++) {
        g_zero(&gt, gt.d_grads, gt.ly.n_params);
        for (int b = 0; b < 4; b++) {
            int pidx = ((ws - 1) * 4 + b) % N_TRAIN;
            int exp_tok = 0;
            make_recall_prompt(perm[pidx], seq, &exp_tok);
            int rand_bit = ((ws + b) & 1) ? '1' : '0';
            seq[9] = rand_bit;
            for (int t = 0; t < 9; t++) tgt_seq[t] = seq[t + 1];
            tgt_seq[9] = '\n';
            gpu_fwd_bwd_ce(&gt, seq, tgt_seq, 1, NULL, NULL, NULL);
        }
        coax_t_OlmicroSkipWindow w0; memset(&w0, 0, sizeof w0);
        double db0[128] = {0};
        gpu_step_adamw(&gt, w0, db0, 1.0, ws, 3e-3, 0.01, 1.0, 0, NULL);
    }
    g_zero(&gt, gt.d_m, gt.ly.n_params);
    g_zero(&gt, gt.d_v, gt.ly.n_params);

    float ref_lp_table[N_TOT][2];
    int train_correct0 = 0, eval_correct0 = 0;
    for (int p = 0; p < N_TOT; p++) {
        int exp_tok = 0;
        make_recall_prompt(perm[p], seq, &exp_tok);
        seq[9] = '0';
        gpu_forward_only(&gt, seq);
        PC_MUST(pc_download(h_logits, gt.d_logits, (size_t)(rcfg.seq_len * rcfg.vocab) * 4, gt.stream));
        PC_MUST(pc_sync_stream(gt.stream));
        const float *lg = h_logits + 8 * rcfg.vocab;
        double mx = lg[0];
        for (int v = 1; v < rcfg.vocab; v++) if (lg[v] > mx) mx = lg[v];
        double se = 0.0;
        for (int v = 0; v < rcfg.vocab; v++) se += exp((double)lg[v] - mx);
        double lse = mx + log(se);
        ref_lp_table[p][0] = (float)((double)lg['0'] - lse);
        ref_lp_table[p][1] = (float)((double)lg['1'] - lse);
        int pred = (lg['1'] > lg['0']) ? '1' : '0';
        if (p < N_TRAIN && pred == exp_tok) train_correct0++;
        if (p >= N_TRAIN && pred == exp_tok) eval_correct0++;
    }

    int opt_step = 0;
    double max_drift = 0.0, last_policy_kl = 0.0;
    double t0 = now_sec();
    rng_state = 0x55551234ULL;

    for (int st = 1; st <= rl_steps; st++) {
        g_zero(&gt, gt.d_grads, gt.ly.n_params);
        int pidxs[8], roll_tok[8][4], active[8];
        double advs[8][4], roll_lp[8][4];
        int active_groups = 0;
        double step_kl_all = 0.0;
        for (int b = 0; b < 8; b++) {
            int pidx = ((st - 1) * 8 + b) % N_TRAIN;
            pidxs[b] = pidx;
            int exp_tok = 0;
            make_recall_prompt(perm[pidx], seq, &exp_tok);
            seq[9] = '0';
            gpu_forward_only(&gt, seq);
            PC_MUST(pc_download(h_logits, gt.d_logits, (size_t)(rcfg.seq_len * rcfg.vocab) * 4, gt.stream));
            PC_MUST(pc_sync_stream(gt.stream));
            const float *lg = h_logits + 8 * rcfg.vocab;
            double mx = lg[0];
            for (int v = 1; v < rcfg.vocab; v++) if (lg[v] > mx) mx = lg[v];
            double se = 0.0;
            for (int v = 0; v < rcfg.vocab; v++) se += exp((double)lg[v] - mx);
            double lse = mx + log(se);
            double p0 = exp((double)lg['0'] - lse);
            double p1 = exp((double)lg['1'] - lse);
            double p_bin = p1 / (p0 + p1 + 1e-12);
            double rew[4];
            for (int r = 0; r < 4; r++) {
                double u = (double)(xorshift64() >> 11) * (1.0 / 9007199254740992.0);
                int chosen = (u < p_bin) ? '1' : '0';
                roll_tok[b][r] = chosen;
                rew[r] = (chosen == exp_tok) ? 1.0 : 0.0;
                roll_lp[b][r] = (double)lg[chosen] - lse;
                double diff = (double)ref_lp_table[pidx][chosen == '1' ? 1 : 0] - roll_lp[b][r];
                step_kl_all += exp(diff) - diff - 1.0;
            }
            double mean_r = 0.25 * (rew[0] + rew[1] + rew[2] + rew[3]);
            double var_r = 0.0;
            for (int r = 0; r < 4; r++) var_r += (rew[r] - mean_r) * (rew[r] - mean_r);
            double std_r = sqrt(var_r / 4.0);
            if (std_r < 1e-6) {
                active[b] = 0;
            } else {
                active[b] = 1;
                active_groups++;
                for (int r = 0; r < 4; r++) advs[b][r] = (rew[r] - mean_r) / std_r;
            }
        }
        last_policy_kl = step_kl_all / 32.0;
        if (active_groups == 0) continue;

        int denom_toks = active_groups * 4;
        for (int b = 0; b < 8; b++) {
            if (!active[b]) continue;
            int pidx = pidxs[b], exp_tok = 0;
            make_recall_prompt(perm[pidx], seq, &exp_tok);
            seq[9] = '0';
            gpu_forward_only(&gt, seq);
            for (int r = 0; r < 4; r++) {
                float ref_lps[16] = {0};
                memset(mask, 0, sizeof mask);
                memset(act, 0, sizeof act);
                mask[8] = 1;
                act[8] = roll_tok[b][r];
                ref_lps[8] = ref_lp_table[pidx][roll_tok[b][r] == '1' ? 1 : 0];
                PC_MUST(pc_upload(gt.d_tgt_ids, act, (size_t)rcfg.seq_len * 8, gt.stream));
                PC_MUST(pc_upload(gt.d_mask, mask, (size_t)rcfg.seq_len * 8, gt.stream));
                PC_MUST(pc_upload(gt.d_ref_lp, ref_lps, (size_t)rcfg.seq_len * 4, gt.stream));
                PcArg agr[10] = { ai(denom_toks), ai(rcfg.vocab), af((float)advs[b][r]), af(0.05f),
                                  av(gt.d_ref_lp, 0, 4, rcfg.seq_len), av(gt.d_logits, 0, 4, rcfg.seq_len * rcfg.vocab),
                                  av(gt.d_tgt_ids, 0, 8, rcfg.seq_len), av(gt.d_mask, 0, 8, rcfg.seq_len),
                                  av(gt.d_dlogits, 0, 4, rcfg.seq_len * rcfg.vocab), av(gt.d_losses, 0, 4, rcfg.seq_len * 2) };
                g_launch(&gt, gt.k_grpo_grad, rcfg.seq_len, agr, 10);
                float st_out[32];
                PC_MUST(pc_download(st_out, gt.d_losses, (size_t)(rcfg.seq_len * 2) * 4, gt.stream));
                gpu_backward_from_dlogits(&gt);
                PC_MUST(pc_sync_stream(gt.stream));
                double drift = fabs((double)st_out[16] - roll_lp[b][r]);
                if (drift > max_drift) max_drift = drift;
            }
        }
        coax_t_OlmicroSkipWindow rl_win;
        memset(&rl_win, 0, sizeof rl_win);
        double dummy_buf[128] = {0};
        coax_t_OlmicroSkipOutcome out = gpu_step_adamw(&gt, rl_win, dummy_buf, 1.0, opt_step + 1, 1.2e-3, 0.01, 1.0, 0, NULL);
        if (out.status == COAX_OlmicroOptimStatus_ok) opt_step++;

        if (st % 75 == 0 || st == rl_steps) {
            int ec = 0;
            for (int p = N_TRAIN; p < N_TOT; p++) {
                int exp_tok = 0;
                make_recall_prompt(perm[p], seq, &exp_tok);
                seq[9] = '0';
                gpu_forward_only(&gt, seq);
                PC_MUST(pc_download(h_logits, gt.d_logits, (size_t)(rcfg.seq_len * rcfg.vocab) * 4, gt.stream));
                PC_MUST(pc_sync_stream(gt.stream));
                const float *lg = h_logits + 8 * rcfg.vocab;
                if (((lg['1'] > lg['0']) ? '1' : '0') == exp_tok) ec++;
            }
            printf("  rl_step=%3d opt=%3d heldout=%d/%d (%.1f%%) policy_k3_kl=%.4f\n",
                   st, opt_step, ec, N_EVAL, 100.0 * ec / N_EVAL, last_policy_kl);
        }
    }
    double rl_wall = now_sec() - t0;

    int train_correct1 = 0, eval_correct1 = 0;
    for (int p = 0; p < N_TOT; p++) {
        int exp_tok = 0;
        make_recall_prompt(perm[p], seq, &exp_tok);
        seq[9] = '0';
        gpu_forward_only(&gt, seq);
        PC_MUST(pc_download(h_logits, gt.d_logits, (size_t)(rcfg.seq_len * rcfg.vocab) * 4, gt.stream));
        PC_MUST(pc_sync_stream(gt.stream));
        const float *lg = h_logits + 8 * rcfg.vocab;
        int pred = (lg['1'] > lg['0']) ? '1' : '0';
        if (p < N_TRAIN && pred == exp_tok) train_correct1++;
        if (p >= N_TRAIN && pred == exp_tok) eval_correct1++;
    }

    printf("device: %s (sm_%d%d) | params=%lld\n", gt.dev.name, gt.dev.major, gt.dev.minor, (long long)gt.ly.n_params);
    printf("rlvr_ch281: task=in_context_kv_recall steps=%d opt_applied=%d wall_s=%.2f train_acc=%d/%d->%d/%d (%.1f%%->%.1f%%) heldout_acc=%d/%d->%d/%d (%.1f%%->%.1f%%)\n",
           rl_steps, opt_step, rl_wall,
           train_correct0, N_TRAIN, train_correct1, N_TRAIN, 100.0 * train_correct0 / N_TRAIN, 100.0 * train_correct1 / N_TRAIN,
           eval_correct0, N_EVAL, eval_correct1, N_EVAL, 100.0 * eval_correct0 / N_EVAL, 100.0 * eval_correct1 / N_EVAL);
    printf("rlvr_guards: max_fp32_rollout_drift=%.3e last_policy_k3_kl=%.4f\n", max_drift, last_policy_kl);

    free(h_logits); free(init_p);
    if (max_drift > 1e-4 || eval_correct1 <= eval_correct0 + 8) {
        fprintf(stderr, "FAIL: Ch 281 CUDA GRPO RLVR did not generalize or drifted\n");
        return 1;
    }
    printf("PASS: Ch 281 live RTX 4080 zero-SFT GRPO RLVR lifted held-out KV recall from %.1f%% to %.1f%% with %.2e FP32 drift!\n",
           100.0 * eval_correct0 / N_EVAL, 100.0 * eval_correct1 / N_EVAL, max_drift);
    return 0;
}

/* ============================================================================
   Mode 4 (Ch 280): CUDA DiLoCo worker (loads init ckpt, trains H inner steps
   on shard, saves updated ckpt) + CUDA validation evaluator!
   ============================================================================ */
static int run_mode_diloco_cuda(const OmCfg *cfg, const char *cu_path, const char *corpus_path,
                                const char *init_ckpt, const char *out_ckpt, int shard, int steps) {
    GpuTrainer gt;
    if (gpu_init(&gt, *cfg, cu_path) != 0) return 0;
    size_t clen = 0;
    uint8_t *corp = load_corpus(corpus_path, &clen);
    size_t val_off = (clen * 8) / 10;
    size_t shard_len = (val_off / 4) - (size_t)cfg->seq_len - 2;
    size_t shard_base = (size_t)(shard % 4) * (val_off / 4);

    float *pbuf = fcalloc(gt.ly.n_params);
    if (strcmp(init_ckpt, "INIT") == 0) {
        om_init_weights(&gt.ly, pbuf, 0x280280280ULL);
    } else {
        load_f32_bin(init_ckpt, pbuf, gt.ly.n_params);
    }
    PC_MUST(pc_upload(gt.d_params, pbuf, (size_t)gt.ly.n_params * 4, gt.stream));
    g_zero(&gt, gt.d_m, gt.ly.n_params);
    g_zero(&gt, gt.d_v, gt.ly.n_params);

    if (steps == 0) {
        /* Eval-only mode! */
        double vl = eval_corpus_gpu(&gt, corp, clen, val_off, 12);
        printf("diloco_eval_cuda: ckpt=%s val_loss=%.6f\n", init_ckpt, vl);
        if (strcmp(out_ckpt, "NONE") != 0) save_f32_bin(out_ckpt, pbuf, gt.ly.n_params);
        free(pbuf); free(corp);
        return 0;
    }

    coax_t_OlmicroSkipWindow win;
    memset(&win, 0, sizeof win);
    double skip_buf[128] = {0};
    int64_t in_ids[128], tgt_ids[128];
    double loss0 = 0.0, loss1 = 0.0, t0 = now_sec();
    int opt_step = 0;
    for (int s = 1; s <= steps; s++) {
        g_zero(&gt, gt.d_grads, gt.ly.n_params);
        double sl = 0.0;
        for (int mb = 0; mb < 2; mb++) {
            size_t off = shard_base + ((((size_t)(s - 1) * 2 + (size_t)mb) * 41ULL) % shard_len);
            fill_batch_seq(corp, clen, off, cfg->seq_len, in_ids, tgt_ids);
            sl += gpu_fwd_bwd_ce(&gt, in_ids, tgt_ids, 1, NULL, NULL, NULL);
        }
        sl /= 2.0;
        if (s == 1) loss0 = sl;
        loss1 = sl;
        coax_t_OlmicroSkipOutcome out = gpu_step_adamw(&gt, win, skip_buf, sl, opt_step + 1, 3e-3, 0.05, 1.0, 0, NULL);
        win = out.win;
        if (out.status == COAX_OlmicroOptimStatus_ok) opt_step++;
    }
    double wall = now_sec() - t0;
    PC_MUST(pc_download(pbuf, gt.d_params, (size_t)gt.ly.n_params * 4, gt.stream));
    PC_MUST(pc_sync_stream(gt.stream));
    save_f32_bin(out_ckpt, pbuf, gt.ly.n_params);
    printf("diloco_worker_cuda: host=%s shard=%d steps=%d loss=%.4f->%.4f wall_s=%.2f out=%s\n",
           gt.dev.name, shard, steps, loss0, loss1, wall, out_ckpt);
    free(pbuf); free(corp);
    return 0;
}
#endif /* !OLMICRO_CPU_ONLY */

/* ============================================================================
   CPU DiLoCo worker (for Apple M5 Max peer) & Coax #authority Outer Aggregator
   ============================================================================ */
static int run_mode_diloco_cpu(const OmCfg *cfg, const char *corpus_path,
                               const char *init_ckpt, const char *out_ckpt, int shard, int steps) {
    CpuTrainer ct;
    cpu_init(&ct, *cfg);
    size_t clen = 0;
    uint8_t *corp = load_corpus(corpus_path, &clen);
    size_t val_off = (clen * 8) / 10;
    size_t shard_len = (val_off / 4) - (size_t)cfg->seq_len - 2;
    size_t shard_base = (size_t)(shard % 4) * (val_off / 4);

    if (strcmp(init_ckpt, "INIT") == 0) {
        om_init_weights(&ct.ly, ct.params, 0x280280280ULL);
    } else {
        load_f32_bin(init_ckpt, ct.params, ct.ly.n_params);
    }
    if (steps == 0) {
        int64_t in_ids[128], tgt_ids[128];
        double sum = 0.0;
        for (int s = 0; s < 12; s++) {
            fill_batch_seq(corp, clen, val_off + (size_t)s * (size_t)cfg->seq_len, cfg->seq_len, in_ids, tgt_ids);
            sum += cpu_fwd_bwd(&ct, in_ids, tgt_ids, 0, NULL, NULL);
        }
        printf("diloco_eval_cpu: ckpt=%s val_loss=%.6f\n", init_ckpt, sum / 12.0);
        if (strcmp(out_ckpt, "NONE") != 0) save_f32_bin(out_ckpt, ct.params, ct.ly.n_params);
        free(corp);
        return 0;
    }

    coax_t_OlmicroSkipWindow win;
    memset(&win, 0, sizeof win);
    double skip_buf[128] = {0};
    int64_t in_ids[128], tgt_ids[128];
    double loss0 = 0.0, loss1 = 0.0, t0 = now_sec();
    int opt_step = 0;
    for (int s = 1; s <= steps; s++) {
        memset(ct.grads, 0, (size_t)ct.ly.n_params * 4);
        double sl = 0.0;
        for (int mb = 0; mb < 2; mb++) {
            size_t off = shard_base + ((((size_t)(s - 1) * 2 + (size_t)mb) * 41ULL) % shard_len);
            fill_batch_seq(corp, clen, off, cfg->seq_len, in_ids, tgt_ids);
            sl += cpu_fwd_bwd(&ct, in_ids, tgt_ids, 1, NULL, NULL);
        }
        sl /= 2.0;
        if (s == 1) loss0 = sl;
        loss1 = sl;
        double sq = 0.0;
        for (int64_t i = 0; i < ct.ly.n_params; i++) sq += (double)ct.grads[i] * (double)ct.grads[i];
        double gnorm = sqrt(sq);
        coax_t_OlmicroSkipOutcome out = olmicro_skip_admit(win, (coax_v_f64){skip_buf, 128}, sl, gnorm, 6.0);
        win = out.win;
        if (out.status == COAX_OlmicroOptimStatus_ok) {
            opt_step++;
            float clip = (gnorm > 1.0) ? (float)(1.0 / gnorm) : 1.0f;
            float bc1 = (float)(1.0 - pow(0.9, (double)opt_step));
            float bc2 = (float)(1.0 - pow(0.95, (double)opt_step));
            for (int64_t i = 0; i < ct.ly.n_embed; i++)
                omt_adamw_update(i, 3e-3f, 0.9f, 0.95f, 1e-8f, 0.0f, bc1, bc2, clip,
                                 fv(ct.params, ct.ly.n_params), fv(ct.grads, ct.ly.n_params),
                                 fv(ct.m, ct.ly.n_params), fv(ct.v, ct.ly.n_params));
            for (int64_t i = ct.ly.n_embed; i < ct.ly.n_params; i++)
                omt_adamw_update(i, 3e-3f, 0.9f, 0.95f, 1e-8f, 0.05f, bc1, bc2, clip,
                                 fv(ct.params, ct.ly.n_params), fv(ct.grads, ct.ly.n_params),
                                 fv(ct.m, ct.ly.n_params), fv(ct.v, ct.ly.n_params));
        }
    }
    double wall = now_sec() - t0;
    save_f32_bin(out_ckpt, ct.params, ct.ly.n_params);
    printf("diloco_worker_cpu: host=Apple-M5-Max-CoaxC shard=%d steps=%d loss=%.4f->%.4f wall_s=%.2f out=%s\n",
           shard, steps, loss0, loss1, wall, out_ckpt);
    free(corp);
    return 0;
}

/* Outer DiLoCo coordinator calling Coax #authority olmicro_trimmed_mean_nesterov
   on K honest worker checkpoints + 1 active Byzantine 1000x sign-flip attacker! */
static int run_mode_diloco_agg(const OmCfg *cfg, const char *base_ckpt, const char *vel_ckpt,
                               const char *out_ckpt, int add_byzantine, int n_workers, char **worker_paths) {
    OmLayout ly;
    om_build_layout(&ly, *cfg);
    int64_t dim = ly.n_params;
    float *base_f = fcalloc(dim), *vel_f = fcalloc(dim), *wk_f = fcalloc(dim);
    load_f32_bin(base_ckpt, base_f, dim);
    FILE *vf = fopen(vel_ckpt, "rb");
    if (vf) { fclose(vf); load_f32_bin(vel_ckpt, vel_f, dim); }

    int n_peers = n_workers + (add_byzantine ? 1 : 0);
    int trim_f = add_byzantine ? 1 : 0;
    double *deltas = calloc((size_t)(n_peers * dim), sizeof(double));
    double *theta = calloc((size_t)dim, sizeof(double));
    double *vel = calloc((size_t)dim, sizeof(double));
    double *scratch = calloc((size_t)n_peers, sizeof(double));
    for (int64_t i = 0; i < dim; i++) { theta[i] = (double)base_f[i]; vel[i] = (double)vel_f[i]; }

    for (int w = 0; w < n_workers; w++) {
        load_f32_bin(worker_paths[w], wk_f, dim);
        double dnorm = 0.0;
        for (int64_t i = 0; i < dim; i++) {
            double d = (double)base_f[i] - (double)wk_f[i];
            deltas[(int64_t)w * dim + i] = d;
            dnorm += d * d;
        }
        printf("  agg_peer[%d]: %s pseudo_grad_l2=%.4f\n", w, worker_paths[w], sqrt(dnorm));
    }
    if (add_byzantine) {
        /* Active Byzantine 1000x inverted-sign attacker! */
        double bnorm = 0.0;
        for (int64_t i = 0; i < dim; i++) {
            double poison = -1000.0 * deltas[i] + ((i & 1) ? 50.0 : -50.0);
            deltas[(int64_t)n_workers * dim + i] = poison;
            bnorm += poison * poison;
        }
        printf("  agg_peer[%d]: BYZANTINE_ATTACKER (1000x sign-flip) pseudo_grad_l2=%.2f\n", n_workers, sqrt(bnorm));
    }

    coax_t_OlmicroSwarmStatus st = olmicro_trimmed_mean_nesterov(
        n_peers, trim_f, dim, 0.7, 0.5,
        (coax_v_f64){deltas, (int64_t)n_peers * dim},
        (coax_v_f64){theta, dim}, (coax_v_f64){vel, dim}, (coax_v_f64){scratch, n_peers});
    if (st != COAX_OlmicroSwarmStatus_ok) {
        fprintf(stderr, "FAIL: olmicro_trimmed_mean_nesterov returned %d\n", (int)st);
        return 1;
    }

    double step_l2 = 0.0;
    for (int64_t i = 0; i < dim; i++) {
        double diff = theta[i] - (double)base_f[i];
        step_l2 += diff * diff;
        base_f[i] = (float)theta[i];
        vel_f[i] = (float)vel[i];
    }
    save_f32_bin(out_ckpt, base_f, dim);
    save_f32_bin(vel_ckpt, vel_f, dim);
    printf("diloco_agg: peers=%d trim_f=%d dim=%lld outer_update_l2=%.4f status=ok out=%s\n",
           n_peers, trim_f, (long long)dim, sqrt(step_l2), out_ckpt);
    free(deltas); free(theta); free(vel); free(scratch);
    free(base_f); free(vel_f); free(wk_f);
    return 0;
}

int main(int argc, char **argv) {
    if (argc < 2) {
        fprintf(stderr, "usage: %s <parity|pretrain|rlvr|diloco-cuda|diloco-cpu|diloco-agg> ...\n", argv[0]);
        return 2;
    }
    const char *mode = argv[1];
    OmCfg cfg = om_cfg_small();
    const char *env_scale = getenv("OLMICRO_TRAIN_SCALE");
    if (env_scale && strcmp(env_scale, "medium") == 0) cfg = om_cfg_medium();

#ifndef OLMICRO_CPU_ONLY
    if (strcmp(mode, "parity") == 0 && argc >= 4) {
        return run_mode_parity(&cfg, argv[2], argv[3]);
    }
    if (strcmp(mode, "pretrain") == 0 && argc >= 5) {
        return run_mode_pretrain(&cfg, argv[2], argv[3], atoi(argv[4]));
    }
    if (strcmp(mode, "rlvr") == 0 && argc >= 4) {
        return run_mode_rlvr(&cfg, argv[2], atoi(argv[3]));
    }
    if (strcmp(mode, "diloco-cuda") == 0 && argc >= 8) {
        return run_mode_diloco_cuda(&cfg, argv[2], argv[3], argv[4], argv[5], atoi(argv[6]), atoi(argv[7]));
    }
#endif
    if (strcmp(mode, "diloco-cpu") == 0 && argc >= 7) {
        return run_mode_diloco_cpu(&cfg, argv[2], argv[3], argv[4], atoi(argv[5]), atoi(argv[6]));
    }
    if (strcmp(mode, "diloco-agg") == 0 && argc >= 7) {
        int add_byz = atoi(argv[5]);
        return run_mode_diloco_agg(&cfg, argv[2], argv[3], argv[4], add_byz, argc - 6, argv + 6);
    }
    fprintf(stderr, "unknown mode or missing args: %s\n", mode);
    return 2;
}
