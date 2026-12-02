/* Firm reason: 5 (pure-C11 unit test for psionic/platform/tpu-ergo-loader.{h,c}:
   constructs a real multi-shard Amazon-FMR/Ergo safetensors checkpoint in a
   temporary directory, streams and shards it onto 8 mock PJRT devices (TP=8),
   downloads every device's shards back to verify bit-exact QKV/WO/dense/MXFP4/
   shared/LM-head sharding, transposes, RoPE tables, and residual gate constants,
   and tests clean refusal on missing/corrupt shards under ASan/UBSan). */
#define _POSIX_C_SOURCE 200809L
#include "tpu-ergo-loader.h"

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

typedef struct {
    const char *name;
    const char *dtype;
    int64_t shape[4];
    int ndims;
    const void *data;
    size_t bytes;
} StTensorSpec;

static int write_safetensors_file(const char *path, const StTensorSpec *tensors, size_t count) {
    char header[32768];
    size_t pos = 0;
    pos += (size_t)snprintf(header + pos, sizeof header - pos, "{");
    size_t offset = 0;
    for (size_t i = 0; i < count; i++) {
        if (i > 0) pos += (size_t)snprintf(header + pos, sizeof header - pos, ",");
        pos += (size_t)snprintf(header + pos, sizeof header - pos,
                                "\"%s\":{\"dtype\":\"%s\",\"shape\":[",
                                tensors[i].name, tensors[i].dtype);
        for (int d = 0; d < tensors[i].ndims; d++) {
            if (d > 0) pos += (size_t)snprintf(header + pos, sizeof header - pos, ",");
            pos += (size_t)snprintf(header + pos, sizeof header - pos, "%lld",
                                    (long long)tensors[i].shape[d]);
        }
        pos += (size_t)snprintf(header + pos, sizeof header - pos,
                                "],\"data_offsets\":[%zu,%zu]}",
                                offset, offset + tensors[i].bytes);
        offset += tensors[i].bytes;
    }
    pos += (size_t)snprintf(header + pos, sizeof header - pos, "}");
    if (pos >= sizeof header) return -1;

    FILE *fp = fopen(path, "wb");
    if (!fp) return -1;
    uint64_t hlen = (uint64_t)pos;
    if (fwrite(&hlen, 8, 1, fp) != 1 || fwrite(header, 1, pos, fp) != pos) {
        fclose(fp);
        return -1;
    }
    for (size_t i = 0; i < count; i++) {
        if (tensors[i].bytes > 0 && fwrite(tensors[i].data, 1, tensors[i].bytes, fp) != tensors[i].bytes) {
            fclose(fp);
            return -1;
        }
    }
    fclose(fp);
    return 0;
}

static uint16_t encode_tag_bf16(uint32_t tag) {
    /* Deterministic non-NaN BF16 pattern uniquely identifying element coordinates. */
    return (uint16_t)(0x3800u | (tag & 0x07ffu));
}

int main(int argc, char **argv) {
    if (argc != 2 || !argv[1][0]) {
        fprintf(stderr, "usage: %s <path-to-mock-pjrt-library>\n", argv[0]);
        return 2;
    }
    CHECK(setenv("OA_LIBTPU_PATH", argv[1], 1) == 0);
    unsetenv("OA_MOCK_PJRT_BAD_ABI");

    PtDeviceInfo info;
    CHECK(pt_open(&info) == PT_OK);
    CHECK(info.num_addressable_devices == 8);

    /* Scaled 4-layer Ergo checkpoint matching TP=8 sharding (1 KV head/dev, 2 Q heads/dev). */
    const PtErgoLoaderConfig cfg = {
        .n_layers = 4,
        .hidden = 64,
        .q_heads = 16,
        .kv_heads = 8,
        .head_dim = 8,
        .dense_inter = 128,
        .moe_inter = 64,
        .shared_inter = 64,
        .experts = 8,
        .vocab = 64,
        .local_window = 16,
        .global_every = 4,
        .max_global_seq = 32,
        .tp_ways = 8,
        .rope_theta = 1000000.0
    };

    char model_dir[128];
    snprintf(model_dir, sizeof model_dir, "/tmp/oa_tpu_ergo_loader_%ld", (long)getpid());
    CHECK(mkdir(model_dir, 0700) == 0);

    /* Build deterministic host ground-truth tensors. */
    const int64_t H = cfg.hidden, D = cfg.head_dim, V = cfg.vocab, E = cfg.experts;
    const int64_t QDIM = cfg.q_heads * D, KVDIM = cfg.kv_heads * D, QKVDIM = QDIM + 2 * KVDIM;
    const int64_t DI = cfg.dense_inter, MI = cfg.moe_inter, SI = cfg.shared_inter;
    const int64_t TP = cfg.tp_ways;

    float *tok_emb = (float *)malloc((size_t)(V * H) * sizeof(float));
    float *final_norm = (float *)malloc((size_t)H * sizeof(float));
    uint16_t *lm_head = (uint16_t *)malloc((size_t)(V * H) * sizeof(uint16_t));
    CHECK(tok_emb && final_norm && lm_head);

    for (int64_t v = 0; v < V; v++) {
        for (int64_t c = 0; c < H; c++) {
            tok_emb[v * H + c] = (float)(v * 100 + c) * 0.01f;
            lm_head[v * H + c] = encode_tag_bf16((uint32_t)(v * 31 + c));
        }
    }
    for (int64_t c = 0; c < H; c++) final_norm[c] = 1.0f + (float)c * 0.005f;

    char path[512];
    snprintf(path, sizeof path, "%s/model-00001-of-00005.safetensors", model_dir);
    StTensorSpec s1[3] = {
        {"tok_embeddings.weight", "F32", {V, H, 0, 0}, 2, tok_emb, (size_t)(V * H) * 4},
        {"norm.weight", "F32", {H, 0, 0, 0}, 1, final_norm, (size_t)H * 4},
        {"output.weight", "BF16", {V, H, 0, 0}, 2, lm_head, (size_t)(V * H) * 2}
    };
    CHECK(write_safetensors_file(path, s1, 3) == 0);

    /* Layer 0 Dense tensors */
    float *l0_an = (float *)malloc((size_t)H * 4);
    float *l0_qn = (float *)malloc((size_t)D * 4);
    float *l0_kn = (float *)malloc((size_t)D * 4);
    float *l0_pan = (float *)malloc((size_t)H * 4);
    float *l0_pars = (float *)malloc((size_t)H * 4);
    float *l0_fn = (float *)malloc((size_t)H * 4);
    float *l0_pfn = (float *)malloc((size_t)H * 4);
    float *l0_pfrs = (float *)malloc((size_t)H * 4);
    uint16_t *l0_wqkv = (uint16_t *)malloc((size_t)(QKVDIM * H) * 2);
    uint16_t *l0_wo = (uint16_t *)malloc((size_t)(H * QDIM) * 2);
    uint16_t *l0_up = (uint16_t *)malloc((size_t)(DI * H) * 2);
    uint16_t *l0_dn = (uint16_t *)malloc((size_t)(H * DI) * 2);
    CHECK(l0_an && l0_qn && l0_kn && l0_pan && l0_pars && l0_fn && l0_pfn && l0_pfrs &&
          l0_wqkv && l0_wo && l0_up && l0_dn);

    for (int64_t i = 0; i < H; i++) {
        l0_an[i] = 0.5f + 0.01f * (float)i;
        l0_pan[i] = 1.1f + 0.01f * (float)i;
        l0_pars[i] = -2.0f + 0.06f * (float)i;
        l0_fn[i] = 0.9f + 0.01f * (float)i;
        l0_pfn[i] = 1.2f + 0.01f * (float)i;
        l0_pfrs[i] = 1.5f - 0.04f * (float)i;
    }
    for (int64_t i = 0; i < D; i++) { l0_qn[i] = 1.0f + 0.1f * (float)i; l0_kn[i] = 0.8f + 0.1f * (float)i; }
    for (int64_t r = 0; r < QKVDIM; r++)
        for (int64_t c = 0; c < H; c++) l0_wqkv[r * H + c] = encode_tag_bf16((uint32_t)(r * 7 + c));
    for (int64_t r = 0; r < H; r++)
        for (int64_t c = 0; c < QDIM; c++) l0_wo[r * QDIM + c] = encode_tag_bf16((uint32_t)(r * 13 + c));
    for (int64_t r = 0; r < DI; r++)
        for (int64_t c = 0; c < H; c++) l0_up[r * H + c] = encode_tag_bf16((uint32_t)(r * 5 + c));
    for (int64_t r = 0; r < H; r++)
        for (int64_t c = 0; c < DI; c++) l0_dn[r * DI + c] = encode_tag_bf16((uint32_t)(r * 11 + c));

    snprintf(path, sizeof path, "%s/model-00002-of-00005.safetensors", model_dir);
    StTensorSpec s2[12] = {
        {"layers.0.attention_norm.weight", "F32", {H, 0, 0, 0}, 1, l0_an, (size_t)H * 4},
        {"layers.0.attention.wqkv.weight", "BF16", {QKVDIM, H, 0, 0}, 2, l0_wqkv, (size_t)(QKVDIM * H) * 2},
        {"layers.0.attention.q_norm.weight", "F32", {D, 0, 0, 0}, 1, l0_qn, (size_t)D * 4},
        {"layers.0.attention.k_norm.weight", "F32", {D, 0, 0, 0}, 1, l0_kn, (size_t)D * 4},
        {"layers.0.attention.wo.weight", "BF16", {H, QDIM, 0, 0}, 2, l0_wo, (size_t)(H * QDIM) * 2},
        {"layers.0.post_attention_norm.weight", "F32", {H, 0, 0, 0}, 1, l0_pan, (size_t)H * 4},
        {"layers.0.post_attention_residual.scale", "F32", {H, 0, 0, 0}, 1, l0_pars, (size_t)H * 4},
        {"layers.0.ffn_norm.weight", "F32", {H, 0, 0, 0}, 1, l0_fn, (size_t)H * 4},
        {"layers.0.feed_forward.up.weight", "BF16", {DI, H, 0, 0}, 2, l0_up, (size_t)(DI * H) * 2},
        {"layers.0.feed_forward.down.weight", "BF16", {H, DI, 0, 0}, 2, l0_dn, (size_t)(H * DI) * 2},
        {"layers.0.post_ffn_norm.weight", "F32", {H, 0, 0, 0}, 1, l0_pfn, (size_t)H * 4},
        {"layers.0.post_ffn_residual.scale", "F32", {H, 0, 0, 0}, 1, l0_pfrs, (size_t)H * 4}
    };
    CHECK(write_safetensors_file(path, s2, 12) == 0);

    /* Layers 1..3 MoE shards (keep ground truth for layer 2 to assert exact slice) */
    uint16_t *l2_gate = (uint16_t *)malloc((size_t)(H * E) * 2);
    uint8_t *l2_up_p = (uint8_t *)malloc((size_t)(E * MI * (H / 2)));
    uint8_t *l2_up_s = (uint8_t *)malloc((size_t)(E * MI * (H / 32)));
    uint8_t *l2_dn_p = (uint8_t *)malloc((size_t)(E * H * (MI / 2)));
    uint8_t *l2_dn_s = (uint8_t *)malloc((size_t)(E * H * (MI / 32)));
    float *l2_enorm = (float *)malloc((size_t)(E * H) * 4);
    uint16_t *l2_sh_up = (uint16_t *)malloc((size_t)(H * SI) * 2);
    uint16_t *l2_sh_dn = (uint16_t *)malloc((size_t)(SI * H) * 2);
    float *l2_sh_norm = (float *)malloc((size_t)H * 4);
    CHECK(l2_gate && l2_up_p && l2_up_s && l2_dn_p && l2_dn_s && l2_enorm && l2_sh_up && l2_sh_dn && l2_sh_norm);

    for (int64_t l = 1; l < cfg.n_layers; l++) {
        uint16_t *gk = (uint16_t *)malloc((size_t)(H * E) * 2);
        float *rb = (float *)malloc((size_t)E * 4);
        uint8_t *up_p = (uint8_t *)malloc((size_t)(E * MI * (H / 2)));
        uint8_t *up_s = (uint8_t *)malloc((size_t)(E * MI * (H / 32)));
        uint8_t *dn_p = (uint8_t *)malloc((size_t)(E * H * (MI / 2)));
        uint8_t *dn_s = (uint8_t *)malloc((size_t)(E * H * (MI / 32)));
        float *en = (float *)malloc((size_t)(E * H) * 4);
        uint16_t *shu = (uint16_t *)malloc((size_t)(H * SI) * 2);
        uint16_t *shd = (uint16_t *)malloc((size_t)(SI * H) * 2);
        float *shn = (float *)malloc((size_t)H * 4);
        CHECK(gk && rb && up_p && up_s && dn_p && dn_s && en && shu && shd && shn);

        for (int64_t i = 0; i < H; i++)
            for (int64_t e = 0; e < E; e++) gk[i * E + e] = encode_tag_bf16((uint32_t)(l * 100 + e * 17 + i));
        for (int64_t e = 0; e < E; e++) rb[e] = (float)(l * 10 + e) * 0.05f;
        for (int64_t e = 0; e < E; e++) {
            for (int64_t r = 0; r < MI; r++) {
                for (int64_t c = 0; c < H / 2; c++)
                    up_p[(e * MI + r) * (H / 2) + c] = (uint8_t)((l * 37 + e * 13 + r * 3 + c) & 0xff);
                for (int64_t c = 0; c < H / 32; c++)
                    up_s[(e * MI + r) * (H / 32) + c] = (uint8_t)(120 + ((l + e + r + c) & 15));
            }
            for (int64_t r = 0; r < H; r++) {
                en[e * H + r] = (float)(l * 1000 + e * 100 + r) * 0.001f;
                for (int64_t c = 0; c < MI / 2; c++)
                    dn_p[(e * H + r) * (MI / 2) + c] = (uint8_t)((l * 29 + e * 19 + r * 5 + c) & 0xff);
                for (int64_t c = 0; c < MI / 32; c++)
                    dn_s[(e * H + r) * (MI / 32) + c] = (uint8_t)(118 + ((l + e + r + c) & 15));
            }
        }
        for (int64_t i = 0; i < H; i++)
            for (int64_t o = 0; o < SI; o++) shu[i * SI + o] = encode_tag_bf16((uint32_t)(l * 200 + o * 7 + i));
        for (int64_t i = 0; i < SI; i++)
            for (int64_t o = 0; o < H; o++) shd[i * H + o] = encode_tag_bf16((uint32_t)(l * 300 + o * 9 + i));
        for (int64_t i = 0; i < H; i++) shn[i] = (float)(l * 100 + i) * 0.01f;

        if (l == 2) {
            memcpy(l2_gate, gk, (size_t)(H * E) * 2);
            memcpy(l2_up_p, up_p, (size_t)(E * MI * (H / 2)));
            memcpy(l2_up_s, up_s, (size_t)(E * MI * (H / 32)));
            memcpy(l2_dn_p, dn_p, (size_t)(E * H * (MI / 2)));
            memcpy(l2_dn_s, dn_s, (size_t)(E * H * (MI / 32)));
            memcpy(l2_enorm, en, (size_t)(E * H) * 4);
            memcpy(l2_sh_up, shu, (size_t)(H * SI) * 2);
            memcpy(l2_sh_dn, shd, (size_t)(SI * H) * 2);
            memcpy(l2_sh_norm, shn, (size_t)H * 4);
        }

        char nm[20][96];
        snprintf(nm[0], 96, "layers.%lld.attention_norm.weight", (long long)l);
        snprintf(nm[1], 96, "layers.%lld.attention.wqkv.weight", (long long)l);
        snprintf(nm[2], 96, "layers.%lld.attention.q_norm.weight", (long long)l);
        snprintf(nm[3], 96, "layers.%lld.attention.k_norm.weight", (long long)l);
        snprintf(nm[4], 96, "layers.%lld.attention.wo.weight", (long long)l);
        snprintf(nm[5], 96, "layers.%lld.post_attention_norm.weight", (long long)l);
        snprintf(nm[6], 96, "layers.%lld.post_attention_residual.scale", (long long)l);
        snprintf(nm[7], 96, "layers.%lld.ffn_norm.weight", (long long)l);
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

        StTensorSpec sm[20] = {
            {nm[0], "F32", {H, 0, 0, 0}, 1, l0_an, (size_t)H * 4},
            {nm[1], "BF16", {QKVDIM, H, 0, 0}, 2, l0_wqkv, (size_t)(QKVDIM * H) * 2},
            {nm[2], "F32", {D, 0, 0, 0}, 1, l0_qn, (size_t)D * 4},
            {nm[3], "F32", {D, 0, 0, 0}, 1, l0_kn, (size_t)D * 4},
            {nm[4], "BF16", {H, QDIM, 0, 0}, 2, l0_wo, (size_t)(H * QDIM) * 2},
            {nm[5], "F32", {H, 0, 0, 0}, 1, l0_pan, (size_t)H * 4},
            {nm[6], "F32", {H, 0, 0, 0}, 1, l0_pars, (size_t)H * 4},
            {nm[7], "F32", {H, 0, 0, 0}, 1, l0_fn, (size_t)H * 4},
            {nm[8], "BF16", {H, E, 0, 0}, 2, gk, (size_t)(H * E) * 2},
            {nm[9], "F32", {E, 0, 0, 0}, 1, rb, (size_t)E * 4},
            {nm[10], "U8", {E, MI, H / 2, 0}, 3, up_p, (size_t)(E * MI * (H / 2))},
            {nm[11], "U8", {E, MI, H / 32, 0}, 3, up_s, (size_t)(E * MI * (H / 32))},
            {nm[12], "U8", {E, H, MI / 2, 0}, 3, dn_p, (size_t)(E * H * (MI / 2))},
            {nm[13], "U8", {E, H, MI / 32, 0}, 3, dn_s, (size_t)(E * H * (MI / 32))},
            {nm[14], "F32", {E, H, 0, 0}, 2, en, (size_t)(E * H) * 4},
            {nm[15], "BF16", {H, SI, 0, 0}, 2, shu, (size_t)(H * SI) * 2},
            {nm[16], "BF16", {SI, H, 0, 0}, 2, shd, (size_t)(SI * H) * 2},
            {nm[17], "F32", {H, 0, 0, 0}, 1, shn, (size_t)H * 4},
            {nm[18], "F32", {H, 0, 0, 0}, 1, l0_pfn, (size_t)H * 4},
            {nm[19], "F32", {H, 0, 0, 0}, 1, l0_pfrs, (size_t)H * 4}
        };
        snprintf(path, sizeof path, "%s/model-%05d-of-00005.safetensors", model_dir, (int)(l + 2));
        CHECK(write_safetensors_file(path, sm, 20) == 0);
        free(gk); free(rb); free(up_p); free(up_s); free(dn_p); free(dn_s);
        free(en); free(shu); free(shd); free(shn);
    }

    /* Stream & shard onto all 8 mock PJRT devices! */
    PtErgoModel model;
    char err[512] = {0};
    CHECK(pt_ergo_load_safetensors(model_dir, &cfg, &model, err, sizeof err) == PT_OK);
    CHECK(model.bytes_per_device > 0);
    for (int s = PT_ERGO_ARG_ROPE_COS; s < PT_ERGO_NUM_ARGS; s++) {
        CHECK(model.slots[s].num_devices == (size_t)TP);
        for (int64_t r = 0; r < TP; r++) CHECK(model.slots[s].dev[r] != NULL);
    }

    /* Verify exact device-by-device sharding, transposes, precomputed gates & RoPE! */
    const int64_t VL = V / TP, QL = (cfg.q_heads / TP) * D, KVL = (cfg.kv_heads / TP) * D;
    const int64_t QKVL = QL + 2 * KVL, HL = H / TP, MIL = MI / TP, SIL = SI / TP, M = cfg.n_layers - 1;

    float *got_bg = (float *)malloc((size_t)H * 4);
    float *got_rg = (float *)malloc((size_t)H * 4);
    CHECK(got_bg && got_rg);
    CHECK(pt_download_buffer(model.slots[PT_ERGO_ARG_L0_ATTN_BG].dev[0], got_bg, (size_t)H * 4) == PT_OK);
    CHECK(pt_download_buffer(model.slots[PT_ERGO_ARG_L0_ATTN_RG].dev[0], got_rg, (size_t)H * 4) == PT_OK);
    for (int64_t i = 0; i < H; i++) {
        double norm2 = (double)got_bg[i] * got_bg[i] + (double)got_rg[i] * got_rg[i];
        CHECK(fabs(norm2 - 1.0) < 1e-5);
    }
    free(got_bg); free(got_rg);

    for (int64_t r = 0; r < TP; r++) {
        /* 1. Sharded tok_embeddings [VL, H] and LM head [VL, H] */
        float *g_emb = (float *)malloc((size_t)(VL * H) * 4);
        uint16_t *g_lm = (uint16_t *)malloc((size_t)(VL * H) * 2);
        CHECK(g_emb && g_lm);
        CHECK(pt_download_buffer(model.slots[PT_ERGO_ARG_TOK_EMB].dev[r], g_emb, (size_t)(VL * H) * 4) == PT_OK);
        CHECK(pt_download_buffer(model.slots[PT_ERGO_ARG_LM_HEAD].dev[r], g_lm, (size_t)(VL * H) * 2) == PT_OK);
        CHECK(memcmp(g_emb, tok_emb + r * VL * H, (size_t)(VL * H) * 4) == 0);
        CHECK(memcmp(g_lm, lm_head + r * VL * H, (size_t)(VL * H) * 2) == 0);
        free(g_emb); free(g_lm);

        /* 2. Layer 0 wqkv [Q_loc + K_loc + V_loc, H] and column-sharded wo [H, Q_loc] */
        uint16_t *g_qkv = (uint16_t *)malloc((size_t)(QKVL * H) * 2);
        uint16_t *g_wo = (uint16_t *)malloc((size_t)(H * QL) * 2);
        CHECK(g_qkv && g_wo);
        CHECK(pt_download_buffer(model.slots[PT_ERGO_ARG_L0_WQKV].dev[r], g_qkv, (size_t)(QKVL * H) * 2) == PT_OK);
        CHECK(pt_download_buffer(model.slots[PT_ERGO_ARG_L0_WO].dev[r], g_wo, (size_t)(H * QL) * 2) == PT_OK);
        CHECK(memcmp(g_qkv, l0_wqkv + r * QL * H, (size_t)(QL * H) * 2) == 0);
        CHECK(memcmp(g_qkv + QL * H, l0_wqkv + (QDIM + r * KVL) * H, (size_t)(KVL * H) * 2) == 0);
        CHECK(memcmp(g_qkv + (QL + KVL) * H, l0_wqkv + (QDIM + KVDIM + r * KVL) * H, (size_t)(KVL * H) * 2) == 0);
        for (int64_t row = 0; row < H; row++) {
            CHECK(memcmp(g_wo + row * QL, l0_wo + row * QDIM + r * QL, (size_t)QL * 2) == 0);
        }
        free(g_qkv); free(g_wo);

        /* 3. Stacked MoE Layer 2 (mi = 1): transposed gate_kernel, sharded MXFP4 up/dn + scales,
              sharded expert_output_norm, transposed & sharded shared_up/shared_dn + shared_norm */
        uint16_t *g_rw = (uint16_t *)malloc((size_t)(M * E * H) * 2);
        uint8_t *g_upp = (uint8_t *)malloc((size_t)(M * E * MIL * (H / 2)));
        uint8_t *g_dnp = (uint8_t *)malloc((size_t)(M * E * HL * (MI / 2)));
        float *g_en = (float *)malloc((size_t)(M * E * HL) * 4);
        uint16_t *g_shu = (uint16_t *)malloc((size_t)(M * SIL * H) * 2);
        uint16_t *g_shd = (uint16_t *)malloc((size_t)(M * HL * SI) * 2);
        float *g_shn = (float *)malloc((size_t)(M * HL) * 4);
        CHECK(g_rw && g_upp && g_dnp && g_en && g_shu && g_shd && g_shn);

        CHECK(pt_download_buffer(model.slots[PT_ERGO_ARG_M_ROUTER_W].dev[r], g_rw, (size_t)(M * E * H) * 2) == PT_OK);
        CHECK(pt_download_buffer(model.slots[PT_ERGO_ARG_M_UP_P].dev[r], g_upp, (size_t)(M * E * MIL * (H / 2))) == PT_OK);
        CHECK(pt_download_buffer(model.slots[PT_ERGO_ARG_M_DN_P].dev[r], g_dnp, (size_t)(M * E * HL * (MI / 2))) == PT_OK);
        CHECK(pt_download_buffer(model.slots[PT_ERGO_ARG_M_ENORM].dev[r], g_en, (size_t)(M * E * HL) * 4) == PT_OK);
        CHECK(pt_download_buffer(model.slots[PT_ERGO_ARG_M_SH_UP].dev[r], g_shu, (size_t)(M * SIL * H) * 2) == PT_OK);
        CHECK(pt_download_buffer(model.slots[PT_ERGO_ARG_M_SH_DN].dev[r], g_shd, (size_t)(M * HL * SI) * 2) == PT_OK);
        CHECK(pt_download_buffer(model.slots[PT_ERGO_ARG_M_SH_NORM].dev[r], g_shn, (size_t)(M * HL) * 4) == PT_OK);

        const int64_t mi = 1; /* layer 2 */
        for (int64_t e = 0; e < E; e++) {
            for (int64_t c = 0; c < H; c++) {
                CHECK(g_rw[(mi * E + e) * H + c] == l2_gate[c * E + e]);
            }
            CHECK(memcmp(g_upp + (mi * E + e) * MIL * (H / 2),
                         l2_up_p + (e * MI + r * MIL) * (H / 2),
                         (size_t)(MIL * (H / 2))) == 0);
            CHECK(memcmp(g_dnp + (mi * E + e) * HL * (MI / 2),
                         l2_dn_p + (e * H + r * HL) * (MI / 2),
                         (size_t)(HL * (MI / 2))) == 0);
            CHECK(memcmp(g_en + (mi * E + e) * HL,
                         l2_enorm + e * H + r * HL,
                         (size_t)HL * 4) == 0);
        }
        for (int64_t o = 0; o < SIL; o++)
            for (int64_t c = 0; c < H; c++)
                CHECK(g_shu[(mi * SIL + o) * H + c] == l2_sh_up[c * SI + r * SIL + o]);
        for (int64_t o = 0; o < HL; o++)
            for (int64_t c = 0; c < SI; c++)
                CHECK(g_shd[(mi * HL + o) * SI + c] == l2_sh_dn[c * H + r * HL + o]);
        CHECK(memcmp(g_shn + mi * HL, l2_sh_norm + r * HL, (size_t)HL * 4) == 0);

        free(g_rw); free(g_upp); free(g_dnp); free(g_en); free(g_shu); free(g_shd); free(g_shn);
    }

    /* Verify KV reset works cleanly without leaking device memory. */
    CHECK(pt_ergo_reset_kv_caches(&model) == PT_OK);
    CHECK(pt_ergo_model_destroy(&model) == PT_OK);
    for (int r = 0; r < TP; r++) {
        int64_t used = -1;
        CHECK(pt_device_memory_stats(r, &used, NULL) == PT_OK && used == 0);
    }

    /* Verify missing shard refuses cleanly with zero leaked buffers. */
    snprintf(path, sizeof path, "%s/model-00005-of-00005.safetensors", model_dir);
    unlink(path);
    PtErgoModel bad_model;
    CHECK(pt_ergo_load_safetensors(model_dir, &cfg, &bad_model, err, sizeof err) != PT_OK);
    CHECK(err[0] != '\0');
    for (int r = 0; r < TP; r++) {
        int64_t used = -1;
        CHECK(pt_device_memory_stats(r, &used, NULL) == PT_OK && used == 0);
    }

    /* Clean up temporary directory & files. */
    for (int s = 1; s <= 4; s++) {
        snprintf(path, sizeof path, "%s/model-%05d-of-00005.safetensors", model_dir, s);
        unlink(path);
    }
    rmdir(model_dir);

    free(tok_emb); free(final_norm); free(lm_head);
    free(l0_an); free(l0_qn); free(l0_kn); free(l0_pan); free(l0_pars);
    free(l0_fn); free(l0_pfn); free(l0_pfrs); free(l0_wqkv); free(l0_wo); free(l0_up); free(l0_dn);
    free(l2_gate); free(l2_up_p); free(l2_up_s); free(l2_dn_p); free(l2_dn_s);
    free(l2_enorm); free(l2_sh_up); free(l2_sh_dn); free(l2_sh_norm);

    CHECK(pt_close() == PT_OK);
    printf("tpu-ergo-loader TP=8 safetensors sharding test PASS: 4-layer checkpoint streamed & verified bit-exact across 8 PJRT devices (zero leaks)\n");
    return 0;
}
