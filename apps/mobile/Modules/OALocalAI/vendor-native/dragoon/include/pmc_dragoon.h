#ifndef PMC_DRAGOON_H
#define PMC_DRAGOON_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct {
    bool    loaded;
    int32_t ffn_width;
    int64_t file_bytes;
    double  load_ms;
    char    backend[64];
    char    sha256[65];
} pmc_dragoon_info_t;

typedef struct {
    int32_t input_tokens;
    int32_t raw_input_tokens;
    int32_t output_tokens;
    int32_t ffn_width;
    int32_t verbatim_appended;
    int32_t hallucinated_dropped;
    double  prefill_ms;
    double  decode_ms;
    double  total_ms;
    double  tokens_per_sec;
} pmc_dragoon_compact_stats_t;

// Loads Dragoon-Compact-300M (DQ8V0001) + zealot-bpe-32k.zbpe with writable cache_dir for `.dq8t` sidecar.
int pmc_dragoon_load(
    const char *dq8_path,
    const char *zbpe_path,
    const char *cache_dir,
    int32_t default_ffn_width,
    char *err_buf,
    size_t err_cap
);

void pmc_dragoon_unload(void);
bool pmc_dragoon_is_loaded(void);
bool pmc_dragoon_get_info(pmc_dragoon_info_t *out_info);

// Runs S1.5 Dragoon-Compact-300M on `tool_output` for `goal` with deterministic verbatim error verification.
// Caller frees `*out_text` via `pmc_dragoon_free_str`.
int pmc_dragoon_compact(
    const char *goal,
    const char *tool_output,
    size_t tool_output_len,
    int32_t max_tokens,
    int32_t ffn_width,
    char **out_text,
    size_t *out_len,
    pmc_dragoon_compact_stats_t *out_stats,
    char *err_buf,
    size_t err_cap
);

void pmc_dragoon_free_str(char *ptr);

#ifdef __cplusplus
}
#endif

#endif
