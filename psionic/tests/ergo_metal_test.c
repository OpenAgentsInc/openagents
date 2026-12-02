/* Firm reason: 5 (strict C11 ASan/UBSan Metal 4 parity test verifying Q8_0/MXFP4/IQ2_XXS/IQ2_S/IQ3_XXS/IQ3_S against Coax kquant.coax, FP8 NoPE KV GQA, and 2-layer Ergo+DSpark B=1==B=8 100% greedy parity) */
#define _POSIX_C_SOURCE 200809L
#define _DARWIN_C_SOURCE

#include "../platform/ergo-metal.h"
#include "../platform/inkling-gguf.h"
#include "ergo-quant-recipe-gen.h"

#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

static uint32_t g_rng = 0x20261429u;
static float rand_norm(float scale) {
    g_rng = g_rng * 1664525u + 1013904223u;
    float u1 = ((float)((g_rng >> 8) & 0xffffu) + 1.0f) / 65537.0f;
    g_rng = g_rng * 1664525u + 1013904223u;
    float u2 = ((float)((g_rng >> 8) & 0xffffu) + 0.5f) / 65536.0f;
    return scale * sqrtf(-2.0f * logf(u1)) * cosf(6.283185307f * u2);
}

static uint16_t f32_to_fp16_t(float x) {
    uint32_t b;
    memcpy(&b, &x, 4);
    uint32_t sign = (b >> 16) & 0x8000u;
    int32_t e = (int32_t)((b >> 23) & 0xffu) - 127 + 15;
    uint32_t m = b & 0x7fffffu;
    if (e <= 0) return (uint16_t)sign;
    if (e >= 31) return (uint16_t)(sign | 0x7bffu);
    return (uint16_t)(sign | ((uint32_t)e << 10) | (m >> 13));
}

/* Deterministic block packer producing valid non-trivial blocks for Q8_0, IQ2_XXS, IQ2_S, IQ3_XXS, IQ3_S, MXFP4 */
static void fill_valid_qblocks(uint32_t qtype, int rows, int cols, uint8_t *w, uint8_t *scales) {
    size_t rb = (size_t)er_qtype_row_bytes(qtype, (uint64_t)cols);
    for (int r = 0; r < rows; r++) {
        uint8_t *row = w + (size_t)r * rb;
        if (qtype == ER_QT_Q8_0) {
            int nb = cols / 32;
            for (int b = 0; b < nb; b++) {
                uint8_t *bp = row + (size_t)b * 34;
                uint16_t dh = f32_to_fp16_t(0.008f + 0.002f * (float)((r + b) % 7));
                bp[0] = (uint8_t)(dh & 0xffu); bp[1] = (uint8_t)(dh >> 8);
                for (int i = 0; i < 32; i++) {
                    g_rng = g_rng * 1664525u + 1013904223u;
                    int q = (int)((g_rng >> 16) % 251u) - 125;
                    bp[2 + i] = (uint8_t)(int8_t)q;
                }
            }
        } else if (qtype == ER_QT_MXFP4) {
            int nb = cols / 32;
            for (int b = 0; b < nb; b++) {
                g_rng = g_rng * 1664525u + 1013904223u;
                scales[(size_t)r * (size_t)nb + (size_t)b] = (uint8_t)(121 + (g_rng % 5)); /* 2^-6 .. 2^-2 */
                for (int j = 0; j < 16; j++) {
                    g_rng = g_rng * 1664525u + 1013904223u;
                    row[b * 16 + j] = (uint8_t)(g_rng >> 24);
                }
            }
        } else {
            int bbytes = (int)er_qtype_row_bytes(qtype, 256);
            int nb = cols / 256;
            for (int b = 0; b < nb; b++) {
                uint8_t *bp = row + (size_t)b * (size_t)bbytes;
                memset(bp, 0, (size_t)bbytes);
                uint16_t dh = f32_to_fp16_t(0.003f + 0.0005f * (float)((r + b) % 5));
                bp[0] = (uint8_t)(dh & 0xffu); bp[1] = (uint8_t)(dh >> 8);
                for (int i = 2; i < bbytes; i++) {
                    g_rng = g_rng * 1664525u + 1013904223u;
                    bp[i] = (uint8_t)(g_rng >> 20);
                }
            }
        }
    }
}

static void decode_mxfp4_cpu(int rows, int cols, const uint8_t *w, const uint8_t *scales, float *out) {
    static const float elut[8] = {0.0f, 0.5f, 1.0f, 1.5f, 2.0f, 3.0f, 4.0f, 6.0f};
    int nb = cols / 32;
    for (int r = 0; r < rows; r++) {
        for (int b = 0; b < nb; b++) {
            uint8_t e = scales[r * nb + b];
            float sc = (e == 0) ? ldexpf(1.0f, -126) : ldexpf(1.0f, (int)e - 127);
            for (int j = 0; j < 16; j++) {
                uint8_t byte = w[(r * nb + b) * 16 + j];
                int lo = byte & 15, hi = byte >> 4;
                out[r * cols + b * 32 + 2 * j]     = sc * ((lo & 8) ? -elut[lo & 7] : elut[lo & 7]);
                out[r * cols + b * 32 + 2 * j + 1] = sc * ((hi & 8) ? -elut[hi & 7] : elut[hi & 7]);
            }
        }
    }
}

static double rel_l2_err(const float *a, const float *b, size_t n, double *out_max_abs) {
    double diff2 = 0.0, ref2 = 0.0, mx = 0.0;
    for (size_t i = 0; i < n; i++) {
        double d = fabs((double)a[i] - (double)b[i]);
        if (d > mx) mx = d;
        diff2 += d * d;
        ref2  += (double)b[i] * (double)b[i];
    }
    if (out_max_abs) *out_max_abs = mx;
    return sqrt(diff2 / (ref2 + 1e-30));
}

/* ---- Minimal 16 KiB qpack writer for synthetic 2-layer Ergo + DSpark ----- */
typedef struct {
    int           fd;
    ErQpackHeader hdr;
    ErQpackEntry  ents[64];
    uint64_t      cur;
} TestQp;

static bool tqp_open(TestQp *q, const char *path, uint32_t sidx, uint32_t n_layers, uint32_t E, uint32_t H, uint32_t V) {
    memset(q, 0, sizeof(*q));
    q->fd = open(path, O_RDWR | O_CREAT | O_TRUNC, 0644);
    if (q->fd < 0) return false;
    memcpy(q->hdr.magic, ER_QPACK_MAGIC, 8);
    q->hdr.version     = ER_QPACK_VERSION;
    q->hdr.shard_index = sidx;
    q->hdr.n_layers    = n_layers;
    q->hdr.num_experts = E;
    q->hdr.top_k       = 8;
    q->hdr.hidden_size = H;
    q->hdr.vocab_size  = V;
    q->hdr.flags       = ER_QPACK_FLAG_GATE_ROW_MAJOR | ER_QPACK_FLAG_SHARED_ROW_MAJOR | ER_QPACK_FLAG_POLISHED_F32;
    q->cur             = ER_QPACK_PAGE;
    return ftruncate(q->fd, (off_t)q->cur) == 0;
}

static bool tqp_add_rand(TestQp *q, const char *name, uint32_t qtype, uint32_t ndims,
                         uint64_t d0, uint64_t d1, uint64_t d2, float f32_base, float f32_std) {
    uint64_t rows = (ndims == 1) ? 1 : (ndims == 2 ? d0 : d0 * d1);
    uint64_t cols = (ndims == 1) ? d0 : (ndims == 2 ? d1 : d2);
    uint64_t nbytes = rows * er_qtype_row_bytes(qtype, cols);
    uint8_t *buf = calloc(1, (size_t)nbytes);
    if (qtype == ER_QT_F32) {
        float *fp = (float *)buf;
        for (uint64_t i = 0; i < rows * cols; i++) fp[i] = f32_base + rand_norm(f32_std);
    } else {
        fill_valid_qblocks(qtype, (int)rows, (int)cols, buf, NULL);
    }
    uint64_t off = er_qpack_align(q->cur);
    ErQpackEntry *e = &q->ents[q->hdr.n_tensors++];
    snprintf(e->name, sizeof(e->name), "%s", name);
    e->qtype = qtype; e->ndims = ndims;
    e->dims[0] = d0; e->dims[1] = d1; e->dims[2] = d2;
    e->offset = off; e->nbytes = nbytes;
    bool ok = pwrite(q->fd, buf, (size_t)nbytes, (off_t)off) == (ssize_t)nbytes;
    free(buf);
    q->cur = er_qpack_align(off + nbytes);
    return ok && ftruncate(q->fd, (off_t)q->cur) == 0;
}

static bool tqp_finish(TestQp *q) {
    q->hdr.total_bytes = er_qpack_align(q->cur);
    bool ok = ftruncate(q->fd, (off_t)q->hdr.total_bytes) == 0 &&
              pwrite(q->fd, &q->hdr, sizeof(q->hdr), 0) == (ssize_t)sizeof(q->hdr) &&
              pwrite(q->fd, q->ents, (size_t)q->hdr.n_tensors * sizeof(ErQpackEntry), 64) ==
                  (ssize_t)((size_t)q->hdr.n_tensors * sizeof(ErQpackEntry));
    close(q->fd);
    return ok;
}

static int test_codecs_and_prefill(const char *metal_path) {
    static const uint32_t qts[6] = { ER_QT_Q8_0, ER_QT_IQ2_XXS, ER_QT_IQ2_S, ER_QT_IQ3_XXS, ER_QT_IQ3_S, ER_QT_MXFP4 };
    static const char *names[6]  = { "Q8_0", "IQ2_XXS", "IQ2_S", "IQ3_XXS", "IQ3_S", "MXFP4" };

    const int rows = 72, cols = 512, nb = 8, n_pf = 40;
    float *w_ref = malloc((size_t)rows * cols * sizeof(float));
    float *x_pf  = malloc((size_t)n_pf * cols * sizeof(float));
    float *y_gpu = malloc((size_t)n_pf * rows * sizeof(float));
    float *y_cpu = malloc((size_t)n_pf * rows * sizeof(float));
    for (int i = 0; i < n_pf * cols; i++) x_pf[i] = rand_norm(0.5f);

    for (int qi = 0; qi < 6; qi++) {
        uint32_t qt = qts[qi];
        size_t wlen = (size_t)rows * (size_t)er_qtype_row_bytes(qt, cols);
        size_t slen = (qt == ER_QT_MXFP4) ? (size_t)(rows * (cols / 32)) : 64;
        uint8_t *wb = calloc(1, wlen);
        uint8_t *sb = calloc(1, slen);
        fill_valid_qblocks(qt, rows, cols, wb, sb);

        /* Decode ground-truth weights using Coax #authority qz_decode / kq_decode! */
        if (qt == ER_QT_Q8_0) {
            coax_t_QzResult r = qz_decode((int64_t)qt, rows, cols, (coax_v_u8){ wb, (int64_t)wlen }, (coax_v_f32){ w_ref, (int64_t)rows * cols });
            if (r.status != 0) { fprintf(stderr, "FAIL: qz_decode(Q8_0) status=%d\n", (int)r.status); return 1; }
        } else if (qt == ER_QT_MXFP4) {
            decode_mxfp4_cpu(rows, cols, wb, sb, w_ref);
        } else {
            coax_t_QzResult r = kq_decode((int64_t)qt, rows, cols, (coax_v_u8){ wb, (int64_t)wlen }, (coax_v_f32){ w_ref, (int64_t)rows * cols });
            if (r.status != 0) { fprintf(stderr, "FAIL: kq_decode(%s) status=%d\n", names[qi], (int)r.status); return 1; }
        }

        for (int t = 0; t < n_pf; t++) {
            for (int r = 0; r < rows; r++) {
                double s = 0.0;
                for (int c = 0; c < cols; c++) s += (double)w_ref[r * cols + c] * (double)x_pf[t * cols + c];
                y_cpu[t * rows + r] = (float)s;
            }
        }

        char err[256] = {0};
        /* 1. Test B=1 and B=8 matvec */
        for (int btest = 1; btest <= 8; btest += 7) {
            if (ergo_metal_test_matvec(metal_path, qt, rows, cols, btest, wb, wlen, sb, slen, x_pf, y_gpu, err, sizeof(err)) != 0) {
                fprintf(stderr, "FAIL: matvec(%s, B=%d): %s\n", names[qi], btest, err);
                return 1;
            }
            double mx = 0.0;
            double rel = rel_l2_err(y_gpu, y_cpu, (size_t)btest * rows, &mx);
            fprintf(stderr, "[ergo-metal-test] matvec %-8s B=%d rel_l2=%.3e max_abs=%.3e\n", names[qi], btest, rel, mx);
            if (rel >= 1.0e-5) {
                fprintf(stderr, "FAIL: matvec(%s, B=%d) rel_l2=%.3e >= 1e-5\n", names[qi], btest, rel);
                return 1;
            }
        }

        /* 2. Test simdgroup_matrix MMA threadgroup-SRAM prefill (n_tok = 40) */
        if (ergo_metal_test_prefill_mm(metal_path, qt, rows, cols, n_pf, wb, wlen, sb, slen, x_pf, y_gpu, err, sizeof(err)) != 0) {
            fprintf(stderr, "FAIL: prefill_mm(%s): %s\n", names[qi], err);
            return 1;
        }
        double mx_pf = 0.0;
        double rel_pf = rel_l2_err(y_gpu, y_cpu, (size_t)n_pf * rows, &mx_pf);
        fprintf(stderr, "[ergo-metal-test] prefill %-7s T=%d rel_l2=%.3e max_abs=%.3e\n", names[qi], n_pf, rel_pf, mx_pf);
        if (rel_pf >= 1.0e-5) {
            fprintf(stderr, "FAIL: prefill_mm(%s) rel_l2=%.3e >= 1e-5\n", names[qi], rel_pf);
            return 1;
        }

        free(wb); free(sb);
    }
    free(w_ref); free(x_pf); free(y_gpu); free(y_cpu);
    (void)nb;
    return 0;
}

static int test_fp8_kv_gqa(const char *metal_path) {
    const int T = 20, QH = 4, KVH = 2, HD = 128;
    const int qkv_rows = (QH + 2 * KVH) * HD;
    const int hidden = QH * HD;
    float *qkv = malloc((size_t)T * qkv_rows * sizeof(float));
    float qn[128], kn[128];
    for (int i = 0; i < T * qkv_rows; i++) qkv[i] = rand_norm(0.8f);
    for (int i = 0; i < 128; i++) { qn[i] = 1.0f + rand_norm(0.05f); kn[i] = 1.0f + rand_norm(0.05f); }

    float *out_gpu = malloc((size_t)T * hidden * sizeof(float));
    float *out_ref = malloc((size_t)T * hidden * sizeof(float));
    char err[256] = {0};
    if (ergo_metal_test_fp8_kv_attn(metal_path, T, QH, KVH, qkv, qn, kn, out_gpu, err, sizeof(err)) != 0) {
        fprintf(stderr, "FAIL: fp8_kv_attn: %s\n", err);
        return 1;
    }

    /* Exact FP64 NoPE causal GQA reference */
    float *q_n = malloc((size_t)T * hidden * sizeof(float));
    float *k_n = malloc((size_t)T * KVH * HD * sizeof(float));
    float *v_n = malloc((size_t)T * KVH * HD * sizeof(float));
    for (int t = 0; t < T; t++) {
        const float *row = qkv + (size_t)t * qkv_rows;
        for (int h = 0; h < QH; h++) {
            double sq = 0.0;
            for (int d = 0; d < HD; d++) { double v = row[h * HD + d]; sq += v * v; }
            double inv = 1.0 / sqrt(sq / 128.0 + 1e-12);
            for (int d = 0; d < HD; d++) q_n[(t * QH + h) * HD + d] = (float)(row[h * HD + d] * inv * qn[d]);
        }
        for (int h = 0; h < KVH; h++) {
            const float *kr = row + (QH + h) * HD;
            double sq = 0.0;
            for (int d = 0; d < HD; d++) { double v = kr[d]; sq += v * v; }
            double inv = 1.0 / sqrt(sq / 128.0 + 1e-12);
            for (int d = 0; d < HD; d++) k_n[(t * KVH + h) * HD + d] = (float)(kr[d] * inv * kn[d]);
            memcpy(v_n + (t * KVH + h) * HD, row + (QH + KVH + h) * HD, HD * sizeof(float));
        }
    }
    for (int t = 0; t < T; t++) {
        for (int qh = 0; qh < QH; qh++) {
            int kvh = qh / (QH / KVH);
            double sc[64], mx = -1e300;
            for (int s = 0; s <= t; s++) {
                double dot = 0.0;
                for (int d = 0; d < HD; d++) dot += (double)q_n[(t * QH + qh) * HD + d] * (double)k_n[(s * KVH + kvh) * HD + d];
                sc[s] = dot / sqrt(128.0);
                if (sc[s] > mx) mx = sc[s];
            }
            double den = 0.0;
            for (int s = 0; s <= t; s++) { sc[s] = exp(sc[s] - mx); den += sc[s]; }
            for (int d = 0; d < HD; d++) {
                double acc = 0.0;
                for (int s = 0; s <= t; s++) acc += (sc[s] / den) * (double)v_n[(s * KVH + kvh) * HD + d];
                out_ref[(t * QH + qh) * HD + d] = (float)acc;
            }
        }
    }

    double mx = 0.0;
    double rel = rel_l2_err(out_gpu, out_ref, (size_t)T * hidden, &mx);
    double dot = 0.0, na = 0.0, nb_n = 0.0;
    for (int i = 0; i < T * hidden; i++) {
        dot  += (double)out_gpu[i] * (double)out_ref[i];
        na   += (double)out_gpu[i] * (double)out_gpu[i];
        nb_n += (double)out_ref[i] * (double)out_ref[i];
    }
    double cos_sim = dot / (sqrt(na) * sqrt(nb_n) + 1e-30);
    fprintf(stderr, "[ergo-metal-test] fp8_kv_gqa (E4M3+UE8M0/32) T=%d cosine=%.6f rel_l2=%.4f max_abs=%.4f\n",
            T, cos_sim, rel, mx);
    free(qkv); free(out_gpu); free(out_ref); free(q_n); free(k_n); free(v_n);
    return (cos_sim > 0.999 && rel < 0.045) ? 0 : 1;
}

static int test_synthetic_2layer_dspark_parity(const char *metal_path, int E_test) {
    char dir[256], p0[300], p1[300], p2[300], pd[300];
    snprintf(dir, sizeof(dir), "/tmp/ergo_metal_synth_e%d_%d", E_test, (int)getpid());
    mkdir(dir, 0755);
    snprintf(p0, sizeof(p0), "%s/shard-00.qpack", dir);
    snprintf(p1, sizeof(p1), "%s/shard-01.qpack", dir);
    snprintf(p2, sizeof(p2), "%s/shard-02.qpack", dir);
    snprintf(pd, sizeof(pd), "%s/dspark.qpack", dir);

    const uint32_t H = 512, V = 1024, QKV = (4 + 2 * 2) * 128; /* QH=4, KVH=2 */
    const uint32_t D_INT = 1024, M_INT = 256, S_INT = 512, DS_INT = 1024, DS_RNK = 64;

    TestQp q;
    if (!tqp_open(&q, p0, 0, 2, (uint32_t)E_test, H, V) ||
        !tqp_add_rand(&q, "tok_embeddings.weight", ER_QT_Q8_0, 2, V, H, 0, 0, 0) ||
        !tqp_add_rand(&q, "norm.weight",           ER_QT_F32,  1, H, 0, 0, 1.0f, 0.05f) ||
        !tqp_add_rand(&q, "output.weight",         ER_QT_Q8_0, 2, V, H, 0, 0, 0) ||
        !tqp_finish(&q)) return 1;

    if (!tqp_open(&q, p1, 1, 2, (uint32_t)E_test, H, V) ||
        !tqp_add_rand(&q, "attention_norm.weight",         ER_QT_F32,  1, H, 0, 0, 1.0f, 0.05f) ||
        !tqp_add_rand(&q, "attention.wqkv.weight",         ER_QT_Q8_0, 2, QKV, H, 0, 0, 0) ||
        !tqp_add_rand(&q, "attention.q_norm.weight",       ER_QT_F32,  1, 128, 0, 0, 1.0f, 0.05f) ||
        !tqp_add_rand(&q, "attention.k_norm.weight",       ER_QT_F32,  1, 128, 0, 0, 1.0f, 0.05f) ||
        !tqp_add_rand(&q, "attention.wo.weight",           ER_QT_Q8_0, 2, H, H, 0, 0, 0) ||
        !tqp_add_rand(&q, "post_attention_norm.weight",    ER_QT_F32,  1, H, 0, 0, 1.0f, 0.05f) ||
        !tqp_add_rand(&q, "post_attention_residual.scale", ER_QT_F32,  1, H, 0, 0, 0.0f, 0.2f) ||
        !tqp_add_rand(&q, "ffn_norm.weight",               ER_QT_F32,  1, H, 0, 0, 1.0f, 0.05f) ||
        !tqp_add_rand(&q, "feed_forward.up.weight",        ER_QT_Q8_0, 2, D_INT, H, 0, 0, 0) ||
        !tqp_add_rand(&q, "feed_forward.down.weight",      ER_QT_Q8_0, 2, H, D_INT, 0, 0, 0) ||
        !tqp_add_rand(&q, "post_ffn_norm.weight",          ER_QT_F32,  1, H, 0, 0, 1.0f, 0.05f) ||
        !tqp_add_rand(&q, "post_ffn_residual.scale",       ER_QT_F32,  1, H, 0, 0, 0.0f, 0.2f) ||
        !tqp_finish(&q)) return 1;

    if (!tqp_open(&q, p2, 2, 2, (uint32_t)E_test, H, V) ||
        !tqp_add_rand(&q, "attention_norm.weight",                      ER_QT_F32,   1, H, 0, 0, 1.0f, 0.05f) ||
        !tqp_add_rand(&q, "attention.wqkv.weight",                      ER_QT_Q8_0,  2, QKV, H, 0, 0, 0) ||
        !tqp_add_rand(&q, "attention.q_norm.weight",                    ER_QT_F32,   1, 128, 0, 0, 1.0f, 0.05f) ||
        !tqp_add_rand(&q, "attention.k_norm.weight",                    ER_QT_F32,   1, 128, 0, 0, 1.0f, 0.05f) ||
        !tqp_add_rand(&q, "attention.wo.weight",                        ER_QT_Q8_0,  2, H, H, 0, 0, 0) ||
        !tqp_add_rand(&q, "post_attention_norm.weight",                 ER_QT_F32,   1, H, 0, 0, 1.0f, 0.05f) ||
        !tqp_add_rand(&q, "post_attention_residual.scale",              ER_QT_F32,   1, H, 0, 0, 0.0f, 0.2f) ||
        !tqp_add_rand(&q, "ffn_norm.weight",                            ER_QT_F32,   1, H, 0, 0, 1.0f, 0.05f) ||
        !tqp_add_rand(&q, "feed_forward.gate_kernel",                   ER_QT_F32,   2, (uint64_t)E_test, H, 0, 0.0f, 0.08f) ||
        !tqp_add_rand(&q, "feed_forward.router_bias",                   ER_QT_F32,   1, (uint64_t)E_test, 0, 0, 0.0f, 0.02f) ||
        !tqp_add_rand(&q, "feed_forward.up_proj",                       ER_QT_IQ2_S, 3, (uint64_t)E_test, M_INT, H, 0, 0) ||
        !tqp_add_rand(&q, "feed_forward.down_proj",                     ER_QT_IQ3_S, 3, (uint64_t)E_test, H, M_INT, 0, 0) ||
        !tqp_add_rand(&q, "feed_forward.expert_output_norm.scale",      ER_QT_F32,   2, (uint64_t)E_test, H, 0, 1.0f, 0.05f) ||
        !tqp_add_rand(&q, "feed_forward.shared_up_proj",                ER_QT_Q8_0,  2, S_INT, H, 0, 0, 0) ||
        !tqp_add_rand(&q, "feed_forward.shared_down_proj",              ER_QT_Q8_0,  2, H, S_INT, 0, 0, 0) ||
        !tqp_add_rand(&q, "feed_forward.shared_expert_output_norm.scale", ER_QT_F32, 1, H, 0, 0, 1.0f, 0.05f) ||
        !tqp_add_rand(&q, "post_ffn_norm.weight",                       ER_QT_F32,   1, H, 0, 0, 1.0f, 0.05f) ||
        !tqp_add_rand(&q, "post_ffn_residual.scale",                    ER_QT_F32,   1, H, 0, 0, 0.0f, 0.2f) ||
        !tqp_finish(&q)) return 1;

    if (!tqp_open(&q, pd, 100, 2, (uint32_t)E_test, H, V) ||
        !tqp_add_rand(&q, "fc.weight",                    ER_QT_Q8_0, 2, H, H * 5, 0, 0, 0) ||
        !tqp_add_rand(&q, "hidden_norm.weight",           ER_QT_F32,  1, H, 0, 0, 1.0f, 0.05f) ||
        !tqp_add_rand(&q, "norm.weight",                  ER_QT_F32,  1, H, 0, 0, 1.0f, 0.05f) ||
        !tqp_add_rand(&q, "markov_head.markov_w1.weight", ER_QT_Q8_0, 2, V, DS_RNK, 0, 0, 0) ||
        !tqp_add_rand(&q, "markov_head.markov_w2.weight", ER_QT_Q8_0, 2, V, DS_RNK, 0, 0, 0) ||
        !tqp_add_rand(&q, "confidence_head.proj.weight",  ER_QT_F32,  2, 1, H + DS_RNK, 0, 0.0f, 0.05f) ||
        !tqp_add_rand(&q, "confidence_head.proj.bias",    ER_QT_F32,  1, 1, 0, 0, 0.5f, 0.01f)) return 1;
    for (int dl = 0; dl < 2; dl++) {
        char nm[96];
        #define DADD(fmt, qt, nd, a0, a1, fb, fs) do { snprintf(nm, sizeof(nm), fmt, dl); if (!tqp_add_rand(&q, nm, qt, nd, a0, a1, 0, fb, fs)) return 1; } while (0)
        DADD("layers.%d.input_layernorm.weight",          ER_QT_F32,  1, H, 0, 1.0f, 0.05f);
        DADD("layers.%d.post_attention_layernorm.weight", ER_QT_F32,  1, H, 0, 1.0f, 0.05f);
        DADD("layers.%d.self_attn.q_proj.weight",         ER_QT_Q8_0, 2, H, H, 0, 0);
        DADD("layers.%d.self_attn.k_proj.weight",         ER_QT_Q8_0, 2, 256, H, 0, 0);
        DADD("layers.%d.self_attn.v_proj.weight",         ER_QT_Q8_0, 2, 256, H, 0, 0);
        DADD("layers.%d.self_attn.o_proj.weight",         ER_QT_Q8_0, 2, H, H, 0, 0);
        DADD("layers.%d.self_attn.q_norm.weight",         ER_QT_F32,  1, 128, 0, 1.0f, 0.05f);
        DADD("layers.%d.self_attn.k_norm.weight",         ER_QT_F32,  1, 128, 0, 1.0f, 0.05f);
        DADD("layers.%d.mlp.gate_proj.weight",            ER_QT_Q8_0, 2, DS_INT, H, 0, 0);
        DADD("layers.%d.mlp.up_proj.weight",              ER_QT_Q8_0, 2, DS_INT, H, 0, 0);
        DADD("layers.%d.mlp.down_proj.weight",            ER_QT_Q8_0, 2, H, DS_INT, 0, 0);
        #undef DADD
    }
    if (!tqp_finish(&q)) return 1;

    ErgoMetalConfig cfg;
    ergo_metal_default_config(&cfg);
    cfg.model_dir         = dir;
    cfg.kernel_metal_path = metal_path;
    cfg.max_seq           = 256;
    cfg.local_ring_slots  = 1024;
    cfg.prefill_chunk     = 16;

    /* 1. Verify #authority er_metal_admit rejects impossible QzBound */
    cfg.bound_kl = 0.001;
    ErgoMetalEngine *bad_eng = NULL;
    char err[256] = {0};
    if (ergo_metal_open(&cfg, &bad_eng, err, sizeof(err)) == 0) {
        fprintf(stderr, "FAIL: expected er_metal_admit to reject bound_kl=0.001\n");
        ergo_metal_close(bad_eng);
        return 1;
    }

    /* 2. Open valid engine and prove B=1 (spec_k=0) == B=8 (spec_k=7) == ch102 dl_gate 100% greedy parity! */
    cfg.bound_kl = 0.50;
    ErgoMetalEngine *eng = NULL;
    if (ergo_metal_open(&cfg, &eng, err, sizeof(err)) != 0) {
        fprintf(stderr, "FAIL: ergo_metal_open(E=%d): %s\n", E_test, err);
        return 1;
    }

    int32_t prompt[20];
    for (int i = 0; i < 20; i++) prompt[i] = 10 + i * 7;
    const int GEN_N = 24;
    int32_t out_b1[GEN_N], out_b8[GEN_N], out_dl[GEN_N];
    int n_b1 = 0, n_b8 = 0, n_dl = 0;
    ErgoGenStats st1, st8, stdl;

    ergo_metal_reset_kv(eng);
    ergo_metal_set_spec(eng, 0, false);
    if (ergo_metal_generate(eng, prompt, 20, GEN_N, out_b1, &n_b1, &st1, NULL, NULL, err, sizeof(err)) != 0) {
        fprintf(stderr, "FAIL: generate B=1: %s\n", err);
        return 1;
    }

    ergo_metal_reset_kv(eng);
    ergo_metal_set_spec(eng, 7, false);
    if (ergo_metal_generate(eng, prompt, 20, GEN_N, out_b8, &n_b8, &st8, NULL, NULL, err, sizeof(err)) != 0) {
        fprintf(stderr, "FAIL: generate B=8: %s\n", err);
        return 1;
    }

    /* Turn-2 cached prefix reuse check (do NOT reset KV: replay prompt[0..19] + out_b8[0..7] -> must match out_b1[8..23]!) */
    int32_t turn2_prompt[28], out_t2[16];
    memcpy(turn2_prompt, prompt, 20 * sizeof(int32_t));
    memcpy(turn2_prompt + 20, out_b8, 8 * sizeof(int32_t));
    int n_t2 = 0;
    ErgoGenStats st_t2;
    if (ergo_metal_generate(eng, turn2_prompt, 28, 16, out_t2, &n_t2, &st_t2, NULL, NULL, err, sizeof(err)) != 0) {
        fprintf(stderr, "FAIL: Turn-2 generate: %s\n", err);
        return 1;
    }

    ergo_metal_reset_kv(eng);
    ergo_metal_set_spec(eng, 7, true);
    if (ergo_metal_generate(eng, prompt, 20, GEN_N, out_dl, &n_dl, &stdl, NULL, NULL, err, sizeof(err)) != 0) {
        fprintf(stderr, "FAIL: generate dl_gate: %s\n", err);
        return 1;
    }

    ergo_metal_close(eng);
    unlink(p0); unlink(p1); unlink(p2); unlink(pd); rmdir(dir);

    int match_b8 = 0, match_dl = 0, match_t2 = 0;
    int cmp_n = (n_b1 < n_b8) ? n_b1 : n_b8;
    for (int i = 0; i < cmp_n; i++) {
        if (out_b1[i] == out_b8[i]) match_b8++;
        if (out_b1[i] == out_dl[i]) match_dl++;
    }
    for (int i = 0; i < n_t2 && (8 + i) < n_b1; i++) {
        if (out_t2[i] == out_b1[8 + i]) match_t2++;
    }

    fprintf(stderr, "[ergo-metal-test] E=%d 2-layer Ergo+DSpark parity: B=1==B=8 %d/%d | dl_gate %d/%d | Turn-2 cached=%d/27 parity=%d/%d\n",
            E_test, match_b8, cmp_n, match_dl, cmp_n, st_t2.cached_prefix, match_t2, n_t2);

    if (match_b8 != cmp_n || match_dl != cmp_n || st_t2.cached_prefix != 27 || match_t2 != n_t2) return 1;
    return 0;
}

int main(int argc, char **argv) {
    const char *metal_path = (argc > 1) ? argv[1] : "ergo-kernels.metal";
    if (test_codecs_and_prefill(metal_path) != 0) return 1;
    if (test_fp8_kv_gqa(metal_path) != 0) return 1;
    if (test_synthetic_2layer_dspark_parity(metal_path, 32) != 0) return 1;
    if (test_synthetic_2layer_dspark_parity(metal_path, 48) != 0) return 1;
    fprintf(stderr, "[ergo-metal-test] ALL METAL 4 CODEC, PREFILL MMA, FP8 KV, AND E={32,48} B=1==B=8 PARITY TESTS PASSED\n");
    return 0;
}
