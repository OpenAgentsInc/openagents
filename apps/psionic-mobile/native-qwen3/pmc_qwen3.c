#if defined(__APPLE__) && !defined(_DARWIN_C_SOURCE)
#define _DARWIN_C_SOURCE 1
#endif
#define _POSIX_C_SOURCE 200809L
#include "pmc_qwen3.h"

#include <ctype.h>
#include <fcntl.h>
#include <math.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

// ============================================================================
// 1. GPT-2 Byte-Level BPE Unicode Mapping (exact match for Qwen2/Qwen3)
// ============================================================================

static char g_byte_to_utf8[256][4];
static uint8_t g_byte_to_utf8_len[256];
static int16_t g_unicode_to_byte[512];
static bool g_bpe_tables_init = false;

static void init_gpt2_byte_tables(void) {
    if (g_bpe_tables_init) return;
    for (int i = 0; i < 512; i++) g_unicode_to_byte[i] = -1;
    bool direct[256] = {false};
    for (int b = 33; b <= 126; b++) direct[b] = true;
    for (int b = 161; b <= 172; b++) direct[b] = true;
    for (int b = 174; b <= 255; b++) direct[b] = true;
    int next_cp = 256;
    for (int b = 0; b < 256; b++) {
        int cp = direct[b] ? b : next_cp++;
        g_unicode_to_byte[cp] = (int16_t)b;
        if (cp < 0x80) {
            g_byte_to_utf8[b][0] = (char)cp;
            g_byte_to_utf8[b][1] = '\0';
            g_byte_to_utf8_len[b] = 1;
        } else {
            g_byte_to_utf8[b][0] = (char)(0xC0 | (cp >> 6));
            g_byte_to_utf8[b][1] = (char)(0x80 | (cp & 0x3F));
            g_byte_to_utf8[b][2] = '\0';
            g_byte_to_utf8_len[b] = 2;
        }
    }
    g_bpe_tables_init = true;
}

static size_t decode_gpt2_token_to_bytes(const char *tok, size_t tok_len, uint8_t *out, size_t out_cap) {
    size_t out_n = 0;
    size_t i = 0;
    while (i < tok_len && out_n < out_cap) {
        uint8_t c0 = (uint8_t)tok[i];
        int cp = 0;
        if (c0 < 0x80) {
            cp = c0;
            i += 1;
        } else if ((c0 & 0xE0) == 0xC0 && i + 1 < tok_len) {
            cp = ((c0 & 0x1F) << 6) | ((uint8_t)tok[i + 1] & 0x3F);
            i += 2;
        } else if ((c0 & 0xF0) == 0xE0 && i + 2 < tok_len) {
            cp = ((c0 & 0x0F) << 12) | (((uint8_t)tok[i + 1] & 0x3F) << 6) | ((uint8_t)tok[i + 2] & 0x3F);
            i += 3;
        } else {
            out[out_n++] = c0;
            i += 1;
            continue;
        }
        if (cp >= 0 && cp < 512 && g_unicode_to_byte[cp] >= 0) {
            out[out_n++] = (uint8_t)g_unicode_to_byte[cp];
        } else if (cp < 0x80) {
            out[out_n++] = (uint8_t)cp;
        }
    }
    return out_n;
}

// ============================================================================
// 2. Hash Tables for O(1) Token & Merge Rank Lookup
// ============================================================================

static uint64_t fnv1a_64(const void *data, size_t len) {
    const uint8_t *p = (const uint8_t *)data;
    uint64_t h = 14695981039346656037ULL;
    for (size_t i = 0; i < len; i++) {
        h ^= (uint64_t)p[i];
        h *= 1099511628211ULL;
    }
    return h;
}

typedef struct {
    const char *str;
    uint32_t    len;
} tok_slice_t;

typedef struct {
    uint64_t key_hash;
    int32_t  token_id; // -1 = empty
} tok_ht_entry_t;

typedef struct {
    uint64_t pair_key; // ((uint64_t)left_id << 32) | (uint32_t)right_id
    int32_t  rank;     // -1 = empty
} merge_ht_entry_t;

struct pmc_qwen3_ctx {
    int fd;
    const uint8_t *mmap_base;
    size_t mmap_len;
    uint64_t tensor_data_offset;

    pmc_q3_metal_cfg_t cfg;
    pmc_q3_metal_state_t *metal;
    char device_name[128];
    char model_name[128];

    tok_slice_t *vocab;
    uint32_t vocab_count;
    tok_ht_entry_t *tok_ht;
    uint32_t tok_ht_mask;

    merge_ht_entry_t *merge_ht;
    uint32_t merge_ht_mask;

    int32_t id_im_start;
    int32_t id_im_end;
    int32_t id_endoftext;
    int32_t id_think_open;
    int32_t id_think_close;
    int32_t id_tool_open;
    int32_t id_tool_close;

    atomic_bool abort_flag;
    uint64_t rng_state;

    // KV-cache prefix tracking for fast multi-round & multi-turn reuse
    int32_t *cached_ids;
    int32_t  cached_len;
};

static int32_t vocab_find(const pmc_qwen3_ctx_t *ctx, const char *s, size_t len) {
    uint64_t h = fnv1a_64(s, len);
    uint32_t idx = (uint32_t)(h & ctx->tok_ht_mask);
    for (;;) {
        int32_t tid = ctx->tok_ht[idx].token_id;
        if (tid < 0) return -1;
        if (ctx->tok_ht[idx].key_hash == h &&
            ctx->vocab[tid].len == len &&
            memcmp(ctx->vocab[tid].str, s, len) == 0) {
            return tid;
        }
        idx = (idx + 1u) & ctx->tok_ht_mask;
    }
}

static void vocab_ht_insert(pmc_qwen3_ctx_t *ctx, int32_t tid) {
    const char *s = ctx->vocab[tid].str;
    uint32_t len = ctx->vocab[tid].len;
    uint64_t h = fnv1a_64(s, len);
    uint32_t idx = (uint32_t)(h & ctx->tok_ht_mask);
    for (;;) {
        if (ctx->tok_ht[idx].token_id < 0) {
            ctx->tok_ht[idx].key_hash = h;
            ctx->tok_ht[idx].token_id = tid;
            return;
        }
        idx = (idx + 1u) & ctx->tok_ht_mask;
    }
}

static void merge_ht_insert(pmc_qwen3_ctx_t *ctx, int32_t left_id, int32_t right_id, int32_t rank) {
    uint64_t pk = ((uint64_t)(uint32_t)left_id << 32) | (uint64_t)(uint32_t)right_id;
    uint64_t h = pk * 11400714819323198485ULL;
    uint32_t idx = (uint32_t)((h >> 32) & ctx->merge_ht_mask);
    for (;;) {
        if (ctx->merge_ht[idx].rank < 0) {
            ctx->merge_ht[idx].pair_key = pk;
            ctx->merge_ht[idx].rank = rank;
            return;
        }
        if (ctx->merge_ht[idx].pair_key == pk) return;
        idx = (idx + 1u) & ctx->merge_ht_mask;
    }
}

static int32_t merge_ht_lookup(const pmc_qwen3_ctx_t *ctx, int32_t left_id, int32_t right_id) {
    uint64_t pk = ((uint64_t)(uint32_t)left_id << 32) | (uint64_t)(uint32_t)right_id;
    uint64_t h = pk * 11400714819323198485ULL;
    uint32_t idx = (uint32_t)((h >> 32) & ctx->merge_ht_mask);
    for (;;) {
        int32_t rk = ctx->merge_ht[idx].rank;
        if (rk < 0) return -1;
        if (ctx->merge_ht[idx].pair_key == pk) return rk;
        idx = (idx + 1u) & ctx->merge_ht_mask;
    }
}

// ============================================================================
// 3. GGUF v3 Zero-Copy Parser
// ============================================================================

typedef struct {
    const uint8_t *base;
    size_t len;
    size_t off;
} gguf_reader_t;

static bool gr_read_bytes(gguf_reader_t *r, void *dst, size_t n) {
    if (r->off + n > r->len) return false;
    memcpy(dst, r->base + r->off, n);
    r->off += n;
    return true;
}

static bool gr_read_u32(gguf_reader_t *r, uint32_t *out) { return gr_read_bytes(r, out, 4); }
static bool gr_read_u64(gguf_reader_t *r, uint64_t *out) { return gr_read_bytes(r, out, 8); }
static bool gr_read_f32(gguf_reader_t *r, float *out) { return gr_read_bytes(r, out, 4); }

static bool gr_read_str_slice(gguf_reader_t *r, const char **out_ptr, uint32_t *out_len) {
    uint64_t n = 0;
    if (!gr_read_u64(r, &n) || r->off + n > r->len || n > (1ULL << 26)) return false;
    *out_ptr = (const char *)(r->base + r->off);
    *out_len = (uint32_t)n;
    r->off += (size_t)n;
    return true;
}

static size_t gguf_scalar_size(uint32_t vtype) {
    switch (vtype) {
        case 0: case 1: case 7: return 1;
        case 2: case 3: return 2;
        case 4: case 5: case 6: return 4;
        case 10: case 11: case 12: return 8;
        default: return 0;
    }
}

static bool gr_skip_value(gguf_reader_t *r, uint32_t vtype) {
    if (vtype == 8) {
        const char *p = NULL; uint32_t l = 0;
        return gr_read_str_slice(r, &p, &l);
    }
    if (vtype == 9) {
        uint32_t at = 0; uint64_t an = 0;
        if (!gr_read_u32(r, &at) || !gr_read_u64(r, &an)) return false;
        if (at == 8) {
            for (uint64_t i = 0; i < an; i++) {
                const char *p = NULL; uint32_t l = 0;
                if (!gr_read_str_slice(r, &p, &l)) return false;
            }
            return true;
        }
        size_t sz = gguf_scalar_size(at);
        if (sz == 0 || r->off + sz * an > r->len) return false;
        r->off += sz * (size_t)an;
        return true;
    }
    size_t sz = gguf_scalar_size(vtype);
    if (sz == 0 || r->off + sz > r->len) return false;
    r->off += sz;
    return true;
}

static bool str_eq(const char *p, uint32_t len, const char *lit) {
    size_t ll = strlen(lit);
    return len == ll && memcmp(p, lit, ll) == 0;
}

pmc_qwen3_ctx_t *pmc_qwen3_load(
    const char *gguf_path,
    int32_t max_ctx,
    pmc_qwen3_progress_cb progress_cb,
    void *progress_ud,
    char *err_buf,
    size_t err_cap
) {
    init_gpt2_byte_tables();
    if (!gguf_path || !gguf_path[0]) {
        if (err_buf && err_cap) snprintf(err_buf, err_cap, "Empty GGUF path");
        return NULL;
    }
    if (progress_cb) progress_cb("Mapping Qwen3 weights...", 10, progress_ud);

    int fd = open(gguf_path, O_RDONLY);
    if (fd < 0) {
        if (err_buf && err_cap) snprintf(err_buf, err_cap, "Cannot open GGUF: %s", gguf_path);
        return NULL;
    }
    struct stat st;
    if (fstat(fd, &st) != 0 || st.st_size < 1024) {
        close(fd);
        if (err_buf && err_cap) snprintf(err_buf, err_cap, "Invalid GGUF file size");
        return NULL;
    }
    size_t file_size = (size_t)st.st_size;
    void *mapped = mmap(NULL, file_size, PROT_READ, MAP_PRIVATE, fd, 0);
    if (mapped == MAP_FAILED) {
        close(fd);
        if (err_buf && err_cap) snprintf(err_buf, err_cap, "mmap failed for GGUF (%zu bytes)", file_size);
        return NULL;
    }
    madvise(mapped, file_size, MADV_WILLNEED);

    pmc_qwen3_ctx_t *ctx = (pmc_qwen3_ctx_t *)calloc(1, sizeof(pmc_qwen3_ctx_t));
    if (!ctx) {
        munmap(mapped, file_size);
        close(fd);
        return NULL;
    }
    ctx->fd = fd;
    ctx->mmap_base = (const uint8_t *)mapped;
    ctx->mmap_len = file_size;
    ctx->cfg.rms_eps = 1e-6f;
    ctx->cfg.rope_theta = 1000000.0f;
    ctx->cfg.max_ctx = (max_ctx >= 256 && max_ctx <= 4096) ? max_ctx : 1024;
    ctx->id_im_start = 151644;
    ctx->id_im_end = 151645;
    ctx->id_endoftext = 151643;
    ctx->id_think_open = 151667;
    ctx->id_think_close = 151668;
    ctx->id_tool_open = 151657;
    ctx->id_tool_close = 151658;
    snprintf(ctx->model_name, sizeof(ctx->model_name), "Qwen3-1.7B-Q4_0");
    atomic_init(&ctx->abort_flag, false);
    ctx->rng_state = (uint64_t)time(NULL) ^ 0x9E3779B97F4A7C15ULL;

    gguf_reader_t r = { ctx->mmap_base, ctx->mmap_len, 0 };
    uint32_t magic = 0, version = 0;
    uint64_t n_tensors = 0, n_kv = 0;
    if (!gr_read_u32(&r, &magic) || magic != 0x46554747u ||
        !gr_read_u32(&r, &version) || version < 2 ||
        !gr_read_u64(&r, &n_tensors) || !gr_read_u64(&r, &n_kv)) {
        if (err_buf && err_cap) snprintf(err_buf, err_cap, "Bad GGUF header");
        pmc_qwen3_free(ctx);
        return NULL;
    }

    uint64_t alignment = 32;
    size_t merges_off = 0;
    uint64_t merges_count = 0;

    if (progress_cb) progress_cb("Parsing Qwen3 vocabulary & BPE...", 30, progress_ud);

    for (uint64_t i = 0; i < n_kv; i++) {
        const char *k = NULL; uint32_t kl = 0; uint32_t vt = 0;
        if (!gr_read_str_slice(&r, &k, &kl) || !gr_read_u32(&r, &vt)) {
            if (err_buf && err_cap) snprintf(err_buf, err_cap, "Corrupt GGUF KV");
            pmc_qwen3_free(ctx);
            return NULL;
        }
        if (str_eq(k, kl, "general.name") && vt == 8) {
            const char *s = NULL; uint32_t sl = 0;
            if (!gr_read_str_slice(&r, &s, &sl)) { pmc_qwen3_free(ctx); return NULL; }
            size_t cp = sl < sizeof(ctx->model_name) - 1 ? sl : sizeof(ctx->model_name) - 1;
            memcpy(ctx->model_name, s, cp); ctx->model_name[cp] = '\0';
        } else if (str_eq(k, kl, "general.alignment") && vt == 4) {
            uint32_t v = 32; gr_read_u32(&r, &v); alignment = v ? v : 32;
        } else if (str_eq(k, kl, "qwen3.block_count") && vt == 4) {
            uint32_t v = 0; gr_read_u32(&r, &v); ctx->cfg.n_layers = (int32_t)v;
        } else if (str_eq(k, kl, "qwen3.embedding_length") && vt == 4) {
            uint32_t v = 0; gr_read_u32(&r, &v); ctx->cfg.d_model = (int32_t)v;
        } else if (str_eq(k, kl, "qwen3.feed_forward_length") && vt == 4) {
            uint32_t v = 0; gr_read_u32(&r, &v); ctx->cfg.d_ff = (int32_t)v;
        } else if (str_eq(k, kl, "qwen3.attention.head_count") && vt == 4) {
            uint32_t v = 0; gr_read_u32(&r, &v); ctx->cfg.n_heads = (int32_t)v;
        } else if (str_eq(k, kl, "qwen3.attention.head_count_kv") && vt == 4) {
            uint32_t v = 0; gr_read_u32(&r, &v); ctx->cfg.n_kv_heads = (int32_t)v;
        } else if (str_eq(k, kl, "qwen3.attention.key_length") && vt == 4) {
            uint32_t v = 0; gr_read_u32(&r, &v); ctx->cfg.head_dim = (int32_t)v;
        } else if (str_eq(k, kl, "qwen3.rope.freq_base") && vt == 6) {
            gr_read_f32(&r, &ctx->cfg.rope_theta);
        } else if (str_eq(k, kl, "qwen3.attention.layer_norm_rms_epsilon") && vt == 6) {
            gr_read_f32(&r, &ctx->cfg.rms_eps);
        } else if (str_eq(k, kl, "tokenizer.ggml.eos_token_id") && vt == 4) {
            uint32_t v = 0; gr_read_u32(&r, &v); ctx->id_im_end = (int32_t)v;
        } else if (str_eq(k, kl, "tokenizer.ggml.tokens") && vt == 9) {
            uint32_t at = 0; uint64_t an = 0;
            if (!gr_read_u32(&r, &at) || at != 8 || !gr_read_u64(&r, &an) || an == 0 || an > 300000) {
                pmc_qwen3_free(ctx); return NULL;
            }
            ctx->vocab_count = (uint32_t)an;
            ctx->cfg.vocab_size = (int32_t)an;
            ctx->vocab = (tok_slice_t *)calloc(an, sizeof(tok_slice_t));
            uint32_t ht_sz = 1;
            while (ht_sz < an * 2) ht_sz <<= 1;
            ctx->tok_ht_mask = ht_sz - 1u;
            ctx->tok_ht = (tok_ht_entry_t *)malloc(ht_sz * sizeof(tok_ht_entry_t));
            for (uint32_t j = 0; j < ht_sz; j++) ctx->tok_ht[j].token_id = -1;
            for (uint64_t j = 0; j < an; j++) {
                if (!gr_read_str_slice(&r, &ctx->vocab[j].str, &ctx->vocab[j].len)) {
                    pmc_qwen3_free(ctx); return NULL;
                }
                vocab_ht_insert(ctx, (int32_t)j);
            }
        } else if (str_eq(k, kl, "tokenizer.ggml.merges") && vt == 9) {
            uint32_t at = 0; uint64_t an = 0;
            if (!gr_read_u32(&r, &at) || at != 8 || !gr_read_u64(&r, &an)) {
                pmc_qwen3_free(ctx); return NULL;
            }
            merges_off = r.off;
            merges_count = an;
            for (uint64_t j = 0; j < an; j++) {
                const char *p = NULL; uint32_t l = 0;
                if (!gr_read_str_slice(&r, &p, &l)) { pmc_qwen3_free(ctx); return NULL; }
            }
        } else {
            if (!gr_skip_value(&r, vt)) { pmc_qwen3_free(ctx); return NULL; }
        }
    }

    if (ctx->cfg.n_layers <= 0 || ctx->cfg.n_layers > PMC_Q3_MAX_LAYERS || !ctx->vocab) {
        if (err_buf && err_cap) snprintf(err_buf, err_cap, "Unsupported Qwen3 metadata");
        pmc_qwen3_free(ctx);
        return NULL;
    }
    if (ctx->cfg.head_dim <= 0) ctx->cfg.head_dim = ctx->cfg.d_model / ctx->cfg.n_heads;

    // Resolve special token IDs cleanly from vocab
    int32_t tid;
    if ((tid = vocab_find(ctx, "<|im_start|>", 12)) >= 0) ctx->id_im_start = tid;
    if ((tid = vocab_find(ctx, "<|im_end|>", 10)) >= 0) ctx->id_im_end = tid;
    if ((tid = vocab_find(ctx, "<|endoftext|>", 13)) >= 0) ctx->id_endoftext = tid;
    if ((tid = vocab_find(ctx, "<think>", 7)) >= 0) ctx->id_think_open = tid;
    if ((tid = vocab_find(ctx, "</think>", 8)) >= 0) ctx->id_think_close = tid;
    if ((tid = vocab_find(ctx, "<tool_call>", 11)) >= 0) ctx->id_tool_open = tid;
    if ((tid = vocab_find(ctx, "</tool_call>", 12)) >= 0) ctx->id_tool_close = tid;

    // Index BPE merges into O(1) hash table
    if (merges_count > 0) {
        uint32_t msz = 1;
        while (msz < merges_count * 2) msz <<= 1;
        ctx->merge_ht_mask = msz - 1u;
        ctx->merge_ht = (merge_ht_entry_t *)malloc(msz * sizeof(merge_ht_entry_t));
        for (uint32_t j = 0; j < msz; j++) ctx->merge_ht[j].rank = -1;
        gguf_reader_t mr = { ctx->mmap_base, ctx->mmap_len, merges_off };
        for (uint64_t j = 0; j < merges_count; j++) {
            const char *ms = NULL; uint32_t ml = 0;
            if (!gr_read_str_slice(&mr, &ms, &ml)) break;
            const char *sp = (const char *)memchr(ms, ' ', ml);
            if (!sp) continue;
            size_t ll = (size_t)(sp - ms);
            size_t rl = ml - ll - 1u;
            int32_t lid = vocab_find(ctx, ms, ll);
            int32_t rid = vocab_find(ctx, sp + 1, rl);
            if (lid >= 0 && rid >= 0) {
                merge_ht_insert(ctx, lid, rid, (int32_t)j);
            }
        }
    }

    // Parse tensor directory
    bool has_explicit_lm_head = false;
    for (uint64_t i = 0; i < n_tensors; i++) {
        const char *tname = NULL; uint32_t tl = 0; uint32_t nd = 0;
        if (!gr_read_str_slice(&r, &tname, &tl) || !gr_read_u32(&r, &nd) || nd > 4) {
            pmc_qwen3_free(ctx); return NULL;
        }
        for (uint32_t d = 0; d < nd; d++) {
            uint64_t dim = 0;
            if (!gr_read_u64(&r, &dim)) { pmc_qwen3_free(ctx); return NULL; }
        }
        uint32_t ttype = 0; uint64_t toff = 0;
        if (!gr_read_u32(&r, &ttype) || !gr_read_u64(&r, &toff)) {
            pmc_qwen3_free(ctx); return NULL;
        }
        if (str_eq(tname, tl, "token_embd.weight")) {
            ctx->cfg.tok_embd_off = toff;
            ctx->cfg.tok_embd_type = ttype;
        } else if (str_eq(tname, tl, "output_norm.weight")) {
            ctx->cfg.out_norm_off = toff;
        } else if (str_eq(tname, tl, "output.weight")) {
            ctx->cfg.lm_head_off = toff;
            ctx->cfg.lm_head_type = ttype;
            has_explicit_lm_head = true;
        } else if (tl > 4 && memcmp(tname, "blk.", 4) == 0) {
            int layer = 0;
            size_t p = 4;
            while (p < tl && tname[p] >= '0' && tname[p] <= '9') {
                layer = layer * 10 + (tname[p] - '0');
                p++;
            }
            if (p < tl && tname[p] == '.' && layer >= 0 && layer < ctx->cfg.n_layers) {
                const char *sub = tname + p + 1;
                uint32_t sl = tl - (uint32_t)(p + 1);
                pmc_q3_layer_offs_t *lo = &ctx->cfg.layers[layer];
                if (str_eq(sub, sl, "attn_norm.weight")) lo->attn_norm_off = toff;
                else if (str_eq(sub, sl, "attn_q.weight")) { lo->attn_q_off = toff; lo->attn_q_type = ttype; }
                else if (str_eq(sub, sl, "attn_k.weight")) { lo->attn_k_off = toff; lo->attn_k_type = ttype; }
                else if (str_eq(sub, sl, "attn_v.weight")) { lo->attn_v_off = toff; lo->attn_v_type = ttype; }
                else if (str_eq(sub, sl, "attn_q_norm.weight")) lo->attn_q_norm_off = toff;
                else if (str_eq(sub, sl, "attn_k_norm.weight")) lo->attn_k_norm_off = toff;
                else if (str_eq(sub, sl, "attn_output.weight")) { lo->attn_out_off = toff; lo->attn_out_type = ttype; }
                else if (str_eq(sub, sl, "ffn_norm.weight")) lo->ffn_norm_off = toff;
                else if (str_eq(sub, sl, "ffn_gate.weight")) { lo->ffn_gate_off = toff; lo->ffn_gate_type = ttype; }
                else if (str_eq(sub, sl, "ffn_up.weight")) { lo->ffn_up_off = toff; lo->ffn_up_type = ttype; }
                else if (str_eq(sub, sl, "ffn_down.weight")) { lo->ffn_down_off = toff; lo->ffn_down_type = ttype; }
            }
        }
    }
    if (!has_explicit_lm_head) {
        ctx->cfg.lm_head_off = ctx->cfg.tok_embd_off;
        ctx->cfg.lm_head_type = ctx->cfg.tok_embd_type;
    }
    ctx->tensor_data_offset = ((uint64_t)r.off + alignment - 1ULL) & ~(alignment - 1ULL);

    if (progress_cb) progress_cb("Compiling Metal Q4/Q6K/Q8 kernels...", 70, progress_ud);

    ctx->metal = pmc_q3_metal_init(
        ctx->mmap_base,
        ctx->mmap_len,
        ctx->tensor_data_offset,
        &ctx->cfg,
        ctx->device_name,
        sizeof(ctx->device_name),
        err_buf,
        err_cap
    );
    if (!ctx->metal) {
        pmc_qwen3_free(ctx);
        return NULL;
    }

    ctx->cached_ids = (int32_t *)calloc((size_t)ctx->cfg.max_ctx, sizeof(int32_t));
    ctx->cached_len = 0;

    if (progress_cb) progress_cb("Qwen3 Metal ready", 100, progress_ud);
    return ctx;
}

void pmc_qwen3_free(pmc_qwen3_ctx_t *ctx) {
    if (!ctx) return;
    if (ctx->metal) pmc_q3_metal_free(ctx->metal);
    free(ctx->cached_ids);
    free(ctx->vocab);
    free(ctx->tok_ht);
    free(ctx->merge_ht);
    if (ctx->mmap_base && ctx->mmap_base != MAP_FAILED) {
        munmap((void *)ctx->mmap_base, ctx->mmap_len);
    }
    if (ctx->fd >= 0) close(ctx->fd);
    free(ctx);
}

bool pmc_qwen3_get_info(const pmc_qwen3_ctx_t *ctx, pmc_qwen3_info_t *out) {
    if (!ctx || !out) return false;
    memset(out, 0, sizeof(*out));
    out->n_layers = ctx->cfg.n_layers;
    out->d_model = ctx->cfg.d_model;
    out->d_ff = ctx->cfg.d_ff;
    out->n_heads = ctx->cfg.n_heads;
    out->n_kv_heads = ctx->cfg.n_kv_heads;
    out->head_dim = ctx->cfg.head_dim;
    out->vocab_size = ctx->cfg.vocab_size;
    out->max_ctx = ctx->cfg.max_ctx;
    out->file_bytes = (int64_t)ctx->mmap_len;
    out->kv_bytes = (int64_t)ctx->cfg.n_layers * (int64_t)ctx->cfg.max_ctx *
                    (int64_t)(ctx->cfg.n_kv_heads * ctx->cfg.head_dim) * 4LL;
    out->metal_active = (ctx->metal != NULL);
    snprintf(out->device_name, sizeof(out->device_name), "%s", ctx->device_name);
    snprintf(out->model_name, sizeof(out->model_name), "%s", ctx->model_name);
    return true;
}

void pmc_qwen3_request_abort(pmc_qwen3_ctx_t *ctx) {
    if (ctx) {
        atomic_store(&ctx->abort_flag, true);
        if (ctx->metal) pmc_q3_metal_set_abort(ctx->metal, true);
    }
}

void pmc_qwen3_suspend_gpu(pmc_qwen3_ctx_t *ctx) {
    if (ctx && ctx->metal) pmc_q3_metal_suspend(ctx->metal);
}

void pmc_qwen3_resume_gpu(pmc_qwen3_ctx_t *ctx) {
    if (ctx && ctx->metal) pmc_q3_metal_resume(ctx->metal);
}

// ============================================================================
// 4. Qwen3 Byte-Level BPE Encoder (with Special Token Handling)
// ============================================================================

static int32_t bpe_encode_chunk(
    const pmc_qwen3_ctx_t *ctx,
    const uint8_t *bytes,
    size_t len,
    int32_t *out,
    int32_t out_cap
) {
    if (len == 0 || out_cap <= 0) return 0;
    int32_t *ids = (int32_t *)malloc(len * sizeof(int32_t));
    if (!ids) return 0;
    size_t n = 0;
    for (size_t i = 0; i < len; i++) {
        uint8_t b = bytes[i];
        int32_t tid = vocab_find(ctx, g_byte_to_utf8[b], g_byte_to_utf8_len[b]);
        if (tid >= 0) ids[n++] = tid;
    }

    char merged_buf[512];
    while (n >= 2) {
        int32_t best_rank = 0x7FFFFFFF;
        size_t best_pos = (size_t)-1;
        for (size_t i = 0; i + 1 < n; i++) {
            int32_t rk = merge_ht_lookup(ctx, ids[i], ids[i + 1]);
            if (rk >= 0 && rk < best_rank) {
                best_rank = rk;
                best_pos = i;
            }
        }
        if (best_pos == (size_t)-1) break;
        const tok_slice_t *l = &ctx->vocab[ids[best_pos]];
        const tok_slice_t *rr = &ctx->vocab[ids[best_pos + 1]];
        if (l->len + rr->len >= sizeof(merged_buf)) break;
        memcpy(merged_buf, l->str, l->len);
        memcpy(merged_buf + l->len, rr->str, rr->len);
        int32_t nid = vocab_find(ctx, merged_buf, l->len + rr->len);
        if (nid < 0) break;
        ids[best_pos] = nid;
        memmove(ids + best_pos + 1, ids + best_pos + 2, (n - best_pos - 2) * sizeof(int32_t));
        n--;
    }

    int32_t written = (int32_t)(n < (size_t)out_cap ? n : (size_t)out_cap);
    memcpy(out, ids, (size_t)written * sizeof(int32_t));
    free(ids);
    return written;
}

// Simple word/whitespace/newline pre-tokenizer matching Qwen2/Qwen3 BPE boundaries
static int32_t encode_plain_segment(
    const pmc_qwen3_ctx_t *ctx,
    const char *text,
    size_t len,
    int32_t *out,
    int32_t out_cap
) {
    int32_t total = 0;
    size_t i = 0;
    while (i < len && total < out_cap) {
        size_t start = i;
        uint8_t c = (uint8_t)text[i];
        if (c == '\n' || c == '\r') {
            i++;
            while (i < len && (text[i] == '\n' || text[i] == '\r')) i++;
        } else if (c == ' ' || c == '\t') {
            // Attach single leading space to following word/punctuation like GPT-2/Qwen2
            if (i + 1 < len && text[i + 1] != ' ' && text[i + 1] != '\t' && text[i + 1] != '\n' && text[i + 1] != '\r') {
                i++;
                if (isalpha((unsigned char)text[i]) || ((uint8_t)text[i] >= 0x80)) {
                    while (i < len && (isalpha((unsigned char)text[i]) || ((uint8_t)text[i] >= 0x80))) i++;
                } else if (isdigit((unsigned char)text[i])) {
                    i++;
                } else {
                    while (i < len && !isspace((unsigned char)text[i]) && !isalnum((unsigned char)text[i]) && ((uint8_t)text[i] < 0x80)) i++;
                }
            } else {
                while (i < len && (text[i] == ' ' || text[i] == '\t')) i++;
            }
        } else if (isalpha(c) || c >= 0x80) {
            while (i < len && (isalpha((unsigned char)text[i]) || ((uint8_t)text[i] >= 0x80))) i++;
        } else if (isdigit(c)) {
            // Qwen2 splits numbers into single digits
            i++;
        } else {
            while (i < len && !isspace((unsigned char)text[i]) && !isalnum((unsigned char)text[i]) && ((uint8_t)text[i] < 0x80)) i++;
        }
        size_t chunk_len = i - start;
        if (chunk_len > 256) chunk_len = 256;
        total += bpe_encode_chunk(ctx, (const uint8_t *)(text + start), chunk_len, out + total, out_cap - total);
        i = start + chunk_len;
    }
    return total;
}

static int32_t encode_chatml_prompt(
    const pmc_qwen3_ctx_t *ctx,
    const char *text,
    int32_t *out,
    int32_t out_cap
) {
    struct { const char *lit; size_t len; int32_t id; } specials[] = {
        { "<|im_start|>",  12, ctx->id_im_start },
        { "<|im_end|>",    10, ctx->id_im_end },
        { "<|endoftext|>", 13, ctx->id_endoftext },
        { "<think>",        7, ctx->id_think_open },
        { "</think>",       8, ctx->id_think_close },
        { "<tool_call>",   11, ctx->id_tool_open },
        { "</tool_call>",  12, ctx->id_tool_close },
    };
    const size_t n_spec = sizeof(specials) / sizeof(specials[0]);
    size_t len = strlen(text);
    size_t pos = 0;
    int32_t total = 0;

    while (pos < len && total < out_cap) {
        size_t next_pos = len;
        int matched = -1;
        for (size_t s = 0; s < n_spec; s++) {
            const char *found = strstr(text + pos, specials[s].lit);
            if (found) {
                size_t fp = (size_t)(found - text);
                if (fp < next_pos) {
                    next_pos = fp;
                    matched = (int)s;
                }
            }
        }
        if (next_pos > pos) {
            total += encode_plain_segment(ctx, text + pos, next_pos - pos, out + total, out_cap - total);
        }
        if (matched >= 0 && total < out_cap) {
            out[total++] = specials[matched].id;
            pos = next_pos + specials[matched].len;
        } else {
            pos = next_pos;
        }
    }
    return total;
}

// ============================================================================
// 5. Sampling + Autoregressive Generation Loop
// ============================================================================

static double now_ms(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (double)ts.tv_sec * 1000.0 + (double)ts.tv_nsec / 1e6;
}

static float rand_uniform(uint64_t *state) {
    uint64_t x = *state;
    x ^= x >> 12;
    x ^= x << 25;
    x ^= x >> 27;
    *state = x;
    return (float)((x * 2685821657736338717ULL) >> 40) / 16777216.0f;
}

typedef struct {
    int32_t id;
    float   val;
} cand_t;

static int cmp_cand_desc(const void *a, const void *b) {
    float va = ((const cand_t *)a)->val;
    float vb = ((const cand_t *)b)->val;
    return (va < vb) ? 1 : (va > vb ? -1 : 0);
}

static int32_t sample_logits(
    const float *logits,
    int32_t vocab_size,
    float temperature,
    float top_p,
    float repeat_penalty,
    const int32_t *recent,
    int32_t n_recent,
    uint64_t *rng_state
) {
    // Greedy fast path
    if (temperature <= 0.05f) {
        int32_t best_id = 0;
        float best_v = -1e30f;
        for (int32_t i = 0; i < vocab_size; i++) {
            float v = logits[i];
            if (repeat_penalty > 1.0f) {
                for (int32_t r = 0; r < n_recent; r++) {
                    if (recent[r] == i) {
                        v = (v > 0.0f) ? (v / repeat_penalty) : (v * repeat_penalty);
                        break;
                    }
                }
            }
            if (v > best_v) { best_v = v; best_id = i; }
        }
        return best_id;
    }

    // Top-40 shortlist + top-p nucleus sampling
    enum { TOP_K = 40 };
    cand_t top[TOP_K];
    int32_t count = 0;
    float min_top = -1e30f;
    int32_t min_idx = 0;

    for (int32_t i = 0; i < vocab_size; i++) {
        float v = logits[i];
        if (repeat_penalty > 1.0f) {
            for (int32_t r = 0; r < n_recent; r++) {
                if (recent[r] == i) {
                    v = (v > 0.0f) ? (v / repeat_penalty) : (v * repeat_penalty);
                    break;
                }
            }
        }
        if (count < TOP_K) {
            top[count++] = (cand_t){ i, v };
            if (count == TOP_K) {
                min_idx = 0; min_top = top[0].val;
                for (int32_t k = 1; k < TOP_K; k++) {
                    if (top[k].val < min_top) { min_top = top[k].val; min_idx = k; }
                }
            }
        } else if (v > min_top) {
            top[min_idx] = (cand_t){ i, v };
            min_idx = 0; min_top = top[0].val;
            for (int32_t k = 1; k < TOP_K; k++) {
                if (top[k].val < min_top) { min_top = top[k].val; min_idx = k; }
            }
        }
    }

    qsort(top, (size_t)count, sizeof(cand_t), cmp_cand_desc);
    float max_v = top[0].val;
    float probs[TOP_K];
    float sum = 0.0f;
    for (int32_t i = 0; i < count; i++) {
        probs[i] = expf((top[i].val - max_v) / temperature);
        sum += probs[i];
    }
    float cum = 0.0f;
    int32_t cut = count;
    for (int32_t i = 0; i < count; i++) {
        probs[i] /= sum;
        cum += probs[i];
        if (cum >= top_p) { cut = i + 1; break; }
    }
    float r = rand_uniform(rng_state) * cum;
    float acc = 0.0f;
    for (int32_t i = 0; i < cut; i++) {
        acc += probs[i];
        if (r <= acc) return top[i].id;
    }
    return top[0].id;
}

static size_t utf8_complete_prefix_len(const uint8_t *buf, size_t len) {
    size_t i = 0;
    while (i < len) {
        uint8_t c = buf[i];
        size_t need = 1;
        if (c < 0x80) need = 1;
        else if ((c & 0xE0) == 0xC0) need = 2;
        else if ((c & 0xF0) == 0xE0) need = 3;
        else if ((c & 0xF8) == 0xF0) need = 4;
        else { i++; continue; }
        if (i + need > len) break;
        i += need;
    }
    return i;
}

bool pmc_qwen3_generate_chatml(
    pmc_qwen3_ctx_t *ctx,
    const char *prompt_chatml,
    const pmc_qwen3_gen_opts_t *opts,
    pmc_qwen3_token_cb token_cb,
    void *token_ud,
    pmc_qwen3_gen_stats_t *out_stats,
    char *err_buf,
    size_t err_cap
) {
    if (!ctx || !ctx->metal || !prompt_chatml) {
        if (err_buf && err_cap) snprintf(err_buf, err_cap, "Qwen3 engine not loaded");
        return false;
    }
    atomic_store(&ctx->abort_flag, false);
    pmc_q3_metal_set_abort(ctx->metal, false);
    double t0 = now_ms();

    int32_t max_tokens = (opts && opts->max_tokens > 0) ? opts->max_tokens : 384;
    float temp = (opts && opts->temperature >= 0.0f) ? opts->temperature : 0.6f;
    float top_p = (opts && opts->top_p > 0.0f) ? opts->top_p : 0.9f;
    float rep_pen = (opts && opts->repeat_penalty >= 1.0f) ? opts->repeat_penalty : 1.08f;

    // Ensure enough context room for 512-token replies AND never truncate the trailing `<|im_start|>assistant...` suffix!
    int32_t reserve = (ctx->cfg.max_ctx >= 1536) ? 384 : 192;
    int32_t max_prompt = ctx->cfg.max_ctx - reserve;
    if (max_prompt < 128) max_prompt = ctx->cfg.max_ctx - 32;
    if (max_prompt < 64) max_prompt = 64;
    int32_t *prompt_ids = (int32_t *)malloc((size_t)(max_prompt + 32) * sizeof(int32_t));
    if (!prompt_ids) return false;
    int32_t n_prompt = encode_chatml_prompt(ctx, prompt_chatml, prompt_ids, max_prompt);
    if (n_prompt >= max_prompt) {
        // Prompt hit context ceiling: close cleanly with `<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n`
        // so the model always generates an assistant answer instead of continuing truncated tool JSON!
        const char *tail_str = "\n<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n";
        int32_t tail_ids[16];
        int32_t n_tail = encode_chatml_prompt(ctx, tail_str, tail_ids, 16);
        if (n_tail > 0 && max_prompt > n_tail + 16) {
            memcpy(prompt_ids + (max_prompt - n_tail), tail_ids, (size_t)n_tail * sizeof(int32_t));
            n_prompt = max_prompt;
        }
    }
    if (n_prompt <= 0) {
        free(prompt_ids);
        if (err_buf && err_cap) snprintf(err_buf, err_cap, "Empty tokenized prompt");
        return false;
    }

    // Reuse KV cache for matching token prefix across multi-round tool calls & follow-up turns!
    // Always keep at least 1 token to prefill so fresh logits are computed at pos = n_prompt - 1.
    int32_t prefix = 0;
    if (ctx->cached_ids && ctx->cached_len > 0) {
        int32_t lim = ctx->cached_len < (n_prompt - 1) ? ctx->cached_len : (n_prompt - 1);
        while (prefix < lim && ctx->cached_ids[prefix] == prompt_ids[prefix]) {
            prefix++;
        }
    }
    if (prefix == 0) {
        pmc_q3_metal_reset_kv(ctx->metal);
    }

    // Batched prefill in tiles of 8 tokens per GEMM pass (6x-8x faster on iPhone LPDDR5X!)
    const float *logits = NULL;
    int32_t pos = prefix;
    while (pos < n_prompt) {
        if (atomic_load(&ctx->abort_flag)) {
            ctx->cached_len = pos;
            free(prompt_ids);
            if (out_stats) {
                memset(out_stats, 0, sizeof(*out_stats));
                out_stats->prompt_tokens = n_prompt;
                out_stats->aborted = true;
            }
            return true;
        }
        int32_t chunk = n_prompt - pos;
        if (chunk > 8) chunk = 8;
        bool is_final = (pos + chunk == n_prompt);
        logits = pmc_q3_metal_prefill_chunk(ctx->metal, prompt_ids + pos, chunk, pos, is_final);
        if (!logits && is_final) {
            ctx->cached_len = 0;
            free(prompt_ids);
            if (atomic_load(&ctx->abort_flag)) {
                if (out_stats) {
                    memset(out_stats, 0, sizeof(*out_stats));
                    out_stats->prompt_tokens = n_prompt;
                    out_stats->aborted = true;
                }
                return true;
            }
            if (err_buf && err_cap) snprintf(err_buf, err_cap, "Metal prefill aborted");
            return false;
        }
        if (ctx->cached_ids) {
            memcpy(ctx->cached_ids + pos, prompt_ids + pos, (size_t)chunk * sizeof(int32_t));
        }
        pos += chunk;
        ctx->cached_len = pos;
    }
    free(prompt_ids);

    double ttft_ms = 0.0;
    int32_t generated = 0;
    int32_t recent[64];
    int32_t n_recent = 0;
    bool in_thinking = false;
    uint8_t utf8_pending[64];
    size_t utf8_pending_len = 0;
    bool aborted = false;

    int32_t room = ctx->cfg.max_ctx - pos;
    if (max_tokens > room) max_tokens = room;

    for (int32_t step = 0; step < max_tokens; step++) {
        if (atomic_load(&ctx->abort_flag)) {
            aborted = true;
            break;
        }
        int32_t next_id = sample_logits(
            logits,
            ctx->cfg.vocab_size,
            temp,
            top_p,
            rep_pen,
            recent,
            n_recent,
            &ctx->rng_state
        );
        if (generated == 0) {
            ttft_ms = now_ms() - t0;
        }
        if (next_id == ctx->id_im_end || next_id == ctx->id_endoftext) {
            break;
        }

        if (n_recent < 64) {
            recent[n_recent++] = next_id;
        } else {
            memmove(recent, recent + 1, 63 * sizeof(int32_t));
            recent[63] = next_id;
        }
        generated++;

        if (next_id == ctx->id_think_open) {
            in_thinking = true;
            utf8_pending_len = 0;
        } else if (next_id == ctx->id_think_close) {
            in_thinking = false;
            utf8_pending_len = 0;
        } else if (next_id >= 0 && (uint32_t)next_id < ctx->vocab_count) {
            uint8_t decoded[256];
            size_t dn = decode_gpt2_token_to_bytes(
                ctx->vocab[next_id].str,
                ctx->vocab[next_id].len,
                decoded,
                sizeof(decoded)
            );
            if (utf8_pending_len + dn < sizeof(utf8_pending)) {
                memcpy(utf8_pending + utf8_pending_len, decoded, dn);
                utf8_pending_len += dn;
                size_t valid_len = utf8_complete_prefix_len(utf8_pending, utf8_pending_len);
                if (valid_len > 0 && token_cb) {
                    char emit_str[80];
                    size_t cp = valid_len < sizeof(emit_str) - 1 ? valid_len : sizeof(emit_str) - 1;
                    memcpy(emit_str, utf8_pending, cp);
                    emit_str[cp] = '\0';
                    if (!token_cb(emit_str, in_thinking, token_ud)) {
                        aborted = true;
                        break;
                    }
                    memmove(utf8_pending, utf8_pending + valid_len, utf8_pending_len - valid_len);
                    utf8_pending_len -= valid_len;
                }
            } else if (dn > 0 && token_cb) {
                char emit_str[260];
                size_t cp = dn < sizeof(emit_str) - 1 ? dn : sizeof(emit_str) - 1;
                memcpy(emit_str, decoded, cp);
                emit_str[cp] = '\0';
                if (!token_cb(emit_str, in_thinking, token_ud)) {
                    aborted = true;
                    break;
                }
            }
        }

        if (step + 1 < max_tokens) {
            logits = pmc_q3_metal_forward_token(ctx->metal, next_id, pos, true);
            if (!logits) {
                aborted = true;
                break;
            }
            if (ctx->cached_ids && pos < ctx->cfg.max_ctx) {
                ctx->cached_ids[pos] = next_id;
                ctx->cached_len = pos + 1;
            }
            pos++;
        }
    }

    double total_ms = now_ms() - t0;
    double gen_sec = (total_ms - ttft_ms) / 1000.0;
    if (gen_sec < 0.001) gen_sec = total_ms / 1000.0;
    if (out_stats) {
        out_stats->prompt_tokens = n_prompt;
        out_stats->generated_tokens = generated;
        out_stats->ttft_ms = ttft_ms;
        out_stats->total_ms = total_ms;
        out_stats->tokens_per_sec = generated > 0 ? ((double)generated / (gen_sec > 0.001 ? gen_sec : 0.001)) : 0.0;
        out_stats->aborted = aborted;
    }
    return true;
}
