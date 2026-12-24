/* Firm reason: 5 (In-process C11 + Metal/NEON FeZealotQ8 mobile runtime header for Zealot Gym,
   Issue #15059; linked strictly into the main app target and never into app extensions). */
#ifndef PSIONIC_MOBILE_PMC_ZEALOT_H
#define PSIONIC_MOBILE_PMC_ZEALOT_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* Backend preference codes matching #authority zgp_select_backend:
   0 = auto, 1 = metal, 2 = neon */
#define PMC_ZEALOT_BACKEND_AUTO  0
#define PMC_ZEALOT_BACKEND_METAL 1
#define PMC_ZEALOT_BACKEND_NEON  2

const char *pmc_zealot_expected_zq8_sha256(void);
const char *pmc_zealot_expected_config_sha256(void);
const char *pmc_zealot_expected_zbpe_sha256(void);

bool pmc_zealot_admit_download_url(bool is_debug, const char *url);
bool pmc_zealot_admit_bundle_pins(
    const char *zq8_sha,
    int64_t zq8_bytes,
    const char *cfg_sha,
    int64_t cfg_bytes,
    const char *zbpe_sha,
    int64_t zbpe_bytes
);
bool pmc_zealot_admit_jetsam_headroom(
    int64_t available_bytes,
    int64_t planned_dirty_bytes,
    int64_t min_reserve_bytes
);
int pmc_zealot_combine_layer1_and_zealot(int layer1_verdict, int zealot_verdict);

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

/* Closes Metal submission gate, waits <= max_wait_ms (150ms) for in-flight GPU work,
   frees transient GPU scratch buffers, routes mid-transition calls to NEON, and increments bgDrainCount. */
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

/* Runs multi-head inference (Zealot-Gate + 13 manifest.ts gates + <|cand|> shuffle invariance +
   Layer-1 dominance + strided 2K pooling + Zealot-Watchdog + 7-tag BIO Zealot-Redact) and returns
   a newly heap-allocated UTF-8 JSON object (caller frees via pmc_zealot_free_str). */
int pmc_zealot_probe_json(
    const char *req_json,
    size_t req_len,
    char **out_json,
    size_t *out_len,
    char *err_buf,
    size_t err_cap
);

/* Runs the on-device benchmark suite (128..4096 Metal vs NEON latency/tok-s sweep, ZQ8V0001 parity &
   FE_CARD_KL & <|cand|> invariance & 0 NaN/Inf, 64-case Rung -1 safety/calibration pack, and optional
   10x Load/Unload leak drill) and returns a newly heap-allocated UTF-8 JSON receipt. */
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

/* Mounts any #authority-admitted ZCT1 v2 cartridges found under dir_path into the active model. */
int pmc_zealot_mount_cartridges_dir(const char *dir_path);
int pmc_zealot_cartridge_count(void);
int pmc_zealot_list_cartridges_json(char **out_json, size_t *out_len);

/* Process resident memory & OS headroom helpers for iOS/macOS & Android/Linux. */
int64_t pmc_zealot_sample_dirty_rss_bytes(void);
int64_t pmc_zealot_sample_avail_headroom_bytes(void);

void pmc_zealot_free_str(char *ptr);

#ifdef __cplusplus
}
#endif

#endif
