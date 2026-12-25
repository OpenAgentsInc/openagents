// Firm reason: 6 (thin C wrapper forwarding Swift OtaSupervisor & EdgeDecoderHost calls into #authority Coax Generated/{coalesce_core,edge_decoder_policy}.c and mobile-pq4a-decode.c; #15081).
#if defined(__APPLE__) && !defined(_DARWIN_C_SOURCE)
#define _DARWIN_C_SOURCE 1
#endif
#include "coalesce-edge-bridge.h"
#include "coalesce_core.h"
#include "edge_decoder_policy.h"
#if defined(__APPLE__)
#include <TargetConditionals.h>
#include <sys/types.h>
#include <sys/sysctl.h>
#if TARGET_OS_IOS
#include <os/proc.h>
#endif
#endif
#include "../../../vendor/psionic/psionic/platform/mobile-pq4a-decode.c"

#include <pthread.h>
#include <string.h>

static coax_string ceb_str(const char *s) {
  return (coax_string){s ? s : "", s ? (int64_t)strlen(s) : 0};
}

static coax_rv_u8 ceb_ru8(const uint8_t *ptr, size_t len) {
  static const uint8_t dummy = 0;
  return (coax_rv_u8){
      .data = (ptr && len > 0) ? ptr : &dummy,
      .count = (ptr && len > 0) ? (int64_t)len : 0
  };
}

static coax_v_u8 ceb_u8(const uint8_t *ptr, size_t len) {
  static uint8_t dummy = 0;
  return (coax_v_u8){
      .data = (ptr && len > 0) ? (uint8_t *)(uintptr_t)ptr : &dummy,
      .count = (ptr && len > 0) ? (int64_t)len : 0
  };
}

static const uint8_t k_coalesce_release_pubkey32[32] = {
    0x3f, 0xdb, 0x2d, 0x79, 0xab, 0x13, 0x29, 0x1c,
    0x7a, 0x82, 0xbf, 0x50, 0x42, 0x56, 0xda, 0x87,
    0x89, 0x17, 0x9b, 0x5e, 0xda, 0x02, 0x1d, 0xb0,
    0x2c, 0x72, 0xc0, 0x2f, 0xe4, 0xf1, 0xc1, 0xa9
};

const char *coalesce_edge_bridge_schema_id(void) {
  return edp_schema_id().data;
}

const char *coalesce_edge_pmu_schema_id(void) {
  return coalesce_pmu_schema_id().data;
}

bool coalesce_edge_bridge_admit_pack_size(int64_t pack_bytes, int64_t ple_mmap_bytes) {
  return edp_admit_pack_size(pack_bytes, ple_mmap_bytes);
}

bool coalesce_edge_pmu_admit_asset_path(const char *rel_path) {
  return coalesce_pmu_path_safe(ceb_str(rel_path));
}

bool coalesce_edge_pmu_admit_manifest_paths(const char *paths_newline_sep) {
  return coalesce_pmu_admit_manifest_paths(ceb_str(paths_newline_sep));
}

bool coalesce_edge_pmu_admit_asset(const char *rel_path, const uint8_t *raw_bytes, size_t raw_len) {
  return coalesce_pmu_admit_asset(ceb_str(rel_path), ceb_ru8(raw_bytes, raw_len));
}

bool coalesce_edge_pmu_has_exec_magic(const uint8_t *raw_bytes, size_t raw_len) {
  return coalesce_pmu_has_exec_magic(ceb_ru8(raw_bytes, raw_len));
}

int64_t coalesce_edge_pmu_select_boot_slot(
    int64_t embedded_gen,
    int64_t active_gen,
    int64_t staged_gen,
    int64_t staged_strikes,
    int64_t quarantined_gen
) {
  return coalesce_pmu_select_boot_slot(
      embedded_gen,
      active_gen,
      staged_gen,
      staged_strikes,
      quarantined_gen
  );
}

bool coalesce_edge_pmu_can_apply_safe_boundary(
    bool voice_active,
    bool turn_active,
    bool approval_pending,
    bool psb1_saved_or_no_draft
) {
  return coalesce_pmu_can_apply_safe_boundary(
      voice_active,
      turn_active,
      approval_pending,
      psb1_saved_or_no_draft
  );
}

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
) {
  return coalesce_pmu_verify_manifest(
      ceb_u8(canonical_msg, msg_len),
      ceb_u8(sig64, sig_len),
      ceb_str(manifest_fp),
      ceb_str(host_fp),
      generation,
      embedded_gen,
      active_gen,
      quarantined_gen,
      ceb_str(paths_newline_sep)
  );
}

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
) {
  return coalesce_pmu_verify_manifest_with_key(
      ceb_u8(pubkey32, pubkey_len),
      ceb_u8(canonical_msg, msg_len),
      ceb_u8(sig64, sig_len),
      ceb_str(manifest_fp),
      ceb_str(host_fp),
      generation,
      embedded_gen,
      active_gen,
      quarantined_gen,
      ceb_str(paths_newline_sep)
  );
}

bool coalesce_edge_verify_release_ed25519(
    const uint8_t *msg,
    size_t msg_len,
    const uint8_t *sig64,
    size_t sig_len
) {
  return coalesce_pmu_ed25519_verify(
      ceb_u8(k_coalesce_release_pubkey32, sizeof(k_coalesce_release_pubkey32)),
      ceb_u8(msg, msg_len),
      ceb_u8(sig64, sig_len)
  );
}

uint64_t coalesce_edge_psb1_fnv1a64(const uint8_t *payload, size_t len) {
  return coalesce_psb1_fnv1a64(ceb_ru8(payload, len));
}

bool coalesce_edge_psb1_verify_envelope(const uint8_t *buf, size_t len) {
  return coalesce_psb1_verify_envelope(ceb_ru8(buf, len));
}

bool coalesce_edge_ed25519_verify(
    const uint8_t *pubkey32,
    size_t pubkey_len,
    const uint8_t *msg,
    size_t msg_len,
    const uint8_t *sig64,
    size_t sig_len
) {
  return coalesce_pmu_ed25519_verify(
      ceb_u8(pubkey32, pubkey_len),
      ceb_u8(msg, msg_len),
      ceb_u8(sig64, sig_len)
  );
}

coalesce_ota_health_eval_t coalesce_edge_pmu_eval_health_window(
    int64_t embedded_gen,
    int64_t active_gen,
    int64_t staged_gen,
    int64_t prev_strikes,
    int64_t quarantined_gen,
    bool boot_interactive,
    bool wgsl_compile_ok,
    int64_t elapsed_ms
) {
  coax_t_OtaHealthEval r = coalesce_pmu_eval_health_window(
      embedded_gen,
      active_gen,
      staged_gen,
      prev_strikes,
      quarantined_gen,
      boot_interactive,
      wgsl_compile_ok,
      elapsed_ms
  );
  return (coalesce_ota_health_eval_t){
      .promoted = r.promoted,
      .rolled_back = r.rolled_back,
      .quarantined = r.quarantined,
      .next_strikes = r.next_strikes,
      .selected_slot = r.selected_slot
  };
}

int64_t coalesce_edge_sample_available_jetsam_bytes(void) {
#if defined(__APPLE__) && TARGET_OS_IOS
  size_t avail = os_proc_available_memory();
  if (avail >= (size_t)805306368u) {
    return (int64_t)avail;
  }
#endif
#if defined(__APPLE__)
  uint64_t memsize = 0;
  size_t len = sizeof(memsize);
  if (sysctlbyname("hw.memsize", &memsize, &len, NULL, 0) == 0 && memsize > 0) {
    uint64_t half = memsize / 2u;
    return half >= 1073741824ull ? (int64_t)half : (int64_t)memsize;
  }
#endif
  return 4294967296ll;
}

int32_t coalesce_edge_bridge_detect_pack_magic(const uint8_t *hdr, size_t len) {
  return (int32_t)edp_detect_pack_magic(ceb_ru8(hdr, len));
}

bool coalesce_edge_bridge_sha256_file(const char *file_path, char out_hex65[65], int64_t *out_bytes) {
  return mpd_sha256_file_hex(file_path, out_hex65, out_bytes);
}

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
) {
  coax_t_EdgeDecoderAdmission a = edp_admit_edge_decoder_load(
      available_jetsam_bytes,
      working_set_bytes,
      reserve_bytes,
      pack_bytes,
      trunk_gpu_bytes,
      ple_mmap_bytes,
      kv_bytes_per_token,
      requested_ctx_tokens,
      thermal_state,
      sha256_verified,
      manifest_sig_verified
  );
  return (coalesce_edge_admission_t){
      .admitted = a.admitted,
      .dirty_gpu_bytes = a.dirty_gpu_bytes,
      .wired_gpu_ple_bytes = a.wired_gpu_ple_bytes,
      .cpu_lazy_ple_mmap_bytes = a.cpu_lazy_ple_mmap_bytes,
      .safe_budget_bytes = a.safe_budget_bytes,
      .max_safe_ctx_tokens = a.max_safe_ctx_tokens
  };
}

#define CEB_MAX_DECODERS 8
static pthread_mutex_t g_ceb_mu = PTHREAD_MUTEX_INITIALIZER;
static mpd_decoder_t *g_ceb_decoders[CEB_MAX_DECODERS];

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
) {
  mpd_pack_info_t info;
  if (!mpd_inspect_pack(pack_path, explicit_ple_bytes, &info) || !info.valid) {
    return 0;
  }
  int64_t ple_b = info.ple_mmap_bytes;
  if (optional_ple_path != NULL && optional_ple_path[0] != '\0') {
    struct stat pst;
    if (stat(optional_ple_path, &pst) == 0 && pst.st_size > 0) {
      ple_b = (int64_t)pst.st_size;
    }
  }
  int64_t total_pack = info.trunk_gpu_bytes + ple_b;
  coax_t_EdgeDecoderAdmission adm = edp_admit_edge_decoder_load(
      available_jetsam_bytes,
      working_set_bytes,
      reserve_bytes,
      total_pack,
      info.trunk_gpu_bytes,
      ple_b,
      kv_bytes_per_token,
      requested_ctx_tokens,
      thermal_state,
      sha256_verified,
      manifest_sig_verified
  );
  if (!adm.admitted) {
    return 0;
  }
  int64_t est_layers = info.n_layers >= 1 ? (int64_t)info.n_layers : 24;
  int64_t est_head_kv = info.n_head_kv >= 1 ? (int64_t)info.n_head_kv : 2;
  int64_t est_embd = info.n_embd >= 64 ? (int64_t)info.n_embd : 1024;
  int64_t est_ctx = adm.max_safe_ctx_tokens >= 64 ? (int64_t)adm.max_safe_ctx_tokens : 256;
  coax_t_Qwen4MemEstimate q4_est = q4_mobile_edge_estimate(
      info.trunk_gpu_bytes >= 1 ? info.trunk_gpu_bytes : 1,
      ple_b >= 0 ? ple_b : 0,
      est_ctx,
      1, // QWEN4_KV_Q8_0
      est_layers,
      est_head_kv,
      128,
      est_embd,
      151936
  );
  coax_t_Q4MobileEdgeVerdict q4_verdict = q4_mobile_edge_admit(
      q4_est,
      available_jetsam_bytes,
      working_set_bytes
  );
  if (!q4_verdict.admitted || q4_verdict.device_gpu_bytes > adm.safe_budget_bytes) {
    return 0;
  }
  int64_t admitted_dirty = adm.dirty_gpu_bytes >= q4_verdict.device_gpu_bytes
      ? adm.dirty_gpu_bytes
      : q4_verdict.device_gpu_bytes;
  mpd_decoder_t *dec = mpd_open_decoder(
      pack_path,
      optional_ple_path,
      explicit_ple_bytes,
      admitted_dirty,
      adm.safe_budget_bytes,
      adm.max_safe_ctx_tokens
  );
  if (dec == NULL) return 0;

  pthread_mutex_lock(&g_ceb_mu);
  int64_t handle = 0;
  for (int i = 0; i < CEB_MAX_DECODERS; i++) {
    if (g_ceb_decoders[i] == NULL) {
      g_ceb_decoders[i] = dec;
      handle = (int64_t)(i + 1);
      break;
    }
  }
  pthread_mutex_unlock(&g_ceb_mu);
  if (handle == 0) {
    mpd_close_decoder(dec);
  }
  return handle;
}

void coalesce_edge_bridge_close_decoder(int64_t handle) {
  if (handle < 1 || handle > CEB_MAX_DECODERS) return;
  pthread_mutex_lock(&g_ceb_mu);
  mpd_decoder_t *dec = g_ceb_decoders[handle - 1];
  g_ceb_decoders[handle - 1] = NULL;
  pthread_mutex_unlock(&g_ceb_mu);
  if (dec != NULL) {
    mpd_close_decoder(dec);
  }
}

bool coalesce_edge_bridge_get_stats(int64_t handle, coalesce_edge_stats_t *out_stats) {
  if (out_stats == NULL || handle < 1 || handle > CEB_MAX_DECODERS) return false;
  pthread_mutex_lock(&g_ceb_mu);
  mpd_decoder_t *dec = g_ceb_decoders[handle - 1];
  if (dec == NULL) {
    pthread_mutex_unlock(&g_ceb_mu);
    memset(out_stats, 0, sizeof(*out_stats));
    return false;
  }
  mpd_decoder_stats_t s;
  mpd_get_stats(dec, &s);
  pthread_mutex_unlock(&g_ceb_mu);

  out_stats->loaded = s.loaded;
  out_stats->container_kind = s.container_kind;
  out_stats->quant_format = s.quant_format;
  out_stats->pack_bytes = s.pack_bytes;
  out_stats->dirty_gpu_bytes = s.dirty_gpu_bytes;
  out_stats->wired_gpu_ple_bytes = s.wired_gpu_ple_bytes;
  out_stats->cpu_lazy_ple_mmap_bytes = s.cpu_lazy_ple_mmap_bytes;
  out_stats->safe_budget_bytes = s.safe_budget_bytes;
  out_stats->max_safe_ctx_tokens = s.max_safe_ctx_tokens;
  out_stats->bg_fg_cycles = s.bg_fg_cycles;
  out_stats->gpu_kill_count = s.gpu_kill_count;
  out_stats->last_drain_ms = s.last_drain_ms;
  out_stats->max_drain_ms = s.max_drain_ms;
  out_stats->parameter_count = s.parameter_count;
  memcpy(out_stats->arch, s.arch, sizeof(out_stats->arch));
  return true;
}

bool coalesce_edge_bridge_drain_background(int64_t handle, int64_t *out_drain_ms) {
  if (handle < 1 || handle > CEB_MAX_DECODERS) return false;
  pthread_mutex_lock(&g_ceb_mu);
  mpd_decoder_t *dec = g_ceb_decoders[handle - 1];
  if (dec == NULL) {
    pthread_mutex_unlock(&g_ceb_mu);
    return false;
  }
  int64_t drain_ms = 0;
  bool ok = mpd_drain_background(dec, &drain_ms);
  pthread_mutex_unlock(&g_ceb_mu);
  if (out_drain_ms != NULL) *out_drain_ms = drain_ms;
  return ok && edp_admit_bg_drain(drain_ms, 0);
}

bool coalesce_edge_bridge_resume_foreground(int64_t handle) {
  if (handle < 1 || handle > CEB_MAX_DECODERS) return false;
  pthread_mutex_lock(&g_ceb_mu);
  mpd_decoder_t *dec = g_ceb_decoders[handle - 1];
  bool ok = dec != NULL ? mpd_resume_foreground(dec) : false;
  pthread_mutex_unlock(&g_ceb_mu);
  return ok;
}

size_t coalesce_edge_bridge_summarize_diff(
    int64_t handle,
    const char *diff_utf8,
    size_t diff_len,
    char *out_buf,
    size_t out_cap,
    int64_t *out_ple_rows
) {
  if (handle < 1 || handle > CEB_MAX_DECODERS) return 0u;
  pthread_mutex_lock(&g_ceb_mu);
  mpd_decoder_t *dec = g_ceb_decoders[handle - 1];
  size_t n = dec != NULL ? mpd_summarize_diff(dec, diff_utf8, diff_len, out_buf, out_cap, out_ple_rows) : 0u;
  pthread_mutex_unlock(&g_ceb_mu);
  return n;
}
