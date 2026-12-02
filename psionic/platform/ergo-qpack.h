/* Firm reason: 5 (16 KiB page-aligned ergo-qpack-v1 container header shared by ergo-quantize-submoe.c, ergo-metal.c, and ergo_metal_test.c; layout matches psionic/lib/ergo/quant-recipe.coax) */
#ifndef PSIONIC_ERGO_QPACK_H
#define PSIONIC_ERGO_QPACK_H

#include <errno.h>
#include <fcntl.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <unistd.h>

#define ER_QPACK_MAGIC      "ERQPACK1"
#define ER_QPACK_VERSION    1U
#define ER_QPACK_PAGE       16384ULL

/* Flags stored in ErQpackHeader.flags */
#define ER_QPACK_FLAG_GATE_ROW_MAJOR   (1ULL << 0) /* gate_kernel stored [num_experts, hidden] */
#define ER_QPACK_FLAG_SHARED_ROW_MAJOR (1ULL << 1) /* shared_up/down stored [out_rows, in_cols] */
#define ER_QPACK_FLAG_POLISHED_F32     (1ULL << 2) /* router_bias + norms + resid polished vs teacher */

/* Canonical ggml / Psionic block type IDs */
#define ER_QT_F32     0U
#define ER_QT_F16     1U
#define ER_QT_Q4_0    2U
#define ER_QT_Q8_0    8U
#define ER_QT_IQ2_XXS 16U
#define ER_QT_IQ2_XS  17U
#define ER_QT_IQ3_XXS 18U
#define ER_QT_IQ4_NL  20U
#define ER_QT_IQ3_S   21U
#define ER_QT_IQ2_S   22U
#define ER_QT_IQ4_XS  23U
#define ER_QT_BF16    30U
#define ER_QT_MXFP4   100U
#define ER_QT_UE8M0   101U

typedef struct {
    uint8_t  magic[8];      /* "ERQPACK1" */
    uint32_t version;       /* 1 */
    uint32_t shard_index;   /* 0 = emb/norm/head, 1..64 = layer 0..63, 100 = dspark */
    uint32_t n_layers;      /* 2..64 (or 5 for dspark) */
    uint32_t num_experts;   /* 8..256 */
    uint32_t top_k;         /* 8 */
    uint32_t hidden_size;   /* 8192 (or smaller in synthetic unit tests) */
    uint32_t vocab_size;    /* 262144 (or smaller in synthetic unit tests) */
    uint32_t n_tensors;     /* count of ErQpackEntry records starting at offset 64 */
    uint64_t total_bytes;   /* exact file length, multiple of ER_QPACK_PAGE (16384) */
    uint64_t flags;
    uint64_t reserved;
} ErQpackHeader;

typedef struct {
    char     name[64];      /* NUL-terminated tensor name */
    uint32_t qtype;         /* ER_QT_* */
    uint32_t ndims;         /* 1..4 */
    uint64_t dims[4];       /* row-major logical dimensions [d0, d1, d2, d3] */
    uint64_t offset;        /* byte offset from start of file, multiple of 16384 */
    uint64_t nbytes;        /* exact byte payload length */
    uint64_t reserved;
} ErQpackEntry;

typedef char ErQpackHeaderSizeCheck[(sizeof(ErQpackHeader) == 64) ? 1 : -1];
typedef char ErQpackEntrySizeCheck[(sizeof(ErQpackEntry) == 128) ? 1 : -1];

static inline uint64_t er_qpack_align(uint64_t n) {
    uint64_t r = n % ER_QPACK_PAGE;
    return (r == 0) ? n : (n + (ER_QPACK_PAGE - r));
}

static inline uint64_t er_qtype_row_bytes(uint32_t qtype, uint64_t cols) {
    switch (qtype) {
        case ER_QT_F32:     return cols * 4ULL;
        case ER_QT_F16:
        case ER_QT_BF16:    return cols * 2ULL;
        case ER_QT_Q8_0:    return (cols / 32ULL) * 34ULL;
        case ER_QT_IQ2_XXS: return (cols / 256ULL) * 66ULL;
        case ER_QT_IQ2_XS:  return (cols / 256ULL) * 74ULL;
        case ER_QT_IQ2_S:   return (cols / 256ULL) * 82ULL;
        case ER_QT_IQ3_XXS: return (cols / 256ULL) * 98ULL;
        case ER_QT_IQ3_S:   return (cols / 256ULL) * 110ULL;
        case ER_QT_IQ4_NL:  return (cols / 32ULL) * 18ULL;
        case ER_QT_IQ4_XS:  return (cols / 256ULL) * 136ULL;
        case ER_QT_MXFP4:   return cols / 2ULL;
        case ER_QT_UE8M0:   return cols;
        default:            return 0ULL;
    }
}

typedef struct {
    int                  fd;
    size_t               size;
    uint8_t             *base;
    const ErQpackHeader *hdr;
    const ErQpackEntry  *entries;
} ErQpackMap;

static inline bool er_qpack_open(ErQpackMap *m, const char *path, char *err, size_t err_cap) {
    memset(m, 0, sizeof(*m));
    m->fd = open(path, O_RDONLY);
    if (m->fd < 0) {
        if (err) snprintf(err, err_cap, "open %s: %s", path, strerror(errno));
        return false;
    }
    struct stat st;
    if (fstat(m->fd, &st) != 0 || st.st_size < (off_t)ER_QPACK_PAGE || ((uint64_t)st.st_size % ER_QPACK_PAGE) != 0) {
        if (err) snprintf(err, err_cap, "invalid size for qpack %s (%lld)", path, (long long)st.st_size);
        close(m->fd);
        m->fd = -1;
        return false;
    }
    m->size = (size_t)st.st_size;
    void *p = mmap(NULL, m->size, PROT_READ, MAP_PRIVATE, m->fd, 0);
    int saved = errno;
    close(m->fd);
    m->fd = -1;
    if (p == MAP_FAILED) {
        if (err) snprintf(err, err_cap, "mmap %s: %s", path, strerror(saved));
        return false;
    }
    m->base = (uint8_t *)p;
    m->hdr = (const ErQpackHeader *)m->base;
    if (memcmp(m->hdr->magic, ER_QPACK_MAGIC, 8) != 0 || m->hdr->version != ER_QPACK_VERSION ||
        m->hdr->total_bytes != (uint64_t)m->size) {
        if (err) snprintf(err, err_cap, "bad qpack header in %s", path);
        munmap(m->base, m->size);
        memset(m, 0, sizeof(*m));
        return false;
    }
    uint64_t meta_end = 64ULL + (uint64_t)m->hdr->n_tensors * sizeof(ErQpackEntry);
    if (meta_end > m->size) {
        if (err) snprintf(err, err_cap, "corrupt tensor directory in %s", path);
        munmap(m->base, m->size);
        memset(m, 0, sizeof(*m));
        return false;
    }
    m->entries = (const ErQpackEntry *)(m->base + 64);
    for (uint32_t i = 0; i < m->hdr->n_tensors; i++) {
        const ErQpackEntry *e = &m->entries[i];
        if ((e->offset % ER_QPACK_PAGE) != 0 || e->offset > m->size || e->nbytes > m->size - e->offset) {
            if (err) snprintf(err, err_cap, "unaligned or out-of-bounds tensor %u in %s", i, path);
            munmap(m->base, m->size);
            memset(m, 0, sizeof(*m));
            return false;
        }
    }
    return true;
}

static inline void er_qpack_close(ErQpackMap *m) {
    if (m && m->base && m->size > 0) {
        munmap(m->base, m->size);
    }
    if (m) memset(m, 0, sizeof(*m));
}

static inline const ErQpackEntry *er_qpack_find(const ErQpackMap *m, const char *name) {
    if (!m || !m->hdr || !m->entries || !name) return NULL;
    for (uint32_t i = 0; i < m->hdr->n_tensors; i++) {
        if (strncmp(m->entries[i].name, name, sizeof(m->entries[i].name)) == 0) {
            return &m->entries[i];
        }
    }
    return NULL;
}

static inline const void *er_qpack_ptr(const ErQpackMap *m, const ErQpackEntry *e) {
    return (m && e) ? (const void *)(m->base + e->offset) : NULL;
}

#endif /* PSIONIC_ERGO_QPACK_H */
