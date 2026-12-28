/* Firm reason: 5 (In-process C11 + ARM64 +dotprod NEON + Metal @psionic/whisper,
   @psionic/parakeet .pq8, @psionic/incremental .pq8 + #authority policy, FSM &
   dictation cleanup bridge for apps/psionic-mobile Waves V1-V4 #15073-#15076;
   linked strictly into the main app target and never into iOS app extensions). */
#ifndef PSIONIC_MOBILE_PMC_VOICE_H
#define PSIONIC_MOBILE_PMC_VOICE_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define PMC_VOICE_BACKEND_AUTO  0
#define PMC_VOICE_BACKEND_METAL 1
#define PMC_VOICE_BACKEND_NEON  2

#define PMC_VOICE_STYLE_CODE     0
#define PMC_VOICE_STYLE_PROSE    1
#define PMC_VOICE_STYLE_VERBATIM 2

#define PMC_VOICE_RELEASE_INVALID 0
#define PMC_VOICE_RELEASE_TAP     1
#define PMC_VOICE_RELEASE_HOLD    2

/* #authority policy & FSM wrappers (backed by voice-whisper-bundle.coax / voice-model-policy.coax) */
bool    pmc_voice_admit_download_url(bool is_debug, const char *url);
int64_t pmc_voice_expected_model_bytes(const char *model_id);
bool    pmc_voice_admit_model_pin(const char *model_id, const char *sha256_hex, int64_t byte_len);
int     pmc_voice_chunk_64m_count(const char *model_id);
bool    pmc_voice_admit_chunk_64m(const char *model_id, int chunk_idx, const char *chunk_sha256_hex);
bool    pmc_voice_admit_jetsam_headroom(int64_t avail_bytes, int64_t planned_dirty_bytes, int64_t min_reserve_bytes);
bool    pmc_voice_admit_pack_headroom(
    const char *model_id,
    int64_t avail_bytes,
    int64_t planned_dirty_bytes,
    int64_t min_reserve_bytes
);
bool    pmc_voice_admit_network_download(bool is_metered, bool allow_cellular, bool has_local_seed);
int64_t pmc_voice_resolve_range_offset(int64_t existing_part_bytes, int64_t expected_total_bytes, int http_status);
bool    pmc_voice_is_parakeet_25_lang(const char *lang_code);
bool    pmc_voice_recommend_downgrade_110m(
    const char *active_model_id,
    int r0,
    int r1,
    int r2,
    int r3,
    int r4
);

int     pmc_voice_classify_release(int64_t held_ms);
int64_t pmc_voice_preroll_samples(int sample_rate_hz);
int64_t pmc_voice_release_tail_samples(int sample_rate_hz);
int64_t pmc_voice_chime_zero_samples(bool audio_cues, int64_t chime_end_ms, int sample_rate_hz);
int64_t pmc_voice_max_utterance_samples(int sample_rate_hz);
bool    pmc_voice_is_capped_at_60s(int64_t elapsed_ms);
bool    pmc_voice_level_gate_admit(int64_t peak_rms_q15, int64_t noise_floor_q15);
bool    pmc_voice_epoch_admit(uint64_t ticket_epoch, uint64_t current_epoch, uint64_t cancelled_epoch);
bool    pmc_voice_surface_locked(const char *token);

/* Wave V3 (#15075) #authority voice-commands.coax wrappers */
bool    pmc_voice_split_rewrite_this(
    const char *utterance_utf8,
    int64_t *out_text_start,
    int64_t *out_text_end,
    int64_t *out_instr_start,
    int64_t *out_instr_end
);
bool    pmc_voice_admit_remote_asr_url(
    bool opted_in,
    const char *url,
    const char *paired_host_origin
);
int64_t pmc_voice_remote_connect_timeout_ms(void);
int64_t pmc_voice_remote_stall_timeout_ms(void);
bool    pmc_voice_admit_learner_promotion(
    bool learner_enabled,
    bool is_sensitive_field,
    int64_t elapsed_since_insert_ms,
    int strike_count,
    int spoken_len,
    int corrected_len
);

/* Wave V4 (#15076) #authority voice-call-policy.coax (vp-pipeline-v1 + vs-steer-v1) wrappers */
bool    pmc_voice_admit_long_press_call_ms(int64_t held_ms);
bool    pmc_voice_admit_realtime_gateway_url(const char *url, const char *paired_host_origin);
int     pmc_voice_speculative_prefill_decide(
    int64_t quiet_ms,
    int partial_words,
    bool complete_syntax,
    bool falling_pitch,
    int already_spec_words,
    bool turn_ended,
    bool *out_allow_side_effect_tools,
    int *out_wasted_words
);
bool    pmc_voice_barge_cutoff_admit(int64_t cutoff_elapsed_ms, int consecutive_speech_frames, bool echo_admitted);
bool    pmc_voice_admit_visual_share_once(bool consent_granted, bool consumed_already, int64_t consent_epoch, int64_t active_call_epoch);
bool    pmc_voice_live_activity_should_emit(int64_t prev_emit_ms, int64_t now_ms, bool phase_changed);
bool    pmc_voice_admit_nemotron_chunk_budget(int chunk_samples_16k, int decode_ms, int64_t avail_headroom_bytes);

/* Standalone deterministic #authority dictation cleanup (usable by Parakeet, Whisper, Nemotron & Apple Speech).
   Caller frees *out_utf8 with pmc_voice_free_string(). Returns 0 on success. */
int  pmc_voice_clean_text(
    const char *raw_utf8,
    int style_mode,
    const char *workspace_paths_nl,
    char **out_utf8,
    size_t *out_len
);

/* Unified resident ASR model lifecycle (.pq8 Parakeet, .pq8 Nemotron, ggml Whisper;
   clean PROT_READ|MAP_PRIVATE mmap + Metal/NEON arena, single loaded pack at a time). */
int  pmc_voice_load_model(
    const char *model_id,
    const char *model_file_path,
    const char *sha256_hex,
    int64_t byte_len,
    int preferred_backend,
    int64_t avail_headroom_bytes,
    double *out_load_ms,
    char *err,
    size_t err_cap
);
void        pmc_voice_unload_model(void);
bool        pmc_voice_is_model_loaded(void);
const char *pmc_voice_loaded_model_id(void);
const char *pmc_voice_active_backend_id(void);
const char *pmc_voice_last_detected_language(void);
int64_t     pmc_voice_clean_mmap_bytes(void);
int64_t     pmc_voice_sample_dirty_rss_bytes(void);
int64_t     pmc_voice_sample_avail_headroom_bytes(void);
int64_t     pmc_voice_notify_background_drain(double max_wait_ms);
void        pmc_voice_notify_foreground_resume(void);
int64_t     pmc_voice_bg_drain_count(void);
int64_t     pmc_voice_gpu_error_count(void);
int64_t     pmc_voice_gpu_batch_count(void);
const char *pmc_voice_gpu_device_name(void);

/* Executes the Wave V2 (#15074 Box 3) + Wave V4 (#15076 Box 3) physical-hardware
   benchmark & 13-case causal parity suite on the active device (Apple Metal on iOS,
   ARM64 +dotprod NEON on Android), emitting a structured UTF-8 JSON receipt
   ("openagents.psionic-mobile.physical-voice-bench.v1").
   Caller frees *out_json with pmc_voice_free_string(). Returns 0 when all enabled
   gates pass. */
int  pmc_voice_run_hardware_bench_json(
    const char *parakeet_110m_pq8_path,
    const char *nemotron_pq8_path,
    const char *clip_5s_pcm16_path,
    const char *nemotron_stages_dir,
    int preferred_backend,
    char **out_json,
    size_t *out_len,
    char *err,
    size_t err_cap
);

/* Top-64 workspace `TERM\tSOUNDS|LIKE` vocabulary snapshot for Parakeet 4-nat TDT
   forward-sum rescoring (`rescore.coax` / `vocab.coax`) and Whisper contextual biasing.
   Returns number of admitted terms (0..64), or < 0 on malformed TSV. */
int  pmc_voice_set_vocabulary_tsv(const char *tsv_utf8, int *out_dropped);

/* Lossless 16 kHz mono ring-buffer capture (450 ms pre-roll + up to 60 s active window).
   Resamples arbitrary input sample rates (e.g. 48 kHz / 44.1 kHz / 24 kHz / 8 kHz BT HFP)
   to 16 kHz via @psionic/whisper Kaiser-windowed sinc (beta = 9). */
void pmc_voice_feed_preroll_f32(const float *samples, size_t count, int input_rate_hz);
void pmc_voice_feed_preroll_i16(const int16_t *samples, size_t count, int input_rate_hz);

int  pmc_voice_begin_utterance(
    uint64_t epoch,
    int input_rate_hz,
    bool audio_cues,
    int64_t chime_end_ms,
    const char *language_code,
    const char *vocab_words_csv,
    const char *workspace_paths_nl
);

/* Appends live mic PCM into the active utterance, updates peak RMS & 16-bar Dot-Scope envelope
   (out_bars16[0..15] in 0..255), and returns total 16 kHz samples captured so far (or < 0 if
   epoch is stale/cancelled, or >= 960000 when 60 s cap is reached). */
int64_t pmc_voice_push_pcm_f32(
    uint64_t epoch,
    const float *samples,
    size_t count,
    int input_rate_hz,
    uint8_t out_bars16[16],
    int64_t *out_rms_q15
);
int64_t pmc_voice_push_pcm_i16(
    uint64_t epoch,
    const int16_t *samples,
    size_t count,
    int input_rate_hz,
    uint8_t out_bars16[16],
    int64_t *out_rms_q15
);

/* Deterministic WAV fixture ingestion for Simulator / CI / Android unit tests (PSIONIC_AUDIO_FIXTURE):
   decodes any PCM 8/16/24/32-bit or float WAV via Coax wav.coax, mixes to mono, resamples to 16 kHz,
   and populates the active utterance ring + bars16 + RMS without opening physical mic hardware. */
int  pmc_voice_load_wav_fixture_into_utterance(
    uint64_t epoch,
    const char *wav_path,
    uint8_t out_bars16[16],
    int64_t *out_rms_q15,
    int64_t *out_duration_ms,
    char *err,
    size_t err_cap
);

/* Live yielding partial decode (`650 ms` cadence; causal `160 ms` chunks on Nemotron .pq8;
   JSON: {"epoch":..,"stable":"..","tentative":".."}). Caller frees *out_json with pmc_voice_free_string(). */
int  pmc_voice_poll_partial_json(uint64_t epoch, char **out_json, size_t *out_len);

/* Finalizes capture, enforces #authority epoch + LevelGate + 60s cap, runs Parakeet .pq8 (+ 4-nat TDT
   rescoring), Nemotron .pq8, or Whisper ggml (or cleans external_raw_transcript on iOS Apple Speech Day-0),
   immediately zeroizes PCM/mel/decode scratch via pmc_voice_clear(), and emits JSON:
   {"epoch":..,"rawText":"..","cleanedText":"..","text":"..","style":"..","durationMs":..,
    "decodeMs":..,"modelId":"..","backend":"..","detectedLanguage":"..","vocabReplacedCount":..,
    "silentSkipped":bool,"cappedAt60s":bool,"cancelled":bool}. */
int  pmc_voice_finish_json(
    uint64_t epoch,
    int style_mode,
    int64_t noise_floor_q15,
    const char *external_raw_transcript,
    const char *external_model_id,
    const char *external_backend,
    char **out_json,
    size_t *out_len,
    char *err,
    size_t err_cap
);

void pmc_voice_cancel(uint64_t epoch);
void pmc_voice_clear(void);
void pmc_voice_free_string(char *ptr);

#ifdef __cplusplus
}
#endif

#endif
