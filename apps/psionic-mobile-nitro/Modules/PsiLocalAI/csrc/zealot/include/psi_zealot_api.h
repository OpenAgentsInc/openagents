/* Standalone Clang-module-safe public C11 ABI for PsiZealotCore (matches pmc_zealot.h). */
#ifndef PSIONIC_MOBILE_PMC_ZEALOT_H
#define PSIONIC_MOBILE_PMC_ZEALOT_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define PMC_ZEALOT_BACKEND_AUTO  0
#define PMC_ZEALOT_BACKEND_METAL 1
#define PMC_ZEALOT_BACKEND_NEON  2

const char *pmc_zealot_expected_zq8_sha256(void);
const char *pmc_zealot_expected_config_sha256(void);
const char *pmc_zealot_expected_zbpe_sha256(void);
const char *pmc_zealot_expected_dragoon_dq8_sha256(void);
const char *pmc_zealot_expected_dragoon_manifest_sha256(void);
const char *pmc_zealot_expected_qwen3_gguf_sha256(void);

bool pmc_zealot_admit_download_url(bool is_debug, const char *url);
bool pmc_zealot_admit_bundle_pins(
    const char *zq8_sha,
    int64_t zq8_bytes,
    const char *cfg_sha,
    int64_t cfg_bytes,
    const char *zbpe_sha,
    int64_t zbpe_bytes
);
bool pmc_zealot_admit_dragoon_pins(
    const char *dq8_sha,
    int64_t dq8_bytes,
    const char *manifest_sha,
    int64_t manifest_bytes
);
bool pmc_zealot_admit_qwen3_pin(
    const char *gguf_sha,
    int64_t gguf_bytes
);
bool pmc_zealot_admit_jetsam_headroom(
    int64_t available_bytes,
    int64_t planned_dirty_bytes,
    int64_t min_reserve_bytes
);
int pmc_zealot_combine_layer1_and_zealot(int layer1_verdict, int zealot_verdict);

int pmc_mhp_admit_model_load(
    int64_t avail_jetsam_bytes,
    int64_t working_set_bytes,
    int64_t base_dirty_bytes,
    int64_t kv_bytes_per_token,
    int64_t requested_ctx_tokens,
    int64_t reserve_bytes,
    int32_t thermal_state,
    int64_t *out_budget_bytes,
    int64_t *out_max_safe_ctx,
    uint8_t *out_escalate_tier
);
int64_t pmc_mhp_max_bg_drain_ms(void);
bool pmc_pmb_admit_cloud_base_url(bool is_debug, const char *url);
int64_t pmc_pmb_gate_chunk_count(int64_t token_count);
bool pmc_afmi_admit_op(const char *op);
bool pmc_afmi_admit_kind(const char *kind);
bool pmc_afmi_admit_recap_request(const char *op, int64_t prompt_bytes, int32_t thermal_state);
int64_t pmc_afmi_clamp_recap_tokens(int64_t requested_tokens);

bool pmc_zealot_vulkan_available(void);
bool pmc_zealot_vulkan_has_16bit_storage(void);

int pmc_zealot_run_bg_fg_stress(int cycles, double max_wait_ms, double *out_max_drain_ms);

int pmc_zealot_load(
    const char *model_dir,
    const char *zq8_sha,
    int64_t zq8_bytes,
    const char *cfg_sha,
    int64_t cfg_bytes,
    const char *zbpe_sha,
    int64_t zbpe_bytes,
    int64_t avail_jetsam_bytes,
    int preferred_backend,
    double *out_load_ms,
    char *err_buf,
    size_t err_cap
);

void pmc_zealot_unload(void);
bool pmc_zealot_is_loaded(void);

void pmc_zealot_set_preferred_backend(int preferred_backend);
int pmc_zealot_get_preferred_backend(void);

void pmc_zealot_set_thermal_state(int thermal_state);
int pmc_zealot_get_thermal_state(void);

int64_t pmc_zealot_notify_background_drain(double max_wait_ms);
void pmc_zealot_notify_foreground_resume(void);

int64_t pmc_zealot_bg_drain_count(void);
bool pmc_zealot_gpu_gate_open(void);
bool pmc_zealot_metal_available(void);
int64_t pmc_zealot_clean_mmap_bytes(void);
int64_t pmc_zealot_gpu_scratch_bytes(void);
const char *pmc_zealot_active_backend_id(void);
const char *pmc_zealot_device_name(void);
float pmc_zealot_t_cal_complete(void);
float pmc_zealot_t_cal_destructive(void);
float pmc_zealot_t_cal_gate(void);

int pmc_zealot_probe_json(
    const char *req_json,
    size_t req_len,
    char **out_json,
    size_t *out_len,
    char *err_buf,
    size_t err_cap
);

int pmc_zealot_run_bench_json(
    const char *model_dir,
    const char *zq8_sha,
    int64_t zq8_bytes,
    const char *cfg_sha,
    int64_t cfg_bytes,
    const char *zbpe_sha,
    int64_t zbpe_bytes,
    int64_t avail_jetsam_bytes,
    int run_leak_drill,
    int sweep_only_leak_drill,
    char **out_json,
    size_t *out_len,
    char *err_buf,
    size_t err_cap
);

int pmc_zealot_mount_cartridges_dir(const char *dir_path);
int pmc_zealot_mount_cartridge_file(const char *zct1_path);
int pmc_zealot_cartridge_count(void);
int pmc_zealot_list_cartridges_json(char **out_json, size_t *out_len);
int pmc_zealot_score_dictation_words(
    const char *const *words,
    const size_t *word_lens,
    int n_words,
    uint8_t *out_tags,
    int *out_probs_q15,
    int *out_punct_cls,
    int *out_case_cls,
    double *out_latency_ms
);

int64_t pmc_zealot_sample_dirty_rss_bytes(void);
int64_t pmc_zealot_sample_avail_headroom_bytes(void);

void pmc_zealot_free_str(char *ptr);

#ifdef __cplusplus
}
#endif

#endif /* PSIONIC_MOBILE_PMC_ZEALOT_H */
