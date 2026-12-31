/* Firm reason: 5 (zero-Python C11 SIMD DQ8V0001 model loader, zealot-bpe-32k codec,
   transposed mmap weight cache, AVX-VNNI/AVX2/NEON block-64 Q8 GEMV/GEMM, and KV-cached
   24-layer MatFormer {1408, 2816} causal transformer forward pass for psionic-dragoon-serve). */
#ifndef PSIONIC_DRAGOON_MODEL_H
#define PSIONIC_DRAGOON_MODEL_H

#include "dragoon-coax.h"

#include <ctype.h>
#include <errno.h>
#include <fcntl.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <unistd.h>

#if defined(__x86_64__) || defined(_M_X64)
#include <immintrin.h>
#endif
#if defined(__ARM_NEON) || defined(__ARM_NEON__)
#include <arm_neon.h>
#endif
#if defined(_OPENMP)
#include <omp.h>
#endif
#if defined(__APPLE__)
#include <dispatch/dispatch.h>
#include <mach/mach.h>
#endif

#define DG_VOCAB      32768
#define DG_D_MODEL    1024
#define DG_N_LAYERS   24
#define DG_N_HEADS    16
#define DG_N_KV_HEADS 4
#define DG_HEAD_DIM   64
#define DG_KV_DIM     256
#define DG_D_FF_FULL  2816
#define DG_D_FF_HALF  1408
#define DG_MAX_SEQ    1024
#define DG_ROPE_THETA 50000.0f
#define DG_BLK        64

#define DG_TOK_SEP      32737
#define DG_TOK_PAD      32738
#define DG_TOK_GOAL     32740
#define DG_TOK_TOOL_OUT 32745
#define DG_TOK_DIFF     32747
#define DG_TOK_FILE     32749

/* ============================================================================
   1. Zealot BPE-32k Codec (Encode + Exact Byte-Level Decode)
   ============================================================================ */

typedef struct {
    coax_t_ZbpeRule rules[32480];
    int             num_rules;
    uint8_t         tok_lens[33000];
    uint32_t        ht_key[131072];
    int32_t         ht_rank[131072];
    uint8_t         sha256[32];
    char            sha256_hex[65];
    uint8_t        *dec_pool;
    uint32_t        dec_off[32768];
    uint8_t         dec_len[32768];
} DgBpe;

static void dg_hex32(const uint8_t h[32], char out[65]) {
    static const char hx[] = "0123456789abcdef";
    for (int i = 0; i < 32; i++) {
        out[2 * i]     = hx[(h[i] >> 4) & 0xF];
        out[2 * i + 1] = hx[h[i] & 0xF];
    }
    out[64] = '\0';
}

static int32_t dg_bpe_rank(const DgBpe *b, uint16_t l, uint16_t r) {
    uint32_t k = ((uint32_t)l << 16) | (uint32_t)r;
    uint32_t h = (k * 2654435761U) & 131071U;
    for (;;) {
        int32_t rk = b->ht_rank[h];
        if (rk < 0) return -1;
        if (b->ht_key[h] == k) return rk;
        h = (h + 1U) & 131071U;
    }
}

static int dg_bpe_load(DgBpe *b, const char *zbpe_path) {
    memset(b, 0, sizeof(*b));
    FILE *f = fopen(zbpe_path, "rb");
    if (!f) return -1;
    fseek(f, 0, SEEK_END);
    long fsz = ftell(f);
    fseek(f, 0, SEEK_SET);
    if (fsz <= 24 || fsz > 16 * 1024 * 1024) { fclose(f); return -1; }
    uint8_t *blob = (uint8_t *)malloc((size_t)fsz);
    if (!blob || fread(blob, 1, (size_t)fsz, f) != (size_t)fsz) {
        fclose(f); free(blob); return -1;
    }
    fclose(f);

    dq8_sha256_bytes((coax_rv_u8){blob, (int64_t)fsz}, (coax_v_u8){b->sha256, 32});
    dg_hex32(b->sha256, b->sha256_hex);

    coax_t_ZbpeResult up = zbpe_unpack_binary(
        (coax_rv_u8){blob, (int64_t)fsz},
        (coax_v_t_ZbpeRule){b->rules, 32480},
        (coax_v_u8){b->tok_lens, 33000}
    );
    free(blob);
    if (up.status != COAX_ZbpeStatus_ok) return -1;
    b->num_rules = (int)up.written;

    for (int i = 0; i < 131072; i++) b->ht_rank[i] = -1;
    for (int i = 0; i < b->num_rules; i++) {
        uint32_t k = ((uint32_t)b->rules[i].left << 16) | (uint32_t)b->rules[i].right;
        uint32_t h = (k * 2654435761U) & 131071U;
        while (b->ht_rank[h] >= 0) h = (h + 1U) & 131071U;
        b->ht_key[h]  = k;
        b->ht_rank[h] = i;
    }

    /* Pre-expand all 32,736 byte + merge token strings for O(1) decode */
    size_t cap = 1024 * 1024;
    b->dec_pool = (uint8_t *)malloc(cap);
    if (!b->dec_pool) return -1;
    size_t used = 0;
    for (int id = 0; id < 256; id++) {
        b->dec_off[id] = (uint32_t)used;
        b->dec_len[id] = 1;
        b->dec_pool[used++] = (uint8_t)id;
    }
    for (int i = 0; i < b->num_rules; i++) {
        int id = 256 + i;
        uint16_t l = b->rules[i].left;
        uint16_t r = b->rules[i].right;
        uint8_t ll = b->dec_len[l];
        uint8_t rl = b->dec_len[r];
        if ((size_t)ll + (size_t)rl > 64) { free(b->dec_pool); b->dec_pool = NULL; return -1; }
        if (used + ll + rl > cap) {
            cap *= 2;
            uint8_t *np = (uint8_t *)realloc(b->dec_pool, cap);
            if (!np) { free(b->dec_pool); b->dec_pool = NULL; return -1; }
            b->dec_pool = np;
        }
        b->dec_off[id] = (uint32_t)used;
        b->dec_len[id] = (uint8_t)(ll + rl);
        memcpy(b->dec_pool + used, b->dec_pool + b->dec_off[l], ll);
        memcpy(b->dec_pool + used + ll, b->dec_pool + b->dec_off[r], rl);
        used += (size_t)ll + (size_t)rl;
    }
    return 0;
}

static void dg_bpe_free(DgBpe *b) {
    free(b->dec_pool);
    b->dec_pool = NULL;
}

/* Encode untrusted UTF-8/binary slice with allow_special=false (all IDs < 32736). */
static int dg_bpe_encode(const DgBpe *b, const char *txt, size_t len, int32_t *out_ids, int max_out) {
    coax_string s = {txt, (int64_t)len};
    int64_t pos = 0;
    int written = 0;
    uint16_t syms[64];

    while (pos < (int64_t)len && written < max_out) {
        int64_t nxt = zbpe_next_piece(s, pos);
        int64_t n = nxt - pos;
        if (n <= 0 || n > 64) break;
        for (int64_t i = 0; i < n; i++) syms[i] = (uint16_t)(uint8_t)txt[pos + i];
        while (n >= 2) {
            int32_t best_rk = b->num_rules;
            int64_t best_p  = -1;
            for (int64_t i = 0; i < n - 1; i++) {
                int32_t rk = dg_bpe_rank(b, syms[i], syms[i + 1]);
                if (rk >= 0 && rk < best_rk) { best_rk = rk; best_p = i; }
            }
            if (best_p < 0) break;
            syms[best_p] = (uint16_t)(256 + best_rk);
            for (int64_t i = best_p + 1; i < n - 1; i++) syms[i] = syms[i + 1];
            n -= 1;
        }
        for (int64_t i = 0; i < n && written < max_out; i++) {
            int32_t id = (int32_t)syms[i];
            if (id < 0 || id >= 32736) return -1;
            out_ids[written++] = id;
        }
        pos = nxt;
    }
    return written;
}

static size_t dg_bpe_decode(const DgBpe *b, const int32_t *ids, int count, char *out, size_t max_bytes) {
    size_t used = 0;
    for (int i = 0; i < count; i++) {
        int32_t id = ids[i];
        if (id < 0 || id >= 32736) continue;
        uint8_t len = b->dec_len[id];
        if (used + len >= max_bytes) break;
        memcpy(out + used, b->dec_pool + b->dec_off[id], len);
        used += len;
    }
    if (max_bytes > 0) out[used] = '\0';
    return used;
}

/* ============================================================================
   2. Zero-Copy DQ8V0001 + Transposed Contiguous `.dq8t` Sidecar Cache
   ============================================================================ */

typedef struct {
    const float  *rms_a;     /* [1024] */
    const float  *rms_f;     /* [1024] */
    const float  *rms_q;     /* [64] */
    const float  *rms_k;     /* [64] */
    const float  *sc_q;      /* [1024] */
    const float  *sc_k;      /* [1024] */
    const float  *sc_v;      /* [1024] */
    const float  *sc_o;      /* [1024] */
    const float  *sc_g;      /* [1024] */
    const float  *sc_u;      /* [1024] */
    const float  *sc_d;      /* [2816] */
    /* Raw DQ8 [K, N] pointers */
    const int8_t *raw_q, *raw_k, *raw_v, *raw_o, *raw_g, *raw_u, *raw_d;
    /* Transposed contiguous [N, K] pointers in `.dq8t` mmap cache */
    const int8_t  *wt_q, *wt_k, *wt_v, *wt_o;      /* [1024,1024], [256,1024], [256,1024], [1024,1024] */
    const int8_t  *wt_g, *wt_u;                    /* [2816,1024] — first 1408 rows contiguous! */
    const int8_t  *wt_d_lo, *wt_d_hi;              /* [1024,1408] + [1024,1408] — zero-copy half-FFN! */
    const int16_t *bs_q, *bs_k, *bs_v, *bs_o;      /* block-64 sums for AVX-VNNI/AVX2 */
    const int16_t *bs_g, *bs_u, *bs_d_lo, *bs_d_hi;
} DgLayer;

typedef struct {
    int            loaded;
    char           path[512];
    char           sha256_hex[65];
    uint8_t        sha256[32];
    float          rms_eps;

    int            dq8_fd;
    const uint8_t *dq8_base;
    size_t         dq8_bytes;

    int            cache_fd;
    const uint8_t *cache_base;
    size_t         cache_bytes;

    const float   *emb_scales; /* [32768] */
    const int8_t  *emb_codes;  /* [32768, 1024] (already [V, D] contiguous!) */
    const int16_t *emb_bsum;   /* [32768, 16] in cache */
    const float   *final_norm; /* [1024] */
    DgLayer        layers[DG_N_LAYERS];
} DgModel;

/* Per-layer byte layout inside `.dq8t` cache (exact 64-byte aligned):
   codes:
     wt_q    : 1024 * 1024 = 1,048,576
     wt_k    :  256 * 1024 =   262,144
     wt_v    :  256 * 1024 =   262,144
     wt_o    : 1024 * 1024 = 1,048,576
     wt_g    : 2816 * 1024 = 2,883,584  (0..1407 contiguous, 1408..2815 contiguous)
     wt_u    : 2816 * 1024 = 2,883,584
     wt_d_lo : 1024 * 1408 = 1,441,792  (K=0..1407 contiguous per output row)
     wt_d_hi : 1024 * 1408 = 1,441,792  (K=1408..2815 contiguous per output row)
   bsums (int16_t, 1 per 64 weights):
     bs_q    : 1024 * 16 * 2 =  32,768
     bs_k    :  256 * 16 * 2 =   8,192
     bs_v    :  256 * 16 * 2 =   8,192
     bs_o    : 1024 * 16 * 2 =  32,768
     bs_g    : 2816 * 16 * 2 =  90,112
     bs_u    : 2816 * 16 * 2 =  90,112
     bs_d_lo : 1024 * 22 * 2 =  45,056
     bs_d_hi : 1024 * 22 * 2 =  45,056
*/
#define DG_CACHE_MAGIC "DQ8T0001"
#define DG_CACHE_HDR   64ULL
#define DG_EMB_BSUM_B  ((size_t)DG_VOCAB * (DG_D_MODEL / DG_BLK) * sizeof(int16_t)) /* 1,048,576 */

static size_t dg_cache_layer_bytes(void) {
    size_t codes =
        1024ULL * 1024 + 256ULL * 1024 + 256ULL * 1024 + 1024ULL * 1024 +
        2816ULL * 1024 + 2816ULL * 1024 + 1024ULL * 1408 + 1024ULL * 1408;
    size_t bsums = (
        1024ULL * 16 + 256ULL * 16 + 256ULL * 16 + 1024ULL * 16 +
        2816ULL * 16 + 2816ULL * 16 + 1024ULL * 22 + 1024ULL * 22
    ) * sizeof(int16_t);
    return codes + bsums;
}

static size_t dg_cache_total_bytes(void) {
    return (size_t)DG_CACHE_HDR + DG_EMB_BSUM_B + (size_t)DG_N_LAYERS * dg_cache_layer_bytes();
}

static void dg_transpose_i8(const int8_t *src, int K, int N, int k_off, int k_len, int8_t *dst, int16_t *bsum) {
    int nb = k_len / DG_BLK;
    for (int n = 0; n < N; n++) {
        int8_t  *dr = dst + (size_t)n * (size_t)k_len;
        int16_t *br = bsum + (size_t)n * (size_t)nb;
        for (int b = 0; b < nb; b++) {
            int sum = 0;
            int kb = k_off + b * DG_BLK;
            for (int t = 0; t < DG_BLK; t++) {
                int8_t v = src[(size_t)(kb + t) * (size_t)N + (size_t)n];
                dr[b * DG_BLK + t] = v;
                sum += (int)v;
            }
            br[b] = (int16_t)sum;
        }
    }
}

static void dg_bind_cache_ptrs(DgModel *m) {
    const uint8_t *p = m->cache_base + DG_CACHE_HDR;
    m->emb_bsum = (const int16_t *)p;
    p += DG_EMB_BSUM_B;
    for (int l = 0; l < DG_N_LAYERS; l++) {
        DgLayer *ly = &m->layers[l];
        ly->wt_q    = (const int8_t *)p; p += 1024ULL * 1024;
        ly->wt_k    = (const int8_t *)p; p +=  256ULL * 1024;
        ly->wt_v    = (const int8_t *)p; p +=  256ULL * 1024;
        ly->wt_o    = (const int8_t *)p; p += 1024ULL * 1024;
        ly->wt_g    = (const int8_t *)p; p += 2816ULL * 1024;
        ly->wt_u    = (const int8_t *)p; p += 2816ULL * 1024;
        ly->wt_d_lo = (const int8_t *)p; p += 1024ULL * 1408;
        ly->wt_d_hi = (const int8_t *)p; p += 1024ULL * 1408;

        ly->bs_q    = (const int16_t *)p; p += 1024ULL * 16 * sizeof(int16_t);
        ly->bs_k    = (const int16_t *)p; p +=  256ULL * 16 * sizeof(int16_t);
        ly->bs_v    = (const int16_t *)p; p +=  256ULL * 16 * sizeof(int16_t);
        ly->bs_o    = (const int16_t *)p; p += 1024ULL * 16 * sizeof(int16_t);
        ly->bs_g    = (const int16_t *)p; p += 2816ULL * 16 * sizeof(int16_t);
        ly->bs_u    = (const int16_t *)p; p += 2816ULL * 16 * sizeof(int16_t);
        ly->bs_d_lo = (const int16_t *)p; p += 1024ULL * 22 * sizeof(int16_t);
        ly->bs_d_hi = (const int16_t *)p; p += 1024ULL * 22 * sizeof(int16_t);
    }
}

static char g_dg_cache_dir[512] = "/tmp/psionic-dragoon-cache";

static void dg_set_cache_dir(const char *dir) {
    if (dir && dir[0]) {
        snprintf(g_dg_cache_dir, sizeof(g_dg_cache_dir), "%s", dir);
    }
}

static int dg_ensure_cache(DgModel *m) {
    const char *dir = g_dg_cache_dir[0] ? g_dg_cache_dir : "/tmp/psionic-dragoon-cache";
    mkdir(dir, 0755);
    char cpath[640], tmp_path[672];
    snprintf(cpath, sizeof(cpath), "%s/%.16s.dq8t", dir, m->sha256_hex);
    size_t want = dg_cache_total_bytes();

    int fd = open(cpath, O_RDONLY);
    if (fd >= 0) {
        struct stat st;
        if (fstat(fd, &st) == 0 && (size_t)st.st_size == want) {
            void *p = mmap(NULL, want, PROT_READ, MAP_SHARED, fd, 0);
            if (p != MAP_FAILED) {
                const uint8_t *hdr = (const uint8_t *)p;
                if (memcmp(hdr, DG_CACHE_MAGIC, 8) == 0 && memcmp(hdr + 8, m->sha256, 32) == 0) {
                    m->cache_fd    = fd;
                    m->cache_base  = hdr;
                    m->cache_bytes = want;
                    dg_bind_cache_ptrs(m);
                    madvise((void *)m->dq8_base, m->dq8_bytes, MADV_DONTNEED);
                    return 0;
                }
                munmap(p, want);
            }
        }
        close(fd);
    }

    snprintf(tmp_path, sizeof(tmp_path), "%s/%.16s.dq8t.%d.tmp", dir, m->sha256_hex, (int)getpid());
    int wfd = open(tmp_path, O_RDWR | O_CREAT | O_TRUNC, 0644);
    if (wfd < 0) return -1;
    if (ftruncate(wfd, (off_t)want) != 0) { close(wfd); unlink(tmp_path); return -1; }
    void *wp = mmap(NULL, want, PROT_READ | PROT_WRITE, MAP_SHARED, wfd, 0);
    if (wp == MAP_FAILED) { close(wfd); unlink(tmp_path); return -1; }

    uint8_t *base = (uint8_t *)wp;
    memset(base, 0, DG_CACHE_HDR);
    memcpy(base, DG_CACHE_MAGIC, 8);
    memcpy(base + 8, m->sha256, 32);

    /* Compute emb block sums [32768, 16] */
    int16_t *eb = (int16_t *)(base + DG_CACHE_HDR);
    for (int v = 0; v < DG_VOCAB; v++) {
        const int8_t *row = m->emb_codes + (size_t)v * DG_D_MODEL;
        int16_t *bo = eb + (size_t)v * (DG_D_MODEL / DG_BLK);
        for (int b = 0; b < DG_D_MODEL / DG_BLK; b++) {
            int sum = 0;
            for (int t = 0; t < DG_BLK; t++) sum += (int)row[b * DG_BLK + t];
            bo[b] = (int16_t)sum;
        }
    }

    size_t lstride = dg_cache_layer_bytes();
    uint8_t *lbase = base + DG_CACHE_HDR + DG_EMB_BSUM_B;
    #if defined(_OPENMP)
    #pragma omp parallel for schedule(static)
    #endif
    for (int l = 0; l < DG_N_LAYERS; l++) {
        const DgLayer *ly = &m->layers[l];
        uint8_t *p = lbase + (size_t)l * lstride;
        int8_t *wt_q    = (int8_t *)p; p += 1024ULL * 1024;
        int8_t *wt_k    = (int8_t *)p; p +=  256ULL * 1024;
        int8_t *wt_v    = (int8_t *)p; p +=  256ULL * 1024;
        int8_t *wt_o    = (int8_t *)p; p += 1024ULL * 1024;
        int8_t *wt_g    = (int8_t *)p; p += 2816ULL * 1024;
        int8_t *wt_u    = (int8_t *)p; p += 2816ULL * 1024;
        int8_t *wt_d_lo = (int8_t *)p; p += 1024ULL * 1408;
        int8_t *wt_d_hi = (int8_t *)p; p += 1024ULL * 1408;

        int16_t *bs_q    = (int16_t *)p; p += 1024ULL * 16 * sizeof(int16_t);
        int16_t *bs_k    = (int16_t *)p; p +=  256ULL * 16 * sizeof(int16_t);
        int16_t *bs_v    = (int16_t *)p; p +=  256ULL * 16 * sizeof(int16_t);
        int16_t *bs_o    = (int16_t *)p; p += 1024ULL * 16 * sizeof(int16_t);
        int16_t *bs_g    = (int16_t *)p; p += 2816ULL * 16 * sizeof(int16_t);
        int16_t *bs_u    = (int16_t *)p; p += 2816ULL * 16 * sizeof(int16_t);
        int16_t *bs_d_lo = (int16_t *)p; p += 1024ULL * 22 * sizeof(int16_t);
        int16_t *bs_d_hi = (int16_t *)p; p += 1024ULL * 22 * sizeof(int16_t);

        dg_transpose_i8(ly->raw_q, 1024, 1024,    0, 1024, wt_q,    bs_q);
        dg_transpose_i8(ly->raw_k, 1024,  256,    0, 1024, wt_k,    bs_k);
        dg_transpose_i8(ly->raw_v, 1024,  256,    0, 1024, wt_v,    bs_v);
        dg_transpose_i8(ly->raw_o, 1024, 1024,    0, 1024, wt_o,    bs_o);
        dg_transpose_i8(ly->raw_g, 1024, 2816,    0, 1024, wt_g,    bs_g);
        dg_transpose_i8(ly->raw_u, 1024, 2816,    0, 1024, wt_u,    bs_u);
        dg_transpose_i8(ly->raw_d, 2816, 1024,    0, 1408, wt_d_lo, bs_d_lo);
        dg_transpose_i8(ly->raw_d, 2816, 1024, 1408, 1408, wt_d_hi, bs_d_hi);
    }

    munmap(wp, want);
    close(wfd);
    if (rename(tmp_path, cpath) != 0) { unlink(tmp_path); return -1; }

    /* Release raw .dq8 weight pages (only f32 scales/norms + emb remain needed from .dq8!) */
    madvise((void *)m->dq8_base, m->dq8_bytes, MADV_DONTNEED);

    fd = open(cpath, O_RDONLY);
    if (fd < 0) return -1;
    void *rp = mmap(NULL, want, PROT_READ, MAP_SHARED, fd, 0);
    if (rp == MAP_FAILED) { close(fd); return -1; }
    m->cache_fd    = fd;
    m->cache_base  = (const uint8_t *)rp;
    m->cache_bytes = want;
    dg_bind_cache_ptrs(m);
    return 0;
}

static void dg_model_evict_pages(const DgModel *m) {
    if (!m || !m->loaded) return;
    if (m->cache_base && m->cache_bytes) {
        madvise((void *)m->cache_base, m->cache_bytes, MADV_DONTNEED);
    }
    if (m->dq8_base && m->dq8_bytes) {
        madvise((void *)m->dq8_base, m->dq8_bytes, MADV_DONTNEED);
    }
}

/* Parse manifest JSON tensor entries and bind validated DQ8 pointers. */
static const char *dg_find_key(const char *s, const char *end, const char *key) {
    size_t kl = strlen(key);
    for (const char *p = s; p + kl + 2 < end; p++) {
        if (*p == '"' && memcmp(p + 1, key, kl) == 0 && p[1 + kl] == '"') {
            const char *q = p + 2 + kl;
            while (q < end && (*q == ' ' || *q == '\t' || *q == '\r' || *q == '\n')) q++;
            if (q < end && *q == ':') {
                q++;
                while (q < end && (*q == ' ' || *q == '\t' || *q == '\r' || *q == '\n')) q++;
                return q;
            }
        }
    }
    return NULL;
}

static int dg_parse_str_val(const char *p, const char *end, char *out, size_t max_len) {
    if (!p || p >= end || *p != '"') return -1;
    p++;
    size_t n = 0;
    while (p < end && *p != '"') {
        if (n + 1 < max_len) out[n++] = *p;
        p++;
    }
    out[n] = '\0';
    return (p < end && *p == '"') ? 0 : -1;
}

static int dg_parse_i64_val(const char *p, const char *end, int64_t *out) {
    if (!p || p >= end) return -1;
    char *ep = NULL;
    long long v = strtoll(p, &ep, 10);
    if (ep == p || ep > end) return -1;
    *out = (int64_t)v;
    return 0;
}

static int dg_model_load(DgModel *m, const char *dq8_path) {
    memset(m, 0, sizeof(*m));
    m->dq8_fd   = -1;
    m->cache_fd = -1;
    snprintf(m->path, sizeof(m->path), "%s", dq8_path);

    int fd = open(dq8_path, O_RDONLY);
    if (fd < 0) { fprintf(stderr, "[dragoon] open failed: %s\n", dq8_path); return -1; }
    struct stat st;
    if (fstat(fd, &st) != 0 || st.st_size <= 64) { close(fd); return -1; }
    size_t fbytes = (size_t)st.st_size;
    void *mp = mmap(NULL, fbytes, PROT_READ, MAP_SHARED, fd, 0);
    if (mp == MAP_FAILED) { close(fd); return -1; }
    m->dq8_fd    = fd;
    m->dq8_base  = (const uint8_t *)mp;
    m->dq8_bytes = fbytes;

    /* #authority DQ8V0001 header admission */
    coax_t_Dq8Status hs = dq8_validate_header((coax_rv_u8){m->dq8_base, (int64_t)fbytes});
    if (hs != COAX_Dq8Status_ok) {
        fprintf(stderr, "[dragoon] DQ8 header rejected (status=%llu): %s\n", (unsigned long long)hs, dq8_path);
        return -1;
    }
    memcpy(&m->rms_eps, m->dq8_base + 36, sizeof(float));

    /* Compute & verify SHA-256 via #authority dq8_sha256_bytes */
    dq8_sha256_bytes((coax_rv_u8){m->dq8_base, (int64_t)fbytes}, (coax_v_u8){m->sha256, 32});
    dg_hex32(m->sha256, m->sha256_hex);

    /* Load companion .manifest.json */
    char mpath[600];
    snprintf(mpath, sizeof(mpath), "%s.manifest.json", dq8_path);
    FILE *mf = fopen(mpath, "rb");
    if (!mf) { fprintf(stderr, "[dragoon] missing manifest: %s\n", mpath); return -1; }
    fseek(mf, 0, SEEK_END);
    long msz = ftell(mf);
    fseek(mf, 0, SEEK_SET);
    if (msz <= 16 || msz > 4 * 1024 * 1024) { fclose(mf); return -1; }
    char *mbuf = (char *)malloc((size_t)msz + 1);
    if (!mbuf || fread(mbuf, 1, (size_t)msz, mf) != (size_t)msz) { fclose(mf); free(mbuf); return -1; }
    fclose(mf);
    mbuf[msz] = '\0';

    const char *mend = mbuf + msz;
    const char *sha_p = dg_find_key(mbuf, mend, "sha256");
    if (sha_p) {
        char expect_sha[80];
        if (dg_parse_str_val(sha_p, mend, expect_sha, sizeof(expect_sha)) == 0 && strlen(expect_sha) == 64) {
            if (strcmp(expect_sha, m->sha256_hex) != 0) {
                fprintf(stderr, "[dragoon] SHA-256 mismatch on %s: got %s expected %s\n",
                        dq8_path, m->sha256_hex, expect_sha);
                free(mbuf);
                return -1;
            }
        }
    }

    const char *tp = dg_find_key(mbuf, mend, "tensors");
    if (!tp || *tp != '[') { free(mbuf); return -1; }

    int bound_count = 0;
    const char *cur = tp + 1;
    while (cur < mend) {
        const char *ob = strchr(cur, '{');
        if (!ob) break;
        const char *cb = strchr(ob + 1, '}');
        if (!cb) break;
        cur = cb + 1;

        char tname[64], qname[32];
        if (dg_parse_str_val(dg_find_key(ob, cb, "name"), cb, tname, sizeof(tname)) != 0) continue;
        if (dg_parse_str_val(dg_find_key(ob, cb, "quant"), cb, qname, sizeof(qname)) != 0) continue;

        /* Parse shape [r] or [r, c] */
        const char *sp = dg_find_key(ob, cb, "shape");
        if (!sp || *sp != '[') continue;
        int64_t rows = 0, cols = 1;
        char *ep = NULL;
        rows = strtoll(sp + 1, &ep, 10);
        while (ep && ep < cb && (*ep == ' ' || *ep == '\n' || *ep == '\r' || *ep == '\t')) ep++;
        if (ep && ep < cb && *ep == ',') cols = strtoll(ep + 1, &ep, 10);

        int qk = (strcmp(qname, "f32") == 0) ? 0 : (strcmp(qname, "i8_row") == 0 ? 1 : -1);
        int64_t off0 = 0, off1 = 0;
        if (qk == 0) {
            if (dg_parse_i64_val(dg_find_key(ob, cb, "off"), cb, &off0) != 0) { free(mbuf); return -1; }
        } else if (qk == 1) {
            if (dg_parse_i64_val(dg_find_key(ob, cb, "scales_off"), cb, &off0) != 0) { free(mbuf); return -1; }
            if (dg_parse_i64_val(dg_find_key(ob, cb, "codes_off"), cb, &off1) != 0) { free(mbuf); return -1; }
        } else {
            free(mbuf); return -1;
        }

        /* #authority per-tensor span verification */
        coax_t_Dq8Status ts = dq8_validate_tensor_span((int64_t)fbytes, qk, rows, cols, off0, off1);
        if (ts != COAX_Dq8Status_ok) {
            fprintf(stderr, "[dragoon] tensor %s rejected (status=%llu)\n", tname, (unsigned long long)ts);
            free(mbuf);
            return -1;
        }

        if (strcmp(tname, "emb") == 0 && qk == 1 && rows == DG_VOCAB && cols == DG_D_MODEL) {
            m->emb_scales = (const float  *)(m->dq8_base + off0);
            m->emb_codes  = (const int8_t *)(m->dq8_base + off1);
            bound_count++;
        } else if (strcmp(tname, "norm") == 0 && qk == 0 && rows == DG_D_MODEL && cols == 1) {
            m->final_norm = (const float *)(m->dq8_base + off0);
            bound_count++;
        } else if (tname[0] == 'L') {
            int l = -1;
            const char *dot = strchr(tname, '.');
            if (dot) l = atoi(tname + 1);
            if (l >= 0 && l < DG_N_LAYERS && dot) {
                const char *sub = dot + 1;
                DgLayer *ly = &m->layers[l];
                if (strcmp(sub, "rms_a") == 0 && qk == 0 && rows == 1024) { ly->rms_a = (const float *)(m->dq8_base + off0); bound_count++; }
                else if (strcmp(sub, "rms_f") == 0 && qk == 0 && rows == 1024) { ly->rms_f = (const float *)(m->dq8_base + off0); bound_count++; }
                else if (strcmp(sub, "rms_q") == 0 && qk == 0 && rows == 64)   { ly->rms_q = (const float *)(m->dq8_base + off0); bound_count++; }
                else if (strcmp(sub, "rms_k") == 0 && qk == 0 && rows == 64)   { ly->rms_k = (const float *)(m->dq8_base + off0); bound_count++; }
                else if (strcmp(sub, "w_q") == 0 && qk == 1 && rows == 1024 && cols == 1024) { ly->sc_q = (const float *)(m->dq8_base + off0); ly->raw_q = (const int8_t *)(m->dq8_base + off1); bound_count++; }
                else if (strcmp(sub, "w_k") == 0 && qk == 1 && rows == 1024 && cols ==  256) { ly->sc_k = (const float *)(m->dq8_base + off0); ly->raw_k = (const int8_t *)(m->dq8_base + off1); bound_count++; }
                else if (strcmp(sub, "w_v") == 0 && qk == 1 && rows == 1024 && cols ==  256) { ly->sc_v = (const float *)(m->dq8_base + off0); ly->raw_v = (const int8_t *)(m->dq8_base + off1); bound_count++; }
                else if (strcmp(sub, "w_o") == 0 && qk == 1 && rows == 1024 && cols == 1024) { ly->sc_o = (const float *)(m->dq8_base + off0); ly->raw_o = (const int8_t *)(m->dq8_base + off1); bound_count++; }
                else if (strcmp(sub, "w_g") == 0 && qk == 1 && rows == 1024 && cols == 2816) { ly->sc_g = (const float *)(m->dq8_base + off0); ly->raw_g = (const int8_t *)(m->dq8_base + off1); bound_count++; }
                else if (strcmp(sub, "w_u") == 0 && qk == 1 && rows == 1024 && cols == 2816) { ly->sc_u = (const float *)(m->dq8_base + off0); ly->raw_u = (const int8_t *)(m->dq8_base + off1); bound_count++; }
                else if (strcmp(sub, "w_d") == 0 && qk == 1 && rows == 2816 && cols == 1024) { ly->sc_d = (const float *)(m->dq8_base + off0); ly->raw_d = (const int8_t *)(m->dq8_base + off1); bound_count++; }
            }
        }
    }
    free(mbuf);

    /* Expect 266 model tensors: 24 * 11 + emb + norm */
    if (bound_count != 266 || !m->emb_codes || !m->final_norm) {
        fprintf(stderr, "[dragoon] incomplete manifest (%d/266 tensors) on %s\n", bound_count, dq8_path);
        return -1;
    }

    if (dg_ensure_cache(m) != 0) {
        fprintf(stderr, "[dragoon] failed to build/mmap .dq8t cache for %s\n", dq8_path);
        return -1;
    }
    m->loaded = 1;
    return 0;
}

static void dg_model_free(DgModel *m) {
    if (m->cache_base) munmap((void *)m->cache_base, m->cache_bytes);
    if (m->cache_fd >= 0) close(m->cache_fd);
    if (m->dq8_base) munmap((void *)m->dq8_base, m->dq8_bytes);
    if (m->dq8_fd >= 0) close(m->dq8_fd);
    memset(m, 0, sizeof(*m));
    m->dq8_fd = -1;
    m->cache_fd = -1;
}

/* ============================================================================
   3. Block-64 Q8 SIMD Kernels (AVX-VNNI / AVX2 / ARM64 NEON / Scalar)
   ============================================================================ */

static inline uint16_t dg_f32_to_bf16(float f) {
    uint32_t u;
    memcpy(&u, &f, 4);
    u += 0x7FFFU + ((u >> 16) & 1U);
    return (uint16_t)(u >> 16);
}

static inline float dg_bf16_to_f32(uint16_t b) {
    uint32_t u = (uint32_t)b << 16;
    float f;
    memcpy(&f, &u, 4);
    return f;
}

typedef struct {
    uint8_t u8[DG_D_FF_FULL];   /* x_q + 128 for x86 dpbusd/maddubs */
    int8_t  i8[DG_D_FF_FULL];   /* signed x_q for NEON vdotq_s32 & scalar */
    float   sx[DG_D_FF_FULL / DG_BLK];
} DgQuantVec;

/* Quantize x * w_scale (or x if w_scale == NULL) in 64-element blocks. */
static void dg_quantize_vec(const float *x, const float *w_scale, int K, DgQuantVec *q) {
    int nb = K / DG_BLK;
    for (int b = 0; b < nb; b++) {
        int base = b * DG_BLK;
        float tmp[DG_BLK];
        float amax = 0.0f;
        if (w_scale) {
            for (int i = 0; i < DG_BLK; i++) {
                float v = x[base + i] * w_scale[base + i];
                tmp[i] = v;
                float a = fabsf(v);
                if (a > amax) amax = a;
            }
        } else {
            for (int i = 0; i < DG_BLK; i++) {
                float v = x[base + i];
                tmp[i] = v;
                float a = fabsf(v);
                if (a > amax) amax = a;
            }
        }
        float sx = amax / 127.0f;
        float inv = (amax > 1e-30f) ? (127.0f / amax) : 0.0f;
        q->sx[b] = sx;
        int8_t  *oi = q->i8 + base;
        uint8_t *ou = q->u8 + base;
        for (int i = 0; i < DG_BLK; i++) {
            int iv = (int)lrintf(tmp[i] * inv);
            if (iv > 127) iv = 127;
            if (iv < -127) iv = -127;
            oi[i] = (int8_t)iv;
            ou[i] = (uint8_t)(iv + 128);
        }
    }
}

static inline float dg_dot_row_q8(
    const DgQuantVec *q,
    const int8_t *w_row,
    const int16_t *w_bsum,
    int K
) {
    int nb = K / DG_BLK;
    float total = 0.0f;
#if defined(__AVX2__)
    const __m256i ones16 = _mm256_set1_epi16(1);
    for (int b = 0; b < nb; b++) {
        const uint8_t *xu = q->u8 + b * DG_BLK;
        const int8_t  *wi = w_row + b * DG_BLK;
        __m256i u0 = _mm256_loadu_si256((const __m256i *)(xu));
        __m256i u1 = _mm256_loadu_si256((const __m256i *)(xu + 32));
        __m256i w0 = _mm256_loadu_si256((const __m256i *)(wi));
        __m256i w1 = _mm256_loadu_si256((const __m256i *)(wi + 32));
#if defined(__AVXVNNI__)
        __m256i acc = _mm256_setzero_si256();
        acc = _mm256_dpbusd_avx_epi32(acc, u0, w0);
        acc = _mm256_dpbusd_avx_epi32(acc, u1, w1);
#else
        __m256i p0 = _mm256_maddubs_epi16(u0, w0);
        __m256i p1 = _mm256_maddubs_epi16(u1, w1);
        __m256i acc = _mm256_add_epi32(_mm256_madd_epi16(p0, ones16), _mm256_madd_epi16(p1, ones16));
#endif
        __m128i lo = _mm256_castsi256_si128(acc);
        __m128i hi = _mm256_extracti128_si256(acc, 1);
        __m128i s  = _mm_add_epi32(lo, hi);
        s = _mm_add_epi32(s, _mm_srli_si128(s, 8));
        s = _mm_add_epi32(s, _mm_srli_si128(s, 4));
        int32_t dot = _mm_cvtsi128_si32(s) - 128 * (int32_t)w_bsum[b];
        total += q->sx[b] * (float)dot;
    }
    (void)ones16;
#elif defined(__ARM_FEATURE_DOTPROD)
    (void)w_bsum;
    for (int b = 0; b < nb; b++) {
        const int8_t *xi = q->i8 + b * DG_BLK;
        const int8_t *wi = w_row + b * DG_BLK;
        int32x4_t acc = vdupq_n_s32(0);
        acc = vdotq_s32(acc, vld1q_s8(xi),      vld1q_s8(wi));
        acc = vdotq_s32(acc, vld1q_s8(xi + 16), vld1q_s8(wi + 16));
        acc = vdotq_s32(acc, vld1q_s8(xi + 32), vld1q_s8(wi + 32));
        acc = vdotq_s32(acc, vld1q_s8(xi + 48), vld1q_s8(wi + 48));
        int32_t dot = vaddvq_s32(acc);
        total += q->sx[b] * (float)dot;
    }
#else
    (void)w_bsum;
    for (int b = 0; b < nb; b++) {
        const int8_t *xi = q->i8 + b * DG_BLK;
        const int8_t *wi = w_row + b * DG_BLK;
        int32_t dot = 0;
        for (int i = 0; i < DG_BLK; i++) dot += (int32_t)xi[i] * (int32_t)wi[i];
        total += q->sx[b] * (float)dot;
    }
#endif
    return total;
}

#if defined(__AVX2__)
static inline int32_t dg_hsum256_epi32(__m256i v) {
    __m128i lo = _mm256_castsi256_si128(v);
    __m128i hi = _mm256_extracti128_si256(v, 1);
    __m128i s  = _mm_add_epi32(lo, hi);
    s = _mm_add_epi32(s, _mm_srli_si128(s, 8));
    s = _mm_add_epi32(s, _mm_srli_si128(s, 4));
    return _mm_cvtsi128_si32(s);
}

/* 4-row simultaneous AVX-VNNI / AVX2 dot product for single-token decode (4x fewer activation loads!) */
static inline void dg_dot_4rows_q8_avx(
    const DgQuantVec *q,
    const int8_t *w0_row, const int16_t *b0,
    const int8_t *w1_row, const int16_t *b1,
    const int8_t *w2_row, const int16_t *b2,
    const int8_t *w3_row, const int16_t *b3,
    int K,
    float out4[4]
) {
    int nb = K / DG_BLK;
    const __m256i ones16 = _mm256_set1_epi16(1);
    float t0 = 0.0f, t1 = 0.0f, t2 = 0.0f, t3 = 0.0f;
    for (int b = 0; b < nb; b++) {
        int bo = b * DG_BLK;
        __m256i u0 = _mm256_loadu_si256((const __m256i *)(q->u8 + bo));
        __m256i u1 = _mm256_loadu_si256((const __m256i *)(q->u8 + bo + 32));
        float sx = q->sx[b];

#if defined(__AVXVNNI__)
        __m256i a0 = _mm256_dpbusd_avx_epi32(_mm256_setzero_si256(), u0, _mm256_loadu_si256((const __m256i *)(w0_row + bo)));
        a0 = _mm256_dpbusd_avx_epi32(a0, u1, _mm256_loadu_si256((const __m256i *)(w0_row + bo + 32)));
        __m256i a1 = _mm256_dpbusd_avx_epi32(_mm256_setzero_si256(), u0, _mm256_loadu_si256((const __m256i *)(w1_row + bo)));
        a1 = _mm256_dpbusd_avx_epi32(a1, u1, _mm256_loadu_si256((const __m256i *)(w1_row + bo + 32)));
        __m256i a2 = _mm256_dpbusd_avx_epi32(_mm256_setzero_si256(), u0, _mm256_loadu_si256((const __m256i *)(w2_row + bo)));
        a2 = _mm256_dpbusd_avx_epi32(a2, u1, _mm256_loadu_si256((const __m256i *)(w2_row + bo + 32)));
        __m256i a3 = _mm256_dpbusd_avx_epi32(_mm256_setzero_si256(), u0, _mm256_loadu_si256((const __m256i *)(w3_row + bo)));
        a3 = _mm256_dpbusd_avx_epi32(a3, u1, _mm256_loadu_si256((const __m256i *)(w3_row + bo + 32)));
#else
        __m256i a0 = _mm256_add_epi32(
            _mm256_madd_epi16(_mm256_maddubs_epi16(u0, _mm256_loadu_si256((const __m256i *)(w0_row + bo))), ones16),
            _mm256_madd_epi16(_mm256_maddubs_epi16(u1, _mm256_loadu_si256((const __m256i *)(w0_row + bo + 32))), ones16));
        __m256i a1 = _mm256_add_epi32(
            _mm256_madd_epi16(_mm256_maddubs_epi16(u0, _mm256_loadu_si256((const __m256i *)(w1_row + bo))), ones16),
            _mm256_madd_epi16(_mm256_maddubs_epi16(u1, _mm256_loadu_si256((const __m256i *)(w1_row + bo + 32))), ones16));
        __m256i a2 = _mm256_add_epi32(
            _mm256_madd_epi16(_mm256_maddubs_epi16(u0, _mm256_loadu_si256((const __m256i *)(w2_row + bo))), ones16),
            _mm256_madd_epi16(_mm256_maddubs_epi16(u1, _mm256_loadu_si256((const __m256i *)(w2_row + bo + 32))), ones16));
        __m256i a3 = _mm256_add_epi32(
            _mm256_madd_epi16(_mm256_maddubs_epi16(u0, _mm256_loadu_si256((const __m256i *)(w3_row + bo))), ones16),
            _mm256_madd_epi16(_mm256_maddubs_epi16(u1, _mm256_loadu_si256((const __m256i *)(w3_row + bo + 32))), ones16));
#endif
        /* Reduce 4 YMM accumulators in parallel via _mm256_hadd_epi32! */
        __m256i h01 = _mm256_hadd_epi32(a0, a1);
        __m256i h23 = _mm256_hadd_epi32(a2, a3);
        __m256i h   = _mm256_hadd_epi32(h01, h23);
        __m128i sum4 = _mm_add_epi32(_mm256_castsi256_si128(h), _mm256_extracti128_si256(h, 1));
        int32_t d[4];
        _mm_storeu_si128((__m128i *)d, sum4);
        t0 += sx * (float)(d[0] - 128 * (int32_t)b0[b]);
        t1 += sx * (float)(d[1] - 128 * (int32_t)b1[b]);
        t2 += sx * (float)(d[2] - 128 * (int32_t)b2[b]);
        t3 += sx * (float)(d[3] - 128 * (int32_t)b3[b]);
    }
    (void)ones16;
    out4[0] = t0; out4[1] = t1; out4[2] = t2; out4[3] = t3;
}

/* 4-token simultaneous AVX-VNNI / AVX2 dot product against 1 weight row (4x fewer weight loads during prefill!) */
static inline void dg_dot_row_4toks_q8_avx(
    const DgQuantVec *qs,
    const int8_t *w_row,
    const int16_t *w_bsum,
    int K,
    float out4[4]
) {
    int nb = K / DG_BLK;
    const __m256i ones16 = _mm256_set1_epi16(1);
    float t0 = 0.0f, t1 = 0.0f, t2 = 0.0f, t3 = 0.0f;
    for (int b = 0; b < nb; b++) {
        int bo = b * DG_BLK;
        __m256i w0 = _mm256_loadu_si256((const __m256i *)(w_row + bo));
        __m256i w1 = _mm256_loadu_si256((const __m256i *)(w_row + bo + 32));
        int32_t off = 128 * (int32_t)w_bsum[b];
#if defined(__AVXVNNI__)
        __m256i a0 = _mm256_dpbusd_avx_epi32(_mm256_setzero_si256(), _mm256_loadu_si256((const __m256i *)(qs[0].u8 + bo)), w0);
        a0 = _mm256_dpbusd_avx_epi32(a0, _mm256_loadu_si256((const __m256i *)(qs[0].u8 + bo + 32)), w1);
        __m256i a1 = _mm256_dpbusd_avx_epi32(_mm256_setzero_si256(), _mm256_loadu_si256((const __m256i *)(qs[1].u8 + bo)), w0);
        a1 = _mm256_dpbusd_avx_epi32(a1, _mm256_loadu_si256((const __m256i *)(qs[1].u8 + bo + 32)), w1);
        __m256i a2 = _mm256_dpbusd_avx_epi32(_mm256_setzero_si256(), _mm256_loadu_si256((const __m256i *)(qs[2].u8 + bo)), w0);
        a2 = _mm256_dpbusd_avx_epi32(a2, _mm256_loadu_si256((const __m256i *)(qs[2].u8 + bo + 32)), w1);
        __m256i a3 = _mm256_dpbusd_avx_epi32(_mm256_setzero_si256(), _mm256_loadu_si256((const __m256i *)(qs[3].u8 + bo)), w0);
        a3 = _mm256_dpbusd_avx_epi32(a3, _mm256_loadu_si256((const __m256i *)(qs[3].u8 + bo + 32)), w1);
#else
        __m256i a0 = _mm256_add_epi32(
            _mm256_madd_epi16(_mm256_maddubs_epi16(_mm256_loadu_si256((const __m256i *)(qs[0].u8 + bo)), w0), ones16),
            _mm256_madd_epi16(_mm256_maddubs_epi16(_mm256_loadu_si256((const __m256i *)(qs[0].u8 + bo + 32)), w1), ones16));
        __m256i a1 = _mm256_add_epi32(
            _mm256_madd_epi16(_mm256_maddubs_epi16(_mm256_loadu_si256((const __m256i *)(qs[1].u8 + bo)), w0), ones16),
            _mm256_madd_epi16(_mm256_maddubs_epi16(_mm256_loadu_si256((const __m256i *)(qs[1].u8 + bo + 32)), w1), ones16));
        __m256i a2 = _mm256_add_epi32(
            _mm256_madd_epi16(_mm256_maddubs_epi16(_mm256_loadu_si256((const __m256i *)(qs[2].u8 + bo)), w0), ones16),
            _mm256_madd_epi16(_mm256_maddubs_epi16(_mm256_loadu_si256((const __m256i *)(qs[2].u8 + bo + 32)), w1), ones16));
        __m256i a3 = _mm256_add_epi32(
            _mm256_madd_epi16(_mm256_maddubs_epi16(_mm256_loadu_si256((const __m256i *)(qs[3].u8 + bo)), w0), ones16),
            _mm256_madd_epi16(_mm256_maddubs_epi16(_mm256_loadu_si256((const __m256i *)(qs[3].u8 + bo + 32)), w1), ones16));
#endif
        __m256i h01 = _mm256_hadd_epi32(a0, a1);
        __m256i h23 = _mm256_hadd_epi32(a2, a3);
        __m256i h   = _mm256_hadd_epi32(h01, h23);
        __m128i sum4 = _mm_add_epi32(_mm256_castsi256_si128(h), _mm256_extracti128_si256(h, 1));
        int32_t d[4];
        _mm_storeu_si128((__m128i *)d, sum4);
        t0 += qs[0].sx[b] * (float)(d[0] - off);
        t1 += qs[1].sx[b] * (float)(d[1] - off);
        t2 += qs[2].sx[b] * (float)(d[2] - off);
        t3 += qs[3].sx[b] * (float)(d[3] - off);
    }
    (void)ones16;
    out4[0] = t0; out4[1] = t1; out4[2] = t2; out4[3] = t3;
}
#endif

/* Compute Y[t, n] = dot(Q[t], W_T[n]) for t=0..T-1, n=0..N-1.
   Uses 4-row unroll on T==1 decode and 4-token unroll on T>=4 prefill! */
static void dg_matmul_q8(
    const DgQuantVec *qs,
    int T,
    const int8_t *wt,
    const int16_t *bsum,
    int K,
    int N,
    float *out,       /* [T, N] */
    int out_stride,
    int accum
) {
    int nb = K / DG_BLK;
#if defined(__APPLE__)
    dispatch_apply((size_t)N, dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^(size_t n_idx) {
        int n = (int)n_idx;
        const int8_t  *wr = wt + (size_t)n * (size_t)K;
        const int16_t *br = bsum + (size_t)n * (size_t)nb;
        for (int t = 0; t < T; t++) {
            float v = dg_dot_row_q8(&qs[t], wr, br, K);
            if (accum) out[(size_t)t * (size_t)out_stride + (size_t)n] += v;
            else       out[(size_t)t * (size_t)out_stride + (size_t)n]  = v;
        }
    });
#elif defined(__AVX2__)
    if (T == 1 && (N & 3) == 0) {
        #if defined(_OPENMP)
        #pragma omp parallel for schedule(static)
        #endif
        for (int n4 = 0; n4 < N; n4 += 4) {
            float v4[4];
            dg_dot_4rows_q8_avx(&qs[0],
                wt + (size_t)(n4 + 0) * (size_t)K, bsum + (size_t)(n4 + 0) * (size_t)nb,
                wt + (size_t)(n4 + 1) * (size_t)K, bsum + (size_t)(n4 + 1) * (size_t)nb,
                wt + (size_t)(n4 + 2) * (size_t)K, bsum + (size_t)(n4 + 2) * (size_t)nb,
                wt + (size_t)(n4 + 3) * (size_t)K, bsum + (size_t)(n4 + 3) * (size_t)nb,
                K, v4);
            if (accum) {
                out[n4 + 0] += v4[0]; out[n4 + 1] += v4[1]; out[n4 + 2] += v4[2]; out[n4 + 3] += v4[3];
            } else {
                out[n4 + 0]  = v4[0]; out[n4 + 1]  = v4[1]; out[n4 + 2]  = v4[2]; out[n4 + 3]  = v4[3];
            }
        }
        return;
    }
    #if defined(_OPENMP)
    #pragma omp parallel for schedule(static)
    #endif
    for (int n = 0; n < N; n++) {
        const int8_t  *wr = wt + (size_t)n * (size_t)K;
        const int16_t *br = bsum + (size_t)n * (size_t)nb;
        int t = 0;
        for (; t + 4 <= T; t += 4) {
            float v4[4];
            dg_dot_row_4toks_q8_avx(&qs[t], wr, br, K, v4);
            if (accum) {
                out[(size_t)(t + 0) * (size_t)out_stride + (size_t)n] += v4[0];
                out[(size_t)(t + 1) * (size_t)out_stride + (size_t)n] += v4[1];
                out[(size_t)(t + 2) * (size_t)out_stride + (size_t)n] += v4[2];
                out[(size_t)(t + 3) * (size_t)out_stride + (size_t)n] += v4[3];
            } else {
                out[(size_t)(t + 0) * (size_t)out_stride + (size_t)n]  = v4[0];
                out[(size_t)(t + 1) * (size_t)out_stride + (size_t)n]  = v4[1];
                out[(size_t)(t + 2) * (size_t)out_stride + (size_t)n]  = v4[2];
                out[(size_t)(t + 3) * (size_t)out_stride + (size_t)n]  = v4[3];
            }
        }
        for (; t < T; t++) {
            float v = dg_dot_row_q8(&qs[t], wr, br, K);
            if (accum) out[(size_t)t * (size_t)out_stride + (size_t)n] += v;
            else       out[(size_t)t * (size_t)out_stride + (size_t)n]  = v;
        }
    }
#else
    #if defined(_OPENMP)
    #pragma omp parallel for schedule(static)
    #endif
    for (int n = 0; n < N; n++) {
        const int8_t  *wr = wt + (size_t)n * (size_t)K;
        const int16_t *br = bsum + (size_t)n * (size_t)nb;
        for (int t = 0; t < T; t++) {
            float v = dg_dot_row_q8(&qs[t], wr, br, K);
            if (accum) out[(size_t)t * (size_t)out_stride + (size_t)n] += v;
            else       out[(size_t)t * (size_t)out_stride + (size_t)n]  = v;
        }
    }
#endif
}

/* ============================================================================
   4. Reusable KV-Cached Transformer Scratch & Forward Pass (Prefill + Decode)
   ============================================================================ */

#define DG_PREFILL_TILE 32

typedef struct {
    float     cos_tab[DG_MAX_SEQ][DG_HEAD_DIM / 2];
    float     sin_tab[DG_MAX_SEQ][DG_HEAD_DIM / 2];
    /* BF16 KV cache: 24 * 1024 * 256 * 2 bytes * 2 = 25.17 MB total */
    uint16_t *k_cache;
    uint16_t *v_cache;
    /* Tile activations (allocated once, ~4 MB) */
    float    *h;      /* [DG_PREFILL_TILE, 1024] */
    float    *xn;     /* [DG_PREFILL_TILE, 1024] */
    float    *q_buf;  /* [DG_PREFILL_TILE, 1024] */
    float    *k_buf;  /* [DG_PREFILL_TILE, 256] */
    float    *v_buf;  /* [DG_PREFILL_TILE, 256] */
    float    *att;    /* [DG_PREFILL_TILE, 1024] */
    float    *ff_g;   /* [DG_PREFILL_TILE, 2816] */
    float    *ff_u;   /* [DG_PREFILL_TILE, 2816] */
    float    *ff_out; /* [DG_PREFILL_TILE, 1024] */
    DgQuantVec *qvecs; /* [DG_PREFILL_TILE] */
} DgEngine;

static int dg_engine_init(DgEngine *e) {
    memset(e, 0, sizeof(*e));
    float inv_freq[DG_HEAD_DIM / 2];
    for (int i = 0; i < DG_HEAD_DIM / 2; i++) {
        inv_freq[i] = 1.0f / powf(DG_ROPE_THETA, (float)(2 * i) / (float)DG_HEAD_DIM);
    }
    for (int pos = 0; pos < DG_MAX_SEQ; pos++) {
        for (int i = 0; i < DG_HEAD_DIM / 2; i++) {
            float ang = (float)pos * inv_freq[i];
            e->cos_tab[pos][i] = cosf(ang);
            e->sin_tab[pos][i] = sinf(ang);
        }
    }
    size_t kv_elems = (size_t)DG_N_LAYERS * DG_MAX_SEQ * DG_KV_DIM;
    e->k_cache = (uint16_t *)calloc(kv_elems, sizeof(uint16_t));
    e->v_cache = (uint16_t *)calloc(kv_elems, sizeof(uint16_t));
    e->h       = (float *)malloc((size_t)DG_PREFILL_TILE * DG_D_MODEL * sizeof(float));
    e->xn      = (float *)malloc((size_t)DG_PREFILL_TILE * DG_D_MODEL * sizeof(float));
    e->q_buf   = (float *)malloc((size_t)DG_PREFILL_TILE * DG_D_MODEL * sizeof(float));
    e->k_buf   = (float *)malloc((size_t)DG_PREFILL_TILE * DG_KV_DIM  * sizeof(float));
    e->v_buf   = (float *)malloc((size_t)DG_PREFILL_TILE * DG_KV_DIM  * sizeof(float));
    e->att     = (float *)malloc((size_t)DG_PREFILL_TILE * DG_D_MODEL * sizeof(float));
    e->ff_g    = (float *)malloc((size_t)DG_PREFILL_TILE * DG_D_FF_FULL * sizeof(float));
    e->ff_u    = (float *)malloc((size_t)DG_PREFILL_TILE * DG_D_FF_FULL * sizeof(float));
    e->ff_out  = (float *)malloc((size_t)DG_PREFILL_TILE * DG_D_MODEL * sizeof(float));
    e->qvecs   = (DgQuantVec *)malloc((size_t)DG_PREFILL_TILE * sizeof(DgQuantVec));
    if (!e->k_cache || !e->v_cache || !e->h || !e->xn || !e->q_buf || !e->k_buf ||
        !e->v_buf || !e->att || !e->ff_g || !e->ff_u || !e->ff_out || !e->qvecs) {
        return -1;
    }
    return 0;
}

static void dg_engine_free(DgEngine *e) {
    free(e->k_cache); free(e->v_cache); free(e->h); free(e->xn);
    free(e->q_buf); free(e->k_buf); free(e->v_buf); free(e->att);
    free(e->ff_g); free(e->ff_u); free(e->ff_out); free(e->qvecs);
    memset(e, 0, sizeof(*e));
}

static void dg_rmsnorm(const float *x, const float *w, float eps, int D, float *out) {
    float ss = 0.0f;
    for (int i = 0; i < D; i++) ss += x[i] * x[i];
    float inv = 1.0f / sqrtf(ss / (float)D + eps);
    for (int i = 0; i < D; i++) out[i] = x[i] * inv * w[i];
}

static void dg_apply_rope(float *v, const float *c, const float *s) {
    for (int i = 0; i < DG_HEAD_DIM / 2; i++) {
        float x1 = v[i];
        float x2 = v[i + DG_HEAD_DIM / 2];
        v[i]                   = x1 * c[i] - x2 * s[i];
        v[i + DG_HEAD_DIM / 2] = x2 * c[i] + x1 * s[i];
    }
}

/* Forward pass for T tokens starting at pos0 (T <= DG_PREFILL_TILE).
   Returns greedy argmax token ID for the LAST token (pos0 + T - 1) if want_next_tok != 0. */
static int32_t dg_forward_tile(
    DgEngine *e,
    const DgModel *m,
    const int32_t *toks,
    int T,
    int pos0,
    int ffn_width,
    int want_next_tok
) {
    /* 1. Embedding lookup */
    for (int t = 0; t < T; t++) {
        int32_t id = toks[t];
        if (id < 0 || id >= DG_VOCAB) id = DG_TOK_PAD;
        float sc = m->emb_scales[id];
        const int8_t *ec = m->emb_codes + (size_t)id * DG_D_MODEL;
        float *ht = e->h + (size_t)t * DG_D_MODEL;
        for (int d = 0; d < DG_D_MODEL; d++) ht[d] = sc * (float)ec[d];
    }

    const float attn_scale = 1.0f / sqrtf((float)DG_HEAD_DIM);

    /* 2. 24 Causal Transformer Layers */
    for (int l = 0; l < DG_N_LAYERS; l++) {
        const DgLayer *ly = &m->layers[l];
        uint16_t *kl_base = e->k_cache + (size_t)l * DG_MAX_SEQ * DG_KV_DIM;
        uint16_t *vl_base = e->v_cache + (size_t)l * DG_MAX_SEQ * DG_KV_DIM;

        /* Pre-attention RMSNorm */
        for (int t = 0; t < T; t++) {
            dg_rmsnorm(e->h + (size_t)t * DG_D_MODEL, ly->rms_a, m->rms_eps, DG_D_MODEL,
                       e->xn + (size_t)t * DG_D_MODEL);
        }

        /* Q, K, V projections (separate per-matrix scales) */
        for (int t = 0; t < T; t++) dg_quantize_vec(e->xn + (size_t)t * DG_D_MODEL, ly->sc_q, DG_D_MODEL, &e->qvecs[t]);
        dg_matmul_q8(e->qvecs, T, ly->wt_q, ly->bs_q, DG_D_MODEL, DG_D_MODEL, e->q_buf, DG_D_MODEL, 0);

        for (int t = 0; t < T; t++) dg_quantize_vec(e->xn + (size_t)t * DG_D_MODEL, ly->sc_k, DG_D_MODEL, &e->qvecs[t]);
        dg_matmul_q8(e->qvecs, T, ly->wt_k, ly->bs_k, DG_D_MODEL, DG_KV_DIM, e->k_buf, DG_KV_DIM, 0);

        for (int t = 0; t < T; t++) dg_quantize_vec(e->xn + (size_t)t * DG_D_MODEL, ly->sc_v, DG_D_MODEL, &e->qvecs[t]);
        dg_matmul_q8(e->qvecs, T, ly->wt_v, ly->bs_v, DG_D_MODEL, DG_KV_DIM, e->v_buf, DG_KV_DIM, 0);

        /* Q/K RMSNorm + Split-Half RoPE + Store BF16 KV cache */
        for (int t = 0; t < T; t++) {
            int pos = pos0 + t;
            const float *c = e->cos_tab[pos];
            const float *s = e->sin_tab[pos];
            float *qt = e->q_buf + (size_t)t * DG_D_MODEL;
            float *kt = e->k_buf + (size_t)t * DG_KV_DIM;
            float *vt = e->v_buf + (size_t)t * DG_KV_DIM;
            for (int hd = 0; hd < DG_N_HEADS; hd++) {
                float *qh = qt + hd * DG_HEAD_DIM;
                dg_rmsnorm(qh, ly->rms_q, m->rms_eps, DG_HEAD_DIM, qh);
                dg_apply_rope(qh, c, s);
            }
            uint16_t *kc = kl_base + (size_t)pos * DG_KV_DIM;
            uint16_t *vc = vl_base + (size_t)pos * DG_KV_DIM;
            for (int kvh = 0; kvh < DG_N_KV_HEADS; kvh++) {
                float *kh = kt + kvh * DG_HEAD_DIM;
                dg_rmsnorm(kh, ly->rms_k, m->rms_eps, DG_HEAD_DIM, kh);
                dg_apply_rope(kh, c, s);
                for (int d = 0; d < DG_HEAD_DIM; d++) {
                    kc[kvh * DG_HEAD_DIM + d] = dg_f32_to_bf16(kh[d]);
                    vc[kvh * DG_HEAD_DIM + d] = dg_f32_to_bf16(vt[kvh * DG_HEAD_DIM + d]);
                }
            }
        }

        /* Causal GQA attention (16 Q heads -> 4 KV heads) */
        #if defined(_OPENMP)
        #pragma omp parallel for collapse(2) schedule(static)
        #endif
        for (int t = 0; t < T; t++) {
            for (int hd = 0; hd < DG_N_HEADS; hd++) {
                int pos = pos0 + t;
                int kvh = hd >> 2;
                const float *qh = e->q_buf + (size_t)t * DG_D_MODEL + hd * DG_HEAD_DIM;
                float *oh = e->att + (size_t)t * DG_D_MODEL + hd * DG_HEAD_DIM;
                float scores[DG_MAX_SEQ];
                float max_sc = -1e30f;
                for (int sp = 0; sp <= pos; sp++) {
                    const uint16_t *kc = kl_base + (size_t)sp * DG_KV_DIM + kvh * DG_HEAD_DIM;
                    float dot = 0.0f;
                    for (int d = 0; d < DG_HEAD_DIM; d++) dot += qh[d] * dg_bf16_to_f32(kc[d]);
                    float sc = dot * attn_scale;
                    scores[sp] = sc;
                    if (sc > max_sc) max_sc = sc;
                }
                float sum_exp = 0.0f;
                for (int sp = 0; sp <= pos; sp++) {
                    float ex = expf(scores[sp] - max_sc);
                    scores[sp] = ex;
                    sum_exp += ex;
                }
                float inv_sum = 1.0f / sum_exp;
                for (int d = 0; d < DG_HEAD_DIM; d++) oh[d] = 0.0f;
                for (int sp = 0; sp <= pos; sp++) {
                    float w = scores[sp] * inv_sum;
                    const uint16_t *vc = vl_base + (size_t)sp * DG_KV_DIM + kvh * DG_HEAD_DIM;
                    for (int d = 0; d < DG_HEAD_DIM; d++) oh[d] += w * dg_bf16_to_f32(vc[d]);
                }
            }
        }

        /* O projection + residual */
        for (int t = 0; t < T; t++) dg_quantize_vec(e->att + (size_t)t * DG_D_MODEL, ly->sc_o, DG_D_MODEL, &e->qvecs[t]);
        dg_matmul_q8(e->qvecs, T, ly->wt_o, ly->bs_o, DG_D_MODEL, DG_D_MODEL, e->h, DG_D_MODEL, 1);

        /* Pre-FFN RMSNorm */
        for (int t = 0; t < T; t++) {
            dg_rmsnorm(e->h + (size_t)t * DG_D_MODEL, ly->rms_f, m->rms_eps, DG_D_MODEL,
                       e->xn + (size_t)t * DG_D_MODEL);
        }

        /* MatFormer SwiGLU FFN: slice first ffn_width (1408 or 2816) rows! */
        for (int t = 0; t < T; t++) dg_quantize_vec(e->xn + (size_t)t * DG_D_MODEL, ly->sc_g, DG_D_MODEL, &e->qvecs[t]);
        dg_matmul_q8(e->qvecs, T, ly->wt_g, ly->bs_g, DG_D_MODEL, ffn_width, e->ff_g, DG_D_FF_FULL, 0);

        for (int t = 0; t < T; t++) dg_quantize_vec(e->xn + (size_t)t * DG_D_MODEL, ly->sc_u, DG_D_MODEL, &e->qvecs[t]);
        dg_matmul_q8(e->qvecs, T, ly->wt_u, ly->bs_u, DG_D_MODEL, ffn_width, e->ff_u, DG_D_FF_FULL, 0);

        for (int t = 0; t < T; t++) {
            float *g = e->ff_g + (size_t)t * DG_D_FF_FULL;
            float *u = e->ff_u + (size_t)t * DG_D_FF_FULL;
            for (int j = 0; j < ffn_width; j++) {
                float gv = g[j];
                g[j] = (gv / (1.0f + expf(-gv))) * u[j];
            }
        }

        /* Down projection: lo [0..1407] (+ hi [1408..2815] only if ffn_width == 2816) */
        for (int t = 0; t < T; t++) dg_quantize_vec(e->ff_g + (size_t)t * DG_D_FF_FULL, ly->sc_d, DG_D_FF_HALF, &e->qvecs[t]);
        dg_matmul_q8(e->qvecs, T, ly->wt_d_lo, ly->bs_d_lo, DG_D_FF_HALF, DG_D_MODEL, e->h, DG_D_MODEL, 1);

        if (ffn_width == DG_D_FF_FULL) {
            for (int t = 0; t < T; t++) {
                dg_quantize_vec(e->ff_g + (size_t)t * DG_D_FF_FULL + DG_D_FF_HALF,
                                ly->sc_d + DG_D_FF_HALF, DG_D_FF_HALF, &e->qvecs[t]);
            }
            dg_matmul_q8(e->qvecs, T, ly->wt_d_hi, ly->bs_d_hi, DG_D_FF_HALF, DG_D_MODEL, e->h, DG_D_MODEL, 1);
        }
    }

    if (!want_next_tok) return -1;

    /* 3. Final RMSNorm + Tied Embedding LM Head greedy argmax (last token only) */
    dg_rmsnorm(e->h + (size_t)(T - 1) * DG_D_MODEL, m->final_norm, m->rms_eps, DG_D_MODEL, e->xn);
    DgQuantVec qh;
    dg_quantize_vec(e->xn, NULL, DG_D_MODEL, &qh);

    float   best_val = -1e30f;
    int32_t best_id  = DG_TOK_SEP;

    /* Partition 32,768 vocab into 32 chunks of 1,024 for lock-free parallel argmax */
    float   c_val[32];
    int32_t c_id[32];
#if defined(__APPLE__)
    float   *cv_p = c_val;
    int32_t *ci_p = c_id;
    const DgQuantVec *qh_p = &qh;
    dispatch_apply(32, dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^(size_t c_idx) {
        int v0 = (int)c_idx * 1024;
        float bv = -1e30f;
        int32_t bi = v0;
        for (int v = v0; v < v0 + 1024; v++) {
            float sc = m->emb_scales[v];
            float lg = sc * dg_dot_row_q8(qh_p, m->emb_codes + (size_t)v * DG_D_MODEL,
                                          m->emb_bsum + (size_t)v * (DG_D_MODEL / DG_BLK), DG_D_MODEL);
            if (lg > bv) { bv = lg; bi = v; }
        }
        cv_p[c_idx] = bv;
        ci_p[c_idx] = bi;
    });
#else
    #if defined(_OPENMP)
    #pragma omp parallel for schedule(static)
    #endif
    for (int c = 0; c < 32; c++) {
        int v0 = c * 1024;
        float bv = -1e30f;
        int32_t bi = v0;
#if defined(__AVX2__)
        for (int v = v0; v < v0 + 1024; v += 4) {
            float l4[4];
            dg_dot_4rows_q8_avx(&qh,
                m->emb_codes + (size_t)(v + 0) * DG_D_MODEL, m->emb_bsum + (size_t)(v + 0) * (DG_D_MODEL / DG_BLK),
                m->emb_codes + (size_t)(v + 1) * DG_D_MODEL, m->emb_bsum + (size_t)(v + 1) * (DG_D_MODEL / DG_BLK),
                m->emb_codes + (size_t)(v + 2) * DG_D_MODEL, m->emb_bsum + (size_t)(v + 2) * (DG_D_MODEL / DG_BLK),
                m->emb_codes + (size_t)(v + 3) * DG_D_MODEL, m->emb_bsum + (size_t)(v + 3) * (DG_D_MODEL / DG_BLK),
                DG_D_MODEL, l4);
            for (int k = 0; k < 4; k++) {
                float lg = m->emb_scales[v + k] * l4[k];
                if (lg > bv) { bv = lg; bi = v + k; }
            }
        }
#else
        for (int v = v0; v < v0 + 1024; v++) {
            float sc = m->emb_scales[v];
            float lg = sc * dg_dot_row_q8(&qh, m->emb_codes + (size_t)v * DG_D_MODEL,
                                          m->emb_bsum + (size_t)v * (DG_D_MODEL / DG_BLK), DG_D_MODEL);
            if (lg > bv) { bv = lg; bi = v; }
        }
#endif
        c_val[c] = bv;
        c_id[c]  = bi;
    }
#endif
    for (int c = 0; c < 32; c++) {
        if (c_val[c] > best_val) { best_val = c_val[c]; best_id = c_id[c]; }
    }
    return best_id;
}

typedef struct {
    int    prompt_tokens;
    int    output_tokens;
    double prefill_ms;
    double decode_ms;
    double total_ms;
} DgGenStats;

static double dg_now_ms(void);

static int dg_generate(
    DgEngine *e,
    const DgModel *m,
    const int32_t *prompt,
    int prompt_len,
    int max_new_tokens,
    int max_seq_cap,
    int ffn_width,
    int32_t *out_toks,
    DgGenStats *stats
) {
    double t0 = dg_now_ms();
    if (prompt_len <= 0 || prompt_len >= max_seq_cap) return 0;
    if (max_seq_cap > DG_MAX_SEQ) max_seq_cap = DG_MAX_SEQ;

    int32_t next_tok = DG_TOK_SEP;
    int pos = 0;
    while (pos < prompt_len) {
        int chunk = prompt_len - pos;
        if (chunk > DG_PREFILL_TILE) chunk = DG_PREFILL_TILE;
        int is_last = (pos + chunk == prompt_len);
        next_tok = dg_forward_tile(e, m, prompt + pos, chunk, pos, ffn_width, is_last);
        pos += chunk;
    }
    double t1 = dg_now_ms();

    int n_out = 0;
    while (n_out < max_new_tokens && pos < max_seq_cap) {
        if (next_tok == DG_TOK_SEP || next_tok == DG_TOK_PAD) break;
        out_toks[n_out++] = next_tok;
        if (n_out >= max_new_tokens || pos + 1 >= max_seq_cap) break;
        next_tok = dg_forward_tile(e, m, &next_tok, 1, pos, ffn_width, 1);
        pos += 1;
    }
    double t2 = dg_now_ms();

    if (stats) {
        stats->prompt_tokens = prompt_len;
        stats->output_tokens = n_out;
        stats->prefill_ms    = t1 - t0;
        stats->decode_ms     = t2 - t1;
        stats->total_ms      = t2 - t0;
    }
    return n_out;
}

static const char *dg_backend_name(void) {
#if defined(__AVXVNNI__)
    return "x86_64-avx-vnni-openmp";
#elif defined(__AVX2__)
    return "x86_64-avx2-openmp";
#elif defined(__ARM_FEATURE_DOTPROD)
    return "arm64-neon-dotprod-gcd";
#else
    return "cpu-scalar";
#endif
}

static double dg_rss_mb(void) {
#if defined(__APPLE__)
    struct mach_task_basic_info info;
    mach_msg_type_number_t count = MACH_TASK_BASIC_INFO_COUNT;
    if (task_info(mach_task_self(), MACH_TASK_BASIC_INFO, (task_info_t)&info, &count) == KERN_SUCCESS) {
        return (double)info.resident_size / (1024.0 * 1024.0);
    }
    return 0.0;
#else
    FILE *f = fopen("/proc/self/statm", "r");
    if (!f) return 0.0;
    unsigned long size = 0, resident = 0;
    if (fscanf(f, "%lu %lu", &size, &resident) == 2) {
        fclose(f);
        return (double)resident * (double)sysconf(_SC_PAGESIZE) / (1024.0 * 1024.0);
    }
    fclose(f);
    return 0.0;
#endif
}

#endif /* PSIONIC_DRAGOON_MODEL_H */
