// Firm reason: 6 (opaque C header exposing #authority Coax mobile core functions to Swift).
#ifndef PSIONIC_MOBILE_PMC_BRIDGE_H
#define PSIONIC_MOBILE_PMC_BRIDGE_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

const char *pmc_bridge_schema_id(void);
bool pmc_bridge_admit_rpc(const char *method);
bool pmc_bridge_admit_scheme_path(const char *host, const char *rel_path);
bool pmc_bridge_admit_dev_origin(bool is_debug, const char *origin);
int64_t pmc_bridge_ping_ack(int64_t seq);
bool pmc_bridge_label_is_clean(const char *label);
bool pmc_bridge_admit_candidate_url(const char *url);
bool pmc_bridge_should_replace_winner(
    bool has_current,
    int64_t cur_rtt_ms,
    bool cand_authed,
    bool cand_server_match,
    int64_t cand_rtt_ms
);
bool pmc_bridge_can_inline_approve(bool is_truncated, bool has_approval_id);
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
);
int64_t pmc_bridge_fuzzy_score(const char *candidate, const char *query);

const char *pmc_bridge_pmu_schema_id(void);
bool pmc_bridge_pmu_admit_asset_path(const char *rel_path);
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
);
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
);
int64_t pmc_bridge_pmu_select_boot_slot(
    int64_t embedded_gen,
    int64_t active_gen,
    int64_t staged_gen,
    int64_t staged_strikes,
    int64_t quarantined_gen
);
bool pmc_bridge_pmu_should_quarantine_strikes(int64_t strikes);
bool pmc_bridge_pmu_can_apply_live_reload(
    bool voice_active,
    bool turn_active,
    bool approval_pending,
    bool has_unsent_draft
);

int64_t pmc_bridge_vad_rms_q15(
    const uint8_t *pcm_i16_le,
    int64_t byte_len,
    int64_t sample_count
);
bool pmc_bridge_echo_barge_in_admit(
    int64_t mic_rms,
    int64_t speaker_ref_rms,
    int64_t echo_tail_ms,
    int64_t noise_floor_rms,
    int64_t consecutive_speech_frames
);
int64_t pmc_bridge_next_tts_sentence_end(
    const char *text,
    int64_t min_chars,
    bool allow_end_of_buffer
);

#ifdef __cplusplus
}
#endif

#endif
