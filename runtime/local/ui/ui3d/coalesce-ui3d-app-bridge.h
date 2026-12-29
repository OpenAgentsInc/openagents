// Firm reason: 6 (C11 ABI bridge exposing the 4 coarse Single-Source Coax Desktop App Kernel entrypoints to macOS Swift & Linux C++).
#ifndef COALESCE_UI3D_APP_BRIDGE_H
#define COALESCE_UI3D_APP_BRIDGE_H

#include "coalesce-ui3d-desktop-bridge.h"

#ifdef __cplusplus
extern "C" {
#endif

#define CUI3D_APP_SCREEN_MINIMAL_CHAT 0u
#define CUI3D_APP_SCREEN_WORKBENCH    1u
#define CUI3D_APP_SCREEN_ONBOARDING   2u

#define CUI3D_PERM_BYPASS    0u
#define CUI3D_PERM_AUTO_EDIT 1u
#define CUI3D_PERM_PLAN      2u
#define CUI3D_PERM_ASK       3u

#define CUI3D_MODAL_NONE        0u
#define CUI3D_MODAL_PLUGINS     1u
#define CUI3D_MODAL_CMD_PALETTE 2u
#define CUI3D_MODAL_SETTINGS    3u
#define CUI3D_MODAL_DIFF        4u
#define CUI3D_MODAL_SETUP       5u

#define CUI3D_DAEMON_KIND_SSE_EVENT     0u
#define CUI3D_DAEMON_KIND_PLUGINS_JSON  1u
#define CUI3D_DAEMON_KIND_COMMANDS_JSON 2u
#define CUI3D_DAEMON_KIND_TBENCH_JSON   3u
#define CUI3D_DAEMON_KIND_FENIX_JSON    4u
#define CUI3D_DAEMON_KIND_SETUP_JSON    5u
#define CUI3D_DAEMON_KIND_SESSIONS_JSON 6u
#define CUI3D_DAEMON_KIND_DRAFT_UTF8    7u
#define CUI3D_DAEMON_KIND_DAYTODAY_JSON 8u
#define CUI3D_DAEMON_KIND_FILES_TEXT    9u
#define CUI3D_DAEMON_KIND_DIFF_TEXT     10u
#define CUI3D_DAEMON_KIND_SUGGEST_JSON  11u

#define CUI3D_EFFECT_NONE               0u
#define CUI3D_EFFECT_REQUEST_FRAME      1u
#define CUI3D_EFFECT_SET_CURSOR         2u
#define CUI3D_EFFECT_FOCUS_AIRLOCK      3u
#define CUI3D_EFFECT_SYNC_AIRLOCK_TEXT  4u
#define CUI3D_EFFECT_COPY_CLIPBOARD     5u
#define CUI3D_EFFECT_HTTP_GET           6u
#define CUI3D_EFFECT_HTTP_POST          7u
#define CUI3D_EFFECT_OPEN_FOLDER_PICKER 8u
#define CUI3D_EFFECT_QUIT_APP           9u
#define CUI3D_EFFECT_OPEN_URL           10u

#define CUI3D_HTTP_PLUGINS_LIST       1u
#define CUI3D_HTTP_PLUGINS_TOGGLE     2u
#define CUI3D_HTTP_PLUGINS_DISABLE    3u
#define CUI3D_HTTP_PLUGINS_RESET      4u
#define CUI3D_HTTP_COMMANDS_LIST      5u
#define CUI3D_HTTP_TBENCH_LIST        6u
#define CUI3D_HTTP_FENIX_STATUS       7u
#define CUI3D_HTTP_FENIX_COMMAND      8u
#define CUI3D_HTTP_SEND_PROMPT        9u
#define CUI3D_HTTP_ABORT_TURN         10u
#define CUI3D_HTTP_NEW_SESSION        11u
#define CUI3D_HTTP_SET_PERMISSION     12u
#define CUI3D_HTTP_SET_MODEL          13u
#define CUI3D_HTTP_SETTLE_APPROVAL    14u
#define CUI3D_HTTP_DAYTODAY_GET       15u
#define CUI3D_HTTP_DAYTODAY_SET       16u
#define CUI3D_HTTP_SESSION_LOAD       17u
#define CUI3D_HTTP_SESSIONS_LIST      18u
#define CUI3D_HTTP_SETUP_STATUS       19u
#define CUI3D_HTTP_SETUP_RUNTIME_CHK  20u
#define CUI3D_HTTP_SETUP_SKIP         21u
#define CUI3D_HTTP_SETUP_IMPORT_PREV  22u
#define CUI3D_HTTP_AUTH_PKCE_START    23u
#define CUI3D_HTTP_AUTH_DEVICE_START  24u
#define CUI3D_HTTP_AUTH_MAGIC_START   25u
#define CUI3D_HTTP_AUTH_MAGIC_VERIFY  26u
#define CUI3D_HTTP_AUTH_BYOK          27u
#define CUI3D_HTTP_AUTH_CUSTOM_PROBE  28u
#define CUI3D_HTTP_AUTH_CONFIRM_MODEL 29u
#define CUI3D_HTTP_LOCAL_QUICKSTART   30u
#define CUI3D_HTTP_LOCAL_JOB_PAUSE    31u
#define CUI3D_HTTP_LOCAL_JOB_RESUME   32u
#define CUI3D_HTTP_LOCAL_JOB_CANCEL   33u
#define CUI3D_HTTP_LOCAL_SIDELOAD     34u
#define CUI3D_HTTP_SUGGEST_NEXT_PROMPT 35u

#define CUI3D_PROFILE_FRUGAL    0u
#define CUI3D_PROFILE_BALANCED  1u
#define CUI3D_PROFILE_MAX_SPEED 2u

#define CUI3D_HTTP_METHOD_NONE           0u
#define CUI3D_HTTP_METHOD_GET            1u
#define CUI3D_HTTP_METHOD_POST           2u
#define CUI3D_HTTP_METHOD_SESSION_PROMPT 3u
#define CUI3D_HTTP_METHOD_SESSION_ABORT  4u
#define CUI3D_HTTP_METHOD_SESSION_RESET  5u
#define CUI3D_HTTP_METHOD_SESSION_CONFIG 6u
#define CUI3D_HTTP_METHOD_SESSION_ATTACH 7u

#define CUI3D_KEY_ESCAPE    27u
#define CUI3D_KEY_ENTER     13u
#define CUI3D_KEY_TAB       9u
#define CUI3D_KEY_UP        38u
#define CUI3D_KEY_DOWN      40u
#define CUI3D_KEY_CMD_F     102u
#define CUI3D_KEY_CMD_J     106u
#define CUI3D_KEY_CMD_K     107u
#define CUI3D_KEY_CMD_N     110u
#define CUI3D_KEY_CMD_D     100u
#define CUI3D_KEY_CMD_P     112u
#define CUI3D_KEY_CMD_BSLSH 92u
#define CUI3D_MOD_CMD       1u
#define CUI3D_MOD_SHIFT     2u
#define CUI3D_EVT_RESIZE    5u

typedef struct cui3d_app_state_s cui3d_app_state_t;

// 48 B exact (ABI-identical to Ui3dHostEffect)
typedef struct {
    uint32_t kind;
    uint32_t arg0;
    uint32_t arg1;
    uint32_t arg2;
    cui3d_core_v4_t rect;
    uint64_t id_hash;
    uint64_t pad0;
} cui3d_host_effect_t;

// 128 B exact (ABI-identical to Ui3dAppSnapshot)
typedef struct {
    uint32_t screen;
    uint32_t theme_code;
    uint32_t permission_mode;
    uint32_t profile_code;
    uint32_t active_modal;
    uint32_t active_popover;
    uint32_t sidebar_open_mode;
    uint32_t sidebar_tab;
    uint32_t composer_focused;
    uint32_t loading_indicators_visible;
    uint32_t voice_live;
    uint32_t split_enabled;
    uint32_t diff_open;
    uint32_t diff_expanded;
    uint32_t approval_pending;
    uint32_t approval_settled;
    uint32_t approval_winner;
    uint32_t plugins_mask;
    uint32_t bare_model_mode;
    uint32_t daemon_connected;
    uint32_t turn_running;
    uint32_t active_backend;
    uint32_t msg_count;
    uint32_t plugin_count;
    uint32_t cmd_count;
    uint32_t tbench_count;
    uint32_t draft_len;
    uint32_t static_pause_eligible;
    uint32_t ga_cost_micros;
    uint32_t fenix_dirty;
    float reveal_anim;
    float fenwick_total_h;
} cui3d_app_snapshot_t;

// 48 B exact (ABI-identical to Ui3dAuditReport in audit.coax, #15159 Wave C)
typedef struct {
    uint32_t flags;
    uint32_t total_issues;
    uint32_t text_overflow_count;
    uint32_t hit_clipped_out_count;
    uint32_t hit_overlap_count;
    uint32_t canvas_overflow_count;
    uint32_t slab_count;
    uint32_t visible_slab_count;
    uint32_t run_count;
    uint32_t hit_count;
    int32_t first_bad_index;
    uint32_t pad0;
} cui3d_audit_report_t;

// 32 B exact (ABI-identical to Ui3dSelectionState in selection.coax, #15160 W2)
typedef struct {
    uint32_t active;
    uint32_t dragging;
    uint32_t anchor_run;
    uint32_t anchor_byte;
    uint32_t focus_run;
    uint32_t focus_byte;
    uint32_t click_count;
    uint32_t pad0;
} cui3d_selection_state_t;

// 16 B exact (ABI-identical to Ui3dSelRange in selection.coax, #15160 W2)
typedef struct {
    uint32_t start_run;
    uint32_t start_byte;
    uint32_t end_run;
    uint32_t end_byte;
} cui3d_sel_range_t;

// 16 B exact (ABI-identical to Ui3dFindMatch in selection.coax, #15160 W2)
typedef struct {
    uint32_t run_index;
    uint32_t byte_start;
    uint32_t byte_len;
    uint32_t pad0;
} cui3d_find_match_t;

// 32 B exact (ABI-identical to Ui3dAppPerfStats in app_state.coax, #15160 W2/W3/W4)
typedef struct {
    uint32_t paint_keep_hits;
    uint32_t paint_keep_misses;
    uint32_t msg_evicted_total;
    uint32_t find_open;
    uint32_t find_match_count;
    uint32_t find_active_idx;
    uint32_t find_query_len;
    uint32_t terminal_open;
} cui3d_app_perf_stats_t;

// 80 B exact (ABI-identical to StrokeInstance in slab_v2.coax)
typedef struct {
    cui3d_core_v4_t ctrl;
    cui3d_core_v4_t end_w;
    cui3d_core_v4_t arc_dash;
    cui3d_core_v4_t ink;
    cui3d_core_v4_t meta;
} cui3d_stroke_instance_t;

// 96 B exact (ABI-identical to TriInstance in slab_v2.coax)
typedef struct {
    cui3d_core_v4_t p01;
    cui3d_core_v4_t p2_pad;
    cui3d_core_v4_t c0;
    cui3d_core_v4_t c1;
    cui3d_core_v4_t c2;
    cui3d_core_v4_t meta;
} cui3d_tri_instance_t;

// 16 B exact (ABI-identical to TermRowHash in terminal_cell_art.coax, #15160 W4)
typedef struct {
    uint64_t row_hash;
    uint32_t dirty;
    uint32_t generation;
} cui3d_term_row_hash_t;

// 16 B exact (ABI-identical to NeedsGpuVerdict in needs-gpu.coax, #15160 W5)
typedef struct {
    uint32_t needs_gpu;
    uint32_t degradable;
    uint32_t degradable_mask;
    uint32_t non_degradable_mask;
} cui3d_needs_gpu_verdict_t;

// 24 B exact (ABI-identical to GpuProbeState in needs-gpu.coax, #15160 W5)
typedef struct {
    uint32_t saved_mode;
    uint32_t probe_armed;
    uint32_t settled;
    uint32_t crash_recovered;
    uint32_t boot_marker_byte;
    uint32_t durable_persisted;
} cui3d_gpu_probe_state_t;

// 24 B exact (ABI-identical to PluginShaderQuotaState in desktop_ext.coax, #15160 W8)
typedef struct {
    uint32_t has_capability;
    uint32_t shader_count;
    uint32_t uniform_count;
    uint32_t window_effect_count;
    uint32_t rejected_count;
    uint32_t pad0;
} cui3d_plugin_shader_quota_t;

// 16 B exact (ABI-identical to SidecarSlot in desktop_ext.coax, #15160 W7)
typedef struct {
    uint32_t state;
    uint32_t device_epoch;
    uint32_t generation;
    uint32_t pad0;
} cui3d_sidecar_slot_t;

// 32 B exact (ABI-identical to RewindSample in desktop_ext.coax, #15160 W9)
typedef struct {
    uint32_t frame_seq;
    uint32_t element_id;
    uint32_t opacity_u16_and_flags;
    uint32_t pad0;
    cui3d_core_v4_t rect;
} cui3d_rewind_sample_t;

// 24 B exact (ABI-identical to RewindRingHeader in desktop_ext.coax, #15160 W9)
typedef struct {
    uint32_t head;
    uint32_t count;
    uint32_t cap;
    uint32_t dropped;
    uint32_t digest_lo;
    uint32_t digest_hi;
} cui3d_rewind_ring_header_t;

// 64 B exact (ABI-identical to Ui3dSetupSnapshot)
typedef struct {
    uint32_t hydrated;
    uint32_t configured;
    uint32_t first_run_skipped;
    uint32_t sheet_open;
    uint32_t view_mode;
    uint32_t hw_tier;
    uint32_t rc_ok;
    uint32_t rc_code;
    uint32_t has_diag_error;
    uint32_t inline_kind;
    uint32_t input_focused;
    uint32_t job_stage;
    uint32_t job_percent_bps;
    uint32_t job_mbps_tenths;
    uint32_t job_eta_sec;
    uint32_t occluded_bg;
} cui3d_setup_snapshot_t;

typedef float (*cui3d_measure_utf8_fn)(void *ctx, uint32_t style_id, const uint8_t *ptr, size_t len);

cui3d_app_state_t *cui3d_app_state_alloc(void);
void cui3d_app_state_free(cui3d_app_state_t *state);

void cui3d_app_init(cui3d_app_state_t *state, float viewport_w, float viewport_h, float dpr, uint32_t theme_code);
uint32_t cui3d_app_push_input(
    cui3d_app_state_t *state,
    cui3d_input_event_t evt,
    cui3d_host_effect_t *out_effects,
    size_t effect_cap
);
void cui3d_app_push_daemon_bytes(
    cui3d_app_state_t *state,
    uint32_t kind,
    const uint8_t *bytes,
    size_t len
);
void cui3d_app_render(
    cui3d_app_state_t *state,
    float dt,
    cui3d_measure_utf8_fn measure_utf8_fn,
    void *measure_ctx,
    cui3d_frame_cursors_t *out_cur,
    cui3d_core_slab_header_t *out_hdr,
    cui3d_core_instance_t *out_slabs,
    size_t slab_cap,
    cui3d_text_run_t *out_text_runs,
    size_t run_cap,
    cui3d_hit_rect_t *out_hit_rects,
    size_t hit_cap,
    cui3d_core_a11y_node_t *out_a11y,
    size_t a11y_cap,
    uint8_t *out_utf8,
    size_t utf8_cap,
    cui3d_core_airlock_rect_t *out_airlock_rect
);

cui3d_app_snapshot_t cui3d_app_get_snapshot(const cui3d_app_state_t *state);
cui3d_setup_snapshot_t cui3d_app_get_setup_snapshot(const cui3d_app_state_t *state);
void cui3d_app_set_view(
    cui3d_app_state_t *state,
    uint32_t screen,
    uint32_t theme_code,
    uint32_t modal,
    uint32_t sidebar_open_mode,
    uint32_t hover_peek,
    uint32_t row_menu,
    uint32_t split_enabled,
    uint32_t diff_open,
    uint32_t sidebar_tab
);
size_t cui3d_app_copy_arena(const cui3d_app_state_t *state, uint32_t offset, uint32_t len, uint8_t *out_buf, size_t out_cap);
size_t cui3d_app_plugin_id_at(const cui3d_app_state_t *state, uint32_t idx, uint8_t *out_buf, size_t out_cap);

cui3d_audit_report_t cui3d_app_audit_frame(
    const cui3d_core_instance_t *slabs,
    size_t slab_count,
    const cui3d_text_run_t *runs,
    const float *run_advances_pt,
    size_t run_count,
    const cui3d_hit_rect_t *hits,
    size_t hit_count,
    float viewport_w,
    float viewport_h,
    uint32_t dropped_strokes,
    uint32_t dropped_tris
);

cui3d_app_perf_stats_t cui3d_app_get_perf_stats(const cui3d_app_state_t *state);
void cui3d_app_set_find_state(
    cui3d_app_state_t *state,
    uint32_t open,
    const uint8_t *query,
    size_t query_len,
    uint32_t match_count,
    uint32_t active_idx
);
cui3d_sel_range_t cui3d_app_sel_normalize(cui3d_selection_state_t sel);
uint32_t cui3d_app_sel_byte_at_x(const uint8_t *text, size_t len, float x_local_pt, float char_w_pt);
void cui3d_app_sel_word_bounds(const uint8_t *text, size_t len, uint32_t byte_idx, uint32_t *out_start, uint32_t *out_end);
uint32_t cui3d_app_sel_extract_utf8(
    const cui3d_text_run_t *runs,
    size_t run_count,
    const uint8_t *utf8_buf,
    size_t utf8_len,
    cui3d_selection_state_t sel,
    uint8_t *out_buf,
    size_t out_cap
);
uint32_t cui3d_app_find_ascii_ci(
    const cui3d_text_run_t *runs,
    size_t run_count,
    const uint8_t *utf8_buf,
    size_t utf8_len,
    const uint8_t *query,
    size_t query_len,
    cui3d_find_match_t *out_matches,
    size_t match_cap
);
uint32_t cui3d_app_find_step_index(uint32_t cur, uint32_t total, int32_t delta);

// W4 (#15160): #authority terminal_cell_art.coax C11 bridge
uint32_t cui3d_app_term_emit_cell_art(
    uint32_t codepoint,
    cui3d_core_v4_t cell_rect,
    cui3d_core_v4_t ink,
    float dpr,
    cui3d_stroke_instance_t *strokes,
    size_t stroke_cap,
    uint32_t *io_stroke_count,
    cui3d_tri_instance_t *tris,
    size_t tri_cap,
    uint32_t *io_tri_count
);
uint32_t cui3d_app_term_emit_underline(
    uint32_t style,
    float x0,
    float y_pt,
    float width_pt,
    cui3d_core_v4_t ink,
    float dpr,
    cui3d_stroke_instance_t *strokes,
    size_t stroke_cap,
    uint32_t *io_stroke_count
);
uint32_t cui3d_app_term_row_cache_update(
    cui3d_term_row_hash_t *cache,
    size_t cache_len,
    uint32_t row,
    uint64_t new_hash
);

// W5 (#15160): #authority needs-gpu.coax C11 bridge
cui3d_needs_gpu_verdict_t cui3d_app_classify_needs_gpu(uint32_t feature_mask);
cui3d_gpu_probe_state_t cui3d_app_gpu_probe_on_launch(uint32_t saved_mode, uint32_t prev_marker_byte);
cui3d_gpu_probe_state_t cui3d_app_gpu_probe_on_frame_settled(cui3d_gpu_probe_state_t st, uint32_t used_gpu, uint32_t db_durable);
uint32_t cui3d_app_resolve_boot_renderer(uint32_t role, uint32_t feature_mask, cui3d_gpu_probe_state_t probe, uint32_t has_shared_device);

// W7/W8/W9 (#15160): #authority desktop_ext.coax C11 bridge
uint32_t cui3d_app_plugin_shader_admit(cui3d_plugin_shader_quota_t *st, uint32_t wgsl_bytes, uint32_t entry_len, const uint8_t *path, size_t path_len);
uint32_t cui3d_app_plugin_uniform_admit(cui3d_plugin_shader_quota_t *st);
cui3d_core_v4_t cui3d_app_plugin_uniform_sanitize(cui3d_core_v4_t u);
uint32_t cui3d_app_sidecar_select_mode(uint32_t has_native_surface, uint32_t cpu_settled);
uint32_t cui3d_app_sidecar_publish(cui3d_sidecar_slot_t *slots, size_t count, uint32_t idx, uint32_t device_epoch);
uint32_t cui3d_app_sidecar_import(cui3d_sidecar_slot_t *slots, size_t count, uint32_t idx, uint32_t current_epoch);
uint32_t cui3d_app_sidecar_retire(cui3d_sidecar_slot_t *slots, size_t count, uint32_t idx);
uint32_t cui3d_app_sidecar_mark_frame_read(cui3d_sidecar_slot_t *slots, size_t count, uint32_t idx);
uint32_t cui3d_app_sidecar_invalidate_device(cui3d_sidecar_slot_t *slots, size_t count, uint32_t new_epoch);
uint32_t cui3d_app_sidecar_vulkan_icd_is_hardware(uint32_t is_lavapipe, uint32_t is_llvmpipe, uint32_t is_swiftshader, uint32_t has_device);
uint32_t cui3d_app_rewind_init(cui3d_rewind_ring_header_t *hdr, uint32_t cap);
uint32_t cui3d_app_rewind_push(cui3d_rewind_ring_header_t *hdr, cui3d_rewind_sample_t *ring, size_t ring_cap, cui3d_rewind_sample_t sample);
cui3d_rewind_sample_t cui3d_app_rewind_get_age(cui3d_rewind_ring_header_t hdr, const cui3d_rewind_sample_t *ring, size_t ring_cap, uint32_t age_from_latest);
uint32_t cui3d_app_disjoint_layer_can_fold(const cui3d_core_v4_t *rects, size_t count);

typedef struct {
    uint32_t method;
    uint32_t path_len;
    uint32_t body_len;
    uint32_t daemon_kind;
} cui3d_http_meta_t;

uint32_t cui3d_app_resolve_http_effect(
    cui3d_app_state_t *state,
    cui3d_host_effect_t fx,
    cui3d_http_meta_t *out_meta,
    uint8_t *out_path,
    size_t path_cap,
    uint8_t *out_body,
    size_t body_cap
);
size_t cui3d_app_resolve_open_url(
    const cui3d_app_state_t *state,
    cui3d_host_effect_t fx,
    uint8_t *out_url,
    size_t out_cap
);
uint32_t cui3d_app_drain_daemon_effects(
    cui3d_app_state_t *state,
    cui3d_host_effect_t *out_effects,
    size_t effect_cap
);
void cui3d_app_set_sideload_path(
    cui3d_app_state_t *state,
    const uint8_t *path_utf8,
    size_t len
);

#ifdef __cplusplus
}
#endif

#endif // COALESCE_UI3D_APP_BRIDGE_H
