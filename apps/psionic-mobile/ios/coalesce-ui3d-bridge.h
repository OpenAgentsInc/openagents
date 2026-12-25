// Firm reason: 6 (opaque C header exposing #authority Coax 3D Slab, PairScene, VoiceScene, and motion math to Swift).
#ifndef PSIONIC_MOBILE_COALESCE_UI3D_BRIDGE_H
#define PSIONIC_MOBILE_COALESCE_UI3D_BRIDGE_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define CUI3D_SLAB_MAGIC   0x42414C53u
#define CUI3D_SLAB_VERSION 1u

#define CUI3D_AIRLOCK_VISIBLE   1u
#define CUI3D_AIRLOCK_FOCUSED   2u
#define CUI3D_AIRLOCK_MULTILINE 4u
#define CUI3D_AIRLOCK_SECURE    8u

#define CUI3D_A11Y_ROLE_BUTTON      0u
#define CUI3D_A11Y_ROLE_TEXTFIELD   1u
#define CUI3D_A11Y_ROLE_HEADING     2u
#define CUI3D_A11Y_ROLE_STATIC_TEXT 3u
#define CUI3D_A11Y_ROLE_ADJUSTABLE  4u

#define CUI3D_DIRTY_NEEDS_REDRAW          1u
#define CUI3D_DIRTY_STATIC_PAUSE_ELIGIBLE 2u

#define CUI3D_PAIR_MODE_HOME        0u
#define CUI3D_PAIR_MODE_SCANNER     1u
#define CUI3D_PAIR_MODE_CONFIRM     2u
#define CUI3D_PAIR_MODE_LAN_RESULTS 3u

#define CUI3D_PAIR_ACT_NONE           0u
#define CUI3D_PAIR_ACT_COPY_CMD       1u
#define CUI3D_PAIR_ACT_OPEN_SCANNER   2u
#define CUI3D_PAIR_ACT_FOCUS_INPUT    3u
#define CUI3D_PAIR_ACT_BLUR_INPUT     4u
#define CUI3D_PAIR_ACT_SUBMIT_INPUT   5u
#define CUI3D_PAIR_ACT_DISCOVER_LAN   6u
#define CUI3D_PAIR_ACT_CANCEL_SUBMODE 7u
#define CUI3D_PAIR_ACT_CANCEL_MODAL   8u
#define CUI3D_PAIR_ACT_REDEEM_PAIR    9u
#define CUI3D_PAIR_ACT_OPEN_LAB       10u
#define CUI3D_PAIR_ACT_SELECT_LAN_0   20u

typedef struct {
    float pos;
    float vel;
} cui3d_spring_result_t;

typedef struct {
    float x;
    float y;
    float z;
    float w;
} cui3d_v4_t;

// 192 B (12 x V4)
typedef struct {
    cui3d_v4_t viewport_and_dpr;
    cui3d_v4_t timing_and_theme;
    cui3d_v4_t camera_pos_focal;
    cui3d_v4_t canvas_ground;
    cui3d_v4_t ink_primary;
    cui3d_v4_t ink_muted;
    cui3d_v4_t accent_tint;
    cui3d_v4_t frame_line;
    cui3d_v4_t sem_ok;
    cui3d_v4_t sem_alert;
    cui3d_v4_t sem_warn;
    cui3d_v4_t sem_info;
} cui3d_theme_globals_t;

// 96 B (6 x V4)
typedef struct {
    cui3d_v4_t rect;
    cui3d_v4_t clip_rect;
    cui3d_v4_t fill_color;
    cui3d_v4_t accent_color;
    cui3d_v4_t params;
    cui3d_v4_t extra;
} cui3d_instance_t;

// 64 B (4 x V4)
typedef struct {
    cui3d_v4_t dst_rect;
    cui3d_v4_t uv_rect;
    cui3d_v4_t color;
    cui3d_v4_t clip_rect;
} cui3d_glyph_quad_t;

// 32 B
typedef struct {
    float x_pt;
    float y_pt;
    float w_pt;
    float h_pt;
    float corner_radius_pt;
    float font_size_pt;
    uint32_t flags;
    uint32_t node_slot;
} cui3d_input_airlock_rect_t;

// 48 B
typedef struct {
    float x_pt;
    float y_pt;
    float w_pt;
    float h_pt;
    uint32_t role;
    uint32_t flags;
    uint32_t label_offset;
    uint32_t label_len;
    uint64_t node_id;
    uint64_t pad0;
} cui3d_a11y_node_rect_t;

// 64 B
typedef struct {
    uint32_t magic;
    uint32_t version;
    uint32_t instance_count;
    uint32_t glyph_count;
    uint32_t a11y_count;
    uint32_t has_input_airlock;
    uint32_t dirty_flags;
    uint32_t frame_seq;
    cui3d_input_airlock_rect_t input_airlock;
} cui3d_slab_header_t;

typedef struct {
    float pos;
    float vel;
    float target;
} cui3d_spring1d_t;

typedef struct {
    uint32_t mode;
    uint32_t is_modal;
    uint32_t input_focused;
    uint32_t reduced_motion;
    uint32_t has_camera_frame;
    uint32_t lan_count;
    uint32_t active_hit;
    uint32_t frame_seq;
    float time_sec;
    float copy_elapsed_sec;
    cui3d_spring1d_t press_cmd;
    cui3d_spring1d_t press_scan;
    cui3d_spring1d_t press_conn;
    cui3d_spring1d_t press_lan;
    cui3d_spring1d_t press_cancel;
    cui3d_spring1d_t press_lab;
} cui3d_pair_state_t;

typedef struct {
    uint32_t state_code;
    uint32_t is_open;
    uint32_t reduced_motion;
    uint32_t frame_seq;
    float time_sec;
    float rms_level;
    float bars[16];
    cui3d_spring1d_t open_spring;
} cui3d_voice_state_t;

const char *cui3d_bridge_schema_id(void);
cui3d_spring_result_t cui3d_bridge_spring_step(
    float pos,
    float vel,
    float target,
    float stiffness,
    float damping,
    float dt_raw
);
float cui3d_bridge_quantize_shift(float offset_pt, float dpr);
float cui3d_bridge_stream_token_alpha(float age_ms);
float cui3d_bridge_stream_token_lift_pt(float age_ms, float dpr);
int64_t cui3d_bridge_vlist_prefix(const int64_t *heights, size_t count, int64_t upto);
int64_t cui3d_bridge_vlist_first_visible(const int64_t *heights, size_t count, int64_t scroll_y);
bool cui3d_bridge_scroll_follow_next(
    bool was_following,
    bool user_scrolled_up,
    bool tapped_latest,
    float distance_from_bottom_pt
);
int64_t cui3d_bridge_admit_approval(int64_t current_state, int64_t action);

cui3d_theme_globals_t cui3d_bridge_theme_globals(
    uint32_t theme_code,
    float width_phys,
    float height_phys,
    float dpr,
    float time_sec,
    float delta_sec,
    uint32_t reduced_motion,
    float voice_energy
);
cui3d_v4_t cui3d_bridge_project_world_rect(
    float cx, float cy, float cz,
    float hx, float hy, float hz,
    float vw, float vh
);
bool cui3d_bridge_hit_test_world_rect(
    float tx, float ty,
    float cx, float cy, float cz,
    float hx, float hy, float hz,
    float vw, float vh,
    float pad_pt
);
cui3d_pair_state_t cui3d_bridge_pair_init(uint32_t is_modal, uint32_t reduced_motion);
bool cui3d_bridge_pair_is_static(const cui3d_pair_state_t *st);
uint32_t cui3d_bridge_pair_pointer_down(
    cui3d_pair_state_t *st,
    float vw, float vh, float dpr,
    float top_in, float right_in, float bot_in, float left_in,
    float tx, float ty
);
uint32_t cui3d_bridge_pair_pointer_up(
    cui3d_pair_state_t *st,
    float vw, float vh, float dpr,
    float top_in, float right_in, float bot_in, float left_in,
    float tx, float ty
);
bool cui3d_bridge_pair_step_slab(
    cui3d_pair_state_t *st,
    float vw, float vh, float dpr,
    float top_in, float right_in, float bot_in, float left_in,
    uint32_t theme_code,
    float dt_raw,
    cui3d_slab_header_t *out_hdr,
    cui3d_instance_t *out_insts,
    size_t max_insts,
    cui3d_glyph_quad_t *out_glyphs,
    size_t max_glyphs,
    cui3d_a11y_node_rect_t *out_a11y,
    size_t max_a11y,
    uint8_t *out_labels,
    size_t max_labels,
    uint32_t *out_label_bytes
);

cui3d_voice_state_t cui3d_bridge_voice_init(uint32_t reduced_motion);
void cui3d_bridge_voice_set_open(cui3d_voice_state_t *st, uint32_t open_flag, uint32_t state_code);
void cui3d_bridge_voice_ingest_pcm(cui3d_voice_state_t *st, uint32_t rms_q15, const uint8_t *bars_q8, size_t bar_count);
bool cui3d_bridge_voice_is_static(const cui3d_voice_state_t *st);
bool cui3d_bridge_voice_step_slab(
    cui3d_voice_state_t *st,
    float vw, float vh, float dpr,
    uint32_t theme_code,
    float dt_raw,
    cui3d_slab_header_t *out_hdr,
    cui3d_instance_t *out_insts,
    size_t max_insts,
    cui3d_a11y_node_rect_t *out_a11y,
    size_t max_a11y,
    uint8_t *out_labels,
    size_t max_labels,
    uint32_t *out_label_bytes
);
bool cui3d_bridge_slab_verify_bytes(
    const uint8_t *raw,
    size_t byte_len,
    uint32_t max_instances,
    uint32_t max_glyphs,
    uint32_t max_a11y
);

// ---- M5 (#15080) Pure-GPU Tier-3 Zeratul 3D Workbench & Fenwick C11 Bridge ----

#define CUI3D_SCROLL_EVT_STREAM_DELTA          0u
#define CUI3D_SCROLL_EVT_KEYBOARD_SPRING       1u
#define CUI3D_SCROLL_EVT_USER_SCROLL_UP        2u
#define CUI3D_SCROLL_EVT_USER_SCROLL_TO_BOTTOM 3u
#define CUI3D_SCROLL_EVT_USER_DRAG_SETTLE      4u

#define CUI3D_ZTOOL_READ  0u
#define CUI3D_ZTOOL_GLOB  1u
#define CUI3D_ZTOOL_GREP  2u
#define CUI3D_ZTOOL_LIST  3u
#define CUI3D_ZTOOL_BASH  4u
#define CUI3D_ZTOOL_EDIT  5u
#define CUI3D_ZTOOL_WRITE 6u
#define CUI3D_ZTOOL_OTHER 7u

#define CUI3D_ZTURN_USER          0u
#define CUI3D_ZTURN_ASSISTANT     1u
#define CUI3D_ZTURN_TOOL_BURST    2u
#define CUI3D_ZTURN_DIFF_CARD     3u
#define CUI3D_ZTURN_APPROVAL_CARD 4u
#define CUI3D_ZTURN_ERROR_CARD    5u

#define CUI3D_ZAPPROVAL_PENDING 0u
#define CUI3D_ZAPPROVAL_ALLOWED 1u
#define CUI3D_ZAPPROVAL_DENIED  2u

#define CUI3D_ZVOICE_IDLE      0u
#define CUI3D_ZVOICE_LISTENING 1u
#define CUI3D_ZVOICE_THINKING  2u
#define CUI3D_ZVOICE_SPEAKING  3u
#define CUI3D_ZVOICE_MUTED     4u

typedef struct {
    uint32_t kind;
    uint32_t expanded;
    uint32_t burst_count;
    uint32_t diff_added;
    uint32_t diff_removed;
    uint32_t approval_state;
    uint32_t base_height_px;
    uint32_t pad0;
    uint64_t turn_id;
} cui3d_zeratul_turn_item_t;

typedef struct {
    uint64_t approval_id;
    uint32_t state;
    uint32_t risk_bps;
    uint64_t winner_epoch;
} cui3d_zeratul_approval_broker_t;

typedef struct {
    uint32_t active;
    uint32_t prev_len;
    uint32_t cursor_after;
    uint32_t pad0;
    uint64_t expires_ms;
} cui3d_zeratul_dictation_undo_t;

typedef struct {
    uint32_t state_code;
    uint32_t is_open;
    float rms_level;
    float bars[16];
    cui3d_spring1d_t open_spring;
} cui3d_zeratul_voice_feed_t;

typedef struct {
    uint32_t is_open;
    uint32_t stage;
    uint32_t progress_pct;
    uint32_t jetsam_pct;
    uint32_t thermal_state;
    cui3d_spring1d_t open_spring;
} cui3d_zeratul_gym_sheet_t;

typedef struct {
    uint32_t ui_mode;
    uint32_t permission_mode;
    uint32_t is_streaming;
    uint32_t is_following_tail;
    uint32_t menu_open;
    uint32_t composer_focused;
    uint32_t composer_lines;
    uint32_t draft_byte_len;
    uint32_t reduced_motion;
    uint32_t frame_seq;
    int64_t scroll_top_px;
    uint64_t cost_micros_usd;
    float time_sec;
    float keyboard_inset_pt;
    cui3d_spring1d_t mic_send_morph;
    cui3d_spring1d_t menu_spring;
    cui3d_zeratul_voice_feed_t voice;
    cui3d_zeratul_gym_sheet_t gym;
    cui3d_zeratul_dictation_undo_t undo;
} cui3d_zeratul_state_t;

uint32_t cui3d_bridge_zeratul_coerce_ui_mode(uint32_t raw_mode);
bool cui3d_bridge_zeratul_is_exploratory_tool(uint32_t tool_kind);
bool cui3d_bridge_zeratul_should_coalesce_burst(uint32_t prev_turn_kind, uint32_t next_tool_kind);
int64_t cui3d_bridge_zeratul_turn_height_px(const cui3d_zeratul_turn_item_t *item);

void cui3d_bridge_zeratul_fenwick_clear(int64_t *tree, size_t tree_len, int64_t *heights, size_t heights_len);
void cui3d_bridge_zeratul_fenwick_set_height(
    int64_t *tree,
    size_t tree_len,
    int64_t *heights,
    size_t heights_len,
    int64_t idx_1based,
    int64_t new_height_px
);
int64_t cui3d_bridge_zeratul_fenwick_prefix(const int64_t *tree, size_t tree_len, int64_t active_count, int64_t idx_1based);
int64_t cui3d_bridge_zeratul_fenwick_first_visible(const int64_t *tree, size_t tree_len, int64_t active_count, int64_t scroll_top_px);
bool cui3d_bridge_zeratul_scroll_is_at_bottom(int64_t scroll_top_px, int64_t viewport_h_px, int64_t total_h_px, int64_t threshold_px);
bool cui3d_bridge_zeratul_scroll_follow_next(bool is_following_tail, bool at_bottom, uint32_t event_code);
int64_t cui3d_bridge_zeratul_scroll_target_top(
    bool is_following_tail,
    int64_t current_top_px,
    int64_t viewport_h_px,
    int64_t keyboard_inset_px,
    int64_t next_total_h_px
);

cui3d_zeratul_approval_broker_t cui3d_bridge_zeratul_approval_init(uint64_t approval_id, uint32_t risk_bps);
bool cui3d_bridge_zeratul_approval_settle(
    cui3d_zeratul_approval_broker_t *broker,
    uint64_t approval_id,
    uint32_t decision,
    uint64_t epoch
);

float cui3d_bridge_zeratul_composer_height_pt(uint32_t line_count);
uint32_t cui3d_bridge_zeratul_composer_action_mode(uint32_t draft_byte_len, uint32_t is_streaming, uint32_t voice_state_code);
int64_t cui3d_bridge_zeratul_apply_dictation_range(
    uint8_t *draft_buf,
    size_t draft_cap,
    int64_t cur_len,
    int64_t range_start,
    int64_t range_end,
    const char *insert_utf8,
    size_t insert_len,
    uint64_t now_ms,
    cui3d_zeratul_dictation_undo_t *undo_out,
    uint8_t *backup_buf,
    size_t backup_cap
);
int64_t cui3d_bridge_zeratul_undo_dictation(
    uint8_t *draft_buf,
    size_t draft_cap,
    int64_t cur_len,
    uint64_t now_ms,
    cui3d_zeratul_dictation_undo_t *undo,
    const uint8_t *backup_buf,
    size_t backup_cap
);

cui3d_zeratul_state_t cui3d_bridge_zeratul_init(uint32_t reduced_motion);
void cui3d_bridge_zeratul_ingest_voice_pcm(
    cui3d_zeratul_state_t *st,
    uint32_t rms_q15,
    const uint8_t *bars_q8,
    size_t bar_count,
    uint32_t orb_state,
    uint32_t voice_open
);
bool cui3d_bridge_zeratul_is_static(const cui3d_zeratul_state_t *st);
bool cui3d_bridge_zeratul_step_slab(
    cui3d_zeratul_state_t *st,
    const cui3d_zeratul_turn_item_t *turns,
    size_t turns_cap,
    const int64_t *fenwick_tree,
    size_t tree_len,
    int64_t turn_count,
    float vw, float vh, float dpr,
    float top_in, float bot_in,
    float dt_raw,
    cui3d_slab_header_t *out_hdr,
    cui3d_instance_t *out_insts,
    size_t max_insts,
    cui3d_a11y_node_rect_t *out_a11y,
    size_t max_a11y,
    uint8_t *out_labels,
    size_t max_labels,
    uint32_t *out_label_bytes
);

#ifdef __cplusplus
}
#endif

#endif
