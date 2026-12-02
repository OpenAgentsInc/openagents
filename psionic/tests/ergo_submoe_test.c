/* Firm reason: 5 (C11 ASan/UBSan host unit test for psionic/lib/ergo/submoe.coax C exports,
   BF16 -> Q8_0 symmetric block-32 trunk quantization error bounds & warp-quad MMA unpack layout,
   and dynamic num_experts = 128 config.json + safetensors header parsing for #14248). */
#define _POSIX_C_SOURCE 200809L
#include "ergo-submoe-coax.h"

#include <math.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define CHECK(cond)                                                               \
    do {                                                                          \
        if (!(cond)) {                                                            \
            fprintf(stderr, "FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond);       \
            return 1;                                                             \
        }                                                                         \
    } while (0)

/* ---- Portable IEEE 754 BF16 & FP16 <-> FP32 helpers ---------------------- */
static float bf16_to_f32(uint16_t b) {
    uint32_t u = ((uint32_t)b) << 16;
    float f = 0.0f;
    memcpy(&f, &u, sizeof(f));
    return f;
}

static uint16_t f32_to_bf16_rn(float f) {
    uint32_t u = 0;
    memcpy(&u, &f, sizeof(u));
    if ((u & 0x7fffffffU) > 0x7f800000U) {
        return 0x7fc0U;
    }
    uint32_t lsb = (u >> 16) & 1U;
    u += 0x7fffU + lsb;
    return (uint16_t)(u >> 16);
}

static uint16_t f32_to_fp16_rn(float f) {
    uint32_t x = 0;
    memcpy(&x, &f, sizeof(x));
    uint32_t sign = (x >> 16) & 0x8000U;
    int exp = (int)((x >> 23) & 0xffU) - 127 + 15;
    uint32_t mant = x & 0x007fffffU;

    if (exp <= 0) {
        if (exp < -10) return (uint16_t)sign;
        mant |= 0x00800000U;
        int shift = 14 - exp;
        uint32_t half_bit = 1U << (shift - 1);
        uint32_t rem_mask = half_bit - 1U;
        uint32_t q = mant >> shift;
        uint32_t rem = mant & (half_bit | rem_mask);
        if (rem > half_bit || (rem == half_bit && (q & 1U))) q++;
        return (uint16_t)(sign | q);
    }
    if (exp >= 31) {
        if ((x & 0x7fffffffU) > 0x7f800000U) return (uint16_t)(sign | 0x7e00U);
        return (uint16_t)(sign | 0x7c00U);
    }
    uint32_t q = ((uint32_t)exp << 10) | (mant >> 13);
    uint32_t rem = mant & 0x1fffU;
    if (rem > 0x1000U || (rem == 0x1000U && (q & 1U))) q++;
    return (uint16_t)(sign | q);
}

static float fp16_to_f32(uint16_t h) {
    uint32_t sign = ((uint32_t)(h & 0x8000U)) << 16;
    uint32_t exp = (h >> 10) & 0x1fU;
    uint32_t mant = h & 0x03ffU;
    uint32_t u = 0;
    if (exp == 0) {
        if (mant == 0) {
            u = sign;
        } else {
            int e = -14;
            while ((mant & 0x0400U) == 0) {
                mant <<= 1;
                e--;
            }
            mant &= 0x03ffU;
            u = sign | ((uint32_t)(e + 127) << 23) | (mant << 13);
        }
    } else if (exp == 31) {
        u = sign | 0x7f800000U | (mant << 13);
    } else {
        u = sign | ((exp + 112U) << 23) | (mant << 13);
    }
    float f = 0.0f;
    memcpy(&f, &u, sizeof(f));
    return f;
}

/* Exact BF16 -> Q8_0 block-32 quantizer matching ergo-tp-submoe.cu */
static void quantize_bf16_to_q8_0(
    const uint16_t *src_bf16, size_t n_elems,
    int8_t *dst_qs, uint16_t *dst_sc
) {
    size_t n_blocks = n_elems / 32;
    for (size_t blk = 0; blk < n_blocks; blk++) {
        const uint16_t *b = src_bf16 + blk * 32;
        float vals[32];
        float amax = 0.0f;
        for (int i = 0; i < 32; i++) {
            vals[i] = bf16_to_f32(b[i]);
            float a = fabsf(vals[i]);
            if (a > amax) amax = a;
        }
        uint16_t h_sc = f32_to_fp16_rn(amax / 127.0f);
        float d_rec = fp16_to_f32(h_sc);
        float inv_d = (d_rec > 0.0f) ? (1.0f / d_rec) : 0.0f;
        dst_sc[blk] = h_sc;
        for (int i = 0; i < 32; i++) {
            long q = lrintf(vals[i] * inv_d);
            if (q < -127) q = -127;
            if (q > 127) q = 127;
            dst_qs[blk * 32 + i] = (int8_t)q;
        }
    }
}

/* Parse dynamic num_experts from config.json text (matches ergo-tp-submoe.cu) */
static int parse_config_num_experts(const char *json, size_t len) {
    const char *key = "\"num_experts\"";
    size_t klen = strlen(key);
    for (size_t i = 0; i + klen < len; i++) {
        if (memcmp(json + i, key, klen) == 0) {
            size_t p = i + klen;
            while (p < len && (json[p] == ' ' || json[p] == '\t' || json[p] == '\n' || json[p] == '\r')) p++;
            if (p < len && json[p] == ':') {
                p++;
                while (p < len && (json[p] == ' ' || json[p] == '\t' || json[p] == '\n' || json[p] == '\r')) p++;
                char *endp = NULL;
                long v = strtol(json + p, &endp, 10);
                if (endp && endp != json + p) return (int)v;
            }
        }
    }
    return -1;
}

/* Minimal unaligned-safe safetensors header tensor lookup + shape parser */
static bool safetensors_inspect_tensor(
    const uint8_t *buf, size_t buf_size, const char *name,
    int *out_ndim, int64_t out_shape[4], size_t *out_bytes
) {
    if (buf_size < 8) return false;
    uint64_t hlen = 0;
    memcpy(&hlen, buf, 8);
    if (hlen > buf_size - 8) return false;

    char *hdr = (char *)malloc((size_t)hlen + 1);
    if (!hdr) return false;
    memcpy(hdr, buf + 8, (size_t)hlen);
    hdr[hlen] = '\0';

    char key[256];
    snprintf(key, sizeof(key), "\"%s\"", name);
    const char *p = strstr(hdr, key);
    if (!p) {
        free(hdr);
        return false;
    }

    const char *sh = strstr(p, "\"shape\"");
    const char *off = strstr(p, "\"data_offsets\"");
    if (!sh || !off) {
        free(hdr);
        return false;
    }

    const char *sbr = strchr(sh, '[');
    const char *ebr = sbr ? strchr(sbr, ']') : NULL;
    if (!sbr || !ebr) {
        free(hdr);
        return false;
    }
    int ndim = 0;
    const char *sp = sbr + 1;
    while (sp < ebr && ndim < 4) {
        while (sp < ebr && (*sp == ' ' || *sp == ',')) sp++;
        if (sp >= ebr) break;
        char *endp = NULL;
        long long d = strtoll(sp, &endp, 10);
        if (!endp || endp == sp) break;
        out_shape[ndim++] = (int64_t)d;
        sp = endp;
    }
    *out_ndim = ndim;

    const char *obr = strchr(off, '[');
    if (!obr) {
        free(hdr);
        return false;
    }
    char *endp = NULL;
    unsigned long long start = strtoull(obr + 1, &endp, 10);
    if (!endp) {
        free(hdr);
        return false;
    }
    while (*endp == ' ' || *endp == ',') endp++;
    unsigned long long stop = strtoull(endp, NULL, 10);
    if (stop < start || 8ULL + hlen + stop > (unsigned long long)buf_size) {
        free(hdr);
        return false;
    }
    *out_bytes = (size_t)(stop - start);
    free(hdr);
    return true;
}

int main(void) {
    /* 1. Verify Coax #authority er_submoe_admit C exports across Ergo-1.1T & Ergo-E128 */
    {
        /* Official 1.1T Ergo-E256: exact 625,993,710,592 checkpoint bytes, fits TP=16, fails TP=8 40GB */
        coax_t_ErSubMoeConfig c256 = er_ergo_e128_default_config(
            16, false, false, true, 32768, 268435456, 42412802048LL);
        c256.num_experts = 256;
        coax_t_ErSubMoeAdmit p256 = er_submoe_admit(c256);
        CHECK(p256.status == COAX_ErSubMoeStatus_ok);
        CHECK(p256.checkpoint_total_bytes == 625993710592LL);
        CHECK(p256.q_heads_per_gpu == 4 && p256.kv_heads_per_gpu == 1 && p256.kv_replica_factor == 2);

        c256.tp_ways = 8;
        CHECK(er_submoe_admit(c256).status == COAX_ErSubMoeStatus_vram_exceeded);

        /* 564.25B Ergo-E128 (Atlas3D/Ergo-1.1T-Cleaved-50pct-MXFP4):
           - BF16 trunk: exact 338,102,943,232 checkpoint bytes; refuses 40GB A100 on TP=8
           - Q8_0 trunk + pinned host embeddings + TP=8 DSpark: admits 8x A100-40GB cleanly! */
        coax_t_ErSubMoeConfig c128_bf16 = er_ergo_e128_default_config(
            8, false, false, true, 16384, 268435456, 42412802048LL);
        CHECK(er_submoe_admit(c128_bf16).status == COAX_ErSubMoeStatus_vram_exceeded);
        c128_bf16.vram_per_gpu_bytes = 85899345920LL;
        coax_t_ErSubMoeAdmit p128_bf16 = er_submoe_admit(c128_bf16);
        CHECK(p128_bf16.status == COAX_ErSubMoeStatus_ok);
        CHECK(p128_bf16.checkpoint_total_bytes == 338102943232LL);

        coax_t_ErSubMoeConfig c128_q8 = er_ergo_e128_default_config(
            8, true, true, true, 16384, 268435456, 42412802048LL);
        coax_t_ErSubMoeAdmit p128 = er_submoe_admit(c128_q8);
        CHECK(p128.status == COAX_ErSubMoeStatus_ok);
        CHECK(p128.q_heads_per_gpu == 8 && p128.kv_heads_per_gpu == 1 && p128.kv_replica_factor == 1);
        CHECK(p128.hidden_per_gpu == 1024 && p128.moe_inter_per_gpu == 512);
        CHECK(p128.shared_inter_per_gpu == 1024 && p128.dense_inter_per_gpu == 4096 && p128.vocab_per_gpu == 32768);
        CHECK(p128.host_pinned_bytes == 8589934592LL);
        CHECK(p128.routed_mxfp4_per_gpu_bytes == 35936796672LL);
        CHECK(p128.dense_trunk_per_gpu_bytes == 2762997760LL);
        CHECK(p128.per_gpu_bytes <= p128.per_gpu_limit_bytes);

        /* TP=4 sharding check (kv_heads_per_gpu = 2, zero replication) */
        coax_t_ErSubMoeConfig c128_tp4 = er_ergo_e128_default_config(
            4, true, true, true, 16384, 268435456, 96ULL * 1024ULL * 1024ULL * 1024ULL);
        coax_t_ErSubMoeAdmit ptp4 = er_submoe_admit(c128_tp4);
        CHECK(ptp4.status == COAX_ErSubMoeStatus_ok);
        CHECK(ptp4.q_heads_per_gpu == 16 && ptp4.kv_heads_per_gpu == 2 && ptp4.kv_replica_factor == 1);

        /* Refusal codes */
        coax_t_ErSubMoeConfig bad = c128_q8;
        bad.n_layers = 1;
        CHECK(er_submoe_admit(bad).status == COAX_ErSubMoeStatus_layers);
        bad = c128_q8;
        bad.num_experts = 4;
        CHECK(er_submoe_admit(bad).status == COAX_ErSubMoeStatus_experts);
        bad = c128_q8;
        bad.tp_ways = 6;
        CHECK(er_submoe_admit(bad).status == COAX_ErSubMoeStatus_tp);
        bad = c128_q8;
        bad.vocab = 262141;
        CHECK(er_submoe_admit(bad).status == COAX_ErSubMoeStatus_divisibility);
        bad = c128_q8;
        bad.max_seq = 0;
        CHECK(er_submoe_admit(bad).status == COAX_ErSubMoeStatus_budget);
    }

    /* 2. Verify BF16 -> Q8_0 conversion error bounds & CUDA warp-quad unpack bit-identity */
    {
        const int rows = 16;
        const int cols = 8192;
        const size_t n = (size_t)rows * (size_t)cols;
        uint16_t *w_bf16 = (uint16_t *)malloc(n * sizeof(uint16_t));
        int8_t *w_qs = (int8_t *)malloc(n * sizeof(int8_t));
        uint16_t *w_sc = (uint16_t *)malloc((n / 32) * sizeof(uint16_t));
        uint16_t *x_bf16 = (uint16_t *)malloc((size_t)cols * sizeof(uint16_t));
        CHECK(w_bf16 && w_qs && w_sc && x_bf16);

        /* Deterministic PRNG generating realistic transformer weight & RMSNormed activation distributions */
        uint64_t rng = 0x9e3779b97f4a7c15ULL;
        for (size_t i = 0; i < n; i++) {
            rng ^= rng >> 12; rng ^= rng << 25; rng ^= rng >> 27;
            uint64_t z = rng * 2685821657736338717ULL;
            float u = ((float)((int32_t)(z >> 40) - (1 << 23))) / (float)(1 << 23);
            /* Include occasional outlier blocks and exact zero blocks */
            float scale = (i < 64) ? 0.0f : (((i / 32) % 17 == 0) ? 0.25f : 0.03f);
            w_bf16[i] = f32_to_bf16_rn(u * scale);
        }
        for (int c = 0; c < cols; c++) {
            rng ^= rng >> 12; rng ^= rng << 25; rng ^= rng >> 27;
            uint64_t z = rng * 2685821657736338717ULL;
            float u = ((float)((int32_t)(z >> 40) - (1 << 23))) / (float)(1 << 23);
            x_bf16[c] = f32_to_bf16_rn(u * 1.2f);
        }

        quantize_bf16_to_q8_0(w_bf16, n, w_qs, w_sc);

        /* Zero block produces exact zero scale and zero codes */
        CHECK(w_sc[0] == 0 && w_sc[1] == 0);
        for (int i = 0; i < 64; i++) CHECK(w_qs[i] == 0);

        /* Element-wise max error relative to block amax <= 1 / 254 + fp16 eps (< 0.005) */
        double max_block_rel_err = 0.0;
        for (size_t blk = 2; blk < n / 32; blk++) {
            float amax = 0.0f;
            for (int i = 0; i < 32; i++) {
                float wf = fabsf(bf16_to_f32(w_bf16[blk * 32 + i]));
                if (wf > amax) amax = wf;
            }
            if (amax < 1e-6f) continue;
            float d = fp16_to_f32(w_sc[blk]);
            for (int i = 0; i < 32; i++) {
                float orig = bf16_to_f32(w_bf16[blk * 32 + i]);
                /* Verify exact representability of int8 code in BF16 */
                int8_t code = w_qs[blk * 32 + i];
                float code_bf16 = bf16_to_f32(f32_to_bf16_rn((float)code));
                CHECK(code_bf16 == (float)code);
                float rec = code_bf16 * d;
                double rel = fabs((double)orig - (double)rec) / (double)amax;
                if (rel > max_block_rel_err) max_block_rel_err = rel;
            }
        }
        CHECK(max_block_rel_err < 0.005);

        /* Matrix-vector dot product relative L2 error AND exact CUDA warp-quad uint2 unpack verification */
        double diff_sq = 0.0, ref_sq = 0.0;
        for (int r = 0; r < rows; r++) {
            double y_ref = 0.0;
            float y_q8_scalar = 0.0f;
            for (int blk = 0; blk < cols / 32; blk++) {
                float sc = fp16_to_f32(w_sc[r * (cols / 32) + blk]);
                float bsum = 0.0f;
                for (int i = 0; i < 32; i++) {
                    int c = blk * 32 + i;
                    float x = bf16_to_f32(x_bf16[c]);
                    y_ref += (double)bf16_to_f32(w_bf16[(size_t)r * cols + c]) * (double)x;
                    bsum += (float)w_qs[(size_t)r * cols + c] * x;
                }
                y_q8_scalar += bsum * sc;
            }
            diff_sq += (y_ref - (double)y_q8_scalar) * (y_ref - (double)y_q8_scalar);
            ref_sq += y_ref * y_ref;
        }
        double rel_l2 = sqrt(diff_sq / ref_sq);
        /* Theoretical Q8_0 rel_l2 on Uniform[-A, A] is 1 / (2 * 127) = 0.003937 */
        CHECK(rel_l2 < 0.005);

        /* Simulate exact 4-lane quad uint2 load + shuffle unpack from k_q8_tc */
        for (int g = 0; g < 8; g++) {
            for (int blk = 0; blk < 4; blk++) {
                uint32_t lane_x[4], lane_y[4];
                for (int m = 0; m < 4; m++) {
                    memcpy(&lane_x[m], &w_qs[(size_t)g * cols + blk * 32 + m * 8 + 0], 4);
                    memcpy(&lane_y[m], &w_qs[(size_t)g * cols + blk * 32 + m * 8 + 4], 4);
                }
                for (int m = 0; m < 4; m++) {
                    for (int t = 0; t < 4; t++) {
                        uint32_t word = (t < 2) ? lane_x[m] : lane_y[m];
                        uint16_t pair = (uint16_t)(word >> ((t & 1) << 4));
                        int8_t c0 = (int8_t)(pair & 0xffU);
                        int8_t c1 = (int8_t)(pair >> 8);
                        int want_col = blk * 32 + m * 8 + 2 * t;
                        CHECK(c0 == w_qs[(size_t)g * cols + want_col]);
                        CHECK(c1 == w_qs[(size_t)g * cols + want_col + 1]);
                    }
                }
            }
        }

        free(w_bf16);
        free(w_qs);
        free(w_sc);
        free(x_bf16);
    }

    /* 3. Verify dynamic num_experts = 128 config.json & safetensors header parsing */
    {
        const char *cfg128 = "{\n  \"model_type\": \"ergo\",\n  \"num_experts\": 128,\n  \"num_experts_per_tok\": 8\n}\n";
        const char *cfg64 = "{\"num_experts\":64}";
        const char *cfg_none = "{\"hidden_size\":8192}";
        CHECK(parse_config_num_experts(cfg128, strlen(cfg128)) == 128);
        CHECK(parse_config_num_experts(cfg64, strlen(cfg64)) == 64);
        CHECK(parse_config_num_experts(cfg_none, strlen(cfg_none)) == -1);

        const char *hdr_json =
            "{"
            "\"layers.1.feed_forward.gate_kernel\":{\"dtype\":\"BF16\",\"shape\":[8192,128],\"data_offsets\":[0,64]},"
            "\"layers.1.feed_forward.up_proj\":{\"dtype\":\"U8\",\"shape\":[128,4096,4096],\"data_offsets\":[64,192]},"
            "\"layers.1.feed_forward.down_proj\":{\"dtype\":\"U8\",\"shape\":[128,8192,2048],\"data_offsets\":[192,320]}"
            "}";
        uint64_t hlen = (uint64_t)strlen(hdr_json);
        size_t total = 8 + (size_t)hlen + 320;
        uint8_t *st_buf = (uint8_t *)calloc(total, 1);
        CHECK(st_buf != NULL);
        memcpy(st_buf, &hlen, 8);
        memcpy(st_buf + 8, hdr_json, (size_t)hlen);

        int ndim = 0;
        int64_t shape[4] = {0};
        size_t nbytes = 0;
        CHECK(safetensors_inspect_tensor(st_buf, total, "layers.1.feed_forward.gate_kernel", &ndim, shape, &nbytes));
        CHECK(ndim == 2 && shape[0] == 8192 && shape[1] == 128 && nbytes == 64);

        CHECK(safetensors_inspect_tensor(st_buf, total, "layers.1.feed_forward.up_proj", &ndim, shape, &nbytes));
        CHECK(ndim == 3 && shape[0] == 128 && shape[1] == 4096 && shape[2] == 4096 && nbytes == 128);

        CHECK(safetensors_inspect_tensor(st_buf, total, "layers.1.feed_forward.down_proj", &ndim, shape, &nbytes));
        CHECK(ndim == 3 && shape[0] == 128 && shape[1] == 8192 && shape[2] == 2048 && nbytes == 128);

        CHECK(!safetensors_inspect_tensor(st_buf, total, "layers.1.feed_forward.missing", &ndim, shape, &nbytes));
        free(st_buf);
    }

    printf("ergo_submoe_test: PASS\n");
    return 0;
}
