// Firm reason: 6 (C11 ABI bridge exposing Wave C8 + Wave C10 Coax Desktop Sidebar, Activity Tree, Composer Chrome & Onboarding to macOS Swift & Linux C++).
#ifndef COALESCE_UI3D_DESKTOP_BRIDGE_H
#define COALESCE_UI3D_DESKTOP_BRIDGE_H

#include "coalesce-ui3d-core-bridge.h"

#ifdef __cplusplus
extern "C" {
#endif

// ---- Sidebar, Activity Tree, Composer & Onboarding Constants ----
#define CUI3D_DESKTOP_SIDEBAR_DEFAULT_W_PT    256.0f
#define CUI3D_DESKTOP_SIDEBAR_MIN_W_PT        216.0f
#define CUI3D_DESKTOP_SIDEBAR_MAX_W_PT        360.0f
#define CUI3D_DESKTOP_SIDEBAR_OUTER_INSET_PT  8.0f
#define CUI3D_DESKTOP_SIDEBAR_AUTO_HIDE_VW_PT 560.0f

#define CUI3D_DESKTOP_TRIAGE_ALL    0u
#define CUI3D_DESKTOP_TRIAGE_ACTIVE 1u
#define CUI3D_DESKTOP_TRIAGE_REVIEW 2u

#define CUI3D_DESKTOP_STYLE_SANS_HERO   0u
#define CUI3D_DESKTOP_STYLE_SANS_TITLE  1u
#define CUI3D_DESKTOP_STYLE_SANS_BODY   2u
#define CUI3D_DESKTOP_STYLE_SANS_BOLD   3u
#define CUI3D_DESKTOP_STYLE_SANS_SMALL  4u
#define CUI3D_DESKTOP_STYLE_SANS_BUTTON 5u
#define CUI3D_DESKTOP_STYLE_MONO_CODE   6u
#define CUI3D_DESKTOP_STYLE_MONO_BOLD   7u
#define CUI3D_DESKTOP_STYLE_MONO_STAT   8u

#define CUI3D_DESKTOP_TREE_CONN_L_BEND   0u
#define CUI3D_DESKTOP_TREE_CONN_T_BRANCH 1u
#define CUI3D_DESKTOP_TREE_CONN_TRUNK    2u
#define CUI3D_DESKTOP_TREE_CONN_NONE     3u

#define CUI3D_DESKTOP_POPOVER_NONE    0u
#define CUI3D_DESKTOP_POPOVER_TBENCH  1u
#define CUI3D_DESKTOP_POPOVER_ADD     2u
#define CUI3D_DESKTOP_POPOVER_MODEL   3u
#define CUI3D_DESKTOP_POPOVER_CONTEXT 4u
#define CUI3D_DESKTOP_POPOVER_REPO    5u

#define CUI3D_DESKTOP_ONBOARDING_PENDING  0u
#define CUI3D_DESKTOP_ONBOARDING_LOADING  1u
#define CUI3D_DESKTOP_ONBOARDING_DONE     2u
#define CUI3D_DESKTOP_ONBOARDING_FALLBACK 3u

// ---- Shared `@repr(C)` Value Types ----

// 48 B exact (ABI-identical to Ui3dSidebarMetrics)
typedef struct {
    float panel_x;
    float panel_y;
    float panel_w;
    float panel_h;
    float inner_x;
    float inner_w;
    float vis_alpha;
    float outer_reserved_w;
    float list_top;
    float list_bottom;
    float footer_y;
    float footer_h;
} cui3d_sidebar_metrics_t;

// 16 B exact (ABI-identical to Ui3dCanvasColumn)
typedef struct {
    float canvas_left;
    float canvas_w;
    float col_x;
    float col_w;
} cui3d_canvas_col_t;

// 24 B exact (ABI-identical to Ui3dInnerScrollResult)
typedef struct {
    float inner_scroll;
    float outer_scroll;
    uint32_t inner_following_tail;
    uint32_t outer_following_tail;
    uint32_t consumed_by_inner;
    uint32_t pad0;
} cui3d_inner_scroll_result_t;

// 16 B exact (ABI-identical to Ui3dComposerStepResult)
typedef struct {
    float composer_h_pt;
    float target_h_pt;
    uint32_t wants_expanded;
    uint32_t pad0;
} cui3d_composer_step_result_t;

// 16 B exact (ABI-identical to Ui3dOnboardingPopResult)
typedef struct {
    float check_pop_anim;
    float check_pop_vel;
    float highlight_anim;
    float pad0;
} cui3d_onboarding_pop_result_t;

// ---- C11 Bridge Entrypoints ----

const char *cui3d_desktop_bridge_schema_id(void);

cui3d_palette_t cui3d_desktop_bridge_palette(uint32_t theme_code);
cui3d_core_v4_t cui3d_desktop_bridge_with_alpha(cui3d_core_v4_t c, float alpha);
cui3d_core_v4_t cui3d_desktop_bridge_syntax_color(uint32_t kind, float alpha);
cui3d_core_v4_t cui3d_desktop_bridge_urgency_color(uint32_t urgency, float alpha);
float cui3d_desktop_bridge_control_nest(float outer_radius_pt, float inset_pt, float border_pt);
float cui3d_desktop_bridge_motion_exp_step(float cur, float target, float rate, float dt, uint32_t reduced_motion);

// Sidebar state, geometry & zero-alloc emitters
uint32_t cui3d_desktop_bridge_sidebar_matches_triage(uint32_t triage_filter, uint32_t urgency);
float cui3d_desktop_bridge_sidebar_clamp_width(float raw_w_pt, float viewport_w_pt, uint32_t is_drag);
float cui3d_desktop_bridge_sidebar_resize_from_pointer(float pointer_x_pt, float viewport_w_pt);
float cui3d_desktop_bridge_sidebar_drawer_width(float viewport_w_pt);
float cui3d_desktop_bridge_sidebar_open_step(float open_anim, uint32_t is_open, float width_pt, float dt, uint32_t reduced_motion);
float cui3d_desktop_bridge_sidebar_repo_fold_step(float expand_anim, uint32_t is_collapsed, float dt, uint32_t reduced_motion);
float cui3d_desktop_bridge_sidebar_outer_width(float width_pt, float open_anim, float viewport_w_pt);
cui3d_canvas_col_t cui3d_desktop_bridge_sidebar_canvas_col(float width_pt, float open_anim, float viewport_w_pt, float max_col_w_pt);
cui3d_sidebar_metrics_t cui3d_desktop_bridge_sidebar_layout(float width_pt, float open_anim, float vw, float vh, float top_h, float fade_a);

float cui3d_desktop_bridge_sidebar_emit_chrome(
    cui3d_frame_cursors_t *cur,
    cui3d_core_slab_header_t *hdr,
    cui3d_core_instance_t *slabs,
    size_t slab_cap,
    cui3d_sidebar_metrics_t m,
    cui3d_palette_t pal,
    cui3d_core_v4_t full_clip
);

float cui3d_desktop_bridge_sidebar_emit_nav_row(
    cui3d_frame_cursors_t *cur,
    cui3d_core_slab_header_t *hdr,
    cui3d_core_instance_t *slabs,
    size_t slab_cap,
    cui3d_text_run_t *runs,
    size_t run_cap,
    cui3d_hit_rect_t *hits,
    size_t hit_cap,
    cui3d_core_a11y_node_t *a11y,
    size_t a11y_cap,
    uint8_t *utf8_buf,
    size_t utf8_cap,
    cui3d_sidebar_metrics_t m,
    cui3d_palette_t pal,
    float vw,
    float cur_y,
    int32_t nav_index,
    float icon_id,
    uint32_t active,
    uint32_t hovered,
    uint32_t is_dirty_badge,
    float badge_w_pt,
    const char *label,
    size_t label_len,
    const char *badge,
    size_t badge_len
);

float cui3d_desktop_bridge_sidebar_emit_triage_bar(
    cui3d_frame_cursors_t *cur,
    cui3d_core_slab_header_t *hdr,
    cui3d_core_instance_t *slabs,
    size_t slab_cap,
    cui3d_text_run_t *runs,
    size_t run_cap,
    cui3d_hit_rect_t *hits,
    size_t hit_cap,
    cui3d_core_a11y_node_t *a11y,
    size_t a11y_cap,
    uint8_t *utf8_buf,
    size_t utf8_cap,
    cui3d_sidebar_metrics_t m,
    cui3d_palette_t pal,
    float vw,
    float cur_y,
    uint32_t selected_filter,
    int32_t hovered_filter,
    const char *lbl0,
    size_t lbl0_len,
    float w0_pt,
    const char *lbl1,
    size_t lbl1_len,
    float w1_pt,
    const char *lbl2,
    size_t lbl2_len,
    float w2_pt
);

float cui3d_desktop_bridge_sidebar_emit_repo_header(
    cui3d_frame_cursors_t *cur,
    cui3d_core_slab_header_t *hdr,
    cui3d_core_instance_t *slabs,
    size_t slab_cap,
    cui3d_text_run_t *runs,
    size_t run_cap,
    cui3d_hit_rect_t *hits,
    size_t hit_cap,
    cui3d_core_a11y_node_t *a11y,
    size_t a11y_cap,
    uint8_t *utf8_buf,
    size_t utf8_cap,
    cui3d_sidebar_metrics_t m,
    cui3d_palette_t pal,
    float vw,
    float content_y,
    int32_t repo_index,
    uint64_t repo_id_hash,
    float expand_anim,
    uint32_t hovered,
    float branch_w_pt,
    const char *repo_title,
    size_t repo_title_len,
    const char *branch,
    size_t branch_len
);

float cui3d_desktop_bridge_sidebar_emit_session_row(
    cui3d_frame_cursors_t *cur,
    cui3d_core_slab_header_t *hdr,
    cui3d_core_instance_t *slabs,
    size_t slab_cap,
    cui3d_text_run_t *runs,
    size_t run_cap,
    cui3d_hit_rect_t *hits,
    size_t hit_cap,
    cui3d_core_a11y_node_t *a11y,
    size_t a11y_cap,
    uint8_t *utf8_buf,
    size_t utf8_cap,
    cui3d_sidebar_metrics_t m,
    cui3d_palette_t pal,
    cui3d_core_v4_t group_clip,
    float group_bottom,
    float ry,
    int32_t session_index,
    uint64_t session_id_hash,
    uint32_t urgency,
    uint32_t selected,
    uint32_t hovered,
    float expand_anim,
    float badge_w_pt,
    const char *title,
    size_t title_len,
    const char *subtitle,
    size_t subtitle_len,
    const char *badge,
    size_t badge_len
);

void cui3d_desktop_bridge_sidebar_emit_footer_and_sash(
    cui3d_frame_cursors_t *cur,
    cui3d_core_slab_header_t *hdr,
    cui3d_core_instance_t *slabs,
    size_t slab_cap,
    cui3d_text_run_t *runs,
    size_t run_cap,
    cui3d_hit_rect_t *hits,
    size_t hit_cap,
    cui3d_core_a11y_node_t *a11y,
    size_t a11y_cap,
    uint8_t *utf8_buf,
    size_t utf8_cap,
    cui3d_sidebar_metrics_t m,
    cui3d_palette_t pal,
    float vw,
    cui3d_core_v4_t full_clip,
    float scroll_y,
    float max_scroll_y,
    float total_content_h,
    uint32_t stack_state,
    uint32_t theme_hovered,
    uint32_t sash_active,
    float theme_w_pt,
    const char *stack_title,
    size_t stack_title_len,
    const char *perm_sub,
    size_t perm_sub_len,
    const char *theme_label,
    size_t theme_label_len
);

// Activity tree
float cui3d_desktop_bridge_activity_fold_step(float cur_anim, uint32_t is_open, float dt, uint32_t reduced_motion);
uint32_t cui3d_desktop_bridge_activity_connector_mode(uint32_t is_thinking, int32_t row_index, int32_t last_branch_row_idx);
cui3d_core_v4_t cui3d_desktop_bridge_activity_thought_viewport(uint32_t line_count, uint32_t is_running, float expand_anim);
float cui3d_desktop_bridge_activity_tool_row_height(uint32_t detail_line_count, uint32_t has_footer, float expand_anim);
float cui3d_desktop_bridge_activity_inner_tail_sync(float cur_scroll, float max_scroll, uint32_t is_following_tail, uint32_t reduced_motion);
cui3d_inner_scroll_result_t cui3d_desktop_bridge_activity_inner_scroll_step(
    float inner_scroll,
    float inner_max,
    uint32_t inner_was_following,
    float outer_scroll,
    float outer_max,
    uint32_t outer_was_following,
    float delta_y_pt
);

// Composer & onboarding
cui3d_composer_step_result_t cui3d_desktop_bridge_composer_height_step(
    float cur_h_pt,
    float col_w_pt,
    float draft_w_pt,
    uint32_t has_newline,
    uint32_t has_approval,
    uint32_t reduced_motion
);
float cui3d_desktop_bridge_compute_active_popover_top_y(
    float vh_pt,
    float drag_bar_h_pt,
    float composer_h_pt,
    uint32_t popover_kind,
    uint32_t tbench_task_count,
    uint32_t repo_has_dirty
);
float cui3d_desktop_bridge_composer_stream_clip_bottom(float stream_top_pt, float stream_bottom_pt, float popover_top_y_pt);
cui3d_core_airlock_rect_t cui3d_desktop_bridge_composer_airlock_rect(
    float col_x,
    float col_w,
    float pill_y,
    float pill_h,
    float approval_head_h,
    uint32_t wants_expanded,
    uint32_t focused,
    float editor_h
);
cui3d_onboarding_pop_result_t cui3d_desktop_bridge_onboarding_pop_step(
    float check_pop_anim,
    float check_pop_vel,
    float highlight_anim,
    uint32_t phase_status,
    float dt,
    uint32_t reduced_motion
);
float cui3d_desktop_bridge_onboarding_progress_fraction(uint32_t done_count, uint32_t loading_count, uint32_t total_phases);

#ifdef __cplusplus
}
#endif

#endif // COALESCE_UI3D_DESKTOP_BRIDGE_H
