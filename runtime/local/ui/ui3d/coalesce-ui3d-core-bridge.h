// Firm reason: 6 (C11 ABI bridge exposing Coax Wave C8 UI3D tokens, concentric corners, zero-alloc frame emitter, and input router to Swift/C++/JNI hosts).
#ifndef COALESCE_UI3D_CORE_BRIDGE_H
#define COALESCE_UI3D_CORE_BRIDGE_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// ---- Theme, Syntax & Urgency Constants ----
#define CUI3D_CORE_THEME_DARKLIT     0u
#define CUI3D_CORE_THEME_ARCADE      1u
#define CUI3D_CORE_THEME_PSIONIC     2u
#define CUI3D_CORE_THEME_PSIONIC_UNN 3u

#define CUI3D_CORE_SYN_KEYWORD  0u
#define CUI3D_CORE_SYN_FUNCTION 1u
#define CUI3D_CORE_SYN_TYPE     2u
#define CUI3D_CORE_SYN_STRING   3u
#define CUI3D_CORE_SYN_NUMBER   4u
#define CUI3D_CORE_SYN_COMMENT  5u
#define CUI3D_CORE_SYN_PUNCT    6u
#define CUI3D_CORE_SYN_PLAIN    7u

#define CUI3D_CORE_URGENCY_WORKING 0u
#define CUI3D_CORE_URGENCY_REVIEW  1u
#define CUI3D_CORE_URGENCY_READY   2u
#define CUI3D_CORE_URGENCY_IDLE    3u

#define CUI3D_CORE_RADIUS_PILL 9999.0f

// ---- Cursor, Event, Action & Hit Constants ----
#define CUI3D_CORE_CURSOR_ARROW     0u
#define CUI3D_CORE_CURSOR_POINTER   1u
#define CUI3D_CORE_CURSOR_IBEAM     2u
#define CUI3D_CORE_CURSOR_RESIZE_EW 3u

#define CUI3D_CORE_EVT_MOUSE_MOVE   0u
#define CUI3D_CORE_EVT_MOUSE_DOWN   1u
#define CUI3D_CORE_EVT_MOUSE_UP     2u
#define CUI3D_CORE_EVT_SCROLL_WHEEL 3u
#define CUI3D_CORE_EVT_KEY_DOWN     4u

#define CUI3D_CORE_ACT_NONE                 0u
#define CUI3D_CORE_ACT_NEW_SESSION          1u
#define CUI3D_CORE_ACT_OPEN_SESSION         2u
#define CUI3D_CORE_ACT_TOGGLE_SIDEBAR       3u
#define CUI3D_CORE_ACT_TOGGLE_TBENCH        4u
#define CUI3D_CORE_ACT_TOGGLE_FENIX_REPO    5u
#define CUI3D_CORE_ACT_CYCLE_THEME          6u
#define CUI3D_CORE_ACT_CYCLE_PERMISSION     7u
#define CUI3D_CORE_ACT_FOCUS_AIRLOCK        8u
#define CUI3D_CORE_ACT_SELECT_MOCK_SESSION  9u
#define CUI3D_CORE_ACT_SET_TRIAGE_FILTER    10u
#define CUI3D_CORE_ACT_TOGGLE_REPO_GROUP    11u
#define CUI3D_CORE_ACT_OPEN_COMMAND_PALETTE 12u
#define CUI3D_CORE_ACT_SWITCH_SIDEBAR_TAB   13u
#define CUI3D_CORE_ACT_SELECT_FILE          14u
#define CUI3D_CORE_ACT_SPLIT_PANE_ACTION    15u
#define CUI3D_CORE_ACT_DISMISS_POPOVERS     16u

#define CUI3D_CORE_HIT_NONE                0u
#define CUI3D_CORE_HIT_SIDEBAR_TOGGLE      1u
#define CUI3D_CORE_HIT_SIDEBAR_RESIZE_SASH 2u
#define CUI3D_CORE_HIT_SIDEBAR_NAV         3u
#define CUI3D_CORE_HIT_SIDEBAR_TRIAGE      4u
#define CUI3D_CORE_HIT_SIDEBAR_REPO_TOGGLE 5u
#define CUI3D_CORE_HIT_SIDEBAR_SESSION_ROW 6u
#define CUI3D_CORE_HIT_SIDEBAR_THEME_CYCLE 7u
#define CUI3D_CORE_HIT_SIDEBAR_TAB         8u
#define CUI3D_CORE_HIT_COMPOSER_INPUT      9u
#define CUI3D_CORE_HIT_SEND_BUTTON         10u
#define CUI3D_CORE_HIT_ACTIVITY_GROUP      11u
#define CUI3D_CORE_HIT_CMD_PALETTE_ROW     12u
#define CUI3D_CORE_HIT_FILE_TREE_ROW       13u
#define CUI3D_CORE_HIT_DIFF_MODE_TOGGLE    14u
#define CUI3D_CORE_HIT_SPLIT_SASH          15u

// ---- Shared `@repr(C)` Value Types ----

typedef struct {
    float x;
    float y;
    float z;
    float w;
} cui3d_core_v4_t;

// 96 B (6 x V4, ABI-identical to Ui3dInstance)
typedef struct {
    cui3d_core_v4_t rect;
    cui3d_core_v4_t clip_rect;
    cui3d_core_v4_t fill_color;
    cui3d_core_v4_t accent_color;
    cui3d_core_v4_t params;
    cui3d_core_v4_t extra;
} cui3d_core_instance_t;

// 32 B (ABI-identical to InputAirlockRect)
typedef struct {
    float x_pt;
    float y_pt;
    float w_pt;
    float h_pt;
    float corner_radius_pt;
    float font_size_pt;
    uint32_t flags;
    uint32_t node_slot;
} cui3d_core_airlock_rect_t;

// 48 B (ABI-identical to A11yNodeRect)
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
} cui3d_core_a11y_node_t;

// 64 B (ABI-identical to GpuDrawSlabHeader)
typedef struct {
    uint32_t magic;
    uint32_t version;
    uint32_t instance_count;
    uint32_t glyph_count;
    uint32_t a11y_count;
    uint32_t has_input_airlock;
    uint32_t dirty_flags;
    uint32_t frame_seq;
    cui3d_core_airlock_rect_t input_airlock;
} cui3d_core_slab_header_t;

// 528 B (33 x V4, ABI-identical to Ui3dPalette)
typedef struct {
    cui3d_core_v4_t window;
    cui3d_core_v4_t composer_bg;
    cui3d_core_v4_t composer_edge;
    cui3d_core_v4_t menu_solid;
    cui3d_core_v4_t overlay;
    cui3d_core_v4_t card_bg;
    cui3d_core_v4_t well_sunken;
    cui3d_core_v4_t bubble_bg;
    cui3d_core_v4_t surface_base;
    cui3d_core_v4_t hover_wash;
    cui3d_core_v4_t selected_wash;
    cui3d_core_v4_t border;
    cui3d_core_v4_t border_subtle;
    cui3d_core_v4_t border_strong;
    cui3d_core_v4_t tree_line;
    cui3d_core_v4_t text_primary;
    cui3d_core_v4_t text_secondary;
    cui3d_core_v4_t text_tertiary;
    cui3d_core_v4_t text_disabled;
    cui3d_core_v4_t primary_bg;
    cui3d_core_v4_t primary_hover;
    cui3d_core_v4_t primary_ink;
    cui3d_core_v4_t accent;
    cui3d_core_v4_t accent_bright;
    cui3d_core_v4_t accent_wash;
    cui3d_core_v4_t violet;
    cui3d_core_v4_t success;
    cui3d_core_v4_t success_wash;
    cui3d_core_v4_t warning;
    cui3d_core_v4_t warning_wash;
    cui3d_core_v4_t danger;
    cui3d_core_v4_t danger_wash;
    cui3d_core_v4_t info;
} cui3d_palette_t;

// 64 B exact (ABI-identical to Ui3dTextRun)
typedef struct {
    float x_pt;
    float baseline_y_pt;
    uint32_t utf8_offset;
    uint32_t utf8_len;
    cui3d_core_v4_t clip_rect;
    cui3d_core_v4_t color;
    uint32_t style_id;
    uint32_t flags;
    uint32_t pad0;
    uint32_t pad1;
} cui3d_text_run_t;

// 48 B exact (ABI-identical to Ui3dHitRect)
typedef struct {
    cui3d_core_v4_t rect;
    uint64_t target_id_hash;
    uint32_t target_kind;
    int32_t target_index;
    uint32_t cursor_kind;
    uint32_t a11y_role;
    uint32_t label_offset;
    uint32_t label_len;
} cui3d_hit_rect_t;

// 32 B exact (ABI-identical to Ui3dFrameCursors)
typedef struct {
    uint32_t slab_count;
    uint32_t text_run_count;
    uint32_t hit_count;
    uint32_t a11y_count;
    uint32_t utf8_bytes_used;
    uint32_t has_airlock;
    uint32_t dirty_flags;
    uint32_t frame_seq;
} cui3d_frame_cursors_t;

// 32 B exact (ABI-identical to Ui3dInputEvent)
typedef struct {
    uint32_t event_kind;
    float x_pt;
    float y_pt;
    float delta_y_pt;
    float viewport_w_pt;
    float viewport_h_pt;
    uint32_t key_code;
    uint32_t modifiers;
} cui3d_input_event_t;

// 24 B exact (ABI-identical to Ui3dAction)
typedef struct {
    uint32_t action_kind;
    int32_t index_arg;
    uint32_t cursor_kind;
    uint32_t flags;
    uint64_t id_hash;
} cui3d_ui_action_t;

// Host text measurement callback (CoreText, FreeType2, Skia, DirectWrite).
typedef float (*cui3d_measure_text_fn)(void *ctx, const char *utf8, size_t len, uint32_t style_id);

// ---- C11 Bridge Entrypoints ----

const char *cui3d_bridge_core_schema_id(void);

cui3d_palette_t cui3d_bridge_palette(uint32_t theme_code);
cui3d_core_v4_t cui3d_bridge_with_alpha(cui3d_core_v4_t c, float alpha);
cui3d_core_v4_t cui3d_bridge_syntax_color(uint32_t kind, float alpha);
cui3d_core_v4_t cui3d_bridge_urgency_color(uint32_t urgency, float alpha);
float cui3d_bridge_rel_luminance(cui3d_core_v4_t rgb);
float cui3d_bridge_contrast_ratio(cui3d_core_v4_t fg, cui3d_core_v4_t bg);

float cui3d_bridge_control_nest(float outer_radius_pt, float inset_pt, float border_pt);
float cui3d_bridge_control_contain_radius(float outer_radius_pt, float inset_pt, float border_pt, float fallback_pt);
float cui3d_bridge_motion_sidebar_rate(float width_pt);
float cui3d_bridge_motion_exp_step(float cur, float target, float rate, float dt, uint32_t reduced_motion);

void cui3d_bridge_frame_begin(
    cui3d_frame_cursors_t *cur,
    cui3d_core_slab_header_t *hdr,
    uint32_t frame_seq,
    uint32_t dirty_flags
);

bool cui3d_bridge_emit_slab(
    cui3d_frame_cursors_t *cur,
    cui3d_core_slab_header_t *hdr,
    cui3d_core_instance_t *slabs,
    size_t slab_cap,
    cui3d_core_instance_t inst
);

bool cui3d_bridge_emit_text_run(
    cui3d_frame_cursors_t *cur,
    cui3d_text_run_t *runs,
    size_t run_cap,
    uint8_t *utf8_buf,
    size_t utf8_cap,
    float x_pt,
    float baseline_y_pt,
    cui3d_core_v4_t clip_rect,
    cui3d_core_v4_t color,
    uint32_t style_id,
    uint32_t flags,
    const char *text,
    size_t text_len
);

bool cui3d_bridge_emit_hit(
    cui3d_frame_cursors_t *cur,
    cui3d_hit_rect_t *hits,
    size_t hit_cap,
    cui3d_core_a11y_node_t *a11y,
    size_t a11y_cap,
    cui3d_core_slab_header_t *hdr,
    uint8_t *utf8_buf,
    size_t utf8_cap,
    cui3d_core_v4_t rect,
    uint32_t target_kind,
    int32_t target_index,
    uint64_t target_id_hash,
    uint32_t cursor_kind,
    uint32_t a11y_role,
    const char *label,
    size_t label_len
);

int32_t cui3d_bridge_hit_test_point(
    const cui3d_hit_rect_t *hits,
    size_t hit_cap,
    uint32_t hit_count,
    float px,
    float py,
    float pad_pt
);

uint64_t cui3d_bridge_fnv1a_64(const void *bytes, size_t len);

cui3d_core_v4_t cui3d_bridge_scroll_bubble_step(
    float inner_scroll,
    float inner_max,
    float outer_scroll,
    float outer_max,
    float delta_y
);

cui3d_ui_action_t cui3d_bridge_dispatch_hit_action(cui3d_hit_rect_t hit, uint32_t event_kind);

// UTF-8 codepoint-safe truncation to fit `max_width_pt` using host `measure_fn` (appends U+2026 `…`).
// Writes NUL-terminated output when `out_cap > 0` and returns byte length written (excluding NUL).
size_t cui3d_bridge_truncate_utf8(
    const char *utf8,
    size_t len,
    float max_width_pt,
    uint32_t style_id,
    cui3d_measure_text_fn measure_fn,
    void *measure_ctx,
    char *out_buf,
    size_t out_cap
);

#ifdef __cplusplus
}
#endif

#endif // COALESCE_UI3D_CORE_BRIDGE_H
