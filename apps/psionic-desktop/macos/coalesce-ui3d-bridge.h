// Opaque C11 header exposing #authority Coax 3D Slab, motion springs, Fenwick prefix trees, and approval admission to Swift on macOS.
#ifndef PSIONIC_DESKTOP_COALESCE_UI3D_BRIDGE_H
#define PSIONIC_DESKTOP_COALESCE_UI3D_BRIDGE_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define CUI3D_SLAB_MAGIC   0x42414C53u
#define CUI3D_SLAB_VERSION 1u

#define CUI3D_THEME_DARKLIT 0u
#define CUI3D_THEME_ARCADE  1u
#define CUI3D_THEME_PSIONIC 2u

#define CUI3D_AIRLOCK_VISIBLE   1u
#define CUI3D_AIRLOCK_FOCUSED   2u
#define CUI3D_AIRLOCK_MULTILINE 4u
#define CUI3D_AIRLOCK_SECURE    8u

#define CUI3D_A11Y_ROLE_BUTTON      0u
#define CUI3D_A11Y_ROLE_TEXTFIELD   1u
#define CUI3D_A11Y_ROLE_HEADING     2u
#define CUI3D_A11Y_ROLE_STATIC_TEXT 3u
#define CUI3D_A11Y_ROLE_ADJUSTABLE  4u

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
    uint64_t approval_id;
    uint32_t state;
    uint32_t risk_bps;
    uint64_t winner_epoch;
} cui3d_zeratul_approval_broker_t;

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

bool cui3d_bridge_zeratul_is_exploratory_tool(uint32_t tool_kind);
bool cui3d_bridge_zeratul_should_coalesce_burst(uint32_t prev_turn_kind, uint32_t next_tool_kind);
bool cui3d_bridge_zeratul_scroll_follow_next(bool is_following_tail, bool at_bottom, uint32_t event_code);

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

cui3d_zeratul_approval_broker_t cui3d_bridge_zeratul_approval_init(uint64_t approval_id, uint32_t risk_bps);
bool cui3d_bridge_zeratul_approval_settle(
    cui3d_zeratul_approval_broker_t *broker,
    uint64_t approval_id,
    uint32_t decision,
    uint64_t epoch
);

#ifdef __cplusplus
}
#endif

#endif
