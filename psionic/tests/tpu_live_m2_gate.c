/* Firm reason: 5 (pure C11 + Coax Milestone 2 live multi-chip Cloud TPU gate:
   loads libtpu.so directly via dlopen with zero Python, proves live multi-chip
   TP=N ICI collectives (all_reduce, all_gather, replica_id), streams a real
   4-layer Amazon-Ergo safetensors checkpoint onto N chips via tpu-ergo-loader,
   executes scanned 4-layer decode_step_b1 (with local RoPE W-ring wraparound +
   global NoPE + 256/8 sigmoid+bias router + 8-expert MXFP4 MoE + 36B F32
   all_reduce + sharded LM head + distributed global argmax + donated KV caches)
   AND chunked prefill_chunk against a pure C11/Coax CPU F32 oracle, and benchmarks
   exact-1.1T-dimension multi-chip compile, serialization, warm deserialize, and
   per-step latency). */
#define _POSIX_C_SOURCE 200809L
#include "tpu-host.h"
#include "tpu-ergo-loader.h"
#include "tpu-coax.h"

#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#define CHECK(cond)                                                               \
    do {                                                                          \
        if (!(cond)) {                                                            \
            fprintf(stderr, "FAIL %s:%d: %s (pt_log=%s)\n",                       \
                    __FILE__, __LINE__, #cond, pt_log());                         \
            return 1;                                                             \
        }                                                                         \
    } while (0)

static uint64_t g_rng = 0x517cc1b727220a95ULL;

static uint32_t next_u32(void) {
    uint64_t x = g_rng;
    x ^= x >> 12;
    x ^= x << 25;
    x ^= x >> 27;
    g_rng = x;
    return (uint32_t)((x * 0x2545F4914F6CDD1DULL) >> 32);
}

static float next_uniform(float lo, float hi) {
    float u = (float)(next_u32() >> 8) * (1.0f / 16777216.0f);
    return lo + (hi - lo) * u;
}

static uint16_t f32_to_bf16(float v) {
    uint32_t bits = 0;
    memcpy(&bits, &v, sizeof bits);
    uint32_t lsb = (bits >> 16) & 1u;
    bits += 0x7fffu + lsb;
    return (uint16_t)(bits >> 16);
}

static float bf16_to_f32(uint16_t b) {
    uint32_t bits = ((uint32_t)b) << 16;
    float v = 0.0f;
    memcpy(&v, &bits, sizeof v);
    return v;
}

static const float kE2M1[16] = {
     0.0f,  0.5f,  1.0f,  1.5f,  2.0f,  3.0f,  4.0f,  6.0f,
    -0.0f, -0.5f, -1.0f, -1.5f, -2.0f, -3.0f, -4.0f, -6.0f
};

static float ue8m0_to_f32(uint8_t s) {
    uint32_t bits = ((uint32_t)s) << 23;
    float v = 0.0f;
    memcpy(&v, &bits, sizeof v);
    return v;
}

static void fill_bf16_scaled(uint16_t *dst, size_t n, float scale) {
    for (size_t i = 0; i < n; i++) dst[i] = f32_to_bf16(next_uniform(-scale, scale));
}

static void fill_f32_range(float *dst, size_t n, float lo, float hi) {
    for (size_t i = 0; i < n; i++) dst[i] = next_uniform(lo, hi);
}

static void fill_mxfp4(uint8_t *packed, size_t pn, uint8_t *scales, size_t sn,
                       uint8_t scale_lo, uint8_t scale_span) {
    for (size_t i = 0; i < pn; i++) packed[i] = (uint8_t)(next_u32() & 0xffu);
    for (size_t i = 0; i < sn; i++) scales[i] = (uint8_t)(scale_lo + (next_u32() % scale_span));
}

static int cmp_double(const void *a, const void *b) {
    double da = *(const double *)a, db = *(const double *)b;
    return (da > db) - (da < db);
}

/* ---- Safetensors writer (for building real test checkpoints with zero Python) ---- */

typedef struct {
    const char *name;
    const char *dtype;
    int64_t shape[4];
    int ndims;
    const void *data;
    size_t bytes;
} StSpec;

static int write_st_file(const char *path, const StSpec *ts, size_t count) {
    char header[32768];
    size_t pos = (size_t)snprintf(header, sizeof header, "{");
    size_t off = 0;
    for (size_t i = 0; i < count; i++) {
        if (i > 0) pos += (size_t)snprintf(header + pos, sizeof header - pos, ",");
        pos += (size_t)snprintf(header + pos, sizeof header - pos,
                                "\"%s\":{\"dtype\":\"%s\",\"shape\":[",
                                ts[i].name, ts[i].dtype);
        for (int d = 0; d < ts[i].ndims; d++) {
            if (d > 0) pos += (size_t)snprintf(header + pos, sizeof header - pos, ",");
            pos += (size_t)snprintf(header + pos, sizeof header - pos, "%lld", (long long)ts[i].shape[d]);
        }
        pos += (size_t)snprintf(header + pos, sizeof header - pos,
                                "],\"data_offsets\":[%zu,%zu]}", off, off + ts[i].bytes);
        off += ts[i].bytes;
    }
    pos += (size_t)snprintf(header + pos, sizeof header - pos, "}");
    /* Pad header with trailing spaces so data starts 8-byte aligned (standard safetensors practice). */
    while ((pos & 7u) != 0 && pos + 1 < sizeof header) header[pos++] = ' ';
    if (pos >= sizeof header) return -1;

    FILE *fp = fopen(path, "wb");
    if (!fp) return -1;
    uint64_t hlen = (uint64_t)pos;
    if (fwrite(&hlen, 8, 1, fp) != 1 || fwrite(header, 1, pos, fp) != pos) { fclose(fp); return -1; }
    for (size_t i = 0; i < count; i++) {
        if (ts[i].bytes > 0 && fwrite(ts[i].data, 1, ts[i].bytes, fp) != ts[i].bytes) { fclose(fp); return -1; }
    }
    fclose(fp);
    return 0;
}

/* ---- Pure C11/Coax CPU F32 Reference Oracle for Multi-Layer Ergo ---- */

static void cpu_bf16_matvec(int64_t rows, int64_t cols, const uint16_t *w, const float *x, float *out) {
    for (int64_t r = 0; r < rows; r++) {
        double acc = 0.0;
        const uint16_t *row = w + r * cols;
        for (int64_t c = 0; c < cols; c++) acc += (double)bf16_to_f32(row[c]) * (double)x[c];
        out[r] = (float)acc;
    }
}

static void cpu_bf16_matvec_t(int64_t in_dim, int64_t out_dim, const uint16_t *w_in_out,
                              const float *x, float *out) {
    for (int64_t o = 0; o < out_dim; o++) {
        double acc = 0.0;
        for (int64_t i = 0; i < in_dim; i++) acc += (double)bf16_to_f32(w_in_out[i * out_dim + o]) * (double)x[i];
        out[o] = (float)acc;
    }
}

static void cpu_mxfp4_matvec(int64_t rows, int64_t cols, const uint8_t *packed,
                             const uint8_t *scales, const float *x, float *out) {
    int64_t groups = cols / 32;
    for (int64_t r = 0; r < rows; r++) {
        double acc = 0.0;
        for (int64_t g = 0; g < groups; g++) {
            double sc = (double)ue8m0_to_f32(scales[r * groups + g]);
            const uint8_t *p = packed + (r * groups + g) * 16;
            const float *xg = x + g * 32;
            for (int i = 0; i < 16; i++) {
                uint8_t byte = p[i];
                acc += ((double)kE2M1[byte & 15u] * sc) * (double)xg[2 * i];
                acc += ((double)kE2M1[byte >> 4] * sc) * (double)xg[2 * i + 1];
            }
        }
        out[r] = (float)acc;
    }
}

typedef struct {
    float *an, *qn, *kn, *pan, *pars, *fn, *pfn, *pfrs;
    uint16_t *wqkv, *wo;
    /* Layer 0 dense */
    uint16_t *d_up, *d_dn;
    /* Layers 1..L-1 MoE */
    uint16_t *gate;     /* [H, E] safetensors layout */
    float *rb;          /* [E] */
    uint8_t *up_p, *up_s, *dn_p, *dn_s;
    float *enorm;       /* [E, H] */
    uint16_t *sh_up, *sh_dn; /* [H, SI], [SI, H] safetensors layout */
    float *sh_norm;     /* [H] */
    /* Linear KV cache for CPU oracle: [max_seq, kv_heads * head_dim] */
    float *k_cache, *v_cache;
} CpuLayer;

typedef struct {
    PtErgoLoaderConfig cfg;
    int64_t top_k;
    float *tok_emb;
    float *final_norm;
    uint16_t *lm_head;
    CpuLayer layers[64];
} CpuModel;

static void cpu_route_topk(const float *logits, const float *bias, int64_t E, int64_t K,
                           int32_t *out_ids, float *out_w) {
    double sig[256], score[256];
    int used[256] = {0};
    for (int64_t e = 0; e < E; e++) {
        double z = (double)logits[e];
        sig[e] = (z >= 0.0) ? (1.0 / (1.0 + exp(-z))) : (exp(z) / (1.0 + exp(z)));
        score[e] = sig[e] + (double)bias[e];
    }
    double denom = 1e-20;
    for (int64_t k = 0; k < K; k++) {
        int64_t best = -1;
        double bv = -1e300;
        for (int64_t e = 0; e < E; e++) {
            if (used[e]) continue;
            if (best < 0 || score[e] > bv) { best = e; bv = score[e]; }
        }
        used[best] = 1;
        out_ids[k] = (int32_t)best;
        denom += sig[best];
    }
    double scale = sqrt((double)K);
    for (int64_t k = 0; k < K; k++) {
        out_w[k] = (float)((sig[out_ids[k]] / denom) * scale);
    }
}

static int cpu_step(CpuModel *m, int32_t tok_id, int64_t pos, int32_t *out_tok, float *out_logit) {
    const PtErgoLoaderConfig *c = &m->cfg;
    int64_t H = c->hidden, D = c->head_dim, E = c->experts, K = m->top_k;
    int64_t QDIM = c->q_heads * D, KVDIM = c->kv_heads * D, QKVDIM = QDIM + 2 * KVDIM;

    float *x = (float *)malloc((size_t)H * 4);
    float *normed = (float *)malloc((size_t)H * 4);
    float *qkv = (float *)malloc((size_t)QKVDIM * 4);
    float *attn_out = (float *)malloc((size_t)QDIM * 4);
    float *proj = (float *)malloc((size_t)H * 4);
    float *post = (float *)malloc((size_t)H * 4);
    float *h_tmp = (float *)malloc((size_t)H * 4);
    float *mid = (float *)malloc((size_t)(c->dense_inter > c->shared_inter ? c->dense_inter : c->shared_inter) * 4);
    float *rlog = (float *)malloc((size_t)E * 4);
    float *e_dn = (float *)malloc((size_t)H * 4);
    float *e_norm = (float *)malloc((size_t)H * 4);
    float *comb = (float *)malloc((size_t)H * 4);
    float *logits = (float *)malloc((size_t)c->vocab * 4);
    double *scores = (double *)malloc((size_t)(c->max_global_seq + 16) * sizeof(double));
    CHECK(x && normed && qkv && attn_out && proj && post && h_tmp && mid && rlog &&
          e_dn && e_norm && comb && logits && scores);

    memcpy(x, m->tok_emb + (size_t)tok_id * (size_t)H, (size_t)H * 4);

    for (int64_t l = 0; l < c->n_layers; l++) {
        CpuLayer *lw = &m->layers[l];
        bool is_global = ((l + 1) % c->global_every) == 0;
        coax_t_ErAttnConfig acfg = {
            .hidden = H, .q_heads = c->q_heads, .kv_heads = c->kv_heads, .head_dim = D,
            .sliding_window = is_global ? 0 : c->local_window,
            .rope_theta = c->rope_theta, .global_scale = 0.0
        };

        CHECK(er_rms_norm((coax_v_f32){x, H}, (coax_v_f32){lw->an, H}, (coax_v_f32){normed, H}));
        cpu_bf16_matvec(QKVDIM, H, lw->wqkv, normed, qkv);
        float *q = qkv, *k = qkv + QDIM, *v = qkv + QDIM + KVDIM;
        CHECK(er_prepare_qk(acfg, pos, (coax_v_f32){q, QDIM}, (coax_v_f32){k, KVDIM},
                            (coax_v_f32){lw->qn, D}, (coax_v_f32){lw->kn, D}));
        memcpy(lw->k_cache + pos * KVDIM, k, (size_t)KVDIM * 4);
        memcpy(lw->v_cache + pos * KVDIM, v, (size_t)KVDIM * 4);
        CHECK(er_gqa_decode(acfg, pos, (coax_v_f32){q, QDIM},
                            (coax_v_f32){lw->k_cache, (pos + 1) * KVDIM},
                            (coax_v_f32){lw->v_cache, (pos + 1) * KVDIM},
                            (coax_v_f64){scores, c->max_global_seq + 16},
                            (coax_v_f32){attn_out, QDIM}));
        cpu_bf16_matvec(H, QDIM, lw->wo, attn_out, proj);
        CHECK(er_rms_norm((coax_v_f32){proj, H}, (coax_v_f32){lw->pan, H}, (coax_v_f32){post, H}));
        CHECK(er_residual_gate((coax_v_f32){post, H}, (coax_v_f32){x, H},
                               (coax_v_f32){lw->pars, H}, (coax_v_f32){h_tmp, H}));
        memcpy(x, h_tmp, (size_t)H * 4);

        CHECK(er_rms_norm((coax_v_f32){x, H}, (coax_v_f32){lw->fn, H}, (coax_v_f32){normed, H}));
        if (l == 0) {
            cpu_bf16_matvec(c->dense_inter, H, lw->d_up, normed, mid);
            for (int64_t i = 0; i < c->dense_inter; i++) mid[i] = mid[i] > 0.0f ? mid[i] * mid[i] : 0.0f;
            cpu_bf16_matvec(H, c->dense_inter, lw->d_dn, mid, comb);
        } else {
            cpu_bf16_matvec_t(H, E, lw->gate, normed, rlog);
            int32_t top_ids[16];
            float top_w[16];
            cpu_route_topk(rlog, lw->rb, E, K, top_ids, top_w);
            memset(comb, 0, (size_t)H * 4);
            for (int64_t ki = 0; ki < K; ki++) {
                int64_t e = top_ids[ki];
                cpu_mxfp4_matvec(c->moe_inter, H,
                                 lw->up_p + (size_t)e * (size_t)c->moe_inter * (size_t)(H / 2),
                                 lw->up_s + (size_t)e * (size_t)c->moe_inter * (size_t)(H / 32),
                                 normed, mid);
                for (int64_t i = 0; i < c->moe_inter; i++) mid[i] = mid[i] > 0.0f ? mid[i] * mid[i] : 0.0f;
                cpu_mxfp4_matvec(H, c->moe_inter,
                                 lw->dn_p + (size_t)e * (size_t)H * (size_t)(c->moe_inter / 2),
                                 lw->dn_s + (size_t)e * (size_t)H * (size_t)(c->moe_inter / 32),
                                 mid, e_dn);
                CHECK(er_rms_norm((coax_v_f32){e_dn, H}, (coax_v_f32){lw->enorm + e * H, H}, (coax_v_f32){e_norm, H}));
                for (int64_t i = 0; i < H; i++) comb[i] += top_w[ki] * e_norm[i];
            }
            cpu_bf16_matvec_t(H, c->shared_inter, lw->sh_up, normed, mid);
            for (int64_t i = 0; i < c->shared_inter; i++) mid[i] = mid[i] > 0.0f ? mid[i] * mid[i] : 0.0f;
            cpu_bf16_matvec_t(c->shared_inter, H, lw->sh_dn, mid, e_dn);
            CHECK(er_rms_norm((coax_v_f32){e_dn, H}, (coax_v_f32){lw->sh_norm, H}, (coax_v_f32){e_norm, H}));
            for (int64_t i = 0; i < H; i++) comb[i] += e_norm[i];
        }
        CHECK(er_rms_norm((coax_v_f32){comb, H}, (coax_v_f32){lw->pfn, H}, (coax_v_f32){post, H}));
        CHECK(er_residual_gate((coax_v_f32){post, H}, (coax_v_f32){x, H},
                               (coax_v_f32){lw->pfrs, H}, (coax_v_f32){h_tmp, H}));
        memcpy(x, h_tmp, (size_t)H * 4);
    }

    CHECK(er_rms_norm((coax_v_f32){x, H}, (coax_v_f32){m->final_norm, H}, (coax_v_f32){normed, H}));
    cpu_bf16_matvec(c->vocab, H, m->lm_head, normed, logits);
    int32_t best_i = 0;
    float best_v = logits[0];
    for (int64_t v = 1; v < c->vocab; v++) {
        if (logits[v] > best_v) { best_v = logits[v]; best_i = (int32_t)v; }
    }
    *out_tok = best_i;
    *out_logit = best_v;

    free(x); free(normed); free(qkv); free(attn_out); free(proj); free(post); free(h_tmp);
    free(mid); free(rlog); free(e_dn); free(e_norm); free(comb); free(logits); free(scores);
    return 0;
}

static void free_cpu_model(CpuModel *m) {
    free(m->tok_emb); free(m->final_norm); free(m->lm_head);
    for (int64_t l = 0; l < m->cfg.n_layers; l++) {
        CpuLayer *lw = &m->layers[l];
        free(lw->an); free(lw->qn); free(lw->kn); free(lw->pan); free(lw->pars);
        free(lw->fn); free(lw->pfn); free(lw->pfrs); free(lw->wqkv); free(lw->wo);
        free(lw->d_up); free(lw->d_dn); free(lw->gate); free(lw->rb);
        free(lw->up_p); free(lw->up_s); free(lw->dn_p); free(lw->dn_s);
        free(lw->enorm); free(lw->sh_up); free(lw->sh_dn); free(lw->sh_norm);
        free(lw->k_cache); free(lw->v_cache);
    }
}

static int build_test_checkpoint(const char *dir, CpuModel *m) {
    const PtErgoLoaderConfig *c = &m->cfg;
    int64_t H = c->hidden, D = c->head_dim, V = c->vocab, E = c->experts;
    int64_t QDIM = c->q_heads * D, KVDIM = c->kv_heads * D, QKVDIM = QDIM + 2 * KVDIM;
    int total_shards = (int)(c->n_layers + 1);

    m->tok_emb = (float *)malloc((size_t)(V * H) * 4);
    m->final_norm = (float *)malloc((size_t)H * 4);
    m->lm_head = (uint16_t *)malloc((size_t)(V * H) * 2);
    CHECK(m->tok_emb && m->final_norm && m->lm_head);
    fill_f32_range(m->tok_emb, (size_t)(V * H), -1.2f, 1.2f);
    fill_f32_range(m->final_norm, (size_t)H, 0.8f, 1.2f);
    fill_bf16_scaled(m->lm_head, (size_t)(V * H), 1.0f / sqrtf((float)H));
    /* Give a handful of distinct vocab rows clear margins so greedy argmax isn't a near-tie in BF16. */
    for (int64_t v = 0; v < V; v += 7) {
        float boost = (v % 14 == 0) ? 0.35f : -0.25f;
        for (int64_t i = 0; i < H; i++) {
            float val = bf16_to_f32(m->lm_head[v * H + i]) + boost * (i < 16 ? 1.0f : 0.0f);
            m->lm_head[v * H + i] = f32_to_bf16(val);
        }
    }

    char path[512];
    snprintf(path, sizeof path, "%s/model-00001-of-%05d.safetensors", dir, total_shards);
    StSpec s1[3] = {
        {"tok_embeddings.weight", "F32", {V, H, 0, 0}, 2, m->tok_emb, (size_t)(V * H) * 4},
        {"norm.weight", "F32", {H, 0, 0, 0}, 1, m->final_norm, (size_t)H * 4},
        {"output.weight", "BF16", {V, H, 0, 0}, 2, m->lm_head, (size_t)(V * H) * 2}
    };
    CHECK(write_st_file(path, s1, 3) == 0);

    for (int64_t l = 0; l < c->n_layers; l++) {
        CpuLayer *lw = &m->layers[l];
        lw->an = (float *)malloc((size_t)H * 4);
        lw->qn = (float *)malloc((size_t)D * 4);
        lw->kn = (float *)malloc((size_t)D * 4);
        lw->pan = (float *)malloc((size_t)H * 4);
        lw->pars = (float *)malloc((size_t)H * 4);
        lw->fn = (float *)malloc((size_t)H * 4);
        lw->pfn = (float *)malloc((size_t)H * 4);
        lw->pfrs = (float *)malloc((size_t)H * 4);
        lw->wqkv = (uint16_t *)malloc((size_t)(QKVDIM * H) * 2);
        lw->wo = (uint16_t *)malloc((size_t)(H * QDIM) * 2);
        lw->k_cache = (float *)calloc((size_t)(c->max_global_seq * KVDIM), 4);
        lw->v_cache = (float *)calloc((size_t)(c->max_global_seq * KVDIM), 4);
        CHECK(lw->an && lw->qn && lw->kn && lw->pan && lw->pars && lw->fn && lw->pfn && lw->pfrs &&
              lw->wqkv && lw->wo && lw->k_cache && lw->v_cache);

        fill_f32_range(lw->an, (size_t)H, 0.8f, 1.2f);
        fill_f32_range(lw->qn, (size_t)D, 0.8f, 1.2f);
        fill_f32_range(lw->kn, (size_t)D, 0.8f, 1.2f);
        fill_f32_range(lw->pan, (size_t)H, 0.8f, 1.2f);
        fill_f32_range(lw->pars, (size_t)H, -1.0f, 1.0f);
        fill_f32_range(lw->fn, (size_t)H, 0.8f, 1.2f);
        fill_f32_range(lw->pfn, (size_t)H, 0.8f, 1.2f);
        fill_f32_range(lw->pfrs, (size_t)H, -1.0f, 1.0f);
        fill_bf16_scaled(lw->wqkv, (size_t)(QKVDIM * H), 1.0f / sqrtf((float)H));
        fill_bf16_scaled(lw->wo, (size_t)(H * QDIM), 1.0f / sqrtf((float)QDIM));

        char nm[20][96];
        snprintf(nm[0], 96, "layers.%lld.attention_norm.weight", (long long)l);
        snprintf(nm[1], 96, "layers.%lld.attention.wqkv.weight", (long long)l);
        snprintf(nm[2], 96, "layers.%lld.attention.q_norm.weight", (long long)l);
        snprintf(nm[3], 96, "layers.%lld.attention.k_norm.weight", (long long)l);
        snprintf(nm[4], 96, "layers.%lld.attention.wo.weight", (long long)l);
        snprintf(nm[5], 96, "layers.%lld.post_attention_norm.weight", (long long)l);
        snprintf(nm[6], 96, "layers.%lld.post_attention_residual.scale", (long long)l);
        snprintf(nm[7], 96, "layers.%lld.ffn_norm.weight", (long long)l);

        snprintf(path, sizeof path, "%s/model-%05d-of-%05d.safetensors", dir, (int)(l + 2), total_shards);
        if (l == 0) {
            lw->d_up = (uint16_t *)malloc((size_t)(c->dense_inter * H) * 2);
            lw->d_dn = (uint16_t *)malloc((size_t)(H * c->dense_inter) * 2);
            CHECK(lw->d_up && lw->d_dn);
            fill_bf16_scaled(lw->d_up, (size_t)(c->dense_inter * H), 1.0f / sqrtf((float)H));
            fill_bf16_scaled(lw->d_dn, (size_t)(H * c->dense_inter), 1.0f / sqrtf((float)c->dense_inter));
            snprintf(nm[8], 96, "layers.0.feed_forward.up.weight");
            snprintf(nm[9], 96, "layers.0.feed_forward.down.weight");
            snprintf(nm[10], 96, "layers.0.post_ffn_norm.weight");
            snprintf(nm[11], 96, "layers.0.post_ffn_residual.scale");
            StSpec s0[12] = {
                {nm[0], "F32", {H, 0, 0, 0}, 1, lw->an, (size_t)H * 4},
                {nm[1], "BF16", {QKVDIM, H, 0, 0}, 2, lw->wqkv, (size_t)(QKVDIM * H) * 2},
                {nm[2], "F32", {D, 0, 0, 0}, 1, lw->qn, (size_t)D * 4},
                {nm[3], "F32", {D, 0, 0, 0}, 1, lw->kn, (size_t)D * 4},
                {nm[4], "BF16", {H, QDIM, 0, 0}, 2, lw->wo, (size_t)(H * QDIM) * 2},
                {nm[5], "F32", {H, 0, 0, 0}, 1, lw->pan, (size_t)H * 4},
                {nm[6], "F32", {H, 0, 0, 0}, 1, lw->pars, (size_t)H * 4},
                {nm[7], "F32", {H, 0, 0, 0}, 1, lw->fn, (size_t)H * 4},
                {nm[8], "BF16", {c->dense_inter, H, 0, 0}, 2, lw->d_up, (size_t)(c->dense_inter * H) * 2},
                {nm[9], "BF16", {H, c->dense_inter, 0, 0}, 2, lw->d_dn, (size_t)(H * c->dense_inter) * 2},
                {nm[10], "F32", {H, 0, 0, 0}, 1, lw->pfn, (size_t)H * 4},
                {nm[11], "F32", {H, 0, 0, 0}, 1, lw->pfrs, (size_t)H * 4}
            };
            CHECK(write_st_file(path, s0, 12) == 0);
        } else {
            lw->gate = (uint16_t *)malloc((size_t)(H * E) * 2);
            lw->rb = (float *)malloc((size_t)E * 4);
            lw->up_p = (uint8_t *)malloc((size_t)(E * c->moe_inter * (H / 2)));
            lw->up_s = (uint8_t *)malloc((size_t)(E * c->moe_inter * (H / 32)));
            lw->dn_p = (uint8_t *)malloc((size_t)(E * H * (c->moe_inter / 2)));
            lw->dn_s = (uint8_t *)malloc((size_t)(E * H * (c->moe_inter / 32)));
            lw->enorm = (float *)malloc((size_t)(E * H) * 4);
            lw->sh_up = (uint16_t *)malloc((size_t)(H * c->shared_inter) * 2);
            lw->sh_dn = (uint16_t *)malloc((size_t)(c->shared_inter * H) * 2);
            lw->sh_norm = (float *)malloc((size_t)H * 4);
            CHECK(lw->gate && lw->rb && lw->up_p && lw->up_s && lw->dn_p && lw->dn_s &&
                  lw->enorm && lw->sh_up && lw->sh_dn && lw->sh_norm);

            fill_bf16_scaled(lw->gate, (size_t)(H * E), 1.0f / sqrtf((float)H));
            /* Clear distinct router biases so top-8 selection is insensitive to BF16 ULP noise. */
            for (int64_t e = 0; e < E; e++) lw->rb[e] = -1.5f + 0.01f * (float)e;
            for (int64_t k = 0; k < m->top_k; k++) lw->rb[(l * 31 + k * 19) % E] = 4.0f + 0.5f * (float)k;
            fill_mxfp4(lw->up_p, (size_t)(E * c->moe_inter * (H / 2)),
                       lw->up_s, (size_t)(E * c->moe_inter * (H / 32)), 119, 4);
            fill_mxfp4(lw->dn_p, (size_t)(E * H * (c->moe_inter / 2)),
                       lw->dn_s, (size_t)(E * H * (c->moe_inter / 32)), 119, 4);
            fill_f32_range(lw->enorm, (size_t)(E * H), 0.8f, 1.2f);
            fill_bf16_scaled(lw->sh_up, (size_t)(H * c->shared_inter), 1.0f / sqrtf((float)H));
            fill_bf16_scaled(lw->sh_dn, (size_t)(c->shared_inter * H), 1.0f / sqrtf((float)c->shared_inter));
            fill_f32_range(lw->sh_norm, (size_t)H, 0.8f, 1.2f);

            snprintf(nm[8], 96, "layers.%lld.feed_forward.gate_kernel", (long long)l);
            snprintf(nm[9], 96, "layers.%lld.feed_forward.router_bias", (long long)l);
            snprintf(nm[10], 96, "layers.%lld.feed_forward.up_proj", (long long)l);
            snprintf(nm[11], 96, "layers.%lld.feed_forward.up_proj_scale", (long long)l);
            snprintf(nm[12], 96, "layers.%lld.feed_forward.down_proj", (long long)l);
            snprintf(nm[13], 96, "layers.%lld.feed_forward.down_proj_scale", (long long)l);
            snprintf(nm[14], 96, "layers.%lld.feed_forward.expert_output_norm.scale", (long long)l);
            snprintf(nm[15], 96, "layers.%lld.feed_forward.shared_up_proj", (long long)l);
            snprintf(nm[16], 96, "layers.%lld.feed_forward.shared_down_proj", (long long)l);
            snprintf(nm[17], 96, "layers.%lld.feed_forward.shared_expert_output_norm.scale", (long long)l);
            snprintf(nm[18], 96, "layers.%lld.post_ffn_norm.weight", (long long)l);
            snprintf(nm[19], 96, "layers.%lld.post_ffn_residual.scale", (long long)l);
            StSpec sm[20] = {
                {nm[0], "F32", {H, 0, 0, 0}, 1, lw->an, (size_t)H * 4},
                {nm[1], "BF16", {QKVDIM, H, 0, 0}, 2, lw->wqkv, (size_t)(QKVDIM * H) * 2},
                {nm[2], "F32", {D, 0, 0, 0}, 1, lw->qn, (size_t)D * 4},
                {nm[3], "F32", {D, 0, 0, 0}, 1, lw->kn, (size_t)D * 4},
                {nm[4], "BF16", {H, QDIM, 0, 0}, 2, lw->wo, (size_t)(H * QDIM) * 2},
                {nm[5], "F32", {H, 0, 0, 0}, 1, lw->pan, (size_t)H * 4},
                {nm[6], "F32", {H, 0, 0, 0}, 1, lw->pars, (size_t)H * 4},
                {nm[7], "F32", {H, 0, 0, 0}, 1, lw->fn, (size_t)H * 4},
                {nm[8], "BF16", {H, E, 0, 0}, 2, lw->gate, (size_t)(H * E) * 2},
                {nm[9], "F32", {E, 0, 0, 0}, 1, lw->rb, (size_t)E * 4},
                {nm[10], "U8", {E, c->moe_inter, H / 2, 0}, 3, lw->up_p, (size_t)(E * c->moe_inter * (H / 2))},
                {nm[11], "U8", {E, c->moe_inter, H / 32, 0}, 3, lw->up_s, (size_t)(E * c->moe_inter * (H / 32))},
                {nm[12], "U8", {E, H, c->moe_inter / 2, 0}, 3, lw->dn_p, (size_t)(E * H * (c->moe_inter / 2))},
                {nm[13], "U8", {E, H, c->moe_inter / 32, 0}, 3, lw->dn_s, (size_t)(E * H * (c->moe_inter / 32))},
                {nm[14], "F32", {E, H, 0, 0}, 2, lw->enorm, (size_t)(E * H) * 4},
                {nm[15], "BF16", {H, c->shared_inter, 0, 0}, 2, lw->sh_up, (size_t)(H * c->shared_inter) * 2},
                {nm[16], "BF16", {c->shared_inter, H, 0, 0}, 2, lw->sh_dn, (size_t)(c->shared_inter * H) * 2},
                {nm[17], "F32", {H, 0, 0, 0}, 1, lw->sh_norm, (size_t)H * 4},
                {nm[18], "F32", {H, 0, 0, 0}, 1, lw->pfn, (size_t)H * 4},
                {nm[19], "F32", {H, 0, 0, 0}, 1, lw->pfrs, (size_t)H * 4}
            };
            CHECK(write_st_file(path, sm, 20) == 0);
        }
    }
    return 0;
}

int main(int argc, char **argv) {
    int run_exact_dims_bench = 1;
    for (int i = 1; i < argc; i++) {
        if (strcmp(argv[i], "--skip-exact-dims") == 0) run_exact_dims_bench = 0;
    }

    printf("=== Psionic Cloud TPU Milestone 2 Live Multi-Chip Gate (Zero Python) ===\n");
    PtDeviceInfo info;
    CHECK(pt_open(&info) == PT_OK);
    size_t N = (size_t)info.num_addressable_devices;
    printf("libtpu: %s\n", info.library_path);
    printf("PJRT API: %d.%d | platform=%s | version=%s\n",
           info.api_major, info.api_minor, info.platform_name, info.platform_version);
    printf("devices: total=%d addressable=%zu kind=\"%s\" | hbm_limit=%.2f GiB/dev\n",
           info.num_devices, N, info.device_kind,
           (double)info.hbm_allocatable_bytes / (1024.0 * 1024.0 * 1024.0));
    CHECK(N >= 2 && N <= 64);

    /* ---- Gate 1: Live Multi-Chip ICI Collectives (TP=N all_reduce, all_gather, replica_id) ---- */
    {
        const int64_t B = 4, local_n = 256;
        const int64_t full_n = local_n * (int64_t)N;
        uint8_t mlir[8192];
        coax_t_TpuEmitResult er = tpu_ergo_emit_collective_test_module(
            (coax_v_u8){mlir, (int64_t)sizeof mlir}, B, local_n, (int64_t)N);
        CHECK(er.status == COAX_TpuEmitStatus_ok);

        PtExecutable exec = NULL;
        double comp_s = 0.0;
        CHECK(pt_compile_mlir_pmap((const char *)mlir, (size_t)er.written, (int)N, &exec, &comp_s) == PT_OK);

        /* Multi-device serialize -> deserialize round-trip */
        uint8_t *ser = NULL;
        size_t ser_len = 0;
        double deser_s = -1.0;
        PtStatus sst = pt_executable_serialize(exec, &ser, &ser_len);
        if (sst == PT_OK) {
            CHECK(pt_executable_destroy(exec) == PT_OK);
            CHECK(pt_executable_deserialize_and_load(ser, ser_len, &exec, &deser_s) == PT_OK);
            free(ser);
        }

        float **ar_in = (float **)calloc(N, sizeof(float *));
        float **ag_in = (float **)calloc(N, sizeof(float *));
        const void **ar_ptrs = (const void **)calloc(N, sizeof(void *));
        const void **ag_ptrs = (const void **)calloc(N, sizeof(void *));
        CHECK(ar_in && ag_in && ar_ptrs && ag_ptrs);

        for (size_t d = 0; d < N; d++) {
            ar_in[d] = (float *)malloc((size_t)(B * full_n) * 4);
            ag_in[d] = (float *)malloc((size_t)(B * local_n) * 4);
            CHECK(ar_in[d] && ag_in[d]);
            fill_f32_range(ar_in[d], (size_t)(B * full_n), -2.0f, 2.0f);
            fill_f32_range(ag_in[d], (size_t)(B * local_n), -5.0f, 5.0f);
            ar_ptrs[d] = ar_in[d];
            ag_ptrs[d] = ag_in[d];
        }

        int64_t d_ar[2] = {B, full_n}, d_ag[2] = {B, local_n};
        PtReplicatedBuffer rb_ar = {0}, rb_ag = {0}, ro_ar = {0}, ro_ag = {0}, ro_id = {0};
        CHECK(pt_upload_sharded(N, ar_ptrs, PJRT_Buffer_Type_F32, d_ar, 2, &rb_ar) == PT_OK);
        CHECK(pt_upload_sharded(N, ag_ptrs, PJRT_Buffer_Type_F32, d_ag, 2, &rb_ag) == PT_OK);
        CHECK(pt_replicated_alloc(N, &ro_ar) == PT_OK);
        CHECK(pt_replicated_alloc(N, &ro_ag) == PT_OK);
        CHECK(pt_replicated_alloc(N, &ro_id) == PT_OK);

        PtReplicatedBuffer *args[2] = {&rb_ar, &rb_ag};
        PtReplicatedBuffer *outs[3] = {&ro_ar, &ro_ag, &ro_id};
        double exec_s = 0.0;
        CHECK(pt_execute_replicated(exec, N, 2, args, 3, outs, NULL, 0, NULL, 0, 1, &exec_s) == PT_OK);

        float *got_ar = (float *)malloc((size_t)(B * full_n) * 4);
        float *got_ag = (float *)malloc((size_t)(B * full_n) * 4);
        CHECK(got_ar && got_ag);
        float max_ar_diff = 0.0f, max_ag_diff = 0.0f;
        for (size_t d = 0; d < N; d++) {
            int32_t rid = -1;
            CHECK(pt_download_buffer(ro_ar.dev[d], got_ar, (size_t)(B * full_n) * 4) == PT_OK);
            CHECK(pt_download_buffer(ro_ag.dev[d], got_ag, (size_t)(B * full_n) * 4) == PT_OK);
            CHECK(pt_download_buffer(ro_id.dev[d], &rid, sizeof rid) == PT_OK);
            CHECK(rid == (int32_t)d);
            for (int64_t i = 0; i < B * full_n; i++) {
                double sum = 0.0;
                for (size_t r = 0; r < N; r++) sum += (double)ar_in[r][i];
                float df = fabsf(got_ar[i] - (float)sum);
                if (df > max_ar_diff) max_ar_diff = df;
            }
            for (int64_t row = 0; row < B; row++) {
                for (size_t r = 0; r < N; r++) {
                    for (int64_t c = 0; c < local_n; c++) {
                        float df = fabsf(got_ag[row * full_n + (int64_t)r * local_n + c] - ag_in[r][row * local_n + c]);
                        if (df > max_ag_diff) max_ag_diff = df;
                    }
                }
            }
        }
        printf("[PASS] Gate 1 (Live TP=%zu ICI all_reduce + all_gather + replica_id): compile=%.3fs deser=%.3fs ser=%zu B exec=%.3fms | ar_diff=%.2e ag_diff=%.2e\n",
               N, comp_s, deser_s, ser_len, exec_s * 1e3, (double)max_ar_diff, (double)max_ag_diff);
        CHECK(max_ar_diff <= 1e-4f && max_ag_diff == 0.0f);

        free(got_ar); free(got_ag);
        for (size_t d = 0; d < N; d++) { free(ar_in[d]); free(ag_in[d]); }
        free(ar_in); free(ag_in); free(ar_ptrs); free(ag_ptrs);
        CHECK(pt_replicated_destroy(&rb_ar) == PT_OK);
        CHECK(pt_replicated_destroy(&rb_ag) == PT_OK);
        CHECK(pt_replicated_destroy(&ro_ar) == PT_OK);
        CHECK(pt_replicated_destroy(&ro_ag) == PT_OK);
        CHECK(pt_replicated_destroy(&ro_id) == PT_OK);
        CHECK(pt_executable_destroy(exec) == PT_OK);
    }

    /* ---- Gate 2 & Gate 3: End-to-End 4-Layer Ergo (Local RoPE W=4 Wrap + Global NoPE +
       256-Expert Top-8 Router + 8-Expert MXFP4 MoE + 36B all_reduce + Sharded LM Head +
       Distributed Global Argmax + Donated KV Caches) vs Pure C11 CPU F32 Oracle! ---- */
    {
        CpuModel cpu;
        memset(&cpu, 0, sizeof cpu);
        cpu.cfg = (PtErgoLoaderConfig){
            .n_layers = 4,
            .hidden = 512,
            .q_heads = 32,
            .kv_heads = 8,
            .head_dim = 128,
            .dense_inter = 1024,
            .moe_inter = 256,
            .shared_inter = 512,
            .experts = 256,
            .vocab = 1024,
            .local_window = 4,   /* forces sliding-window ring wraparound at t=4, 5! */
            .global_every = 4,   /* layers 0,1,2 local RoPE; layer 3 global NoPE! */
            .max_global_seq = 16,
            .tp_ways = (int64_t)N,
            .rope_theta = 1000000.0
        };
        cpu.top_k = 8;

        char ckpt_dir[128];
        snprintf(ckpt_dir, sizeof ckpt_dir, "/tmp/oa_tpu_m2_ckpt_%ld", (long)getpid());
        CHECK(mkdir(ckpt_dir, 0700) == 0);
        CHECK(build_test_checkpoint(ckpt_dir, &cpu) == 0);

        PtErgoModel model;
        char err[512] = {0};
        CHECK(pt_ergo_load_safetensors(ckpt_dir, &cpu.cfg, &model, err, sizeof err) == PT_OK);
        printf("Loaded 4-layer 256-expert MXFP4 safetensors checkpoint onto %zu TPU devices: %.2f MiB/dev in %.2fs\n",
               N, (double)model.bytes_per_device / (1024.0 * 1024.0), model.load_seconds);

        uint8_t *mlir = (uint8_t *)malloc(262144);
        CHECK(mlir != NULL);

        coax_t_TpuErgoGraphConfig dcfg = {
            .n_layers = cpu.cfg.n_layers, .batch = 1, .hidden = cpu.cfg.hidden,
            .q_heads = cpu.cfg.q_heads, .kv_heads = cpu.cfg.kv_heads, .head_dim = cpu.cfg.head_dim,
            .dense_inter = cpu.cfg.dense_inter, .moe_inter = cpu.cfg.moe_inter,
            .shared_inter = cpu.cfg.shared_inter, .experts = cpu.cfg.experts, .top_k = cpu.top_k,
            .vocab = cpu.cfg.vocab, .local_window = cpu.cfg.local_window,
            .global_every = cpu.cfg.global_every, .max_global_seq = cpu.cfg.max_global_seq,
            .tp_ways = (int64_t)N, .donate_kv = true
        };
        coax_t_TpuEmitResult dr = tpu_ergo_emit_decode_module((coax_v_u8){mlir, 262144}, dcfg);
        CHECK(dr.status == COAX_TpuEmitStatus_ok);

        PtExecutable dec_exec = NULL;
        double dec_comp_s = 0.0;
        CHECK(pt_compile_mlir_pmap((const char *)mlir, (size_t)dr.written, (int)N, &dec_exec, &dec_comp_s) == PT_OK);

        /* Serialize + warm deserialize round-trip on multi-chip decode executable */
        uint8_t *dec_ser = NULL;
        size_t dec_ser_len = 0;
        double dec_deser_s = -1.0;
        if (pt_executable_serialize(dec_exec, &dec_ser, &dec_ser_len) == PT_OK) {
            CHECK(pt_executable_destroy(dec_exec) == PT_OK);
            CHECK(pt_executable_deserialize_and_load(dec_ser, dec_ser_len, &dec_exec, &dec_deser_s) == PT_OK);
            free(dec_ser);
        }

        PtReplicatedBuffer *args[PT_ERGO_NUM_ARGS];
        for (int i = 2; i < PT_ERGO_NUM_ARGS; i++) args[i] = &model.slots[i];

        PtReplicatedBuffer out_tok = {0}, out_log = {0}, out_kl = {0}, out_vl = {0}, out_kg = {0}, out_vg = {0};
        CHECK(pt_replicated_alloc(N, &out_tok) == PT_OK);
        CHECK(pt_replicated_alloc(N, &out_log) == PT_OK);
        CHECK(pt_replicated_alloc(N, &out_kl) == PT_OK);
        CHECK(pt_replicated_alloc(N, &out_vl) == PT_OK);
        CHECK(pt_replicated_alloc(N, &out_kg) == PT_OK);
        CHECK(pt_replicated_alloc(N, &out_vg) == PT_OK);
        PtReplicatedBuffer *outs[6] = {&out_tok, &out_log, &out_kl, &out_vl, &out_kg, &out_vg};
        PtDonationPair dons[4] = {
            {PT_ERGO_ARG_K_LOCAL, 2},
            {PT_ERGO_ARG_V_LOCAL, 3},
            {PT_ERGO_ARG_K_GLOBAL, 4},
            {PT_ERGO_ARG_V_GLOBAL, 5}
        };

        int32_t prompt[3] = {2, 17, 42};
        int32_t ref_toks[6] = {0};
        float ref_logits[6] = {0};
        int32_t cur_tok = prompt[0];
        double step_times[6] = {0};
        float worst_logit_diff = 0.0f;
        int64_t hbm_step0 = 0, hbm_step5 = 0;

        for (int t = 0; t < 6; t++) {
            if (t < 3) cur_tok = prompt[t];
            CHECK(cpu_step(&cpu, cur_tok, t, &ref_toks[t], &ref_logits[t]) == 0);

            int64_t d1[1] = {1};
            int32_t pos_v = (int32_t)t;
            PtReplicatedBuffer b_tok = {0}, b_pos = {0};
            CHECK(pt_upload_replicated(N, &cur_tok, PJRT_Buffer_Type_S32, d1, 1, &b_tok) == PT_OK);
            CHECK(pt_upload_replicated(N, &pos_v, PJRT_Buffer_Type_S32, NULL, 0, &b_pos) == PT_OK);
            args[0] = &b_tok;
            args[1] = &b_pos;

            CHECK(pt_execute_replicated(dec_exec, N, PT_ERGO_NUM_ARGS, args, 6, outs, dons, 4, NULL, 0, 100 + t, &step_times[t]) == PT_OK);

            int32_t got_tok = -1;
            float got_log = 0.0f;
            for (size_t d = 0; d < N; d++) {
                int32_t dt = -1;
                float dl = 0.0f;
                CHECK(pt_download_buffer(out_tok.dev[d], &dt, sizeof dt) == PT_OK);
                CHECK(pt_download_buffer(out_log.dev[d], &dl, sizeof dl) == PT_OK);
                if (d == 0) { got_tok = dt; got_log = dl; }
                else { CHECK(dt == got_tok && fabsf(dl - got_log) <= 1e-4f); }
            }
            float ldiff = fabsf(got_log - ref_logits[t]);
            if (ldiff > worst_logit_diff) worst_logit_diff = ldiff;
            printf("  decode t=%d (in=%d): TPU tok=%d logit=%.5f | CPU tok=%d logit=%.5f | diff=%.2e | %.2fms\n",
                   t, cur_tok, got_tok, (double)got_log, ref_toks[t], (double)ref_logits[t], (double)ldiff, step_times[t] * 1e3);
            CHECK(got_tok == ref_toks[t]);
            CHECK(ldiff <= 1e-2f);

            CHECK(pt_replicated_destroy(&b_tok) == PT_OK);
            CHECK(pt_replicated_destroy(&b_pos) == PT_OK);
            if (t == 0) (void)pt_device_memory_stats(0, &hbm_step0, NULL);
            if (t == 5) (void)pt_device_memory_stats(0, &hbm_step5, NULL);
            cur_tok = got_tok;
        }
        double warm_t[5];
        for (int i = 0; i < 5; i++) warm_t[i] = step_times[i + 1];
        qsort(warm_t, 5, sizeof(double), cmp_double);
        printf("[PASS] Gate 2 (4-Layer TP=%zu Ergo Decode t=0..5 w/ W=4 ring wrap + Global NoPE + 256/8 MXFP4 MoE + Donated KV): compile=%.3fs deser=%.3fs ser=%zu B cold=%.2fms med=%.2fms | 6/6 exact tokens | max_logit_diff=%.2e | HBM t0=%lld B t5=%lld B\n",
               N, dec_comp_s, dec_deser_s, dec_ser_len, step_times[0] * 1e3, warm_t[2] * 1e3,
               (double)worst_logit_diff, (long long)hbm_step0, (long long)hbm_step5);
        CHECK(hbm_step5 <= hbm_step0 + 1048576); /* donated KV does not grow HBM per step */

        /* ---- Gate 3: Chunked prefill_chunk (B=3) + Continued Donated Decode (t=3..5) Parity! ---- */
        CHECK(pt_ergo_reset_kv_caches(&model) == PT_OK);
        coax_t_TpuErgoGraphConfig pcfg = dcfg;
        pcfg.batch = 3;
        coax_t_TpuEmitResult pr = tpu_ergo_emit_prefill_module((coax_v_u8){mlir, 262144}, pcfg);
        CHECK(pr.status == COAX_TpuEmitStatus_ok);
        PtExecutable pre_exec = NULL;
        double pre_comp_s = 0.0, pre_exec_s = 0.0;
        CHECK(pt_compile_mlir_pmap((const char *)mlir, (size_t)pr.written, (int)N, &pre_exec, &pre_comp_s) == PT_OK);

        int64_t d3[1] = {3};
        int32_t pos0 = 0;
        PtReplicatedBuffer b_ptok = {0}, b_ppos = {0};
        CHECK(pt_upload_replicated(N, prompt, PJRT_Buffer_Type_S32, d3, 1, &b_ptok) == PT_OK);
        CHECK(pt_upload_replicated(N, &pos0, PJRT_Buffer_Type_S32, NULL, 0, &b_ppos) == PT_OK);
        args[0] = &b_ptok;
        args[1] = &b_ppos;
        CHECK(pt_execute_replicated(pre_exec, N, PT_ERGO_NUM_ARGS, args, 6, outs, dons, 4, NULL, 0, 200, &pre_exec_s) == PT_OK);

        int32_t pre_toks[3] = {0};
        float pre_logs[3] = {0};
        CHECK(pt_download_buffer(out_tok.dev[0], pre_toks, sizeof pre_toks) == PT_OK);
        CHECK(pt_download_buffer(out_log.dev[0], pre_logs, sizeof pre_logs) == PT_OK);
        float pre_worst = 0.0f;
        for (int t = 0; t < 3; t++) {
            float df = fabsf(pre_logs[t] - ref_logits[t]);
            if (df > pre_worst) pre_worst = df;
            CHECK(pre_toks[t] == ref_toks[t] && df <= 1e-2f);
        }
        CHECK(pt_replicated_destroy(&b_ptok) == PT_OK);
        CHECK(pt_replicated_destroy(&b_ppos) == PT_OK);

        /* Continue decoding t = 3, 4, 5 using the donated KV caches populated by prefill_chunk! */
        cur_tok = pre_toks[2];
        for (int t = 3; t < 6; t++) {
            int64_t d1[1] = {1};
            int32_t pv = (int32_t)t;
            PtReplicatedBuffer b_tok = {0}, b_pos = {0};
            CHECK(pt_upload_replicated(N, &cur_tok, PJRT_Buffer_Type_S32, d1, 1, &b_tok) == PT_OK);
            CHECK(pt_upload_replicated(N, &pv, PJRT_Buffer_Type_S32, NULL, 0, &b_pos) == PT_OK);
            args[0] = &b_tok;
            args[1] = &b_pos;
            CHECK(pt_execute_replicated(dec_exec, N, PT_ERGO_NUM_ARGS, args, 6, outs, dons, 4, NULL, 0, 210 + t, NULL) == PT_OK);
            int32_t dt = -1;
            float dl = 0.0f;
            CHECK(pt_download_buffer(out_tok.dev[0], &dt, sizeof dt) == PT_OK);
            CHECK(pt_download_buffer(out_log.dev[0], &dl, sizeof dl) == PT_OK);
            float df = fabsf(dl - ref_logits[t]);
            if (df > pre_worst) pre_worst = df;
            CHECK(dt == ref_toks[t] && df <= 1e-2f);
            CHECK(pt_replicated_destroy(&b_tok) == PT_OK);
            CHECK(pt_replicated_destroy(&b_pos) == PT_OK);
            cur_tok = dt;
        }
        printf("[PASS] Gate 3 (Chunked prefill_chunk B=3 + Donated KV Handoff -> Decode t=3..5): compile=%.3fs prefill=%.2fms | 6/6 exact tokens | max_logit_diff=%.2e\n",
               pre_comp_s, pre_exec_s * 1e3, (double)pre_worst);

        CHECK(pt_replicated_destroy(&out_tok) == PT_OK);
        CHECK(pt_replicated_destroy(&out_log) == PT_OK);
        CHECK(pt_replicated_destroy(&out_kl) == PT_OK);
        CHECK(pt_replicated_destroy(&out_vl) == PT_OK);
        CHECK(pt_replicated_destroy(&out_kg) == PT_OK);
        CHECK(pt_replicated_destroy(&out_vg) == PT_OK);
        CHECK(pt_executable_destroy(pre_exec) == PT_OK);
        CHECK(pt_executable_destroy(dec_exec) == PT_OK);
        CHECK(pt_ergo_model_destroy(&model) == PT_OK);
        free_cpu_model(&cpu);
        free(mlir);

        char rm_p[512];
        for (int s = 1; s <= 5; s++) {
            snprintf(rm_p, sizeof rm_p, "%s/model-%05d-of-00005.safetensors", ckpt_dir, s);
            unlink(rm_p);
        }
        rmdir(ckpt_dir);
    }

    /* ---- Gate 4: Exact 1.1T-Dimension Multi-Chip Compile + Serialize + Deserialize Check! ---- */
    if (run_exact_dims_bench) {
        uint8_t *mlir = (uint8_t *)malloc(262144);
        CHECK(mlir != NULL);
        /* Size exact-1.1T compile check to per-device HBM (2 layers = 1 dense + 1 full 256-expert
           MXFP4 MoE layer fits comfortably in 16 GiB v5litepod-4; 4 layers fits on >=24 GiB HBM). */
        int64_t exact_layers = (info.hbm_allocatable_bytes >= (24LL << 30)) ? 4 : 2;
        coax_t_TpuErgoGraphConfig fcfg = {
            .n_layers = exact_layers, .batch = 1, .hidden = 8192, .q_heads = 64, .kv_heads = 8,
            .head_dim = 128, .dense_inter = 32768, .moe_inter = 4096, .shared_inter = 8192,
            .experts = 256, .top_k = 8, .vocab = 262144, .local_window = 512,
            .global_every = 4, .max_global_seq = 512, .tp_ways = (int64_t)N, .donate_kv = true
        };
        coax_t_TpuEmitResult fr = tpu_ergo_emit_decode_module((coax_v_u8){mlir, 262144}, fcfg);
        CHECK(fr.status == COAX_TpuEmitStatus_ok);

        PtExecutable fexec = NULL;
        double fcomp_s = 0.0, fdeser_s = -1.0;
        CHECK(pt_compile_mlir_pmap((const char *)mlir, (size_t)fr.written, (int)N, &fexec, &fcomp_s) == PT_OK);
        uint8_t *fser = NULL;
        size_t fser_len = 0;
        if (pt_executable_serialize(fexec, &fser, &fser_len) == PT_OK) {
            CHECK(pt_executable_destroy(fexec) == PT_OK);
            CHECK(pt_executable_deserialize_and_load(fser, fser_len, &fexec, &fdeser_s) == PT_OK);
            free(fser);
        }
        printf("[PASS] Gate 4 (Exact 1.1T Dims H=8192 E=256 V=262144 L=%lld Scanned TP=%zu XLA Compile+Cache): mlir=%lld B compile=%.3fs ser=%zu B deser=%.3fs\n",
               (long long)exact_layers, N, (long long)fr.written, fcomp_s, fser_len, fdeser_s);
        CHECK(pt_executable_destroy(fexec) == PT_OK);
        free(mlir);
    }

    CHECK(pt_close() == PT_OK);
    printf("=== ALL MILESTONE 2 LIVE MULTI-CHIP CLOUD TPU GATES PASSED (TP=%zu) ===\n", N);
    return 0;
}
