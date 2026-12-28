// Firm reason: 6 (C11 ABI bridge exposing Wave C8 + Wave C10 Coax Desktop Sidebar, Activity Tree, Composer Chrome & Onboarding to macOS Swift & Linux C++).
#include <stddef.h>
#include <string.h>
#include "coalesce-ui3d-desktop-bridge.h"

#if defined(CUI3D_DESKTOP_GENERATED_HEADER)
#include CUI3D_DESKTOP_GENERATED_HEADER
#else
#include "coalesce_ui3d_desktop.h"
#endif

// ---- Compile-Time ABI Layout Locks ----

_Static_assert(sizeof(cui3d_sidebar_metrics_t) == 48, "cui3d_sidebar_metrics_t == 48 B");
_Static_assert(sizeof(coax_t_Ui3dSidebarMetrics) == 48, "coax_t_Ui3dSidebarMetrics == 48 B");
_Static_assert(offsetof(cui3d_sidebar_metrics_t, vis_alpha) == offsetof(coax_t_Ui3dSidebarMetrics, vis_alpha), "Ui3dSidebarMetrics.vis_alpha offset");
_Static_assert(offsetof(cui3d_sidebar_metrics_t, footer_h) == offsetof(coax_t_Ui3dSidebarMetrics, footer_h), "Ui3dSidebarMetrics.footer_h offset");

_Static_assert(sizeof(cui3d_canvas_col_t) == 16, "cui3d_canvas_col_t == 16 B");
_Static_assert(sizeof(coax_t_Ui3dCanvasColumn) == 16, "coax_t_Ui3dCanvasColumn == 16 B");
_Static_assert(offsetof(cui3d_canvas_col_t, col_w) == offsetof(coax_t_Ui3dCanvasColumn, col_w), "Ui3dCanvasColumn.col_w offset");

_Static_assert(sizeof(cui3d_inner_scroll_result_t) == 24, "cui3d_inner_scroll_result_t == 24 B");
_Static_assert(sizeof(coax_t_Ui3dInnerScrollResult) == 24, "coax_t_Ui3dInnerScrollResult == 24 B");
_Static_assert(offsetof(cui3d_inner_scroll_result_t, consumed_by_inner) == offsetof(coax_t_Ui3dInnerScrollResult, consumed_by_inner), "Ui3dInnerScrollResult.consumed_by_inner offset");

_Static_assert(sizeof(cui3d_composer_step_result_t) == 16, "cui3d_composer_step_result_t == 16 B");
_Static_assert(sizeof(coax_t_Ui3dComposerStepResult) == 16, "coax_t_Ui3dComposerStepResult == 16 B");
_Static_assert(offsetof(cui3d_composer_step_result_t, wants_expanded) == offsetof(coax_t_Ui3dComposerStepResult, wants_expanded), "Ui3dComposerStepResult.wants_expanded offset");

_Static_assert(sizeof(cui3d_onboarding_pop_result_t) == 16, "cui3d_onboarding_pop_result_t == 16 B");
_Static_assert(sizeof(coax_t_Ui3dOnboardingPopResult) == 16, "coax_t_Ui3dOnboardingPopResult == 16 B");
_Static_assert(offsetof(cui3d_onboarding_pop_result_t, highlight_anim) == offsetof(coax_t_Ui3dOnboardingPopResult, highlight_anim), "Ui3dOnboardingPopResult.highlight_anim offset");

_Static_assert(sizeof(cui3d_daytoday_budget_eval_t) == 16, "cui3d_daytoday_budget_eval_t == 16 B");
_Static_assert(sizeof(coax_t_Ui3dDayToDayBudgetEval) == 16, "coax_t_Ui3dDayToDayBudgetEval == 16 B");
_Static_assert(offsetof(cui3d_daytoday_budget_eval_t, auto_conserved) == offsetof(coax_t_Ui3dDayToDayBudgetEval, auto_conserved), "Ui3dDayToDayBudgetEval.auto_conserved offset");

_Static_assert(sizeof(cui3d_history_stack_t) == 264, "cui3d_history_stack_t == 264 B");
_Static_assert(sizeof(coax_t_Ui3dHistoryStack) == 264, "coax_t_Ui3dHistoryStack == 264 B");
_Static_assert(offsetof(cui3d_history_stack_t, count) == offsetof(coax_t_Ui3dHistoryStack, count), "Ui3dHistoryStack.count offset");
_Static_assert(offsetof(cui3d_history_stack_t, cursor) == offsetof(coax_t_Ui3dHistoryStack, cursor), "Ui3dHistoryStack.cursor offset");

static inline coax_t_V4 dsk_to_v4(cui3d_core_v4_t v) {
    return (coax_t_V4){v.x, v.y, v.z, v.w};
}

static inline cui3d_core_v4_t dsk_from_v4(coax_t_V4 v) {
    return (cui3d_core_v4_t){v.x, v.y, v.z, v.w};
}

static inline coax_t_Ui3dPalette dsk_to_pal(cui3d_palette_t p) {
    coax_t_Ui3dPalette out;
    memcpy(&out, &p, sizeof(out));
    return out;
}

static inline coax_t_Ui3dSidebarMetrics dsk_to_sb(cui3d_sidebar_metrics_t m) {
    coax_t_Ui3dSidebarMetrics out;
    memcpy(&out, &m, sizeof(out));
    return out;
}

static inline coax_rv_u8 dsk_rv_u8(const char *s, size_t len) {
    return (coax_rv_u8){(const uint8_t *)s, (s && len > 0) ? (int64_t)len : 0};
}

const char *cui3d_desktop_bridge_schema_id(void) {
    return cui3d_desktop_schema_id().data;
}

cui3d_palette_t cui3d_desktop_bridge_palette(uint32_t theme_code) {
    coax_t_Ui3dPalette p = cui3d_desktop_palette(theme_code);
    cui3d_palette_t out;
    memcpy(&out, &p, sizeof(out));
    return out;
}

cui3d_core_v4_t cui3d_desktop_bridge_with_alpha(cui3d_core_v4_t c, float alpha) {
    return dsk_from_v4(cui3d_desktop_with_alpha(dsk_to_v4(c), alpha));
}

cui3d_core_v4_t cui3d_desktop_bridge_syntax_color(uint32_t kind, float alpha) {
    return dsk_from_v4(cui3d_desktop_syntax_color(kind, alpha));
}

cui3d_core_v4_t cui3d_desktop_bridge_urgency_color(uint32_t urgency, float alpha) {
    return dsk_from_v4(cui3d_desktop_urgency_color(urgency, alpha));
}

float cui3d_desktop_bridge_control_nest(float outer_radius_pt, float inset_pt, float border_pt) {
    return cui3d_desktop_control_nest(outer_radius_pt, inset_pt, border_pt);
}

float cui3d_desktop_bridge_motion_exp_step(float cur, float target, float rate, float dt, uint32_t reduced_motion) {
    return cui3d_desktop_motion_exp_step(cur, target, rate, dt, reduced_motion);
}

uint32_t cui3d_desktop_bridge_sidebar_matches_triage(uint32_t triage_filter, uint32_t urgency) {
    return cui3d_desktop_sidebar_matches_triage(triage_filter, urgency);
}

float cui3d_desktop_bridge_sidebar_clamp_width(float raw_w_pt, float viewport_w_pt, uint32_t is_drag) {
    return cui3d_desktop_sidebar_clamp_width(raw_w_pt, viewport_w_pt, is_drag);
}

float cui3d_desktop_bridge_sidebar_resize_from_pointer(float pointer_x_pt, float viewport_w_pt) {
    return cui3d_desktop_sidebar_resize_from_pointer(pointer_x_pt, viewport_w_pt);
}

float cui3d_desktop_bridge_sidebar_drawer_width(float viewport_w_pt) {
    return cui3d_desktop_sidebar_drawer_width(viewport_w_pt);
}

float cui3d_desktop_bridge_sidebar_open_step(float open_anim, uint32_t is_open, float width_pt, float dt, uint32_t reduced_motion) {
    return cui3d_desktop_sidebar_open_step(open_anim, is_open, width_pt, dt, reduced_motion);
}

float cui3d_desktop_bridge_sidebar_repo_fold_step(float expand_anim, uint32_t is_collapsed, float dt, uint32_t reduced_motion) {
    return cui3d_desktop_sidebar_repo_fold_step(expand_anim, is_collapsed, dt, reduced_motion);
}

float cui3d_desktop_bridge_sidebar_outer_width(float width_pt, float open_anim, float viewport_w_pt) {
    return cui3d_desktop_sidebar_outer_width(width_pt, open_anim, viewport_w_pt);
}

cui3d_canvas_col_t cui3d_desktop_bridge_sidebar_canvas_col(float width_pt, float open_anim, float viewport_w_pt, float max_col_w_pt) {
    coax_t_Ui3dCanvasColumn c = cui3d_desktop_sidebar_canvas_col(width_pt, open_anim, viewport_w_pt, max_col_w_pt);
    cui3d_canvas_col_t out;
    memcpy(&out, &c, sizeof(out));
    return out;
}

cui3d_sidebar_metrics_t cui3d_desktop_bridge_sidebar_layout(float width_pt, float open_anim, float vw, float vh, float top_h, float fade_a) {
    coax_t_Ui3dSidebarMetrics m = cui3d_desktop_sidebar_layout(width_pt, open_anim, vw, vh, top_h, fade_a);
    cui3d_sidebar_metrics_t out;
    memcpy(&out, &m, sizeof(out));
    return out;
}

float cui3d_desktop_bridge_sidebar_emit_chrome(
    cui3d_frame_cursors_t *cur,
    cui3d_core_slab_header_t *hdr,
    cui3d_core_instance_t *slabs,
    size_t slab_cap,
    cui3d_sidebar_metrics_t m,
    cui3d_palette_t pal,
    cui3d_core_v4_t full_clip
) {
    if (!cur || !hdr || !slabs || slab_cap == 0) {
        return 0.0f;
    }
    coax_v_t_Ui3dFrameCursors cv = {(coax_t_Ui3dFrameCursors *)cur, 1};
    coax_v_t_GpuDrawSlabHeader hv = {(coax_t_GpuDrawSlabHeader *)hdr, 1};
    coax_v_t_Ui3dInstance sv = {(coax_t_Ui3dInstance *)slabs, (int64_t)slab_cap};
    return cui3d_desktop_sidebar_emit_chrome(cv, hv, sv, dsk_to_sb(m), dsk_to_pal(pal), dsk_to_v4(full_clip));
}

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
) {
    if (!cur || !hdr || !slabs || !runs || !hits || !a11y || !utf8_buf) {
        return cur_y;
    }
    coax_v_t_Ui3dFrameCursors cv = {(coax_t_Ui3dFrameCursors *)cur, 1};
    coax_v_t_GpuDrawSlabHeader hv = {(coax_t_GpuDrawSlabHeader *)hdr, 1};
    coax_v_t_Ui3dInstance sv = {(coax_t_Ui3dInstance *)slabs, (int64_t)slab_cap};
    coax_v_t_Ui3dTextRun rv = {(coax_t_Ui3dTextRun *)runs, (int64_t)run_cap};
    coax_v_t_Ui3dHitRect htv = {(coax_t_Ui3dHitRect *)hits, (int64_t)hit_cap};
    coax_v_t_A11yNodeRect av = {(coax_t_A11yNodeRect *)a11y, (int64_t)a11y_cap};
    coax_v_u8 uv = {utf8_buf, (int64_t)utf8_cap};
    return cui3d_desktop_sidebar_emit_nav_row(
        cv, hv, sv, rv, htv, av, uv,
        dsk_to_sb(m), dsk_to_pal(pal), vw, cur_y, nav_index, icon_id,
        active, hovered, is_dirty_badge, badge_w_pt,
        dsk_rv_u8(label, label_len), dsk_rv_u8(badge, badge_len)
    );
}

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
) {
    if (!cur || !hdr || !slabs || !runs || !hits || !a11y || !utf8_buf) {
        return cur_y;
    }
    coax_v_t_Ui3dFrameCursors cv = {(coax_t_Ui3dFrameCursors *)cur, 1};
    coax_v_t_GpuDrawSlabHeader hv = {(coax_t_GpuDrawSlabHeader *)hdr, 1};
    coax_v_t_Ui3dInstance sv = {(coax_t_Ui3dInstance *)slabs, (int64_t)slab_cap};
    coax_v_t_Ui3dTextRun rv = {(coax_t_Ui3dTextRun *)runs, (int64_t)run_cap};
    coax_v_t_Ui3dHitRect htv = {(coax_t_Ui3dHitRect *)hits, (int64_t)hit_cap};
    coax_v_t_A11yNodeRect av = {(coax_t_A11yNodeRect *)a11y, (int64_t)a11y_cap};
    coax_v_u8 uv = {utf8_buf, (int64_t)utf8_cap};
    return cui3d_desktop_sidebar_emit_triage_bar(
        cv, hv, sv, rv, htv, av, uv,
        dsk_to_sb(m), dsk_to_pal(pal), vw, cur_y, selected_filter, hovered_filter,
        dsk_rv_u8(lbl0, lbl0_len), w0_pt,
        dsk_rv_u8(lbl1, lbl1_len), w1_pt,
        dsk_rv_u8(lbl2, lbl2_len), w2_pt
    );
}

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
) {
    if (!cur || !hdr || !slabs || !runs || !hits || !a11y || !utf8_buf) {
        return content_y;
    }
    coax_v_t_Ui3dFrameCursors cv = {(coax_t_Ui3dFrameCursors *)cur, 1};
    coax_v_t_GpuDrawSlabHeader hv = {(coax_t_GpuDrawSlabHeader *)hdr, 1};
    coax_v_t_Ui3dInstance sv = {(coax_t_Ui3dInstance *)slabs, (int64_t)slab_cap};
    coax_v_t_Ui3dTextRun rv = {(coax_t_Ui3dTextRun *)runs, (int64_t)run_cap};
    coax_v_t_Ui3dHitRect htv = {(coax_t_Ui3dHitRect *)hits, (int64_t)hit_cap};
    coax_v_t_A11yNodeRect av = {(coax_t_A11yNodeRect *)a11y, (int64_t)a11y_cap};
    coax_v_u8 uv = {utf8_buf, (int64_t)utf8_cap};
    return cui3d_desktop_sidebar_emit_repo_header(
        cv, hv, sv, rv, htv, av, uv,
        dsk_to_sb(m), dsk_to_pal(pal), vw, content_y, repo_index, repo_id_hash,
        expand_anim, hovered, branch_w_pt,
        dsk_rv_u8(repo_title, repo_title_len), dsk_rv_u8(branch, branch_len)
    );
}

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
) {
    if (!cur || !hdr || !slabs || !runs || !hits || !a11y || !utf8_buf) {
        return ry;
    }
    coax_v_t_Ui3dFrameCursors cv = {(coax_t_Ui3dFrameCursors *)cur, 1};
    coax_v_t_GpuDrawSlabHeader hv = {(coax_t_GpuDrawSlabHeader *)hdr, 1};
    coax_v_t_Ui3dInstance sv = {(coax_t_Ui3dInstance *)slabs, (int64_t)slab_cap};
    coax_v_t_Ui3dTextRun rv = {(coax_t_Ui3dTextRun *)runs, (int64_t)run_cap};
    coax_v_t_Ui3dHitRect htv = {(coax_t_Ui3dHitRect *)hits, (int64_t)hit_cap};
    coax_v_t_A11yNodeRect av = {(coax_t_A11yNodeRect *)a11y, (int64_t)a11y_cap};
    coax_v_u8 uv = {utf8_buf, (int64_t)utf8_cap};
    return cui3d_desktop_sidebar_emit_session_row(
        cv, hv, sv, rv, htv, av, uv,
        dsk_to_sb(m), dsk_to_pal(pal), dsk_to_v4(group_clip), group_bottom, ry,
        session_index, session_id_hash, urgency, selected, hovered, expand_anim, badge_w_pt,
        dsk_rv_u8(title, title_len), dsk_rv_u8(subtitle, subtitle_len), dsk_rv_u8(badge, badge_len)
    );
}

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
) {
    if (!cur || !hdr || !slabs || !runs || !hits || !a11y || !utf8_buf) {
        return;
    }
    coax_v_t_Ui3dFrameCursors cv = {(coax_t_Ui3dFrameCursors *)cur, 1};
    coax_v_t_GpuDrawSlabHeader hv = {(coax_t_GpuDrawSlabHeader *)hdr, 1};
    coax_v_t_Ui3dInstance sv = {(coax_t_Ui3dInstance *)slabs, (int64_t)slab_cap};
    coax_v_t_Ui3dTextRun rv = {(coax_t_Ui3dTextRun *)runs, (int64_t)run_cap};
    coax_v_t_Ui3dHitRect htv = {(coax_t_Ui3dHitRect *)hits, (int64_t)hit_cap};
    coax_v_t_A11yNodeRect av = {(coax_t_A11yNodeRect *)a11y, (int64_t)a11y_cap};
    coax_v_u8 uv = {utf8_buf, (int64_t)utf8_cap};
    cui3d_desktop_sidebar_emit_footer_and_sash(
        cv, hv, sv, rv, htv, av, uv,
        dsk_to_sb(m), dsk_to_pal(pal), vw, dsk_to_v4(full_clip),
        scroll_y, max_scroll_y, total_content_h,
        stack_state, theme_hovered, sash_active, theme_w_pt,
        dsk_rv_u8(stack_title, stack_title_len),
        dsk_rv_u8(perm_sub, perm_sub_len),
        dsk_rv_u8(theme_label, theme_label_len)
    );
}

float cui3d_desktop_bridge_activity_fold_step(float cur_anim, uint32_t is_open, float dt, uint32_t reduced_motion) {
    return cui3d_desktop_activity_fold_step(cur_anim, is_open, dt, reduced_motion);
}

uint32_t cui3d_desktop_bridge_activity_connector_mode(uint32_t is_thinking, int32_t row_index, int32_t last_branch_row_idx) {
    return cui3d_desktop_activity_connector_mode(is_thinking, row_index, last_branch_row_idx);
}

cui3d_core_v4_t cui3d_desktop_bridge_activity_thought_viewport(uint32_t line_count, uint32_t is_running, float expand_anim) {
    return dsk_from_v4(cui3d_desktop_activity_thought_viewport(line_count, is_running, expand_anim));
}

float cui3d_desktop_bridge_activity_tool_row_height(uint32_t detail_line_count, uint32_t has_footer, float expand_anim) {
    return cui3d_desktop_activity_tool_row_height(detail_line_count, has_footer, expand_anim);
}

float cui3d_desktop_bridge_activity_inner_tail_sync(float cur_scroll, float max_scroll, uint32_t is_following_tail, uint32_t reduced_motion) {
    return cui3d_desktop_activity_inner_tail_sync(cur_scroll, max_scroll, is_following_tail, reduced_motion);
}

cui3d_inner_scroll_result_t cui3d_desktop_bridge_activity_inner_scroll_step(
    float inner_scroll,
    float inner_max,
    uint32_t inner_was_following,
    float outer_scroll,
    float outer_max,
    uint32_t outer_was_following,
    float delta_y_pt
) {
    coax_t_Ui3dInnerScrollResult r = cui3d_desktop_activity_inner_scroll_step(
        inner_scroll, inner_max, inner_was_following, outer_scroll, outer_max, outer_was_following, delta_y_pt
    );
    cui3d_inner_scroll_result_t out;
    memcpy(&out, &r, sizeof(out));
    return out;
}

cui3d_composer_step_result_t cui3d_desktop_bridge_composer_height_step(
    float cur_h_pt,
    float col_w_pt,
    float draft_w_pt,
    uint32_t has_newline,
    uint32_t has_approval,
    uint32_t reduced_motion
) {
    coax_t_Ui3dComposerStepResult r = cui3d_desktop_composer_height_step(
        cur_h_pt, col_w_pt, draft_w_pt, has_newline, has_approval, reduced_motion
    );
    cui3d_composer_step_result_t out;
    memcpy(&out, &r, sizeof(out));
    return out;
}

float cui3d_desktop_bridge_compute_active_popover_top_y(
    float vh_pt,
    float drag_bar_h_pt,
    float composer_h_pt,
    uint32_t popover_kind,
    uint32_t tbench_task_count,
    uint32_t repo_has_dirty
) {
    return cui3d_desktop_compute_active_popover_top_y(
        vh_pt, drag_bar_h_pt, composer_h_pt, popover_kind, tbench_task_count, repo_has_dirty
    );
}

float cui3d_desktop_bridge_composer_stream_clip_bottom(float stream_top_pt, float stream_bottom_pt, float popover_top_y_pt) {
    return cui3d_desktop_composer_stream_clip_bottom(stream_top_pt, stream_bottom_pt, popover_top_y_pt);
}

cui3d_core_airlock_rect_t cui3d_desktop_bridge_composer_airlock_rect(
    float col_x,
    float col_w,
    float pill_y,
    float pill_h,
    float approval_head_h,
    uint32_t wants_expanded,
    uint32_t focused,
    float editor_h
) {
    coax_t_InputAirlockRect r = cui3d_desktop_composer_airlock_rect(
        col_x, col_w, pill_y, pill_h, approval_head_h, wants_expanded, focused, editor_h
    );
    cui3d_core_airlock_rect_t out;
    memcpy(&out, &r, sizeof(out));
    return out;
}

cui3d_onboarding_pop_result_t cui3d_desktop_bridge_onboarding_pop_step(
    float check_pop_anim,
    float check_pop_vel,
    float highlight_anim,
    uint32_t phase_status,
    float dt,
    uint32_t reduced_motion
) {
    coax_t_Ui3dOnboardingPopResult r = cui3d_desktop_onboarding_pop_step(
        check_pop_anim, check_pop_vel, highlight_anim, phase_status, dt, reduced_motion
    );
    cui3d_onboarding_pop_result_t out;
    memcpy(&out, &r, sizeof(out));
    return out;
}

float cui3d_desktop_bridge_onboarding_progress_fraction(uint32_t done_count, uint32_t loading_count, uint32_t total_phases) {
    return cui3d_desktop_onboarding_progress_fraction(done_count, loading_count, total_phases);
}

uint32_t cui3d_desktop_bridge_daytoday_cycle_profile(uint32_t profile) {
    return cui3d_desktop_daytoday_cycle_profile(profile);
}

cui3d_daytoday_budget_eval_t cui3d_desktop_bridge_daytoday_eval_budget(
    uint64_t spent_usd_micros,
    uint64_t cap_usd_micros,
    uint32_t requested_profile
) {
    coax_t_Ui3dDayToDayBudgetEval r = cui3d_desktop_daytoday_eval_budget(
        spent_usd_micros, cap_usd_micros, requested_profile
    );
    cui3d_daytoday_budget_eval_t out;
    memcpy(&out, &r, sizeof(out));
    return out;
}

// ---- Wave C12 (#15118): Pure-GPU Left Sidebar Ergonomics Bridge ----

cui3d_core_v4_t cui3d_desktop_bridge_ergo_window_dim_color(cui3d_core_v4_t c, uint32_t window_active) {
    return dsk_from_v4(cui3d_desktop_ergo_window_dim_color(dsk_to_v4(c), window_active));
}

uint32_t cui3d_desktop_bridge_ergo_static_pause_eligible(
    uint32_t springs_moving,
    uint32_t turn_running,
    uint32_t working_spinner_visible,
    uint32_t demo_active,
    uint32_t voice_live
) {
    return cui3d_desktop_ergo_static_pause_eligible(
        springs_moving, turn_running, working_spinner_visible, demo_active, voice_live
    );
}

uint32_t cui3d_desktop_bridge_ergo_cycle_open_mode(uint32_t mode) {
    return cui3d_desktop_ergo_cycle_open_mode(mode);
}

uint32_t cui3d_desktop_bridge_ergo_peek_step(
    uint32_t open_mode,
    float ptr_x,
    float ptr_y,
    float top_h,
    float panel_w,
    uint32_t was_peeking
) {
    return cui3d_desktop_ergo_peek_step(open_mode, ptr_x, ptr_y, top_h, panel_w, was_peeking);
}

float cui3d_desktop_bridge_ergo_reserved_width(float vw, uint32_t open_mode, float expanded_w, float open_anim) {
    return cui3d_desktop_ergo_reserved_width(vw, open_mode, expanded_w, open_anim);
}

cui3d_canvas_col_t cui3d_desktop_bridge_ergo_canvas_col(
    float vw,
    uint32_t open_mode,
    float expanded_w,
    float open_anim,
    float max_col_w_pt
) {
    coax_t_Ui3dCanvasColumn c = cui3d_desktop_ergo_canvas_col(vw, open_mode, expanded_w, open_anim, max_col_w_pt);
    cui3d_canvas_col_t out;
    memcpy(&out, &c, sizeof(out));
    return out;
}

cui3d_core_v4_t cui3d_desktop_bridge_ergo_narrow_drawer_rect(float vw, float vh, float top_h, float open_anim) {
    return dsk_from_v4(cui3d_desktop_ergo_narrow_drawer_rect(vw, vh, top_h, open_anim));
}

cui3d_core_v4_t cui3d_desktop_bridge_ergo_emit_rail(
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
    cui3d_palette_t pal,
    float vw,
    float vh,
    float top_h,
    float fade_a,
    int32_t active_idx,
    int32_t hovered_idx,
    uint32_t stack_state,
    uint32_t window_active
) {
    if (!cur || !hdr || !slabs || !runs || !hits || !a11y || !utf8_buf) {
        return (cui3d_core_v4_t){0.0f, 0.0f, 0.0f, 0.0f};
    }
    coax_v_t_Ui3dFrameCursors cv = {(coax_t_Ui3dFrameCursors *)cur, 1};
    coax_v_t_GpuDrawSlabHeader hv = {(coax_t_GpuDrawSlabHeader *)hdr, 1};
    coax_v_t_Ui3dInstance sv = {(coax_t_Ui3dInstance *)slabs, (int64_t)slab_cap};
    coax_v_t_Ui3dTextRun rv = {(coax_t_Ui3dTextRun *)runs, (int64_t)run_cap};
    coax_v_t_Ui3dHitRect htv = {(coax_t_Ui3dHitRect *)hits, (int64_t)hit_cap};
    coax_v_t_A11yNodeRect av = {(coax_t_A11yNodeRect *)a11y, (int64_t)a11y_cap};
    coax_v_u8 uv = {utf8_buf, (int64_t)utf8_cap};
    return dsk_from_v4(cui3d_desktop_ergo_emit_rail(
        cv, hv, sv, rv, htv, av, uv,
        dsk_to_pal(pal), vw, vh, top_h, fade_a, active_idx, hovered_idx, stack_state, window_active
    ));
}

void cui3d_desktop_bridge_ergo_history_init(cui3d_history_stack_t *stack) {
    if (!stack) return;
    coax_v_t_Ui3dHistoryStack sv = {(coax_t_Ui3dHistoryStack *)stack, 1};
    cui3d_desktop_ergo_history_init(sv);
}

uint32_t cui3d_desktop_bridge_ergo_history_can_back(const cui3d_history_stack_t *stack) {
    if (!stack) return 0u;
    coax_rv_t_Ui3dHistoryStack sv = {(const coax_t_Ui3dHistoryStack *)stack, 1};
    return cui3d_desktop_ergo_history_can_back(sv);
}

uint32_t cui3d_desktop_bridge_ergo_history_can_forward(const cui3d_history_stack_t *stack) {
    if (!stack) return 0u;
    coax_rv_t_Ui3dHistoryStack sv = {(const coax_t_Ui3dHistoryStack *)stack, 1};
    return cui3d_desktop_ergo_history_can_forward(sv);
}

uint32_t cui3d_desktop_bridge_ergo_history_push(cui3d_history_stack_t *stack, uint64_t session_hash) {
    if (!stack) return 0u;
    coax_v_t_Ui3dHistoryStack sv = {(coax_t_Ui3dHistoryStack *)stack, 1};
    return cui3d_desktop_ergo_history_push(sv, session_hash);
}

uint64_t cui3d_desktop_bridge_ergo_history_back(cui3d_history_stack_t *stack) {
    if (!stack) return 0u;
    coax_v_t_Ui3dHistoryStack sv = {(coax_t_Ui3dHistoryStack *)stack, 1};
    return cui3d_desktop_ergo_history_back(sv);
}

uint64_t cui3d_desktop_bridge_ergo_history_forward(cui3d_history_stack_t *stack) {
    if (!stack) return 0u;
    coax_v_t_Ui3dHistoryStack sv = {(coax_t_Ui3dHistoryStack *)stack, 1};
    return cui3d_desktop_ergo_history_forward(sv);
}

float cui3d_desktop_bridge_ergo_emit_history_arrows(
    cui3d_frame_cursors_t *cur,
    cui3d_core_slab_header_t *hdr,
    cui3d_core_instance_t *slabs,
    size_t slab_cap,
    cui3d_hit_rect_t *hits,
    size_t hit_cap,
    cui3d_core_a11y_node_t *a11y,
    size_t a11y_cap,
    uint8_t *utf8_buf,
    size_t utf8_cap,
    cui3d_palette_t pal,
    cui3d_core_v4_t full_clip,
    float start_x,
    float top_y,
    float fade_a,
    uint32_t can_back,
    uint32_t can_fwd,
    uint32_t hov_back,
    uint32_t hov_fwd,
    uint32_t window_active
) {
    if (!cur || !hdr || !slabs || !hits || !a11y || !utf8_buf) {
        return start_x;
    }
    coax_v_t_Ui3dFrameCursors cv = {(coax_t_Ui3dFrameCursors *)cur, 1};
    coax_v_t_GpuDrawSlabHeader hv = {(coax_t_GpuDrawSlabHeader *)hdr, 1};
    coax_v_t_Ui3dInstance sv = {(coax_t_Ui3dInstance *)slabs, (int64_t)slab_cap};
    coax_v_t_Ui3dHitRect htv = {(coax_t_Ui3dHitRect *)hits, (int64_t)hit_cap};
    coax_v_t_A11yNodeRect av = {(coax_t_A11yNodeRect *)a11y, (int64_t)a11y_cap};
    coax_v_u8 uv = {utf8_buf, (int64_t)utf8_cap};
    return cui3d_desktop_ergo_emit_history_arrows(
        cv, hv, sv, htv, av, uv,
        dsk_to_pal(pal), dsk_to_v4(full_clip), start_x, top_y, fade_a,
        can_back, can_fwd, hov_back, hov_fwd, window_active
    );
}

float cui3d_desktop_bridge_ergo_emit_mode_switcher(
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
    cui3d_palette_t pal,
    cui3d_core_v4_t full_clip,
    float start_x,
    float top_y,
    float fade_a,
    uint32_t active_mode,
    int32_t hovered_mode,
    float w0_pt,
    float w1_pt,
    float w2_pt,
    uint32_t window_active
) {
    if (!cur || !hdr || !slabs || !runs || !hits || !a11y || !utf8_buf) {
        return start_x;
    }
    coax_v_t_Ui3dFrameCursors cv = {(coax_t_Ui3dFrameCursors *)cur, 1};
    coax_v_t_GpuDrawSlabHeader hv = {(coax_t_GpuDrawSlabHeader *)hdr, 1};
    coax_v_t_Ui3dInstance sv = {(coax_t_Ui3dInstance *)slabs, (int64_t)slab_cap};
    coax_v_t_Ui3dTextRun rv = {(coax_t_Ui3dTextRun *)runs, (int64_t)run_cap};
    coax_v_t_Ui3dHitRect htv = {(coax_t_Ui3dHitRect *)hits, (int64_t)hit_cap};
    coax_v_t_A11yNodeRect av = {(coax_t_A11yNodeRect *)a11y, (int64_t)a11y_cap};
    coax_v_u8 uv = {utf8_buf, (int64_t)utf8_cap};
    return cui3d_desktop_ergo_emit_mode_switcher(
        cv, hv, sv, rv, htv, av, uv,
        dsk_to_pal(pal), dsk_to_v4(full_clip), start_x, top_y, fade_a,
        active_mode, hovered_mode, w0_pt, w1_pt, w2_pt, window_active
    );
}

uint32_t cui3d_desktop_bridge_ergo_triage6_matches(uint32_t filter, uint32_t urgency, uint32_t is_archived) {
    return cui3d_desktop_ergo_triage6_matches(filter, urgency, is_archived);
}

float cui3d_desktop_bridge_ergo_emit_triage6_bar(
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
    const char *packed_labels,
    size_t packed_len,
    const uint32_t *offsets,
    const uint32_t *lens,
    const float *widths,
    uint32_t window_active
) {
    if (!cur || !hdr || !slabs || !runs || !hits || !a11y || !utf8_buf || !offsets || !lens || !widths) {
        return cur_y;
    }
    coax_v_t_Ui3dFrameCursors cv = {(coax_t_Ui3dFrameCursors *)cur, 1};
    coax_v_t_GpuDrawSlabHeader hv = {(coax_t_GpuDrawSlabHeader *)hdr, 1};
    coax_v_t_Ui3dInstance sv = {(coax_t_Ui3dInstance *)slabs, (int64_t)slab_cap};
    coax_v_t_Ui3dTextRun rv = {(coax_t_Ui3dTextRun *)runs, (int64_t)run_cap};
    coax_v_t_Ui3dHitRect htv = {(coax_t_Ui3dHitRect *)hits, (int64_t)hit_cap};
    coax_v_t_A11yNodeRect av = {(coax_t_A11yNodeRect *)a11y, (int64_t)a11y_cap};
    coax_v_u8 uv = {utf8_buf, (int64_t)utf8_cap};
    coax_rv_u32 ov = {offsets, 6};
    coax_rv_u32 lv = {lens, 6};
    coax_rv_f32 wv = {widths, 6};
    return cui3d_desktop_ergo_emit_triage6_bar(
        cv, hv, sv, rv, htv, av, uv,
        dsk_to_sb(m), dsk_to_pal(pal), vw, cur_y, selected_filter, hovered_filter,
        dsk_rv_u8(packed_labels, packed_len), ov, lv, wv, window_active
    );
}

cui3d_core_v4_t cui3d_desktop_bridge_ergo_overflow_menu_rect(float anchor_x, float anchor_y, float vw, float vh) {
    return dsk_from_v4(cui3d_desktop_ergo_overflow_menu_rect(anchor_x, anchor_y, vw, vh));
}

cui3d_core_v4_t cui3d_desktop_bridge_ergo_emit_overflow_menu(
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
    cui3d_palette_t pal,
    float anchor_x,
    float anchor_y,
    float vw,
    float vh,
    uint64_t session_id_hash,
    uint32_t is_pinned,
    uint32_t is_archived,
    int32_t hovered_action,
    uint32_t window_active
) {
    if (!cur || !hdr || !slabs || !runs || !hits || !a11y || !utf8_buf) {
        return (cui3d_core_v4_t){0.0f, 0.0f, 0.0f, 0.0f};
    }
    coax_v_t_Ui3dFrameCursors cv = {(coax_t_Ui3dFrameCursors *)cur, 1};
    coax_v_t_GpuDrawSlabHeader hv = {(coax_t_GpuDrawSlabHeader *)hdr, 1};
    coax_v_t_Ui3dInstance sv = {(coax_t_Ui3dInstance *)slabs, (int64_t)slab_cap};
    coax_v_t_Ui3dTextRun rv = {(coax_t_Ui3dTextRun *)runs, (int64_t)run_cap};
    coax_v_t_Ui3dHitRect htv = {(coax_t_Ui3dHitRect *)hits, (int64_t)hit_cap};
    coax_v_t_A11yNodeRect av = {(coax_t_A11yNodeRect *)a11y, (int64_t)a11y_cap};
    coax_v_u8 uv = {utf8_buf, (int64_t)utf8_cap};
    return dsk_from_v4(cui3d_desktop_ergo_emit_overflow_menu(
        cv, hv, sv, rv, htv, av, uv,
        dsk_to_pal(pal), anchor_x, anchor_y, vw, vh, session_id_hash,
        is_pinned, is_archived, hovered_action, window_active
    ));
}

cui3d_core_airlock_rect_t cui3d_desktop_bridge_ergo_inline_rename_airlock(float row_x, float row_y, float row_w, float row_h) {
    coax_t_InputAirlockRect r = cui3d_desktop_ergo_inline_rename_airlock(row_x, row_y, row_w, row_h);
    cui3d_core_airlock_rect_t out;
    memcpy(&out, &r, sizeof(out));
    return out;
}

cui3d_core_v4_t cui3d_desktop_bridge_ergo_settings_layout(float canvas_left, float top_h, float vw, float vh) {
    return dsk_from_v4(cui3d_desktop_ergo_settings_layout(canvas_left, top_h, vw, vh));
}

cui3d_core_v4_t cui3d_desktop_bridge_ergo_emit_settings_subnav(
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
    cui3d_palette_t pal,
    float canvas_left,
    float top_h,
    float vw,
    float vh,
    float fade_a,
    uint32_t active_section,
    int32_t hovered_section,
    const char *search_query,
    size_t search_query_len,
    uint32_t window_active
) {
    if (!cur || !hdr || !slabs || !runs || !hits || !a11y || !utf8_buf) {
        return (cui3d_core_v4_t){0.0f, 0.0f, 0.0f, 0.0f};
    }
    coax_v_t_Ui3dFrameCursors cv = {(coax_t_Ui3dFrameCursors *)cur, 1};
    coax_v_t_GpuDrawSlabHeader hv = {(coax_t_GpuDrawSlabHeader *)hdr, 1};
    coax_v_t_Ui3dInstance sv = {(coax_t_Ui3dInstance *)slabs, (int64_t)slab_cap};
    coax_v_t_Ui3dTextRun rv = {(coax_t_Ui3dTextRun *)runs, (int64_t)run_cap};
    coax_v_t_Ui3dHitRect htv = {(coax_t_Ui3dHitRect *)hits, (int64_t)hit_cap};
    coax_v_t_A11yNodeRect av = {(coax_t_A11yNodeRect *)a11y, (int64_t)a11y_cap};
    coax_v_u8 uv = {utf8_buf, (int64_t)utf8_cap};
    return dsk_from_v4(cui3d_desktop_ergo_emit_settings_subnav(
        cv, hv, sv, rv, htv, av, uv,
        dsk_to_pal(pal), canvas_left, top_h, vw, vh, fade_a,
        active_section, hovered_section, dsk_rv_u8(search_query, search_query_len), window_active
    ));
}

void cui3d_desktop_bridge_ergo_emit_overlay_chrome(
    cui3d_frame_cursors_t *cur,
    cui3d_core_slab_header_t *hdr,
    cui3d_core_instance_t *slabs,
    size_t slab_cap,
    cui3d_palette_t pal,
    cui3d_core_v4_t panel_rect,
    cui3d_core_v4_t full_clip,
    float top_h,
    float vis_alpha,
    uint32_t is_scrim,
    uint32_t window_active
) {
    if (!cur || !hdr || !slabs || slab_cap == 0) return;
    coax_v_t_Ui3dFrameCursors cv = {(coax_t_Ui3dFrameCursors *)cur, 1};
    coax_v_t_GpuDrawSlabHeader hv = {(coax_t_GpuDrawSlabHeader *)hdr, 1};
    coax_v_t_Ui3dInstance sv = {(coax_t_Ui3dInstance *)slabs, (int64_t)slab_cap};
    cui3d_desktop_ergo_emit_overlay_chrome(
        cv, hv, sv, dsk_to_pal(pal), dsk_to_v4(panel_rect), dsk_to_v4(full_clip),
        top_h, vis_alpha, is_scrim, window_active
    );
}

float cui3d_desktop_bridge_ergo_emit_pinned_header(
    cui3d_frame_cursors_t *cur,
    cui3d_core_slab_header_t *hdr,
    cui3d_core_instance_t *slabs,
    size_t slab_cap,
    cui3d_text_run_t *runs,
    size_t run_cap,
    uint8_t *utf8_buf,
    size_t utf8_cap,
    cui3d_sidebar_metrics_t m,
    cui3d_palette_t pal,
    float vw,
    float pin_y,
    uint32_t window_active
) {
    if (!cur || !hdr || !slabs || !runs || !utf8_buf) return pin_y;
    coax_v_t_Ui3dFrameCursors cv = {(coax_t_Ui3dFrameCursors *)cur, 1};
    coax_v_t_GpuDrawSlabHeader hv = {(coax_t_GpuDrawSlabHeader *)hdr, 1};
    coax_v_t_Ui3dInstance sv = {(coax_t_Ui3dInstance *)slabs, (int64_t)slab_cap};
    coax_v_t_Ui3dTextRun rv = {(coax_t_Ui3dTextRun *)runs, (int64_t)run_cap};
    coax_v_u8 uv = {utf8_buf, (int64_t)utf8_cap};
    return cui3d_desktop_ergo_emit_pinned_header(
        cv, hv, sv, rv, uv, dsk_to_sb(m), dsk_to_pal(pal), vw, pin_y, window_active
    );
}

void cui3d_desktop_bridge_ergo_emit_row_decor(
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
    cui3d_palette_t pal,
    cui3d_core_v4_t row_rect,
    cui3d_core_v4_t row_clip,
    float vis_alpha,
    uint64_t session_id_hash,
    uint32_t unread,
    uint32_t show_overflow_btn,
    uint32_t overflow_btn_active,
    uint32_t is_renaming,
    const char *rename_draft,
    size_t rename_draft_len,
    float rename_draft_w_pt,
    uint32_t window_active
) {
    if (!cur || !hdr || !slabs || !runs || !hits || !a11y || !utf8_buf) return;
    coax_v_t_Ui3dFrameCursors cv = {(coax_t_Ui3dFrameCursors *)cur, 1};
    coax_v_t_GpuDrawSlabHeader hv = {(coax_t_GpuDrawSlabHeader *)hdr, 1};
    coax_v_t_Ui3dInstance sv = {(coax_t_Ui3dInstance *)slabs, (int64_t)slab_cap};
    coax_v_t_Ui3dTextRun rv = {(coax_t_Ui3dTextRun *)runs, (int64_t)run_cap};
    coax_v_t_Ui3dHitRect htv = {(coax_t_Ui3dHitRect *)hits, (int64_t)hit_cap};
    coax_v_t_A11yNodeRect av = {(coax_t_A11yNodeRect *)a11y, (int64_t)a11y_cap};
    coax_v_u8 uv = {utf8_buf, (int64_t)utf8_cap};
    cui3d_desktop_ergo_emit_row_decor(
        cv, hv, sv, rv, htv, av, uv,
        dsk_to_pal(pal), dsk_to_v4(row_rect), dsk_to_v4(row_clip), vis_alpha,
        session_id_hash, unread, show_overflow_btn, overflow_btn_active, is_renaming,
        dsk_rv_u8(rename_draft, rename_draft_len), rename_draft_w_pt, window_active
    );
}

float cui3d_desktop_bridge_ergo_emit_settings_row(
    cui3d_frame_cursors_t *cur,
    cui3d_core_slab_header_t *hdr,
    cui3d_core_instance_t *slabs,
    size_t slab_cap,
    cui3d_text_run_t *runs,
    size_t run_cap,
    uint8_t *utf8_buf,
    size_t utf8_cap,
    cui3d_palette_t pal,
    cui3d_core_v4_t nav_rect,
    float vw,
    float row_y,
    float fade_a,
    uint32_t is_accent,
    const char *key_lbl,
    size_t key_len,
    const char *val_lbl,
    size_t val_len,
    uint32_t window_active
) {
    if (!cur || !hdr || !slabs || !runs || !utf8_buf) return row_y;
    coax_v_t_Ui3dFrameCursors cv = {(coax_t_Ui3dFrameCursors *)cur, 1};
    coax_v_t_GpuDrawSlabHeader hv = {(coax_t_GpuDrawSlabHeader *)hdr, 1};
    coax_v_t_Ui3dInstance sv = {(coax_t_Ui3dInstance *)slabs, (int64_t)slab_cap};
    coax_v_t_Ui3dTextRun rv = {(coax_t_Ui3dTextRun *)runs, (int64_t)run_cap};
    coax_v_u8 uv = {utf8_buf, (int64_t)utf8_cap};
    return cui3d_desktop_ergo_emit_settings_row(
        cv, hv, sv, rv, uv, dsk_to_pal(pal), dsk_to_v4(nav_rect), vw, row_y, fade_a, is_accent,
        dsk_rv_u8(key_lbl, key_len), dsk_rv_u8(val_lbl, val_len), window_active
    );
}
