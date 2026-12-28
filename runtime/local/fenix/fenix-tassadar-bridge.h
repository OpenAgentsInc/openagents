/* Firm reason: 5 (thin C11 bridge linking #authority fenix-ns-policy.coax and psionic-exec-call.c into Swift on macOS Desktop and iOS Mobile — FTE-v1.1 #15097) */
#ifndef FENIX_TASSADAR_BRIDGE_H
#define FENIX_TASSADAR_BRIDGE_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define FENIX_TASSADAR_MAX_OUT_BUF   3072
#define FENIX_TASSADAR_MAX_XML_BUF   4096
#define FENIX_TASSADAR_MAX_STACK_TOP 8

typedef struct {
    bool     ok;
    int32_t  exit_code;
    int32_t  fuel_used;
    double   exec_ms;
    char     trap_kind[32];
    char     stdout_buf[FENIX_TASSADAR_MAX_OUT_BUF];
    size_t   stdout_len;
    char     result_xml[FENIX_TASSADAR_MAX_XML_BUF];
    size_t   result_xml_len;
    char     core_module_sha256[65];
    char     call_payload_sha256[65];
    char     bind_spec_sha256[65];
    char     vm_commit_sha256[65];
    bool     trap_snapshot_enabled;
    int32_t  trap_pc;
    int32_t  trap_last_op;
    int32_t  trap_stack_top_count;
    int64_t  trap_stack_top[FENIX_TASSADAR_MAX_STACK_TOP];
    int32_t  loss_mask;
} FenixTassadarResult;

/* ---- #authority FenixNS Policy C-ABI Wrappers ---- */
const char *fenix_tassadar_receipt_schema_id(void);
const char *fenix_tassadar_artifact_schema_id(void);
int32_t fenix_tassadar_path_safe(const char *path, size_t len);
int32_t fenix_tassadar_parse_mount_mode(const char *spec, size_t len);
int32_t fenix_tassadar_check_mount_access(int32_t mode, bool want_write, const char *path, size_t len);
int32_t fenix_tassadar_check_rename_hops(int32_t hops);
int32_t fenix_tassadar_validate_bind_slice(int32_t target_core, int32_t bind_kind,
                                           int64_t off, int64_t slice_len, int64_t file_len);
int32_t fenix_tassadar_validate_bind_int(int32_t target_core, int64_t v);
int32_t fenix_tassadar_validate_budgets(int32_t init_ms, int32_t call_ms,
                                        int32_t init_fuel, int32_t call_fuel);
int32_t fenix_tassadar_validate_diff_hunk_step(int64_t old_start, int64_t old_count,
                                               int64_t new_start, int64_t new_count,
                                               int64_t min_next_old_start, int64_t running_delta);

/* ---- Tier-0A /dev/tassadar Evaluators ---- */

/* Evaluate inline Ch. 226 `exec-vm-v1` assembly/hex with optional pre-bound `/bind` memory cells. */
void fenix_tassadar_eval_exec_vm(const char *program, size_t program_len,
                                 const int32_t *bind_cells, size_t bind_count,
                                 const uint8_t *bind_canonical, size_t bind_canonical_len,
                                 int32_t fuel_max, bool dump_on_trap,
                                 FenixTassadarResult *out);

/* Evaluate one of the 4 Class-E Wasm verifiers (`oa.wasm.ast-delim-balance.v1`,
   `oa.wasm.secret-entropy-luhn.v1`, `oa.wasm.conservation-check.v1`,
   `oa.wasm.diff-hunk-offsets.v1`) over `/bind` cells. */
void fenix_tassadar_eval_wasm_core(const char *core_id,
                                   const int32_t *bind_cells, size_t bind_count,
                                   const uint8_t *bind_canonical, size_t bind_canonical_len,
                                   const int32_t *params, size_t param_count,
                                   FenixTassadarResult *out);

/* Evaluate a raw `<exec_call ...>...</exec_call>` payload directly through `ps_exec_eval_call_sync`. */
void fenix_tassadar_eval_xml(const char *xml_payload, size_t xml_len,
                             int32_t fuel_max, FenixTassadarResult *out);

#ifdef __cplusplus
}
#endif

#endif /* FENIX_TASSADAR_BRIDGE_H */
