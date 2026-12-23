// Self-contained heap-allocated C11 RFC 8878 Zstandard single-frame decompressor
// for Psionic Code Mobile PMU1 CAS blobs (#15041).
// Stack usage per call is < 2 KiB (far under -Werror=frame-larger-than=262144).
#ifndef PSIONIC_MOBILE_PMC_ZSTD_H
#define PSIONIC_MOBILE_PMC_ZSTD_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef enum {
  PMC_ZSTD_OK = 0,
  PMC_ZSTD_ERR_ARGS = -1,
  PMC_ZSTD_ERR_MAGIC = -2,
  PMC_ZSTD_ERR_HEADER = -3,
  PMC_ZSTD_ERR_CORRUPT = -4,
  PMC_ZSTD_ERR_TOO_LARGE = -5,
  PMC_ZSTD_ERR_OOM = -6,
  PMC_ZSTD_ERR_CHECKSUM = -7
} pmc_zstd_status;

// Decompresses a single RFC 8878 Zstandard frame (ignoring leading/trailing skippable
// frames 0x184D2A50..0x184D2A5F) into a newly heap-allocated buffer `*out_buf` of
// length `*out_len`, capped at `max_out_bytes` (e.g. 64 MiB).
// Caller owns `*out_buf` on `PMC_ZSTD_OK` and releases it via `pmc_zstd_free(*out_buf)`.
pmc_zstd_status pmc_zstd_decompress(
    const uint8_t *src,
    size_t src_len,
    size_t max_out_bytes,
    uint8_t **out_buf,
    size_t *out_len
);

void pmc_zstd_free(void *ptr);

#ifdef __cplusplus
}
#endif

#endif
