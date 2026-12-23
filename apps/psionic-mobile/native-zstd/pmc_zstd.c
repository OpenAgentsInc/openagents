// Self-contained heap-allocated C11 RFC 8878 Zstandard single-frame decompressor
// for Psionic Code Mobile PMU1 CAS blobs (#15041).
// All working tables (Huffman, FSE, literal block buffer) are allocated in a single
// heap workspace so every C function's stack frame stays < 2 KiB under
// -Wframe-larger-than=262144 -Werror=frame-larger-than.
#include "pmc_zstd.h"
#include <stdbool.h>
#include <stdlib.h>
#include <string.h>

#define ZSTD_MAGIC_FRAME 0xFD2FB528U
#define ZSTD_MAGIC_SKIP_MASK 0xFFFFFFF0U
#define ZSTD_MAGIC_SKIP_BASE 0x184D2A50U

#define ZSTD_BLOCK_MAX_SIZE (128U * 1024U)
#define ZSTD_HUF_MAX_BITS 11U
#define ZSTD_HUF_TABLE_CAP (1U << ZSTD_HUF_MAX_BITS)
#define ZSTD_FSE_MAX_LOG 9U
#define ZSTD_FSE_TABLE_CAP (1U << ZSTD_FSE_MAX_LOG)

typedef struct {
  uint8_t symbol;
  uint8_t num_bits;
} zstd_huf_entry;

typedef struct {
  uint16_t new_state_base;
  uint8_t symbol;
  uint8_t num_bits;
} zstd_fse_entry;

typedef struct {
  zstd_fse_entry entries[ZSTD_FSE_TABLE_CAP];
  uint8_t table_log;
  bool valid;
} zstd_fse_table;

typedef struct {
  zstd_huf_entry entries[ZSTD_HUF_TABLE_CAP];
  uint8_t max_bits;
  bool valid;
} zstd_huf_table;

typedef struct {
  uint64_t v1;
  uint64_t v2;
  uint64_t v3;
  uint64_t v4;
  uint64_t total_len;
  uint8_t mem[32];
  uint32_t memsize;
} xxh64_state;

typedef struct {
  zstd_huf_table huf;
  zstd_fse_table fse_ll;
  zstd_fse_table fse_of;
  zstd_fse_table fse_ml;
  zstd_fse_table fse_weights;
  int16_t norm_counts[256];
  uint16_t sym_next[256];
  uint8_t weights[256];
  uint32_t weight_rank_count[ZSTD_HUF_MAX_BITS + 2];
  uint8_t literals[ZSTD_BLOCK_MAX_SIZE + 64];
  uint64_t rep[3];
} zstd_workspace;

static uint16_t rd_le16(const uint8_t *p) {
  return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}

static uint32_t rd_le32(const uint8_t *p) {
  return (uint32_t)p[0]
      | ((uint32_t)p[1] << 8)
      | ((uint32_t)p[2] << 16)
      | ((uint32_t)p[3] << 24);
}

static uint64_t rd_le64(const uint8_t *p) {
  return (uint64_t)rd_le32(p) | ((uint64_t)rd_le32(p + 4) << 32);
}

static uint32_t highbit32(uint32_t v) {
  uint32_t r = 0;
  while (v >>= 1) {
    r++;
  }
  return r;
}

// ---- XXH64 (seed = 0) for RFC 8878 Content_Checksum ----
#define XXH_P1 0x9E3779B185EBCA87ULL
#define XXH_P2 0xC2B2AE3D27D4EB4FULL
#define XXH_P3 0x165667B19E3779F9ULL
#define XXH_P4 0x85EBCA77C2B2AE63ULL
#define XXH_P5 0x27D4EB2F165667C5ULL

static uint64_t xxh_rotl64(uint64_t x, int r) {
  return (x << r) | (x >> (64 - r));
}

static uint64_t xxh64_round(uint64_t acc, uint64_t input) {
  acc += input * XXH_P2;
  acc = xxh_rotl64(acc, 31);
  acc *= XXH_P1;
  return acc;
}

static uint64_t xxh64_merge_round(uint64_t acc, uint64_t val) {
  val = xxh64_round(0, val);
  acc ^= val;
  acc = acc * XXH_P1 + XXH_P4;
  return acc;
}

static void xxh64_init(xxh64_state *st) {
  st->v1 = XXH_P1 + XXH_P2;
  st->v2 = XXH_P2;
  st->v3 = 0;
  st->v4 = 0ULL - XXH_P1;
  st->total_len = 0;
  st->memsize = 0;
}

static void xxh64_update(xxh64_state *st, const uint8_t *p, size_t len) {
  if (len == 0) return;
  st->total_len += len;
  if (st->memsize + len < 32) {
    memcpy(st->mem + st->memsize, p, len);
    st->memsize += (uint32_t)len;
    return;
  }
  const uint8_t *end = p + len;
  if (st->memsize > 0) {
    size_t fill = 32 - st->memsize;
    memcpy(st->mem + st->memsize, p, fill);
    st->v1 = xxh64_round(st->v1, rd_le64(st->mem + 0));
    st->v2 = xxh64_round(st->v2, rd_le64(st->mem + 8));
    st->v3 = xxh64_round(st->v3, rd_le64(st->mem + 16));
    st->v4 = xxh64_round(st->v4, rd_le64(st->mem + 24));
    p += fill;
    st->memsize = 0;
  }
  if (p + 32 <= end) {
    const uint8_t *limit = end - 32;
    do {
      st->v1 = xxh64_round(st->v1, rd_le64(p + 0));
      st->v2 = xxh64_round(st->v2, rd_le64(p + 8));
      st->v3 = xxh64_round(st->v3, rd_le64(p + 16));
      st->v4 = xxh64_round(st->v4, rd_le64(p + 24));
      p += 32;
    } while (p <= limit);
  }
  if (p < end) {
    st->memsize = (uint32_t)(end - p);
    memcpy(st->mem, p, st->memsize);
  }
}

static uint32_t xxh64_digest_low32(const xxh64_state *st) {
  uint64_t h64;
  if (st->total_len >= 32) {
    h64 = xxh_rotl64(st->v1, 1)
        + xxh_rotl64(st->v2, 7)
        + xxh_rotl64(st->v3, 12)
        + xxh_rotl64(st->v4, 18);
    h64 = xxh64_merge_round(h64, st->v1);
    h64 = xxh64_merge_round(h64, st->v2);
    h64 = xxh64_merge_round(h64, st->v3);
    h64 = xxh64_merge_round(h64, st->v4);
  } else {
    h64 = XXH_P5;
  }
  h64 += st->total_len;

  const uint8_t *p = st->mem;
  size_t rem = st->memsize;
  while (rem >= 8) {
    uint64_t k1 = xxh64_round(0, rd_le64(p));
    h64 ^= k1;
    h64 = xxh_rotl64(h64, 27) * XXH_P1 + XXH_P4;
    p += 8;
    rem -= 8;
  }
  if (rem >= 4) {
    h64 ^= (uint64_t)rd_le32(p) * XXH_P1;
    h64 = xxh_rotl64(h64, 23) * XXH_P2 + XXH_P3;
    p += 4;
    rem -= 4;
  }
  while (rem > 0) {
    h64 ^= (uint64_t)(*p++) * XXH_P5;
    h64 = xxh_rotl64(h64, 11) * XXH_P1;
    rem--;
  }

  h64 ^= h64 >> 33;
  h64 *= XXH_P2;
  h64 ^= h64 >> 29;
  h64 *= XXH_P3;
  h64 ^= h64 >> 32;
  return (uint32_t)(h64 & 0xFFFFFFFFULL);
}

// ---- Forward Bit Reader (LSBit-first, used for FSE normalized distribution headers) ----
static uint32_t peek_fwd_bits(const uint8_t *src, size_t src_len, size_t bit_pos, uint32_t nb_bits) {
  if (nb_bits == 0) return 0;
  size_t byte_idx = bit_pos >> 3;
  uint32_t bit_off = (uint32_t)(bit_pos & 7U);
  uint64_t acc = 0;
  for (size_t i = 0; i < 8 && (byte_idx + i) < src_len; i++) {
    acc |= ((uint64_t)src[byte_idx + i]) << (i * 8U);
  }
  return (uint32_t)((acc >> bit_off) & ((1ULL << nb_bits) - 1ULL));
}

// ---- Backward Bit Reader (MSBit-first from sentinel 1-bit at end of stream) ----
typedef struct {
  const uint8_t *src;
  int64_t bit_pos; // number of unread bits remaining [0 .. len*8 - padding]
} zstd_rev_bits;

static bool rev_bits_init(zstd_rev_bits *rb, const uint8_t *src, size_t len) {
  if (len == 0) return false;
  uint8_t last = src[len - 1];
  if (last == 0) return false; // missing sentinel bit
  uint32_t sentinel_bit = highbit32((uint32_t)last);
  rb->src = src;
  rb->bit_pos = (int64_t)(len - 1) * 8 + (int64_t)sentinel_bit;
  return true;
}

static uint64_t rev_bits_read(zstd_rev_bits *rb, uint32_t nb_bits, bool allow_zero_pad) {
  if (nb_bits == 0) return 0;
  int64_t next_pos = rb->bit_pos - (int64_t)nb_bits;
  if (next_pos < 0 && !allow_zero_pad) {
    rb->bit_pos = -1;
    return 0;
  }
  uint64_t out = 0;
  for (uint32_t i = 0; i < nb_bits; i++) {
    int64_t idx = rb->bit_pos - 1 - (int64_t)i;
    uint64_t bit = 0;
    if (idx >= 0) {
      bit = (uint64_t)((rb->src[idx >> 3] >> (idx & 7)) & 1U);
    }
    out = (out << 1) | bit;
  }
  rb->bit_pos = next_pos;
  return out;
}

// ---- FSE Table Builder ----
static bool fse_build_table(
    zstd_workspace *ws,
    zstd_fse_table *tbl,
    const int16_t *norm,
    uint32_t max_sym,
    uint32_t table_log
) {
  if (table_log > ZSTD_FSE_MAX_LOG || max_sym > 255) return false;
  uint32_t size = 1U << table_log;
  uint32_t mask = size - 1U;
  uint32_t step = (size >> 1) + (size >> 3) + 3U;
  uint32_t high_thresh = size - 1U;

  for (uint32_t s = 0; s <= max_sym; s++) {
    if (norm[s] == -1) {
      if (high_thresh >= size) return false;
      tbl->entries[high_thresh].symbol = (uint8_t)s;
      high_thresh--;
      ws->sym_next[s] = 1;
    } else if (norm[s] > 0) {
      ws->sym_next[s] = (uint16_t)norm[s];
    } else {
      ws->sym_next[s] = 0;
    }
  }

  uint32_t pos = 0;
  for (uint32_t s = 0; s <= max_sym; s++) {
    int16_t count = norm[s];
    if (count <= 0) continue;
    for (int16_t i = 0; i < count; i++) {
      tbl->entries[pos].symbol = (uint8_t)s;
      do {
        pos = (pos + step) & mask;
      } while (pos > high_thresh && high_thresh < size);
    }
  }
  if (pos != 0) return false;

  for (uint32_t u = 0; u < size; u++) {
    uint8_t s = tbl->entries[u].symbol;
    uint32_t next_st = ws->sym_next[s]++;
    if (next_st == 0 || next_st >= size * 2U) return false;
    uint32_t nb = table_log - highbit32(next_st);
    tbl->entries[u].num_bits = (uint8_t)nb;
    tbl->entries[u].new_state_base = (uint16_t)((next_st << nb) - size);
  }
  tbl->table_log = (uint8_t)table_log;
  tbl->valid = true;
  return true;
}

static void fse_build_rle(zstd_fse_table *tbl, uint8_t sym) {
  tbl->entries[0].symbol = sym;
  tbl->entries[0].num_bits = 0;
  tbl->entries[0].new_state_base = 0;
  tbl->table_log = 0;
  tbl->valid = true;
}

static bool fse_read_ncount_and_build(
    zstd_workspace *ws,
    zstd_fse_table *tbl,
    const uint8_t *src,
    size_t src_len,
    uint32_t max_sym_limit,
    uint32_t max_table_log,
    size_t *bytes_consumed
) {
  if (src_len == 0) return false;
  memset(ws->norm_counts, 0, sizeof(ws->norm_counts));

  size_t bit_pos = 0;
  uint32_t table_log = peek_fwd_bits(src, src_len, bit_pos, 4) + 5U;
  bit_pos += 4;
  if (table_log > max_table_log) return false;

  int32_t remaining = (int32_t)(1U << table_log) + 1;
  int32_t threshold = (int32_t)(1U << table_log);
  uint32_t nb_bits = table_log + 1U;
  uint32_t sym = 0;
  bool prev_zero = false;

  while (remaining > 1 && sym <= max_sym_limit) {
    if (prev_zero) {
      while (true) {
        if ((bit_pos + 2) > src_len * 8U + 16U) return false;
        uint32_t rep2 = peek_fwd_bits(src, src_len, bit_pos, 2);
        bit_pos += 2;
        sym += rep2;
        if (rep2 < 3U) break;
      }
      if (sym > max_sym_limit + 1U) return false;
      if (sym > max_sym_limit) break;
    }

    int32_t max_small = (2 * threshold - 1) - remaining;
    uint32_t raw = peek_fwd_bits(src, src_len, bit_pos, nb_bits);
    int32_t low = (int32_t)(raw & ((uint32_t)threshold - 1U));
    int32_t count;
    if (low < max_small) {
      count = low;
      bit_pos += nb_bits - 1U;
    } else {
      count = (int32_t)raw;
      if (count >= threshold) {
        count -= max_small;
      }
      bit_pos += nb_bits;
    }

    count--; // encoded 0 -> -1 ("less than 1"), encoded 1 -> 0, encoded k -> k-1
    if (count < -1) return false;
    ws->norm_counts[sym++] = (int16_t)count;
    prev_zero = (count == 0);

    if (count == -1) {
      remaining -= 1;
    } else {
      remaining -= count;
    }
    if (remaining < 1) return false;
    while (remaining < threshold && threshold > 1) {
      nb_bits--;
      threshold >>= 1;
    }
  }

  if (remaining != 1 || sym == 0) return false;
  size_t used_bytes = (bit_pos + 7U) >> 3;
  if (used_bytes == 0 || used_bytes > src_len) return false;

  if (!fse_build_table(ws, tbl, ws->norm_counts, sym - 1U, table_log)) {
    return false;
  }
  *bytes_consumed = used_bytes;
  return true;
}

// ---- Huffman Tree Decoder & Stream Decompression (RFC 8878 §4.2) ----
static bool huf_read_tree(
    zstd_workspace *ws,
    const uint8_t *src,
    size_t src_len,
    size_t *bytes_consumed
) {
  if (src_len == 0) return false;
  uint8_t hdr = src[0];
  memset(ws->weights, 0, sizeof(ws->weights));
  uint32_t num_weights = 0;
  size_t used = 0;

  if (hdr >= 128U) {
    num_weights = (uint32_t)hdr - 127U;
    size_t packed_bytes = (num_weights + 1U) >> 1;
    if (packed_bytes > src_len - 1U || num_weights >= 256U) return false;
    for (uint32_t i = 0; i < num_weights; i++) {
      uint8_t b = src[1U + (i >> 1)];
      ws->weights[i] = (i & 1U) == 0 ? (uint8_t)(b >> 4) : (uint8_t)(b & 0x0FU);
    }
    used = 1U + packed_bytes;
  } else {
    size_t comp_size = (size_t)hdr;
    if (comp_size == 0 || comp_size > src_len - 1U) return false;
    const uint8_t *body = src + 1;
    size_t fse_hdr_bytes = 0;
    if (!fse_read_ncount_and_build(
            ws,
            &ws->fse_weights,
            body,
            comp_size,
            ZSTD_HUF_MAX_BITS + 1U,
            6U,
            &fse_hdr_bytes
        )) {
      return false;
    }
    if (fse_hdr_bytes >= comp_size) return false;
    zstd_rev_bits rb;
    if (!rev_bits_init(&rb, body + fse_hdr_bytes, comp_size - fse_hdr_bytes)) {
      return false;
    }
    uint32_t tlog = ws->fse_weights.table_log;
    uint32_t st1 = (uint32_t)rev_bits_read(&rb, tlog, false);
    uint32_t st2 = (uint32_t)rev_bits_read(&rb, tlog, false);
    if (rb.bit_pos < 0) return false;

    while (num_weights < 255U) {
      const zstd_fse_entry *e1 = &ws->fse_weights.entries[st1];
      ws->weights[num_weights++] = e1->symbol;
      if (rb.bit_pos < 0) break;
      if (rb.bit_pos < (int64_t)e1->num_bits) {
        if (num_weights >= 255U) return false;
        ws->weights[num_weights++] = ws->fse_weights.entries[st2].symbol;
        break;
      }
      st1 = e1->new_state_base + (uint32_t)rev_bits_read(&rb, e1->num_bits, false);

      if (num_weights >= 255U) return false;
      const zstd_fse_entry *e2 = &ws->fse_weights.entries[st2];
      ws->weights[num_weights++] = e2->symbol;
      if (rb.bit_pos < (int64_t)e2->num_bits) {
        if (num_weights >= 255U) return false;
        ws->weights[num_weights++] = ws->fse_weights.entries[st1].symbol;
        break;
      }
      st2 = e2->new_state_base + (uint32_t)rev_bits_read(&rb, e2->num_bits, false);
    }
    used = 1U + comp_size;
  }

  memset(ws->weight_rank_count, 0, sizeof(ws->weight_rank_count));
  uint32_t weight_total = 0;
  for (uint32_t i = 0; i < num_weights; i++) {
    uint8_t w = ws->weights[i];
    if (w > ZSTD_HUF_MAX_BITS) return false;
    ws->weight_rank_count[w]++;
    if (w > 0) {
      weight_total += (1U << (w - 1U));
    }
  }
  if (weight_total == 0) return false;

  uint32_t max_bits = highbit32(weight_total) + 1U;
  if (max_bits > ZSTD_HUF_MAX_BITS) return false;
  uint32_t total_power = 1U << max_bits;
  uint32_t left_over = total_power - weight_total;
  if (left_over == 0 || (left_over & (left_over - 1U)) != 0) {
    return false;
  }
  uint8_t last_weight = (uint8_t)(highbit32(left_over) + 1U);
  if (num_weights >= 256U) return false;
  ws->weights[num_weights] = last_weight;
  ws->weight_rank_count[last_weight]++;
  uint32_t num_symbols = num_weights + 1U;

  uint32_t slot = 0;
  for (uint32_t w = 1; w <= max_bits; w++) {
    uint32_t span = 1U << (w - 1U);
    uint8_t nb = (uint8_t)(max_bits + 1U - w);
    for (uint32_t sym = 0; sym < num_symbols; sym++) {
      if (ws->weights[sym] == w) {
        if (slot + span > total_power) return false;
        for (uint32_t k = 0; k < span; k++) {
          ws->huf.entries[slot + k].symbol = (uint8_t)sym;
          ws->huf.entries[slot + k].num_bits = nb;
        }
        slot += span;
      }
    }
  }
  if (slot != total_power) return false;

  ws->huf.max_bits = (uint8_t)max_bits;
  ws->huf.valid = true;
  *bytes_consumed = used;
  return true;
}

static bool huf_decode_single_stream(
    const zstd_huf_table *huf,
    const uint8_t *src,
    size_t src_len,
    uint8_t *dst,
    size_t dst_len
) {
  if (dst_len == 0) return src_len == 0;
  if (!huf->valid) return false;
  zstd_rev_bits rb;
  if (!rev_bits_init(&rb, src, src_len)) return false;

  uint32_t max_bits = huf->max_bits;
  for (size_t out_i = 0; out_i < dst_len; out_i++) {
    // Peek max_bits MSB-first with zero padding past bit 0
    uint32_t idx = 0;
    for (uint32_t b = 0; b < max_bits; b++) {
      int64_t pos = rb.bit_pos - 1 - (int64_t)b;
      uint32_t bit = (pos >= 0) ? (uint32_t)((rb.src[pos >> 3] >> (pos & 7)) & 1U) : 0U;
      idx = (idx << 1) | bit;
    }
    zstd_huf_entry e = huf->entries[idx];
    if (e.num_bits == 0 || rb.bit_pos < (int64_t)e.num_bits) {
      return false;
    }
    dst[out_i] = e.symbol;
    rb.bit_pos -= (int64_t)e.num_bits;
  }
  return rb.bit_pos == 0;
}

// ---- Predefined Sequence Tables (RFC 8878 §3.1.1.3.2.2.1) ----
static const int16_t ZSTD_LL_DEFAULT_NORM[36] = {
  4, 3, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 1, 1, 1,
  2, 2, 2, 2, 2, 2, 2, 2, 2, 3, 2, 1, 1, 1, 1, 1,
  -1, -1, -1, -1
};

static const int16_t ZSTD_ML_DEFAULT_NORM[53] = {
  1, 4, 3, 2, 2, 2, 2, 2, 2, 1, 1, 1, 1, 1, 1, 1,
  1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1,
  1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, -1, -1,
  -1, -1, -1, -1, -1
};

static const int16_t ZSTD_OF_DEFAULT_NORM[29] = {
  1, 1, 1, 1, 1, 1, 2, 2, 2, 1, 1, 1, 1, 1, 1, 1,
  1, 1, 1, 1, 1, 1, 1, 1, -1, -1, -1, -1, -1
};

static const uint8_t ZSTD_LL_BITS[36] = {
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  1, 1, 1, 1, 2, 2, 3, 3, 4, 6, 7, 8, 9, 10, 11, 12,
  13, 14, 15, 16
};

static const uint32_t ZSTD_LL_BASE[36] = {
  0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15,
  16, 18, 20, 22, 24, 28, 32, 40, 48, 64, 128, 256, 512, 1024, 2048, 4096,
  8192, 16384, 32768, 65536
};

static const uint8_t ZSTD_ML_BITS[53] = {
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  1, 1, 1, 1, 2, 2, 3, 3, 4, 4, 5, 7, 8, 9, 10, 11,
  12, 13, 14, 15, 16
};

static const uint32_t ZSTD_ML_BASE[53] = {
  3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18,
  19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34,
  35, 37, 39, 41, 43, 47, 51, 59, 67, 83, 99, 131, 259, 515, 1027, 2051,
  4099, 8195, 16387, 32771, 65539
};

static bool ensure_out_cap(
    uint8_t **buf,
    size_t *cap,
    size_t needed,
    size_t max_out_bytes
) {
  if (needed > max_out_bytes) return false;
  if (needed <= *cap) return true;
  size_t next = (*cap == 0) ? 4096U : *cap;
  while (next < needed) {
    if (next > max_out_bytes / 2U) {
      next = max_out_bytes;
      break;
    }
    next *= 2U;
  }
  if (next < needed) return false;
  uint8_t *nbuf = (uint8_t *)realloc(*buf, next);
  if (!nbuf) return false;
  *buf = nbuf;
  *cap = next;
  return true;
}

static bool decode_seq_mode_table(
    zstd_workspace *ws,
    zstd_fse_table *tbl,
    uint32_t mode,
    const int16_t *predef_norm,
    uint32_t predef_max_sym,
    uint32_t predef_log,
    uint32_t max_sym_limit,
    uint32_t max_log_limit,
    const uint8_t **p,
    const uint8_t *end
) {
  switch (mode) {
    case 0: // Predefined_Mode
      return fse_build_table(ws, tbl, predef_norm, predef_max_sym, predef_log);
    case 1: // RLE_Mode
      if (*p >= end) return false;
      if (**p > max_sym_limit) return false;
      fse_build_rle(tbl, **p);
      (*p)++;
      return true;
    case 2: { // FSE_Compressed_Mode
      size_t used = 0;
      if (!fse_read_ncount_and_build(
              ws,
              tbl,
              *p,
              (size_t)(end - *p),
              max_sym_limit,
              max_log_limit,
              &used
          )) {
        return false;
      }
      *p += used;
      return true;
    }
    case 3: // Repeat_Mode
      return tbl->valid;
    default:
      return false;
  }
}

static pmc_zstd_status decode_compressed_block(
    zstd_workspace *ws,
    const uint8_t *block_src,
    size_t block_size,
    uint64_t window_size,
    size_t max_out_bytes,
    uint8_t **out_buf,
    size_t *out_cap,
    size_t *out_pos
) {
  if (block_size == 0) return PMC_ZSTD_ERR_CORRUPT;
  const uint8_t *p = block_src;
  const uint8_t *end = block_src + block_size;

  // 1. Literals Section
  uint8_t lit_b0 = p[0];
  uint32_t lit_type = lit_b0 & 3U;
  uint32_t size_fmt = (lit_b0 >> 2) & 3U;
  size_t regen_size = 0;
  size_t comp_size = 0;
  bool four_streams = false;

  if (lit_type == 0 || lit_type == 1) {
    if ((size_fmt & 1U) == 0) {
      regen_size = (size_t)(lit_b0 >> 3);
      p += 1;
    } else if (size_fmt == 1U) {
      if ((size_t)(end - p) < 2U) return PMC_ZSTD_ERR_CORRUPT;
      regen_size = (size_t)(lit_b0 >> 4) | ((size_t)p[1] << 4);
      p += 2;
    } else {
      if ((size_t)(end - p) < 3U) return PMC_ZSTD_ERR_CORRUPT;
      regen_size = (size_t)(lit_b0 >> 4) | ((size_t)p[1] << 4) | ((size_t)p[2] << 12);
      p += 3;
    }
    if (regen_size > ZSTD_BLOCK_MAX_SIZE) return PMC_ZSTD_ERR_CORRUPT;

    if (lit_type == 0) {
      if ((size_t)(end - p) < regen_size) return PMC_ZSTD_ERR_CORRUPT;
      if (regen_size > 0) memcpy(ws->literals, p, regen_size);
      p += regen_size;
    } else {
      if (p >= end) return PMC_ZSTD_ERR_CORRUPT;
      uint8_t rle_byte = *p++;
      if (regen_size > 0) memset(ws->literals, rle_byte, regen_size);
    }
  } else {
    if (size_fmt == 0U || size_fmt == 1U) {
      if ((size_t)(end - p) < 3U) return PMC_ZSTD_ERR_CORRUPT;
      uint32_t u24 = (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16);
      regen_size = (size_t)((u24 >> 4) & 0x3FFU);
      comp_size = (size_t)(u24 >> 14);
      four_streams = (size_fmt == 1U);
      p += 3;
    } else if (size_fmt == 2U) {
      if ((size_t)(end - p) < 4U) return PMC_ZSTD_ERR_CORRUPT;
      uint32_t u32 = rd_le32(p);
      regen_size = (size_t)((u32 >> 4) & 0x3FFFU);
      comp_size = (size_t)(u32 >> 18);
      four_streams = true;
      p += 4;
    } else {
      if ((size_t)(end - p) < 5U) return PMC_ZSTD_ERR_CORRUPT;
      uint64_t u40 = (uint64_t)rd_le32(p) | ((uint64_t)p[4] << 32);
      regen_size = (size_t)((u40 >> 4) & 0x3FFFFULL);
      comp_size = (size_t)(u40 >> 22);
      four_streams = true;
      p += 5;
    }

    if (regen_size > ZSTD_BLOCK_MAX_SIZE || comp_size == 0 || (size_t)(end - p) < comp_size) {
      return PMC_ZSTD_ERR_CORRUPT;
    }

    const uint8_t *lit_src = p;
    size_t lit_rem = comp_size;
    p += comp_size;

    if (lit_type == 2U) {
      size_t tree_bytes = 0;
      if (!huf_read_tree(ws, lit_src, lit_rem, &tree_bytes) || tree_bytes >= lit_rem) {
        return PMC_ZSTD_ERR_CORRUPT;
      }
      lit_src += tree_bytes;
      lit_rem -= tree_bytes;
    } else if (!ws->huf.valid) {
      return PMC_ZSTD_ERR_CORRUPT;
    }

    if (!four_streams) {
      if (!huf_decode_single_stream(&ws->huf, lit_src, lit_rem, ws->literals, regen_size)) {
        return PMC_ZSTD_ERR_CORRUPT;
      }
    } else {
      if (lit_rem < 6U || regen_size < 4U) return PMC_ZSTD_ERR_CORRUPT;
      size_t s1 = rd_le16(lit_src + 0);
      size_t s2 = rd_le16(lit_src + 2);
      size_t s3 = rd_le16(lit_src + 4);
      if (6U + s1 + s2 + s3 > lit_rem) return PMC_ZSTD_ERR_CORRUPT;
      size_t s4 = lit_rem - 6U - s1 - s2 - s3;

      size_t chunk = (regen_size + 3U) >> 2;
      if (chunk * 3U > regen_size) return PMC_ZSTD_ERR_CORRUPT;
      size_t chunk4 = regen_size - chunk * 3U;

      const uint8_t *sp = lit_src + 6U;
      if (!huf_decode_single_stream(&ws->huf, sp, s1, ws->literals + 0, chunk)) return PMC_ZSTD_ERR_CORRUPT;
      sp += s1;
      if (!huf_decode_single_stream(&ws->huf, sp, s2, ws->literals + chunk, chunk)) return PMC_ZSTD_ERR_CORRUPT;
      sp += s2;
      if (!huf_decode_single_stream(&ws->huf, sp, s3, ws->literals + chunk * 2U, chunk)) return PMC_ZSTD_ERR_CORRUPT;
      sp += s3;
      if (!huf_decode_single_stream(&ws->huf, sp, s4, ws->literals + chunk * 3U, chunk4)) return PMC_ZSTD_ERR_CORRUPT;
    }
  }

  // 2. Sequences Section
  if (p >= end) return PMC_ZSTD_ERR_CORRUPT;
  uint8_t seq_b0 = *p++;
  uint32_t num_seq = 0;
  if (seq_b0 == 0) {
    if (p != end) return PMC_ZSTD_ERR_CORRUPT;
    if (regen_size > max_out_bytes - *out_pos) return PMC_ZSTD_ERR_TOO_LARGE;
    if (!ensure_out_cap(out_buf, out_cap, *out_pos + regen_size, max_out_bytes)) {
      return PMC_ZSTD_ERR_OOM;
    }
    if (regen_size > 0) {
      memcpy(*out_buf + *out_pos, ws->literals, regen_size);
      *out_pos += regen_size;
    }
    return PMC_ZSTD_OK;
  } else if (seq_b0 < 128U) {
    num_seq = seq_b0;
  } else if (seq_b0 < 255U) {
    if (p >= end) return PMC_ZSTD_ERR_CORRUPT;
    num_seq = ((uint32_t)(seq_b0 - 128U) << 8) + (uint32_t)(*p++);
  } else {
    if ((size_t)(end - p) < 2U) return PMC_ZSTD_ERR_CORRUPT;
    num_seq = (uint32_t)rd_le16(p) + 0x7F00U;
    p += 2;
  }

  if (p >= end) return PMC_ZSTD_ERR_CORRUPT;
  uint8_t modes = *p++;
  if ((modes & 3U) != 0) return PMC_ZSTD_ERR_CORRUPT;

  uint32_t ll_mode = (modes >> 6) & 3U;
  uint32_t of_mode = (modes >> 4) & 3U;
  uint32_t ml_mode = (modes >> 2) & 3U;

  if (!decode_seq_mode_table(ws, &ws->fse_ll, ll_mode, ZSTD_LL_DEFAULT_NORM, 35U, 6U, 35U, 9U, &p, end)) {
    return PMC_ZSTD_ERR_CORRUPT;
  }
  if (!decode_seq_mode_table(ws, &ws->fse_of, of_mode, ZSTD_OF_DEFAULT_NORM, 28U, 5U, 31U, 8U, &p, end)) {
    return PMC_ZSTD_ERR_CORRUPT;
  }
  if (!decode_seq_mode_table(ws, &ws->fse_ml, ml_mode, ZSTD_ML_DEFAULT_NORM, 52U, 6U, 52U, 9U, &p, end)) {
    return PMC_ZSTD_ERR_CORRUPT;
  }

  zstd_rev_bits srb;
  if (!rev_bits_init(&srb, p, (size_t)(end - p))) {
    return PMC_ZSTD_ERR_CORRUPT;
  }

  uint32_t st_ll = (uint32_t)rev_bits_read(&srb, ws->fse_ll.table_log, false);
  uint32_t st_of = (uint32_t)rev_bits_read(&srb, ws->fse_of.table_log, false);
  uint32_t st_ml = (uint32_t)rev_bits_read(&srb, ws->fse_ml.table_log, false);
  if (srb.bit_pos < 0) return PMC_ZSTD_ERR_CORRUPT;

  size_t lit_pos = 0;
  size_t block_produced = 0;

  for (uint32_t i = 0; i < num_seq; i++) {
    zstd_fse_entry e_ll = ws->fse_ll.entries[st_ll];
    zstd_fse_entry e_ml = ws->fse_ml.entries[st_ml];
    zstd_fse_entry e_of = ws->fse_of.entries[st_of];

    if (e_ll.symbol > 35U || e_ml.symbol > 52U || e_of.symbol > 31U) {
      return PMC_ZSTD_ERR_CORRUPT;
    }

    // Extra bits order per RFC 8878 §3.1.1.3.2.1.1: OF, then ML, then LL
    uint32_t of_code = e_of.symbol;
    uint64_t of_extra = rev_bits_read(&srb, of_code, false);
    uint64_t offset_raw = (1ULL << of_code) + of_extra;

    uint32_t ml_bits = ZSTD_ML_BITS[e_ml.symbol];
    size_t match_len = (size_t)ZSTD_ML_BASE[e_ml.symbol] + (size_t)rev_bits_read(&srb, ml_bits, false);

    uint32_t ll_bits = ZSTD_LL_BITS[e_ll.symbol];
    size_t lit_len = (size_t)ZSTD_LL_BASE[e_ll.symbol] + (size_t)rev_bits_read(&srb, ll_bits, false);

    if (srb.bit_pos < 0) return PMC_ZSTD_ERR_CORRUPT;

    if (i + 1U < num_seq) {
      // State update order per RFC 8878 §3.1.1.3.2.2: LL, then ML, then OF
      st_ll = e_ll.new_state_base + (uint32_t)rev_bits_read(&srb, e_ll.num_bits, false);
      st_ml = e_ml.new_state_base + (uint32_t)rev_bits_read(&srb, e_ml.num_bits, false);
      st_of = e_of.new_state_base + (uint32_t)rev_bits_read(&srb, e_of.num_bits, false);
      if (srb.bit_pos < 0) return PMC_ZSTD_ERR_CORRUPT;
    }

    // Repeat offset update per RFC 8878 §3.1.1.5
    uint64_t actual_offset = 0;
    if (offset_raw > 3ULL) {
      actual_offset = offset_raw - 3ULL;
      ws->rep[2] = ws->rep[1];
      ws->rep[1] = ws->rep[0];
      ws->rep[0] = actual_offset;
    } else {
      uint64_t idx = offset_raw - 1ULL + (lit_len == 0 ? 1ULL : 0ULL);
      if (idx == 0) {
        actual_offset = ws->rep[0];
      } else if (idx == 1) {
        actual_offset = ws->rep[1];
        ws->rep[1] = ws->rep[0];
        ws->rep[0] = actual_offset;
      } else if (idx == 2) {
        actual_offset = ws->rep[2];
        ws->rep[2] = ws->rep[1];
        ws->rep[1] = ws->rep[0];
        ws->rep[0] = actual_offset;
      } else {
        if (ws->rep[0] <= 1ULL) return PMC_ZSTD_ERR_CORRUPT;
        actual_offset = ws->rep[0] - 1ULL;
        ws->rep[2] = ws->rep[1];
        ws->rep[1] = ws->rep[0];
        ws->rep[0] = actual_offset;
      }
    }

    if (lit_len > regen_size - lit_pos) return PMC_ZSTD_ERR_CORRUPT;
    if (match_len > ZSTD_BLOCK_MAX_SIZE - lit_len) return PMC_ZSTD_ERR_CORRUPT;
    size_t step_bytes = lit_len + match_len;
    if (step_bytes > ZSTD_BLOCK_MAX_SIZE - block_produced) return PMC_ZSTD_ERR_CORRUPT;
    block_produced += step_bytes;
    if (step_bytes > max_out_bytes - *out_pos) return PMC_ZSTD_ERR_TOO_LARGE;
    if (!ensure_out_cap(out_buf, out_cap, *out_pos + step_bytes, max_out_bytes)) {
      return PMC_ZSTD_ERR_OOM;
    }

    if (lit_len > 0) {
      memcpy(*out_buf + *out_pos, ws->literals + lit_pos, lit_len);
      lit_pos += lit_len;
      *out_pos += lit_len;
    }

    if (actual_offset == 0 || actual_offset > *out_pos || actual_offset > window_size) {
      return PMC_ZSTD_ERR_CORRUPT;
    }
    size_t src_off = *out_pos - (size_t)actual_offset;
    uint8_t *dst_ptr = *out_buf + *out_pos;
    const uint8_t *match_ptr = *out_buf + src_off;
    for (size_t m = 0; m < match_len; m++) {
      dst_ptr[m] = match_ptr[m];
    }
    *out_pos += match_len;
  }

  if (srb.bit_pos != 0) return PMC_ZSTD_ERR_CORRUPT;

  // Copy trailing literals
  size_t tail_lit = regen_size - lit_pos;
  if (tail_lit > 0) {
    if (tail_lit > ZSTD_BLOCK_MAX_SIZE - block_produced) return PMC_ZSTD_ERR_CORRUPT;
    block_produced += tail_lit;
    if (tail_lit > max_out_bytes - *out_pos) return PMC_ZSTD_ERR_TOO_LARGE;
    if (!ensure_out_cap(out_buf, out_cap, *out_pos + tail_lit, max_out_bytes)) {
      return PMC_ZSTD_ERR_OOM;
    }
    memcpy(*out_buf + *out_pos, ws->literals + lit_pos, tail_lit);
    *out_pos += tail_lit;
  }
  return PMC_ZSTD_OK;
}

pmc_zstd_status pmc_zstd_decompress(
    const uint8_t *src,
    size_t src_len,
    size_t max_out_bytes,
    uint8_t **out_buf,
    size_t *out_len
) {
  if (!src || !out_buf || !out_len || max_out_bytes == 0) {
    return PMC_ZSTD_ERR_ARGS;
  }
  *out_buf = NULL;
  *out_len = 0;

  size_t pos = 0;
  // Skip leading skippable frames if any
  while (src_len - pos >= 8U) {
    uint32_t magic = rd_le32(src + pos);
    if ((magic & ZSTD_MAGIC_SKIP_MASK) == ZSTD_MAGIC_SKIP_BASE) {
      uint32_t skip_len = rd_le32(src + pos + 4U);
      if (src_len - pos < 8U || (size_t)skip_len > src_len - pos - 8U) return PMC_ZSTD_ERR_CORRUPT;
      pos += 8U + (size_t)skip_len;
    } else {
      break;
    }
  }

  if (src_len - pos < 5U) return PMC_ZSTD_ERR_MAGIC;
  if (rd_le32(src + pos) != ZSTD_MAGIC_FRAME) return PMC_ZSTD_ERR_MAGIC;
  pos += 4U;

  uint8_t fhd = src[pos++];
  uint32_t fcs_flag = (fhd >> 6) & 3U;
  bool single_segment = ((fhd >> 5) & 1U) != 0;
  bool unused_bit = ((fhd >> 4) & 1U) != 0;
  bool reserved_bit = ((fhd >> 3) & 1U) != 0;
  bool has_checksum = ((fhd >> 2) & 1U) != 0;
  uint32_t dict_id_flag = fhd & 3U;

  if (unused_bit || reserved_bit || dict_id_flag != 0) {
    return PMC_ZSTD_ERR_HEADER;
  }

  uint64_t window_size = 0;
  if (!single_segment) {
    if (pos >= src_len) return PMC_ZSTD_ERR_HEADER;
    uint8_t wd = src[pos++];
    uint32_t exp = wd >> 3;
    uint32_t mant = wd & 7U;
    if (10U + exp >= 63U) return PMC_ZSTD_ERR_HEADER;
    uint64_t base = 1ULL << (10U + exp);
    window_size = base + (base >> 3) * (uint64_t)mant;
  }

  bool has_fcs = false;
  uint64_t fcs = 0;
  if (fcs_flag == 0) {
    if (single_segment) {
      if (pos >= src_len) return PMC_ZSTD_ERR_HEADER;
      fcs = src[pos++];
      has_fcs = true;
    }
  } else if (fcs_flag == 1) {
    if (src_len - pos < 2U) return PMC_ZSTD_ERR_HEADER;
    fcs = (uint64_t)rd_le16(src + pos) + 256ULL;
    pos += 2U;
    has_fcs = true;
  } else if (fcs_flag == 2) {
    if (src_len - pos < 4U) return PMC_ZSTD_ERR_HEADER;
    fcs = rd_le32(src + pos);
    pos += 4U;
    has_fcs = true;
  } else {
    if (src_len - pos < 8U) return PMC_ZSTD_ERR_HEADER;
    fcs = rd_le64(src + pos);
    pos += 8U;
    has_fcs = true;
  }

  if (single_segment) {
    window_size = fcs;
  }
  if (has_fcs && fcs > (uint64_t)max_out_bytes) {
    return PMC_ZSTD_ERR_TOO_LARGE;
  }

  zstd_workspace *ws = (zstd_workspace *)calloc(1, sizeof(zstd_workspace));
  if (!ws) return PMC_ZSTD_ERR_OOM;
  ws->rep[0] = 1;
  ws->rep[1] = 4;
  ws->rep[2] = 8;

  size_t init_cap = has_fcs
      ? (fcs > 0 ? (fcs > 65536ULL ? 65536U : (size_t)fcs) : 1U)
      : 4096U;
  if (init_cap > 65536U) init_cap = 65536U;
  if (init_cap > max_out_bytes) init_cap = max_out_bytes;
  uint8_t *buf = (uint8_t *)malloc(init_cap);
  if (!buf) {
    free(ws);
    return PMC_ZSTD_ERR_OOM;
  }
  size_t cap = init_cap;
  size_t produced = 0;
  pmc_zstd_status st = PMC_ZSTD_OK;

  bool last_block = false;
  while (!last_block) {
    if (src_len - pos < 3U) {
      st = PMC_ZSTD_ERR_CORRUPT;
      break;
    }
    uint32_t bh = (uint32_t)src[pos] | ((uint32_t)src[pos + 1] << 8) | ((uint32_t)src[pos + 2] << 16);
    pos += 3U;
    last_block = (bh & 1U) != 0;
    uint32_t btype = (bh >> 1) & 3U;
    size_t bsize = (size_t)(bh >> 3);

    if (btype == 3U || bsize > ZSTD_BLOCK_MAX_SIZE) {
      st = PMC_ZSTD_ERR_CORRUPT;
      break;
    }

    if (btype == 0U) { // Raw_Block
      if (bsize > src_len - pos) {
        st = PMC_ZSTD_ERR_CORRUPT;
        break;
      }
      if (bsize > max_out_bytes - produced) {
        st = PMC_ZSTD_ERR_TOO_LARGE;
        break;
      }
      if (!ensure_out_cap(&buf, &cap, produced + bsize, max_out_bytes)) {
        st = PMC_ZSTD_ERR_OOM;
        break;
      }
      if (bsize > 0) {
        memcpy(buf + produced, src + pos, bsize);
        produced += bsize;
      }
      pos += bsize;
    } else if (btype == 1U) { // RLE_Block
      if (src_len - pos < 1U) {
        st = PMC_ZSTD_ERR_CORRUPT;
        break;
      }
      uint8_t rle_b = src[pos++];
      if (bsize > max_out_bytes - produced) {
        st = PMC_ZSTD_ERR_TOO_LARGE;
        break;
      }
      if (!ensure_out_cap(&buf, &cap, produced + bsize, max_out_bytes)) {
        st = PMC_ZSTD_ERR_OOM;
        break;
      }
      if (bsize > 0) {
        memset(buf + produced, rle_b, bsize);
        produced += bsize;
      }
    } else { // Compressed_Block
      if (bsize > src_len - pos) {
        st = PMC_ZSTD_ERR_CORRUPT;
        break;
      }
      st = decode_compressed_block(
          ws,
          src + pos,
          bsize,
          window_size,
          max_out_bytes,
          &buf,
          &cap,
          &produced
      );
      if (st != PMC_ZSTD_OK) break;
      pos += bsize;
    }
  }

  if (st == PMC_ZSTD_OK && has_fcs && (uint64_t)produced != fcs) {
    st = PMC_ZSTD_ERR_CORRUPT;
  }

  if (st == PMC_ZSTD_OK && has_checksum) {
    if (src_len - pos < 4U) {
      st = PMC_ZSTD_ERR_CORRUPT;
    } else {
      uint32_t expected = rd_le32(src + pos);
      pos += 4U;
      xxh64_state xst;
      xxh64_init(&xst);
      xxh64_update(&xst, buf, produced);
      if (xxh64_digest_low32(&xst) != expected) {
        st = PMC_ZSTD_ERR_CHECKSUM;
      }
    }
  }

  // Allow trailing skippable frames only; reject trailing garbage
  while (st == PMC_ZSTD_OK && pos < src_len) {
    if (src_len - pos < 8U) {
      st = PMC_ZSTD_ERR_CORRUPT;
      break;
    }
    uint32_t magic = rd_le32(src + pos);
    if ((magic & ZSTD_MAGIC_SKIP_MASK) != ZSTD_MAGIC_SKIP_BASE) {
      st = PMC_ZSTD_ERR_CORRUPT;
      break;
    }
    uint32_t skip_len = rd_le32(src + pos + 4U);
    if (src_len - pos < 8U || (size_t)skip_len > src_len - pos - 8U) {
      st = PMC_ZSTD_ERR_CORRUPT;
      break;
    }
    pos += 8U + (size_t)skip_len;
  }

  free(ws);
  if (st != PMC_ZSTD_OK) {
    free(buf);
    return st;
  }
  *out_buf = buf;
  *out_len = produced;
  return PMC_ZSTD_OK;
}

void pmc_zstd_free(void *ptr) {
  free(ptr);
}
