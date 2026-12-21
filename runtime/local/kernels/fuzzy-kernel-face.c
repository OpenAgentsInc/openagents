/* Freestanding Wasm32 C11 ABI bridge for runtime/local/kernels/fuzzy-kernel.coax (#14966). */
#include "fuzzy-kernel.h"

_Noreturn void coax_os_trap(const char *file, int32_t line, const char *what) {
  (void)file;
  (void)line;
  (void)what;
  __builtin_trap();
}

__attribute__((export_name("coax_fuzzy_score")))
int32_t coax_fuzzy_score_wasm(
    const uint8_t *query_ptr,
    int32_t query_len,
    const uint8_t *text_ptr,
    int32_t text_len,
    int32_t case_mode) {
  if (query_len < 0 || text_len < 0) {
    return -1073741824;
  }
  coax_rv_u8 q = { query_ptr, (int64_t)query_len };
  coax_rv_u8 t = { text_ptr, (int64_t)text_len };
  return fuzzy_score_flat(q, t, case_mode);
}

__attribute__((export_name("coax_fuzzy_match_positions")))
int32_t coax_fuzzy_match_positions_wasm(
    const uint8_t *query_ptr,
    int32_t query_len,
    const uint8_t *text_ptr,
    int32_t text_len,
    int32_t case_mode,
    int32_t *out_positions_ptr,
    int32_t out_positions_cap) {
  if (query_len < 0 || text_len < 0 || out_positions_cap < 0) {
    return -1;
  }
  coax_rv_u8 q = { query_ptr, (int64_t)query_len };
  coax_rv_u8 t = { text_ptr, (int64_t)text_len };
  coax_v_s32 out = { out_positions_ptr, (int64_t)out_positions_cap };
  return fuzzy_match_positions_flat(q, t, case_mode, out);
}

__attribute__((export_name("coax_fuzzy_rank_flat")))
int32_t coax_fuzzy_rank_flat_wasm(
    const uint8_t *query_ptr,
    int32_t query_len,
    const uint8_t *blob_ptr,
    int32_t blob_len,
    const int32_t *offsets_ptr,
    const int32_t *lengths_ptr,
    int32_t candidate_count,
    int32_t case_mode,
    int32_t limit,
    int32_t *out_indices_ptr,
    int32_t out_indices_cap,
    int32_t *out_scores_ptr,
    int32_t out_scores_cap) {
  if (query_len < 0 || blob_len < 0 || candidate_count < 0 || out_indices_cap < 0 || out_scores_cap < 0) {
    return -1;
  }
  coax_rv_u8 q = { query_ptr, (int64_t)query_len };
  coax_rv_u8 blob = { blob_ptr, (int64_t)blob_len };
  coax_rv_s32 offs = { offsets_ptr, (int64_t)candidate_count };
  coax_rv_s32 lens = { lengths_ptr, (int64_t)candidate_count };
  coax_v_s32 out_idx = { out_indices_ptr, (int64_t)out_indices_cap };
  coax_v_s32 out_sc = { out_scores_ptr, (int64_t)out_scores_cap };
  return fuzzy_rank_flat(q, blob, offs, lens, candidate_count, case_mode, limit, out_idx, out_sc);
}
