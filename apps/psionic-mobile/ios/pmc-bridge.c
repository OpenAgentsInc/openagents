// Firm reason: 6 (thin C wrapper forwarding Swift MobileBridgeHost calls into #authority Coax compiled in Generated/psionic_mobile_core.c).
#include "pmc-bridge.h"
#include "psionic_mobile_core.h"
#include "coalesce_core.h"
#include <pthread.h>
#include <stdlib.h>
#include <string.h>

static coax_string pmc_s(const char *s) {
  return (coax_string){s ? s : "", s ? (int64_t)strlen(s) : 0};
}

static coax_v_u8 pmc_u8(const uint8_t *ptr, int64_t len) {
  static uint8_t empty = 0;
  if (!ptr || len <= 0) {
    return (coax_v_u8){&empty, 0};
  }
  return (coax_v_u8){(uint8_t *)(uintptr_t)ptr, len};
}

const char *pmc_bridge_schema_id(void) {
  return pmc_schema_id().data;
}

bool pmc_bridge_admit_rpc(const char *method) {
  return pmc_admit_rpc(pmc_s(method));
}

bool pmc_bridge_admit_scheme_path(const char *host, const char *rel_path) {
  return pmc_admit_scheme_path(pmc_s(host), pmc_s(rel_path));
}

bool pmc_bridge_admit_dev_origin(bool is_debug, const char *origin) {
  return pmc_admit_dev_origin(is_debug, pmc_s(origin));
}

int64_t pmc_bridge_ping_ack(int64_t seq) {
  return pmc_ping_ack(seq);
}

bool pmc_bridge_label_is_clean(const char *label) {
  return pmc_label_is_clean(pmc_s(label));
}

bool pmc_bridge_admit_candidate_url(const char *url) {
  return pmc_admit_candidate_url(pmc_s(url));
}

bool pmc_bridge_should_replace_winner(
    bool has_current,
    int64_t cur_rtt_ms,
    bool cand_authed,
    bool cand_server_match,
    int64_t cand_rtt_ms
) {
  return pmc_should_replace_winner(
      has_current,
      cur_rtt_ms,
      cand_authed,
      cand_server_match,
      cand_rtt_ms
  );
}

bool pmc_bridge_can_inline_approve(bool is_truncated, bool has_approval_id) {
  return pmc_can_inline_approve(is_truncated, has_approval_id);
}

bool pmc_bridge_verify_host_proof(
    bool route_is_remote,
    bool has_pinned_key,
    const uint8_t *pinned_pk32,
    int64_t pinned_pk32_len,
    const uint8_t *msg_bytes,
    int64_t msg_bytes_len,
    const uint8_t *sig64,
    int64_t sig64_len,
    bool server_id_match,
    int64_t proof_age_sec
) {
  return pmc_verify_host_proof(
      route_is_remote,
      has_pinned_key,
      pmc_u8(pinned_pk32, pinned_pk32_len),
      pmc_u8(msg_bytes, msg_bytes_len),
      pmc_u8(sig64, sig64_len),
      server_id_match,
      proof_age_sec
  );
}

int64_t pmc_bridge_fuzzy_score(const char *candidate, const char *query) {
  return pmc_fuzzy_score(pmc_s(candidate), pmc_s(query));
}

static coax_v_u8 pmc_u8_slice(const uint8_t *ptr, size_t len) {
  static uint8_t dummy = 0;
  return (coax_v_u8){
      .data = (ptr && len > 0) ? (uint8_t *)(uintptr_t)ptr : &dummy,
      .count = (ptr && len > 0) ? (int64_t)len : 0
  };
}

const char *pmc_bridge_pmu_schema_id(void) {
  return pmu_schema_id().data;
}

bool pmc_bridge_pmu_admit_asset_path(const char *rel_path) {
  return pmu_admit_asset_path(pmc_s(rel_path));
}

bool pmc_bridge_pmu_verify_and_admit_manifest(
    const uint8_t *canonical_msg,
    size_t canonical_msg_len,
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
  return pmu_verify_and_admit_manifest(
      pmc_u8_slice(canonical_msg, canonical_msg_len),
      pmc_u8_slice(sig64, sig_len),
      pmc_s(manifest_fp),
      pmc_s(host_fp),
      generation,
      embedded_gen,
      active_gen,
      quarantined_gen,
      pmc_s(paths_newline_sep)
  );
}

bool pmc_bridge_pmu_verify_and_admit_manifest_with_key(
    const uint8_t *pubkey32,
    size_t pubkey_len,
    const uint8_t *canonical_msg,
    size_t canonical_msg_len,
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
  return pmu_verify_and_admit_manifest_with_key(
      pmc_u8_slice(pubkey32, pubkey_len),
      pmc_u8_slice(canonical_msg, canonical_msg_len),
      pmc_u8_slice(sig64, sig_len),
      pmc_s(manifest_fp),
      pmc_s(host_fp),
      generation,
      embedded_gen,
      active_gen,
      quarantined_gen,
      pmc_s(paths_newline_sep)
  );
}

int64_t pmc_bridge_pmu_select_boot_slot(
    int64_t embedded_gen,
    int64_t active_gen,
    int64_t staged_gen,
    int64_t staged_strikes,
    int64_t quarantined_gen
) {
  return pmu_select_boot_slot(
      embedded_gen,
      active_gen,
      staged_gen,
      staged_strikes,
      quarantined_gen
  );
}

bool pmc_bridge_pmu_should_quarantine_strikes(int64_t strikes) {
  return pmu_should_quarantine_strikes(strikes);
}

bool pmc_bridge_pmu_can_apply_live_reload(
    bool voice_active,
    bool turn_active,
    bool approval_pending,
    bool has_unsent_draft
) {
  return pmu_can_apply_live_reload(
      voice_active,
      turn_active,
      approval_pending,
      has_unsent_draft
  );
}

int64_t pmc_bridge_vad_rms_q15(
    const uint8_t *pcm_i16_le,
    int64_t byte_len,
    int64_t sample_count
) {
  return pmc_vad_rms_q15(pmc_u8(pcm_i16_le, byte_len), sample_count);
}

bool pmc_bridge_echo_barge_in_admit(
    int64_t mic_rms,
    int64_t speaker_ref_rms,
    int64_t echo_tail_ms,
    int64_t noise_floor_rms,
    int64_t consecutive_speech_frames
) {
  return pmc_echo_barge_in_admit(
      mic_rms,
      speaker_ref_rms,
      echo_tail_ms,
      noise_floor_rms,
      consecutive_speech_frames
  );
}

int64_t pmc_bridge_next_tts_sentence_end(
    const char *text,
    int64_t min_chars,
    bool allow_end_of_buffer
) {
  return pmc_next_tts_sentence_end(pmc_s(text), min_chars, allow_end_of_buffer);
}

// ---- Coalesce #authority C11 core & thread-safe CSHM binary slot ring (#15054) ----

#define PMC_SHM_MAX_SLOTS 32
#define PMC_SHM_HEADER_BYTES 32
#define PMC_SHM_MAX_PAYLOAD_BYTES 67108864u

typedef struct {
  bool occupied;
  char slot_id[65];
  uint64_t generation;
  uint64_t last_write_seq;
  uint8_t *framed_bytes;
  size_t framed_len;
} pmc_shm_slot_entry_t;

static pthread_mutex_t g_pmc_shm_mu = PTHREAD_MUTEX_INITIALIZER;
static pmc_shm_slot_entry_t g_pmc_shm_slots[PMC_SHM_MAX_SLOTS];
static uint64_t g_pmc_shm_lru_clock = 0;
static uint64_t g_pmc_shm_evicted_max_gen = 0;

bool pmc_admit_gpu_underlay_frame(
    int32_t draw_calls,
    int64_t upload_bytes,
    int32_t max_draws,
    int64_t max_upload_bytes
) {
  return coalesce_admit_gpu_underlay_frame(draw_calls, upload_bytes, max_draws, max_upload_bytes);
}

static coax_rv_u8 pmc_rv_u8(const uint8_t *ptr, size_t len) {
  static const uint8_t empty = 0;
  if (!ptr || len == 0) {
    return (coax_rv_u8){&empty, 0};
  }
  return (coax_rv_u8){ptr, (int64_t)len};
}

bool pmc_coalesce_admit_rpc(const char *method) {
  return coalesce_admit_rpc(pmc_s(method));
}

bool pmc_coalesce_admit_scheme_path(const char *host, const char *rel_path) {
  return coalesce_admit_scheme_path(pmc_s(host), pmc_s(rel_path));
}

int64_t pmc_coalesce_admit_shm_path(
    const char *slot_id,
    uint64_t query_gen,
    uint64_t active_gen
) {
  return coalesce_admit_shm_path(pmc_s(slot_id), query_gen, active_gen);
}

bool pmc_coalesce_verify_cshm_frame(
    const uint8_t *frame,
    size_t frame_len,
    uint64_t *out_gen,
    uint8_t *out_dtype,
    uint32_t *out_byte_len
) {
  coax_t_CshmParsedHeader parsed = cshm_verify_header(pmc_rv_u8(frame, frame_len));
  if (!parsed.valid) {
    return false;
  }
  if (out_gen) *out_gen = parsed.generation;
  if (out_dtype) *out_dtype = parsed.dtype;
  if (out_byte_len) *out_byte_len = parsed.byte_length;
  return true;
}

bool pmc_shm_put_slot(
    const char *slot_id,
    uint8_t dtype,
    uint8_t flags,
    uint64_t requested_gen,
    const uint8_t *payload,
    size_t byte_len,
    uint32_t dim0,
    uint32_t dim1,
    uint64_t *out_committed_gen
) {
  if (!slot_id || !coalesce_admit_shm_slot_id(pmc_s(slot_id))) {
    return false;
  }
  if ((flags & ~0x7u) != 0u) {
    return false;
  }
  if (byte_len > PMC_SHM_MAX_PAYLOAD_BYTES || (byte_len > 0 && !payload)) {
    return false;
  }

  pthread_mutex_lock(&g_pmc_shm_mu);

  int target_idx = -1;
  int empty_idx = -1;
  int oldest_idx = 0;
  for (int i = 0; i < PMC_SHM_MAX_SLOTS; i++) {
    if (g_pmc_shm_slots[i].occupied) {
      if (strcmp(g_pmc_shm_slots[i].slot_id, slot_id) == 0) {
        target_idx = i;
        break;
      }
      if (!g_pmc_shm_slots[oldest_idx].occupied ||
          g_pmc_shm_slots[i].last_write_seq < g_pmc_shm_slots[oldest_idx].last_write_seq) {
        oldest_idx = i;
      }
    } else if (empty_idx < 0) {
      empty_idx = i;
    }
  }

  uint64_t prev_slot_gen = (target_idx >= 0) ? g_pmc_shm_slots[target_idx].generation : 0;
  uint64_t floor_gen = prev_slot_gen > g_pmc_shm_evicted_max_gen ? prev_slot_gen : g_pmc_shm_evicted_max_gen;
  uint64_t next_gen = 0;
  if (requested_gen != 0) {
    next_gen = requested_gen > floor_gen ? requested_gen : (floor_gen == UINT64_MAX ? 0 : (floor_gen + 1));
  } else {
    next_gen = (floor_gen == UINT64_MAX) ? 0 : (floor_gen + 1);
  }
  if (next_gen == 0) {
    pthread_mutex_unlock(&g_pmc_shm_mu);
    return false;
  }

  size_t total_len = PMC_SHM_HEADER_BYTES + byte_len;
  uint8_t *buf = (uint8_t *)malloc(total_len);
  if (!buf) {
    pthread_mutex_unlock(&g_pmc_shm_mu);
    return false;
  }

  coax_v_u8 hdr_slice = {buf, PMC_SHM_HEADER_BYTES};
  coax_rv_u8 pay_slice = pmc_rv_u8(payload, byte_len);
  uint8_t effective_flags = (uint8_t)((flags & 0x7u) | 0x4u);
  if (!cshm_encode_header(hdr_slice, dtype, effective_flags, next_gen, pay_slice, dim0, dim1)) {
    free(buf);
    pthread_mutex_unlock(&g_pmc_shm_mu);
    return false;
  }
  if (byte_len > 0) {
    memcpy(buf + PMC_SHM_HEADER_BYTES, payload, byte_len);
  }

  int slot_idx = target_idx >= 0 ? target_idx : (empty_idx >= 0 ? empty_idx : oldest_idx);
  if (target_idx < 0 && empty_idx < 0 && g_pmc_shm_slots[slot_idx].occupied) {
    if (g_pmc_shm_slots[slot_idx].generation > g_pmc_shm_evicted_max_gen) {
      g_pmc_shm_evicted_max_gen = g_pmc_shm_slots[slot_idx].generation;
    }
  }
  if (g_pmc_shm_slots[slot_idx].framed_bytes) {
    free(g_pmc_shm_slots[slot_idx].framed_bytes);
  }
  g_pmc_shm_slots[slot_idx].occupied = true;
  strncpy(g_pmc_shm_slots[slot_idx].slot_id, slot_id, 64);
  g_pmc_shm_slots[slot_idx].slot_id[64] = '\0';
  g_pmc_shm_slots[slot_idx].generation = next_gen;
  g_pmc_shm_slots[slot_idx].last_write_seq = ++g_pmc_shm_lru_clock;
  g_pmc_shm_slots[slot_idx].framed_bytes = buf;
  g_pmc_shm_slots[slot_idx].framed_len = total_len;

  if (out_committed_gen) {
    *out_committed_gen = next_gen;
  }
  pthread_mutex_unlock(&g_pmc_shm_mu);
  return true;
}

int32_t pmc_shm_read_slot_n(
    const char *slot_id,
    size_t slot_id_len,
    uint64_t expected_gen,
    bool include_header,
    uint8_t **out_malloc_bytes,
    size_t *out_len,
    uint64_t *out_active_gen,
    uint8_t *out_dtype,
    uint8_t *out_flags,
    uint32_t *out_dim0,
    uint32_t *out_dim1
) {
  if (out_malloc_bytes) *out_malloc_bytes = NULL;
  if (out_len) *out_len = 0;
  if (out_active_gen) *out_active_gen = 0;
  if (!slot_id || slot_id_len == 0 || slot_id_len > 64) {
    return 400;
  }
  for (size_t i = 0; i < slot_id_len; i++) {
    if (slot_id[i] == '\0') {
      return 400;
    }
  }
  coax_string slot_cs = {slot_id, (int64_t)slot_id_len};
  if (!coalesce_admit_shm_slot_id(slot_cs)) {
    return 400;
  }

  pthread_mutex_lock(&g_pmc_shm_mu);
  int found = -1;
  for (int i = 0; i < PMC_SHM_MAX_SLOTS; i++) {
    if (g_pmc_shm_slots[i].occupied &&
        strlen(g_pmc_shm_slots[i].slot_id) == slot_id_len &&
        memcmp(g_pmc_shm_slots[i].slot_id, slot_id, slot_id_len) == 0) {
      found = i;
      break;
    }
  }
  uint64_t active_gen = (found >= 0) ? g_pmc_shm_slots[found].generation : 0;
  int64_t status = coalesce_admit_shm_path(slot_cs, expected_gen, active_gen);
  if (out_active_gen) {
    *out_active_gen = active_gen;
  }
  if (status != 200 || found < 0) {
    pthread_mutex_unlock(&g_pmc_shm_mu);
    return (int32_t)status;
  }

  const uint8_t *src_frame = g_pmc_shm_slots[found].framed_bytes;
  size_t src_len = g_pmc_shm_slots[found].framed_len;
  coax_t_CshmParsedHeader parsed = cshm_verify_header(pmc_rv_u8(src_frame, src_len));
  if (!parsed.valid) {
    pthread_mutex_unlock(&g_pmc_shm_mu);
    return 500;
  }

  size_t copy_offset = include_header ? 0 : PMC_SHM_HEADER_BYTES;
  size_t copy_len = include_header ? src_len : (size_t)parsed.byte_length;
  uint8_t *out_buf = (uint8_t *)malloc(copy_len > 0 ? copy_len : 1);
  if (!out_buf) {
    pthread_mutex_unlock(&g_pmc_shm_mu);
    return 500;
  }
  if (copy_len > 0) {
    memcpy(out_buf, src_frame + copy_offset, copy_len);
  }

  if (out_malloc_bytes) *out_malloc_bytes = out_buf;
  else free(out_buf);
  if (out_len) *out_len = copy_len;
  if (out_dtype) *out_dtype = parsed.dtype;
  if (out_flags) *out_flags = parsed.flags;
  if (out_dim0) *out_dim0 = parsed.dim0;
  if (out_dim1) *out_dim1 = parsed.dim1;

  pthread_mutex_unlock(&g_pmc_shm_mu);
  return 200;
}

int32_t pmc_shm_read_slot(
    const char *slot_id,
    uint64_t expected_gen,
    bool include_header,
    uint8_t **out_malloc_bytes,
    size_t *out_len,
    uint64_t *out_active_gen,
    uint8_t *out_dtype,
    uint8_t *out_flags,
    uint32_t *out_dim0,
    uint32_t *out_dim1
) {
  if (!slot_id) {
    if (out_malloc_bytes) *out_malloc_bytes = NULL;
    if (out_len) *out_len = 0;
    if (out_active_gen) *out_active_gen = 0;
    return 400;
  }
  return pmc_shm_read_slot_n(
      slot_id,
      strlen(slot_id),
      expected_gen,
      include_header,
      out_malloc_bytes,
      out_len,
      out_active_gen,
      out_dtype,
      out_flags,
      out_dim0,
      out_dim1
  );
}

void pmc_shm_free_bytes(uint8_t *ptr) {
  free(ptr);
}

void pmc_shm_clear_slots(void) {
  pthread_mutex_lock(&g_pmc_shm_mu);
  for (int i = 0; i < PMC_SHM_MAX_SLOTS; i++) {
    if (g_pmc_shm_slots[i].framed_bytes) {
      free(g_pmc_shm_slots[i].framed_bytes);
      g_pmc_shm_slots[i].framed_bytes = NULL;
    }
    g_pmc_shm_slots[i].occupied = false;
    g_pmc_shm_slots[i].generation = 0;
    g_pmc_shm_slots[i].framed_len = 0;
  }
  g_pmc_shm_lru_clock = 0;
  g_pmc_shm_evicted_max_gen = 0;
  pthread_mutex_unlock(&g_pmc_shm_mu);
}
