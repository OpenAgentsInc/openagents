/* Chapter 276: Execute Olmicro 275M-base on Apple Silicon Metal GPU and Coax-C
   CPU using Coax-generated kernels (project.coax, layer.coax, olmicro-kernels.coax),
   plus an independent pure-C binary64 forward oracle on the exact same real weights.
   Device effects only: all kernel math comes from Coax. */
#define _POSIX_C_SOURCE 200809L
#include "metal-host.h"
#include "project.h"
#include "layer.h"
#include "olmicro-kernels.h"
#include "olmicro-fast-kernels.h"
#include "olmicro-sidecar.h"

#include <ctype.h>
#include <fcntl.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

/* Olmicro 275M-base fixed architectural constants (pinned in Chapter 275). */
enum {
    OM_D_MODEL    = 640,
    OM_N_LAYERS   = 10,
    OM_N_HEADS    = 8,
    OM_N_KV_HEADS = 8,
    OM_HEAD_DIM   = 128,
    OM_GDN_HEADS  = 8,
    OM_GDN_DK     = 128,
    OM_GDN_DV     = 256,
    OM_GDN_CH     = 4096, /* 8*128 + 8*128 + 8*256 */
    OM_GDN_VDIM   = 2048, /* 8*256 */
    OM_ATTN_DIM   = 1024, /* 8*128 */
    OM_FFN_HIDDEN = 5120,
    OM_VOCAB      = 100352,
    OM_MAX_SEQ    = 256,
    OM_TENSORS    = 192
};

static const float OM_RMS_EPS = 1e-6f;
static const float OM_GDN_EPS = 1e-5f;

static double now_sec(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (double)ts.tv_sec + 1e-9 * (double)ts.tv_nsec;
}

static inline float bf16_to_f32(uint16_t b) {
    uint32_t u = ((uint32_t)b) << 16;
    float f;
    memcpy(&f, &u, sizeof f);
    return f;
}

/* Minimal safetensors parser (header JSON + mapped payload). */
typedef struct {
    char name[160];
    int64_t off_start;
    int64_t off_end;
    int64_t nelem;
    int is_bf16;
} StTensor;

typedef struct {
    void *mapped;
    size_t file_size;
    const uint8_t *data;
    size_t data_size;
    StTensor tensors[256];
    int count;
    int64_t total_params;
} StFile;

static int parse_st_json(const char *s, size_t n, StFile *sf) {
    size_t i = 0;
    sf->count = 0;
    sf->total_params = 0;
    while (i < n && s[i] != '{') i++;
    if (i >= n) return -1;
    i++;
    while (i < n) {
        while (i < n && (isspace((unsigned char)s[i]) || s[i] == ',')) i++;
        if (i >= n || s[i] == '}') break;
        if (s[i] != '"') return -1;
        i++;
        size_t ks = i;
        while (i < n && s[i] != '"') { if (s[i] == '\\') i++; i++; }
        size_t kl = i - ks;
        if (i >= n) return -1;
        i++;
        while (i < n && (isspace((unsigned char)s[i]) || s[i] == ':')) i++;
        if (i >= n || s[i] != '{') return -1;
        int depth = 0;
        size_t os = i;
        while (i < n) {
            if (s[i] == '"') {
                i++;
                while (i < n && s[i] != '"') { if (s[i] == '\\') i++; i++; }
            } else if (s[i] == '{') {
                depth++;
            } else if (s[i] == '}') {
                depth--;
                if (depth == 0) { i++; break; }
            }
            i++;
        }
        size_t ol = i - os;
        if (kl == 12 && memcmp(s + ks, "__metadata__", 12) == 0) continue;
        if (sf->count >= 256) return -1;
        StTensor *t = &sf->tensors[sf->count++];
        memset(t, 0, sizeof *t);
        size_t copy = kl < sizeof(t->name) - 1 ? kl : sizeof(t->name) - 1;
        memcpy(t->name, s + ks, copy);
        t->name[copy] = '\0';

        /* Extract dtype, shape, data_offsets inside [os, os + ol). */
        const char *obj = s + os;
        const char *p_dt = strstr(obj, "\"dtype\"");
        if (!p_dt || (size_t)(p_dt - obj) >= ol) return -1;
        const char *p_bf = strstr(p_dt, "\"BF16\"");
        t->is_bf16 = (p_bf != NULL && (size_t)(p_bf - p_dt) < 20);

        const char *p_sh = strstr(obj, "\"shape\"");
        if (!p_sh || (size_t)(p_sh - obj) >= ol) return -1;
        const char *lb = strchr(p_sh, '[');
        const char *rb = lb ? strchr(lb, ']') : NULL;
        if (!lb || !rb || (size_t)(rb - obj) >= ol) return -1;
        int64_t ne = 1;
        const char *q = lb + 1;
        while (q < rb) {
            while (q < rb && !isdigit((unsigned char)*q)) q++;
            if (q >= rb) break;
            char *endp = NULL;
            long long dim = strtoll(q, &endp, 10);
            ne *= (int64_t)dim;
            q = endp;
        }
        t->nelem = ne;

        const char *p_off = strstr(obj, "\"data_offsets\"");
        if (!p_off || (size_t)(p_off - obj) >= ol) return -1;
        const char *ob = strchr(p_off, '[');
        if (!ob || (size_t)(ob - obj) >= ol) return -1;
        char *e1 = NULL, *e2 = NULL;
        t->off_start = (int64_t)strtoll(ob + 1, &e1, 10);
        while (e1 && (*e1 == ',' || isspace((unsigned char)*e1))) e1++;
        t->off_end = (int64_t)strtoll(e1, &e2, 10);
        sf->total_params += t->nelem;
    }
    return 0;
}

static int st_open(const char *path, StFile *sf) {
    memset(sf, 0, sizeof *sf);
    int fd = open(path, O_RDONLY);
    if (fd < 0) { perror("open safetensors"); return -1; }
    struct stat st;
    if (fstat(fd, &st) != 0) { perror("fstat"); close(fd); return -1; }
    sf->file_size = (size_t)st.st_size;
    sf->mapped = mmap(NULL, sf->file_size, PROT_READ, MAP_PRIVATE, fd, 0);
    close(fd);
    if (sf->mapped == MAP_FAILED) { perror("mmap"); return -1; }
    uint64_t hlen = 0;
    memcpy(&hlen, sf->mapped, 8);
    if (8 + hlen > sf->file_size) return -1;
    char *hdr = malloc((size_t)hlen + 1);
    if (!hdr) return -1;
    memcpy(hdr, (const uint8_t *)sf->mapped + 8, (size_t)hlen);
    hdr[hlen] = '\0';
    int rc = parse_st_json(hdr, (size_t)hlen, sf);
    free(hdr);
    sf->data = (const uint8_t *)sf->mapped + 8 + hlen;
    sf->data_size = sf->file_size - (8 + (size_t)hlen);
    return rc;
}

static const StTensor *st_find(const StFile *sf, const char *name) {
    for (int i = 0; i < sf->count; i++) {
        if (strcmp(sf->tensors[i].name, name) == 0) return &sf->tensors[i];
    }
    fprintf(stderr, "missing tensor: %s\n", name);
    exit(2);
}

static const uint16_t *st_bf16(const StFile *sf, const char *name, int64_t expected_elems) {
    const StTensor *t = st_find(sf, name);
    if (!t->is_bf16 || t->nelem != expected_elems || (t->off_end - t->off_start) != expected_elems * 2) {
        fprintf(stderr, "tensor %s mismatch: bf16=%d nelem=%lld expected=%lld bytes=%lld\n",
                name, t->is_bf16, (long long)t->nelem, (long long)expected_elems,
                (long long)(t->off_end - t->off_start));
        exit(2);
    }
    return (const uint16_t *)(sf->data + t->off_start);
}

static char *read_text_file(const char *path, size_t *out_len) {
    FILE *f = fopen(path, "rb");
    if (!f) { perror(path); exit(2); }
    fseek(f, 0, SEEK_END);
    long sz = ftell(f);
    fseek(f, 0, SEEK_SET);
    char *buf = malloc((size_t)sz + 1);
    if (!buf || fread(buf, 1, (size_t)sz, f) != (size_t)sz) { perror("read"); exit(2); }
    buf[sz] = '\0';
    fclose(f);
    *out_len = (size_t)sz;
    return buf;
}

/* Weight offsets inside Metal shared arenas (also directly accessible on CPU via pm_contents). */
typedef struct {
    int is_attn;
    /* Byte offsets inside w_arena (BF16 matrices). */
    int64_t qkv_proj;   /* GDN: [4096, 640] fused [q;k;v] */
    int64_t g_proj;     /* GDN: [2048, 640] */
    int64_t a_proj;     /* GDN: [8, 640] */
    int64_t b_proj;     /* GDN: [8, 640] */
    int64_t q_proj;     /* Attn: [1024, 640] */
    int64_t k_proj;     /* Attn: [1024, 640] */
    int64_t v_proj;     /* Attn: [1024, 640] */
    int64_t attn_gate;  /* Attn: [1024, 640] */
    int64_t o_proj;     /* GDN: [640, 2048], Attn: [640, 1024] */
    int64_t gate_proj;  /* [5120, 640] */
    int64_t up_proj;    /* [5120, 640] */
    int64_t down_proj;  /* [640, 5120] */
    /* Byte offsets inside f32_arena (1D/conv f32 weights). */
    int64_t in_norm;       /* [640] */
    int64_t post_attn_norm;/* [640] */
    int64_t ffn_norm;      /* [640] */
    int64_t post_ffn_norm; /* [640] */
    int64_t conv_w;        /* GDN: [4096 * 4] */
    int64_t a_log;         /* GDN: [8] */
    int64_t dt_bias;       /* GDN: [8] */
    int64_t o_norm;        /* GDN: [256] */
    int64_t q_norm;        /* Attn: [128] */
    int64_t k_norm;        /* Attn: [128] */
} LayerWeights;

typedef struct {
    int64_t bf16_off;
    int64_t q_off;
    int64_t sc_off;
    int64_t elems;
} OmQuantSlot;

typedef struct {
    PmDeviceInfo dev;
    PmModule mod_proj, mod_layer, mod_om, mod_fast;
    PmKernel k_matvec, k_reduce, k_project;
    PmKernel k_conv_state, k_add, k_swiglu;
    PmKernel k_embed_norm, k_rmsnorm, k_gdn_gates, k_gdn_qk, k_gdn_scan, k_gdn_gate_norm;
    PmKernel k_qk_norm_nope, k_attn_causal;
    PmKernel k_q8_quant, k_q4_quant, k_q8_matvec, k_q4_matvec, k_q8_gemm;
    PmKernel k_attn_splitk_part, k_attn_splitk_reduce;

    const uint16_t *embed_bf16;
    PmBuffer w_arena;
    PmBuffer q_arena;
    PmBuffer q_scale_arena;
    PmBuffer f32_arena;
    size_t w_arena_bytes;
    size_t q_total_bytes;
    OmQuantSlot qslots[128];
    int n_qslots;
    int weight_bits;
    int attn_splits;
    int max_seq;
    int64_t w_lm_head;
    int64_t f_embed_norm;
    int64_t f_final_norm;
    LayerWeights layers[OM_N_LAYERS];

    /* Metal persistent states & scratch buffers. */
    PmBuffer gdn_hist[OM_N_LAYERS];
    PmBuffer gdn_state[OM_N_LAYERS];
    PmBuffer attn_k_cache[OM_N_LAYERS];
    PmBuffer attn_v_cache[OM_N_LAYERS];

    PmBuffer b_embed, b_x, b_xnorm, b_sub, b_subnorm;
    PmBuffer b_qkv, b_conv, b_q, b_k, b_a, b_b, b_beta, b_decay, b_g, b_scan, b_gated;
    PmBuffer b_agate, b_aout;
    PmBuffer b_split_m, b_split_l, b_split_acc;
    PmBuffer b_mgate, b_mup, b_mmid;
    PmBuffer b_logits, b_partial;
    int max_batch_tokens;
} OmEngine;

#define PM_MUST(call) do { \
    PmStatus s_ = (call); \
    if (s_ != PM_OK) { fprintf(stderr, "Metal error %d at %s:%d: %s\n", (int)s_, __FILE__, __LINE__, pm_log()); exit(3); } \
} while (0)

static inline PmArg arg_i(int64_t v) { return (PmArg){PM_ARG_INT, v, 0.0, NULL, 0, 0}; }
static inline PmArg arg_f32(float v) { return (PmArg){PM_ARG_F32, 0, (double)v, NULL, 0, 0}; }
static inline PmArg arg_v(PmBuffer b, int64_t byte_off, int64_t count) {
    return (PmArg){PM_ARG_VIEW, 0, 0.0, b, byte_off, count};
}

static int64_t align256(int64_t x) { return (x + 255) & ~((int64_t)255); }

static void register_qslot(OmEngine *e, int64_t bf16_off, int64_t elems) {
    if (e->n_qslots >= 128) { fprintf(stderr, "qslots overflow\n"); exit(2); }
    e->qslots[e->n_qslots++] = (OmQuantSlot){bf16_off, 0, 0, elems};
}

static const OmQuantSlot *find_qslot(const OmEngine *e, int64_t bf16_off) {
    for (int i = 0; i < e->n_qslots; i++) {
        if (e->qslots[i].bf16_off == bf16_off) return &e->qslots[i];
    }
    fprintf(stderr, "missing qslot for offset %lld\n", (long long)bf16_off);
    exit(3);
}

static int64_t pack_bf16_reg(OmEngine *e, uint8_t *base, int64_t *cursor, const uint16_t *src, int64_t elems) {
    int64_t off = *cursor;
    memcpy(base + off, src, (size_t)elems * 2);
    *cursor = align256(off + elems * 2);
    register_qslot(e, off, elems);
    return off;
}

static int detect_has_chat_template(const char *model_dir) {
    char tc_path[512];
    snprintf(tc_path, sizeof tc_path, "%s/tokenizer_config.json", model_dir);
    FILE *f = fopen(tc_path, "rb");
    if (!f) return 0;
    fseek(f, 0, SEEK_END);
    long sz = ftell(f);
    fseek(f, 0, SEEK_SET);
    if (sz <= 0 || sz > (1L << 20)) { fclose(f); return 0; }
    char *buf = malloc((size_t)sz + 1);
    if (!buf) { fclose(f); return 0; }
    size_t rd = fread(buf, 1, (size_t)sz, f);
    buf[rd] = '\0';
    fclose(f);
    const char *p = strstr(buf, "\"chat_template\"");
    int found = 0;
    if (p) {
        const char *colon = strchr(p + 15, ':');
        if (colon) {
            colon++;
            while (*colon && isspace((unsigned char)*colon)) colon++;
            if (*colon == '"' || *colon == '[' || *colon == '{') found = 1;
        }
    }
    free(buf);
    return found;
}

static const char *ship_status_name(coax_t_OlmicroShipStatus st) {
    switch (st) {
    case COAX_OlmicroShipStatus_ok: return "ok";
    case COAX_OlmicroShipStatus_shape: return "shape";
    case COAX_OlmicroShipStatus_capacity: return "capacity";
    case COAX_OlmicroShipStatus_base_model_chat_refused: return "base_model_chat_refused";
    case COAX_OlmicroShipStatus_narrow_ssm_state_refused: return "narrow_ssm_state_refused";
    case COAX_OlmicroShipStatus_speculation_slower: return "speculation_slower";
    case COAX_OlmicroShipStatus_unquarantined_update: return "unquarantined_update";
    case COAX_OlmicroShipStatus_budget_exceeded: return "budget_exceeded";
    default: return "unknown";
    }
}

static int64_t pack_f32_from_bf16(uint8_t *base, int64_t *cursor, const uint16_t *src, int64_t elems) {
    int64_t off = *cursor;
    float *dst = (float *)(base + off);
    for (int64_t i = 0; i < elems; i++) dst[i] = bf16_to_f32(src[i]);
    *cursor = align256(off + elems * 4);
    return off;
}

static void om_init(OmEngine *e, const StFile *sf, const char *metal_dir, int max_batch_tokens,
                    int max_seq, int weight_bits, int attn_splits, int keep_bf16_for_cpu, double *compile_sec) {
    memset(e, 0, sizeof *e);
    e->max_batch_tokens = max_batch_tokens;
    e->max_seq = max_seq;
    e->weight_bits = weight_bits;
    e->attn_splits = attn_splits;
    PM_MUST(pm_open(&e->dev));

    char path[512];
    size_t len = 0;
    double c0 = 0, c1 = 0, c2 = 0, c3 = 0;
    snprintf(path, sizeof path, "%s/project.metal", metal_dir);
    char *s0 = read_text_file(path, &len);
    PM_MUST(pm_compile(s0, len, "project.metal", &e->mod_proj, &c0));
    free(s0);

    snprintf(path, sizeof path, "%s/layer.metal", metal_dir);
    char *s1 = read_text_file(path, &len);
    PM_MUST(pm_compile(s1, len, "layer.metal", &e->mod_layer, &c1));
    free(s1);

    snprintf(path, sizeof path, "%s/olmicro-kernels.metal", metal_dir);
    char *s2 = read_text_file(path, &len);
    PM_MUST(pm_compile(s2, len, "olmicro-kernels.metal", &e->mod_om, &c2));
    free(s2);

    snprintf(path, sizeof path, "%s/olmicro-fast-kernels.metal", metal_dir);
    char *s3 = read_text_file(path, &len);
    PM_MUST(pm_compile_fast(s3, len, "olmicro-fast-kernels.metal", &e->mod_fast, &c3));
    free(s3);
    *compile_sec = c0 + c1 + c2 + c3;

    PM_MUST(pm_kernel(e->mod_proj, "dv_matvec", &e->k_matvec));
    PM_MUST(pm_kernel(e->mod_proj, "dv_reduce", &e->k_reduce));
    PM_MUST(pm_kernel(e->mod_proj, "dv_project", &e->k_project));
    PM_MUST(pm_kernel(e->mod_layer, "dl_conv_state", &e->k_conv_state));
    PM_MUST(pm_kernel(e->mod_layer, "dl_add", &e->k_add));
    PM_MUST(pm_kernel(e->mod_layer, "dl_swiglu", &e->k_swiglu));
    PM_MUST(pm_kernel(e->mod_om, "om_embed_norm", &e->k_embed_norm));
    PM_MUST(pm_kernel(e->mod_om, "om_rmsnorm", &e->k_rmsnorm));
    PM_MUST(pm_kernel(e->mod_om, "om_gdn_gates", &e->k_gdn_gates));
    PM_MUST(pm_kernel(e->mod_om, "om_gdn_qk", &e->k_gdn_qk));
    PM_MUST(pm_kernel(e->mod_om, "om_gdn_scan_state", &e->k_gdn_scan));
    PM_MUST(pm_kernel(e->mod_om, "om_gdn_gate_norm", &e->k_gdn_gate_norm));
    PM_MUST(pm_kernel(e->mod_om, "om_qk_norm_nope", &e->k_qk_norm_nope));
    PM_MUST(pm_kernel(e->mod_om, "om_attn_causal_gated", &e->k_attn_causal));
    PM_MUST(pm_kernel(e->mod_fast, "om_q8_quantize_block", &e->k_q8_quant));
    PM_MUST(pm_kernel(e->mod_fast, "om_q4_quantize_block", &e->k_q4_quant));
    PM_MUST(pm_kernel(e->mod_fast, "om_q8_matvec", &e->k_q8_matvec));
    PM_MUST(pm_kernel(e->mod_fast, "om_q4_matvec", &e->k_q4_matvec));
    PM_MUST(pm_kernel(e->mod_fast, "om_q8_gemm_tiled", &e->k_q8_gemm));
    PM_MUST(pm_kernel(e->mod_fast, "om_attn_splitk_part", &e->k_attn_splitk_part));
    PM_MUST(pm_kernel(e->mod_fast, "om_attn_splitk_reduce", &e->k_attn_splitk_reduce));

    /* Allocate weight arenas (450 MB BF16 + 2 MB F32). */
    PM_MUST(pm_alloc(460ULL * 1024ULL * 1024ULL, &e->w_arena));
    PM_MUST(pm_alloc(2ULL * 1024ULL * 1024ULL, &e->f32_arena));
    uint8_t *wb = (uint8_t *)pm_contents(e->w_arena);
    uint8_t *fb = (uint8_t *)pm_contents(e->f32_arena);
    int64_t wc = 0, fc = 0;

    e->embed_bf16 = st_bf16(sf, "model.embed_tokens.weight", (int64_t)OM_VOCAB * OM_D_MODEL);
    e->f_embed_norm = pack_f32_from_bf16(fb, &fc, st_bf16(sf, "model.embed_norm.weight", OM_D_MODEL), OM_D_MODEL);
    e->f_final_norm = pack_f32_from_bf16(fb, &fc, st_bf16(sf, "model.norm.weight", OM_D_MODEL), OM_D_MODEL);
    e->w_lm_head = pack_bf16_reg(e, wb, &wc, st_bf16(sf, "lm_head.weight", (int64_t)OM_VOCAB * OM_D_MODEL), (int64_t)OM_VOCAB * OM_D_MODEL);

    char tname[160];
    for (int l = 0; l < OM_N_LAYERS; l++) {
        LayerWeights *lw = &e->layers[l];
        lw->is_attn = ((l % 5) == 4);

        snprintf(tname, sizeof tname, "model.layers.%d.input_layernorm.weight", l);
        lw->in_norm = pack_f32_from_bf16(fb, &fc, st_bf16(sf, tname, OM_D_MODEL), OM_D_MODEL);
        snprintf(tname, sizeof tname, "model.layers.%d.post_attention_layernorm.weight", l);
        lw->post_attn_norm = pack_f32_from_bf16(fb, &fc, st_bf16(sf, tname, OM_D_MODEL), OM_D_MODEL);
        snprintf(tname, sizeof tname, "model.layers.%d.ffn_layernorm.weight", l);
        lw->ffn_norm = pack_f32_from_bf16(fb, &fc, st_bf16(sf, tname, OM_D_MODEL), OM_D_MODEL);
        snprintf(tname, sizeof tname, "model.layers.%d.post_feedforward_layernorm.weight", l);
        lw->post_ffn_norm = pack_f32_from_bf16(fb, &fc, st_bf16(sf, tname, OM_D_MODEL), OM_D_MODEL);

        snprintf(tname, sizeof tname, "model.layers.%d.mlp.gate_proj.weight", l);
        lw->gate_proj = pack_bf16_reg(e, wb, &wc, st_bf16(sf, tname, (int64_t)OM_FFN_HIDDEN * OM_D_MODEL), (int64_t)OM_FFN_HIDDEN * OM_D_MODEL);
        snprintf(tname, sizeof tname, "model.layers.%d.mlp.up_proj.weight", l);
        lw->up_proj = pack_bf16_reg(e, wb, &wc, st_bf16(sf, tname, (int64_t)OM_FFN_HIDDEN * OM_D_MODEL), (int64_t)OM_FFN_HIDDEN * OM_D_MODEL);
        snprintf(tname, sizeof tname, "model.layers.%d.mlp.down_proj.weight", l);
        lw->down_proj = pack_bf16_reg(e, wb, &wc, st_bf16(sf, tname, (int64_t)OM_D_MODEL * OM_FFN_HIDDEN), (int64_t)OM_D_MODEL * OM_FFN_HIDDEN);

        if (!lw->is_attn) {
            /* Fuse [q_proj (1024x640); k_proj (1024x640); v_proj (2048x640)] into contiguous [4096, 640]. */
            lw->qkv_proj = wc;
            snprintf(tname, sizeof tname, "model.layers.%d.linear_attn.q_proj.weight", l);
            memcpy(wb + wc, st_bf16(sf, tname, 1024LL * OM_D_MODEL), 1024ULL * OM_D_MODEL * 2);
            wc += 1024LL * OM_D_MODEL * 2;
            snprintf(tname, sizeof tname, "model.layers.%d.linear_attn.k_proj.weight", l);
            memcpy(wb + wc, st_bf16(sf, tname, 1024LL * OM_D_MODEL), 1024ULL * OM_D_MODEL * 2);
            wc += 1024LL * OM_D_MODEL * 2;
            snprintf(tname, sizeof tname, "model.layers.%d.linear_attn.v_proj.weight", l);
            memcpy(wb + wc, st_bf16(sf, tname, 2048LL * OM_D_MODEL), 2048ULL * OM_D_MODEL * 2);
            wc = align256(wc + 2048LL * OM_D_MODEL * 2);
            register_qslot(e, lw->qkv_proj, (int64_t)OM_GDN_CH * OM_D_MODEL);

            snprintf(tname, sizeof tname, "model.layers.%d.linear_attn.g_proj.weight", l);
            lw->g_proj = pack_bf16_reg(e, wb, &wc, st_bf16(sf, tname, (int64_t)OM_GDN_VDIM * OM_D_MODEL), (int64_t)OM_GDN_VDIM * OM_D_MODEL);
            snprintf(tname, sizeof tname, "model.layers.%d.linear_attn.a_proj.weight", l);
            lw->a_proj = pack_bf16_reg(e, wb, &wc, st_bf16(sf, tname, (int64_t)OM_GDN_HEADS * OM_D_MODEL), (int64_t)OM_GDN_HEADS * OM_D_MODEL);
            snprintf(tname, sizeof tname, "model.layers.%d.linear_attn.b_proj.weight", l);
            lw->b_proj = pack_bf16_reg(e, wb, &wc, st_bf16(sf, tname, (int64_t)OM_GDN_HEADS * OM_D_MODEL), (int64_t)OM_GDN_HEADS * OM_D_MODEL);
            snprintf(tname, sizeof tname, "model.layers.%d.linear_attn.o_proj.weight", l);
            lw->o_proj = pack_bf16_reg(e, wb, &wc, st_bf16(sf, tname, (int64_t)OM_D_MODEL * OM_GDN_VDIM), (int64_t)OM_D_MODEL * OM_GDN_VDIM);

            /* Concatenate [q_conv1d (1024x4) | k_conv1d (1024x4) | v_conv1d (2048x4)] into [4096 * 4] f32. */
            lw->conv_w = fc;
            float *cdst = (float *)(fb + fc);
            snprintf(tname, sizeof tname, "model.layers.%d.linear_attn.q_conv1d.weight", l);
            const uint16_t *qc = st_bf16(sf, tname, 1024 * 4);
            for (int i = 0; i < 1024 * 4; i++) cdst[i] = bf16_to_f32(qc[i]);
            snprintf(tname, sizeof tname, "model.layers.%d.linear_attn.k_conv1d.weight", l);
            const uint16_t *kc = st_bf16(sf, tname, 1024 * 4);
            for (int i = 0; i < 1024 * 4; i++) cdst[1024 * 4 + i] = bf16_to_f32(kc[i]);
            snprintf(tname, sizeof tname, "model.layers.%d.linear_attn.v_conv1d.weight", l);
            const uint16_t *vc = st_bf16(sf, tname, 2048 * 4);
            for (int i = 0; i < 2048 * 4; i++) cdst[2048 * 4 + i] = bf16_to_f32(vc[i]);
            fc = align256(fc + OM_GDN_CH * 4 * 4);

            snprintf(tname, sizeof tname, "model.layers.%d.linear_attn.A_log", l);
            lw->a_log = pack_f32_from_bf16(fb, &fc, st_bf16(sf, tname, OM_GDN_HEADS), OM_GDN_HEADS);
            snprintf(tname, sizeof tname, "model.layers.%d.linear_attn.dt_bias", l);
            lw->dt_bias = pack_f32_from_bf16(fb, &fc, st_bf16(sf, tname, OM_GDN_HEADS), OM_GDN_HEADS);
            snprintf(tname, sizeof tname, "model.layers.%d.linear_attn.o_norm.weight", l);
            lw->o_norm = pack_f32_from_bf16(fb, &fc, st_bf16(sf, tname, OM_GDN_DV), OM_GDN_DV);

            /* Strictly 32-bit FP32 GDN recurrent state [8, 256, 128] & conv1d history! */
            PM_MUST(pm_alloc((size_t)3 * OM_GDN_CH * 4, &e->gdn_hist[l]));
            PM_MUST(pm_alloc((size_t)OM_GDN_HEADS * OM_GDN_DV * OM_GDN_DK * 4, &e->gdn_state[l]));
        } else {
            snprintf(tname, sizeof tname, "model.layers.%d.self_attn.q_proj.weight", l);
            lw->q_proj = pack_bf16_reg(e, wb, &wc, st_bf16(sf, tname, (int64_t)OM_ATTN_DIM * OM_D_MODEL), (int64_t)OM_ATTN_DIM * OM_D_MODEL);
            snprintf(tname, sizeof tname, "model.layers.%d.self_attn.k_proj.weight", l);
            lw->k_proj = pack_bf16_reg(e, wb, &wc, st_bf16(sf, tname, (int64_t)OM_ATTN_DIM * OM_D_MODEL), (int64_t)OM_ATTN_DIM * OM_D_MODEL);
            snprintf(tname, sizeof tname, "model.layers.%d.self_attn.v_proj.weight", l);
            lw->v_proj = pack_bf16_reg(e, wb, &wc, st_bf16(sf, tname, (int64_t)OM_ATTN_DIM * OM_D_MODEL), (int64_t)OM_ATTN_DIM * OM_D_MODEL);
            snprintf(tname, sizeof tname, "model.layers.%d.self_attn.attn_gate.weight", l);
            lw->attn_gate = pack_bf16_reg(e, wb, &wc, st_bf16(sf, tname, (int64_t)OM_ATTN_DIM * OM_D_MODEL), (int64_t)OM_ATTN_DIM * OM_D_MODEL);
            snprintf(tname, sizeof tname, "model.layers.%d.self_attn.o_proj.weight", l);
            lw->o_proj = pack_bf16_reg(e, wb, &wc, st_bf16(sf, tname, (int64_t)OM_D_MODEL * OM_ATTN_DIM), (int64_t)OM_D_MODEL * OM_ATTN_DIM);

            snprintf(tname, sizeof tname, "model.layers.%d.self_attn.q_norm.weight", l);
            lw->q_norm = pack_f32_from_bf16(fb, &fc, st_bf16(sf, tname, OM_HEAD_DIM), OM_HEAD_DIM);
            snprintf(tname, sizeof tname, "model.layers.%d.self_attn.k_norm.weight", l);
            lw->k_norm = pack_f32_from_bf16(fb, &fc, st_bf16(sf, tname, OM_HEAD_DIM), OM_HEAD_DIM);

            PM_MUST(pm_alloc((size_t)max_seq * OM_ATTN_DIM * 4, &e->attn_k_cache[l]));
            PM_MUST(pm_alloc((size_t)max_seq * OM_ATTN_DIM * 4, &e->attn_v_cache[l]));
        }
    }
    e->w_arena_bytes = (size_t)wc;

    if (weight_bits == 8 || weight_bits == 4) {
        int64_t q_cur = 0, sc_cur = 0;
        for (int i = 0; i < e->n_qslots; i++) {
            int64_t elems = e->qslots[i].elems;
            int64_t blocks = elems / 32;
            int64_t words = (weight_bits == 8) ? (elems / 4) : (elems / 8);
            e->qslots[i].q_off = q_cur;
            e->qslots[i].sc_off = sc_cur;
            q_cur = align256(q_cur + words * 4);
            sc_cur = align256(sc_cur + blocks * 4);
        }
        PM_MUST(pm_alloc((size_t)q_cur, &e->q_arena));
        PM_MUST(pm_alloc((size_t)sc_cur, &e->q_scale_arena));
        e->q_total_bytes = (size_t)q_cur + (size_t)sc_cur;

        PmBatch qbatch;
        PM_MUST(pm_begin(&qbatch));
        PmKernel qkern = (weight_bits == 8) ? e->k_q8_quant : e->k_q4_quant;
        for (int i = 0; i < e->n_qslots; i++) {
            int64_t elems = e->qslots[i].elems;
            int64_t blocks = elems / 32;
            int64_t words = (weight_bits == 8) ? (elems / 4) : (elems / 8);
            PmArg qa[3] = {
                arg_v(e->w_arena, e->qslots[i].bf16_off, elems),
                arg_v(e->q_arena, e->qslots[i].q_off, words),
                arg_v(e->q_scale_arena, e->qslots[i].sc_off, blocks)
            };
            PM_MUST(pm_launch(qbatch, qkern, blocks, 1, 256, qa, 3));
        }
        double q_sec = 0.0;
        PM_MUST(pm_wait(qbatch, &q_sec));
        pm_mark_readonly(e->q_arena);
        pm_mark_readonly(e->q_scale_arena);
        if (!keep_bf16_for_cpu) {
            PM_MUST(pm_free(e->w_arena));
            e->w_arena = NULL;
        }
    }
    if (e->w_arena) pm_mark_readonly(e->w_arena);
    pm_mark_readonly(e->f32_arena);

    size_t T = (size_t)max_batch_tokens;
    size_t max_splits = (size_t)(attn_splits > 1 ? attn_splits : 1);
    PM_MUST(pm_alloc(T * OM_D_MODEL * 4, &e->b_embed));
    PM_MUST(pm_alloc(T * OM_D_MODEL * 4, &e->b_x));
    PM_MUST(pm_alloc(T * OM_D_MODEL * 4, &e->b_xnorm));
    PM_MUST(pm_alloc(T * OM_D_MODEL * 4, &e->b_sub));
    PM_MUST(pm_alloc(T * OM_D_MODEL * 4, &e->b_subnorm));
    PM_MUST(pm_alloc(T * OM_GDN_CH * 4, &e->b_qkv));
    PM_MUST(pm_alloc(T * OM_GDN_CH * 4, &e->b_conv));
    PM_MUST(pm_alloc(T * OM_ATTN_DIM * 4, &e->b_q));
    PM_MUST(pm_alloc(T * OM_ATTN_DIM * 4, &e->b_k));
    PM_MUST(pm_alloc(T * OM_GDN_HEADS * 4, &e->b_a));
    PM_MUST(pm_alloc(T * OM_GDN_HEADS * 4, &e->b_b));
    PM_MUST(pm_alloc(T * OM_GDN_HEADS * 4, &e->b_beta));
    PM_MUST(pm_alloc(T * OM_GDN_HEADS * 4, &e->b_decay));
    PM_MUST(pm_alloc(T * OM_GDN_VDIM * 4, &e->b_g));
    PM_MUST(pm_alloc(T * OM_GDN_VDIM * 4, &e->b_scan));
    PM_MUST(pm_alloc(T * OM_GDN_VDIM * 4, &e->b_gated));
    PM_MUST(pm_alloc(T * OM_ATTN_DIM * 4, &e->b_agate));
    PM_MUST(pm_alloc(T * OM_ATTN_DIM * 4, &e->b_aout));
    PM_MUST(pm_alloc(T * OM_N_HEADS * max_splits * 4, &e->b_split_m));
    PM_MUST(pm_alloc(T * OM_N_HEADS * max_splits * 4, &e->b_split_l));
    PM_MUST(pm_alloc(T * OM_N_HEADS * max_splits * OM_HEAD_DIM * 4, &e->b_split_acc));
    PM_MUST(pm_alloc(T * OM_FFN_HIDDEN * 4, &e->b_mgate));
    PM_MUST(pm_alloc(T * OM_FFN_HIDDEN * 4, &e->b_mup));
    PM_MUST(pm_alloc(T * OM_FFN_HIDDEN * 4, &e->b_mmid));
    PM_MUST(pm_alloc((size_t)OM_VOCAB * 4, &e->b_logits));
    PM_MUST(pm_alloc((size_t)16 * OM_VOCAB * 4, &e->b_partial));
}

static void om_reset_state(OmEngine *e) {
    for (int l = 0; l < OM_N_LAYERS; l++) {
        if (!e->layers[l].is_attn) {
            memset(pm_contents(e->gdn_hist[l]), 0, (size_t)3 * OM_GDN_CH * 4);
            memset(pm_contents(e->gdn_state[l]), 0, (size_t)OM_GDN_HEADS * OM_GDN_DV * OM_GDN_DK * 4);
        } else {
            memset(pm_contents(e->attn_k_cache[l]), 0, (size_t)e->max_seq * OM_ATTN_DIM * 4);
            memset(pm_contents(e->attn_v_cache[l]), 0, (size_t)e->max_seq * OM_ATTN_DIM * 4);
        }
    }
}

/* Encode projection on Metal: Q8/Q4 quantized or BF16 exact kernels. */
static void metal_linear(OmEngine *e, PmBatch batch, int64_t rows, int64_t cols, int64_t tokens,
                         int64_t w_off, PmBuffer x_buf, int64_t x_off, PmBuffer out_buf, int64_t out_off) {
    if (e->weight_bits == 8) {
        const OmQuantSlot *qs = find_qslot(e, w_off);
        int64_t words = (rows * cols) / 4;
        int64_t blocks = (rows * cols) / 32;
        if (tokens == 1) {
            PmArg mv_args[6] = {
                arg_i(rows), arg_i(cols),
                arg_v(e->q_arena, qs->q_off, words),
                arg_v(e->q_scale_arena, qs->sc_off, blocks),
                arg_v(x_buf, x_off, cols),
                arg_v(e->b_partial, 0, rows * 16)
            };
            PM_MUST(pm_launch(batch, e->k_q8_matvec, rows * 16, 1, 256, mv_args, 6));
            PmArg rd_args[4] = {
                arg_i(rows), arg_i(16),
                arg_v(e->b_partial, 0, rows * 16),
                arg_v(out_buf, out_off, rows)
            };
            PM_MUST(pm_launch(batch, e->k_reduce, rows, 1, 256, rd_args, 4));
        } else {
            int64_t tiles = (tokens + 7) / 8;
            int64_t items = (rows / 4) * tiles;
            PmArg gm_args[7] = {
                arg_i(rows), arg_i(cols), arg_i(tokens),
                arg_v(e->q_arena, qs->q_off, words),
                arg_v(e->q_scale_arena, qs->sc_off, blocks),
                arg_v(x_buf, x_off, tokens * cols),
                arg_v(out_buf, out_off, tokens * rows)
            };
            PM_MUST(pm_launch(batch, e->k_q8_gemm, items, 1, 256, gm_args, 7));
        }
        return;
    }
    if (e->weight_bits == 4) {
        const OmQuantSlot *qs = find_qslot(e, w_off);
        int64_t words = (rows * cols) / 8;
        int64_t blocks = (rows * cols) / 32;
        for (int64_t t = 0; t < tokens; t++) {
            PmArg mv_args[6] = {
                arg_i(rows), arg_i(cols),
                arg_v(e->q_arena, qs->q_off, words),
                arg_v(e->q_scale_arena, qs->sc_off, blocks),
                arg_v(x_buf, x_off + t * cols * 4, cols),
                arg_v(e->b_partial, 0, rows * 16)
            };
            PM_MUST(pm_launch(batch, e->k_q4_matvec, rows * 16, 1, 256, mv_args, 6));
            PmArg rd_args[4] = {
                arg_i(rows), arg_i(16),
                arg_v(e->b_partial, 0, rows * 16),
                arg_v(out_buf, out_off + t * rows * 4, rows)
            };
            PM_MUST(pm_launch(batch, e->k_reduce, rows, 1, 256, rd_args, 4));
        }
        return;
    }
    if (tokens == 1) {
        PmArg mv_args[5] = {
            arg_i(rows), arg_i(cols),
            arg_v(e->w_arena, w_off, (rows * cols) / 4),
            arg_v(x_buf, x_off, cols),
            arg_v(e->b_partial, 0, rows * 16)
        };
        PM_MUST(pm_launch(batch, e->k_matvec, rows * 16, 1, 256, mv_args, 5));
        PmArg rd_args[4] = {
            arg_i(rows), arg_i(16),
            arg_v(e->b_partial, 0, rows * 16),
            arg_v(out_buf, out_off, rows)
        };
        PM_MUST(pm_launch(batch, e->k_reduce, rows, 1, 256, rd_args, 4));
    } else {
        int64_t tiles = (tokens + 7) / 8;
        int64_t items = (rows / 4) * tiles;
        PmArg pr_args[7] = {
            arg_i(rows), arg_i(cols), arg_i(tokens), arg_i(1),
            arg_v(e->w_arena, w_off, (rows * cols) / 4),
            arg_v(x_buf, x_off, tokens * cols),
            arg_v(out_buf, out_off, tokens * rows)
        };
        PM_MUST(pm_launch(batch, e->k_project, items, 1, 256, pr_args, 7));
    }
}

/* Run `tokens` consecutive tokens starting at `start_pos` on Metal in a SINGLE command buffer! */
static void om_forward_metal(OmEngine *e, const int64_t *token_ids, int64_t tokens, int64_t start_pos,
                             int compute_logits, double *gpu_sec) {
    float *emb = (float *)pm_contents(e->b_embed);
    for (int64_t t = 0; t < tokens; t++) {
        const uint16_t *row = e->embed_bf16 + token_ids[t] * OM_D_MODEL;
        for (int i = 0; i < OM_D_MODEL; i++) emb[t * OM_D_MODEL + i] = bf16_to_f32(row[i]);
    }
    int64_t mode = (start_pos == 0) ? 2 : 3;

    PmBatch batch;
    PM_MUST(pm_begin(&batch));

    /* Scaled + normalized embedding. */
    PmArg a_emb[5] = {
        arg_i(OM_D_MODEL), arg_f32(OM_RMS_EPS),
        arg_v(e->b_embed, 0, tokens * OM_D_MODEL),
        arg_v(e->f32_arena, e->f_embed_norm, OM_D_MODEL),
        arg_v(e->b_x, 0, tokens * OM_D_MODEL)
    };
    PM_MUST(pm_launch(batch, e->k_embed_norm, tokens, 1, 64, a_emb, 5));

    for (int l = 0; l < OM_N_LAYERS; l++) {
        const LayerWeights *lw = &e->layers[l];
        /* Pre-mixer RMSNorm. */
        PmArg a_in[5] = {
            arg_i(OM_D_MODEL), arg_f32(OM_RMS_EPS),
            arg_v(e->b_x, 0, tokens * OM_D_MODEL),
            arg_v(e->f32_arena, lw->in_norm, OM_D_MODEL),
            arg_v(e->b_xnorm, 0, tokens * OM_D_MODEL)
        };
        PM_MUST(pm_launch(batch, e->k_rmsnorm, tokens, 1, 64, a_in, 5));

        if (!lw->is_attn) {
            /* Gated DeltaNet block. */
            metal_linear(e, batch, OM_GDN_CH, OM_D_MODEL, tokens, lw->qkv_proj, e->b_xnorm, 0, e->b_qkv, 0);
            metal_linear(e, batch, OM_GDN_VDIM, OM_D_MODEL, tokens, lw->g_proj, e->b_xnorm, 0, e->b_g, 0);
            metal_linear(e, batch, OM_GDN_HEADS, OM_D_MODEL, tokens, lw->a_proj, e->b_xnorm, 0, e->b_a, 0);
            metal_linear(e, batch, OM_GDN_HEADS, OM_D_MODEL, tokens, lw->b_proj, e->b_xnorm, 0, e->b_b, 0);

            PmArg a_conv[7] = {
                arg_i(OM_GDN_CH), arg_i(tokens),
                arg_v(e->b_qkv, 0, tokens * OM_GDN_CH),
                arg_v(e->f32_arena, lw->conv_w, OM_GDN_CH * 4),
                arg_v(e->b_conv, 0, tokens * OM_GDN_CH),
                arg_v(e->gdn_hist[l], 0, 3 * OM_GDN_CH),
                arg_i(mode)
            };
            PM_MUST(pm_launch(batch, e->k_conv_state, OM_GDN_CH, 1, 256, a_conv, 7));

            PmArg a_gates[7] = {
                arg_i(OM_GDN_HEADS),
                arg_v(e->b_a, 0, tokens * OM_GDN_HEADS),
                arg_v(e->b_b, 0, tokens * OM_GDN_HEADS),
                arg_v(e->f32_arena, lw->a_log, OM_GDN_HEADS),
                arg_v(e->f32_arena, lw->dt_bias, OM_GDN_HEADS),
                arg_v(e->b_beta, 0, tokens * OM_GDN_HEADS),
                arg_v(e->b_decay, 0, tokens * OM_GDN_HEADS)
            };
            PM_MUST(pm_launch(batch, e->k_gdn_gates, tokens * OM_GDN_HEADS, 1, 64, a_gates, 7));

            PmArg a_qk[5] = {
                arg_i(OM_GDN_HEADS), arg_i(OM_GDN_CH),
                arg_v(e->b_conv, 0, tokens * OM_GDN_CH),
                arg_v(e->b_q, 0, tokens * OM_ATTN_DIM),
                arg_v(e->b_k, 0, tokens * OM_ATTN_DIM)
            };
            PM_MUST(pm_launch(batch, e->k_gdn_qk, tokens * OM_GDN_HEADS, 1, 64, a_qk, 5));

            PmArg a_scan[11] = {
                arg_i(tokens), arg_i(OM_GDN_HEADS), arg_i(OM_GDN_CH),
                arg_v(e->b_conv, 0, tokens * OM_GDN_CH),
                arg_v(e->b_q, 0, tokens * OM_ATTN_DIM),
                arg_v(e->b_k, 0, tokens * OM_ATTN_DIM),
                arg_v(e->b_beta, 0, tokens * OM_GDN_HEADS),
                arg_v(e->b_decay, 0, tokens * OM_GDN_HEADS),
                arg_v(e->b_scan, 0, tokens * OM_GDN_VDIM),
                arg_v(e->gdn_state[l], 0, (int64_t)OM_GDN_HEADS * OM_GDN_DV * OM_GDN_DK),
                arg_i(mode)
            };
            PM_MUST(pm_launch(batch, e->k_gdn_scan, OM_GDN_VDIM, 1, 256, a_scan, 11));

            PmArg a_gn[5] = {
                arg_f32(OM_GDN_EPS),
                arg_v(e->b_scan, 0, tokens * OM_GDN_VDIM),
                arg_v(e->f32_arena, lw->o_norm, OM_GDN_DV),
                arg_v(e->b_g, 0, tokens * OM_GDN_VDIM),
                arg_v(e->b_gated, 0, tokens * OM_GDN_VDIM)
            };
            PM_MUST(pm_launch(batch, e->k_gdn_gate_norm, tokens * OM_GDN_HEADS, 1, 64, a_gn, 5));

            metal_linear(e, batch, OM_D_MODEL, OM_GDN_VDIM, tokens, lw->o_proj, e->b_gated, 0, e->b_sub, 0);
        } else {
            /* NoPE gated full-attention block. */
            int64_t kv_off = start_pos * OM_ATTN_DIM * 4;
            metal_linear(e, batch, OM_ATTN_DIM, OM_D_MODEL, tokens, lw->q_proj, e->b_xnorm, 0, e->b_qkv, 0);
            metal_linear(e, batch, OM_ATTN_DIM, OM_D_MODEL, tokens, lw->k_proj, e->b_xnorm, 0, e->b_conv, 0);
            metal_linear(e, batch, OM_ATTN_DIM, OM_D_MODEL, tokens, lw->v_proj, e->b_xnorm, 0, e->attn_v_cache[l], kv_off);
            metal_linear(e, batch, OM_ATTN_DIM, OM_D_MODEL, tokens, lw->attn_gate, e->b_xnorm, 0, e->b_agate, 0);

            PmArg a_qkn[9] = {
                arg_i(OM_N_HEADS), arg_i(OM_N_KV_HEADS), arg_f32(OM_RMS_EPS),
                arg_v(e->b_qkv, 0, tokens * OM_ATTN_DIM),
                arg_v(e->b_conv, 0, tokens * OM_ATTN_DIM),
                arg_v(e->f32_arena, lw->q_norm, OM_HEAD_DIM),
                arg_v(e->f32_arena, lw->k_norm, OM_HEAD_DIM),
                arg_v(e->b_q, 0, tokens * OM_ATTN_DIM),
                arg_v(e->attn_k_cache[l], kv_off, tokens * OM_ATTN_DIM)
            };
            PM_MUST(pm_launch(batch, e->k_qk_norm_nope, tokens * (OM_N_HEADS + OM_N_KV_HEADS), 1, 64, a_qkn, 9));

            if (e->attn_splits > 1) {
                int64_t splits = e->attn_splits;
                int64_t th_splits = tokens * OM_N_HEADS * splits;
                PmArg a_part[10] = {
                    arg_i(start_pos), arg_i(OM_N_HEADS), arg_i(OM_N_KV_HEADS), arg_i(splits),
                    arg_v(e->b_q, 0, tokens * OM_ATTN_DIM),
                    arg_v(e->attn_k_cache[l], 0, (start_pos + tokens) * OM_ATTN_DIM),
                    arg_v(e->attn_v_cache[l], 0, (start_pos + tokens) * OM_ATTN_DIM),
                    arg_v(e->b_split_m, 0, th_splits),
                    arg_v(e->b_split_l, 0, th_splits),
                    arg_v(e->b_split_acc, 0, th_splits * OM_HEAD_DIM)
                };
                PM_MUST(pm_launch(batch, e->k_attn_splitk_part, th_splits, 1, 128, a_part, 10));

                PmArg a_red[6] = {
                    arg_i(splits),
                    arg_v(e->b_split_m, 0, th_splits),
                    arg_v(e->b_split_l, 0, th_splits),
                    arg_v(e->b_split_acc, 0, th_splits * OM_HEAD_DIM),
                    arg_v(e->b_agate, 0, tokens * OM_ATTN_DIM),
                    arg_v(e->b_aout, 0, tokens * OM_ATTN_DIM)
                };
                PM_MUST(pm_launch(batch, e->k_attn_splitk_reduce, tokens * OM_ATTN_DIM, 1, 256, a_red, 6));
            } else {
                PmArg a_att[8] = {
                    arg_i(start_pos), arg_i(OM_N_HEADS), arg_i(OM_N_KV_HEADS),
                    arg_v(e->b_q, 0, tokens * OM_ATTN_DIM),
                    arg_v(e->attn_k_cache[l], 0, (start_pos + tokens) * OM_ATTN_DIM),
                    arg_v(e->attn_v_cache[l], 0, (start_pos + tokens) * OM_ATTN_DIM),
                    arg_v(e->b_agate, 0, tokens * OM_ATTN_DIM),
                    arg_v(e->b_aout, 0, tokens * OM_ATTN_DIM)
                };
                PM_MUST(pm_launch(batch, e->k_attn_causal, tokens * OM_N_HEADS, 1, 64, a_att, 8));
            }

            metal_linear(e, batch, OM_D_MODEL, OM_ATTN_DIM, tokens, lw->o_proj, e->b_aout, 0, e->b_sub, 0);
        }

        /* Post-mixer RMSNorm + residual add. */
        PmArg a_pa[5] = {
            arg_i(OM_D_MODEL), arg_f32(OM_RMS_EPS),
            arg_v(e->b_sub, 0, tokens * OM_D_MODEL),
            arg_v(e->f32_arena, lw->post_attn_norm, OM_D_MODEL),
            arg_v(e->b_subnorm, 0, tokens * OM_D_MODEL)
        };
        PM_MUST(pm_launch(batch, e->k_rmsnorm, tokens, 1, 64, a_pa, 5));
        PmArg a_add1[3] = {
            arg_v(e->b_x, 0, tokens * OM_D_MODEL),
            arg_v(e->b_subnorm, 0, tokens * OM_D_MODEL),
            arg_v(e->b_x, 0, tokens * OM_D_MODEL)
        };
        PM_MUST(pm_launch(batch, e->k_add, tokens * OM_D_MODEL, 1, 256, a_add1, 3));

        /* Peri-norm SwiGLU MLP block. */
        PmArg a_fn[5] = {
            arg_i(OM_D_MODEL), arg_f32(OM_RMS_EPS),
            arg_v(e->b_x, 0, tokens * OM_D_MODEL),
            arg_v(e->f32_arena, lw->ffn_norm, OM_D_MODEL),
            arg_v(e->b_xnorm, 0, tokens * OM_D_MODEL)
        };
        PM_MUST(pm_launch(batch, e->k_rmsnorm, tokens, 1, 64, a_fn, 5));
        metal_linear(e, batch, OM_FFN_HIDDEN, OM_D_MODEL, tokens, lw->gate_proj, e->b_xnorm, 0, e->b_mgate, 0);
        metal_linear(e, batch, OM_FFN_HIDDEN, OM_D_MODEL, tokens, lw->up_proj, e->b_xnorm, 0, e->b_mup, 0);
        PmArg a_sw[3] = {
            arg_v(e->b_mgate, 0, tokens * OM_FFN_HIDDEN),
            arg_v(e->b_mup, 0, tokens * OM_FFN_HIDDEN),
            arg_v(e->b_mmid, 0, tokens * OM_FFN_HIDDEN)
        };
        PM_MUST(pm_launch(batch, e->k_swiglu, tokens * OM_FFN_HIDDEN, 1, 256, a_sw, 3));
        metal_linear(e, batch, OM_D_MODEL, OM_FFN_HIDDEN, tokens, lw->down_proj, e->b_mmid, 0, e->b_sub, 0);
        PmArg a_pf[5] = {
            arg_i(OM_D_MODEL), arg_f32(OM_RMS_EPS),
            arg_v(e->b_sub, 0, tokens * OM_D_MODEL),
            arg_v(e->f32_arena, lw->post_ffn_norm, OM_D_MODEL),
            arg_v(e->b_subnorm, 0, tokens * OM_D_MODEL)
        };
        PM_MUST(pm_launch(batch, e->k_rmsnorm, tokens, 1, 64, a_pf, 5));
        PmArg a_add2[3] = {
            arg_v(e->b_x, 0, tokens * OM_D_MODEL),
            arg_v(e->b_subnorm, 0, tokens * OM_D_MODEL),
            arg_v(e->b_x, 0, tokens * OM_D_MODEL)
        };
        PM_MUST(pm_launch(batch, e->k_add, tokens * OM_D_MODEL, 1, 256, a_add2, 3));
    }

    if (compute_logits) {
        int64_t last_off = (tokens - 1) * OM_D_MODEL * 4;
        PmArg a_fin[5] = {
            arg_i(OM_D_MODEL), arg_f32(OM_RMS_EPS),
            arg_v(e->b_x, last_off, OM_D_MODEL),
            arg_v(e->f32_arena, e->f_final_norm, OM_D_MODEL),
            arg_v(e->b_xnorm, 0, OM_D_MODEL)
        };
        PM_MUST(pm_launch(batch, e->k_rmsnorm, 1, 1, 64, a_fin, 5));
        metal_linear(e, batch, OM_VOCAB, OM_D_MODEL, 1, e->w_lm_head, e->b_xnorm, 0, e->b_logits, 0);
    }

    PM_MUST(pm_wait(batch, gpu_sec));
}

/* Exact Coax-generated C CPU execution (calling the exact same Coax kernel functions on CPU). */
static void cpu_coax_matvec(const uint8_t *wb, int64_t w_off, int64_t rows, int64_t cols,
                            float *x, float *out, float *partial) {
    coax_v_u64 vw = {(uint64_t *)(wb + w_off), (rows * cols) / 4};
    coax_v_f32 vx = {x, cols};
    coax_v_f32 vp = {partial, rows * 16};
    coax_v_f32 vo = {out, rows};
    for (int64_t i = 0; i < rows * 16; i++) dv_matvec(i, rows, cols, vw, vx, vp);
    for (int64_t i = 0; i < rows; i++) dv_reduce(i, rows, 16, vp, vo);
}

static void om_forward_coax_cpu(const OmEngine *e, const int64_t *prompt, int64_t n_tokens, float *out_logits) {
    const uint8_t *wb = (const uint8_t *)pm_contents(e->w_arena);
    const uint8_t *fb = (const uint8_t *)pm_contents(e->f32_arena);

    float *hist[OM_N_LAYERS] = {0}, *state[OM_N_LAYERS] = {0};
    float *kcache[OM_N_LAYERS] = {0}, *vcache[OM_N_LAYERS] = {0};
    for (int l = 0; l < OM_N_LAYERS; l++) {
        if (!e->layers[l].is_attn) {
            hist[l] = calloc(3 * OM_GDN_CH, sizeof(float));
            state[l] = calloc((size_t)OM_GDN_HEADS * OM_GDN_DV * OM_GDN_DK, sizeof(float));
        } else {
            kcache[l] = calloc((size_t)OM_MAX_SEQ * OM_ATTN_DIM, sizeof(float));
            vcache[l] = calloc((size_t)OM_MAX_SEQ * OM_ATTN_DIM, sizeof(float));
        }
    }
    float emb[OM_D_MODEL], x[OM_D_MODEL], xn[OM_D_MODEL], sub[OM_D_MODEL], subn[OM_D_MODEL];
    float qkv[OM_GDN_CH], conv[OM_GDN_CH], q[OM_ATTN_DIM], k[OM_ATTN_DIM];
    float a[OM_GDN_HEADS], b[OM_GDN_HEADS], beta[OM_GDN_HEADS], dec[OM_GDN_HEADS];
    float g[OM_GDN_VDIM], scan[OM_GDN_VDIM], gated[OM_GDN_VDIM];
    float agate[OM_ATTN_DIM], aout[OM_ATTN_DIM];
    float mgate[OM_FFN_HIDDEN], mup[OM_FFN_HIDDEN], mmid[OM_FFN_HIDDEN];
    float *partial = malloc((size_t)16 * OM_VOCAB * sizeof(float));

    for (int64_t pos = 0; pos < n_tokens; pos++) {
        const uint16_t *row = e->embed_bf16 + prompt[pos] * OM_D_MODEL;
        for (int i = 0; i < OM_D_MODEL; i++) emb[i] = bf16_to_f32(row[i]);
        om_embed_norm(0, OM_D_MODEL, OM_RMS_EPS,
                      (coax_v_f32){emb, OM_D_MODEL},
                      (coax_v_f32){(float *)(fb + e->f_embed_norm), OM_D_MODEL},
                      (coax_v_f32){x, OM_D_MODEL});
        int64_t mode = (pos == 0) ? 2 : 3;

        for (int l = 0; l < OM_N_LAYERS; l++) {
            const LayerWeights *lw = &e->layers[l];
            om_rmsnorm(0, OM_D_MODEL, OM_RMS_EPS, (coax_v_f32){x, OM_D_MODEL},
                       (coax_v_f32){(float *)(fb + lw->in_norm), OM_D_MODEL}, (coax_v_f32){xn, OM_D_MODEL});
            if (!lw->is_attn) {
                cpu_coax_matvec(wb, lw->qkv_proj, OM_GDN_CH, OM_D_MODEL, xn, qkv, partial);
                cpu_coax_matvec(wb, lw->g_proj, OM_GDN_VDIM, OM_D_MODEL, xn, g, partial);
                cpu_coax_matvec(wb, lw->a_proj, OM_GDN_HEADS, OM_D_MODEL, xn, a, partial);
                cpu_coax_matvec(wb, lw->b_proj, OM_GDN_HEADS, OM_D_MODEL, xn, b, partial);
                for (int64_t ch = 0; ch < OM_GDN_CH; ch++) {
                    dl_conv_state(ch, OM_GDN_CH, 1, (coax_v_f32){qkv, OM_GDN_CH},
                                  (coax_v_f32){(float *)(fb + lw->conv_w), OM_GDN_CH * 4},
                                  (coax_v_f32){conv, OM_GDN_CH}, (coax_v_f32){hist[l], 3 * OM_GDN_CH}, mode);
                }
                for (int64_t h = 0; h < OM_GDN_HEADS; h++) {
                    om_gdn_gates(h, OM_GDN_HEADS, (coax_v_f32){a, OM_GDN_HEADS}, (coax_v_f32){b, OM_GDN_HEADS},
                                 (coax_v_f32){(float *)(fb + lw->a_log), OM_GDN_HEADS},
                                 (coax_v_f32){(float *)(fb + lw->dt_bias), OM_GDN_HEADS},
                                 (coax_v_f32){beta, OM_GDN_HEADS}, (coax_v_f32){dec, OM_GDN_HEADS});
                    om_gdn_qk(h, OM_GDN_HEADS, OM_GDN_CH, (coax_v_f32){conv, OM_GDN_CH},
                              (coax_v_f32){q, OM_ATTN_DIM}, (coax_v_f32){k, OM_ATTN_DIM});
                }
                for (int64_t it = 0; it < OM_GDN_VDIM; it++) {
                    om_gdn_scan_state(it, 1, OM_GDN_HEADS, OM_GDN_CH, (coax_v_f32){conv, OM_GDN_CH},
                                      (coax_v_f32){q, OM_ATTN_DIM}, (coax_v_f32){k, OM_ATTN_DIM},
                                      (coax_v_f32){beta, OM_GDN_HEADS}, (coax_v_f32){dec, OM_GDN_HEADS},
                                      (coax_v_f32){scan, OM_GDN_VDIM},
                                      (coax_v_f32){state[l], (int64_t)OM_GDN_HEADS * OM_GDN_DV * OM_GDN_DK}, mode);
                }
                for (int64_t h = 0; h < OM_GDN_HEADS; h++) {
                    om_gdn_gate_norm(h, OM_GDN_EPS, (coax_v_f32){scan, OM_GDN_VDIM},
                                     (coax_v_f32){(float *)(fb + lw->o_norm), OM_GDN_DV},
                                     (coax_v_f32){g, OM_GDN_VDIM}, (coax_v_f32){gated, OM_GDN_VDIM});
                }
                cpu_coax_matvec(wb, lw->o_proj, OM_D_MODEL, OM_GDN_VDIM, gated, sub, partial);
            } else {
                cpu_coax_matvec(wb, lw->q_proj, OM_ATTN_DIM, OM_D_MODEL, xn, qkv, partial);
                cpu_coax_matvec(wb, lw->k_proj, OM_ATTN_DIM, OM_D_MODEL, xn, conv, partial);
                cpu_coax_matvec(wb, lw->v_proj, OM_ATTN_DIM, OM_D_MODEL, xn, vcache[l] + pos * OM_ATTN_DIM, partial);
                cpu_coax_matvec(wb, lw->attn_gate, OM_ATTN_DIM, OM_D_MODEL, xn, agate, partial);
                for (int64_t it = 0; it < OM_N_HEADS + OM_N_KV_HEADS; it++) {
                    om_qk_norm_nope(it, OM_N_HEADS, OM_N_KV_HEADS, OM_RMS_EPS,
                                    (coax_v_f32){qkv, OM_ATTN_DIM}, (coax_v_f32){conv, OM_ATTN_DIM},
                                    (coax_v_f32){(float *)(fb + lw->q_norm), OM_HEAD_DIM},
                                    (coax_v_f32){(float *)(fb + lw->k_norm), OM_HEAD_DIM},
                                    (coax_v_f32){q, OM_ATTN_DIM},
                                    (coax_v_f32){kcache[l] + pos * OM_ATTN_DIM, OM_ATTN_DIM});
                }
                for (int64_t h = 0; h < OM_N_HEADS; h++) {
                    om_attn_causal_gated(h, pos, OM_N_HEADS, OM_N_KV_HEADS,
                                         (coax_v_f32){q, OM_ATTN_DIM},
                                         (coax_v_f32){kcache[l], (pos + 1) * OM_ATTN_DIM},
                                         (coax_v_f32){vcache[l], (pos + 1) * OM_ATTN_DIM},
                                         (coax_v_f32){agate, OM_ATTN_DIM}, (coax_v_f32){aout, OM_ATTN_DIM});
                }
                cpu_coax_matvec(wb, lw->o_proj, OM_D_MODEL, OM_ATTN_DIM, aout, sub, partial);
            }
            om_rmsnorm(0, OM_D_MODEL, OM_RMS_EPS, (coax_v_f32){sub, OM_D_MODEL},
                       (coax_v_f32){(float *)(fb + lw->post_attn_norm), OM_D_MODEL}, (coax_v_f32){subn, OM_D_MODEL});
            for (int64_t i = 0; i < OM_D_MODEL; i++) dl_add(i, (coax_v_f32){x, OM_D_MODEL}, (coax_v_f32){subn, OM_D_MODEL}, (coax_v_f32){x, OM_D_MODEL});

            om_rmsnorm(0, OM_D_MODEL, OM_RMS_EPS, (coax_v_f32){x, OM_D_MODEL},
                       (coax_v_f32){(float *)(fb + lw->ffn_norm), OM_D_MODEL}, (coax_v_f32){xn, OM_D_MODEL});
            cpu_coax_matvec(wb, lw->gate_proj, OM_FFN_HIDDEN, OM_D_MODEL, xn, mgate, partial);
            cpu_coax_matvec(wb, lw->up_proj, OM_FFN_HIDDEN, OM_D_MODEL, xn, mup, partial);
            for (int64_t i = 0; i < OM_FFN_HIDDEN; i++) dl_swiglu(i, (coax_v_f32){mgate, OM_FFN_HIDDEN}, (coax_v_f32){mup, OM_FFN_HIDDEN}, (coax_v_f32){mmid, OM_FFN_HIDDEN});
            cpu_coax_matvec(wb, lw->down_proj, OM_D_MODEL, OM_FFN_HIDDEN, mmid, sub, partial);
            om_rmsnorm(0, OM_D_MODEL, OM_RMS_EPS, (coax_v_f32){sub, OM_D_MODEL},
                       (coax_v_f32){(float *)(fb + lw->post_ffn_norm), OM_D_MODEL}, (coax_v_f32){subn, OM_D_MODEL});
            for (int64_t i = 0; i < OM_D_MODEL; i++) dl_add(i, (coax_v_f32){x, OM_D_MODEL}, (coax_v_f32){subn, OM_D_MODEL}, (coax_v_f32){x, OM_D_MODEL});
        }
    }
    om_rmsnorm(0, OM_D_MODEL, OM_RMS_EPS, (coax_v_f32){x, OM_D_MODEL},
               (coax_v_f32){(float *)(fb + e->f_final_norm), OM_D_MODEL}, (coax_v_f32){xn, OM_D_MODEL});
    cpu_coax_matvec(wb, e->w_lm_head, OM_VOCAB, OM_D_MODEL, xn, out_logits, partial);

    free(partial);
    for (int l = 0; l < OM_N_LAYERS; l++) {
        free(hist[l]); free(state[l]); free(kcache[l]); free(vcache[l]);
    }
}

/* Independent pure-C IEEE-754 binary64 oracle (zero shared Coax code). */
static double f64_sig(double x) { return 1.0 / (1.0 + exp(-x)); }
static double f64_sp(double x) { return x > 20.0 ? x : log1p(exp(x)); }
static void f64_rms(const double *x, const float *w, int n, double eps, double *o) {
    double sq = 0.0;
    for (int i = 0; i < n; i++) sq += x[i] * x[i];
    double inv = 1.0 / sqrt(sq / (double)n + eps);
    for (int i = 0; i < n; i++) o[i] = x[i] * inv * (double)w[i];
}
static void f64_mv(const uint16_t *w, int rows, int cols, const double *x, double *o) {
    for (int r = 0; r < rows; r++) {
        const uint16_t *wr = w + (size_t)r * (size_t)cols;
        double s = 0.0;
        for (int c = 0; c < cols; c++) s += (double)bf16_to_f32(wr[c]) * x[c];
        o[r] = s;
    }
}

static void om_forward_f64_oracle(const OmEngine *e, const int64_t *prompt, int64_t n_tokens, double *out_logits) {
    const uint8_t *wb = (const uint8_t *)pm_contents(e->w_arena);
    const uint8_t *fb = (const uint8_t *)pm_contents(e->f32_arena);

    double *hist[OM_N_LAYERS] = {0}, *state[OM_N_LAYERS] = {0};
    double *kcache[OM_N_LAYERS] = {0}, *vcache[OM_N_LAYERS] = {0};
    for (int l = 0; l < OM_N_LAYERS; l++) {
        if (!e->layers[l].is_attn) {
            hist[l] = calloc(3 * OM_GDN_CH, sizeof(double));
            state[l] = calloc((size_t)OM_GDN_HEADS * OM_GDN_DK * OM_GDN_DV, sizeof(double));
        } else {
            kcache[l] = calloc((size_t)OM_MAX_SEQ * OM_ATTN_DIM, sizeof(double));
            vcache[l] = calloc((size_t)OM_MAX_SEQ * OM_ATTN_DIM, sizeof(double));
        }
    }
    double x[OM_D_MODEL], xn[OM_D_MODEL], sub[OM_D_MODEL], subn[OM_D_MODEL];
    double qkv[OM_GDN_CH], conv[OM_GDN_CH], g[OM_GDN_VDIM], a[OM_GDN_HEADS], b[OM_GDN_HEADS], gout[OM_GDN_VDIM];
    double aq[OM_ATTN_DIM], ak[OM_ATTN_DIM], ag[OM_ATTN_DIM], ao[OM_ATTN_DIM];
    double mg[OM_FFN_HIDDEN], mu[OM_FFN_HIDDEN], mm[OM_FFN_HIDDEN];

    for (int64_t pos = 0; pos < n_tokens; pos++) {
        const uint16_t *erow = e->embed_bf16 + prompt[pos] * OM_D_MODEL;
        double sc = sqrt((double)OM_D_MODEL);
        for (int i = 0; i < OM_D_MODEL; i++) xn[i] = (double)bf16_to_f32(erow[i]) * sc;
        f64_rms(xn, (const float *)(fb + e->f_embed_norm), OM_D_MODEL, 1e-6, x);

        for (int l = 0; l < OM_N_LAYERS; l++) {
            const LayerWeights *lw = &e->layers[l];
            f64_rms(x, (const float *)(fb + lw->in_norm), OM_D_MODEL, 1e-6, xn);
            if (!lw->is_attn) {
                f64_mv((const uint16_t *)(wb + lw->qkv_proj), OM_GDN_CH, OM_D_MODEL, xn, qkv);
                f64_mv((const uint16_t *)(wb + lw->g_proj), OM_GDN_VDIM, OM_D_MODEL, xn, g);
                f64_mv((const uint16_t *)(wb + lw->a_proj), OM_GDN_HEADS, OM_D_MODEL, xn, a);
                f64_mv((const uint16_t *)(wb + lw->b_proj), OM_GDN_HEADS, OM_D_MODEL, xn, b);
                const float *cw = (const float *)(fb + lw->conv_w);
                for (int ch = 0; ch < OM_GDN_CH; ch++) {
                    double h0 = hist[l][ch * 3 + 0], h1 = hist[l][ch * 3 + 1], h2 = hist[l][ch * 3 + 2], cur = qkv[ch];
                    double acc = h0 * cw[ch * 4 + 0] + h1 * cw[ch * 4 + 1] + h2 * cw[ch * 4 + 2] + cur * cw[ch * 4 + 3];
                    conv[ch] = acc * f64_sig(acc);
                    hist[l][ch * 3 + 0] = h1; hist[l][ch * 3 + 1] = h2; hist[l][ch * 3 + 2] = cur;
                }
                const float *al = (const float *)(fb + lw->a_log);
                const float *dt = (const float *)(fb + lw->dt_bias);
                const float *onw = (const float *)(fb + lw->o_norm);
                for (int h = 0; h < OM_GDN_HEADS; h++) {
                    double qn[OM_GDN_DK], kn[OM_GDN_DK], qsq = 0.0, ksq = 0.0;
                    for (int r = 0; r < OM_GDN_DK; r++) {
                        double qv = conv[h * OM_GDN_DK + r], kv = conv[1024 + h * OM_GDN_DK + r];
                        qsq += qv * qv; ksq += kv * kv;
                    }
                    double qd = sqrt(qsq + 1e-6) * sqrt(128.0), kd = sqrt(ksq + 1e-6);
                    for (int r = 0; r < OM_GDN_DK; r++) {
                        qn[r] = conv[h * OM_GDN_DK + r] / qd;
                        kn[r] = conv[1024 + h * OM_GDN_DK + r] / kd;
                    }
                    double beta = 2.0 * f64_sig(b[h]);
                    double dec = exp(-exp((double)al[h]) * f64_sp(a[h] + (double)dt[h]));
                    double raw_o[OM_GDN_DV], osq = 0.0;
                    for (int c = 0; c < OM_GDN_DV; c++) {
                        double *col = state[l] + (size_t)(h * OM_GDN_DV + c) * OM_GDN_DK;
                        double mem = 0.0;
                        for (int r = 0; r < OM_GDN_DK; r++) { col[r] *= dec; mem += col[r] * kn[r]; }
                        double delta = (conv[2048 + h * OM_GDN_DV + c] - mem) * beta;
                        double res = 0.0;
                        for (int r = 0; r < OM_GDN_DK; r++) { col[r] += kn[r] * delta; res += qn[r] * col[r]; }
                        raw_o[c] = res; osq += res * res;
                    }
                    double od = sqrt(osq / (double)OM_GDN_DV + 1e-5);
                    for (int c = 0; c < OM_GDN_DV; c++) {
                        double gv = g[h * OM_GDN_DV + c];
                        gout[h * OM_GDN_DV + c] = (raw_o[c] / od) * (double)onw[c] * (gv * f64_sig(gv));
                    }
                }
                f64_mv((const uint16_t *)(wb + lw->o_proj), OM_D_MODEL, OM_GDN_VDIM, gout, sub);
            } else {
                f64_mv((const uint16_t *)(wb + lw->q_proj), OM_ATTN_DIM, OM_D_MODEL, xn, aq);
                f64_mv((const uint16_t *)(wb + lw->k_proj), OM_ATTN_DIM, OM_D_MODEL, xn, ak);
                f64_mv((const uint16_t *)(wb + lw->v_proj), OM_ATTN_DIM, OM_D_MODEL, xn, vcache[l] + pos * OM_ATTN_DIM);
                f64_mv((const uint16_t *)(wb + lw->attn_gate), OM_ATTN_DIM, OM_D_MODEL, xn, ag);
                const float *qw = (const float *)(fb + lw->q_norm);
                const float *kw = (const float *)(fb + lw->k_norm);
                for (int h = 0; h < OM_N_HEADS; h++) {
                    f64_rms(aq + h * OM_HEAD_DIM, qw, OM_HEAD_DIM, 1e-6, aq + h * OM_HEAD_DIM);
                    f64_rms(ak + h * OM_HEAD_DIM, kw, OM_HEAD_DIM, 1e-6, kcache[l] + pos * OM_ATTN_DIM + h * OM_HEAD_DIM);
                }
                double scale = 1.0 / sqrt(128.0);
                for (int h = 0; h < OM_N_HEADS; h++) {
                    double sc[OM_MAX_SEQ], mx = -1e300;
                    for (int64_t s = 0; s <= pos; s++) {
                        double d = 0.0;
                        const double *ks = kcache[l] + s * OM_ATTN_DIM + h * OM_HEAD_DIM;
                        for (int i = 0; i < OM_HEAD_DIM; i++) d += aq[h * OM_HEAD_DIM + i] * ks[i];
                        sc[s] = d * scale;
                        if (sc[s] > mx) mx = sc[s];
                    }
                    double se = 0.0;
                    for (int64_t s = 0; s <= pos; s++) { sc[s] = exp(sc[s] - mx); se += sc[s]; }
                    for (int i = 0; i < OM_HEAD_DIM; i++) {
                        double acc = 0.0;
                        for (int64_t s = 0; s <= pos; s++) acc += (sc[s] / se) * vcache[l][s * OM_ATTN_DIM + h * OM_HEAD_DIM + i];
                        ao[h * OM_HEAD_DIM + i] = acc * f64_sig(ag[h * OM_HEAD_DIM + i]);
                    }
                }
                f64_mv((const uint16_t *)(wb + lw->o_proj), OM_D_MODEL, OM_ATTN_DIM, ao, sub);
            }
            f64_rms(sub, (const float *)(fb + lw->post_attn_norm), OM_D_MODEL, 1e-6, subn);
            for (int i = 0; i < OM_D_MODEL; i++) x[i] += subn[i];

            f64_rms(x, (const float *)(fb + lw->ffn_norm), OM_D_MODEL, 1e-6, xn);
            f64_mv((const uint16_t *)(wb + lw->gate_proj), OM_FFN_HIDDEN, OM_D_MODEL, xn, mg);
            f64_mv((const uint16_t *)(wb + lw->up_proj), OM_FFN_HIDDEN, OM_D_MODEL, xn, mu);
            for (int i = 0; i < OM_FFN_HIDDEN; i++) mm[i] = (mg[i] * f64_sig(mg[i])) * mu[i];
            f64_mv((const uint16_t *)(wb + lw->down_proj), OM_D_MODEL, OM_FFN_HIDDEN, mm, sub);
            f64_rms(sub, (const float *)(fb + lw->post_ffn_norm), OM_D_MODEL, 1e-6, subn);
            for (int i = 0; i < OM_D_MODEL; i++) x[i] += subn[i];
        }
    }
    f64_rms(x, (const float *)(fb + e->f_final_norm), OM_D_MODEL, 1e-6, xn);
    f64_mv((const uint16_t *)(wb + e->w_lm_head), OM_VOCAB, OM_D_MODEL, xn, out_logits);

    for (int l = 0; l < OM_N_LAYERS; l++) {
        free(hist[l]); free(state[l]); free(kcache[l]); free(vcache[l]);
    }
}

static int argmax_f32(const float *a, int n) {
    int best = 0;
    for (int i = 1; i < n; i++) if (a[i] > a[best]) best = i;
    return best;
}

static void print_top5_f32(const char *label, const float *a, int n) {
    int top[5] = {0, 0, 0, 0, 0};
    for (int k = 0; k < 5; k++) {
        int best = -1;
        for (int i = 0; i < n; i++) {
            int seen = 0;
            for (int j = 0; j < k; j++) if (top[j] == i) { seen = 1; break; }
            if (!seen && (best < 0 || a[i] > a[best])) best = i;
        }
        top[k] = best;
    }
    printf("%s:", label);
    for (int k = 0; k < 5; k++) printf(" %d=%.4f", top[k], (double)a[top[k]]);
    printf("\n");
}

static void print_top5_f64(const char *label, const double *a, int n) {
    int top[5] = {0, 0, 0, 0, 0};
    for (int k = 0; k < 5; k++) {
        int best = -1;
        for (int i = 0; i < n; i++) {
            int seen = 0;
            for (int j = 0; j < k; j++) if (top[j] == i) { seen = 1; break; }
            if (!seen && (best < 0 || a[i] > a[best])) best = i;
        }
        top[k] = best;
    }
    printf("%s:", label);
    for (int k = 0; k < 5; k++) printf(" %d=%.4f", top[k], a[top[k]]);
    printf("\n");
}

static double cosine_sim_f32_f64(const float *a, const double *b, int n) {
    double dot = 0.0, na = 0.0, nb = 0.0;
    for (int i = 0; i < n; i++) {
        double av = (double)a[i];
        dot += av * b[i];
        na += av * av;
        nb += b[i] * b[i];
    }
    return (na > 0.0 && nb > 0.0) ? (dot / (sqrt(na) * sqrt(nb))) : 0.0;
}

int main(int argc, char **argv) {
    if (argc < 5) {
        fprintf(stderr, "usage: %s <model_dir> <metal_dir> <gen_tokens> <tok0> [tok1 ...]\n", argv[0]);
        return 2;
    }
    const char *model_dir = argv[1];
    const char *metal_dir = argv[2];
    int gen_tokens = atoi(argv[3]);
    int n_prompt = argc - 4;

    const char *env_max_seq = getenv("OLMICRO_MAX_SEQ");
    int max_seq = (env_max_seq && *env_max_seq) ? atoi(env_max_seq) : OM_MAX_SEQ;
    if (max_seq < n_prompt + gen_tokens) max_seq = n_prompt + gen_tokens;
    if (n_prompt < 1 || gen_tokens < 1 || max_seq > 131072) {
        fprintf(stderr, "invalid prompt/gen/max_seq lengths\n");
        return 2;
    }

    const char *env_wbits = getenv("OLMICRO_WEIGHT_BITS");
    int weight_bits = (env_wbits && *env_wbits) ? atoi(env_wbits) : 16;
    const char *env_ssm_bits = getenv("OLMICRO_SSM_BITS");
    int ssm_bits = (env_ssm_bits && *env_ssm_bits) ? atoi(env_ssm_bits) : 32;
    const char *env_chat = getenv("OLMICRO_CHAT_MODE");
    int chat_mode = (env_chat && strcmp(env_chat, "1") == 0);
    const char *env_budget = getenv("OLMICRO_BUDGET_MB");
    int budget_mb = (env_budget && *env_budget) ? atoi(env_budget) : 512;
    const char *env_splits = getenv("OLMICRO_ATTN_SPLITS");
    int attn_splits = (env_splits && *env_splits)
                          ? atoi(env_splits)
                          : ((weight_bits <= 8 || max_seq > 256) ? 128 : 1);
    const char *env_skip_cpu = getenv("OLMICRO_SKIP_CPU");
    int skip_cpu = (env_skip_cpu && strcmp(env_skip_cpu, "1") == 0);
    const char *env_long_bench = getenv("OLMICRO_LONG_BENCH");
    int long_bench = (env_long_bench && *env_long_bench) ? atoi(env_long_bench) : 0;

    int has_chat_tpl = detect_has_chat_template(model_dir);
    /* Non-embedding 275M resident weights: ~403 MB (BF16), ~227 MB (Q8_0), ~126 MB (Q4_0). */
    int est_weights_mb = (weight_bits == 4) ? 126 : (weight_bits == 8) ? 227 : 403;
    coax_t_OlmicroShipStatus admit_st = olmicro_fast_kernel_admit(
        (int64_t)weight_bits, (int64_t)ssm_bits, (_Bool)chat_mode, (_Bool)has_chat_tpl,
        (int64_t)max_seq, (int64_t)attn_splits, (int64_t)est_weights_mb, (int64_t)budget_mb);
    if (admit_st != COAX_OlmicroShipStatus_ok) {
        printf("ADMIT_REFUSED: status=%s weight_bits=%d ssm_bits=%d chat_mode=%d has_chat_template=%d resident_mb=%d budget_mb=%d\n",
               ship_status_name(admit_st), weight_bits, ssm_bits, chat_mode, has_chat_tpl, est_weights_mb, budget_mb);
        return (admit_st == COAX_OlmicroShipStatus_base_model_chat_refused) ? 4 : 5;
    }

    int64_t *prompt = malloc((size_t)n_prompt * sizeof(int64_t));
    for (int i = 0; i < n_prompt; i++) prompt[i] = strtoll(argv[4 + i], NULL, 10);

    char st_path[512];
    snprintf(st_path, sizeof st_path, "%s/model.safetensors", model_dir);
    StFile sf;
    if (st_open(st_path, &sf) != 0) return 2;
    if (sf.count != OM_TENSORS || sf.total_params != 275493760LL) {
        fprintf(stderr, "unexpected safetensors counts: tensors=%d params=%lld\n", sf.count, (long long)sf.total_params);
        return 2;
    }

    int max_batch = n_prompt;
    if (long_bench > 0 && max_batch < 64) max_batch = 64;
    int keep_bf16 = (!skip_cpu && long_bench == 0) ? 1 : 0;

    OmEngine eng;
    double compile_sec = 0.0;
    double t_load0 = now_sec();
    om_init(&eng, &sf, metal_dir, max_batch, max_seq, weight_bits, attn_splits, keep_bf16, &compile_sec);
    double load_sec = now_sec() - t_load0;

    double res_weights_mib = (weight_bits <= 8)
                                 ? ((double)eng.q_total_bytes / (1024.0 * 1024.0))
                                 : ((double)eng.w_arena_bytes / (1024.0 * 1024.0));
    printf("device: %s | unified=%d | apple_family=%d | working_set_gib=%.2f | max_seq=%d | attn_splits=%d\n",
           eng.dev.name, eng.dev.unified_memory, eng.dev.apple_family,
           (double)eng.dev.working_set_bytes / (1024.0 * 1024.0 * 1024.0), max_seq, attn_splits);
    printf("weights: tensors=%d params=%lld | weight_bits=%d | ssm_state_bits=%d | resident_weights_mib=%.2f | metal_compile_s=%.3f | load_s=%.3f\n",
           sf.count, (long long)sf.total_params, weight_bits, ssm_bits, res_weights_mib, compile_sec, load_sec);

    /* Long-context 8K & 64K benchmark (prefill + incremental single-token step latency). */
    if (long_bench > 0) {
        if (long_bench + 8 > max_seq) {
            fprintf(stderr, "long_bench (%d) + 8 exceeds max_seq (%d)\n", long_bench, max_seq);
            return 2;
        }
        om_reset_state(&eng);
        int64_t chunk_toks[64];
        double pf_gpu = 0.0;
        double t_pf0 = now_sec();
        int pos = 0;
        while (pos < long_bench) {
            int n = (long_bench - pos >= 64) ? 64 : (long_bench - pos);
            for (int i = 0; i < n; i++) chunk_toks[i] = prompt[(pos + i) % n_prompt];
            double gsec = 0.0;
            om_forward_metal(&eng, chunk_toks, n, pos, 0, &gsec);
            pf_gpu += gsec;
            pos += n;
        }
        double pf_wall = now_sec() - t_pf0;

        int64_t tok = prompt[0];
        /* Warmup 1 step, then measure 8 incremental steps at `pos` (e.g. 8192). */
        double warm_sec = 0.0;
        om_forward_metal(&eng, &tok, 1, pos, 1, &warm_sec);
        tok = argmax_f32((const float *)pm_contents(eng.b_logits), OM_VOCAB);

        double d_gpu = 0.0;
        double t_d0 = now_sec();
        for (int s = 0; s < 8; s++) {
            double gsec = 0.0;
            om_forward_metal(&eng, &tok, 1, pos + 1 + s, 1, &gsec);
            d_gpu += gsec;
            tok = argmax_f32((const float *)pm_contents(eng.b_logits), OM_VOCAB);
        }
        double d_wall = now_sec() - t_d0;

        size_t kv_bytes_live = (size_t)2 * 2 * (size_t)max_seq * OM_ATTN_DIM * 4;
        size_t gdn_bytes_live = (size_t)8 * ((size_t)OM_GDN_HEADS * OM_GDN_DV * OM_GDN_DK + 3 * OM_GDN_CH) * 4;
        printf("long_context: max_seq=%d prefilled=%d kv_cache_mib=%.2f gdn_state_fp32_mib=%.2f resident_weights_mib=%.2f\n",
               max_seq, long_bench, (double)kv_bytes_live / (1024.0 * 1024.0),
               (double)gdn_bytes_live / (1024.0 * 1024.0), res_weights_mib);
        printf("long_prefill: tokens=%d gpu_s=%.3f wall_s=%.3f gpu_tok_per_s=%.1f wall_tok_per_s=%.1f\n",
               long_bench, pf_gpu, pf_wall, (double)long_bench / pf_gpu, (double)long_bench / pf_wall);
        printf("long_decode_at_%d: steps=8 gpu_ms_per_tok=%.2f wall_ms_per_tok=%.2f gpu_tok_per_s=%.1f wall_tok_per_s=%.1f last_tok=%lld\n",
               pos, (d_gpu * 1e3) / 8.0, (d_wall * 1e3) / 8.0, 8.0 / d_gpu, 8.0 / d_wall, (long long)tok);

        if (max_seq >= 65536) {
            /* Warmup 1 step + measure 8 incremental steps across full 64K attention context (pos = 65528..65535)! */
            double g64_warm = 0.0;
            om_forward_metal(&eng, &tok, 1, max_seq - 9, 1, &g64_warm);
            double g64 = 0.0;
            double t64 = now_sec();
            for (int s = 0; s < 8; s++) {
                double gs = 0.0;
                om_forward_metal(&eng, &tok, 1, max_seq - 8 + s, 1, &gs);
                g64 += gs;
                tok = argmax_f32((const float *)pm_contents(eng.b_logits), OM_VOCAB);
            }
            double w64 = now_sec() - t64;
            const float *lg64 = (const float *)pm_contents(eng.b_logits);
            int t64_top = argmax_f32(lg64, OM_VOCAB);
            printf("decode_at_64k: pos=%d steps=8 gpu_ms_per_tok=%.2f wall_ms_per_tok=%.2f gpu_tok_per_s=%.1f wall_tok_per_s=%.1f top1=%d finite=%d\n",
                   max_seq - 1, (g64 * 1e3) / 8.0, (w64 * 1e3) / 8.0, 8.0 / g64, 8.0 / w64,
                   t64_top, isfinite(lg64[t64_top]) ? 1 : 0);
        }
        free(prompt);
        munmap(sf.mapped, sf.file_size);
        return 0;
    }

    /* 1. Metal token-by-token prompt prefill. */
    om_reset_state(&eng);
    double metal_step_gpu = 0.0;
    double t0 = now_sec();
    for (int i = 0; i < n_prompt; i++) {
        double gsec = 0.0;
        om_forward_metal(&eng, &prompt[i], 1, i, (i == n_prompt - 1), &gsec);
        metal_step_gpu += gsec;
    }
    double metal_step_wall = now_sec() - t0;
    float *logits_metal_step = malloc((size_t)OM_VOCAB * sizeof(float));
    memcpy(logits_metal_step, pm_contents(eng.b_logits), (size_t)OM_VOCAB * sizeof(float));

    /* 2. Greedy autoregressive decode on Metal reusing the live GDN + NoPE KV cache! */
    int64_t *generated = malloc((size_t)gen_tokens * sizeof(int64_t));
    int64_t next_tok = argmax_f32(logits_metal_step, OM_VOCAB);
    generated[0] = next_tok;
    double dec_gpu_sum = 0.0;
    double t_dec0 = now_sec();
    for (int g = 1; g < gen_tokens; g++) {
        double gsec = 0.0;
        om_forward_metal(&eng, &next_tok, 1, n_prompt + g - 1, 1, &gsec);
        dec_gpu_sum += gsec;
        const float *lg = (const float *)pm_contents(eng.b_logits);
        next_tok = argmax_f32(lg, OM_VOCAB);
        generated[g] = next_tok;
    }
    double dec_wall = now_sec() - t_dec0;

    /* 3. Metal single-batch multi-token prefill (dv_project / om_q8_gemm_tiled + multi-token conv/scan/attn). */
    om_reset_state(&eng);
    double prefill_gpu = 0.0;
    double t_pf0 = now_sec();
    om_forward_metal(&eng, prompt, n_prompt, 0, 1, &prefill_gpu);
    double prefill_wall = now_sec() - t_pf0;
    float *logits_metal_batch = malloc((size_t)OM_VOCAB * sizeof(float));
    memcpy(logits_metal_batch, pm_contents(eng.b_logits), (size_t)OM_VOCAB * sizeof(float));

    int top_metal = argmax_f32(logits_metal_step, OM_VOCAB);
    int top_batch = argmax_f32(logits_metal_batch, OM_VOCAB);
    print_top5_f32("top5_metal_step ", logits_metal_step, OM_VOCAB);
    print_top5_f32("top5_metal_batch", logits_metal_batch, OM_VOCAB);

    int fail = 0;
    if (!skip_cpu) {
        /* 4. Coax-generated C CPU execution (exact BF16 Coax kernels on CPU). */
        float *logits_coax_cpu = malloc((size_t)OM_VOCAB * sizeof(float));
        double t_cpu0 = now_sec();
        om_forward_coax_cpu(&eng, prompt, n_prompt, logits_coax_cpu);
        double cpu_wall = now_sec() - t_cpu0;

        /* 5. Independent pure-C IEEE-754 binary64 oracle (zero shared Coax code). */
        double *logits_f64 = malloc((size_t)OM_VOCAB * sizeof(double));
        double t_f640 = now_sec();
        om_forward_f64_oracle(&eng, prompt, n_prompt, logits_f64);
        double f64_wall = now_sec() - t_f640;

        double max_metal_vs_coax_cpu = 0.0, max_metal_vs_batch = 0.0, max_metal_vs_f64 = 0.0;
        for (int i = 0; i < OM_VOCAB; i++) {
            double d1 = fabs((double)logits_metal_step[i] - (double)logits_coax_cpu[i]);
            double d2 = fabs((double)logits_metal_step[i] - (double)logits_metal_batch[i]);
            double d3 = fabs((double)logits_metal_step[i] - logits_f64[i]);
            if (d1 > max_metal_vs_coax_cpu) max_metal_vs_coax_cpu = d1;
            if (d2 > max_metal_vs_batch) max_metal_vs_batch = d2;
            if (d3 > max_metal_vs_f64) max_metal_vs_f64 = d3;
        }
        double cos_sim = cosine_sim_f32_f64(logits_metal_step, logits_f64, OM_VOCAB);

        int top_cpu = argmax_f32(logits_coax_cpu, OM_VOCAB);
        int top_f64 = 0;
        for (int i = 1; i < OM_VOCAB; i++) if (logits_f64[i] > logits_f64[top_f64]) top_f64 = i;

        print_top5_f32("top5_coax_cpu   ", logits_coax_cpu, OM_VOCAB);
        print_top5_f64("top5_f64_oracle ", logits_f64, OM_VOCAB);
        printf("parity: vocab=%d weight_bits=%d top1_metal=%d top1_batch=%d top1_coax_cpu=%d top1_f64=%d cos_sim_f64=%.6f\n",
               OM_VOCAB, weight_bits, top_metal, top_batch, top_cpu, top_f64, cos_sim);
        printf("max_abs_logit_diff: metal_vs_coax_cpu=%.6e metal_step_vs_batch=%.6e metal_vs_f64_oracle=%.6e\n",
               max_metal_vs_coax_cpu, max_metal_vs_batch, max_metal_vs_f64);
        printf("timing_cpu: coax_cpu_5tok_s=%.3f f64_oracle_5tok_s=%.3f\n", cpu_wall, f64_wall);

        if (top_metal != top_f64 || top_batch != top_f64) {
            fprintf(stderr, "FAIL: top-1 token mismatch across backends\n");
            fail = 1;
        }
        if (weight_bits == 16 && attn_splits == 1) {
            if (max_metal_vs_coax_cpu > 1e-3 || max_metal_vs_batch > 1e-3 || max_metal_vs_f64 > 5e-2) {
                fprintf(stderr, "FAIL: BF16 logit diff exceeds bound\n");
                fail = 1;
            }
        } else {
            double min_cos = (weight_bits == 8) ? 0.999 : 0.985;
            if (cos_sim < min_cos) {
                fprintf(stderr, "FAIL: quantized cos_sim %.6f below %.6f\n", cos_sim, min_cos);
                fail = 1;
            }
        }
        free(logits_coax_cpu);
        free(logits_f64);
    }

    printf("timing: metal_prefill_%dtok_wall_ms=%.2f metal_prefill_%dtok_gpu_ms=%.2f metal_step%d_wall_ms=%.2f metal_step%d_gpu_ms=%.2f\n",
           n_prompt, prefill_wall * 1e3, n_prompt, prefill_gpu * 1e3, n_prompt, metal_step_wall * 1e3, n_prompt, metal_step_gpu * 1e3);
    int dec_steps = gen_tokens - 1;
    if (dec_steps > 0) {
        printf("decode_metal: steps=%d wall_ms_per_tok=%.2f gpu_ms_per_tok=%.2f wall_tok_per_s=%.1f gpu_tok_per_s=%.1f\n",
               dec_steps, (dec_wall * 1e3) / dec_steps, (dec_gpu_sum * 1e3) / dec_steps,
               dec_steps / dec_wall, dec_steps / dec_gpu_sum);
    }
    printf("generated_ids:");
    for (int g = 0; g < gen_tokens; g++) printf(" %lld", (long long)generated[g]);
    printf("\n");

    free(logits_metal_step);
    free(logits_metal_batch);
    free(generated);
    free(prompt);
    munmap(sf.mapped, sf.file_size);

    if (fail) return 1;
    printf("PASS: Olmicro 275M-base Metal GPU (weight_bits=%d, splits=%d) verified!\n", weight_bits, attn_splits);
    return 0;
}
