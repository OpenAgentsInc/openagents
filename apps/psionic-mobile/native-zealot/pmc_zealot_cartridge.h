/* Firm reason: 5 (In-process C11 + ARM64 NEON ZCT1 v2 Cartridge loader, #authority admission via
   zc_admit_cartridge, and surgical L04..L14 Q/O LoRA solo & superposed forward pass for
   apps/psionic-mobile; linked strictly into the main app target and never into extensions). */
#ifndef PSIONIC_MOBILE_PMC_ZEALOT_CARTRIDGE_H
#define PSIONIC_MOBILE_PMC_ZEALOT_CARTRIDGE_H

#include <dirent.h>

#define PMC_ZG_MAX_CARTRIDGES 8
#define PMC_ZG_MAX_SLOTS      128

static const char *PMC_ZG_ROUTE_LABELS[3] = {
    "FAST_LOCAL", "MEDIUM_EDIT", "DEEP_FRONTIER"
};
static const char *PMC_ZG_VERIFY_LABELS[3] = {
    "VERIFIED", "UNVERIFIED", "FAILED"
};
static const char *PMC_ZG_META_ATTN_LABELS[4] = {
    "OMIT", "SUMMARIZE", "KEEP_HEADER", "VERBATIM"
};
static const char *PMC_ZG_FLAG_SEC_LABELS[7] = {
    "CLEAN", "SQLI", "CMDI", "PATH_TRAV", "SECRET", "SSRF", "AUTH_BYPASS"
};

/* Canonical SHA-256 of frozen OpenAgents/zealot-base-96m-v1 EMA trunk weights */
static const char *PMC_ZG_DEFAULT_BASE_TRUNK_SHA256_HEX =
    "47da13a849d5fa112ad43d65ac15fa838997f98d35872ebe944f4a7b19e5c78b";

typedef struct {
    const uint8_t *mmap_base;
    size_t         mmap_bytes;
    int            mmap_fd;
    Zq8Hdr         hdr;
    const int8_t  *emb_codes;
    const float   *emb_scales;
    ZgLayerPtrs    layers[16];
    const float   *final_norm;
    float          inv_freq[32];
    int            loaded;
    char           path[4096];
} PmcZgBaseTrunk;

typedef struct {
    int    has_q;
    int    has_o;
    int    rank_q;
    int    rank_o;
    float *aq; /* [rank_q, 768] */
    float *bq; /* [768, rank_q] (lora_scale pre-folded in ZCT1) */
    float *ao; /* [rank_o, 768] */
    float *bo; /* [768, rank_o] (lora_scale pre-folded in ZCT1) */
} PmcZgCartLoraLayer;

typedef struct {
    char               id[65];
    char               path[4096];
    char               sha256_hex[65];
    char               head_topo[32];
    int                head_rows;
    int                n_lora_slices;
    int                lora_rank;
    double             t_cal;
    double             q_alpha;
    size_t             zct1_bytes;
    int                admitted;
    PmcZgCartLoraLayer lora[16];
    float             *w_head; /* [head_rows, 768] */
    float             *b_head; /* [head_rows] */
} PmcZgCartridge;

typedef struct {
    PmcZgBaseTrunk base_trunk;
    uint8_t        bpe_sha256[32];
    uint8_t        expected_trunk_sha256[32];
    PmcZgCartridge items[PMC_ZG_MAX_CARTRIDGES];
    int            count;
} PmcZgCartridgeBank;

static int pmc_zg_hex64_to_bytes32(const char *hex, uint8_t out[32]) {
    if (!hex || strlen(hex) != 64) return 0;
    for (int i = 0; i < 32; i++) {
        int hi = -1, lo = -1;
        char c0 = hex[2 * i], c1 = hex[2 * i + 1];
        if (c0 >= '0' && c0 <= '9') hi = c0 - '0';
        else if (c0 >= 'a' && c0 <= 'f') hi = 10 + (c0 - 'a');
        else if (c0 >= 'A' && c0 <= 'F') hi = 10 + (c0 - 'A');
        if (c1 >= '0' && c1 <= '9') lo = c1 - '0';
        else if (c1 >= 'a' && c1 <= 'f') lo = 10 + (c1 - 'a');
        else if (c1 >= 'A' && c1 <= 'F') lo = 10 + (c1 - 'A');
        if (hi < 0 || lo < 0) return 0;
        out[i] = (uint8_t)((hi << 4) | lo);
    }
    return 1;
}

static void pmc_zg_bytes32_to_hex64(const uint8_t in[32], char out[65]) {
    static const char *H = "0123456789abcdef";
    for (int i = 0; i < 32; i++) {
        out[2 * i]     = H[(in[i] >> 4) & 0xF];
        out[2 * i + 1] = H[in[i] & 0xF];
    }
    out[64] = '\0';
}

static int pmc_zg_f32_any_nonzero(const float *m, size_t n) {
    if (!m) return 0;
    for (size_t i = 0; i < n; i++) {
        if (m[i] != 0.0f) return 1;
    }
    return 0;
}

static float *pmc_zg_dequant_q8_matrix(const uint8_t *blob, int64_t sc_off, int64_t cd_off, int rows, int cols) {
    float *out = (float *)malloc((size_t)rows * (size_t)cols * sizeof(float));
    if (!out) return NULL;
    const float  *scales = (const float *)(blob + sc_off);
    const int8_t *codes  = (const int8_t *)(blob + cd_off);
    for (int r = 0; r < rows; r++) {
        float sc = scales[r];
        const int8_t *cr = codes + (size_t)r * (size_t)cols;
        float *dr = out + (size_t)r * (size_t)cols;
        for (int c = 0; c < cols; c++) dr[c] = (float)cr[c] * sc;
    }
    return out;
}

static int pmc_zg_load_base_trunk(PmcZgBaseTrunk *bt, const char *zq8_path) {
    memset(bt, 0, sizeof(*bt));
    bt->mmap_fd = -1;
    if (!zq8_path || !zq8_path[0]) return -1;

    struct stat st;
    int fd = open(zq8_path, O_RDONLY);
    if (fd < 0 || fstat(fd, &st) != 0) { if (fd >= 0) close(fd); return -1; }
    coax_t_FeZealotSpec sp;
    coax_default_t_FeZealotSpec(&sp);
    if ((int64_t)st.st_size != fe_zealot_q8_bytes(sp, 27)) { close(fd); return -1; }

    void *p = mmap(NULL, (size_t)st.st_size, PROT_READ, MAP_PRIVATE, fd, 0);
    if (p == MAP_FAILED) { close(fd); return -1; }
    bt->mmap_base  = (const uint8_t *)p;
    bt->mmap_bytes = (size_t)st.st_size;
    bt->mmap_fd    = fd;

    memcpy(&bt->hdr, bt->mmap_base, 64);
    if (memcmp(bt->hdr.magic, "ZQ8V0001", 8) != 0 || bt->hdr.vocab_size != 32768 ||
        bt->hdr.d_model != 768 || bt->hdr.n_layers != 16 || bt->hdr.head_rows != 27) {
        munmap((void *)bt->mmap_base, bt->mmap_bytes);
        close(bt->mmap_fd);
        memset(bt, 0, sizeof(*bt));
        bt->mmap_fd = -1;
        return -1;
    }

    size_t cur = 64;
    bt->emb_codes  = (const int8_t *)(bt->mmap_base + cur); cur += 32768ULL * 768ULL;
    bt->emb_scales = (const float  *)(bt->mmap_base + cur); cur += 32768ULL * sizeof(float);
    for (int l = 0; l < 16; l++) {
        bt->layers[l].norms    = (const float  *)(bt->mmap_base + cur); cur += 1666ULL * sizeof(float);
        bt->layers[l].scales   = (const float  *)(bt->mmap_base + cur); cur += 5132ULL * sizeof(float);
        const int8_t *cd       = (const int8_t *)(bt->mmap_base + cur); cur += 4334592ULL;
        bt->layers[l].wqkv_i8  = cd;
        bt->layers[l].wo_i8    = cd + 1024ULL * 768ULL;
        bt->layers[l].wgate_i8 = cd + 1792ULL * 768ULL;
        bt->layers[l].wffgu_i8 = cd + 1804ULL * 768ULL;
        bt->layers[l].wfd_i8   = cd + 4364ULL * 768ULL;
    }
    bt->final_norm = (const float *)(bt->mmap_base + cur);
    for (int k = 0; k < 32; k++) {
        bt->inv_freq[k] = 1.0f / powf(bt->hdr.rope_theta, (float)(2 * k) / 64.0f);
    }
    snprintf(bt->path, sizeof(bt->path), "%s", zq8_path);
    bt->loaded = 1;
    return 0;
}

static void pmc_zg_cartridge_free(PmcZgCartridge *c) {
    for (int l = 0; l < 16; l++) {
        free(c->lora[l].aq);
        free(c->lora[l].bq);
        free(c->lora[l].ao);
        free(c->lora[l].bo);
    }
    free(c->w_head);
    free(c->b_head);
    memset(c, 0, sizeof(*c));
}

static void pmc_zg_cartridge_bank_free(PmcZgCartridgeBank *bank) {
    if (!bank) return;
    for (int i = 0; i < bank->count; i++) pmc_zg_cartridge_free(&bank->items[i]);
    bank->count = 0;
    if (bank->base_trunk.mmap_base && bank->base_trunk.mmap_bytes > 0) {
        munmap((void *)bank->base_trunk.mmap_base, bank->base_trunk.mmap_bytes);
    }
    if (bank->base_trunk.mmap_fd >= 0) close(bank->base_trunk.mmap_fd);
    memset(&bank->base_trunk, 0, sizeof(bank->base_trunk));
    bank->base_trunk.mmap_fd = -1;
}

static void pmc_zg_cartridge_bank_init(
    PmcZgCartridgeBank *bank,
    const char *bpe_sha_hex,
    const char *trunk_sha_hex
) {
    memset(bank, 0, sizeof(*bank));
    bank->base_trunk.mmap_fd = -1;
    if (!bpe_sha_hex || !pmc_zg_hex64_to_bytes32(bpe_sha_hex, bank->bpe_sha256)) {
        pmc_zg_hex64_to_bytes32(pmc_zealot_expected_zbpe_sha256(), bank->bpe_sha256);
    }
    if (!trunk_sha_hex || !pmc_zg_hex64_to_bytes32(trunk_sha_hex, bank->expected_trunk_sha256)) {
        pmc_zg_hex64_to_bytes32(PMC_ZG_DEFAULT_BASE_TRUNK_SHA256_HEX, bank->expected_trunk_sha256);
    }
}

static int pmc_zg_cartridge_mount_file(PmcZgCartridgeBank *bank, const char *zct1_path) {
    if (!bank || !zct1_path || bank->count >= PMC_ZG_MAX_CARTRIDGES) return -1;
    FILE *fp = fopen(zct1_path, "rb");
    if (!fp) return -1;
    fseek(fp, 0, SEEK_END);
    long sz = ftell(fp);
    fseek(fp, 0, SEEK_SET);
    if (sz < 256 || sz > 16 * 1024 * 1024) { fclose(fp); return -1; }
    uint8_t *blob = (uint8_t *)malloc((size_t)sz);
    if (!blob || fread(blob, 1, (size_t)sz, fp) != (size_t)sz) { fclose(fp); free(blob); return -1; }
    fclose(fp);

    coax_t_FeZealotSpec sp;
    coax_default_t_FeZealotSpec(&sp);
    coax_a32_u8 exp_trunk, exp_bpe;
    memcpy(exp_trunk.e, bank->expected_trunk_sha256, 32);
    memcpy(exp_bpe.e, bank->bpe_sha256, 32);

    coax_t_ZealotCartridgeV1 *vc = (coax_t_ZealotCartridgeV1 *)calloc(1, sizeof(coax_t_ZealotCartridgeV1));
    if (!vc) { free(blob); return -1; }
    coax_t_ZcStatus st = zc_admit_cartridge(
        (coax_rv_u8){blob, (int64_t)sz},
        sp,
        exp_trunk,
        exp_bpe,
        (coax_v_t_ZealotCartridgeV1){vc, 1}
    );
    if (st != COAX_ZcStatus_ok) {
        free(vc);
        free(blob);
        return -1;
    }

    char cid[65];
    memset(cid, 0, sizeof(cid));
    int clen = (int)vc->cartridge_id_len;
    if (clen > 64) clen = 64;
    memcpy(cid, vc->cartridge_id.e, (size_t)clen);
    for (int i = 0; i < bank->count; i++) {
        if (strcmp(bank->items[i].id, cid) == 0) {
            free(vc);
            free(blob);
            return 0;
        }
    }

    PmcZgCartridge *dst = &bank->items[bank->count];
    memset(dst, 0, sizeof(*dst));
    snprintf(dst->id, sizeof(dst->id), "%s", cid);
    snprintf(dst->path, sizeof(dst->path), "%s", zct1_path);
    dst->head_rows     = (int)vc->head_rows;
    dst->n_lora_slices = (int)vc->n_lora_slices;
    dst->t_cal         = vc->calibration.t_cal > 0.05 ? vc->calibration.t_cal : 1.0;
    dst->q_alpha       = vc->calibration.q_alpha;
    dst->zct1_bytes    = (size_t)sz;
    dst->admitted      = 1;

    uint8_t sha[32] = {0};
    zc_sha256_bytes((coax_rv_u8){blob, (int64_t)sz}, (coax_v_u8){sha, 32});
    pmc_zg_bytes32_to_hex64(sha, dst->sha256_hex);

    if (dst->head_rows == 1) snprintf(dst->head_topo, sizeof(dst->head_topo), "cand_binary");
    else if (dst->head_rows == 7) snprintf(dst->head_topo, sizeof(dst->head_topo), "line_7class");
    else if (dst->head_rows == 4) snprintf(dst->head_topo, sizeof(dst->head_topo), "line_4class");
    else if (dst->head_rows == 24) snprintf(dst->head_topo, sizeof(dst->head_topo), "token_crf15_punct9");
    else snprintf(dst->head_topo, sizeof(dst->head_topo), "cls_3class");

    for (int s = 0; s < (int)vc->n_lora_slices; s++) {
        coax_t_ZcLoraSliceDesc sd = vc->lora_slices.e[s];
        int l = (int)sd.layer;
        int rk = (int)sd.rank;
        if (l < 0 || l >= 16 || rk <= 0) continue;
        if (dst->lora_rank == 0) dst->lora_rank = rk;
        if (sd.target == COAX_ZcLoraTarget_w_qkv) {
            dst->lora[l].rank_q = rk;
            dst->lora[l].aq     = pmc_zg_dequant_q8_matrix(blob, sd.a_scales_off, sd.a_codes_off, rk, 768);
            dst->lora[l].bq     = pmc_zg_dequant_q8_matrix(blob, sd.b_scales_off, sd.b_codes_off, 768, rk);
            dst->lora[l].has_q  = pmc_zg_f32_any_nonzero(dst->lora[l].bq, (size_t)768 * (size_t)rk);
        } else if (sd.target == COAX_ZcLoraTarget_w_o) {
            dst->lora[l].rank_o = rk;
            dst->lora[l].ao     = pmc_zg_dequant_q8_matrix(blob, sd.a_scales_off, sd.a_codes_off, rk, 768);
            dst->lora[l].bo     = pmc_zg_dequant_q8_matrix(blob, sd.b_scales_off, sd.b_codes_off, 768, rk);
            dst->lora[l].has_o  = pmc_zg_f32_any_nonzero(dst->lora[l].bo, (size_t)768 * (size_t)rk);
        }
    }

    dst->w_head = pmc_zg_dequant_q8_matrix(blob, vc->head_scales1_off, vc->head_codes1_off, dst->head_rows, 768);
    dst->b_head = (float *)malloc((size_t)dst->head_rows * sizeof(float));
    if (dst->b_head) {
        memcpy(dst->b_head, blob + vc->head_bias_off, (size_t)dst->head_rows * sizeof(float));
    }

    free(vc);
    free(blob);
    bank->count++;
    return 0;
}

static int pmc_zg_str_ends_with(const char *s, const char *suf) {
    size_t sl = strlen(s), fl = strlen(suf);
    return sl >= fl && strcmp(s + sl - fl, suf) == 0;
}

static int pmc_zg_cmp_path_str(const void *a, const void *b) {
    return strcmp(*(const char *const *)a, *(const char *const *)b);
}

static int pmc_zg_cartridge_mount_dir(PmcZgCartridgeBank *bank, const char *dir_path) {
    if (!bank || !dir_path || !dir_path[0]) return 0;
    DIR *dp = opendir(dir_path);
    if (!dp) return 0;
    char *paths[64];
    int n_paths = 0;

    struct dirent *de;
    while ((de = readdir(dp)) != NULL && n_paths < 64) {
        if (de->d_name[0] == '.') continue;
        char full[4096];
        snprintf(full, sizeof(full), "%s/%s", dir_path, de->d_name);
        struct stat st;
        if (stat(full, &st) != 0) continue;
        if (S_ISREG(st.st_mode) && pmc_zg_str_ends_with(de->d_name, ".zct1")) {
            paths[n_paths++] = strdup(full);
        } else if (S_ISDIR(st.st_mode)) {
            DIR *sub = opendir(full);
            if (!sub) continue;
            struct dirent *sde;
            while ((sde = readdir(sub)) != NULL && n_paths < 64) {
                if (sde->d_name[0] == '.') continue;
                if (!pmc_zg_str_ends_with(sde->d_name, ".zct1")) continue;
                char sfull[4096];
                snprintf(sfull, sizeof(sfull), "%s/%s", full, sde->d_name);
                paths[n_paths++] = strdup(sfull);
            }
            closedir(sub);
        }
    }
    closedir(dp);

    qsort(paths, (size_t)n_paths, sizeof(char *), pmc_zg_cmp_path_str);
    int mounted = 0;
    for (int i = 0; i < n_paths; i++) {
        if (pmc_zg_cartridge_mount_file(bank, paths[i]) == 0) mounted++;
        free(paths[i]);
    }
    return mounted;
}

static const PmcZgCartridge *pmc_zg_cartridge_find(const PmcZgCartridgeBank *bank, const char *name) {
    if (!bank || !name || !name[0]) return NULL;
    for (int i = 0; i < bank->count; i++) {
        if (strcmp(bank->items[i].id, name) == 0) return &bank->items[i];
    }
    for (int i = 0; i < bank->count; i++) {
        if (strstr(bank->items[i].id, name) != NULL) return &bank->items[i];
    }
    if (strcmp(name, "flag_sec") == 0) return pmc_zg_cartridge_find(bank, "flag-sec");
    if (strcmp(name, "meta_attn") == 0) return pmc_zg_cartridge_find(bank, "meta-attn");
    if (strcmp(name, "turn_route") == 0) return pmc_zg_cartridge_find(bank, "route");
    if (strcmp(name, "verification") == 0) return pmc_zg_cartridge_find(bank, "verify");
    if (strcmp(name, "dictation_clean") == 0) return pmc_zg_cartridge_find(bank, "dictation-clean");
    return NULL;
}

static const char *const *pmc_zg_cartridge_labels(const PmcZgCartridge *c, int *out_n) {
    if (strstr(c->id, "route"))    { *out_n = 3; return PMC_ZG_ROUTE_LABELS; }
    if (strstr(c->id, "verify"))   { *out_n = 3; return PMC_ZG_VERIFY_LABELS; }
    if (strstr(c->id, "meta-attn")){ *out_n = 4; return PMC_ZG_META_ATTN_LABELS; }
    if (strstr(c->id, "flag-sec")) { *out_n = 7; return PMC_ZG_FLAG_SEC_LABELS; }
    *out_n = 0;
    return NULL;
}

/* Apply surgical rank-R LoRA delta: out[t, 0..767] += (in[t] @ A^T) @ B^T
   (B already contains lora_scale from ZCT1 export). */
static void pmc_zg_apply_lora_delta_f32(
    const float *in, int in_stride,
    float *out, int out_stride,
    const float *a_mat, const float *b_mat,
    int T, int R
) {
    const int D = 768;
    float u[32];
    if (R > 32) R = 32;
    for (int t = 0; t < T; t++) {
        const float *xr = in + (size_t)t * (size_t)in_stride;
        float *yr = out + (size_t)t * (size_t)out_stride;
        for (int r = 0; r < R; r++) {
            const float *ar = a_mat + (size_t)r * D;
#if defined(__ARM_NEON) || defined(__ARM_NEON__)
            float32x4_t acc0 = vdupq_n_f32(0), acc1 = vdupq_n_f32(0);
            for (int d = 0; d < D; d += 8) {
                acc0 = vfmaq_f32(acc0, vld1q_f32(xr + d),     vld1q_f32(ar + d));
                acc1 = vfmaq_f32(acc1, vld1q_f32(xr + d + 4), vld1q_f32(ar + d + 4));
            }
            u[r] = vaddvq_f32(vaddq_f32(acc0, acc1));
#else
            float s = 0.0f;
            for (int d = 0; d < D; d++) s += xr[d] * ar[d];
            u[r] = s;
#endif
        }
        for (int d = 0; d < D; d++) {
            const float *br = b_mat + (size_t)d * R;
            float s = 0.0f;
            for (int r = 0; r < R; r++) s += u[r] * br[r];
            yr[d] += s;
        }
    }
}

/* Forward pass through frozen trunk (`base_trunk` when present, else `m`) with `n_active`
   ZCT1 cartridges' surgical L04..L14 Q/O LoRA deltas superposed, returning post-final-RMSNorm
   hidden states `out_xn[T, 768]`. */
static int pmc_zg_forward_cartridges_xn_ex(
    const ZgMobileModel *m,
    const PmcZgCartridgeBank *bank,
    const PmcZgCartridge *const *active_carts,
    int n_active,
    const int32_t *toks, const int32_t *docs, const int32_t *cnds, const int32_t *pos,
    int T, int state_len,
    int ffn_dim,
    float *out_xn
) {
    if (T < 1 || T > ZG_MAX_SEQ) return -1;
    const int D = 768, KV = 128;
    const int F = (ffn_dim == 640) ? 640 : 1280;
    const int use_bt = (bank && bank->base_trunk.loaded);
    const int8_t  *emb_codes  = use_bt ? bank->base_trunk.emb_codes  : m->emb_codes;
    const float   *emb_scales = use_bt ? bank->base_trunk.emb_scales : m->emb_scales;
    const ZgLayerPtrs *layers = use_bt ? bank->base_trunk.layers     : m->layers;
    const float   *final_norm = use_bt ? bank->base_trunk.final_norm : m->final_norm;
    const float   *inv_freq   = use_bt ? bank->base_trunk.inv_freq   : m->inv_freq;
    const Zq8Hdr  *hdr        = use_bt ? &bank->base_trunk.hdr       : &m->hdr;

    float  *x      = (float  *)malloc((size_t)T * D * sizeof(float));
    float  *hn_f32 = (float  *)malloc((size_t)T * D * sizeof(float));
    float  *x0_kv  = (float  *)malloc((size_t)T * KV * sizeof(float));
    float  *qkv    = (float  *)malloc((size_t)T * 1024 * sizeof(float));
    float  *gate12 = (float  *)malloc((size_t)T * 12 * sizeof(float));
    float  *att_o  = (float  *)malloc((size_t)T * D * sizeof(float));
    float  *ffgu   = (float  *)malloc((size_t)T * 2560 * sizeof(float));
    float  *ff_act = (float  *)malloc((size_t)T * F * sizeof(float));
    int8_t *act_i8 = (int8_t *)malloc((size_t)T * F);
    float  *act_sc = (float  *)malloc((size_t)T * sizeof(float));
    float  *cs_tab = (float  *)malloc((size_t)T * 32 * sizeof(float));
    float  *sn_tab = (float  *)malloc((size_t)T * 32 * sizeof(float));
    if (!x || !hn_f32 || !x0_kv || !qkv || !gate12 || !att_o || !ffgu || !ff_act || !act_i8 || !act_sc || !cs_tab || !sn_tab) {
        free(x); free(hn_f32); free(x0_kv); free(qkv); free(gate12); free(att_o);
        free(ffgu); free(ff_act); free(act_i8); free(act_sc); free(cs_tab); free(sn_tab);
        return -1;
    }

    for (int t = 0; t < T; t++) {
        int32_t id = toks[t];
        float sc = (id >= 0 && id < 32768) ? emb_scales[id] : 0.0f;
        const int8_t *ec = (id >= 0 && id < 32768) ? (emb_codes + (size_t)id * D) : emb_codes;
        for (int d = 0; d < D; d++) {
            float v = (id >= 0 && id < 32768) ? ((float)ec[d] * sc) : 0.0f;
            x[(size_t)t * D + d] = v;
            if (d < KV) x0_kv[(size_t)t * KV + d] = v;
        }
        for (int k = 0; k < 32; k++) {
            float ang = (float)pos[t] * inv_freq[k];
            cs_tab[t * 32 + k] = cosf(ang);
            sn_tab[t * 32 + k] = sinf(ang);
        }
    }

    int single_state_doc = (state_len > 0 && docs[0] > 0 && docs[0] == docs[state_len - 1] && cnds[0] == 0 && cnds[state_len - 1] == 0);

    for (int l = 0; l < 16; l++) {
        const ZgLayerPtrs *lp = &layers[l];
        const float *rms_a = lp->norms + 0, *rms_f = lp->norms + 768;
        const float *rms_q = lp->norms + 1536, *rms_k = lp->norms + 1600;
        float x0_alpha = lp->norms[1664];
        int is_glb = (l >= 3 && (l % 4) == 3) ? 1 : 0;

        int any_q_lora = 0, any_o_lora = 0;
        for (int ci = 0; ci < n_active; ci++) {
            if (active_carts[ci]->lora[l].has_q) any_q_lora = 1;
            if (active_carts[ci]->lora[l].has_o) any_o_lora = 1;
        }

        if (any_q_lora) {
            for (int t = 0; t < T; t++) {
                const float *xr = x + (size_t)t * D;
                float *hr = hn_f32 + (size_t)t * D;
                float sq = 0.0f;
                for (int i = 0; i < D; i++) sq += xr[i] * xr[i];
                float inv = 1.0f / sqrtf(sq * (1.0f / (float)D) + hdr->eps);
                for (int i = 0; i < D; i++) hr[i] = xr[i] * inv * rms_a[i];
                zg_quant_row_i8(hr, D, act_i8 + (size_t)t * D, act_sc + t);
            }
        } else {
            for (int t = 0; t < T; t++) {
                zg_rmsnorm_quant_row_i8(x + (size_t)t * D, rms_a, hdr->eps, D, act_i8 + (size_t)t * D, act_sc + t);
            }
        }

        zg_cpu_gemm_i8(act_i8, act_sc, lp->wqkv_i8,  lp->scales + 0,    qkv,    T, 1024, D, 0);
        zg_cpu_gemm_i8(act_i8, act_sc, lp->wgate_i8, lp->scales + 1792, gate12, T, 12,   D, 0);

        if (any_q_lora) {
            for (int ci = 0; ci < n_active; ci++) {
                const PmcZgCartLoraLayer *ll = &active_carts[ci]->lora[l];
                if (ll->has_q && ll->aq && ll->bq) {
                    pmc_zg_apply_lora_delta_f32(hn_f32, D, qkv, 1024, ll->aq, ll->bq, T, ll->rank_q);
                }
            }
        }

        for (int t = 0; t < T; t++) {
            float *row = qkv + (size_t)t * 1024;
            const float *cs = cs_tab + t * 32;
            const float *sn = sn_tab + t * 32;
            for (int h = 0; h < 14; h++) {
                float *hv = row + h * 64;
                const float *gn = (h < 12) ? rms_q : rms_k;
                float sq = 0.0f;
                for (int d = 0; d < 64; d++) sq += hv[d] * hv[d];
                float inv = 1.0f / sqrtf(sq * (1.0f / 64.0f) + hdr->eps);
                for (int k = 0; k < 32; k++) {
                    float v0 = hv[2 * k] * inv * gn[2 * k];
                    float v1 = hv[2 * k + 1] * inv * gn[2 * k + 1];
                    hv[2 * k]     = v0 * cs[k] - v1 * sn[k];
                    hv[2 * k + 1] = v0 * sn[k] + v1 * cs[k];
                }
            }
            float *vv = row + 896;
            const float *x0r = x0_kv + (size_t)t * KV;
            for (int d = 0; d < KV; d++) vv[d] += x0_alpha * x0r[d];
        }

        ZgAttnCtx actx = {qkv, gate12, docs, cnds, pos, att_o, T, state_len, (int)hdr->window, is_glb, single_state_doc};
        zg_parallel_run((T >= 32) ? 4 : 1, zg_attn_worker, &actx);

        for (int t = 0; t < T; t++) {
            zg_quant_row_i8(att_o + (size_t)t * D, D, act_i8 + (size_t)t * D, act_sc + t);
        }
        zg_cpu_gemm_i8(act_i8, act_sc, lp->wo_i8, lp->scales + 1024, x, T, D, D, 1);

        if (any_o_lora) {
            for (int ci = 0; ci < n_active; ci++) {
                const PmcZgCartLoraLayer *ll = &active_carts[ci]->lora[l];
                if (ll->has_o && ll->ao && ll->bo) {
                    pmc_zg_apply_lora_delta_f32(att_o, D, x, D, ll->ao, ll->bo, T, ll->rank_o);
                }
            }
        }

        for (int t = 0; t < T; t++) {
            zg_rmsnorm_quant_row_i8(x + (size_t)t * D, rms_f, hdr->eps, D, act_i8 + (size_t)t * D, act_sc + t);
        }
        if (F == 640) {
            zg_cpu_gemm_i8(act_i8, act_sc, lp->wffgu_i8, lp->scales + 1804, ffgu, T, 640, D, 0);
            zg_cpu_gemm_i8(act_i8, act_sc, lp->wffgu_i8 + 1280ULL * D, lp->scales + 1804 + 1280, ffgu + (size_t)T * 640, T, 640, D, 0);
        } else {
            zg_cpu_gemm_i8(act_i8, act_sc, lp->wffgu_i8, lp->scales + 1804, ffgu, T, 2560, D, 0);
        }
        for (int t = 0; t < T; t++) {
            const float *gr = (F == 640) ? (ffgu + (size_t)t * 640) : (ffgu + (size_t)t * 2560);
            const float *ur = (F == 640) ? (ffgu + (size_t)T * 640 + (size_t)t * 640) : (gr + 1280);
            float *ar = ff_act + (size_t)t * F;
            for (int i = 0; i < F; i++) {
                float g = gr[i];
                ar[i] = (g / (1.0f + expf(-g))) * ur[i];
            }
            zg_quant_row_i8(ar, F, act_i8 + (size_t)t * F, act_sc + t);
        }
        zg_cpu_gemm_i8_strided(act_i8, act_sc, lp->wfd_i8, lp->scales + 4364, x, T, D, F, 1280, 1);
    }

    for (int t = 0; t < T; t++) {
        const float *xr = x + (size_t)t * D;
        float *dst = out_xn + (size_t)t * D;
        float sq = 0.0f;
        for (int i = 0; i < D; i++) sq += xr[i] * xr[i];
        float inv = 1.0f / sqrtf(sq * (1.0f / (float)D) + hdr->eps);
        for (int i = 0; i < D; i++) dst[i] = xr[i] * inv * final_norm[i];
    }

    free(x); free(hn_f32); free(x0_kv); free(qkv); free(gate12); free(att_o);
    free(ffgu); free(ff_act); free(act_i8); free(act_sc); free(cs_tab); free(sn_tab);
    return 0;
}

static int pmc_zg_forward_cartridges_xn(
    const ZgMobileModel *m,
    const PmcZgCartridgeBank *bank,
    const PmcZgCartridge *const *active_carts,
    int n_active,
    const int32_t *toks, const int32_t *docs, const int32_t *cnds, const int32_t *pos,
    int T, int state_len,
    float *out_xn
) {
    return pmc_zg_forward_cartridges_xn_ex(m, bank, active_carts, n_active, toks, docs, cnds, pos, T, state_len, 1280, out_xn);
}

static void pmc_zg_eval_cartridge_head_at(
    const PmcZgCartridge *c, const float *h768,
    double *out_logits, double *out_probs, int *out_best
) {
    int K = c->head_rows;
    double mx = -1e30;
    int best = 0;
    for (int k = 0; k < K; k++) {
        const float *wr = c->w_head + (size_t)k * 768;
        double s = (double)c->b_head[k];
        for (int d = 0; d < 768; d++) s += (double)h768[d] * (double)wr[d];
        out_logits[k] = s;
        if (s > mx) { mx = s; best = k; }
    }
    if (K == 1) {
        double z = out_logits[0] / c->t_cal;
        out_probs[0] = 1.0 / (1.0 + exp(-z));
        if (out_best) *out_best = (out_probs[0] >= 0.5) ? 1 : 0;
    } else {
        double denom = 0.0;
        for (int k = 0; k < K; k++) {
            out_probs[k] = exp((out_logits[k] - mx) / c->t_cal);
            denom += out_probs[k];
        }
        if (denom > 0.0) {
            for (int k = 0; k < K; k++) out_probs[k] /= denom;
        }
        if (out_best) *out_best = best;
    }
}

static int pmc_zg_parse_json_str_array(
    const char *arr_start, const char *end,
    char **out_strs, size_t *out_lens, int max_items
) {
    if (!arr_start || arr_start >= end || *arr_start != '[') return 0;
    const char *ae = j_skip_val(arr_start, end);
    const char *p = arr_start + 1;
    int n = 0;
    while (p < ae && n < max_items) {
        p = j_skip_ws(p, ae);
        if (p >= ae || *p == ']') break;
        if (*p == ',') { p++; continue; }
        if (*p != '"') { p = j_skip_val(p, ae); continue; }
        const char *se = j_skip_val(p, ae);
        size_t cap = (size_t)(se - p) + 4;
        char *buf = (char *)malloc(cap);
        if (!buf) break;
        const char *aft = NULL;
        int len = j_unescape_str(p, ae, buf, cap, &aft);
        if (len < 0) { free(buf); break; }
        out_strs[n] = buf;
        out_lens[n] = (size_t)len;
        n++;
        p = aft ? aft : se;
    }
    return n;
}

static void pmc_zg_format_cartridges_list_json(const PmcZgCartridgeBank *bank, StrBuf *resp) {
    sb_addf(resp, "{\"ok\":true,\"baseTrunkLoaded\":%s,\"cartridgeCount\":%d,\"cartridges\":[",
            (bank && bank->base_trunk.loaded) ? "true" : "false",
            bank ? bank->count : 0);
    if (bank) {
        for (int i = 0; i < bank->count; i++) {
            const PmcZgCartridge *c = &bank->items[i];
            int nl = 0;
            const char *const *labs = pmc_zg_cartridge_labels(c, &nl);
            sb_addf(resp,
                    "%s{\"id\":\"%s\",\"headTopo\":\"%s\",\"headRows\":%d,\"nLoraSlices\":%d,"
                    "\"loraRank\":%d,\"tCal\":%.6f,\"qAlpha\":%.6f,\"bytes\":%zu,\"sha256\":\"%s\","
                    "\"admitted\":%s,\"labels\":[",
                    i ? "," : "", c->id, c->head_topo, c->head_rows, c->n_lora_slices,
                    c->lora_rank, c->t_cal, c->q_alpha, c->zct1_bytes, c->sha256_hex,
                    c->admitted ? "true" : "false");
            for (int k = 0; k < nl; k++) {
                sb_addf(resp, "%s\"%s\"", k ? "," : "", labs[k]);
            }
            sb_append(resp, "]}", 2);
        }
    }
    sb_append(resp, "]}", 2);
}

/* Evaluates a single requested ZCT1 cartridge and appends a JSON object to `resp`. */
static void pmc_zg_eval_cartridge_json(
    const ZgMobileModel *m,
    const PmcZgCartridgeBank *bank,
    const char *req_name,
    const char *text_buf, size_t text_len,
    const char *query_buf, size_t query_len,
    char *const *line_strs, const size_t *line_lens, int n_lines,
    char *const *cand_strs, const size_t *cand_lens, int n_cands,
    int superpose,
    StrBuf *resp
) {
    const PmcZgCartridge *cart = pmc_zg_cartridge_find(bank, req_name);
    if (!cart) {
        sb_append(resp, "{\"ok\":false,\"cartridge\":", 24);
        sb_add_jstr(resp, req_name ? req_name : "", req_name ? strlen(req_name) : 0);
        sb_append(resp, ",\"requested\":", 13);
        sb_add_jstr(resp, req_name ? req_name : "", req_name ? strlen(req_name) : 0);
        sb_append(resp, ",\"headTopo\":\"unknown\",\"trunk\":\"unmounted\",\"superposedCount\":0,\"tokens\":0,\"latencyMs\":0,\"error\":\"cartridge_not_mounted\"}", 126);
        return;
    }

    double t0 = zg_now_ms();
    int32_t *toks = (int32_t *)malloc(2048 * sizeof(int32_t));
    int32_t *docs = (int32_t *)malloc(2048 * sizeof(int32_t));
    int32_t *cnds = (int32_t *)malloc(2048 * sizeof(int32_t));
    int32_t *pos  = (int32_t *)malloc(2048 * sizeof(int32_t));
    if (!toks || !docs || !cnds || !pos) {
        free(toks); free(docs); free(cnds); free(pos);
        sb_append(resp, "{\"ok\":false,\"cartridge\":", 24);
        sb_add_jstr(resp, cart->id, strlen(cart->id));
        sb_append(resp, ",\"headTopo\":\"unknown\",\"trunk\":\"oom\",\"superposedCount\":0,\"tokens\":0,\"latencyMs\":0,\"error\":\"out_of_memory\"}", 110);
        return;
    }

    int T = 0, state_len = 0;
    int slot_pos[PMC_ZG_MAX_SLOTS];
    int n_slots = 0;
    char *split_lines[PMC_ZG_MAX_SLOTS];
    size_t split_lens[PMC_ZG_MAX_SLOTS];
    int n_split = 0;

    if (strcmp(cart->head_topo, "cand_binary") == 0) {
        toks[T] = 32736; docs[T] = 1; cnds[T] = 0; pos[T] = T; T++; /* [CLS] */
        const char *qsrc = (query_len > 0) ? query_buf : text_buf;
        size_t qlen = (query_len > 0) ? query_len : text_len;
        if (qsrc && qlen > 0) {
            int n = zg_bpe_encode_spans(m, qsrc, qlen, toks + T, NULL, NULL, 768);
            for (int i = 0; i < n; i++) { docs[T + i] = 1; cnds[T + i] = 0; pos[T + i] = T + i; }
            if (n > 0) T += n;
        }
        toks[T] = 32737; docs[T] = 1; cnds[T] = 0; pos[T] = T; T++; /* [SEP] */
        state_len = T;

        int per_cand_budget = (n_cands > 0) ? ((2048 - state_len) / n_cands) : 128;
        if (per_cand_budget > 256) per_cand_budget = 256;
        if (per_cand_budget < 8) per_cand_budget = 8;

        for (int ci = 0; ci < n_cands && T + 4 < 2048 && n_slots < PMC_ZG_MAX_SLOTS; ci++) {
            slot_pos[n_slots++] = T;
            int p_local = state_len;
            toks[T] = 32757; docs[T] = 1; cnds[T] = ci + 1; pos[T] = p_local++; T++; /* <|cand|> */
            int avail = 2048 - T - 2;
            if (avail > per_cand_budget - 2) avail = per_cand_budget - 2;
            if (avail > 0 && cand_lens[ci] > 0) {
                int n = zg_bpe_encode_spans(m, cand_strs[ci], cand_lens[ci], toks + T, NULL, NULL, avail);
                for (int i = 0; i < n; i++) { docs[T + i] = 1; cnds[T + i] = ci + 1; pos[T + i] = p_local++; }
                if (n > 0) T += n;
            }
            toks[T] = 32758; docs[T] = 1; cnds[T] = ci + 1; pos[T] = p_local++; T++; /* <|cand_end|> */
        }
    } else if (strcmp(cart->head_topo, "line_7class") == 0 || strcmp(cart->head_topo, "line_4class") == 0) {
        char *const *use_lines = line_strs;
        const size_t *use_lens = line_lens;
        int use_n = n_lines;
        if (use_n == 0 && text_buf && text_len > 0) {
            size_t s0 = 0;
            while (s0 <= text_len && n_split < PMC_ZG_MAX_SLOTS) {
                size_t s1 = s0;
                while (s1 < text_len && text_buf[s1] != '\n') s1++;
                size_t ll = s1 - s0;
                if (ll > 0 && text_buf[s0 + ll - 1] == '\r') ll--;
                split_lines[n_split] = (char *)malloc(ll + 1);
                if (!split_lines[n_split]) break;
                if (ll > 0) memcpy(split_lines[n_split], text_buf + s0, ll);
                split_lines[n_split][ll] = '\0';
                split_lens[n_split] = ll;
                n_split++;
                if (s1 >= text_len) break;
                s0 = s1 + 1;
            }
            use_lines = split_lines;
            use_lens  = split_lens;
            use_n     = n_split;
        }

        toks[T] = 32736; docs[T] = 1; cnds[T] = 0; pos[T] = T; T++; /* [CLS] */
        if (strcmp(cart->head_topo, "line_7class") == 0) {
            toks[T] = 32753; docs[T] = 1; cnds[T] = 0; pos[T] = T; T++; /* <|q:safety|> */
        }
        if (query_buf && query_len > 0) {
            int n = zg_bpe_encode_spans(m, query_buf, query_len, toks + T, NULL, NULL, 256);
            for (int i = 0; i < n; i++) { docs[T + i] = 1; cnds[T + i] = 0; pos[T + i] = T + i; }
            if (n > 0) T += n;
            toks[T] = 32737; docs[T] = 1; cnds[T] = 0; pos[T] = T; T++; /* [SEP] */
        }
        for (int li = 0; li < use_n && T + 3 < 2048 && n_slots < PMC_ZG_MAX_SLOTS; li++) {
            slot_pos[n_slots++] = T;
            toks[T] = 32764; docs[T] = 1; cnds[T] = 0; pos[T] = T; T++; /* <|line|> */
            int avail = 2048 - T - 2;
            if (avail > 96) avail = 96;
            if (avail > 0 && use_lens[li] > 0) {
                int n = zg_bpe_encode_spans(m, use_lines[li], use_lens[li], toks + T, NULL, NULL, avail);
                for (int i = 0; i < n; i++) { docs[T + i] = 1; cnds[T + i] = 0; pos[T + i] = T + i; }
                if (n > 0) T += n;
            }
        }
        toks[T] = 32737; docs[T] = 1; cnds[T] = 0; pos[T] = T; T++; /* [SEP] */
        state_len = T;
    } else {
        /* cls_3class (`route`, `exec-route`, `verify`): [CLS] (pos 0) + <|q:route|> (32752) / <|q:watchdog|> (32754) (pos 1) */
        toks[T] = 32736; docs[T] = 1; cnds[T] = 0; pos[T] = T; T++; /* [CLS] */
        int32_t q_tok = strstr(cart->id, "route") ? 32752 : 32754;
        toks[T] = q_tok; docs[T] = 1; cnds[T] = 0; pos[T] = T; T++; /* <|q:route|> / <|q:watchdog|> */
        slot_pos[n_slots++] = 0;
        if (query_buf && query_len > 0) {
            int n = zg_bpe_encode_spans(m, query_buf, query_len, toks + T, NULL, NULL, 512);
            for (int i = 0; i < n; i++) { docs[T + i] = 1; cnds[T + i] = 0; pos[T + i] = T + i; }
            if (n > 0) T += n;
            if (text_len > 0) { toks[T] = 32737; docs[T] = 1; cnds[T] = 0; pos[T] = T; T++; }
        }
        if (text_buf && text_len > 0) {
            int avail = 2048 - T - 1;
            int n = zg_bpe_encode_spans(m, text_buf, text_len, toks + T, NULL, NULL, avail);
            for (int i = 0; i < n; i++) { docs[T + i] = 1; cnds[T + i] = 0; pos[T + i] = T + i; }
            if (n > 0) T += n;
        }
        toks[T] = 32737; docs[T] = 1; cnds[T] = 0; pos[T] = T; T++; /* [SEP] */
        state_len = T;
    }

    const PmcZgCartridge *active[PMC_ZG_MAX_CARTRIDGES];
    int n_active = 0;
    if (superpose && strcmp(cart->head_topo, "cand_binary") != 0 && bank) {
        for (int i = 0; i < bank->count; i++) {
            if (strcmp(bank->items[i].head_topo, "cand_binary") != 0) {
                active[n_active++] = &bank->items[i];
            }
        }
    }
    if (n_active == 0) {
        active[0] = cart;
        n_active = 1;
    }

    float *xn = (float *)malloc((size_t)T * 768 * sizeof(float));
    int fwd_rc = xn ? pmc_zg_forward_cartridges_xn(m, bank, active, n_active, toks, docs, cnds, pos, T, state_len, xn) : -1;
    double elapsed_ms = zg_now_ms() - t0;

    if (fwd_rc != 0) {
        for (int i = 0; i < n_split; i++) free(split_lines[i]);
        free(xn); free(toks); free(docs); free(cnds); free(pos);
        sb_append(resp, "{\"ok\":false,\"cartridge\":", 24);
        sb_add_jstr(resp, cart->id, strlen(cart->id));
        sb_append(resp, ",\"headTopo\":\"unknown\",\"trunk\":\"error\",\"superposedCount\":0,\"tokens\":0,\"latencyMs\":0,\"error\":\"forward_failed\"}", 113);
        return;
    }

    int nl = 0;
    const char *const *labs = pmc_zg_cartridge_labels(cart, &nl);
    const char *trunk_name = (bank && bank->base_trunk.loaded) ? "zealot-base-96m-q8-v1" : "zealot-gate-96m-q8-v1";

    sb_addf(resp,
            "{\"ok\":true,\"cartridge\":\"%s\",\"requested\":",
            cart->id);
    sb_add_jstr(resp, req_name ? req_name : cart->id, strlen(req_name ? req_name : cart->id));
    sb_addf(resp,
            ",\"headTopo\":\"%s\",\"trunk\":\"%s\",\"superposedCount\":%d,\"tokens\":%d,\"latencyMs\":%.3f",
            cart->head_topo, trunk_name, n_active, T, elapsed_ms);

    if (strcmp(cart->head_topo, "cls_3class") == 0) {
        double logits[8] = {0}, probs[8] = {0};
        int best = 0;
        float h_pool[768];
        if (T >= 2) {
            const float *h0 = xn + 0;
            const float *h1 = xn + 768;
            for (int d = 0; d < 768; d++) h_pool[d] = 0.5f * (h0[d] + h1[d]);
        } else {
            memcpy(h_pool, xn, 768 * sizeof(float));
        }
        pmc_zg_eval_cartridge_head_at(cart, h_pool, logits, probs, &best);
        const char *blab = (best >= 0 && best < nl) ? labs[best] : "UNKNOWN";
        sb_addf(resp, ",\"label\":\"%s\",\"classIndex\":%d,\"confidence\":%.6f,\"probabilities\":{", blab, best, probs[best]);
        for (int k = 0; k < cart->head_rows; k++) {
            const char *kl = (k < nl) ? labs[k] : "CLS";
            sb_addf(resp, "%s\"%s\":%.6f", k ? "," : "", kl, probs[k]);
        }
        sb_append(resp, "},\"logits\":[", 12);
        for (int k = 0; k < cart->head_rows; k++) sb_addf(resp, "%s%.6f", k ? "," : "", logits[k]);
        sb_append(resp, "]}", 2);
    } else if (strcmp(cart->head_topo, "cand_binary") == 0) {
        double scores[PMC_ZG_MAX_SLOTS];
        double raw_l[PMC_ZG_MAX_SLOTS];
        int order[PMC_ZG_MAX_SLOTS];
        for (int s = 0; s < n_slots; s++) {
            double lg[2] = {0}, pr[2] = {0};
            pmc_zg_eval_cartridge_head_at(cart, xn + (size_t)slot_pos[s] * 768, lg, pr, NULL);
            raw_l[s] = lg[0];
            scores[s] = pr[0];
            order[s] = s;
        }
        for (int i = 0; i < n_slots; i++) {
            for (int j = i + 1; j < n_slots; j++) {
                if (scores[order[j]] > scores[order[i]]) {
                    int tmp = order[i]; order[i] = order[j]; order[j] = tmp;
                }
            }
        }
        sb_append(resp, ",\"scores\":[", 11);
        for (int s = 0; s < n_slots; s++) {
            sb_addf(resp, "%s{\"index\":%d,\"score\":%.6f,\"logit\":%.6f}", s ? "," : "", s, scores[s], raw_l[s]);
        }
        sb_append(resp, "],\"rankedIndices\":[", 19);
        for (int s = 0; s < n_slots; s++) sb_addf(resp, "%s%d", s ? "," : "", order[s]);
        sb_append(resp, "]}", 2);
    } else {
        /* line_7class / line_4class */
        int flagged = 0;
        sb_append(resp, ",\"lines\":[", 10);
        for (int s = 0; s < n_slots; s++) {
            double lg[8] = {0}, pr[8] = {0};
            int best = 0;
            pmc_zg_eval_cartridge_head_at(cart, xn + (size_t)slot_pos[s] * 768, lg, pr, &best);
            if (best != 0) flagged++;
            const char *blab = (best >= 0 && best < nl) ? labs[best] : "UNKNOWN";
            sb_addf(resp, "%s{\"index\":%d,\"label\":\"%s\",\"classIndex\":%d,\"confidence\":%.6f,\"probabilities\":{",
                    s ? "," : "", s, blab, best, pr[best]);
            for (int k = 0; k < cart->head_rows; k++) {
                const char *kl = (k < nl) ? labs[k] : "CLS";
                sb_addf(resp, "%s\"%s\":%.6f", k ? "," : "", kl, pr[k]);
            }
            sb_append(resp, "}}", 2);
        }
        sb_addf(resp, "],\"flaggedCount\":%d}", flagged);
    }

    for (int i = 0; i < n_split; i++) free(split_lines[i]);
    free(xn); free(toks); free(docs); free(cnds); free(pos);
}

static inline int zg_crf15_legal_step(int prev_tag, int next_tag) {
    if (prev_tag < -1 || prev_tag > 14) return 0;
    if (next_tag < 0 || next_tag > 14) return 0;
    if (next_tag >= 2 && (next_tag % 2) == 0) {
        return (prev_tag == next_tag - 1 || prev_tag == next_tag) ? 1 : 0;
    }
    if (prev_tag == 7 || prev_tag == 8) return next_tag == 9 ? 1 : 0;
    if (next_tag == 9) return (prev_tag == 5 || prev_tag == 6) ? 1 : 0;
    if (next_tag == 1) return (prev_tag == -1 || prev_tag == 3 || prev_tag == 4) ? 1 : 0;
    return 1;
}

static inline int zg_crf15_legal_end(int last_tag) {
    return (last_tag >= 0 && last_tag <= 14 && last_tag != 7 && last_tag != 8) ? 1 : 0;
}

static int zg_sum_legal_non_keep_span_q15(
    const int *post15_q15,
    int span_len,
    int prev_before,
    int next_after
) {
    if (!post15_q15 || span_len <= 0 || span_len > 12) return 0;
    int64_t dp[15] = {0};
    for (int s = 1; s < 15; s++) {
        int p = post15_q15[s];
        if (p < 0) p = 0;
        if (p > 32768) p = 32768;
        dp[s] = zg_crf15_legal_step(prev_before, s) ? p : 0;
    }
    for (int t = 1; t < span_len; t++) {
        int64_t nxt[15] = {0};
        const int *row = post15_q15 + t * 15;
        for (int ns = 1; ns < 15; ns++) {
            int64_t sum_prev = 0;
            for (int ps = 1; ps < 15; ps++) {
                if (zg_crf15_legal_step(ps, ns)) sum_prev += dp[ps];
            }
            int p = row[ns];
            if (p < 0) p = 0;
            if (p > 32768) p = 32768;
            nxt[ns] = (sum_prev * (int64_t)p) / 32768LL;
        }
        memcpy(dp, nxt, sizeof(dp));
    }
    int64_t total = 0;
    for (int s = 1; s < 15; s++) {
        int ok = next_after < 0 ? zg_crf15_legal_end(s) : zg_crf15_legal_step(s, next_after);
        if (ok) total += dp[s];
    }
    if (total < 0) return 0;
    if (total > 32768) return 32768;
    return (int)total;
}

static int pmc_zg_score_dictation_words_impl(
    const ZgMobileModel *m,
    const PmcZgCartridgeBank *bank,
    const char *const *words,
    const size_t *word_lens,
    int n_words,
    uint8_t *out_tags,
    int *out_probs_q15,
    int *out_punct_cls,
    int *out_case_cls,
    double *out_latency_ms
) {
    if (!m || !bank || !words || !word_lens || n_words <= 0 || n_words > PMC_ZG_MAX_SLOTS) return -1;
    const PmcZgCartridge *cart = pmc_zg_cartridge_find(bank, "oa.zealot.dictation-clean.v1");
    if (!cart || cart->head_rows != 24 || !cart->w_head || !cart->b_head) return -1;

    double t0 = zg_now_ms();
    int32_t *toks = (int32_t *)malloc(2048 * sizeof(int32_t));
    int32_t *docs = (int32_t *)malloc(2048 * sizeof(int32_t));
    int32_t *cnds = (int32_t *)malloc(2048 * sizeof(int32_t));
    int32_t *pos  = (int32_t *)malloc(2048 * sizeof(int32_t));
    if (!toks || !docs || !cnds || !pos) {
        free(toks); free(docs); free(cnds); free(pos);
        return -1;
    }

    int T = 0;
    int slot_pos[PMC_ZG_MAX_SLOTS];
    toks[T] = 32736; docs[T] = 1; cnds[T] = 0; pos[T] = T; T++; /* [CLS] */
    toks[T] = 32755; docs[T] = 1; cnds[T] = 0; pos[T] = T; T++; /* <|q:redact|> / dictation-clean query */
    int encoded_words = 0;
    for (int wi = 0; wi < n_words && T + 4 < 2048; wi++) {
        slot_pos[wi] = T;
        toks[T] = 32764; docs[T] = 1; cnds[T] = 0; pos[T] = T; T++; /* <|line|> word anchor */
        int avail = 2048 - T - 2;
        if (avail > 16) avail = 16;
        if (avail > 0 && word_lens[wi] > 0) {
            int n = zg_bpe_encode_spans(m, words[wi], word_lens[wi], toks + T, NULL, NULL, avail);
            for (int k = 0; k < n; k++) {
                docs[T + k] = 1; cnds[T + k] = 0; pos[T + k] = T + k;
            }
            if (n > 0) T += n;
        }
        encoded_words++;
    }
    toks[T] = 32737; docs[T] = 1; cnds[T] = 0; pos[T] = T; T++; /* [SEP] */

    const PmcZgCartridge *active[1] = {cart};
    float *xn = (float *)malloc((size_t)T * 768 * sizeof(float));
    int rc = -1;
    if (xn && encoded_words == n_words) {
        int any_lora = 0;
        for (int l = 0; l < 16; l++) {
            if (cart->lora[l].has_q || cart->lora[l].has_o) { any_lora = 1; break; }
        }
#if defined(PSIONIC_ZEALOT_METAL)
        if (!any_lora && m->metal != NULL && g_gpu_gate_open && g_app_foreground && g_thermal_state < 3 && g_preferred_backend != PMC_ZEALOT_BACKEND_NEON) {
            float *tmp_logits = (float *)malloc((size_t)T * 26ULL * sizeof(float));
            double gpu_ms = 0.0;
            char merr[256] = {0};
            if (tmp_logits &&
                pmc_zg_metal_forward_ex(m->metal, toks, docs, cnds, pos, T, T, 640, tmp_logits, &gpu_ms, merr, sizeof(merr)) == 0 &&
                pmc_zg_metal_copy_last_norm_f32(m->metal, T, xn) == 0) {
                rc = 0;
            }
            free(tmp_logits);
        }
#endif
        if (rc != 0) {
            /* Share resident m (`zealot-gate-96m-q8-v1`, 0 MB extra backbone!) with MatFormer-640 slice */
            rc = pmc_zg_forward_cartridges_xn_ex(m, NULL, active, 1, toks, docs, cnds, pos, T, T, 640, xn);
        }
    }
    if (rc == 0) {
        double inv_t = 1.0 / (cart->t_cal > 0.05 ? cart->t_cal : 1.0);
        int *post15_q15 = (int *)calloc((size_t)n_words * 15ULL, sizeof(int));
        double *logp15 = (double *)malloc((size_t)n_words * 15ULL * sizeof(double));
        int *backptr = (int *)calloc((size_t)n_words * 15ULL, sizeof(int));
        if (!post15_q15 || !logp15 || !backptr) {
            free(post15_q15); free(logp15); free(backptr);
            rc = -1;
        } else {
            for (int wi = 0; wi < n_words; wi++) {
                const float *h = xn + (size_t)slot_pos[wi] * 768;
                double logits[24];
                for (int r = 0; r < 24; r++) {
                    const float *wr = cart->w_head + (size_t)r * 768;
                    double s = (double)cart->b_head[r];
                    for (int d = 0; d < 768; d++) s += (double)h[d] * (double)wr[d];
                    logits[r] = s;
                }
                double mx15 = logits[0];
                for (int k = 1; k < 15; k++) {
                    if (logits[k] > mx15) mx15 = logits[k];
                }
                double sum15 = 0.0;
                double pr15[15];
                for (int k = 0; k < 15; k++) {
                    pr15[k] = exp((logits[k] - mx15) * inv_t);
                    sum15 += pr15[k];
                }
                double log_z = mx15 * inv_t + log(sum15 > 1e-30 ? sum15 : 1e-30);
                for (int k = 0; k < 15; k++) {
                    double pk = sum15 > 0.0 ? (pr15[k] / sum15) : 0.0;
                    int q15 = (int)(pk * 32768.0 + 0.5);
                    if (q15 < 0) q15 = 0;
                    if (q15 > 32768) q15 = 32768;
                    post15_q15[wi * 15 + k] = q15;
                    logp15[wi * 15 + k] = logits[k] * inv_t - log_z;
                }
                int best_pnc = 0;
                double mx_pnc = logits[15];
                for (int k = 1; k < 5; k++) {
                    if (logits[15 + k] > mx_pnc) { mx_pnc = logits[15 + k]; best_pnc = k; }
                }
                if (out_punct_cls) out_punct_cls[wi] = best_pnc;
                int best_cs = 0;
                double mx_cs = logits[20];
                for (int k = 1; k < 4; k++) {
                    if (logits[20 + k] > mx_cs) { mx_cs = logits[20 + k]; best_cs = k; }
                }
                if (out_case_cls) out_case_cls[wi] = best_cs;
            }
            /* 15-state Hard-CRF Viterbi decode enforcing legal transitions & EOS */
            double vit[15];
            for (int s = 0; s < 15; s++) {
                vit[s] = zg_crf15_legal_step(-1, s) ? logp15[s] : -1e30;
                backptr[s] = -1;
            }
            for (int wi = 1; wi < n_words; wi++) {
                double nxt_vit[15];
                for (int ns = 0; ns < 15; ns++) {
                    double best_sc = -1e30;
                    int best_ps = 0;
                    for (int ps = 0; ps < 15; ps++) {
                        if (zg_crf15_legal_step(ps, ns) && vit[ps] > -1e29) {
                            double sc = vit[ps] + logp15[wi * 15 + ns];
                            if (sc > best_sc) { best_sc = sc; best_ps = ps; }
                        }
                    }
                    nxt_vit[ns] = best_sc;
                    backptr[wi * 15 + ns] = best_ps;
                }
                memcpy(vit, nxt_vit, sizeof(vit));
            }
            int best_end = 0;
            double best_end_sc = -1e30;
            for (int s = 0; s < 15; s++) {
                if (zg_crf15_legal_end(s) && vit[s] > best_end_sc) {
                    best_end_sc = vit[s];
                    best_end = s;
                }
            }
            uint8_t local_tags[PMC_ZG_MAX_SLOTS];
            int cur_s = best_end;
            for (int wi = n_words - 1; wi >= 0; wi--) {
                local_tags[wi] = (uint8_t)cur_s;
                if (out_tags) out_tags[wi] = (uint8_t)cur_s;
                cur_s = backptr[wi * 15 + cur_s];
                if (cur_s < 0) cur_s = 0;
            }
            /* Sum legal non-KEEP CRF paths across each contiguous candidate span */
            if (out_probs_q15) {
                int idx = 0;
                while (idx < n_words) {
                    if (local_tags[idx] != 0) {
                        int sp_start = idx;
                        idx++;
                        while (idx < n_words && local_tags[idx] != 0) idx++;
                        int span_len = idx - sp_start;
                        int prev_b = sp_start > 0 ? (int)local_tags[sp_start - 1] : -1;
                        int next_a = idx < n_words ? (int)local_tags[idx] : -1;
                        int span_q15 = span_len <= 12
                            ? zg_sum_legal_non_keep_span_q15(post15_q15 + sp_start * 15, span_len, prev_b, next_a)
                            : 0;
                        out_probs_q15[sp_start] = span_q15;
                        for (int k = sp_start + 1; k < idx; k++) out_probs_q15[k] = 32768;
                    } else {
                        out_probs_q15[idx] = post15_q15[idx * 15];
                        idx++;
                    }
                }
            }
            free(post15_q15); free(logp15); free(backptr);
        }
    }
    double dt = zg_now_ms() - t0;
    if (out_latency_ms) *out_latency_ms = dt;
    free(xn);
    free(toks);
    free(docs);
    free(cnds);
    free(pos);
    return rc;
}

#endif /* PSIONIC_MOBILE_PMC_ZEALOT_CARTRIDGE_H */
