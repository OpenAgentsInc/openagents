// Firm reason: 6 (opaque C header exposing #authority Coax OTA binary-magic/PSB1/WGSL guards and compact PQ4A/IQ4_NL/GGUF edge-decoder mmap bridge to Swift; #15081).
#ifndef PSIONIC_MOBILE_COALESCE_EDGE_BRIDGE_H
#define PSIONIC_MOBILE_COALESCE_EDGE_BRIDGE_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct coalesce_ota_health_eval {
  bool promoted;
  bool rolled_back;
  bool quarantined;
  int32_t next_strikes;
  int32_t selected_slot;
} coalesce_ota_health_eval_t;

typedef struct coalesce_edge_admission {
  bool admitted;
  int64_t dirty_gpu_bytes;
  int64_t wired_gpu_ple_bytes;
  int64_t cpu_lazy_ple_mmap_bytes;
  int64_t safe_budget_bytes;
  int32_t max_safe_ctx_tokens;
} coalesce_edge_admission_t;

typedef struct coalesce_edge_stats {
  bool loaded;
  int32_t container_kind;
  int32_t quant_format;
  int64_t pack_bytes;
  int64_t dirty_gpu_bytes;
  int64_t wired_gpu_ple_bytes;
  int64_t cpu_lazy_ple_mmap_bytes;
  int64_t safe_budget_bytes;
  int32_t max_safe_ctx_tokens;
  int64_t bg_fg_cycles;
  int64_t gpu_kill_count;
  int64_t last_drain_ms;
  int64_t max_drain_ms;
  int64_t parameter_count;
  char arch[32];
} coalesce_edge_stats_t;

const char *coalesce_edge_bridge_schema_id(void);
bool coalesce_edge_bridge_admit_pack_size(int64_t pack_bytes, int64_t ple_mmap_bytes);

// #authority ota-pmu1.coax asset binary-magic, PSB1 watermark, Ed25519, and 30s WGSL health window
const char *coalesce_edge_pmu_schema_id(void);
bool coalesce_edge_pmu_admit_asset_path(const char *rel_path);
bool coalesce_edge_pmu_admit_manifest_paths(const char *paths_newline_sep);
bool coalesce_edge_pmu_admit_asset(const char *rel_path, const uint8_t *raw_bytes, size_t raw_len);
bool coalesce_edge_pmu_has_exec_magic(const uint8_t *raw_bytes, size_t raw_len);
int64_t coalesce_edge_pmu_select_boot_slot(
    int64_t embedded_gen,
    int64_t active_gen,
    int64_t staged_gen,
    int64_t staged_strikes,
    int64_t quarantined_gen
);
bool coalesce_edge_pmu_can_apply_safe_boundary(
    bool voice_active,
    bool turn_active,
    bool approval_pending,
    bool psb1_saved_or_no_draft
);
bool coalesce_edge_pmu_verify_manifest(
    const uint8_t *canonical_msg,
    size_t msg_len,
    const uint8_t *sig64,
    size_t sig_len,
    const char *manifest_fp,
    const char *host_fp,
    int64_t generation,
    int64_t embedded_gen,
    int64_t active_gen,
    int64_t quarantined_gen,
    const char *paths_newline_sep
);
bool coalesce_edge_pmu_verify_manifest_with_key(
    const uint8_t *pubkey32,
    size_t pubkey_len,
    const uint8_t *canonical_msg,
    size_t msg_len,
    const uint8_t *sig64,
    size_t sig_len,
    const char *manifest_fp,
    const char *host_fp,
    int64_t generation,
    int64_t embedded_gen,
    int64_t active_gen,
    int64_t quarantined_gen,
    const char *paths_newline_sep
);
bool coalesce_edge_verify_release_ed25519(
    const uint8_t *msg,
    size_t msg_len,
    const uint8_t *sig64,
    size_t sig_len
);
uint64_t coalesce_edge_psb1_fnv1a64(const uint8_t *payload, size_t len);
bool coalesce_edge_psb1_verify_envelope(const uint8_t *buf, size_t len);
bool coalesce_edge_ed25519_verify(
    const uint8_t *pubkey32,
    size_t pubkey_len,
    const uint8_t *msg,
    size_t msg_len,
    const uint8_t *sig64,
    size_t sig_len
);
coalesce_ota_health_eval_t coalesce_edge_pmu_eval_health_window(
    int64_t embedded_gen,
    int64_t active_gen,
    int64_t staged_gen,
    int64_t prev_strikes,
    int64_t quarantined_gen,
    bool boot_interactive,
    bool wgsl_compile_ok,
    int64_t elapsed_ms
);

// #authority edge-decoder-policy.coax + mobile-pq4a-decode.c read-only mmap & PLE lazy-mmap
int64_t coalesce_edge_sample_available_jetsam_bytes(void);
int32_t coalesce_edge_bridge_detect_pack_magic(const uint8_t *hdr, size_t len);
bool coalesce_edge_bridge_sha256_file(const char *file_path, char out_hex65[65], int64_t *out_bytes);
coalesce_edge_admission_t coalesce_edge_bridge_admit_load(
    int64_t available_jetsam_bytes,
    int64_t working_set_bytes,
    int64_t reserve_bytes,
    int64_t pack_bytes,
    int64_t trunk_gpu_bytes,
    int64_t ple_mmap_bytes,
    int64_t kv_bytes_per_token,
    int64_t requested_ctx_tokens,
    int64_t thermal_state,
    bool sha256_verified,
    bool manifest_sig_verified
);

int64_t coalesce_edge_bridge_open_decoder(
    const char *pack_path,
    const char *optional_ple_path,
    int64_t explicit_ple_bytes,
    int64_t available_jetsam_bytes,
    int64_t working_set_bytes,
    int64_t reserve_bytes,
    int64_t kv_bytes_per_token,
    int64_t requested_ctx_tokens,
    int64_t thermal_state,
    bool sha256_verified,
    bool manifest_sig_verified
);
void coalesce_edge_bridge_close_decoder(int64_t handle);
bool coalesce_edge_bridge_get_stats(int64_t handle, coalesce_edge_stats_t *out_stats);
bool coalesce_edge_bridge_drain_background(int64_t handle, int64_t *out_drain_ms);
bool coalesce_edge_bridge_resume_foreground(int64_t handle);
size_t coalesce_edge_bridge_summarize_diff(
    int64_t handle,
    const char *diff_utf8,
    size_t diff_len,
    char *out_buf,
    size_t out_cap,
    int64_t *out_ple_rows
);

#ifdef __cplusplus
}
#endif

#endif
