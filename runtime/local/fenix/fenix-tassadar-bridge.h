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

/* ---- Shared C11 /bind Projections, Artifact Formatting, CSHM & Tar Helpers (#15149) ---- */

void fenix_tassadar_sha256_hex(const uint8_t *data, size_t len, char out_hex[65]);

int32_t fenix_tassadar_bind_bytes(int32_t target_core, bool packed3,
                                  const uint8_t *data, size_t data_len,
                                  int64_t off, int64_t slice_len,
                                  int32_t *out_cells, size_t max_cells, size_t *out_cell_count,
                                  uint8_t *out_canonical, size_t max_canonical, size_t *out_canonical_len,
                                  char out_sha256[65]);

int32_t fenix_tassadar_bind_diff_hunks_text(int32_t target_core,
                                            const char *before, size_t before_len,
                                            const char *after, size_t after_len,
                                            int32_t *out_cells, size_t max_cells, size_t *out_cell_count,
                                            uint8_t *out_canonical, size_t max_canonical, size_t *out_canonical_len,
                                            char out_sha256[65]);

int32_t fenix_tassadar_bind_diff_hunk_quads(int32_t target_core,
                                            const int32_t *quads, size_t quad_count,
                                            int32_t *out_cells, size_t max_cells, size_t *out_cell_count,
                                            uint8_t *out_canonical, size_t max_canonical, size_t *out_canonical_len,
                                            char out_sha256[65]);

int32_t fenix_tassadar_bind_ints(int32_t target_core,
                                 const int32_t *vals, size_t val_count,
                                 int32_t *out_cells, size_t max_cells, size_t *out_cell_count,
                                 uint8_t *out_canonical, size_t max_canonical, size_t *out_canonical_len,
                                 char out_sha256[65]);

int32_t fenix_tassadar_bind_ast_tokens(int32_t target_core,
                                       const char *src, size_t src_len,
                                       int32_t *out_cells, size_t max_cells, size_t *out_cell_count,
                                       uint8_t *out_canonical, size_t max_canonical, size_t *out_canonical_len,
                                       char out_sha256[65]);

int32_t fenix_tassadar_bind_struct_layout(int32_t target_core,
                                          const int32_t *sizes, const int32_t *aligns, size_t field_count,
                                          int32_t *out_cells, size_t max_cells, size_t *out_cell_count,
                                          uint8_t *out_canonical, size_t max_canonical, size_t *out_canonical_len,
                                          char out_sha256[65]);

size_t fenix_tassadar_format_artifact_json(const FenixTassadarResult *res, const char *tier,
                                           char *out_json, size_t cap);

size_t fenix_tassadar_extract_exec_call_body(const char *raw, size_t len, char *out_buf, size_t cap);
bool fenix_tassadar_is_valid_ch226_program(const char *asm_src, size_t len);
const char *fenix_tassadar_fallback_program_for_task(const char *task, size_t len);
size_t fenix_tassadar_parse_ints_from_text(const char *text, size_t len, bool digits_per_char,
                                           int32_t *out_vals, size_t max_vals);
const char *fenix_tassadar_zeratul_tool_schemas_json(void);

int32_t fenix_normalize_relative_path(const char *raw, size_t len, bool allow_root,
                                      char *out_buf, size_t cap);

int32_t fenix_cshm_pack_header(uint64_t generation, uint8_t dtype, uint8_t flags,
                               const uint8_t *payload, size_t payload_len,
                               uint32_t dim0, uint32_t dim1, uint8_t out_hdr32[32]);

int32_t fenix_cshm_unpack_header(const uint8_t *frame, size_t frame_len,
                                 uint16_t *out_ver, uint8_t *out_dtype, uint8_t *out_flags,
                                 uint64_t *out_gen, uint32_t *out_byte_len, uint32_t *out_crc,
                                 uint32_t *out_dim0, uint32_t *out_dim1);

void fenix_tar_write_header(const char *name, size_t size, uint8_t typeflag, uint8_t out_hdr512[512]);
size_t fenix_tar_encode_pax_record(const char *key, const char *value, char *out_buf, size_t cap);

const char *fenix_wasi_sandbox_runner_html(size_t *out_len);

#ifdef __cplusplus
}
#endif

#endif /* FENIX_TASSADAR_BRIDGE_H */
