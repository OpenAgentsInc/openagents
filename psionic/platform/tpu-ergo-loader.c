/* Firm reason: 5 (pure-C11 streaming safetensors shard reader and TP-sharded PJRT
   uploader for Amazon-FMR/Ergo onto Cloud TPU devices; zero Python; matches exact
   tensor names, layouts, and TP sharding rules from psionic/lib/tpu/ergo-graph.coax
   and psionic/platform/ergo-tp16-fast.cu). */
#define _POSIX_C_SOURCE 200809L
#include "tpu-ergo-loader.h"

#include <errno.h>
#include <fcntl.h>
#include <math.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <unistd.h>

static void loader_err(char *buf, size_t cap, const char *fmt, ...) {
    if (!buf || cap == 0) return;
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(buf, cap, fmt, ap);
    va_end(ap);
}

static void precompute_residual_gate_bytes(const uint8_t *weight_bytes, size_t n,
                                           float *out_bg, float *out_rg) {
    for (size_t i = 0; i < n; i++) {
        float wf = 0.0f;
        memcpy(&wf, weight_bytes + i * sizeof(float), sizeof(float));
        double w = (double)wf;
        double bg = (w >= 0.0) ? (1.0 / (1.0 + exp(-w))) : (exp(w) / (1.0 + exp(w)));
        double sp = (w > 40.0) ? w : ((w < -40.0) ? exp(w) : log1p(exp(w)));
        double rg = sqrt(1.0 + bg) * exp(-0.5 * sp);
        out_bg[i] = (float)bg;
        out_rg[i] = (float)rg;
    }
}

void pt_ergo_precompute_residual_gate(const float *weight, size_t n,
                                      float *out_bg, float *out_rg) {
    precompute_residual_gate_bytes((const uint8_t *)weight, n, out_bg, out_rg);
}

void pt_ergo_precompute_rope(int64_t max_seq, int64_t head_dim, double rope_theta,
                             float *out_cos, float *out_sin) {
    int64_t hd = head_dim / 2;
    double theta = (rope_theta > 0.0) ? rope_theta : 1000000.0;
    double log_theta = log(theta);
    double *inv_freq = (double *)malloc((size_t)hd * sizeof(double));
    if (!inv_freq) return;
    for (int64_t i = 0; i < hd; i++) {
        inv_freq[i] = exp(-log_theta * ((double)(2 * i) / (double)head_dim));
    }
    for (int64_t pos = 0; pos < max_seq; pos++) {
        for (int64_t i = 0; i < hd; i++) {
            double ang = (double)pos * inv_freq[i];
            out_cos[(size_t)pos * (size_t)hd + (size_t)i] = (float)cos(ang);
            out_sin[(size_t)pos * (size_t)hd + (size_t)i] = (float)sin(ang);
        }
    }
    free(inv_freq);
}

/* ---- Bounded mmap Safetensors Shard Reader ---- */

typedef struct {
    int fd;
    size_t file_size;
    size_t data_size;
    const uint8_t *base;
    const uint8_t *data;
    char *header;
    size_t header_len;
} StShard;

static bool st_shard_open(StShard *s, const char *path, char *err, size_t err_cap) {
    memset(s, 0, sizeof *s);
    s->fd = open(path, O_RDONLY);
    if (s->fd < 0) {
        loader_err(err, err_cap, "open(%s) failed: %s", path, strerror(errno));
        return false;
    }
    struct stat st;
    if (fstat(s->fd, &st) < 0 || st.st_size < 10) {
        loader_err(err, err_cap, "invalid safetensors file size: %s", path);
        close(s->fd);
        s->fd = -1;
        return false;
    }
    s->file_size = (size_t)st.st_size;
    void *p = mmap(NULL, s->file_size, PROT_READ, MAP_PRIVATE, s->fd, 0);
    if (p == MAP_FAILED) {
        loader_err(err, err_cap, "mmap(%s) failed: %s", path, strerror(errno));
        close(s->fd);
        s->fd = -1;
        return false;
    }
    s->base = (const uint8_t *)p;
    uint64_t hlen = 0;
    memcpy(&hlen, s->base, 8);
    if (hlen == 0 || hlen > (uint64_t)(s->file_size - 8) || hlen > (64ULL * 1024ULL * 1024ULL)) {
        loader_err(err, err_cap, "corrupt safetensors header length %llu in %s",
                   (unsigned long long)hlen, path);
        munmap((void *)s->base, s->file_size);
        close(s->fd);
        memset(s, 0, sizeof *s);
        s->fd = -1;
        return false;
    }
    s->header = (char *)malloc((size_t)hlen + 1);
    if (!s->header) {
        loader_err(err, err_cap, "oom allocating safetensors header");
        munmap((void *)s->base, s->file_size);
        close(s->fd);
        memset(s, 0, sizeof *s);
        s->fd = -1;
        return false;
    }
    memcpy(s->header, s->base + 8, (size_t)hlen);
    s->header[hlen] = '\0';
    s->header_len = (size_t)hlen;
    s->data = s->base + 8 + hlen;
    s->data_size = s->file_size - 8 - (size_t)hlen;
    return true;
}

static void st_shard_close(StShard *s) {
    if (s->base) munmap((void *)s->base, s->file_size);
    if (s->fd >= 0) close(s->fd);
    free(s->header);
    memset(s, 0, sizeof *s);
    s->fd = -1;
}

static const void *st_shard_tensor(const StShard *s, const char *name,
                                   const char *expect_dtype, size_t expect_bytes,
                                   char *err, size_t err_cap) {
    char key[256];
    int kn = snprintf(key, sizeof key, "\"%s\"", name);
    if (kn <= 0 || (size_t)kn >= sizeof key) {
        loader_err(err, err_cap, "tensor name too long: %s", name);
        return NULL;
    }
    const char *p = strstr(s->header, key);
    if (!p) {
        loader_err(err, err_cap, "missing tensor \"%s\"", name);
        return NULL;
    }
    const char *obj = strchr(p + kn, '{');
    if (!obj) {
        loader_err(err, err_cap, "malformed metadata for tensor \"%s\"", name);
        return NULL;
    }
    const char *obj_end = strchr(obj, '}');
    if (!obj_end) {
        loader_err(err, err_cap, "unterminated metadata object for \"%s\"", name);
        return NULL;
    }
    if (expect_dtype) {
        char dt_key[64];
        snprintf(dt_key, sizeof dt_key, "\"%s\"", expect_dtype);
        const char *dtp = strstr(obj, "\"dtype\"");
        if (!dtp || dtp > obj_end) {
            loader_err(err, err_cap, "missing dtype for \"%s\"", name);
            return NULL;
        }
        const char *dtv = strstr(dtp, dt_key);
        if (!dtv || dtv > obj_end) {
            loader_err(err, err_cap, "dtype mismatch for \"%s\" (expected %s)", name, expect_dtype);
            return NULL;
        }
    }
    const char *off = strstr(obj, "\"data_offsets\"");
    if (!off || off > obj_end) {
        loader_err(err, err_cap, "missing data_offsets for \"%s\"", name);
        return NULL;
    }
    const char *br = strchr(off, '[');
    if (!br || br > obj_end) {
        loader_err(err, err_cap, "malformed data_offsets for \"%s\"", name);
        return NULL;
    }
    char *endp = NULL;
    unsigned long long start = strtoull(br + 1, &endp, 10);
    if (!endp || endp == br + 1) {
        loader_err(err, err_cap, "bad start offset for \"%s\"", name);
        return NULL;
    }
    while (*endp == ' ' || *endp == ',') endp++;
    char *endp2 = NULL;
    unsigned long long stop = strtoull(endp, &endp2, 10);
    if (!endp2 || endp2 == endp || stop < start || stop > (unsigned long long)s->data_size) {
        loader_err(err, err_cap, "out-of-bounds offsets [%llu, %llu] for \"%s\" (data_size=%zu)",
                   start, stop, name, s->data_size);
        return NULL;
    }
    size_t got_bytes = (size_t)(stop - start);
    if (expect_bytes > 0 && got_bytes != expect_bytes) {
        loader_err(err, err_cap, "byte size mismatch for \"%s\": got %zu, expected %zu",
                   name, got_bytes, expect_bytes);
        return NULL;
    }
    return s->data + start;
}

/* ---- Sharding / Transpose Helpers ---- */

static int64_t cfg_kvh_local(const PtErgoLoaderConfig *c) {
    if (c->kv_heads < 1 || c->tp_ways < 1) return 0;
    if (c->tp_ways <= c->kv_heads) {
        return (c->kv_heads % c->tp_ways == 0) ? (c->kv_heads / c->tp_ways) : 0;
    }
    return (c->tp_ways % c->kv_heads == 0) ? 1 : 0;
}

static bool cfg_valid(const PtErgoLoaderConfig *c, char *err, size_t err_cap) {
    if (!c) { loader_err(err, err_cap, "NULL loader config"); return false; }
    if (c->n_layers < 2 || c->n_layers > 64) { loader_err(err, err_cap, "n_layers must be 2..64"); return false; }
    if (c->hidden < 32 || c->hidden % 32 != 0 || c->moe_inter < 32 || c->moe_inter % 32 != 0) {
        loader_err(err, err_cap, "hidden and moe_inter must be positive multiples of 32");
        return false;
    }
    if (c->q_heads < 1 || c->kv_heads < 1 || c->head_dim < 2 || c->head_dim % 2 != 0 ||
        c->dense_inter < 1 || c->shared_inter < 1 || c->experts < 1 || c->vocab < 1 ||
        c->local_window < 1 || c->global_every < 2 || c->max_global_seq < 1) {
        loader_err(err, err_cap, "invalid model dimensions");
        return false;
    }
    if (c->tp_ways < 1 || c->tp_ways > 64 ||
        c->q_heads % c->kv_heads != 0 || c->q_heads % c->tp_ways != 0 ||
        cfg_kvh_local(c) < 1 ||
        (c->q_heads / c->tp_ways) % cfg_kvh_local(c) != 0 ||
        c->hidden % c->tp_ways != 0 || c->dense_inter % c->tp_ways != 0 ||
        c->moe_inter % c->tp_ways != 0 || c->shared_inter % c->tp_ways != 0 ||
        c->vocab % c->tp_ways != 0) {
        loader_err(err, err_cap, "invalid TP divisibility for tp_ways=%lld", (long long)c->tp_ways);
        return false;
    }
    return true;
}

static void slice_wqkv_for_rank(const uint8_t *wqkv, uint16_t *dst,
                                const PtErgoLoaderConfig *c, int64_t rank) {
    int64_t h = c->hidden;
    int64_t d = c->head_dim;
    int64_t q_dim = c->q_heads * d;
    int64_t kv_dim = c->kv_heads * d;
    int64_t q_loc = (c->q_heads / c->tp_ways) * d;
    int64_t kvh_loc = cfg_kvh_local(c);
    int64_t kv_loc = kvh_loc * d;
    int64_t kv_rank = (c->tp_ways <= c->kv_heads) ? rank : (rank / (c->tp_ways / c->kv_heads));

    memcpy(dst,
           wqkv + (size_t)rank * (size_t)q_loc * (size_t)h * 2,
           (size_t)q_loc * (size_t)h * 2);
    memcpy(dst + (size_t)q_loc * (size_t)h,
           wqkv + (size_t)(q_dim + kv_rank * kv_loc) * (size_t)h * 2,
           (size_t)kv_loc * (size_t)h * 2);
    memcpy(dst + (size_t)(q_loc + kv_loc) * (size_t)h,
           wqkv + (size_t)(q_dim + kv_dim + kv_rank * kv_loc) * (size_t)h * 2,
           (size_t)kv_loc * (size_t)h * 2);
}

static void slice_bf16_cols(const uint8_t *src, uint16_t *dst,
                            int64_t rows, int64_t full_cols,
                            int64_t col0, int64_t sub_cols) {
    for (int64_t r = 0; r < rows; r++) {
        memcpy(dst + (size_t)r * (size_t)sub_cols,
               src + ((size_t)r * (size_t)full_cols + (size_t)col0) * 2,
               (size_t)sub_cols * 2);
    }
}

/* Transpose [in_dim, full_out] -> [sub_out, in_dim] taking output columns [out0, out0+sub_out). */
static void transpose_bf16_out_slice(const uint8_t *src, uint16_t *dst,
                                     int64_t in_dim, int64_t full_out,
                                     int64_t out0, int64_t sub_out) {
    for (int64_t i = 0; i < in_dim; i++) {
        const uint8_t *row = src + ((size_t)i * (size_t)full_out + (size_t)out0) * 2;
        for (int64_t o = 0; o < sub_out; o++) {
            uint16_t v = 0;
            memcpy(&v, row + (size_t)o * 2, 2);
            dst[(size_t)o * (size_t)in_dim + (size_t)i] = v;
        }
    }
}

static PtStatus upload_rep_counted(PtErgoModel *m, int slot, size_t tp,
                                   const void *data, PJRT_Buffer_Type dt,
                                   const int64_t *dims, size_t ndims, size_t elem_bytes) {
    size_t cnt = 1;
    for (size_t i = 0; i < ndims; i++) cnt *= (size_t)dims[i];
    size_t total = cnt * elem_bytes;
    void *aligned_copy = NULL;
    const void *src = data;
    if ((((uintptr_t)data) & 7u) != 0 && total > 0) {
        aligned_copy = malloc(total);
        if (!aligned_copy) return PT_MEMORY;
        memcpy(aligned_copy, data, total);
        src = aligned_copy;
    }
    PtStatus st = pt_upload_replicated(tp, src, dt, dims, ndims, &m->slots[slot]);
    free(aligned_copy);
    if (st != PT_OK) return st;
    m->bytes_per_device += total;
    return PT_OK;
}

static PtStatus upload_sharded_counted(PtErgoModel *m, int slot, size_t tp,
                                       const void *const *shards, PJRT_Buffer_Type dt,
                                       const int64_t *dims, size_t ndims, size_t elem_bytes) {
    size_t cnt = 1;
    for (size_t i = 0; i < ndims; i++) cnt *= (size_t)dims[i];
    size_t total = cnt * elem_bytes;
    void *aligned_copies[64] = {0};
    const void *aligned_ptrs[64] = {0};
    if (tp > 64) return PT_ARGUMENT;
    for (size_t r = 0; r < tp; r++) {
        if ((((uintptr_t)shards[r]) & 7u) != 0 && total > 0) {
            aligned_copies[r] = malloc(total);
            if (!aligned_copies[r]) {
                for (size_t j = 0; j < r; j++) free(aligned_copies[j]);
                return PT_MEMORY;
            }
            memcpy(aligned_copies[r], shards[r], total);
            aligned_ptrs[r] = aligned_copies[r];
        } else {
            aligned_ptrs[r] = shards[r];
        }
    }
    PtStatus st = pt_upload_sharded(tp, aligned_ptrs, dt, dims, ndims, &m->slots[slot]);
    for (size_t r = 0; r < tp; r++) free(aligned_copies[r]);
    if (st != PT_OK) return st;
    m->bytes_per_device += total;
    return PT_OK;
}

static void free_shard_ptrs(void **ptrs, size_t n) {
    if (!ptrs) return;
    for (size_t i = 0; i < n; i++) free(ptrs[i]);
    free(ptrs);
}

static void **alloc_shard_ptrs(size_t n, size_t bytes_each) {
    void **ptrs = (void **)calloc(n, sizeof(void *));
    if (!ptrs) return NULL;
    for (size_t i = 0; i < n; i++) {
        ptrs[i] = malloc(bytes_each ? bytes_each : 1);
        if (!ptrs[i]) {
            free_shard_ptrs(ptrs, n);
            return NULL;
        }
    }
    return ptrs;
}

PtStatus pt_ergo_reset_kv_caches(PtErgoModel *model) {
    if (!model) return PT_ARGUMENT;
    const PtErgoLoaderConfig *c = &model->cfg;
    size_t tp = (size_t)c->tp_ways;
    int64_t n_glob = c->n_layers / c->global_every;
    int64_t n_loc = c->n_layers - n_glob;
    int64_t n_gslot = n_glob > 0 ? n_glob : 1;
    int64_t kvh = cfg_kvh_local(c);
    int64_t d = c->head_dim;

    int64_t d_loc[4] = {n_loc, c->local_window, kvh, d};
    int64_t d_glb[4] = {n_gslot, c->max_global_seq, kvh, d};
    size_t loc_bytes = (size_t)n_loc * (size_t)c->local_window * (size_t)kvh * (size_t)d * sizeof(float);
    size_t glb_bytes = (size_t)n_gslot * (size_t)c->max_global_seq * (size_t)kvh * (size_t)d * sizeof(float);
    size_t max_bytes = loc_bytes > glb_bytes ? loc_bytes : glb_bytes;

    void *zeros = calloc(1, max_bytes ? max_bytes : 1);
    if (!zeros) return PT_MEMORY;

    for (int s = PT_ERGO_ARG_K_LOCAL; s <= PT_ERGO_ARG_V_GLOBAL; s++) {
        (void)pt_replicated_destroy(&model->slots[s]);
    }
    PtStatus st = pt_upload_replicated(tp, zeros, PJRT_Buffer_Type_F32, d_loc, 4, &model->slots[PT_ERGO_ARG_K_LOCAL]);
    if (st == PT_OK) st = pt_upload_replicated(tp, zeros, PJRT_Buffer_Type_F32, d_loc, 4, &model->slots[PT_ERGO_ARG_V_LOCAL]);
    if (st == PT_OK) st = pt_upload_replicated(tp, zeros, PJRT_Buffer_Type_F32, d_glb, 4, &model->slots[PT_ERGO_ARG_K_GLOBAL]);
    if (st == PT_OK) st = pt_upload_replicated(tp, zeros, PJRT_Buffer_Type_F32, d_glb, 4, &model->slots[PT_ERGO_ARG_V_GLOBAL]);
    free(zeros);
    return st;
}

PtStatus pt_ergo_model_destroy(PtErgoModel *model) {
    if (!model) return PT_OK;
    PtStatus first = PT_OK;
    for (int i = 0; i < PT_ERGO_NUM_ARGS; i++) {
        PtStatus st = pt_replicated_destroy(&model->slots[i]);
        if (first == PT_OK && st != PT_OK) first = st;
    }
    memset(model, 0, sizeof *model);
    return first;
}

static PtStatus load_stacked_mxfp4_slot(PtErgoModel *m, const char *model_dir,
                                        int slot, const char *tensor_suffix,
                                        int64_t local_rows, int64_t full_rows,
                                        int64_t row_bytes, char *err, size_t err_cap) {
    const PtErgoLoaderConfig *c = &m->cfg;
    size_t tp = (size_t)c->tp_ways;
    int64_t M = c->n_layers - 1;
    int64_t E = c->experts;
    int total_shards = (int)(c->n_layers + 1);
    size_t exp_slice_bytes = (size_t)local_rows * (size_t)row_bytes;
    size_t layer_local_bytes = (size_t)E * exp_slice_bytes;
    size_t full_layer_bytes = (size_t)E * (size_t)full_rows * (size_t)row_bytes;
    size_t dev_total_bytes = (size_t)M * layer_local_bytes;

    PtStatus st = pt_replicated_alloc(tp, &m->slots[slot]);
    if (st != PT_OK) return st;

    /* Stream ONE device at a time across shards 3..n_layers+1 so peak host RAM stays
       bounded to a single device's shard instead of tp_ways * device_bytes. */
    uint8_t *dev_buf = (uint8_t *)malloc(dev_total_bytes ? dev_total_bytes : 1);
    if (!dev_buf) {
        loader_err(err, err_cap, "oom allocating %zu B for %s", dev_total_bytes, tensor_suffix);
        return PT_MEMORY;
    }

    int64_t dims[4] = {M, E, local_rows, row_bytes};
    char path[1024];
    char tname[160];
    for (size_t r = 0; r < tp; r++) {
        for (int64_t mi = 0; mi < M; mi++) {
            int64_t layer = mi + 1;
            snprintf(path, sizeof path, "%s/model-%05d-of-%05d.safetensors",
                     model_dir, (int)(layer + 2), total_shards);
            StShard sh;
            if (!st_shard_open(&sh, path, err, err_cap)) {
                free(dev_buf);
                return PT_DEVICE;
            }
            snprintf(tname, sizeof tname, "layers.%lld.feed_forward.%s",
                     (long long)layer, tensor_suffix);
            const uint8_t *src = (const uint8_t *)st_shard_tensor(&sh, tname, "U8", full_layer_bytes, err, err_cap);
            if (!src) {
                st_shard_close(&sh);
                free(dev_buf);
                return PT_ARGUMENT;
            }
            uint8_t *dst_layer = dev_buf + (size_t)mi * layer_local_bytes;
            for (int64_t e = 0; e < E; e++) {
                memcpy(dst_layer + (size_t)e * exp_slice_bytes,
                       src + ((size_t)e * (size_t)full_rows + r * (size_t)local_rows) * (size_t)row_bytes,
                       exp_slice_bytes);
            }
            st_shard_close(&sh);
        }
        st = pt_upload_buffer((int)r, dev_buf, PJRT_Buffer_Type_U8, dims, 4, &m->slots[slot].dev[r]);
        if (st != PT_OK) {
            loader_err(err, err_cap, "pt_upload_buffer(%s, dev=%zu) failed: %s", tensor_suffix, r, pt_log());
            free(dev_buf);
            return st;
        }
    }
    free(dev_buf);
    m->bytes_per_device += dev_total_bytes;
    return PT_OK;
}

PtStatus pt_ergo_load_safetensors(const char *model_dir, const PtErgoLoaderConfig *cfg,
                                  PtErgoModel *out, char *err_buf, size_t err_cap) {
    if (!model_dir || !out) return PT_ARGUMENT;
    if (err_buf && err_cap > 0) err_buf[0] = '\0';
    memset(out, 0, sizeof *out);
    if (!cfg_valid(cfg, err_buf, err_cap)) return PT_ARGUMENT;
    if ((int64_t)pt_addressable_device_count() < cfg->tp_ways) {
        loader_err(err_buf, err_cap, "need %lld addressable TPU devices, have %d",
                   (long long)cfg->tp_ways, pt_addressable_device_count());
        return PT_ABSENT;
    }

    double t0 = pt_seconds();
    out->cfg = *cfg;
    if (out->cfg.rope_theta <= 0.0) out->cfg.rope_theta = 1000000.0;

    const PtErgoLoaderConfig *c = &out->cfg;
    size_t tp = (size_t)c->tp_ways;
    int64_t h = c->hidden;
    int64_t d = c->head_dim;
    int64_t hd = d / 2;
    int64_t q_dim = c->q_heads * d;
    int64_t kv_dim = c->kv_heads * d;
    int64_t q_loc = (c->q_heads / c->tp_ways) * d;
    int64_t kvh_loc = cfg_kvh_local(c);
    int64_t kv_loc = kvh_loc * d;
    int64_t qkv_loc = q_loc + 2 * kv_loc;
    int64_t dl = c->dense_inter / c->tp_ways;
    int64_t h_loc = h / c->tp_ways;
    int64_t moe_loc = c->moe_inter / c->tp_ways;
    int64_t sh_loc = c->shared_inter / c->tp_ways;
    int64_t vl = c->vocab / c->tp_ways;
    int64_t E = c->experts;
    int64_t M = c->n_layers - 1;
    int total_shards = (int)(c->n_layers + 1);

    PtStatus st = PT_OK;
    char path[1024];
    char tname[160];

    /* 1. Precomputed RoPE cos/sin tables [max_global_seq, head_dim/2] */
    {
        size_t rn = (size_t)c->max_global_seq * (size_t)hd;
        float *rc = (float *)malloc(rn * sizeof(float));
        float *rs = (float *)malloc(rn * sizeof(float));
        if (!rc || !rs) { free(rc); free(rs); goto fail_mem; }
        pt_ergo_precompute_rope(c->max_global_seq, d, c->rope_theta, rc, rs);
        int64_t dr[2] = {c->max_global_seq, hd};
        st = upload_rep_counted(out, PT_ERGO_ARG_ROPE_COS, tp, rc, PJRT_Buffer_Type_F32, dr, 2, 4);
        if (st == PT_OK) st = upload_rep_counted(out, PT_ERGO_ARG_ROPE_SIN, tp, rs, PJRT_Buffer_Type_F32, dr, 2, 4);
        free(rc);
        free(rs);
        if (st != PT_OK) goto fail_status;
    }

    /* 2. Zero-initialized KV caches (slots 4..7) */
    st = pt_ergo_reset_kv_caches(out);
    if (st != PT_OK) goto fail_status;
    {
        int64_t ng = c->n_layers / c->global_every;
        int64_t nl = c->n_layers - ng;
        int64_t ngs = ng > 0 ? ng : 1;
        out->bytes_per_device += 2 * (size_t)nl * (size_t)c->local_window * (size_t)kvh_loc * (size_t)d * 4;
        out->bytes_per_device += 2 * (size_t)ngs * (size_t)c->max_global_seq * (size_t)kvh_loc * (size_t)d * 4;
    }

    /* 3. Shard 1: tok_embeddings.weight, norm.weight, output.weight */
    {
        StShard s1;
        snprintf(path, sizeof path, "%s/model-00001-of-%05d.safetensors", model_dir, total_shards);
        if (!st_shard_open(&s1, path, err_buf, err_cap)) { st = PT_DEVICE; goto fail_status; }

        const uint8_t *emb = (const uint8_t *)st_shard_tensor(&s1, "tok_embeddings.weight", "F32",
                                                              (size_t)c->vocab * (size_t)h * 4, err_buf, err_cap);
        const uint8_t *fn = (const uint8_t *)st_shard_tensor(&s1, "norm.weight", "F32",
                                                             (size_t)h * 4, err_buf, err_cap);
        const uint8_t *lm = (const uint8_t *)st_shard_tensor(&s1, "output.weight", "BF16",
                                                             (size_t)c->vocab * (size_t)h * 2, err_buf, err_cap);
        if (!emb || !fn || !lm) { st_shard_close(&s1); st = PT_ARGUMENT; goto fail_status; }

        const void *emb_ptrs[64];
        const void *lm_ptrs[64];
        for (size_t r = 0; r < tp; r++) {
            emb_ptrs[r] = emb + r * (size_t)vl * (size_t)h * 4;
            lm_ptrs[r] = lm + r * (size_t)vl * (size_t)h * 2;
        }
        int64_t d_vlh[2] = {vl, h};
        int64_t d_h[1] = {h};
        st = upload_sharded_counted(out, PT_ERGO_ARG_TOK_EMB, tp, emb_ptrs, PJRT_Buffer_Type_F32, d_vlh, 2, 4);
        if (st == PT_OK) st = upload_rep_counted(out, PT_ERGO_ARG_FINAL_NORM, tp, fn, PJRT_Buffer_Type_F32, d_h, 1, 4);
        if (st == PT_OK) st = upload_sharded_counted(out, PT_ERGO_ARG_LM_HEAD, tp, lm_ptrs, PJRT_Buffer_Type_BF16, d_vlh, 2, 2);
        st_shard_close(&s1);
        if (st != PT_OK) goto fail_status;
    }

    /* 4. Shard 2: Layer 0 Dense (12 safetensors -> 14 slots including precomputed bg/rg) */
    {
        StShard s2;
        snprintf(path, sizeof path, "%s/model-00002-of-%05d.safetensors", model_dir, total_shards);
        if (!st_shard_open(&s2, path, err_buf, err_cap)) { st = PT_DEVICE; goto fail_status; }

        const uint8_t *an = (const uint8_t *)st_shard_tensor(&s2, "layers.0.attention_norm.weight", "F32", (size_t)h * 4, err_buf, err_cap);
        const uint8_t *wqkv = (const uint8_t *)st_shard_tensor(&s2, "layers.0.attention.wqkv.weight", "BF16", (size_t)(q_dim + 2 * kv_dim) * (size_t)h * 2, err_buf, err_cap);
        const uint8_t *qn = (const uint8_t *)st_shard_tensor(&s2, "layers.0.attention.q_norm.weight", "F32", (size_t)d * 4, err_buf, err_cap);
        const uint8_t *kn = (const uint8_t *)st_shard_tensor(&s2, "layers.0.attention.k_norm.weight", "F32", (size_t)d * 4, err_buf, err_cap);
        const uint8_t *wo = (const uint8_t *)st_shard_tensor(&s2, "layers.0.attention.wo.weight", "BF16", (size_t)h * (size_t)q_dim * 2, err_buf, err_cap);
        const uint8_t *pan = (const uint8_t *)st_shard_tensor(&s2, "layers.0.post_attention_norm.weight", "F32", (size_t)h * 4, err_buf, err_cap);
        const uint8_t *pars = (const uint8_t *)st_shard_tensor(&s2, "layers.0.post_attention_residual.scale", "F32", (size_t)h * 4, err_buf, err_cap);
        const uint8_t *fn = (const uint8_t *)st_shard_tensor(&s2, "layers.0.ffn_norm.weight", "F32", (size_t)h * 4, err_buf, err_cap);
        const uint8_t *up = (const uint8_t *)st_shard_tensor(&s2, "layers.0.feed_forward.up.weight", "BF16", (size_t)c->dense_inter * (size_t)h * 2, err_buf, err_cap);
        const uint8_t *dn = (const uint8_t *)st_shard_tensor(&s2, "layers.0.feed_forward.down.weight", "BF16", (size_t)h * (size_t)c->dense_inter * 2, err_buf, err_cap);
        const uint8_t *pfn = (const uint8_t *)st_shard_tensor(&s2, "layers.0.post_ffn_norm.weight", "F32", (size_t)h * 4, err_buf, err_cap);
        const uint8_t *pfrs = (const uint8_t *)st_shard_tensor(&s2, "layers.0.post_ffn_residual.scale", "F32", (size_t)h * 4, err_buf, err_cap);
        if (!an || !wqkv || !qn || !kn || !wo || !pan || !pars || !fn || !up || !dn || !pfn || !pfrs) {
            st_shard_close(&s2);
            st = PT_ARGUMENT;
            goto fail_status;
        }

        float *bg = (float *)malloc((size_t)h * 4);
        float *rg = (float *)malloc((size_t)h * 4);
        void **qkv_s = alloc_shard_ptrs(tp, (size_t)qkv_loc * (size_t)h * 2);
        void **wo_s = alloc_shard_ptrs(tp, (size_t)h * (size_t)q_loc * 2);
        void **dn_s = alloc_shard_ptrs(tp, (size_t)h * (size_t)dl * 2);
        if (!bg || !rg || !qkv_s || !wo_s || !dn_s) {
            free(bg); free(rg); free_shard_ptrs(qkv_s, tp); free_shard_ptrs(wo_s, tp); free_shard_ptrs(dn_s, tp);
            st_shard_close(&s2);
            goto fail_mem;
        }

        const void *up_ptrs[64];
        for (size_t r = 0; r < tp; r++) {
            slice_wqkv_for_rank(wqkv, (uint16_t *)qkv_s[r], c, (int64_t)r);
            slice_bf16_cols(wo, (uint16_t *)wo_s[r], h, q_dim, (int64_t)r * q_loc, q_loc);
            up_ptrs[r] = up + r * (size_t)dl * (size_t)h * 2;
            slice_bf16_cols(dn, (uint16_t *)dn_s[r], h, c->dense_inter, (int64_t)r * dl, dl);
        }

        int64_t d_h[1] = {h}, d_d[1] = {d};
        int64_t d_qkv[2] = {qkv_loc, h}, d_wo[2] = {h, q_loc};
        int64_t d_up[2] = {dl, h}, d_dn[2] = {h, dl};

        st = upload_rep_counted(out, PT_ERGO_ARG_L0_ATTN_NORM, tp, an, PJRT_Buffer_Type_F32, d_h, 1, 4);
        if (st == PT_OK) st = upload_sharded_counted(out, PT_ERGO_ARG_L0_WQKV, tp, (const void *const *)qkv_s, PJRT_Buffer_Type_BF16, d_qkv, 2, 2);
        if (st == PT_OK) st = upload_rep_counted(out, PT_ERGO_ARG_L0_Q_NORM, tp, qn, PJRT_Buffer_Type_F32, d_d, 1, 4);
        if (st == PT_OK) st = upload_rep_counted(out, PT_ERGO_ARG_L0_K_NORM, tp, kn, PJRT_Buffer_Type_F32, d_d, 1, 4);
        if (st == PT_OK) st = upload_sharded_counted(out, PT_ERGO_ARG_L0_WO, tp, (const void *const *)wo_s, PJRT_Buffer_Type_BF16, d_wo, 2, 2);
        if (st == PT_OK) st = upload_rep_counted(out, PT_ERGO_ARG_L0_POST_ATTN, tp, pan, PJRT_Buffer_Type_F32, d_h, 1, 4);
        if (st == PT_OK) {
            precompute_residual_gate_bytes(pars, (size_t)h, bg, rg);
            st = upload_rep_counted(out, PT_ERGO_ARG_L0_ATTN_BG, tp, bg, PJRT_Buffer_Type_F32, d_h, 1, 4);
        }
        if (st == PT_OK) st = upload_rep_counted(out, PT_ERGO_ARG_L0_ATTN_RG, tp, rg, PJRT_Buffer_Type_F32, d_h, 1, 4);
        if (st == PT_OK) st = upload_rep_counted(out, PT_ERGO_ARG_L0_FFN_NORM, tp, fn, PJRT_Buffer_Type_F32, d_h, 1, 4);
        if (st == PT_OK) st = upload_sharded_counted(out, PT_ERGO_ARG_L0_UP, tp, up_ptrs, PJRT_Buffer_Type_BF16, d_up, 2, 2);
        if (st == PT_OK) st = upload_sharded_counted(out, PT_ERGO_ARG_L0_DN, tp, (const void *const *)dn_s, PJRT_Buffer_Type_BF16, d_dn, 2, 2);
        if (st == PT_OK) st = upload_rep_counted(out, PT_ERGO_ARG_L0_POST_FFN, tp, pfn, PJRT_Buffer_Type_F32, d_h, 1, 4);
        if (st == PT_OK) {
            precompute_residual_gate_bytes(pfrs, (size_t)h, bg, rg);
            st = upload_rep_counted(out, PT_ERGO_ARG_L0_FFN_BG, tp, bg, PJRT_Buffer_Type_F32, d_h, 1, 4);
        }
        if (st == PT_OK) st = upload_rep_counted(out, PT_ERGO_ARG_L0_FFN_RG, tp, rg, PJRT_Buffer_Type_F32, d_h, 1, 4);

        free(bg); free(rg);
        free_shard_ptrs(qkv_s, tp); free_shard_ptrs(wo_s, tp); free_shard_ptrs(dn_s, tp);
        st_shard_close(&s2);
        if (st != PT_OK) goto fail_status;
    }

    /* 5. Pass 1 over MoE shards 3..(n_layers+1): all non-MXFP4 stacked [M, ...] tensors. */
    {
        float *m_an = (float *)malloc((size_t)M * (size_t)h * 4);
        float *m_qn = (float *)malloc((size_t)M * (size_t)d * 4);
        float *m_kn = (float *)malloc((size_t)M * (size_t)d * 4);
        float *m_pan = (float *)malloc((size_t)M * (size_t)h * 4);
        float *m_abg = (float *)malloc((size_t)M * (size_t)h * 4);
        float *m_arg = (float *)malloc((size_t)M * (size_t)h * 4);
        float *m_fn = (float *)malloc((size_t)M * (size_t)h * 4);
        uint16_t *m_rw = (uint16_t *)malloc((size_t)M * (size_t)E * (size_t)h * 2);
        float *m_rb = (float *)malloc((size_t)M * (size_t)E * 4);
        float *m_pfn = (float *)malloc((size_t)M * (size_t)h * 4);
        float *m_fbg = (float *)malloc((size_t)M * (size_t)h * 4);
        float *m_frg = (float *)malloc((size_t)M * (size_t)h * 4);

        void **m_wqkv = alloc_shard_ptrs(tp, (size_t)M * (size_t)qkv_loc * (size_t)h * 2);
        void **m_wo = alloc_shard_ptrs(tp, (size_t)M * (size_t)h * (size_t)q_loc * 2);
        void **m_enorm = alloc_shard_ptrs(tp, (size_t)M * (size_t)E * (size_t)h_loc * 4);
        void **m_sh_up = alloc_shard_ptrs(tp, (size_t)M * (size_t)sh_loc * (size_t)h * 2);
        void **m_sh_dn = alloc_shard_ptrs(tp, (size_t)M * (size_t)h_loc * (size_t)c->shared_inter * 2);
        void **m_sh_norm = alloc_shard_ptrs(tp, (size_t)M * (size_t)h_loc * 4);

        if (!m_an || !m_qn || !m_kn || !m_pan || !m_abg || !m_arg || !m_fn || !m_rw ||
            !m_rb || !m_pfn || !m_fbg || !m_frg || !m_wqkv || !m_wo || !m_enorm ||
            !m_sh_up || !m_sh_dn || !m_sh_norm) {
            free(m_an); free(m_qn); free(m_kn); free(m_pan); free(m_abg); free(m_arg);
            free(m_fn); free(m_rw); free(m_rb); free(m_pfn); free(m_fbg); free(m_frg);
            free_shard_ptrs(m_wqkv, tp); free_shard_ptrs(m_wo, tp); free_shard_ptrs(m_enorm, tp);
            free_shard_ptrs(m_sh_up, tp); free_shard_ptrs(m_sh_dn, tp); free_shard_ptrs(m_sh_norm, tp);
            goto fail_mem;
        }

        for (int64_t mi = 0; mi < M && st == PT_OK; mi++) {
            int64_t l = mi + 1;
            StShard sl;
            snprintf(path, sizeof path, "%s/model-%05d-of-%05d.safetensors", model_dir, (int)(l + 2), total_shards);
            if (!st_shard_open(&sl, path, err_buf, err_cap)) { st = PT_DEVICE; break; }

            #define GET_T(var, fmt, dt, sz_b) do { \
                snprintf(tname, sizeof tname, fmt, (long long)l); \
                var = (const uint8_t *)st_shard_tensor(&sl, tname, dt, (sz_b), err_buf, err_cap); \
                if (!(var)) { st = PT_ARGUMENT; } \
            } while (0)

            const uint8_t *an = NULL, *qn = NULL, *kn = NULL, *pan = NULL, *pars = NULL;
            const uint8_t *fn = NULL, *rb = NULL, *enw = NULL, *shnw = NULL, *pfn = NULL, *pfrs = NULL;
            const uint8_t *wqkv = NULL, *wo = NULL, *gk = NULL, *shu = NULL, *shd = NULL;

            GET_T(an, "layers.%lld.attention_norm.weight", "F32", (size_t)h * 4);
            if (st == PT_OK) GET_T(wqkv, "layers.%lld.attention.wqkv.weight", "BF16", (size_t)(q_dim + 2 * kv_dim) * (size_t)h * 2);
            if (st == PT_OK) GET_T(qn, "layers.%lld.attention.q_norm.weight", "F32", (size_t)d * 4);
            if (st == PT_OK) GET_T(kn, "layers.%lld.attention.k_norm.weight", "F32", (size_t)d * 4);
            if (st == PT_OK) GET_T(wo, "layers.%lld.attention.wo.weight", "BF16", (size_t)h * (size_t)q_dim * 2);
            if (st == PT_OK) GET_T(pan, "layers.%lld.post_attention_norm.weight", "F32", (size_t)h * 4);
            if (st == PT_OK) GET_T(pars, "layers.%lld.post_attention_residual.scale", "F32", (size_t)h * 4);
            if (st == PT_OK) GET_T(fn, "layers.%lld.ffn_norm.weight", "F32", (size_t)h * 4);
            if (st == PT_OK) GET_T(gk, "layers.%lld.feed_forward.gate_kernel", "BF16", (size_t)h * (size_t)E * 2);
            if (st == PT_OK) GET_T(rb, "layers.%lld.feed_forward.router_bias", "F32", (size_t)E * 4);
            if (st == PT_OK) GET_T(enw, "layers.%lld.feed_forward.expert_output_norm.scale", "F32", (size_t)E * (size_t)h * 4);
            if (st == PT_OK) GET_T(shu, "layers.%lld.feed_forward.shared_up_proj", "BF16", (size_t)h * (size_t)c->shared_inter * 2);
            if (st == PT_OK) GET_T(shd, "layers.%lld.feed_forward.shared_down_proj", "BF16", (size_t)c->shared_inter * (size_t)h * 2);
            if (st == PT_OK) GET_T(shnw, "layers.%lld.feed_forward.shared_expert_output_norm.scale", "F32", (size_t)h * 4);
            if (st == PT_OK) GET_T(pfn, "layers.%lld.post_ffn_norm.weight", "F32", (size_t)h * 4);
            if (st == PT_OK) GET_T(pfrs, "layers.%lld.post_ffn_residual.scale", "F32", (size_t)h * 4);
            #undef GET_T

            if (st == PT_OK) {
                memcpy(m_an + (size_t)mi * (size_t)h, an, (size_t)h * 4);
                memcpy(m_qn + (size_t)mi * (size_t)d, qn, (size_t)d * 4);
                memcpy(m_kn + (size_t)mi * (size_t)d, kn, (size_t)d * 4);
                memcpy(m_pan + (size_t)mi * (size_t)h, pan, (size_t)h * 4);
                precompute_residual_gate_bytes(pars, (size_t)h, m_abg + (size_t)mi * (size_t)h, m_arg + (size_t)mi * (size_t)h);
                memcpy(m_fn + (size_t)mi * (size_t)h, fn, (size_t)h * 4);
                transpose_bf16_out_slice(gk, m_rw + (size_t)mi * (size_t)E * (size_t)h, h, E, 0, E);
                memcpy(m_rb + (size_t)mi * (size_t)E, rb, (size_t)E * 4);
                memcpy(m_pfn + (size_t)mi * (size_t)h, pfn, (size_t)h * 4);
                precompute_residual_gate_bytes(pfrs, (size_t)h, m_fbg + (size_t)mi * (size_t)h, m_frg + (size_t)mi * (size_t)h);

                for (size_t r = 0; r < tp; r++) {
                    slice_wqkv_for_rank(wqkv, (uint16_t *)m_wqkv[r] + (size_t)mi * (size_t)qkv_loc * (size_t)h, c, (int64_t)r);
                    slice_bf16_cols(wo, (uint16_t *)m_wo[r] + (size_t)mi * (size_t)h * (size_t)q_loc, h, q_dim, (int64_t)r * q_loc, q_loc);
                    float *en_dst = (float *)m_enorm[r] + (size_t)mi * (size_t)E * (size_t)h_loc;
                    for (int64_t e = 0; e < E; e++) {
                        memcpy(en_dst + (size_t)e * (size_t)h_loc,
                               enw + ((size_t)e * (size_t)h + r * (size_t)h_loc) * 4,
                               (size_t)h_loc * 4);
                    }
                    transpose_bf16_out_slice(shu, (uint16_t *)m_sh_up[r] + (size_t)mi * (size_t)sh_loc * (size_t)h,
                                             h, c->shared_inter, (int64_t)r * sh_loc, sh_loc);
                    transpose_bf16_out_slice(shd, (uint16_t *)m_sh_dn[r] + (size_t)mi * (size_t)h_loc * (size_t)c->shared_inter,
                                             c->shared_inter, h, (int64_t)r * h_loc, h_loc);
                    memcpy((float *)m_sh_norm[r] + (size_t)mi * (size_t)h_loc,
                           shnw + r * (size_t)h_loc * 4, (size_t)h_loc * 4);
                }
            }
            st_shard_close(&sl);
        }

        int64_t d_mh[2] = {M, h}, d_md[2] = {M, d}, d_me[2] = {M, E}, d_mhl[2] = {M, h_loc};
        int64_t d_mwqkv[3] = {M, qkv_loc, h}, d_mwo[3] = {M, h, q_loc};
        int64_t d_mrw[3] = {M, E, h}, d_men[3] = {M, E, h_loc};
        int64_t d_msu[3] = {M, sh_loc, h}, d_msd[3] = {M, h_loc, c->shared_inter};

        if (st == PT_OK) st = upload_rep_counted(out, PT_ERGO_ARG_M_ATTN_NORM, tp, m_an, PJRT_Buffer_Type_F32, d_mh, 2, 4);
        if (st == PT_OK) st = upload_sharded_counted(out, PT_ERGO_ARG_M_WQKV, tp, (const void *const *)m_wqkv, PJRT_Buffer_Type_BF16, d_mwqkv, 3, 2);
        if (st == PT_OK) st = upload_rep_counted(out, PT_ERGO_ARG_M_Q_NORM, tp, m_qn, PJRT_Buffer_Type_F32, d_md, 2, 4);
        if (st == PT_OK) st = upload_rep_counted(out, PT_ERGO_ARG_M_K_NORM, tp, m_kn, PJRT_Buffer_Type_F32, d_md, 2, 4);
        if (st == PT_OK) st = upload_sharded_counted(out, PT_ERGO_ARG_M_WO, tp, (const void *const *)m_wo, PJRT_Buffer_Type_BF16, d_mwo, 3, 2);
        if (st == PT_OK) st = upload_rep_counted(out, PT_ERGO_ARG_M_POST_ATTN, tp, m_pan, PJRT_Buffer_Type_F32, d_mh, 2, 4);
        if (st == PT_OK) st = upload_rep_counted(out, PT_ERGO_ARG_M_ATTN_BG, tp, m_abg, PJRT_Buffer_Type_F32, d_mh, 2, 4);
        if (st == PT_OK) st = upload_rep_counted(out, PT_ERGO_ARG_M_ATTN_RG, tp, m_arg, PJRT_Buffer_Type_F32, d_mh, 2, 4);
        if (st == PT_OK) st = upload_rep_counted(out, PT_ERGO_ARG_M_FFN_NORM, tp, m_fn, PJRT_Buffer_Type_F32, d_mh, 2, 4);
        if (st == PT_OK) st = upload_rep_counted(out, PT_ERGO_ARG_M_ROUTER_W, tp, m_rw, PJRT_Buffer_Type_BF16, d_mrw, 3, 2);
        if (st == PT_OK) st = upload_rep_counted(out, PT_ERGO_ARG_M_ROUTER_B, tp, m_rb, PJRT_Buffer_Type_F32, d_me, 2, 4);
        if (st == PT_OK) st = upload_sharded_counted(out, PT_ERGO_ARG_M_ENORM, tp, (const void *const *)m_enorm, PJRT_Buffer_Type_F32, d_men, 3, 4);
        if (st == PT_OK) st = upload_sharded_counted(out, PT_ERGO_ARG_M_SH_UP, tp, (const void *const *)m_sh_up, PJRT_Buffer_Type_BF16, d_msu, 3, 2);
        if (st == PT_OK) st = upload_sharded_counted(out, PT_ERGO_ARG_M_SH_DN, tp, (const void *const *)m_sh_dn, PJRT_Buffer_Type_BF16, d_msd, 3, 2);
        if (st == PT_OK) st = upload_sharded_counted(out, PT_ERGO_ARG_M_SH_NORM, tp, (const void *const *)m_sh_norm, PJRT_Buffer_Type_F32, d_mhl, 2, 4);
        if (st == PT_OK) st = upload_rep_counted(out, PT_ERGO_ARG_M_POST_FFN, tp, m_pfn, PJRT_Buffer_Type_F32, d_mh, 2, 4);
        if (st == PT_OK) st = upload_rep_counted(out, PT_ERGO_ARG_M_FFN_BG, tp, m_fbg, PJRT_Buffer_Type_F32, d_mh, 2, 4);
        if (st == PT_OK) st = upload_rep_counted(out, PT_ERGO_ARG_M_FFN_RG, tp, m_frg, PJRT_Buffer_Type_F32, d_mh, 2, 4);

        free(m_an); free(m_qn); free(m_kn); free(m_pan); free(m_abg); free(m_arg);
        free(m_fn); free(m_rw); free(m_rb); free(m_pfn); free(m_fbg); free(m_frg);
        free_shard_ptrs(m_wqkv, tp); free_shard_ptrs(m_wo, tp); free_shard_ptrs(m_enorm, tp);
        free_shard_ptrs(m_sh_up, tp); free_shard_ptrs(m_sh_dn, tp); free_shard_ptrs(m_sh_norm, tp);
        if (st != PT_OK) goto fail_status;
    }

    /* 6. Pass 2: stream the 4 large MXFP4 tensors one device at a time. */
    st = load_stacked_mxfp4_slot(out, model_dir, PT_ERGO_ARG_M_UP_P, "up_proj", moe_loc, c->moe_inter, h / 2, err_buf, err_cap);
    if (st == PT_OK) st = load_stacked_mxfp4_slot(out, model_dir, PT_ERGO_ARG_M_UP_S, "up_proj_scale", moe_loc, c->moe_inter, h / 32, err_buf, err_cap);
    if (st == PT_OK) st = load_stacked_mxfp4_slot(out, model_dir, PT_ERGO_ARG_M_DN_P, "down_proj", h_loc, h, c->moe_inter / 2, err_buf, err_cap);
    if (st == PT_OK) st = load_stacked_mxfp4_slot(out, model_dir, PT_ERGO_ARG_M_DN_S, "down_proj_scale", h_loc, h, c->moe_inter / 32, err_buf, err_cap);
    if (st != PT_OK) goto fail_status;

    out->load_seconds = pt_seconds() - t0;
    return PT_OK;

fail_mem:
    loader_err(err_buf, err_cap, "host memory allocation failed");
    st = PT_MEMORY;
fail_status:
    (void)pt_ergo_model_destroy(out);
    return st;
}
