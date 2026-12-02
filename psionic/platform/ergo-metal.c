/* Firm reason: 5 (Apple Silicon Metal 4 zero-copy 65-shard Ergo Sub-MoE + Ergo-dspark runtime and OpenAI HTTP SSE server; kernels in psionic/lib/ergo/metal-kernels.coax, admission in quant-recipe.coax) */
#define _POSIX_C_SOURCE 200809L
#define _DARWIN_C_SOURCE

#include "ergo-metal.h"

#ifndef ERGO_METAL_SERVE_ONLY

#include "ergo-quant-recipe-gen.h"
#include "inkling-gguf.h"

#include <mach/mach.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mount.h>
#include <sys/param.h>
#include <sys/sysctl.h>
#include <time.h>

#define ER_HEAD_DIM       128
#define ER_RMS_EPS_F      1.0e-12f
#define ER_ROPE_THETA_D   1000000.0
#define ER_ROUTED_SCALE_F 2.82842712f
#define ER_EOS_TOK        1
#define ER_MASK_TOK       4
#define ER_CTRL100_TOK    248
#define DS_BLOCK_SZ       8
#define DS_NTAPS          5
#define B_VERIFY_MAX      9

enum {
    EK_EMBED_Q8 = 0,
    EK_RMSNORM,
    EK_RMSNORM_GATE,
    EK_Q8_MATVEC_NB,
    EK_F32_MATVEC_NB,
    EK_ANY_MATVEC_NB,
    EK_MM_PREFILL_ANY,
    EK_QKV_PREP_STORE,
    EK_ATTN_GQA,
    EK_MOE_ROUTE_PLAN,
    EK_MOE_UP_RELU2_NB,
    EK_MOE_DOWN_RAW_NB,
    EK_MOE_SLOT_RMSNORM,
    EK_MOE_COMBINE_NB,
    EK_RELU2_INPLACE,
    EK_SILU_MUL,
    EK_ADD_INPLACE,
    EK_DS_CTX_KV_STORE,
    EK_DS_NOISE_QK_ROPE,
    EK_DS_BIDIR_ATTN,
    EK_DS_MARKOV_PREP,
    EK_DS_MARKOV_LOGITS,
    EK_ARGMAX_S1,
    EK_ARGMAX_S2,
    EK_COUNT
};

static const char *const G_EK_NAMES[EK_COUNT] = {
    "er_embed_q8_batch",
    "er_rmsnorm_batch",
    "er_rmsnorm_gate_batch",
    "er_q8_matvec_nb",
    "er_f32_matvec_nb",
    "er_any_matvec_nb",
    "er_mm_prefill_any",
    "er_qkv_prep_store",
    "er_attn_gqa",
    "er_moe_route_plan_nb",
    "er_moe_up_relu2_nb",
    "er_moe_down_raw_nb",
    "er_moe_slot_rmsnorm_nb",
    "er_moe_combine_nb",
    "er_relu2_inplace",
    "er_silu_mul",
    "er_add_inplace",
    "er_dspark_ctx_kv_store",
    "er_dspark_noise_qk_rope",
    "er_dspark_bidir_attn",
    "er_dspark_markov_prep",
    "er_dspark_markov_logits",
    "er_argmax_s1",
    "er_argmax_s2"
};

typedef struct {
    PmBuffer buf;
    int64_t  off;
    int64_t  nbytes;
    uint32_t qtype;
    uint32_t ndims;
    uint64_t dims[4];
} ErView;

typedef struct {
    bool     is_global;
    ErView   attn_norm;
    ErView   wqkv;
    ErView   q_norm;
    ErView   k_norm;
    ErView   wo;
    ErView   post_attn_norm;
    ErView   post_attn_res;
    ErView   ffn_norm;
    ErView   post_ffn_norm;
    ErView   post_ffn_res;
    /* Layer 0 dense */
    ErView   dense_up;
    ErView   dense_down;
    /* Layers 1..N-1 Sub-MoE */
    ErView   gate_kernel;
    ErView   router_bias;
    ErView   up_proj;
    ErView   up_proj_scale;
    ErView   down_proj;
    ErView   down_proj_scale;
    ErView   expert_out_norm;
    ErView   shared_up;
    ErView   shared_down;
    ErView   shared_out_norm;
    /* KV cache buffers */
    PmBuffer k_ring_bf16;
    PmBuffer v_ring_bf16;
    PmBuffer k_glob_fp8;
    PmBuffer v_glob_fp8;
    PmBuffer k_glob_sc;
    PmBuffer v_glob_sc;
} ErLayerBind;

typedef struct {
    ErView   in_norm;
    ErView   post_norm;
    ErView   wq;
    ErView   wk;
    ErView   wv;
    ErView   wo;
    ErView   q_norm;
    ErView   k_norm;
    ErView   wgate;
    ErView   wup;
    ErView   wdown;
    PmBuffer k_cache_bf16;
    PmBuffer v_cache_bf16;
} ErDSparkLayerBind;

struct ErgoMetalEngine {
    PmDeviceInfo      dev_info;
    PmModule          mod;
    PmKernel          kerns[EK_COUNT];

    /* 65 zero-copy mmap + newBufferWithBytesNoCopy shard buffers + optional dspark */
    int               n_shards;
    ErQpackMap        shard_maps[65];
    PmBuffer          shard_bufs[65];
    bool              has_dspark;
    ErQpackMap        ds_map;
    PmBuffer          ds_buf;

    /* Dynamic model geometry from qpack headers */
    int               n_layers;
    int               num_experts;
    int               top_k;
    int               hidden;
    int               vocab;
    int               q_heads;
    int               kv_heads;
    int               qkv_rows;
    int               dense_inter;
    int               moe_inter;
    int               shared_inter;
    int               local_win;
    int               local_ring_slots;
    int               max_seq;
    int               prefill_chunk;
    int               spec_k;
    bool              dynamic_dl_gate;

    /* DSpark geometry */
    int               ds_layers;
    int               ds_inter;
    int               ds_rank;
    int               tap_layers[DS_NTAPS];

    /* Bound weight views */
    ErView            tok_emb;
    ErView            final_norm;
    ErView            lm_head;
    ErLayerBind       layers[64];

    ErView            ds_fc;
    ErView            ds_hidden_norm;
    ErView            ds_norm;
    ErView            ds_markov_w1;
    ErView            ds_markov_w2;
    ErView            ds_conf_w;
    ErView            ds_conf_b;
    ErDSparkLayerBind ds_l[8];

    /* Constant lookup & scratch buffers */
    PmBuffer          buf_grids;      /* 4384 u32 ggml lattice grids */
    PmBuffer          buf_inv_freq;   /* 64 f32 RoPE inv_freq */
    PmBuffer          buf_dummy;      /* 64 B placeholder for unused views */
    PmBuffer          buf_toks;       /* max_batch u32 input tokens */
    PmBuffer          buf_out_toks;   /* B_VERIFY_MAX u32 greedy output tokens */
    PmBuffer          buf_prev_tok;   /* 4 u32 Markov chain token */
    PmBuffer          buf_draft_in;   /* DS_BLOCK_SZ u32 [anchor, MASK...] */
    PmBuffer          buf_arg_val;    /* B_VERIFY_MAX * 256 f32 */
    PmBuffer          buf_arg_idx;    /* B_VERIFY_MAX * 256 u32 */

    PmBuffer          buf_x;          /* max_b * hidden f32 */
    PmBuffer          buf_normed;     /* max_b * hidden f32 */
    PmBuffer          buf_qkv;        /* max_b * qkv_rows f32 */
    PmBuffer          buf_q;          /* max_b * hidden f32 */
    PmBuffer          buf_attn_out;   /* max_b * hidden f32 */
    PmBuffer          buf_proj;       /* max_b * hidden f32 */
    PmBuffer          buf_dense_mid;  /* max_b * dense_inter f32 */
    PmBuffer          buf_r_logits;   /* max_b * num_experts f32 */
    PmBuffer          buf_r_ids;      /* max_b * top_k u32 */
    PmBuffer          buf_r_wts;      /* max_b * top_k f32 */
    PmBuffer          buf_u_eids;     /* 256 u32 */
    PmBuffer          buf_u_mask;     /* 256 u32 */
    PmBuffer          buf_u_slot;     /* 256 * 16 u32 */
    PmBuffer          buf_u_cnt;      /* 4 u32 */
    PmBuffer          buf_sh_mid;     /* max_b * shared_inter f32 */
    PmBuffer          buf_sh_out;     /* max_b * hidden f32 */
    PmBuffer          buf_moe_mid;    /* B_VERIFY_MAX * top_k * moe_inter f32 */
    PmBuffer          buf_moe_slot;   /* B_VERIFY_MAX * top_k * hidden f32 */
    PmBuffer          buf_logits;     /* B_VERIFY_MAX * vocab f32 */

    /* DSpark scratch */
    PmBuffer          buf_ctx_raw;    /* max_b * hidden f32 */
    PmBuffer          buf_ctx_norm;   /* max_b * hidden f32 */
    PmBuffer          buf_dk_ctx;     /* max_b * kv_dim f32 */
    PmBuffer          buf_dv_ctx;     /* max_b * kv_dim f32 */
    PmBuffer          buf_dx;         /* DS_BLOCK_SZ * hidden f32 */
    PmBuffer          buf_dnorm;      /* DS_BLOCK_SZ * hidden f32 */
    PmBuffer          buf_dq;         /* DS_BLOCK_SZ * hidden f32 */
    PmBuffer          buf_dk;         /* DS_BLOCK_SZ * kv_dim f32 */
    PmBuffer          buf_dv;         /* DS_BLOCK_SZ * kv_dim f32 */
    PmBuffer          buf_dgate;      /* DS_BLOCK_SZ * ds_inter f32 */
    PmBuffer          buf_dup;        /* DS_BLOCK_SZ * ds_inter f32 */
    PmBuffer          buf_s_emb;      /* ds_rank f32 */
    PmBuffer          buf_alpha;      /* DS_BLOCK_SZ f32 */
    PmBuffer          buf_step_logits;/* vocab f32 */

    uint64_t          weights_bytes;
    uint64_t          dspark_bytes;
    uint64_t          kv_bytes;
    uint64_t          scratch_bytes;

    /* Prefix KV cache state + empirical ch102 cost/acceptance tracker */
    int32_t          *kv_tokens;
    int               kv_len;
    int               ds_kv_len;
    int               kv_high_water;
    double            ema_step_b1_ms;
    double            ema_draft_ms;
    double            ema_verify_ms;
    float             freq_penalty;
    float             pres_penalty;
    float             rep_penalty;
};

static double er_now_sec(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (double)ts.tv_sec + (double)ts.tv_nsec * 1.0e-9;
}

static inline PmArg pma_i(int64_t v)  { PmArg a; memset(&a, 0, sizeof(a)); a.kind = PM_ARG_INT; a.i = v; return a; }
static inline PmArg pma_f(float v)    { PmArg a; memset(&a, 0, sizeof(a)); a.kind = PM_ARG_F32; a.f = (double)v; return a; }
static inline PmArg pma_v(PmBuffer b, int64_t byte_off, int64_t elem_cnt) {
    PmArg a; memset(&a, 0, sizeof(a));
    a.kind = PM_ARG_VIEW; a.buffer = b; a.offset = byte_off; a.count = elem_cnt;
    return a;
}
static inline PmArg pma_ev_u16(ErView v) { return pma_v(v.buf, v.off, v.nbytes / 2); }
static inline PmArg pma_ev_f32(ErView v) { return pma_v(v.buf, v.off, v.nbytes / 4); }

static char *read_text_file(const char *path, size_t *out_len) {
    FILE *fp = fopen(path, "rb");
    if (!fp) return NULL;
    fseek(fp, 0, SEEK_END);
    long sz = ftell(fp);
    fseek(fp, 0, SEEK_SET);
    if (sz <= 0) { fclose(fp); return NULL; }
    char *buf = malloc((size_t)sz + 1);
    if (!buf || fread(buf, 1, (size_t)sz, fp) != (size_t)sz) { free(buf); fclose(fp); return NULL; }
    fclose(fp);
    buf[sz] = '\0';
    if (out_len) *out_len = (size_t)sz;
    return buf;
}

static int64_t query_mac_avail_ram_bytes(int64_t fallback) {
    uint64_t memsize = 0;
    size_t mlen = sizeof(memsize);
    if (sysctlbyname("hw.memsize", &memsize, &mlen, NULL, 0) == 0 && memsize > 0) {
        /* Unified memory reclaimable working ceiling for mmap'd read-only model pages + wired scratch */
        vm_size_t pg = 16384;
        host_page_size(mach_host_self(), &pg);
        vm_statistics64_data_t vm;
        mach_msg_type_number_t cnt = HOST_VM_INFO64_COUNT;
        if (host_statistics64(mach_host_self(), HOST_VM_INFO64, (host_info64_t)&vm, &cnt) == KERN_SUCCESS) {
            uint64_t wired = (uint64_t)vm.wire_count * (uint64_t)pg;
            uint64_t comp  = (uint64_t)vm.compressor_page_count * (uint64_t)pg;
            if (memsize > wired + comp + (4ULL << 30)) {
                return (int64_t)(memsize - wired - comp);
            }
        }
        return (int64_t)memsize;
    }
    return fallback;
}

static int64_t query_mac_free_disk_bytes(const char *dir_path) {
    struct statfs sfs;
    if (statfs(dir_path, &sfs) == 0) {
        return (int64_t)((uint64_t)sfs.f_bavail * (uint64_t)sfs.f_bsize);
    }
    return (int64_t)(60ULL << 30);
}

static void load_qz_card_metrics(const char *model_dir, double *out_kl, double *out_agree) {
    *out_kl = 0.08;
    *out_agree = 0.85;
    char path[512];
    snprintf(path, sizeof(path), "%s/qz_card.json", model_dir);
    size_t len = 0;
    char *js = read_text_file(path, &len);
    if (!js) return;
    const char *pk = strstr(js, "\"kld_vs_256e_teacher_post_polish\"");
    if (pk) {
        const char *col = strchr(pk, ':');
        if (col) *out_kl = strtod(col + 1, NULL);
    }
    const char *pa = strstr(js, "\"top1_agreement_post_polish\"");
    if (pa) {
        const char *col = strchr(pa, ':');
        if (col) *out_agree = strtod(col + 1, NULL);
    }
    free(js);
}

static bool bind_qpack_view(const ErQpackMap *m, PmBuffer buf, const char *name, bool optional, ErView *out, char *err, size_t err_cap) {
    memset(out, 0, sizeof(*out));
    const ErQpackEntry *e = er_qpack_find(m, name);
    if (!e) {
        if (!optional && err) snprintf(err, err_cap, "missing tensor '%s' in qpack", name);
        return optional;
    }
    out->buf    = buf;
    out->off    = (int64_t)e->offset;
    out->nbytes = (int64_t)e->nbytes;
    out->qtype  = e->qtype;
    out->ndims  = e->ndims;
    for (int i = 0; i < 4; i++) out->dims[i] = e->dims[i];
    return true;
}

void ergo_metal_default_config(ErgoMetalConfig *cfg) {
    memset(cfg, 0, sizeof(*cfg));
    cfg->recipe_id        = (int)COAX_ErQuantRecipe_maya_s;
    cfg->max_seq          = 32768;
    cfg->local_ring_slots = 2048;
    cfg->prefill_chunk    = 64;
    cfg->spec_k           = 7;
    cfg->dynamic_dl_gate  = false;
    cfg->bound_kl         = 3.50;
    cfg->bound_agreement  = 0.40;
}


static PmStatus alloc_track(ErgoMetalEngine *eng, size_t bytes, bool is_kv, PmBuffer *out) {
    if (bytes < 64) bytes = 64;
    PmStatus st = pm_alloc(bytes, out);
    if (st == PM_OK) {
        if (is_kv) eng->kv_bytes += (uint64_t)bytes;
        else       eng->scratch_bytes += (uint64_t)bytes;
    }
    return st;
}

void ergo_metal_close(ErgoMetalEngine *eng) {
    if (!eng) return;
    for (int i = 0; i < EK_COUNT; i++) {
        if (eng->kerns[i]) pm_kernel_free(eng->kerns[i]);
    }
    if (eng->mod) pm_unload(eng->mod);

    #define FREE_B(b) do { if (b) { pm_free(b); (b) = NULL; } } while (0)
    for (int l = 0; l < eng->n_layers; l++) {
        FREE_B(eng->layers[l].k_ring_bf16);
        FREE_B(eng->layers[l].v_ring_bf16);
        FREE_B(eng->layers[l].k_glob_fp8);
        FREE_B(eng->layers[l].v_glob_fp8);
        FREE_B(eng->layers[l].k_glob_sc);
        FREE_B(eng->layers[l].v_glob_sc);
    }
    for (int dl = 0; dl < eng->ds_layers; dl++) {
        FREE_B(eng->ds_l[dl].k_cache_bf16);
        FREE_B(eng->ds_l[dl].v_cache_bf16);
    }
    FREE_B(eng->buf_grids);      FREE_B(eng->buf_inv_freq);   FREE_B(eng->buf_dummy);
    FREE_B(eng->buf_toks);       FREE_B(eng->buf_out_toks);   FREE_B(eng->buf_prev_tok);
    FREE_B(eng->buf_draft_in);   FREE_B(eng->buf_arg_val);    FREE_B(eng->buf_arg_idx);
    FREE_B(eng->buf_x);          FREE_B(eng->buf_normed);     FREE_B(eng->buf_qkv);
    FREE_B(eng->buf_q);          FREE_B(eng->buf_attn_out);   FREE_B(eng->buf_proj);
    FREE_B(eng->buf_dense_mid);  FREE_B(eng->buf_r_logits);   FREE_B(eng->buf_r_ids);
    FREE_B(eng->buf_r_wts);      FREE_B(eng->buf_u_eids);     FREE_B(eng->buf_u_mask);
    FREE_B(eng->buf_u_slot);     FREE_B(eng->buf_u_cnt);      FREE_B(eng->buf_sh_mid);
    FREE_B(eng->buf_sh_out);     FREE_B(eng->buf_moe_mid);    FREE_B(eng->buf_moe_slot);
    FREE_B(eng->buf_logits);     FREE_B(eng->buf_ctx_raw);    FREE_B(eng->buf_ctx_norm);
    FREE_B(eng->buf_dk_ctx);     FREE_B(eng->buf_dv_ctx);     FREE_B(eng->buf_dx);
    FREE_B(eng->buf_dnorm);      FREE_B(eng->buf_dq);         FREE_B(eng->buf_dk);
    FREE_B(eng->buf_dv);         FREE_B(eng->buf_dgate);      FREE_B(eng->buf_dup);
    FREE_B(eng->buf_s_emb);      FREE_B(eng->buf_alpha);      FREE_B(eng->buf_step_logits);
    #undef FREE_B

    if (eng->ds_buf) pm_free(eng->ds_buf);
    er_qpack_close(&eng->ds_map);
    for (int s = 0; s < eng->n_shards; s++) {
        if (eng->shard_bufs[s]) pm_free(eng->shard_bufs[s]);
        er_qpack_close(&eng->shard_maps[s]);
    }
    pm_commit_residency();
    free(eng->kv_tokens);
    free(eng);
}

int ergo_metal_open(const ErgoMetalConfig *cfg, ErgoMetalEngine **out_eng, char *err, size_t err_cap) {
    if (out_eng) *out_eng = NULL;
    if (!cfg || !cfg->model_dir || !cfg->kernel_metal_path) {
        if (err) snprintf(err, err_cap, "ergo_metal_open: missing model_dir or kernel_metal_path");
        return -1;
    }

    ErgoMetalEngine *eng = calloc(1, sizeof(*eng));
    if (!eng) return -1;

    if (pm_open(&eng->dev_info) != PM_OK) {
        if (err) snprintf(err, err_cap, "pm_open failed: %s", pm_log());
        free(eng);
        return -1;
    }
    /* Sample host RAM before wiring our own 65 zero-copy shards into MTLResidencySet! */
    int64_t pre_open_avail_ram = query_mac_avail_ram_bytes((int64_t)eng->dev_info.working_set_bytes);

    size_t src_len = 0;
    char *msl = read_text_file(cfg->kernel_metal_path, &src_len);
    if (!msl) {
        if (err) snprintf(err, err_cap, "cannot read Metal kernel source %s", cfg->kernel_metal_path);
        free(eng);
        return -1;
    }
    double comp_sec = 0.0;
    PmStatus pst = pm_compile_fast(msl, src_len, "ergo-kernels.metal", &eng->mod, &comp_sec);
    free(msl);
    if (pst != PM_OK) {
        if (err) snprintf(err, err_cap, "pm_compile_fast failed: %s", pm_log());
        ergo_metal_close(eng);
        return -1;
    }
    if (pm_kernels_batch(eng->mod, G_EK_NAMES, EK_COUNT, eng->kerns) != PM_OK) {
        if (err) snprintf(err, err_cap, "pm_kernels_batch failed: %s", pm_log());
        ergo_metal_close(eng);
        return -1;
    }

    /* Map shard-00.qpack first to discover n_layers, num_experts, hidden, vocab */
    char spath[512];
    snprintf(spath, sizeof(spath), "%s/shard-00.qpack", cfg->model_dir);
    if (!er_qpack_open(&eng->shard_maps[0], spath, err, err_cap)) {
        ergo_metal_close(eng);
        return -1;
    }
    const ErQpackHeader *h0 = eng->shard_maps[0].hdr;
    eng->n_layers         = (int)h0->n_layers;
    eng->num_experts      = (int)h0->num_experts;
    eng->top_k            = (int)h0->top_k;
    eng->hidden           = (int)h0->hidden_size;
    eng->vocab            = (int)h0->vocab_size;
    eng->n_shards         = eng->n_layers + 1;
    eng->local_win        = 512;
    eng->local_ring_slots = (cfg->local_ring_slots >= 1024) ? cfg->local_ring_slots : 2048;
    eng->max_seq          = (cfg->max_seq >= 64) ? cfg->max_seq : 32768;
    eng->prefill_chunk    = (cfg->prefill_chunk >= 8 && cfg->prefill_chunk <= 64) ? cfg->prefill_chunk : 64;
    eng->spec_k           = (cfg->spec_k >= 0 && cfg->spec_k <= 7) ? cfg->spec_k : 7;
    eng->dynamic_dl_gate  = cfg->dynamic_dl_gate;

    if (eng->n_layers < 2 || eng->n_layers > 64 || eng->num_experts < 8 || eng->num_experts > 256) {
        if (err) snprintf(err, err_cap, "unsupported n_layers=%d or num_experts=%d", eng->n_layers, eng->num_experts);
        ergo_metal_close(eng);
        return -1;
    }

    uint64_t max_shard_b = 0;
    for (int s = 0; s < eng->n_shards; s++) {
        if (s > 0) {
            snprintf(spath, sizeof(spath), "%s/shard-%02d.qpack", cfg->model_dir, s);
            if (!er_qpack_open(&eng->shard_maps[s], spath, err, err_cap)) {
                ergo_metal_close(eng);
                return -1;
            }
        }
        size_t sz = eng->shard_maps[s].size;
        if ((uint64_t)sz > max_shard_b) max_shard_b = (uint64_t)sz;
        eng->weights_bytes += (uint64_t)sz;
        if (pm_wrap(eng->shard_maps[s].base, sz, &eng->shard_bufs[s]) != PM_OK) {
            if (err) snprintf(err, err_cap, "pm_wrap shard-%02d failed: %s", s, pm_log());
            ergo_metal_close(eng);
            return -1;
        }
        pm_mark_readonly(eng->shard_bufs[s]);
    }

    if (!bind_qpack_view(&eng->shard_maps[0], eng->shard_bufs[0], "tok_embeddings.weight", false, &eng->tok_emb, err, err_cap) ||
        !bind_qpack_view(&eng->shard_maps[0], eng->shard_bufs[0], "norm.weight",           false, &eng->final_norm, err, err_cap) ||
        !bind_qpack_view(&eng->shard_maps[0], eng->shard_bufs[0], "output.weight",         false, &eng->lm_head, err, err_cap)) {
        ergo_metal_close(eng);
        return -1;
    }

    for (int l = 0; l < eng->n_layers; l++) {
        const ErQpackMap *m = &eng->shard_maps[l + 1];
        PmBuffer b = eng->shard_bufs[l + 1];
        ErLayerBind *lb = &eng->layers[l];
        lb->is_global = (((l + 1) % 4) == 0) || (eng->n_layers < 4 && l == eng->n_layers - 1);

        if (!bind_qpack_view(m, b, "attention_norm.weight",         false, &lb->attn_norm, err, err_cap) ||
            !bind_qpack_view(m, b, "attention.wqkv.weight",         false, &lb->wqkv, err, err_cap) ||
            !bind_qpack_view(m, b, "attention.q_norm.weight",       false, &lb->q_norm, err, err_cap) ||
            !bind_qpack_view(m, b, "attention.k_norm.weight",       false, &lb->k_norm, err, err_cap) ||
            !bind_qpack_view(m, b, "attention.wo.weight",           false, &lb->wo, err, err_cap) ||
            !bind_qpack_view(m, b, "post_attention_norm.weight",    false, &lb->post_attn_norm, err, err_cap) ||
            !bind_qpack_view(m, b, "post_attention_residual.scale", false, &lb->post_attn_res, err, err_cap) ||
            !bind_qpack_view(m, b, "ffn_norm.weight",               false, &lb->ffn_norm, err, err_cap) ||
            !bind_qpack_view(m, b, "post_ffn_norm.weight",          false, &lb->post_ffn_norm, err, err_cap) ||
            !bind_qpack_view(m, b, "post_ffn_residual.scale",       false, &lb->post_ffn_res, err, err_cap)) {
            ergo_metal_close(eng);
            return -1;
        }
        if (l == 0) {
            if (!bind_qpack_view(m, b, "feed_forward.up.weight",   false, &lb->dense_up, err, err_cap) ||
                !bind_qpack_view(m, b, "feed_forward.down.weight", false, &lb->dense_down, err, err_cap)) {
                ergo_metal_close(eng);
                return -1;
            }
            eng->qkv_rows    = (int)lb->wqkv.dims[0];
            eng->q_heads     = eng->hidden / ER_HEAD_DIM;
            eng->kv_heads    = (eng->qkv_rows - eng->hidden) / (2 * ER_HEAD_DIM);
            eng->dense_inter = (int)lb->dense_up.dims[0];
        } else {
            if (!bind_qpack_view(m, b, "feed_forward.gate_kernel",                   false, &lb->gate_kernel, err, err_cap) ||
                !bind_qpack_view(m, b, "feed_forward.router_bias",                   false, &lb->router_bias, err, err_cap) ||
                !bind_qpack_view(m, b, "feed_forward.up_proj",                       false, &lb->up_proj, err, err_cap) ||
                !bind_qpack_view(m, b, "feed_forward.up_proj_scale",                 true,  &lb->up_proj_scale, err, err_cap) ||
                !bind_qpack_view(m, b, "feed_forward.down_proj",                     false, &lb->down_proj, err, err_cap) ||
                !bind_qpack_view(m, b, "feed_forward.down_proj_scale",               true,  &lb->down_proj_scale, err, err_cap) ||
                !bind_qpack_view(m, b, "feed_forward.expert_output_norm.scale",      false, &lb->expert_out_norm, err, err_cap) ||
                !bind_qpack_view(m, b, "feed_forward.shared_up_proj",                false, &lb->shared_up, err, err_cap) ||
                !bind_qpack_view(m, b, "feed_forward.shared_down_proj",              false, &lb->shared_down, err, err_cap) ||
                !bind_qpack_view(m, b, "feed_forward.shared_expert_output_norm.scale", false, &lb->shared_out_norm, err, err_cap)) {
                ergo_metal_close(eng);
                return -1;
            }
            if (l == 1) {
                eng->moe_inter    = (int)lb->up_proj.dims[1];
                eng->shared_inter = (int)lb->shared_up.dims[0];
            }
        }
    }

    /* Optional dspark.qpack zero-copy load */
    char dpath[512];
    if (cfg->dspark_path && cfg->dspark_path[0]) snprintf(dpath, sizeof(dpath), "%s", cfg->dspark_path);
    else snprintf(dpath, sizeof(dpath), "%s/dspark.qpack", cfg->model_dir);

    if (access(dpath, R_OK) == 0) {
        if (!er_qpack_open(&eng->ds_map, dpath, err, err_cap)) {
            ergo_metal_close(eng);
            return -1;
        }
        eng->dspark_bytes = (uint64_t)eng->ds_map.size;
        if (pm_wrap(eng->ds_map.base, eng->ds_map.size, &eng->ds_buf) != PM_OK) {
            if (err) snprintf(err, err_cap, "pm_wrap dspark failed: %s", pm_log());
            ergo_metal_close(eng);
            return -1;
        }
        pm_mark_readonly(eng->ds_buf);
        eng->has_dspark = true;
        eng->ds_layers  = (int)eng->ds_map.hdr->n_layers;
        const ErQpackMap *dm = &eng->ds_map;
        PmBuffer db = eng->ds_buf;
        if (!bind_qpack_view(dm, db, "fc.weight",                    false, &eng->ds_fc, err, err_cap) ||
            !bind_qpack_view(dm, db, "hidden_norm.weight",           false, &eng->ds_hidden_norm, err, err_cap) ||
            !bind_qpack_view(dm, db, "norm.weight",                  false, &eng->ds_norm, err, err_cap) ||
            !bind_qpack_view(dm, db, "markov_head.markov_w1.weight", false, &eng->ds_markov_w1, err, err_cap) ||
            !bind_qpack_view(dm, db, "markov_head.markov_w2.weight", false, &eng->ds_markov_w2, err, err_cap) ||
            !bind_qpack_view(dm, db, "confidence_head.proj.weight",  false, &eng->ds_conf_w, err, err_cap) ||
            !bind_qpack_view(dm, db, "confidence_head.proj.bias",    false, &eng->ds_conf_b, err, err_cap)) {
            ergo_metal_close(eng);
            return -1;
        }
        eng->ds_rank = (int)eng->ds_markov_w1.dims[1];
        for (int dl = 0; dl < eng->ds_layers; dl++) {
            char nm[96];
            ErDSparkLayerBind *dsl = &eng->ds_l[dl];
            #define BDS(fld, fmt) do { snprintf(nm, sizeof(nm), fmt, dl); if (!bind_qpack_view(dm, db, nm, false, &dsl->fld, err, err_cap)) { ergo_metal_close(eng); return -1; } } while (0)
            BDS(in_norm,   "layers.%d.input_layernorm.weight");
            BDS(post_norm, "layers.%d.post_attention_layernorm.weight");
            BDS(wq,        "layers.%d.self_attn.q_proj.weight");
            BDS(wk,        "layers.%d.self_attn.k_proj.weight");
            BDS(wv,        "layers.%d.self_attn.v_proj.weight");
            BDS(wo,        "layers.%d.self_attn.o_proj.weight");
            BDS(q_norm,    "layers.%d.self_attn.q_norm.weight");
            BDS(k_norm,    "layers.%d.self_attn.k_norm.weight");
            BDS(wgate,     "layers.%d.mlp.gate_proj.weight");
            BDS(wup,       "layers.%d.mlp.up_proj.weight");
            BDS(wdown,     "layers.%d.mlp.down_proj.weight");
            #undef BDS
            if (dl == 0) eng->ds_inter = (int)dsl->wgate.dims[0];
        }
        if (eng->n_layers == 64) {
            static const int prod_taps[DS_NTAPS] = { 1, 16, 31, 46, 61 };
            memcpy(eng->tap_layers, prod_taps, sizeof(prod_taps));
        } else {
            for (int t = 0; t < DS_NTAPS; t++) {
                eng->tap_layers[t] = (t * eng->n_layers) / DS_NTAPS;
                if (eng->tap_layers[t] >= eng->n_layers) eng->tap_layers[t] = eng->n_layers - 1;
            }
        }
    } else {
        eng->spec_k = 0;
    }

    /* Allocate local BF16 ring KV + global NoPE FP8 (E4M3 + UE8M0/32) KV + DSpark KV + scratch */
    size_t kv_dim = (size_t)eng->kv_heads * ER_HEAD_DIM;
    for (int l = 0; l < eng->n_layers; l++) {
        ErLayerBind *lb = &eng->layers[l];
        if (!lb->is_global) {
            size_t rb = (size_t)eng->local_ring_slots * kv_dim * sizeof(uint16_t);
            if (alloc_track(eng, rb, true, &lb->k_ring_bf16) != PM_OK ||
                alloc_track(eng, rb, true, &lb->v_ring_bf16) != PM_OK) {
                if (err) snprintf(err, err_cap, "KV ring alloc failed at layer %d", l);
                ergo_metal_close(eng); return -1;
            }
        } else {
            size_t fb = (size_t)eng->max_seq * kv_dim; /* 1 B per E4M3 */
            size_t sb = (size_t)eng->max_seq * (size_t)eng->kv_heads * sizeof(uint32_t); /* 4 UE8M0 B per head */
            if (alloc_track(eng, fb, true, &lb->k_glob_fp8) != PM_OK ||
                alloc_track(eng, fb, true, &lb->v_glob_fp8) != PM_OK ||
                alloc_track(eng, sb, true, &lb->k_glob_sc)  != PM_OK ||
                alloc_track(eng, sb, true, &lb->v_glob_sc)  != PM_OK) {
                if (err) snprintf(err, err_cap, "Global FP8 KV alloc failed at layer %d", l);
                ergo_metal_close(eng); return -1;
            }
        }
    }
    for (int dl = 0; dl < eng->ds_layers; dl++) {
        size_t db = (size_t)eng->max_seq * kv_dim * sizeof(uint16_t);
        if (alloc_track(eng, db, true, &eng->ds_l[dl].k_cache_bf16) != PM_OK ||
            alloc_track(eng, db, true, &eng->ds_l[dl].v_cache_bf16) != PM_OK) {
            if (err) snprintf(err, err_cap, "DSpark KV alloc failed at layer %d", dl);
            ergo_metal_close(eng); return -1;
        }
    }

    size_t max_b = (size_t)((eng->prefill_chunk > B_VERIFY_MAX) ? eng->prefill_chunk : B_VERIFY_MAX);
    size_t grid_cnt = 0;
    const uint32_t *grids = ink_ggml_grid_table(&grid_cnt);

    #define SALLOC(field, nbytes) do { \
        if (alloc_track(eng, (nbytes), false, &eng->field) != PM_OK) { \
            if (err) snprintf(err, err_cap, "scratch alloc failed for " #field); \
            ergo_metal_close(eng); return -1; \
        } \
    } while (0)

    SALLOC(buf_grids,       grid_cnt * sizeof(uint32_t));
    SALLOC(buf_inv_freq,    64 * sizeof(float));
    SALLOC(buf_dummy,       256);
    SALLOC(buf_toks,        max_b * sizeof(uint32_t));
    SALLOC(buf_out_toks,    B_VERIFY_MAX * sizeof(uint32_t));
    SALLOC(buf_prev_tok,    4 * sizeof(uint32_t));
    SALLOC(buf_draft_in,    DS_BLOCK_SZ * sizeof(uint32_t));
    SALLOC(buf_arg_val,     B_VERIFY_MAX * 256 * sizeof(float));
    SALLOC(buf_arg_idx,     B_VERIFY_MAX * 256 * sizeof(uint32_t));
    SALLOC(buf_x,           max_b * (size_t)eng->hidden * sizeof(float));
    SALLOC(buf_normed,      max_b * (size_t)eng->hidden * sizeof(float));
    SALLOC(buf_qkv,         max_b * (size_t)eng->qkv_rows * sizeof(float));
    SALLOC(buf_q,           max_b * (size_t)eng->hidden * sizeof(float));
    SALLOC(buf_attn_out,    max_b * (size_t)eng->hidden * sizeof(float));
    SALLOC(buf_proj,        max_b * (size_t)eng->hidden * sizeof(float));
    SALLOC(buf_dense_mid,   max_b * (size_t)eng->dense_inter * sizeof(float));
    SALLOC(buf_r_logits,    max_b * (size_t)eng->num_experts * sizeof(float));
    SALLOC(buf_r_ids,       max_b * (size_t)eng->top_k * sizeof(uint32_t));
    SALLOC(buf_r_wts,       max_b * (size_t)eng->top_k * sizeof(float));
    SALLOC(buf_u_eids,      256 * sizeof(uint32_t));
    SALLOC(buf_u_mask,      256 * sizeof(uint32_t));
    SALLOC(buf_u_slot,      256 * 16 * sizeof(uint32_t));
    SALLOC(buf_u_cnt,       4 * sizeof(uint32_t));
    SALLOC(buf_sh_mid,      max_b * (size_t)eng->shared_inter * sizeof(float));
    SALLOC(buf_sh_out,      max_b * (size_t)eng->hidden * sizeof(float));
    SALLOC(buf_moe_mid,     B_VERIFY_MAX * (size_t)eng->top_k * (size_t)eng->moe_inter * sizeof(float));
    SALLOC(buf_moe_slot,    B_VERIFY_MAX * (size_t)eng->top_k * (size_t)eng->hidden * sizeof(float));
    SALLOC(buf_logits,      B_VERIFY_MAX * (size_t)eng->vocab * sizeof(float));

    if (eng->has_dspark) {
        SALLOC(buf_ctx_raw,     max_b * (size_t)eng->hidden * sizeof(float));
        SALLOC(buf_ctx_norm,    max_b * (size_t)eng->hidden * sizeof(float));
        SALLOC(buf_dk_ctx,      max_b * kv_dim * sizeof(float));
        SALLOC(buf_dv_ctx,      max_b * kv_dim * sizeof(float));
        SALLOC(buf_dx,          DS_BLOCK_SZ * (size_t)eng->hidden * sizeof(float));
        SALLOC(buf_dnorm,       DS_BLOCK_SZ * (size_t)eng->hidden * sizeof(float));
        SALLOC(buf_dq,          DS_BLOCK_SZ * (size_t)eng->hidden * sizeof(float));
        SALLOC(buf_dk,          DS_BLOCK_SZ * kv_dim * sizeof(float));
        SALLOC(buf_dv,          DS_BLOCK_SZ * kv_dim * sizeof(float));
        SALLOC(buf_dgate,       DS_BLOCK_SZ * (size_t)eng->ds_inter * sizeof(float));
        SALLOC(buf_dup,         DS_BLOCK_SZ * (size_t)eng->ds_inter * sizeof(float));
        SALLOC(buf_s_emb,       (size_t)eng->ds_rank * sizeof(float));
        SALLOC(buf_alpha,       DS_BLOCK_SZ * sizeof(float));
        SALLOC(buf_step_logits, (size_t)eng->vocab * sizeof(float));
    }
    #undef SALLOC

    memcpy(pm_contents(eng->buf_grids), grids, grid_cnt * sizeof(uint32_t));
    pm_mark_readonly(eng->buf_grids);

    float *inv_f = (float *)pm_contents(eng->buf_inv_freq);
    for (int i = 0; i < 64; i++) {
        inv_f[i] = (float)(1.0 / pow(ER_ROPE_THETA_D, (2.0 * (double)i) / 128.0));
    }
    pm_mark_readonly(eng->buf_inv_freq);

    /* Enforce #authority Coax er_metal_admit / er_metal_admit_raw BEFORE committing residency! */
    int64_t ws_bytes   = (int64_t)eng->dev_info.working_set_bytes;
    int64_t max_buf_b  = (int64_t)eng->dev_info.max_buffer_bytes;
    int64_t avail_ram  = pre_open_avail_ram;
    int64_t free_disk  = query_mac_free_disk_bytes(cfg->model_dir);
    double card_kl = 0.08, card_agree = 0.85;
    load_qz_card_metrics(cfg->model_dir, &card_kl, &card_agree);

    int64_t admit_st = 0;
    if (eng->hidden == 8192 && eng->vocab == 262144) {
        admit_st = er_metal_admit_raw(
            (int64_t)cfg->recipe_id, (int64_t)eng->n_layers, (int64_t)eng->num_experts,
            (int64_t)eng->dspark_bytes, (int64_t)eng->kv_bytes, (int64_t)eng->scratch_bytes,
            max_buf_b, ws_bytes, avail_ram, 0, free_disk,
            true, card_kl, card_agree, cfg->bound_kl, cfg->bound_agreement
        );
    } else {
        /* Miniature synthetic unit-test checkpoint: run #authority er_metal_admit on exact mapped sizes */
        coax_t_ErQuantPlan plan;
        memset(&plan, 0, sizeof(plan));
        plan.status            = COAX_ErQuantStatus_ok;
        plan.recipe            = (coax_t_ErQuantRecipe)cfg->recipe_id;
        plan.n_layers          = eng->n_layers;
        plan.num_experts       = eng->num_experts;
        plan.total_bytes       = (int64_t)eng->weights_bytes;
        plan.qpack_total_bytes = (int64_t)eng->weights_bytes;
        plan.max_shard_bytes   = (int64_t)max_shard_b;
        coax_t_ErMetalHost host = { max_buf_b, ws_bytes, avail_ram, 0, free_disk };
        coax_t_QzCard card;
        memset(&card, 0, sizeof(card));
        card.status = 0; card.kl = card_kl; card.kl_high = card_kl;
        card.agreement = card_agree; card.agreement_low = card_agree; card.promoted = true;
        coax_t_QzBound bound = { cfg->bound_kl, cfg->bound_agreement };
        admit_st = (int64_t)er_metal_admit(
            plan, (int64_t)eng->dspark_bytes, (int64_t)eng->kv_bytes, (int64_t)eng->scratch_bytes,
            host, card, bound
        ).status;
    }

    if (admit_st != (int64_t)COAX_ErQuantStatus_ok) {
        if (err) snprintf(err, err_cap, "er_metal_admit refused checkpoint (status=%lld, weights=%.2f GiB, kv=%.2f GiB, ws=%.2f GiB, ram=%.2f GiB, free_disk=%.2f GiB, kl=%.4f, agree=%.4f)",
                          (long long)admit_st,
                          (double)eng->weights_bytes / (double)(1ULL << 30),
                          (double)eng->kv_bytes / (double)(1ULL << 30),
                          (double)ws_bytes / (double)(1ULL << 30),
                          (double)avail_ram / (double)(1ULL << 30),
                          (double)free_disk / (double)(1ULL << 30),
                          card_kl, card_agree);
        ergo_metal_close(eng);
        return -1;
    }

    pm_commit_residency();
    eng->kv_tokens      = calloc((size_t)eng->max_seq, sizeof(int32_t));
    eng->ema_step_b1_ms = 250.0;
    eng->ema_draft_ms   = 35.0;
    eng->ema_verify_ms  = 290.0;

    fprintf(stderr,
            "[ergo-metal] GPU='%s' (Metal4=%d, family=%d) | shards=%d (%.2f GiB zero-copy) + dspark=%.2f GiB | "
            "kv=%.2f GiB + scratch=%.2f GiB | E=%d layers=%d ctx=%d | er_metal_admit=OK (compile=%.2fs)\n",
            eng->dev_info.name, pm_is_m4(), eng->dev_info.apple_family,
            eng->n_shards, (double)eng->weights_bytes / (double)(1ULL << 30),
            (double)eng->dspark_bytes / (double)(1ULL << 30),
            (double)eng->kv_bytes / (double)(1ULL << 30),
            (double)eng->scratch_bytes / (double)(1ULL << 30),
            eng->num_experts, eng->n_layers, eng->max_seq, comp_sec);

    *out_eng = eng;
    return 0;
}

void ergo_metal_reset_kv(ErgoMetalEngine *eng) {
    if (!eng) return;
    eng->kv_len        = 0;
    eng->ds_kv_len     = 0;
    eng->kv_high_water = 0;
}

void ergo_metal_set_spec(ErgoMetalEngine *eng, int spec_k, bool dynamic_dl_gate) {
    if (!eng) return;
    eng->spec_k          = (eng->has_dspark && spec_k >= 0 && spec_k <= 7) ? spec_k : 0;
    eng->dynamic_dl_gate = dynamic_dl_gate;
}

void ergo_metal_set_penalties(ErgoMetalEngine *eng, float freq_penalty, float pres_penalty, float rep_penalty) {
    if (!eng) return;
    eng->freq_penalty = freq_penalty;
    eng->pres_penalty = pres_penalty;
    eng->rep_penalty  = (rep_penalty > 1.0f) ? rep_penalty : 1.0f;
}

static int32_t pick_penalized_argmax(const float *logits, const uint16_t *seen_cnt, int vocab,
                                     float freq_p, float pres_p, float rep_p) {
    int32_t best_id = 0;
    float best_val = -1.0e38f;
    for (int v = 0; v < vocab; v++) {
        float val = logits[v];
        uint16_t cnt = seen_cnt[v];
        if (cnt > 0) {
            if (rep_p > 1.0f) val = (val > 0.0f) ? (val / rep_p) : (val * rep_p);
            val -= pres_p + freq_p * (float)cnt;
        }
        if (val > best_val) {
            best_val = val;
            best_id  = (int32_t)v;
        }
    }
    return best_id;
}

int      ergo_metal_num_layers(const ErgoMetalEngine *eng)    { return eng ? eng->n_layers : 0; }
int      ergo_metal_num_experts(const ErgoMetalEngine *eng)   { return eng ? eng->num_experts : 0; }
int      ergo_metal_vocab_size(const ErgoMetalEngine *eng)    { return eng ? eng->vocab : 0; }
int      ergo_metal_max_seq(const ErgoMetalEngine *eng)       { return eng ? eng->max_seq : 0; }
bool     ergo_metal_has_dspark(const ErgoMetalEngine *eng)    { return eng ? eng->has_dspark : false; }
uint64_t ergo_metal_weights_bytes(const ErgoMetalEngine *eng) { return eng ? (eng->weights_bytes + eng->dspark_bytes) : 0; }
uint64_t ergo_metal_kv_bytes(const ErgoMetalEngine *eng)      { return eng ? eng->kv_bytes : 0; }

/* Helper: encode dense Q8_0 projection (uses simdgroup_matrix MMA for prefill B > 9, coalesced matvec for B <= 9) */
static PmStatus encode_q8_proj(ErgoMetalEngine *eng, PmBatch batch, ErView w,
                               PmBuffer x_buf, int64_t x_off, PmBuffer out_buf, int64_t out_off,
                               int rows, int cols, int B) {
    if (B > B_VERIFY_MAX) {
        int64_t r_tiles = (rows + 31) / 32;
        int64_t t_tiles = (B + 63) / 64;
        PmArg args[10] = {
            pma_i(rows), pma_i(cols), pma_i(B), pma_i((int64_t)w.qtype), pma_i(0),
            pma_ev_u16(w), pma_v(eng->buf_dummy, 0, 16), pma_v(eng->buf_grids, 0, 4384),
            pma_v(x_buf, x_off, (int64_t)B * cols), pma_v(out_buf, out_off, (int64_t)B * rows)
        };
        return pm_launch(batch, eng->kerns[EK_MM_PREFILL_ANY], t_tiles * r_tiles, 128, 128, args, 10);
    }
    PmArg args[9] = {
        pma_i(rows), pma_i(cols), pma_i(0), pma_i(cols), pma_i(B), pma_i(0),
        pma_ev_u16(w), pma_v(x_buf, x_off, (int64_t)B * cols), pma_v(out_buf, out_off, (int64_t)B * rows)
    };
    return pm_launch(batch, eng->kerns[EK_Q8_MATVEC_NB], (rows + 7) / 8, 128, 128, args, 9);
}

static PmStatus encode_target_forward(ErgoMetalEngine *eng, PmBatch batch, PmBuffer tok_in_buf,
                                      int B, int pos_base, bool do_lm_head, bool lm_last_only) {
    const int H = eng->hidden;
    const int V = eng->vocab;
    PmStatus st;

    #define CHK(call) do { st = (call); if (st != PM_OK) return st; } while (0)

    /* 1. Embedding lookup */
    {
        PmArg a[5] = {
            pma_i(B), pma_i(H),
            pma_v(tok_in_buf, 0, B), pma_ev_u16(eng->tok_emb), pma_v(eng->buf_x, 0, (int64_t)B * H)
        };
        CHK(pm_launch(batch, eng->kerns[EK_EMBED_Q8], B, 256, 256, a, 5));
        pm_barrier(batch);
    }

    int next_tap_accum = 0;
    for (int l = 0; l < eng->n_layers; l++) {
        const ErLayerBind *lb = &eng->layers[l];

        /* Attention pre-norm + wqkv */
        {
            PmArg a[5] = {
                pma_i(H), pma_f(ER_RMS_EPS_F),
                pma_v(eng->buf_x, 0, (int64_t)B * H), pma_ev_f32(lb->attn_norm),
                pma_v(eng->buf_normed, 0, (int64_t)B * H)
            };
            CHK(pm_launch(batch, eng->kerns[EK_RMSNORM], B, 256, 256, a, 5));
            pm_barrier(batch);
        }
        CHK(encode_q8_proj(eng, batch, lb->wqkv, eng->buf_normed, 0, eng->buf_qkv, 0, eng->qkv_rows, H, B));
        pm_barrier(batch);

        /* QK RMSNorm + Interleaved RoPE + Local Ring BF16 / Global NoPE FP8 KV store */
        PmBuffer kr = lb->is_global ? eng->buf_dummy : lb->k_ring_bf16;
        PmBuffer vr = lb->is_global ? eng->buf_dummy : lb->v_ring_bf16;
        int64_t  rcnt = lb->is_global ? 16 : ((int64_t)eng->local_ring_slots * eng->kv_heads * ER_HEAD_DIM);
        PmBuffer kg = lb->is_global ? lb->k_glob_fp8 : eng->buf_dummy;
        PmBuffer vg = lb->is_global ? lb->v_glob_fp8 : eng->buf_dummy;
        PmBuffer ks = lb->is_global ? lb->k_glob_sc  : eng->buf_dummy;
        PmBuffer vs = lb->is_global ? lb->v_glob_sc  : eng->buf_dummy;
        int64_t  gcnt = lb->is_global ? ((int64_t)eng->max_seq * eng->kv_heads * 32) : 16;
        int64_t  scnt = lb->is_global ? ((int64_t)eng->max_seq * eng->kv_heads) : 16;

        {
            PmArg a[18] = {
                pma_i(B), pma_i(pos_base), pma_i(lb->is_global ? 1 : 0),
                pma_i(eng->q_heads), pma_i(eng->kv_heads), pma_i(eng->local_ring_slots), pma_f(ER_RMS_EPS_F),
                pma_v(eng->buf_qkv, 0, (int64_t)B * eng->qkv_rows),
                pma_ev_f32(lb->q_norm), pma_ev_f32(lb->k_norm), pma_v(eng->buf_inv_freq, 0, 64),
                pma_v(eng->buf_q, 0, (int64_t)B * H),
                pma_v(kr, 0, rcnt), pma_v(vr, 0, rcnt),
                pma_v(kg, 0, gcnt), pma_v(vg, 0, gcnt), pma_v(ks, 0, scnt), pma_v(vs, 0, scnt)
            };
            CHK(pm_launch(batch, eng->kerns[EK_QKV_PREP_STORE], (int64_t)B * (eng->q_heads + 2 * eng->kv_heads), 32, 128, a, 18));
            pm_barrier(batch);
        }

        /* Online-softmax GQA */
        {
            PmArg a[15] = {
                pma_i(B), pma_i(pos_base), pma_i(lb->is_global ? 1 : 0),
                pma_i(eng->q_heads), pma_i(eng->kv_heads), pma_i(eng->local_win), pma_i(eng->local_ring_slots),
                pma_v(eng->buf_q, 0, (int64_t)B * H),
                pma_v(kr, 0, rcnt), pma_v(vr, 0, rcnt),
                pma_v(kg, 0, gcnt), pma_v(vg, 0, gcnt), pma_v(ks, 0, scnt), pma_v(vs, 0, scnt),
                pma_v(eng->buf_attn_out, 0, (int64_t)B * H)
            };
            CHK(pm_launch(batch, eng->kerns[EK_ATTN_GQA], (int64_t)B * eng->q_heads, 128, 128, a, 15));
            pm_barrier(batch);
        }

        /* Output projection + fused post_attn_norm + residual gate */
        CHK(encode_q8_proj(eng, batch, lb->wo, eng->buf_attn_out, 0, eng->buf_proj, 0, H, H, B));
        pm_barrier(batch);
        {
            PmArg a[6] = {
                pma_i(H), pma_f(ER_RMS_EPS_F),
                pma_v(eng->buf_proj, 0, (int64_t)B * H), pma_ev_f32(lb->post_attn_norm),
                pma_ev_f32(lb->post_attn_res), pma_v(eng->buf_x, 0, (int64_t)B * H)
            };
            CHK(pm_launch(batch, eng->kerns[EK_RMSNORM_GATE], B, 256, 256, a, 6));
            pm_barrier(batch);
        }

        /* FFN / Sub-MoE pre-norm */
        {
            PmArg a[5] = {
                pma_i(H), pma_f(ER_RMS_EPS_F),
                pma_v(eng->buf_x, 0, (int64_t)B * H), pma_ev_f32(lb->ffn_norm),
                pma_v(eng->buf_normed, 0, (int64_t)B * H)
            };
            CHK(pm_launch(batch, eng->kerns[EK_RMSNORM], B, 256, 256, a, 5));
            pm_barrier(batch);
        }

        if (l == 0) {
            int64_t d_elem = (int64_t)B * eng->dense_inter;
            CHK(encode_q8_proj(eng, batch, lb->dense_up, eng->buf_normed, 0, eng->buf_dense_mid, 0, eng->dense_inter, H, B));
            pm_barrier(batch);
            {
                PmArg a[2] = { pma_i(d_elem), pma_v(eng->buf_dense_mid, 0, d_elem) };
                CHK(pm_launch(batch, eng->kerns[EK_RELU2_INPLACE], (d_elem + 255) / 256, 256, 256, a, 2));
                pm_barrier(batch);
            }
            CHK(encode_q8_proj(eng, batch, lb->dense_down, eng->buf_dense_mid, 0, eng->buf_proj, 0, H, eng->dense_inter, B));
            pm_barrier(batch);
        } else {
            /* Shared expert across all B tokens */
            int64_t sh_elem = (int64_t)B * eng->shared_inter;
            CHK(encode_q8_proj(eng, batch, lb->shared_up, eng->buf_normed, 0, eng->buf_sh_mid, 0, eng->shared_inter, H, B));
            pm_barrier(batch);
            {
                PmArg a[2] = { pma_i(sh_elem), pma_v(eng->buf_sh_mid, 0, sh_elem) };
                CHK(pm_launch(batch, eng->kerns[EK_RELU2_INPLACE], (sh_elem + 255) / 256, 256, 256, a, 2));
                pm_barrier(batch);
            }
            CHK(encode_q8_proj(eng, batch, lb->shared_down, eng->buf_sh_mid, 0, eng->buf_sh_out, 0, H, eng->shared_inter, B));

            /* Routed Sub-MoE in micro-batches of <= 8 tokens (exact B=1..9 single pass during verify!) */
            PmBuffer up_sc = lb->up_proj_scale.buf ? lb->up_proj_scale.buf : eng->buf_dummy;
            int64_t  up_so = lb->up_proj_scale.buf ? lb->up_proj_scale.off : 0;
            int64_t  up_sn = lb->up_proj_scale.buf ? (lb->up_proj_scale.nbytes / 2) : 16;

            PmBuffer dn_sc = lb->down_proj_scale.buf ? lb->down_proj_scale.buf : eng->buf_dummy;
            int64_t  dn_so = lb->down_proj_scale.buf ? lb->down_proj_scale.off : 0;
            int64_t  dn_sn = lb->down_proj_scale.buf ? (lb->down_proj_scale.nbytes / 2) : 16;

            int step_b = (B <= B_VERIFY_MAX) ? B : 8;
            for (int b0 = 0; b0 < B; b0 += step_b) {
                int mb = (b0 + step_b <= B) ? step_b : (B - b0);
                int max_u = mb * eng->top_k;
                if (max_u > eng->num_experts) max_u = eng->num_experts;
                int64_t x_boff  = (int64_t)b0 * H * 4;
                int64_t sh_boff = (int64_t)b0 * H * 4;

                /* Router logits (overlaps concurrently with shared_down when b0 == 0!) */
                {
                    PmArg a[6] = {
                        pma_i(eng->num_experts), pma_i(H), pma_i(mb),
                        pma_ev_f32(lb->gate_kernel), pma_v(eng->buf_normed, x_boff, (int64_t)mb * H),
                        pma_v(eng->buf_r_logits, 0, (int64_t)mb * eng->num_experts)
                    };
                    CHK(pm_launch(batch, eng->kerns[EK_F32_MATVEC_NB], (eng->num_experts + 3) / 4, 128, 128, a, 6));
                    pm_barrier(batch);
                }
                /* Route top-8 + deduplicate active experts */
                {
                    PmArg a[12] = {
                        pma_i(eng->num_experts), pma_i(eng->top_k), pma_i(mb), pma_f(ER_ROUTED_SCALE_F),
                        pma_v(eng->buf_r_logits, 0, (int64_t)mb * eng->num_experts),
                        pma_ev_f32(lb->router_bias),
                        pma_v(eng->buf_r_ids, 0, (int64_t)mb * eng->top_k),
                        pma_v(eng->buf_r_wts, 0, (int64_t)mb * eng->top_k),
                        pma_v(eng->buf_u_eids, 0, 256), pma_v(eng->buf_u_mask, 0, 256),
                        pma_v(eng->buf_u_slot, 0, 256 * 16), pma_v(eng->buf_u_cnt, 0, 4)
                    };
                    CHK(pm_launch(batch, eng->kerns[EK_MOE_ROUTE_PLAN], 1, 256, 256, a, 12));
                    pm_barrier(batch);
                }
                /* Deduplicated Up + ReLU^2 */
                {
                    PmArg a[14] = {
                        pma_i(eng->moe_inter), pma_i(H), pma_i(mb), pma_i(eng->top_k), pma_i((int64_t)lb->up_proj.qtype),
                        pma_ev_u16(lb->up_proj), pma_v(up_sc, up_so, up_sn), pma_v(eng->buf_grids, 0, 4384),
                        pma_v(eng->buf_normed, x_boff, (int64_t)mb * H),
                        pma_v(eng->buf_u_eids, 0, 256), pma_v(eng->buf_u_mask, 0, 256),
                        pma_v(eng->buf_u_slot, 0, 256 * 16), pma_v(eng->buf_u_cnt, 0, 4),
                        pma_v(eng->buf_moe_mid, 0, (int64_t)mb * eng->top_k * eng->moe_inter)
                    };
                    CHK(pm_launch(batch, eng->kerns[EK_MOE_UP_RELU2_NB], (int64_t)max_u * ((eng->moe_inter + 3) / 4), 128, 128, a, 14));
                    pm_barrier(batch);
                }
                /* Deduplicated Down */
                {
                    PmArg a[14] = {
                        pma_i(H), pma_i(eng->moe_inter), pma_i(mb), pma_i(eng->top_k), pma_i((int64_t)lb->down_proj.qtype),
                        pma_ev_u16(lb->down_proj), pma_v(dn_sc, dn_so, dn_sn), pma_v(eng->buf_grids, 0, 4384),
                        pma_v(eng->buf_moe_mid, 0, (int64_t)mb * eng->top_k * eng->moe_inter),
                        pma_v(eng->buf_u_eids, 0, 256), pma_v(eng->buf_u_mask, 0, 256),
                        pma_v(eng->buf_u_slot, 0, 256 * 16), pma_v(eng->buf_u_cnt, 0, 4),
                        pma_v(eng->buf_moe_slot, 0, (int64_t)mb * eng->top_k * H)
                    };
                    CHK(pm_launch(batch, eng->kerns[EK_MOE_DOWN_RAW_NB], (int64_t)max_u * ((H + 3) / 4), 128, 128, a, 14));
                    pm_barrier(batch);
                }
                /* Per-slot expert + shared RMSNorm */
                {
                    PmArg a[8] = {
                        pma_i(H), pma_i(eng->top_k), pma_f(ER_RMS_EPS_F),
                        pma_v(eng->buf_sh_out, sh_boff, (int64_t)mb * H), pma_ev_f32(lb->shared_out_norm),
                        pma_v(eng->buf_moe_slot, 0, (int64_t)mb * eng->top_k * H),
                        pma_ev_f32(lb->expert_out_norm), pma_v(eng->buf_r_ids, 0, (int64_t)mb * eng->top_k)
                    };
                    CHK(pm_launch(batch, eng->kerns[EK_MOE_SLOT_RMSNORM], (int64_t)mb * (eng->top_k + 1), 256, 256, a, 8));
                    pm_barrier(batch);
                }
                /* Combine shared + weighted routed slots */
                {
                    PmArg a[6] = {
                        pma_i(H), pma_i(eng->top_k),
                        pma_v(eng->buf_sh_out, sh_boff, (int64_t)mb * H),
                        pma_v(eng->buf_moe_slot, 0, (int64_t)mb * eng->top_k * H),
                        pma_v(eng->buf_r_wts, 0, (int64_t)mb * eng->top_k),
                        pma_v(eng->buf_proj, sh_boff, (int64_t)mb * H)
                    };
                    CHK(pm_launch(batch, eng->kerns[EK_MOE_COMBINE_NB], mb, 256, 256, a, 6));
                    pm_barrier(batch);
                }
            }
        }

        /* Fused post_ffn_norm + residual gate -> buf_x */
        {
            PmArg a[6] = {
                pma_i(H), pma_f(ER_RMS_EPS_F),
                pma_v(eng->buf_proj, 0, (int64_t)B * H), pma_ev_f32(lb->post_ffn_norm),
                pma_ev_f32(lb->post_ffn_res), pma_v(eng->buf_x, 0, (int64_t)B * H)
            };
            CHK(pm_launch(batch, eng->kerns[EK_RMSNORM_GATE], B, 256, 256, a, 6));
            pm_barrier(batch);
        }

        /* Accumulate DSpark fc.weight tap slice(s) matching layer l! */
        if (eng->has_dspark) {
            for (int ti = 0; ti < DS_NTAPS; ti++) {
                if (eng->tap_layers[ti] == l) {
                    int add_flag = (next_tap_accum > 0) ? 1 : 0;
                    next_tap_accum++;
                    /* Sub-batch by 8 if B > B_VERIFY_MAX since EK_Q8_MATVEC_NB handles col_off + add */
                    int step_t = (B <= B_VERIFY_MAX) ? B : 8;
                    for (int b0 = 0; b0 < B; b0 += step_t) {
                        int tb = (b0 + step_t <= B) ? step_t : (B - b0);
                        int64_t boff = (int64_t)b0 * H * 4;
                        PmArg a[9] = {
                            pma_i(H), pma_i(H * DS_NTAPS), pma_i(ti * H), pma_i(H), pma_i(tb), pma_i(add_flag),
                            pma_ev_u16(eng->ds_fc),
                            pma_v(eng->buf_x, boff, (int64_t)tb * H),
                            pma_v(eng->buf_ctx_raw, boff, (int64_t)tb * H)
                        };
                        CHK(pm_launch(batch, eng->kerns[EK_Q8_MATVEC_NB], (H + 7) / 8, 128, 128, a, 9));
                    }
                    pm_barrier(batch);
                }
            }
        }
    }

    if (do_lm_head) {
        int lm_B = lm_last_only ? 1 : B;
        int64_t x_off = lm_last_only ? ((int64_t)(B - 1) * H * 4) : 0;
        {
            PmArg a[5] = {
                pma_i(H), pma_f(ER_RMS_EPS_F),
                pma_v(eng->buf_x, x_off, (int64_t)lm_B * H), pma_ev_f32(eng->final_norm),
                pma_v(eng->buf_normed, 0, (int64_t)lm_B * H)
            };
            CHK(pm_launch(batch, eng->kerns[EK_RMSNORM], lm_B, 256, 256, a, 5));
            pm_barrier(batch);
        }
        CHK(encode_q8_proj(eng, batch, eng->lm_head, eng->buf_normed, 0, eng->buf_logits, 0, V, H, lm_B));
        pm_barrier(batch);
        {
            PmArg a1[4] = {
                pma_i(V), pma_v(eng->buf_logits, 0, (int64_t)lm_B * V),
                pma_v(eng->buf_arg_val, 0, (int64_t)lm_B * 256), pma_v(eng->buf_arg_idx, 0, (int64_t)lm_B * 256)
            };
            CHK(pm_launch(batch, eng->kerns[EK_ARGMAX_S1], (int64_t)lm_B * 256, 256, 256, a1, 4));
            pm_barrier(batch);

            PmArg a2[7] = {
                pma_i(0), pma_i(0),
                pma_v(eng->buf_arg_val, 0, (int64_t)lm_B * 256), pma_v(eng->buf_arg_idx, 0, (int64_t)lm_B * 256),
                pma_v(eng->buf_out_toks, 0, lm_B), pma_v(eng->buf_prev_tok, 0, 1), pma_v(eng->buf_toks, 0, B_VERIFY_MAX)
            };
            CHK(pm_launch(batch, eng->kerns[EK_ARGMAX_S2], lm_B, 256, 256, a2, 7));
            pm_barrier(batch);
        }
    }
    #undef CHK
    return PM_OK;
}


static PmStatus encode_dspark_ctx_kv(ErgoMetalEngine *eng, PmBatch batch, int n_ctx, int pos_base) {
    if (!eng->has_dspark || n_ctx <= 0) return PM_OK;
    const int H = eng->hidden;
    const int kv_dim = eng->kv_heads * ER_HEAD_DIM;
    PmStatus st;
    #define CHK(call) do { st = (call); if (st != PM_OK) return st; } while (0)

    {
        PmArg a[5] = {
            pma_i(H), pma_f(ER_RMS_EPS_F),
            pma_v(eng->buf_ctx_raw, 0, (int64_t)n_ctx * H),
            pma_ev_f32(eng->ds_hidden_norm),
            pma_v(eng->buf_ctx_norm, 0, (int64_t)n_ctx * H)
        };
        CHK(pm_launch(batch, eng->kerns[EK_RMSNORM], n_ctx, 256, 256, a, 5));
        pm_barrier(batch);
    }

    for (int dl = 0; dl < eng->ds_layers; dl++) {
        const ErDSparkLayerBind *dsl = &eng->ds_l[dl];
        CHK(encode_q8_proj(eng, batch, dsl->wk, eng->buf_ctx_norm, 0, eng->buf_dk_ctx, 0, kv_dim, H, n_ctx));
        CHK(encode_q8_proj(eng, batch, dsl->wv, eng->buf_ctx_norm, 0, eng->buf_dv_ctx, 0, kv_dim, H, n_ctx));
        pm_barrier(batch);

        int64_t kvcnt = (int64_t)eng->max_seq * kv_dim;
        PmArg a[10] = {
            pma_i(n_ctx), pma_i(pos_base), pma_i(eng->kv_heads), pma_f(ER_RMS_EPS_F),
            pma_v(eng->buf_dk_ctx, 0, (int64_t)n_ctx * kv_dim),
            pma_v(eng->buf_dv_ctx, 0, (int64_t)n_ctx * kv_dim),
            pma_ev_f32(dsl->k_norm), pma_v(eng->buf_inv_freq, 0, 64),
            pma_v(dsl->k_cache_bf16, 0, kvcnt), pma_v(dsl->v_cache_bf16, 0, kvcnt)
        };
        CHK(pm_launch(batch, eng->kerns[EK_DS_CTX_KV_STORE], (int64_t)n_ctx * eng->kv_heads, 32, 128, a, 10));
        pm_barrier(batch);
    }
    #undef CHK
    return PM_OK;
}

static PmStatus encode_dspark_draft(ErgoMetalEngine *eng, PmBatch batch,
                                    int n_ctx_new, int ctx_pos_base, int draft_start, int K) {
    const int H = eng->hidden;
    const int V = eng->vocab;
    const int kv_dim = eng->kv_heads * ER_HEAD_DIM;
    const int NB = DS_BLOCK_SZ;
    PmStatus st;
    #define CHK(call) do { st = (call); if (st != PM_OK) return st; } while (0)

    if (n_ctx_new > 0) {
        CHK(encode_dspark_ctx_kv(eng, batch, n_ctx_new, ctx_pos_base));
    }

    /* Embed [anchor_tok, MASK(4) x 7] -> buf_dx */
    {
        PmArg a[5] = {
            pma_i(NB), pma_i(H),
            pma_v(eng->buf_draft_in, 0, NB), pma_ev_u16(eng->tok_emb),
            pma_v(eng->buf_dx, 0, (int64_t)NB * H)
        };
        CHK(pm_launch(batch, eng->kerns[EK_EMBED_Q8], NB, 256, 256, a, 5));
        pm_barrier(batch);
    }

    int64_t kvcnt = (int64_t)eng->max_seq * kv_dim;
    for (int dl = 0; dl < eng->ds_layers; dl++) {
        const ErDSparkLayerBind *dsl = &eng->ds_l[dl];
        {
            PmArg a[5] = {
                pma_i(H), pma_f(ER_RMS_EPS_F),
                pma_v(eng->buf_dx, 0, (int64_t)NB * H), pma_ev_f32(dsl->in_norm),
                pma_v(eng->buf_dnorm, 0, (int64_t)NB * H)
            };
            CHK(pm_launch(batch, eng->kerns[EK_RMSNORM], NB, 256, 256, a, 5));
            pm_barrier(batch);
        }
        CHK(encode_q8_proj(eng, batch, dsl->wq, eng->buf_dnorm, 0, eng->buf_dq, 0, H, H, NB));
        CHK(encode_q8_proj(eng, batch, dsl->wk, eng->buf_dnorm, 0, eng->buf_dk, 0, kv_dim, H, NB));
        CHK(encode_q8_proj(eng, batch, dsl->wv, eng->buf_dnorm, 0, eng->buf_dv, 0, kv_dim, H, NB));
        pm_barrier(batch);

        {
            PmArg a[10] = {
                pma_i(NB), pma_i(draft_start), pma_i(eng->q_heads), pma_i(eng->kv_heads), pma_f(ER_RMS_EPS_F),
                pma_v(eng->buf_dq, 0, (int64_t)NB * H), pma_v(eng->buf_dk, 0, (int64_t)NB * kv_dim),
                pma_ev_f32(dsl->q_norm), pma_ev_f32(dsl->k_norm), pma_v(eng->buf_inv_freq, 0, 64)
            };
            CHK(pm_launch(batch, eng->kerns[EK_DS_NOISE_QK_ROPE], (int64_t)NB * (eng->q_heads + eng->kv_heads), 32, 128, a, 10));
            pm_barrier(batch);
        }
        {
            PmArg a[10] = {
                pma_i(NB), pma_i(draft_start), pma_i(eng->q_heads), pma_i(eng->kv_heads),
                pma_v(eng->buf_dq, 0, (int64_t)NB * H),
                pma_v(eng->buf_dk, 0, (int64_t)NB * kv_dim),
                pma_v(eng->buf_dv, 0, (int64_t)NB * kv_dim),
                pma_v(dsl->k_cache_bf16, 0, kvcnt), pma_v(dsl->v_cache_bf16, 0, kvcnt),
                pma_v(eng->buf_attn_out, 0, (int64_t)NB * H)
            };
            CHK(pm_launch(batch, eng->kerns[EK_DS_BIDIR_ATTN], (int64_t)NB * eng->q_heads, 128, 128, a, 10));
            pm_barrier(batch);
        }
        CHK(encode_q8_proj(eng, batch, dsl->wo, eng->buf_attn_out, 0, eng->buf_proj, 0, H, H, NB));
        pm_barrier(batch);
        {
            int64_t nh = (int64_t)NB * H;
            PmArg a[3] = { pma_i(nh), pma_v(eng->buf_dx, 0, nh), pma_v(eng->buf_proj, 0, nh) };
            CHK(pm_launch(batch, eng->kerns[EK_ADD_INPLACE], (nh + 255) / 256, 256, 256, a, 3));
            pm_barrier(batch);
        }
        {
            PmArg a[5] = {
                pma_i(H), pma_f(ER_RMS_EPS_F),
                pma_v(eng->buf_dx, 0, (int64_t)NB * H), pma_ev_f32(dsl->post_norm),
                pma_v(eng->buf_dnorm, 0, (int64_t)NB * H)
            };
            CHK(pm_launch(batch, eng->kerns[EK_RMSNORM], NB, 256, 256, a, 5));
            pm_barrier(batch);
        }
        CHK(encode_q8_proj(eng, batch, dsl->wgate, eng->buf_dnorm, 0, eng->buf_dgate, 0, eng->ds_inter, H, NB));
        CHK(encode_q8_proj(eng, batch, dsl->wup,   eng->buf_dnorm, 0, eng->buf_dup,   0, eng->ds_inter, H, NB));
        pm_barrier(batch);
        {
            int64_t ni = (int64_t)NB * eng->ds_inter;
            PmArg a[4] = {
                pma_i(ni), pma_v(eng->buf_dgate, 0, ni), pma_v(eng->buf_dup, 0, ni), pma_v(eng->buf_dgate, 0, ni)
            };
            CHK(pm_launch(batch, eng->kerns[EK_SILU_MUL], (ni + 255) / 256, 256, 256, a, 4));
            pm_barrier(batch);
        }
        CHK(encode_q8_proj(eng, batch, dsl->wdown, eng->buf_dgate, 0, eng->buf_proj, 0, H, eng->ds_inter, NB));
        pm_barrier(batch);
        {
            int64_t nh = (int64_t)NB * H;
            PmArg a[3] = { pma_i(nh), pma_v(eng->buf_dx, 0, nh), pma_v(eng->buf_proj, 0, nh) };
            CHK(pm_launch(batch, eng->kerns[EK_ADD_INPLACE], (nh + 255) / 256, 256, 256, a, 3));
            pm_barrier(batch);
        }
    }

    /* Final DSpark norm + shared target Q8_0 lm_head on K positions */
    {
        PmArg a[5] = {
            pma_i(H), pma_f(ER_RMS_EPS_F),
            pma_v(eng->buf_dx, 0, (int64_t)NB * H), pma_ev_f32(eng->ds_norm),
            pma_v(eng->buf_dnorm, 0, (int64_t)NB * H)
        };
        CHK(pm_launch(batch, eng->kerns[EK_RMSNORM], NB, 256, 256, a, 5));
        pm_barrier(batch);
    }
    CHK(encode_q8_proj(eng, batch, eng->lm_head, eng->buf_dnorm, 0, eng->buf_logits, 0, V, H, K));
    pm_barrier(batch);

    /* K-step autoregressive Markov head + confidence head + GPU argmax */
    for (int m = 0; m < K; m++) {
        {
            PmArg a[10] = {
                pma_i(m), pma_i(H), pma_i(eng->ds_rank),
                pma_v(eng->buf_prev_tok, 0, 1), pma_ev_u16(eng->ds_markov_w1),
                pma_v(eng->buf_dnorm, 0, (int64_t)NB * H),
                pma_ev_f32(eng->ds_conf_w), pma_ev_f32(eng->ds_conf_b),
                pma_v(eng->buf_s_emb, 0, eng->ds_rank), pma_v(eng->buf_alpha, 0, NB)
            };
            CHK(pm_launch(batch, eng->kerns[EK_DS_MARKOV_PREP], 1, 256, 256, a, 10));
            pm_barrier(batch);
        }
        {
            PmArg a[7] = {
                pma_i(V), pma_i(eng->ds_rank), pma_i(m),
                pma_ev_u16(eng->ds_markov_w2), pma_v(eng->buf_s_emb, 0, eng->ds_rank),
                pma_v(eng->buf_logits, 0, (int64_t)K * V), pma_v(eng->buf_step_logits, 0, V)
            };
            CHK(pm_launch(batch, eng->kerns[EK_DS_MARKOV_LOGITS], (V + 7) / 8, 128, 128, a, 7));
            pm_barrier(batch);
        }
        {
            PmArg a1[4] = {
                pma_i(V), pma_v(eng->buf_step_logits, 0, V),
                pma_v(eng->buf_arg_val, 0, 256), pma_v(eng->buf_arg_idx, 0, 256)
            };
            CHK(pm_launch(batch, eng->kerns[EK_ARGMAX_S1], 256, 256, 256, a1, 4));
            pm_barrier(batch);

            PmArg a2[7] = {
                pma_i(1), pma_i(m + 1),
                pma_v(eng->buf_arg_val, 0, 256), pma_v(eng->buf_arg_idx, 0, 256),
                pma_v(eng->buf_out_toks, 0, 1), pma_v(eng->buf_prev_tok, 0, 1),
                pma_v(eng->buf_toks, 0, B_VERIFY_MAX)
            };
            CHK(pm_launch(batch, eng->kerns[EK_ARGMAX_S2], 1, 256, 256, a2, 7));
            pm_barrier(batch);
        }
    }
    #undef CHK
    return PM_OK;
}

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
) {
    if (out_n_gen) *out_n_gen = 0;
    if (out_stats) memset(out_stats, 0, sizeof(*out_stats));
    if (!eng || !prompt_ids || n_prompt <= 0 || max_new_tokens <= 0) {
        if (err) snprintf(err, err_cap, "invalid generate arguments");
        return -1;
    }
    if (n_prompt + B_VERIFY_MAX > eng->max_seq) {
        if (err) snprintf(err, err_cap, "prompt length %d exceeds max_seq %d", n_prompt, eng->max_seq);
        return -1;
    }

    /* Multi-turn prefix KV cache reuse with local ring-buffer rewind guard */
    int cached = 0;
    int max_prefix = n_prompt - 1;
    int valid_kv = eng->has_dspark ? eng->ds_kv_len : eng->kv_len;
    if (max_prefix > valid_kv) max_prefix = valid_kv;
    while (cached < max_prefix && prompt_ids[cached] == eng->kv_tokens[cached]) cached++;
    if (cached > 0 && (eng->kv_high_water - cached) > (eng->local_ring_slots - eng->local_win)) {
        cached = 0;
    }

    double t_pf0 = er_now_sec();
    uint32_t *h_toks = (uint32_t *)pm_contents(eng->buf_toks);
    uint32_t *h_out  = (uint32_t *)pm_contents(eng->buf_out_toks);
    int32_t first_tok = 0;

    for (int p0 = cached; p0 < n_prompt; p0 += eng->prefill_chunk) {
        int chunk = n_prompt - p0;
        if (chunk > eng->prefill_chunk) chunk = eng->prefill_chunk;
        bool is_last = (p0 + chunk == n_prompt);

        for (int i = 0; i < chunk; i++) h_toks[i] = (uint32_t)prompt_ids[p0 + i];

        PmBatch batch = NULL;
        if (pm_begin_concurrent(&batch) != PM_OK) { if (err) snprintf(err, err_cap, "pm_begin_concurrent: %s", pm_log()); return -1; }
        PmStatus st = encode_target_forward(eng, batch, eng->buf_toks, chunk, p0, is_last, true);
        if (st == PM_OK && eng->has_dspark) {
            st = encode_dspark_ctx_kv(eng, batch, chunk, p0);
        }
        if (st != PM_OK || pm_wait(batch, NULL) != PM_OK) {
            if (err) snprintf(err, err_cap, "prefill failed at p0=%d: %s", p0, pm_log());
            return -1;
        }
        if (is_last) first_tok = (int32_t)h_out[0];
    }

    double t_gen0 = er_now_sec();
    double prefill_ms = (t_gen0 - t_pf0) * 1000.0;
    int generated = 0;
    bool stopped = false;

    const bool use_penalties = (eng->freq_penalty != 0.0f || eng->pres_penalty != 0.0f || eng->rep_penalty > 1.0f);
    uint16_t *seen_cnt = use_penalties ? (uint16_t *)calloc((size_t)eng->vocab, sizeof(uint16_t)) : NULL;
    if (use_penalties && seen_cnt) {
        first_tok = pick_penalized_argmax((const float *)pm_contents(eng->buf_logits), seen_cnt, eng->vocab,
                                          eng->freq_penalty, eng->pres_penalty, eng->rep_penalty);
        if (first_tok >= 0 && first_tok < eng->vocab) seen_cnt[first_tok]++;
    }

    if (out_ids) out_ids[0] = first_tok;
    generated = 1;
    if (on_token && on_token(first_tok, t_gen0 - t_pf0, on_token_user)) stopped = true;
    if (first_tok == ER_EOS_TOK || first_tok == ER_CTRL100_TOK) stopped = true;

    int start = n_prompt;
    int anchor_tok = first_tok;
    int n_ctx_new = 0;
    int ctx_pos_base = n_prompt;
    int high_water = (eng->kv_high_water > n_prompt) ? eng->kv_high_water : n_prompt;

    int cycles = 0, accepted_drafts = 0, chosen_k_last = eng->spec_k;
    double sum_draft_ms = 0.0, sum_verify_ms = 0.0, last_expected = 1.0;

    const int K_max = (!use_penalties && eng->has_dspark && eng->spec_k > 0) ? eng->spec_k : 0;

    while (!stopped && generated < max_new_tokens && start + (K_max + 1) <= eng->max_seq) {
        double tc0 = er_now_sec();

        bool skip_draft_k0 = (K_max > 0 && eng->dynamic_dl_gate && cycles > 0 && chosen_k_last == 0 && (cycles % 16) != 0);
        if (K_max == 0 || skip_draft_k0) {
            h_toks[0] = (uint32_t)anchor_tok;
            PmBatch batch = NULL;
            if (pm_begin_concurrent(&batch) != PM_OK) { free(seen_cnt); if (err) snprintf(err, err_cap, "pm_begin_concurrent: %s", pm_log()); return -1; }
            if (K_max > 0 && n_ctx_new > 0) {
                if (encode_dspark_ctx_kv(eng, batch, n_ctx_new, ctx_pos_base) != PM_OK) { pm_abort(batch); free(seen_cnt); return -1; }
                n_ctx_new = 0;
            }
            PmStatus st = encode_target_forward(eng, batch, eng->buf_toks, 1, start, true, false);
            if (st == PM_OK && eng->has_dspark) st = encode_dspark_ctx_kv(eng, batch, 1, start);
            if (st != PM_OK || pm_wait(batch, NULL) != PM_OK) {
                free(seen_cnt);
                if (err) snprintf(err, err_cap, "decode step failed: %s", pm_log());
                return -1;
            }
            double tc1 = er_now_sec();
            double step_ms = (tc1 - tc0) * 1000.0;
            eng->ema_step_b1_ms = 0.8 * eng->ema_step_b1_ms + 0.2 * step_ms;
            sum_verify_ms += step_ms;
            cycles++;

            int32_t nxt = (int32_t)h_out[0];
            if (use_penalties && seen_cnt) {
                nxt = pick_penalized_argmax((const float *)pm_contents(eng->buf_logits), seen_cnt, eng->vocab,
                                            eng->freq_penalty, eng->pres_penalty, eng->rep_penalty);
                if (nxt >= 0 && nxt < eng->vocab && seen_cnt[nxt] < 65535) seen_cnt[nxt]++;
            }
            if (out_ids) out_ids[generated] = nxt;
            generated++;
            if (on_token && on_token(nxt, tc1 - tc0, on_token_user)) stopped = true;
            if (nxt == ER_EOS_TOK || nxt == ER_CTRL100_TOK) stopped = true;

            start++;
            ctx_pos_base = start;
            if (start > high_water) high_water = start;
            anchor_tok = nxt;
            continue;
        }

        /* Speculative DSpark draft + ch102 dl_choose gate + B = k_ver + 1 verify! */
        uint32_t *h_din  = (uint32_t *)pm_contents(eng->buf_draft_in);
        uint32_t *h_prev = (uint32_t *)pm_contents(eng->buf_prev_tok);
        h_din[0]  = (uint32_t)anchor_tok;
        for (int m = 1; m < DS_BLOCK_SZ; m++) h_din[m] = ER_MASK_TOK;
        h_prev[0] = (uint32_t)anchor_tok;
        h_toks[0] = (uint32_t)anchor_tok;

        PmBatch dbatch = NULL;
        if (pm_begin_concurrent(&dbatch) != PM_OK) { if (err) snprintf(err, err_cap, "pm_begin_concurrent draft: %s", pm_log()); return -1; }
        if (encode_dspark_draft(eng, dbatch, n_ctx_new, ctx_pos_base, start, K_max) != PM_OK ||
            pm_wait(dbatch, NULL) != PM_OK) {
            if (err) snprintf(err, err_cap, "dspark draft failed: %s", pm_log());
            return -1;
        }
        double tc1 = er_now_sec();
        double d_ms = (tc1 - tc0) * 1000.0;
        sum_draft_ms += d_ms;
        eng->ema_draft_ms = 0.8 * eng->ema_draft_ms + 0.2 * d_ms;

        int k_ver = K_max;
        const float *h_alpha = (const float *)pm_contents(eng->buf_alpha);
        double acc_arr[8], cost_arr[9];
        cost_arr[0] = eng->ema_step_b1_ms;
        double p_miss1 = 1.0 - (double)eng->top_k / (double)eng->num_experts;
        if (p_miss1 < 0.0) p_miss1 = 0.0;
        for (int k = 1; k <= K_max; k++) {
            double a = (double)h_alpha[k - 1];
            if (a < 0.0) a = 0.0; else if (a > 1.0) a = 1.0;
            acc_arr[k - 1] = a;
            double uniq_e = (double)eng->num_experts * (1.0 - pow(p_miss1, (double)(k + 1)));
            double bw_mult = 0.57 + 0.43 * (uniq_e / (double)eng->top_k);
            cost_arr[k] = eng->ema_draft_ms + eng->ema_step_b1_ms * bw_mult;
        }
        coax_t_DlChoice dlc = dl_choose(
            (coax_v_f64){ acc_arr, K_max },
            (coax_v_f64){ cost_arr, K_max + 1 }
        );
        int ch102_opt_k = K_max;
        if (dlc.status == 0) {
            ch102_opt_k   = (int)dlc.k;
            last_expected = dlc.expected;
            if (eng->dynamic_dl_gate) {
                k_ver = (dlc.k >= 0 && dlc.k <= K_max) ? (int)dlc.k : K_max;
            }
        }
        chosen_k_last = ch102_opt_k;

        int B_ver = k_ver + 1;
        PmBatch vbatch = NULL;
        if (pm_begin_concurrent(&vbatch) != PM_OK) { if (err) snprintf(err, err_cap, "pm_begin_concurrent verify: %s", pm_log()); return -1; }
        if (encode_target_forward(eng, vbatch, eng->buf_toks, B_ver, start, true, false) != PM_OK ||
            pm_wait(vbatch, NULL) != PM_OK) {
            if (err) snprintf(err, err_cap, "target verify failed: %s", pm_log());
            return -1;
        }
        double tc2 = er_now_sec();
        double v_ms = (tc2 - tc1) * 1000.0;
        sum_verify_ms += v_ms;
        eng->ema_verify_ms = 0.8 * eng->ema_verify_ms + 0.2 * v_ms;
        if (start + B_ver > high_water) high_water = start + B_ver;

        int acc = 0;
        while (acc < k_ver && h_out[acc] == h_toks[acc + 1]) acc++;
        int emitted = acc + 1;
        cycles++;
        accepted_drafts += acc;

        double dt_tok = (tc2 - tc0) / (double)emitted;
        for (int i = 0; i < acc && generated < max_new_tokens; i++) {
            int32_t tk = (int32_t)h_toks[i + 1];
            if (out_ids) out_ids[generated] = tk;
            generated++;
            if (on_token && on_token(tk, dt_tok, on_token_user)) { stopped = true; break; }
            if (tk == ER_EOS_TOK || tk == ER_CTRL100_TOK) { stopped = true; break; }
        }
        int32_t bonus = (int32_t)h_out[acc];
        if (!stopped && generated < max_new_tokens) {
            if (out_ids) out_ids[generated] = bonus;
            generated++;
            if (on_token && on_token(bonus, dt_tok, on_token_user)) stopped = true;
            if (bonus == ER_EOS_TOK || bonus == ER_CTRL100_TOK) stopped = true;
        }

        ctx_pos_base = start;
        n_ctx_new    = acc + 1;
        start       += acc + 1;
        anchor_tok   = bonus;
    }

    /* Flush trailing verified tokens into DSpark KV cache for 100% Turn-2 prefix reuse! */
    if (eng->has_dspark && n_ctx_new > 0) {
        PmBatch fbatch = NULL;
        if (pm_begin_concurrent(&fbatch) == PM_OK) {
            if (encode_dspark_ctx_kv(eng, fbatch, n_ctx_new, ctx_pos_base) == PM_OK) {
                pm_wait(fbatch, NULL);
            } else {
                pm_abort(fbatch);
            }
        }
    }

    free(seen_cnt);
    memcpy(eng->kv_tokens, prompt_ids, (size_t)n_prompt * sizeof(int32_t));
    int verified_gen = start - n_prompt;
    if (verified_gen > generated) verified_gen = generated;
    if (out_ids && verified_gen > 0) {
        memcpy(eng->kv_tokens + n_prompt, out_ids, (size_t)verified_gen * sizeof(int32_t));
    }
    eng->kv_len        = n_prompt + verified_gen;
    eng->ds_kv_len     = eng->kv_len;
    eng->kv_high_water = high_water;

    double t_end = er_now_sec();
    double dec_s = t_end - t_gen0;
    if (out_n_gen) *out_n_gen = generated;
    if (out_stats) {
        out_stats->n_prompt            = n_prompt;
        out_stats->cached_prefix       = cached;
        out_stats->generated           = generated;
        out_stats->cycles              = cycles;
        out_stats->accepted_drafts     = accepted_drafts;
        out_stats->chosen_k_last       = chosen_k_last;
        out_stats->prefill_ms          = prefill_ms;
        out_stats->decode_ms           = dec_s * 1000.0;
        out_stats->decode_tok_s        = (generated > 1 && dec_s > 0.0) ? ((double)(generated - 1) / dec_s) : 0.0;
        out_stats->avg_draft_ms        = (cycles > 0) ? (sum_draft_ms / (double)cycles) : 0.0;
        out_stats->avg_verify_ms       = (cycles > 0) ? (sum_verify_ms / (double)cycles) : 0.0;
        out_stats->avg_accept          = (cycles > 0) ? ((double)accepted_drafts / (double)cycles) : 0.0;
        out_stats->ch102_expected_toks = last_expected;
    }
    return 0;
}

/* ---- Direct Metal 4 Kernel Test Harnesses for ergo_metal_test.c ---------- */
static int compile_single_kern(const char *metal_path, const char *kname, PmModule *out_m, PmKernel *out_k, char *err, size_t err_cap) {
    PmDeviceInfo info;
    if (pm_open(&info) != PM_OK) { if (err) snprintf(err, err_cap, "pm_open: %s", pm_log()); return -1; }
    size_t len = 0;
    char *src = read_text_file(metal_path, &len);
    if (!src) { if (err) snprintf(err, err_cap, "read %s failed", metal_path); return -1; }
    PmStatus st = pm_compile(src, len, "ergo-kernels.metal", out_m, NULL);
    free(src);
    if (st != PM_OK) { if (err) snprintf(err, err_cap, "pm_compile: %s", pm_log()); return -1; }
    if (pm_kernel(*out_m, kname, out_k) != PM_OK) {
        if (err) snprintf(err, err_cap, "pm_kernel(%s): %s", kname, pm_log());
        pm_unload(*out_m);
        return -1;
    }
    return 0;
}

int ergo_metal_test_matvec(
    const char *kernel_metal_path, uint32_t qtype, int rows, int cols, int nb,
    const uint8_t *w_bytes, size_t w_len, const uint8_t *scales_bytes, size_t scales_len,
    const float *x_in, float *y_out, char *err, size_t err_cap
) {
    PmModule mod = NULL; PmKernel kern = NULL;
    const char *kname = (qtype == ER_QT_Q8_0) ? "er_q8_matvec_nb" : "er_any_matvec_nb";
    if (compile_single_kern(kernel_metal_path, kname, &mod, &kern, err, err_cap) != 0) return -1;

    size_t gcnt = 0;
    const uint32_t *grids = ink_ggml_grid_table(&gcnt);
    PmBuffer bw = NULL, bs = NULL, bg = NULL, bx = NULL, by = NULL;
    size_t s_alloc = (scales_len >= 64) ? scales_len : 64;
    if (pm_alloc(w_len, &bw) != PM_OK || pm_alloc(s_alloc, &bs) != PM_OK ||
        pm_alloc(gcnt * 4, &bg) != PM_OK || pm_alloc((size_t)nb * cols * 4, &bx) != PM_OK ||
        pm_alloc((size_t)nb * rows * 4, &by) != PM_OK) {
        if (err) snprintf(err, err_cap, "pm_alloc failed");
        return -1;
    }
    memcpy(pm_contents(bw), w_bytes, w_len);
    if (scales_bytes && scales_len > 0) memcpy(pm_contents(bs), scales_bytes, scales_len);
    memcpy(pm_contents(bg), grids, gcnt * 4);
    memcpy(pm_contents(bx), x_in, (size_t)nb * cols * 4);
    pm_commit_residency();

    PmBatch batch = NULL;
    pm_begin(&batch);
    PmStatus st;
    if (qtype == ER_QT_Q8_0) {
        PmArg a[9] = {
            pma_i(rows), pma_i(cols), pma_i(0), pma_i(cols), pma_i(nb), pma_i(0),
            pma_v(bw, 0, (int64_t)(w_len / 2)), pma_v(bx, 0, (int64_t)nb * cols), pma_v(by, 0, (int64_t)nb * rows)
        };
        st = pm_launch(batch, kern, (rows + 7) / 8, 128, 128, a, 9);
    } else {
        PmArg a[9] = {
            pma_i(rows), pma_i(cols), pma_i(nb), pma_i(qtype),
            pma_v(bw, 0, (int64_t)(w_len / 2)), pma_v(bs, 0, (int64_t)(s_alloc / 2)), pma_v(bg, 0, (int64_t)gcnt),
            pma_v(bx, 0, (int64_t)nb * cols), pma_v(by, 0, (int64_t)nb * rows)
        };
        st = pm_launch(batch, kern, (rows + 3) / 4, 128, 128, a, 9);
    }
    if (st == PM_OK) st = pm_wait(batch, NULL);
    if (st == PM_OK) memcpy(y_out, pm_contents(by), (size_t)nb * rows * 4);
    else if (err) snprintf(err, err_cap, "matvec kernel failed: %s", pm_log());

    pm_free(bw); pm_free(bs); pm_free(bg); pm_free(bx); pm_free(by);
    pm_kernel_free(kern); pm_unload(mod);
    return (st == PM_OK) ? 0 : -1;
}

int ergo_metal_test_prefill_mm(
    const char *kernel_metal_path, uint32_t qtype, int rows, int cols, int n_tok,
    const uint8_t *w_bytes, size_t w_len, const uint8_t *scales_bytes, size_t scales_len,
    const float *x_in, float *y_out, char *err, size_t err_cap
) {
    PmModule mod = NULL; PmKernel kern = NULL;
    if (compile_single_kern(kernel_metal_path, "er_mm_prefill_any", &mod, &kern, err, err_cap) != 0) return -1;

    size_t gcnt = 0;
    const uint32_t *grids = ink_ggml_grid_table(&gcnt);
    PmBuffer bw = NULL, bs = NULL, bg = NULL, bx = NULL, by = NULL;
    size_t s_alloc = (scales_len >= 64) ? scales_len : 64;
    pm_alloc(w_len, &bw); pm_alloc(s_alloc, &bs); pm_alloc(gcnt * 4, &bg);
    pm_alloc((size_t)n_tok * cols * 4, &bx); pm_alloc((size_t)n_tok * rows * 4, &by);
    memcpy(pm_contents(bw), w_bytes, w_len);
    if (scales_bytes && scales_len > 0) memcpy(pm_contents(bs), scales_bytes, scales_len);
    memcpy(pm_contents(bg), grids, gcnt * 4);
    memcpy(pm_contents(bx), x_in, (size_t)n_tok * cols * 4);
    pm_commit_residency();

    PmBatch batch = NULL;
    pm_begin(&batch);
    int64_t items = (int64_t)((n_tok + 63) / 64) * ((rows + 31) / 32);
    PmArg a[10] = {
        pma_i(rows), pma_i(cols), pma_i(n_tok), pma_i(qtype), pma_i(0),
        pma_v(bw, 0, (int64_t)(w_len / 2)), pma_v(bs, 0, (int64_t)(s_alloc / 2)), pma_v(bg, 0, (int64_t)gcnt),
        pma_v(bx, 0, (int64_t)n_tok * cols), pma_v(by, 0, (int64_t)n_tok * rows)
    };
    PmStatus st = pm_launch(batch, kern, items, 128, 128, a, 10);
    if (st == PM_OK) st = pm_wait(batch, NULL);
    if (st == PM_OK) memcpy(y_out, pm_contents(by), (size_t)n_tok * rows * 4);
    else if (err) snprintf(err, err_cap, "prefill_mm kernel failed: %s", pm_log());

    pm_free(bw); pm_free(bs); pm_free(bg); pm_free(bx); pm_free(by);
    pm_kernel_free(kern); pm_unload(mod);
    return (st == PM_OK) ? 0 : -1;
}

int ergo_metal_test_fp8_kv_attn(
    const char *kernel_metal_path, int seq_len, int q_heads, int kv_heads,
    const float *qkv_seq, const float *q_norm, const float *k_norm,
    float *attn_out, char *err, size_t err_cap
) {
    PmDeviceInfo info;
    if (pm_open(&info) != PM_OK) return -1;
    size_t len = 0;
    char *src = read_text_file(kernel_metal_path, &len);
    if (!src) return -1;
    PmModule mod = NULL;
    if (pm_compile(src, len, "ergo-kernels.metal", &mod, NULL) != PM_OK) { free(src); return -1; }
    free(src);
    PmKernel k_prep = NULL, k_attn = NULL;
    pm_kernel(mod, "er_qkv_prep_store", &k_prep);
    pm_kernel(mod, "er_attn_gqa",       &k_attn);

    int qkv_rows = (q_heads + 2 * kv_heads) * 128;
    int hidden   = q_heads * 128;
    PmBuffer bqkv=NULL, bqn=NULL, bkn=NULL, binv=NULL, bq=NULL, bdum=NULL, bkf=NULL, bvf=NULL, bks=NULL, bvs=NULL, bout=NULL;
    pm_alloc((size_t)seq_len * qkv_rows * 4, &bqkv);
    pm_alloc(128 * 4, &bqn); pm_alloc(128 * 4, &bkn); pm_alloc(64 * 4, &binv);
    pm_alloc((size_t)seq_len * hidden * 4, &bq); pm_alloc(128, &bdum);
    pm_alloc((size_t)seq_len * kv_heads * 128, &bkf); pm_alloc((size_t)seq_len * kv_heads * 128, &bvf);
    pm_alloc((size_t)seq_len * kv_heads * 4,   &bks); pm_alloc((size_t)seq_len * kv_heads * 4,   &bvs);
    pm_alloc((size_t)seq_len * hidden * 4, &bout);

    memcpy(pm_contents(bqkv), qkv_seq, (size_t)seq_len * qkv_rows * 4);
    memcpy(pm_contents(bqn),  q_norm,  128 * 4);
    memcpy(pm_contents(bkn),  k_norm,  128 * 4);
    float *inv_f = (float *)pm_contents(binv);
    for (int i = 0; i < 64; i++) inv_f[i] = (float)(1.0 / pow(ER_ROPE_THETA_D, (2.0 * (double)i) / 128.0));
    pm_commit_residency();

    PmBatch batch = NULL;
    pm_begin(&batch);
    int64_t gcnt = (int64_t)seq_len * kv_heads * 32;
    int64_t scnt = (int64_t)seq_len * kv_heads;
    PmArg ap[18] = {
        pma_i(seq_len), pma_i(0), pma_i(1), pma_i(q_heads), pma_i(kv_heads), pma_i(64), pma_f(ER_RMS_EPS_F),
        pma_v(bqkv, 0, (int64_t)seq_len * qkv_rows), pma_v(bqn, 0, 128), pma_v(bkn, 0, 128), pma_v(binv, 0, 64),
        pma_v(bq, 0, (int64_t)seq_len * hidden),
        pma_v(bdum, 0, 16), pma_v(bdum, 0, 16),
        pma_v(bkf, 0, gcnt), pma_v(bvf, 0, gcnt), pma_v(bks, 0, scnt), pma_v(bvs, 0, scnt)
    };
    PmArg aa[15] = {
        pma_i(seq_len), pma_i(0), pma_i(1), pma_i(q_heads), pma_i(kv_heads), pma_i(512), pma_i(64),
        pma_v(bq, 0, (int64_t)seq_len * hidden),
        pma_v(bdum, 0, 16), pma_v(bdum, 0, 16),
        pma_v(bkf, 0, gcnt), pma_v(bvf, 0, gcnt), pma_v(bks, 0, scnt), pma_v(bvs, 0, scnt),
        pma_v(bout, 0, (int64_t)seq_len * hidden)
    };
    PmStatus st = pm_launch(batch, k_prep, (int64_t)seq_len * (q_heads + 2 * kv_heads), 32, 128, ap, 18);
    if (st == PM_OK) st = pm_launch(batch, k_attn, (int64_t)seq_len * q_heads, 128, 128, aa, 15);
    if (st == PM_OK) st = pm_wait(batch, NULL);
    if (st == PM_OK) memcpy(attn_out, pm_contents(bout), (size_t)seq_len * hidden * 4);
    else if (err) snprintf(err, err_cap, "fp8_kv_attn failed: %s", pm_log());

    pm_free(bqkv); pm_free(bqn); pm_free(bkn); pm_free(binv); pm_free(bq); pm_free(bdum);
    pm_free(bkf); pm_free(bvf); pm_free(bks); pm_free(bvs); pm_free(bout);
    pm_kernel_free(k_prep); pm_kernel_free(k_attn); pm_unload(mod);
    return (st == PM_OK) ? 0 : -1;
}

#endif /* !ERGO_METAL_SERVE_ONLY */


#ifdef ERGO_METAL_SERVE_ONLY

#include "ergo-quant-recipe-gen.h"
#include "ergo-serve.h"

struct SseCbCtx {
    ErgoStreamState   *sse;
    ErgoTokenizer     *tok;
    bool               cli_print;
    bool               emitted_role;
};

static bool on_tok_cb(int32_t tid, double step_sec, void *user) {
    SseCbCtx *c = (SseCbCtx *)user;
    if (c->cli_print) {
        if (c->tok && tid >= 0 && (size_t)tid < c->tok->id_to_dec.size()) {
            const std::string &piece = c->tok->decode_piece(tid);
            fwrite(piece.data(), 1, piece.size(), stdout);
            fflush(stdout);
        } else {
            printf("TOKEN %d %.4f\n", tid, step_sec);
            fflush(stdout);
        }
    }
    if (c->sse) {
        if (!c->emitted_role) {
            c->sse->emit_initial_role();
            c->emitted_role = true;
        }
        if (c->sse->on_token(tid, *c->tok)) return true;
    }
    return false;
}

static void parse_csv_ids(const char *s, std::vector<int32_t> &out) {
    out.clear();
    const char *p = s;
    while (*p) {
        while (*p == ' ' || *p == ',' || *p == '\t' || *p == '\n') p++;
        if (!*p) break;
        char *nx = NULL;
        long v = strtol(p, &nx, 10);
        if (nx == p) break;
        out.push_back((int32_t)v);
        p = nx;
    }
}

static int run_metal_http_server(ErgoMetalEngine *eng, ErgoTokenizer &tok, const char *host, int port) {
    signal(SIGPIPE, SIG_IGN);
    int srv = socket(AF_INET, SOCK_STREAM, 0);
    if (srv < 0) { perror("socket"); return 1; }
    int opt = 1;
    setsockopt(srv, SOL_SOCKET, SO_REUSEADDR, &opt, sizeof(opt));

    struct sockaddr_in addr;
    memset(&addr, 0, sizeof(addr));
    addr.sin_family = AF_INET;
    addr.sin_port   = htons((uint16_t)port);
    if (inet_pton(AF_INET, host, &addr.sin_addr) <= 0) {
        fprintf(stderr, "[ergo-metal] invalid --host: %s\n", host);
        close(srv);
        return 1;
    }
    if (bind(srv, (struct sockaddr *)&addr, sizeof(addr)) < 0) { perror("bind"); close(srv); return 1; }
    if (listen(srv, 16) < 0) { perror("listen"); close(srv); return 1; }

    char model_id[64];
    snprintf(model_id, sizeof(model_id), "ergo-e%d-maya-s", ergo_metal_num_experts(eng));
    fprintf(stderr, "[ergo-metal] HTTP SSE server ready on http://%s:%d (model=%s, dspark=%d, max_ctx=%d)\n",
            host, port, model_id, ergo_metal_has_dspark(eng) ? 1 : 0, ergo_metal_max_seq(eng));
    fflush(stderr);

    unsigned long req_seq = 0;
    for (;;) {
        int cfd = accept(srv, NULL, NULL);
        if (cfd < 0) {
            if (errno == EINTR) continue;
            perror("accept");
            break;
        }
        int nodelay = 1;
        setsockopt(cfd, IPPROTO_TCP, TCP_NODELAY, &nodelay, sizeof(nodelay));

        HttpRequest hreq;
        if (!http_read_request(cfd, hreq)) { close(cfd); continue; }

        if (hreq.method == "OPTIONS") {
            static const char cors[] =
                "HTTP/1.1 204 No Content\r\n"
                "Access-Control-Allow-Origin: *\r\n"
                "Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n"
                "Access-Control-Allow-Headers: Content-Type, Authorization, X-OpenAgents-Client\r\n"
                "Connection: close\r\n\r\n";
            http_send_all(cfd, cors, sizeof(cors) - 1);
            close(cfd);
            continue;
        }

        if (hreq.method == "GET" && hreq.path == "/health") {
            char j[512];
            snprintf(j, sizeof(j),
                "{\"ok\":true,\"model\":\"%s\",\"backend\":\"psionic-metal4-qpack\","
                "\"layers\":%d,\"experts\":%d,\"dspark\":%s,\"max_ctx\":%d,"
                "\"weights_bytes\":%llu,\"kv_bytes\":%llu}",
                model_id, ergo_metal_num_layers(eng), ergo_metal_num_experts(eng),
                ergo_metal_has_dspark(eng) ? "true" : "false", ergo_metal_max_seq(eng),
                (unsigned long long)ergo_metal_weights_bytes(eng),
                (unsigned long long)ergo_metal_kv_bytes(eng));
            http_send_json(cfd, 200, "OK", j);
            close(cfd);
            continue;
        }

        if (hreq.method == "GET" && hreq.path == "/v1/models") {
            char j[512];
            snprintf(j, sizeof(j),
                "{\"object\":\"list\",\"data\":[{\"id\":\"%s\",\"object\":\"model\","
                "\"created\":%ld,\"owned_by\":\"psionic\",\"max_context_length\":%d}]}",
                model_id, (long)time(NULL), ergo_metal_max_seq(eng));
            http_send_json(cfd, 200, "OK", j);
            close(cfd);
            continue;
        }

        if (hreq.method == "POST" && hreq.path == "/v1/chat/completions") {
            EjParser jp{hreq.body.data(), hreq.body.size(), 0};
            EjVal root;
            if (!jp.parse_value(root) || root.type != EJ_OBJ) {
                http_send_json(cfd, 400, "Bad Request", "{\"error\":{\"message\":\"Invalid JSON body\"}}");
                close(cfd);
                continue;
            }
            const EjVal *msgs = root.get("messages");
            if (!msgs || msgs->type != EJ_ARR) {
                http_send_json(cfd, 400, "Bad Request", "{\"error\":{\"message\":\"Missing messages array\"}}");
                close(cfd);
                continue;
            }

            bool is_stream = false;
            if (const EjVal *sv = root.get("stream")) is_stream = (sv->type == EJ_BOOL && sv->bval);
            int req_max = 512;
            if (const EjVal *mv = root.get("max_completion_tokens")) {
                if (mv->type == EJ_NUM && mv->nval >= 1.0) req_max = (int)mv->nval;
            } else if (const EjVal *mv2 = root.get("max_tokens")) {
                if (mv2->type == EJ_NUM && mv2->nval >= 1.0) req_max = (int)mv2->nval;
            }
            bool enable_thinking = true;
            if (const EjVal *et = root.get("enable_thinking")) {
                if (et->type == EJ_BOOL) enable_thinking = et->bval;
            }
            float freq_pen = 0.0f, pres_pen = 0.0f, rep_pen = 1.0f;
            if (const EjVal *fp = root.get("frequency_penalty")) {
                if (fp->type == EJ_NUM) freq_pen = (float)fp->nval;
            }
            if (const EjVal *pp = root.get("presence_penalty")) {
                if (pp->type == EJ_NUM) pres_pen = (float)pp->nval;
            }
            if (const EjVal *rp = root.get("repetition_penalty")) {
                if (rp->type == EJ_NUM) rep_pen = (float)rp->nval;
            }
            ergo_metal_set_penalties(eng, freq_pen, pres_pen, rep_pen);
            std::vector<std::string> stops;
            if (const EjVal *stv = root.get("stop")) {
                if (stv->type == EJ_STR && !stv->sval.empty()) stops.push_back(stv->sval);
                else if (stv->type == EJ_ARR) {
                    for (const auto &s : stv->arr) if (s.type == EJ_STR && !s.sval.empty()) stops.push_back(s.sval);
                }
            }

            std::string prompt_str = ergo_format_chat(msgs, root.get("tools"), enable_thinking);
            std::vector<int> raw_ids;
            tok.encode(prompt_str, raw_ids, false);
            std::vector<int32_t> prompt_ids(raw_ids.begin(), raw_ids.end());

            int n_prompt = (int)prompt_ids.size();
            int max_seq  = ergo_metal_max_seq(eng);
            if (n_prompt <= 0 || n_prompt + 16 > max_seq) {
                http_send_json(cfd, 400, "Bad Request", "{\"error\":{\"message\":\"Prompt exceeds context window\"}}");
                close(cfd);
                continue;
            }
            if (n_prompt + req_max + 10 > max_seq) req_max = max_seq - n_prompt - 10;

            char rid[64];
            snprintf(rid, sizeof(rid), "chatcmpl-ergo-metal-%lu", ++req_seq);
            long created = (long)time(NULL);
            ErgoStreamState sse;
            sse.init(cfd, is_stream, rid, created, model_id, enable_thinking, stops);
            if (is_stream) http_begin_sse(cfd);

            std::vector<int32_t> out_ids((size_t)req_max);
            int n_gen = 0;
            ErgoGenStats stats;
            SseCbCtx cb_ctx = { &sse, &tok, false, false };
            char err[256] = {0};

            if (ergo_metal_generate(eng, prompt_ids.data(), n_prompt, req_max, out_ids.data(), &n_gen, &stats, on_tok_cb, &cb_ctx, err, sizeof(err)) != 0) {
                fprintf(stderr, "[ergo-metal] req#%lu error: %s\n", req_seq, err);
                close(cfd);
                continue;
            }

            const char *fin_reason = "length";
            if (!sse.all_tools.empty()) fin_reason = "tool_calls";
            else if (n_gen < req_max || (n_gen > 0 && (out_ids[n_gen - 1] == 1 || out_ids[n_gen - 1] == 248))) fin_reason = "stop";

            sse.finish(fin_reason, stats.n_prompt, stats.cached_prefix,
                       stats.prefill_ms, stats.decode_ms, stats.decode_tok_s, stats.avg_accept);
            fprintf(stderr,
                    "[ergo-metal] req#%lu prompt=%d (cached=%d, ttft=%.1f ms) gen=%d tok (%.2f tok/s, avg_acc=%.2f)\n",
                    req_seq, stats.n_prompt, stats.cached_prefix, stats.prefill_ms,
                    stats.generated, stats.decode_tok_s, stats.avg_accept);
            close(cfd);
            continue;
        }

        http_send_json(cfd, 404, "Not Found", "{\"error\":{\"message\":\"Not found\"}}");
        close(cfd);
    }
    close(srv);
    return 0;
}

int main(int argc, char **argv) {
    ErgoMetalConfig cfg;
    ergo_metal_default_config(&cfg);
    cfg.kernel_metal_path = "ergo-kernels.metal";

    const char *tokens_str  = NULL;
    const char *prompt_text = NULL;
    const char *tok_path    = NULL;
    const char *serve_host  = "127.0.0.1";
    int serve_port          = 8092;
    bool serve_mode         = false;
    bool parity_bench       = false;
    int max_new             = 100;

    for (int i = 1; i < argc; i++) {
        if (strcmp(argv[i], "--model-dir") == 0 && i + 1 < argc) cfg.model_dir = argv[++i];
        else if (strcmp(argv[i], "--dspark") == 0 && i + 1 < argc) cfg.dspark_path = argv[++i];
        else if (strcmp(argv[i], "--kernels") == 0 && i + 1 < argc) cfg.kernel_metal_path = argv[++i];
        else if (strcmp(argv[i], "--tokenizer") == 0 && i + 1 < argc) tok_path = argv[++i];
        else if (strcmp(argv[i], "--tokens") == 0 && i + 1 < argc) tokens_str = argv[++i];
        else if (strcmp(argv[i], "--prompt") == 0 && i + 1 < argc) prompt_text = argv[++i];
        else if (strcmp(argv[i], "--max-new") == 0 && i + 1 < argc) max_new = atoi(argv[++i]);
        else if (strcmp(argv[i], "--max-seq") == 0 && i + 1 < argc) cfg.max_seq = atoi(argv[++i]);
        else if (strcmp(argv[i], "--spec-k") == 0 && i + 1 < argc) cfg.spec_k = atoi(argv[++i]);
        else if (strcmp(argv[i], "--dl-gate") == 0) cfg.dynamic_dl_gate = true;
        else if (strcmp(argv[i], "--prefill-chunk") == 0 && i + 1 < argc) cfg.prefill_chunk = atoi(argv[++i]);
        else if (strcmp(argv[i], "--serve") == 0) serve_mode = true;
        else if (strcmp(argv[i], "--host") == 0 && i + 1 < argc) serve_host = argv[++i];
        else if (strcmp(argv[i], "--port") == 0 && i + 1 < argc) serve_port = atoi(argv[++i]);
        else if (strcmp(argv[i], "--parity-bench") == 0) parity_bench = true;
        else if (strcmp(argv[i], "--bound-kl") == 0 && i + 1 < argc) cfg.bound_kl = atof(argv[++i]);
        else if (strcmp(argv[i], "--bound-agree") == 0 && i + 1 < argc) cfg.bound_agreement = atof(argv[++i]);
        else { fprintf(stderr, "unknown arg: %s\n", argv[i]); return 2; }
    }

    if (!cfg.model_dir) {
        fprintf(stderr, "usage: psionic-ergo-metal --model-dir DIR [--kernels ergo-kernels.metal] [--spec-k 7] [--dl-gate] [--parity-bench | --serve --host 127.0.0.1 --port 8092 | --prompt TEXT]\n");
        return 2;
    }

    char auto_tok[512];
    if (!tok_path) {
        snprintf(auto_tok, sizeof(auto_tok), "%s/tokenizer.json", cfg.model_dir);
        if (access(auto_tok, R_OK) == 0) tok_path = auto_tok;
    }

    ErgoTokenizer tok;
    bool has_tok = false;
    if (tok_path) {
        if (!tok.load(tok_path)) {
            fprintf(stderr, "[ergo-metal] failed to load tokenizer %s\n", tok_path);
            return 1;
        }
        has_tok = true;
    }

    char err[512] = {0};
    ErgoMetalEngine *eng = NULL;
    if (ergo_metal_open(&cfg, &eng, err, sizeof(err)) != 0) {
        fprintf(stderr, "[ergo-metal] open error: %s\n", err);
        return 1;
    }

    if (serve_mode) {
        if (!has_tok) {
            fprintf(stderr, "[ergo-metal] --serve requires tokenizer.json\n");
            ergo_metal_close(eng);
            return 1;
        }
        int rc = run_metal_http_server(eng, tok, serve_host, serve_port);
        ergo_metal_close(eng);
        return rc;
    }

    std::vector<int32_t> prompt_ids;
    if (tokens_str) {
        parse_csv_ids(tokens_str, prompt_ids);
    } else if (prompt_text && has_tok) {
        EjVal msgs, m0;
        msgs.type = EJ_ARR;
        m0.type = EJ_OBJ;
        EjVal r, c;
        r.type = EJ_STR; r.sval = "user";
        c.type = EJ_STR; c.sval = prompt_text;
        m0.obj.push_back({"role", r});
        m0.obj.push_back({"content", c});
        msgs.arr.push_back(m0);
        std::string formatted = ergo_format_chat(&msgs, nullptr, true);
        std::vector<int> rids;
        tok.encode(formatted, rids, false);
        prompt_ids.assign(rids.begin(), rids.end());
    } else {
        /* Deterministic OpenAgents coding prompt fallback */
        static const int32_t def_ids[] = { 4536, 7, 3630, 711, 246214, 251336, 248, 108, 2196, 7, 7995, 508, 580, 251346, 251346, 248, 108, 70701, 7, 8 };
        prompt_ids.assign(def_ids, def_ids + sizeof(def_ids) / sizeof(def_ids[0]));
    }

    if (parity_bench) {
        int k_target = (cfg.spec_k > 0) ? cfg.spec_k : 7;
        std::vector<int32_t> out_k0((size_t)max_new), out_k7((size_t)max_new);
        int n0 = 0, n7 = 0;
        ErgoGenStats st0, st7, st_turn2;

        ergo_metal_reset_kv(eng);
        ergo_metal_set_spec(eng, 0, false);
        if (ergo_metal_generate(eng, prompt_ids.data(), (int)prompt_ids.size(), max_new, out_k0.data(), &n0, &st0, NULL, NULL, err, sizeof(err)) != 0) {
            fprintf(stderr, "[parity-bench] spec_k=0 failed: %s\n", err);
            ergo_metal_close(eng);
            return 1;
        }

        ergo_metal_reset_kv(eng);
        ergo_metal_set_spec(eng, k_target, cfg.dynamic_dl_gate);
        if (ergo_metal_generate(eng, prompt_ids.data(), (int)prompt_ids.size(), max_new, out_k7.data(), &n7, &st7, NULL, NULL, err, sizeof(err)) != 0) {
            fprintf(stderr, "[parity-bench] spec_k=%d failed: %s\n", k_target, err);
            ergo_metal_close(eng);
            return 1;
        }

        int n_cmp = (n0 < n7) ? n0 : n7;
        int matched = 0;
        for (int i = 0; i < n_cmp; i++) {
            if (out_k0[i] == out_k7[i]) matched++;
            else break;
        }

        /* Turn-2 cached prefix TTFT benchmark (reuse prompt + generated prefix!) */
        std::vector<int32_t> turn2 = prompt_ids;
        for (int i = 0; i < n7; i++) turn2.push_back(out_k7[i]);
        turn2.push_back(248); turn2.push_back(108); turn2.push_back(2196); turn2.push_back(7);
        turn2.push_back(7995); turn2.push_back(248); turn2.push_back(108); turn2.push_back(70701); turn2.push_back(7);
        std::vector<int32_t> out_t2(8);
        int nt2 = 0;
        ergo_metal_generate(eng, turn2.data(), (int)turn2.size(), 4, out_t2.data(), &nt2, &st_turn2, NULL, NULL, err, sizeof(err));

        /* Evaluate #authority Coax olmicro_spec_speedup_gate */
        double target_ms = (st0.decode_tok_s > 0.0) ? (1000.0 / st0.decode_tok_s) : 250.0;
        double draft_per_tok_ms = (k_target > 0 && st7.avg_draft_ms > 0.0) ? (st7.avg_draft_ms / (double)k_target) : 5.0;
        double alpha_emp = (k_target > 0) ? (st7.avg_accept / (double)k_target) : 0.0;
        if (alpha_emp >= 0.999) alpha_emp = 0.999;
        if (alpha_emp < 0.0) alpha_emp = 0.0;
        coax_t_OlmicroSpecVerdict sv = olmicro_spec_speedup_gate(
            (int64_t)k_target, draft_per_tok_ms, st7.avg_verify_ms, target_ms, alpha_emp
        );
        double wall_speedup = (st0.decode_tok_s > 0.0) ? (st7.decode_tok_s / st0.decode_tok_s) : 0.0;

        printf("{\n");
        printf("  \"parity_matched\": %d,\n", matched);
        printf("  \"parity_total\": %d,\n", n_cmp);
        printf("  \"cold_ttft_ms\": %.2f,\n", st7.prefill_ms);
        printf("  \"turn2_prompt_tokens\": %d,\n", st_turn2.n_prompt);
        printf("  \"turn2_cached_tokens\": %d,\n", st_turn2.cached_prefix);
        printf("  \"turn2_ttft_ms\": %.2f,\n", st_turn2.prefill_ms);
        printf("  \"b1_decode_tok_s\": %.3f,\n", st0.decode_tok_s);
        printf("  \"dspark_decode_tok_s\": %.3f,\n", st7.decode_tok_s);
        printf("  \"wall_speedup\": %.3f,\n", wall_speedup);
        printf("  \"avg_accept_k%d\": %.3f,\n", k_target, st7.avg_accept);
        printf("  \"avg_draft_ms\": %.2f,\n", st7.avg_draft_ms);
        printf("  \"avg_verify_ms\": %.2f,\n", st7.avg_verify_ms);
        printf("  \"olmicro_gate_status\": %d,\n", (int)sv.status);
        printf("  \"olmicro_modeled_speedup\": %.3f,\n", sv.speedup);
        printf("  \"ch102_optimal_k\": %d,\n", st7.chosen_k_last);
        printf("  \"ch102_expected_toks\": %.3f\n", st7.ch102_expected_toks);
        printf("}\n");

        ergo_metal_close(eng);
        return (matched == n_cmp && n_cmp == max_new) ? 0 : 1;
    }

    std::vector<int32_t> out_ids((size_t)max_new);
    int n_gen = 0;
    ErgoGenStats stats;
    SseCbCtx cb_ctx = { nullptr, has_tok ? &tok : nullptr, true, false };
    if (ergo_metal_generate(eng, prompt_ids.data(), (int)prompt_ids.size(), max_new, out_ids.data(), &n_gen, &stats, on_tok_cb, &cb_ctx, err, sizeof(err)) != 0) {
        fprintf(stderr, "\n[ergo-metal] generation failed: %s\n", err);
        ergo_metal_close(eng);
        return 1;
    }
    if (has_tok) printf("\n");
    fprintf(stderr,
            "[ergo-metal] prompt=%d (cached=%d, ttft=%.1f ms) | gen=%d tok (%.2f s, %.2f tok/s | cycles=%d, avg_accept=%.2f, draft=%.1f ms, verify=%.1f ms)\n",
            stats.n_prompt, stats.cached_prefix, stats.prefill_ms,
            stats.generated, stats.decode_ms / 1000.0, stats.decode_tok_s,
            stats.cycles, stats.avg_accept, stats.avg_draft_ms, stats.avg_verify_ms);

    ergo_metal_close(eng);
    return 0;
}

#endif /* ERGO_METAL_SERVE_ONLY */
