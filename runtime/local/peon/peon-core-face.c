/* Firm reason: 5 (Freestanding zero-import wasm32 C11 ABI bridge for peon-core.wasm:
   exports #authority Coax Peon/Zeratul FSMs, secret-scrub, fuzzy-rank, gguf-header,
   and RFC 8878 pmc_zstd decompressor with zero WASI/libc imports and zero JSPI). */
#include "peon-core.h"
#include "pmc_zstd.h"

#include <stddef.h>
#include <stdint.h>
#include <stdbool.h>

extern unsigned char __heap_base;

/* ============================================================================
   1. Freestanding Wasm32 Bump/Reset Allocator & Memory Primitives (0 imports)
   ============================================================================ */

static uintptr_t g_arena_base = 0;
static uintptr_t g_arena_cur = 0;
static uintptr_t g_arena_end = 0;

static void arena_ensure_init(void) {
  if (g_arena_base != 0) return;
  g_arena_base = ((uintptr_t)&__heap_base + 15u) & ~(uintptr_t)15u;
  g_arena_cur = g_arena_base;
  g_arena_end = (uintptr_t)__builtin_wasm_memory_size(0) * 65536u;
}

static void *arena_alloc_raw(size_t n) {
  arena_ensure_init();
  size_t need = (n + 15u) & ~(size_t)15u;
  if (need < 16u) need = 16u;
  /* Store requested size in a 16-byte header so realloc can copy accurately. */
  size_t total = need + 16u;
  if (total < need) return NULL;
  if (g_arena_cur + total > g_arena_end) {
    size_t missing = (g_arena_cur + total) - g_arena_end;
    size_t pages = (missing + 65535u) / 65536u;
    if (pages < 16u) pages = 16u;
    if (__builtin_wasm_memory_grow(0, pages) == (size_t)-1) {
      return NULL;
    }
    g_arena_end = (uintptr_t)__builtin_wasm_memory_size(0) * 65536u;
  }
  uint64_t *hdr = (uint64_t *)g_arena_cur;
  hdr[0] = (uint64_t)n;
  hdr[1] = 0u;
  void *ptr = (void *)(g_arena_cur + 16u);
  g_arena_cur += total;
  return ptr;
}

void *memcpy(void *dst, const void *src, size_t n) {
  uint8_t *d = (uint8_t *)dst;
  const uint8_t *s = (const uint8_t *)src;
  for (size_t i = 0; i < n; i++) d[i] = s[i];
  return dst;
}

void *memmove(void *dst, const void *src, size_t n) {
  uint8_t *d = (uint8_t *)dst;
  const uint8_t *s = (const uint8_t *)src;
  if (d < s) {
    for (size_t i = 0; i < n; i++) d[i] = s[i];
  } else if (d > s) {
    for (size_t i = n; i > 0; i--) d[i - 1] = s[i - 1];
  }
  return dst;
}

void *memset(void *dst, int c, size_t n) {
  uint8_t *d = (uint8_t *)dst;
  uint8_t v = (uint8_t)c;
  for (size_t i = 0; i < n; i++) d[i] = v;
  return dst;
}

void *malloc(size_t n) {
  return arena_alloc_raw(n);
}

void *calloc(size_t count, size_t size) {
  if (count != 0 && size > ((size_t)-1) / count) return NULL;
  size_t total = count * size;
  void *p = arena_alloc_raw(total);
  if (p) memset(p, 0, total);
  return p;
}

void *realloc(void *ptr, size_t new_size) {
  if (!ptr) return malloc(new_size);
  uint64_t old_size = ((uint64_t *)ptr)[-2];
  if (new_size <= (size_t)old_size) return ptr;
  void *next = malloc(new_size);
  if (!next) return NULL;
  memcpy(next, ptr, (size_t)old_size);
  return next;
}

void free(void *ptr) {
  (void)ptr;
}

_Noreturn void coax_os_trap(const char *file, int32_t line, const char *what) {
  (void)file;
  (void)line;
  (void)what;
  __builtin_trap();
}

/* Scratch arena exports for host JS zero-copy checked marshalling */
__attribute__((export_name("peon_alloc")))
void *peon_alloc_wasm(int32_t bytes) {
  if (bytes <= 0) return NULL;
  return arena_alloc_raw((size_t)bytes);
}

__attribute__((export_name("peon_arena_mark")))
uint32_t peon_arena_mark_wasm(void) {
  arena_ensure_init();
  return (uint32_t)g_arena_cur;
}

__attribute__((export_name("peon_arena_reset")))
void peon_arena_reset_wasm(uint32_t mark) {
  arena_ensure_init();
  if ((uintptr_t)mark >= g_arena_base && (uintptr_t)mark <= g_arena_cur) {
    g_arena_cur = (uintptr_t)mark;
  }
}

/* ============================================================================
   2. Static Single-Worker State Slots (Zero Heap Leaks Across Rounds)
   ============================================================================ */

static coax_t_ZllLoopState g_zll_loop;
static coax_t_ZllWorkingMemory g_zll_wm;
static coax_t_PeonSteerQueue g_steer;
static coax_t_PeonRecoveryState g_rec;
static uint8_t *g_last_zstd_ptr = NULL;
static int32_t g_last_zstd_len = 0;

static int32_t copy_coax_str_out(coax_string s, uint8_t *out, int32_t out_cap) {
  if (!out || out_cap <= 0) return 0;
  if (!s.data || s.count <= 0) return 0;
  int32_t n = (int32_t)s.count;
  if (n > out_cap) n = out_cap;
  memcpy(out, s.data, (size_t)n);
  return n;
}

/* ============================================================================
   3. Zeratul Local Loop (#authority zeratul-local-loop.coax)
   ============================================================================ */

__attribute__((export_name("peon_zll_reset")))
void peon_zll_reset_wasm(void) {
  coax_v_t_ZllLoopState lv = { &g_zll_loop, 1 };
  coax_v_t_ZllWorkingMemory wv = { &g_zll_wm, 1 };
  zll_state_init(lv);
  zll_wm_init(wv);
}

__attribute__((export_name("peon_zll_tool_count")))
int32_t peon_zll_tool_count_wasm(void) {
  return (int32_t)zll_tool_count();
}

__attribute__((export_name("peon_zll_allowed_mask")))
uint32_t peon_zll_allowed_mask_wasm(int32_t has_repo_pack) {
  return zll_allowed_tool_mask(has_repo_pack != 0);
}

__attribute__((export_name("peon_zll_tool_is_callable")))
int32_t peon_zll_tool_is_callable_wasm(int32_t tool_id, uint32_t allowed_mask) {
  return zll_tool_is_callable((int64_t)tool_id, allowed_mask) ? 1 : 0;
}

__attribute__((export_name("peon_zll_tool_is_mutating")))
int32_t peon_zll_tool_is_mutating_wasm(int32_t tool_id) {
  return zll_tool_is_mutating((int64_t)tool_id) ? 1 : 0;
}

__attribute__((export_name("peon_zll_tool_name")))
int32_t peon_zll_tool_name_wasm(int32_t tool_id, uint8_t *out, int32_t out_cap) {
  return copy_coax_str_out(zll_tool_name((int64_t)tool_id), out, out_cap);
}

__attribute__((export_name("peon_zll_tool_id_from_name")))
int32_t peon_zll_tool_id_from_name_wasm(const uint8_t *name, int32_t name_len) {
  if (!name || name_len < 0) return -1;
  coax_string s = { (const char *)name, (int64_t)name_len };
  return (int32_t)zll_tool_id_from_name(s);
}

__attribute__((export_name("peon_zll_tool_schema_json")))
int32_t peon_zll_tool_schema_json_wasm(int32_t tool_id, uint8_t *out, int32_t out_cap) {
  return copy_coax_str_out(zll_tool_schema_json((int64_t)tool_id), out, out_cap);
}

/* Writes 5 int32s to out5: [mode, allowed_tool_mask, forced_tool_id, max_gen_tokens, compact_budget_chars] */
__attribute__((export_name("peon_zll_plan_round")))
int32_t peon_zll_plan_round_wasm(
    int32_t round_idx,
    int32_t max_rounds,
    int32_t max_ctx,
    int32_t prompt_est_tokens,
    int32_t has_repo_pack,
    int32_t s1_route_class,
    int32_t s1_action_id,
    int32_t s1_action_conf_q15,
    int32_t *out5) {
  if (!out5) return -1;
  coax_v_t_ZllLoopState lv = { &g_zll_loop, 1 };
  coax_t_ZllRoundPlan p = zll_plan_round_for_state(
      lv,
      (int64_t)round_idx,
      (int64_t)max_rounds,
      (int64_t)max_ctx,
      (int64_t)prompt_est_tokens,
      has_repo_pack != 0,
      (int64_t)s1_route_class,
      (int64_t)s1_action_id,
      (int64_t)s1_action_conf_q15);
  out5[0] = (int32_t)p.mode;
  out5[1] = (int32_t)p.allowed_tool_mask;
  out5[2] = (int32_t)p.forced_tool_id;
  out5[3] = (int32_t)p.max_gen_tokens;
  out5[4] = (int32_t)p.compact_budget_chars;
  return 0;
}

__attribute__((export_name("peon_zll_admit_tool_call")))
int32_t peon_zll_admit_tool_call_wasm(
    int32_t tool_id,
    const uint8_t *args_ptr,
    int32_t args_len,
    uint32_t allowed_mask) {
  coax_string a = { (const char *)(args_ptr ? args_ptr : (const uint8_t *)""), args_len > 0 ? (int64_t)args_len : 0 };
  uint64_t h = zll_fnv1a64(a);
  coax_v_t_ZllLoopState lv = { &g_zll_loop, 1 };
  return (int32_t)zll_admit_tool_call(lv, (int64_t)tool_id, h, allowed_mask);
}

__attribute__((export_name("peon_zll_record_tool_outcome")))
int32_t peon_zll_record_tool_outcome_wasm(int32_t tool_id, int32_t ok) {
  coax_v_t_ZllLoopState lv = { &g_zll_loop, 1 };
  return zll_record_tool_outcome(lv, (int64_t)tool_id, ok != 0) ? 1 : 0;
}

__attribute__((export_name("peon_zll_wm_set_goal")))
int32_t peon_zll_wm_set_goal_wasm(
    const uint8_t *goal_ptr, int32_t goal_len,
    const uint8_t *repo_ptr, int32_t repo_len,
    int32_t round_idx, int32_t max_rounds) {
  coax_v_t_ZllWorkingMemory wv = { &g_zll_wm, 1 };
  coax_string g = { (const char *)(goal_ptr ? goal_ptr : (const uint8_t *)""), goal_len > 0 ? (int64_t)goal_len : 0 };
  coax_string r = { (const char *)(repo_ptr ? repo_ptr : (const uint8_t *)""), repo_len > 0 ? (int64_t)repo_len : 0 };
  return (int32_t)zll_wm_set_goal(wv, g, r, (int64_t)round_idx, (int64_t)max_rounds);
}

__attribute__((export_name("peon_zll_wm_upsert_file")))
int32_t peon_zll_wm_upsert_file_wasm(
    const uint8_t *path_ptr, int32_t path_len,
    int32_t start_line, int32_t end_line, int32_t relevance_q15,
    const uint8_t *ex_ptr, int32_t ex_len) {
  coax_v_t_ZllWorkingMemory wv = { &g_zll_wm, 1 };
  coax_string p = { (const char *)(path_ptr ? path_ptr : (const uint8_t *)""), path_len > 0 ? (int64_t)path_len : 0 };
  coax_string ex = { (const char *)(ex_ptr ? ex_ptr : (const uint8_t *)""), ex_len > 0 ? (int64_t)ex_len : 0 };
  return (int32_t)zll_wm_upsert_file_slot(wv, p, (int64_t)start_line, (int64_t)end_line, (int64_t)relevance_q15, ex);
}

__attribute__((export_name("peon_zll_wm_record_digest")))
int32_t peon_zll_wm_record_digest_wasm(
    int32_t tool_id, int32_t round_idx, int32_t ok,
    const uint8_t *label_ptr, int32_t label_len,
    const uint8_t *dig_ptr, int32_t dig_len) {
  coax_v_t_ZllWorkingMemory wv = { &g_zll_wm, 1 };
  coax_string lb = { (const char *)(label_ptr ? label_ptr : (const uint8_t *)""), label_len > 0 ? (int64_t)label_len : 0 };
  coax_string dg = { (const char *)(dig_ptr ? dig_ptr : (const uint8_t *)""), dig_len > 0 ? (int64_t)dig_len : 0 };
  return (int32_t)zll_wm_record_tool_digest(wv, (int64_t)tool_id, (int64_t)round_idx, ok != 0, lb, dg);
}

__attribute__((export_name("peon_zll_compile_prompt")))
int32_t peon_zll_compile_prompt_wasm(
    int32_t stage, uint32_t allowed_mask, int32_t target_tool_id,
    const uint8_t *note_ptr, int32_t note_len,
    int32_t max_prompt_bytes, uint8_t *out_ptr, int32_t out_cap) {
  if (!out_ptr || out_cap <= 0) return 0;
  coax_v_t_ZllWorkingMemory wv = { &g_zll_wm, 1 };
  coax_string note = { (const char *)(note_ptr ? note_ptr : (const uint8_t *)""), note_len > 0 ? (int64_t)note_len : 0 };
  coax_v_u8 out = { out_ptr, (int64_t)out_cap };
  return (int32_t)zll_compile_micro_context(
      wv, (int64_t)stage, allowed_mask, (int64_t)target_tool_id, note, (int64_t)max_prompt_bytes, out);
}

/* ============================================================================
   4. Peon Live Steering, Recovery & Tool Repair (#authority)
   ============================================================================ */

__attribute__((export_name("peon_steer_reset")))
int32_t peon_steer_reset_wasm(void) {
  coax_v_t_PeonSteerQueue q = { &g_steer, 1 };
  return (int32_t)peon_steer_init(q);
}

__attribute__((export_name("peon_steer_push")))
int64_t peon_steer_push_wasm(int32_t byte_len) {
  coax_v_t_PeonSteerQueue q = { &g_steer, 1 };
  return peon_steer_push(q, (int64_t)byte_len);
}

__attribute__((export_name("peon_steer_take")))
int64_t peon_steer_take_wasm(void) {
  coax_v_t_PeonSteerQueue q = { &g_steer, 1 };
  return peon_steer_take_at_boundary(q);
}

__attribute__((export_name("peon_steer_confirm")))
int32_t peon_steer_confirm_wasm(int64_t id) {
  if (id <= 0) return 0;
  coax_v_t_PeonSteerQueue q = { &g_steer, 1 };
  return (int32_t)peon_steer_confirm(q, (uint64_t)id);
}

__attribute__((export_name("peon_steer_withdraw")))
int32_t peon_steer_withdraw_wasm(int64_t id) {
  if (id <= 0) return 0;
  coax_v_t_PeonSteerQueue q = { &g_steer, 1 };
  return (int32_t)peon_steer_withdraw(q, (uint64_t)id);
}

__attribute__((export_name("peon_steer_pending_count")))
int32_t peon_steer_pending_count_wasm(void) {
  coax_rv_t_PeonSteerQueue q = { &g_steer, 1 };
  return (int32_t)peon_steer_pending_count(q);
}

__attribute__((export_name("peon_rec_reset")))
int32_t peon_rec_reset_wasm(void) {
  coax_v_t_PeonRecoveryState st = { &g_rec, 1 };
  return (int32_t)peon_rec_init(st);
}

__attribute__((export_name("peon_rec_next_delay_ms")))
int32_t peon_rec_next_delay_ms_wasm(int32_t attempt, int32_t retry_after_ms, uint64_t seed) {
  return (int32_t)peon_rec_next_delay_ms((int64_t)attempt, (int64_t)retry_after_ms, seed);
}

__attribute__((export_name("peon_rec_record_crash")))
int32_t peon_rec_record_crash_wasm(void) {
  coax_v_t_PeonRecoveryState st = { &g_rec, 1 };
  return (int32_t)peon_rec_record_crash(st);
}

__attribute__((export_name("peon_rec_record_clean_stop")))
int32_t peon_rec_record_clean_stop_wasm(void) {
  coax_v_t_PeonRecoveryState st = { &g_rec, 1 };
  return (int32_t)peon_rec_record_clean_stop(st);
}

__attribute__((export_name("peon_rec_check_runaway")))
int32_t peon_rec_check_runaway_wasm(int32_t stream_bytes, uint64_t chunk_hash, int32_t is_repeat) {
  coax_v_t_PeonRecoveryState st = { &g_rec, 1 };
  return (int32_t)peon_rec_check_runaway(st, (int64_t)stream_bytes, chunk_hash, is_repeat != 0);
}

__attribute__((export_name("peon_rec_deadline_check")))
int32_t peon_rec_deadline_check_wasm(
    int32_t phase, int64_t now_ms, int64_t ref_ms,
    int64_t connect_ms, int64_t first_resp_ms, int64_t stall_ms) {
  return (int32_t)peon_rec_deadline_check(
      (int64_t)phase, now_ms, ref_ms, connect_ms, first_resp_ms, stall_ms);
}

__attribute__((export_name("peon_rec_detect_period")))
int32_t peon_rec_detect_period_wasm(const uint8_t *buf, int32_t len, int32_t min_p, int32_t max_p) {
  if (!buf || len < 0) return 0;
  coax_string s = { (const char *)buf, (int64_t)len };
  return (int32_t)peon_rec_detect_period(s, (int64_t)min_p, (int64_t)max_p);
}

__attribute__((export_name("peon_is_nullish_str")))
int32_t peon_is_nullish_str_wasm(const uint8_t *src, int32_t len) {
  if (!src || len < 0) return 0;
  coax_string s = { (const char *)src, (int64_t)len };
  return (int32_t)peon_is_nullish_optional_str(s);
}

__attribute__((export_name("peon_unwrap_autolink")))
int32_t peon_unwrap_autolink_wasm(const uint8_t *src, int32_t len, uint8_t *out, int32_t out_cap) {
  if (!src || len < 0 || !out || out_cap < 0) return -1;
  coax_string s = { (const char *)src, (int64_t)len };
  coax_v_u8 ov = { out, (int64_t)out_cap };
  return (int32_t)peon_unwrap_markdown_autolink(s, ov);
}

__attribute__((export_name("peon_escape_control_tags")))
int32_t peon_escape_control_tags_wasm(const uint8_t *src, int32_t len, uint8_t *out, int32_t out_cap) {
  if (!src || len < 0 || !out || out_cap < 0) return -1;
  coax_string s = { (const char *)src, (int64_t)len };
  coax_v_u8 ov = { out, (int64_t)out_cap };
  return (int32_t)peon_escape_control_tags(s, ov);
}

__attribute__((export_name("peon_escape_s8")))
int32_t peon_escape_s8_wasm(const uint8_t *src, int32_t len, uint8_t *out, int32_t out_cap) {
  if (!src || len < 0 || !out || out_cap < 0) return -1;
  coax_string s = { (const char *)src, (int64_t)len };
  coax_v_u8 ov = { out, (int64_t)out_cap };
  return (int32_t)peon_escape_s8(s, ov);
}

__attribute__((export_name("peon_redact_url")))
int32_t peon_redact_url_wasm(const uint8_t *src, int32_t len, uint8_t *out, int32_t out_cap) {
  if (!src || len < 0 || !out || out_cap < 0) return -1;
  coax_string s = { (const char *)src, (int64_t)len };
  coax_v_u8 ov = { out, (int64_t)out_cap };
  return (int32_t)peon_redact_url(s, ov);
}

__attribute__((export_name("peon_lint_synthesis")))
int32_t peon_lint_synthesis_wasm(const uint8_t *src, int32_t len, int32_t failed_tool_count) {
  if (!src || len < 0) return 2;
  coax_string s = { (const char *)src, (int64_t)len };
  return (int32_t)peon_lint_synthesis(s, (int64_t)failed_tool_count);
}

/* ============================================================================
   5. Leaf Kernels (Secret Scrub, Fuzzy Rank, GGUF Header) & RFC 8878 Zstd
   ============================================================================ */

__attribute__((export_name("peon_secret_scrub_scan")))
int32_t peon_secret_scrub_scan_wasm(const uint8_t *buf, int32_t len, int32_t *out, int32_t out_len) {
  if (!buf || len < 0 || !out || out_len < 0) return -1;
  coax_rv_u8 bv = { buf, (int64_t)len };
  coax_v_s32 ov = { out, (int64_t)out_len };
  return secret_scrub_scan_flat(bv, ov);
}

__attribute__((export_name("peon_fuzzy_rank_flat")))
int32_t peon_fuzzy_rank_flat_wasm(
    const uint8_t *q, int32_t q_len,
    const uint8_t *blob, int32_t blob_len,
    const int32_t *offs, const int32_t *lens, int32_t count,
    int32_t case_mode, int32_t limit,
    int32_t *out_idx, int32_t out_idx_cap,
    int32_t *out_sc, int32_t out_sc_cap) {
  if (q_len < 0 || blob_len < 0 || count < 0 || out_idx_cap < 0 || out_sc_cap < 0) return -1;
  coax_rv_u8 qv = { q, (int64_t)q_len };
  coax_rv_u8 bv = { blob, (int64_t)blob_len };
  coax_rv_s32 ov = { offs, (int64_t)count };
  coax_rv_s32 lv = { lens, (int64_t)count };
  coax_v_s32 iv = { out_idx, (int64_t)out_idx_cap };
  coax_v_s32 sv = { out_sc, (int64_t)out_sc_cap };
  return fuzzy_rank_flat(qv, bv, ov, lv, count, case_mode, limit, iv, sv);
}

__attribute__((export_name("peon_gguf_scan_header")))
int32_t peon_gguf_scan_header_wasm(
    const uint8_t *buf, int32_t len, int64_t total_file_bytes,
    int32_t *out, int32_t out_len) {
  if (!buf || len < 0 || !out || out_len < 0) return -1;
  coax_rv_u8 bv = { buf, (int64_t)len };
  coax_v_s32 ov = { out, (int64_t)out_len };
  return gguf_scan_header_flat(bv, total_file_bytes, ov);
}

__attribute__((export_name("peon_zstd_decompress")))
int32_t peon_zstd_decompress_wasm(const uint8_t *src, int32_t src_len, int32_t max_out) {
  g_last_zstd_ptr = NULL;
  g_last_zstd_len = 0;
  if (!src || src_len <= 0 || max_out <= 0) return (int32_t)PMC_ZSTD_ERR_ARGS;
  uint8_t *out_buf = NULL;
  size_t out_len = 0;
  pmc_zstd_status st = pmc_zstd_decompress(src, (size_t)src_len, (size_t)max_out, &out_buf, &out_len);
  if (st != PMC_ZSTD_OK) return (int32_t)st;
  g_last_zstd_ptr = out_buf;
  g_last_zstd_len = (int32_t)out_len;
  return 0;
}

__attribute__((export_name("peon_zstd_last_ptr")))
uint32_t peon_zstd_last_ptr_wasm(void) {
  return (uint32_t)(uintptr_t)g_last_zstd_ptr;
}

__attribute__((export_name("peon_zstd_last_len")))
int32_t peon_zstd_last_len_wasm(void) {
  return g_last_zstd_len;
}
