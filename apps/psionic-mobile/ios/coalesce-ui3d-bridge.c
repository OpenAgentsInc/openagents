// Firm reason: 6 (thin C11 wrapper forwarding Swift CoalesceSceneHost & PureGpuPairViewController calls into #authority Coax Generated/coalesce_ui3d_demo.c with compile-time ABI static_asserts).
#include <string.h>
#include "coalesce-ui3d-bridge.h"
#include "coalesce_ui3d_demo.h"

_Static_assert(sizeof(cui3d_theme_globals_t) == 192, "ThemeGpuGlobals == 192 B");
_Static_assert(sizeof(coax_t_ThemeGpuGlobals) == 192, "coax_t_ThemeGpuGlobals == 192 B");
_Static_assert(sizeof(cui3d_instance_t) == 96, "Ui3dInstance == 96 B");
_Static_assert(sizeof(coax_t_Ui3dInstance) == 96, "coax_t_Ui3dInstance == 96 B");
_Static_assert(sizeof(cui3d_glyph_quad_t) == 64, "GlyphQuadInstance == 64 B");
_Static_assert(sizeof(coax_t_GlyphQuadInstance) == 64, "coax_t_GlyphQuadInstance == 64 B");
_Static_assert(sizeof(cui3d_input_airlock_rect_t) == 32, "InputAirlockRect == 32 B");
_Static_assert(sizeof(coax_t_InputAirlockRect) == 32, "coax_t_InputAirlockRect == 32 B");
_Static_assert(sizeof(cui3d_a11y_node_rect_t) == 48, "A11yNodeRect == 48 B");
_Static_assert(sizeof(coax_t_A11yNodeRect) == 48, "coax_t_A11yNodeRect == 48 B");
_Static_assert(offsetof(cui3d_a11y_node_rect_t, node_id) == offsetof(coax_t_A11yNodeRect, node_id), "A11yNodeRect.node_id offset");
_Static_assert(sizeof(cui3d_slab_header_t) == 64, "GpuDrawSlabHeader == 64 B");
_Static_assert(sizeof(coax_t_GpuDrawSlabHeader) == 64, "coax_t_GpuDrawSlabHeader == 64 B");
_Static_assert(offsetof(cui3d_slab_header_t, input_airlock) == offsetof(coax_t_GpuDrawSlabHeader, input_airlock), "GpuDrawSlabHeader.input_airlock offset");
_Static_assert(sizeof(cui3d_pair_state_t) == sizeof(coax_t_PairSceneState), "PairSceneState layout match");
_Static_assert(sizeof(cui3d_voice_state_t) == sizeof(coax_t_VoiceSceneState), "VoiceSceneState layout match");

const char *cui3d_bridge_schema_id(void) {
    return cui3d_schema_id().data;
}

cui3d_spring_result_t cui3d_bridge_spring_step(
    float pos,
    float vel,
    float target,
    float stiffness,
    float damping,
    float dt_raw
) {
    coax_t_SpringStep s = cui3d_spring_step(pos, vel, target, stiffness, damping, dt_raw);
    return (cui3d_spring_result_t){s.pos, s.vel};
}

float cui3d_bridge_quantize_shift(float offset_pt, float dpr) {
    return cui3d_quantize_shift(offset_pt, dpr);
}

float cui3d_bridge_stream_token_alpha(float age_ms) {
    return cui3d_stream_token_alpha(age_ms);
}

float cui3d_bridge_stream_token_lift_pt(float age_ms, float dpr) {
    return cui3d_stream_token_lift_pt(age_ms, dpr);
}

int64_t cui3d_bridge_vlist_prefix(const int64_t *heights, size_t count, int64_t upto) {
    if (!heights || count == 0) {
        return 0;
    }
    return cui3d_vlist_prefix_from_heights(
        (coax_v_s64){(int64_t *)(uintptr_t)heights, (int64_t)count},
        upto
    );
}

int64_t cui3d_bridge_vlist_first_visible(const int64_t *heights, size_t count, int64_t scroll_y) {
    if (!heights || count == 0) {
        return 0;
    }
    return cui3d_vlist_first_visible_from_heights(
        (coax_v_s64){(int64_t *)(uintptr_t)heights, (int64_t)count},
        scroll_y
    );
}

bool cui3d_bridge_scroll_follow_next(
    bool was_following,
    bool user_scrolled_up,
    bool tapped_latest,
    float distance_from_bottom_pt
) {
    return cui3d_scroll_follow_next(was_following, user_scrolled_up, tapped_latest, distance_from_bottom_pt);
}

int64_t cui3d_bridge_admit_approval(int64_t current_state, int64_t action) {
    return cui3d_admit_approval(current_state, action);
}

cui3d_theme_globals_t cui3d_bridge_theme_globals(
    uint32_t theme_code,
    float width_phys,
    float height_phys,
    float dpr,
    float time_sec,
    float delta_sec,
    uint32_t reduced_motion,
    float voice_energy
) {
    coax_t_ThemeGpuGlobals g = cui3d_theme_globals(
        theme_code, width_phys, height_phys, dpr, time_sec, delta_sec, reduced_motion, voice_energy
    );
    cui3d_theme_globals_t out;
    memcpy(&out, &g, sizeof(out));
    return out;
}

cui3d_v4_t cui3d_bridge_project_world_rect(
    float cx, float cy, float cz,
    float hx, float hy, float hz,
    float vw, float vh
) {
    coax_t_V4 v = cui3d_project_world_rect(cx, cy, cz, hx, hy, hz, vw, vh);
    return (cui3d_v4_t){v.x, v.y, v.z, v.w};
}

bool cui3d_bridge_hit_test_world_rect(
    float tx, float ty,
    float cx, float cy, float cz,
    float hx, float hy, float hz,
    float vw, float vh,
    float pad_pt
) {
    return cui3d_hit_test_world_rect(tx, ty, cx, cy, cz, hx, hy, hz, vw, vh, pad_pt);
}

cui3d_pair_state_t cui3d_bridge_pair_init(uint32_t is_modal, uint32_t reduced_motion) {
    coax_t_PairSceneState s = cui3d_pair_init(is_modal, reduced_motion);
    cui3d_pair_state_t out;
    memcpy(&out, &s, sizeof(out));
    return out;
}

bool cui3d_bridge_pair_is_static(const cui3d_pair_state_t *st) {
    if (!st) return true;
    coax_t_PairSceneState s;
    memcpy(&s, st, sizeof(s));
    return cui3d_pair_is_static(s);
}

uint32_t cui3d_bridge_pair_pointer_down(
    cui3d_pair_state_t *st,
    float vw, float vh, float dpr,
    float top_in, float right_in, float bot_in, float left_in,
    float tx, float ty
) {
    if (!st) return CUI3D_PAIR_ACT_NONE;
    coax_v_t_PairSceneState view = {(coax_t_PairSceneState *)st, 1};
    return cui3d_pair_pointer_down(view, vw, vh, dpr, top_in, right_in, bot_in, left_in, tx, ty);
}

uint32_t cui3d_bridge_pair_pointer_up(
    cui3d_pair_state_t *st,
    float vw, float vh, float dpr,
    float top_in, float right_in, float bot_in, float left_in,
    float tx, float ty
) {
    if (!st) return CUI3D_PAIR_ACT_NONE;
    coax_v_t_PairSceneState view = {(coax_t_PairSceneState *)st, 1};
    return cui3d_pair_pointer_up(view, vw, vh, dpr, top_in, right_in, bot_in, left_in, tx, ty);
}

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
) {
    if (!st || !out_hdr || !out_insts || !out_glyphs || !out_a11y || !out_labels || !out_label_bytes) {
        return false;
    }
    coax_v_t_PairSceneState sv = {(coax_t_PairSceneState *)st, 1};
    coax_v_t_GpuDrawSlabHeader hv = {(coax_t_GpuDrawSlabHeader *)out_hdr, 1};
    coax_v_t_Ui3dInstance iv = {(coax_t_Ui3dInstance *)out_insts, (int64_t)max_insts};
    coax_v_t_GlyphQuadInstance gv = {(coax_t_GlyphQuadInstance *)out_glyphs, (int64_t)max_glyphs};
    coax_v_t_A11yNodeRect av = {(coax_t_A11yNodeRect *)out_a11y, (int64_t)max_a11y};
    coax_v_u8 lv = {out_labels, (int64_t)max_labels};
    coax_v_u32 luv = {out_label_bytes, 1};
    return cui3d_pair_step_slab(
        sv, vw, vh, dpr, top_in, right_in, bot_in, left_in, theme_code, dt_raw,
        hv, iv, gv, av, lv, luv
    );
}

cui3d_voice_state_t cui3d_bridge_voice_init(uint32_t reduced_motion) {
    coax_t_VoiceSceneState s = cui3d_voice_init(reduced_motion);
    cui3d_voice_state_t out;
    memcpy(&out, &s, sizeof(out));
    return out;
}

void cui3d_bridge_voice_set_open(cui3d_voice_state_t *st, uint32_t open_flag, uint32_t state_code) {
    if (!st) return;
    coax_v_t_VoiceSceneState sv = {(coax_t_VoiceSceneState *)st, 1};
    cui3d_voice_set_open(sv, open_flag, state_code);
}

void cui3d_bridge_voice_ingest_pcm(
    cui3d_voice_state_t *st,
    uint32_t rms_q15,
    const uint8_t *bars_q8,
    size_t bar_count
) {
    if (!st || !bars_q8 || bar_count == 0) return;
    coax_v_t_VoiceSceneState sv = {(coax_t_VoiceSceneState *)st, 1};
    coax_rv_u8 bv = {bars_q8, (int64_t)bar_count};
    cui3d_voice_ingest_pcm(sv, rms_q15, bv);
}

bool cui3d_bridge_voice_is_static(const cui3d_voice_state_t *st) {
    if (!st) return true;
    coax_t_VoiceSceneState s;
    memcpy(&s, st, sizeof(s));
    return cui3d_voice_is_static(s);
}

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
) {
    if (!st || !out_hdr || !out_insts || !out_a11y || !out_labels || !out_label_bytes) {
        return false;
    }
    coax_v_t_VoiceSceneState sv = {(coax_t_VoiceSceneState *)st, 1};
    coax_v_t_GpuDrawSlabHeader hv = {(coax_t_GpuDrawSlabHeader *)out_hdr, 1};
    coax_v_t_Ui3dInstance iv = {(coax_t_Ui3dInstance *)out_insts, (int64_t)max_insts};
    coax_v_t_A11yNodeRect av = {(coax_t_A11yNodeRect *)out_a11y, (int64_t)max_a11y};
    coax_v_u8 lv = {out_labels, (int64_t)max_labels};
    coax_v_u32 luv = {out_label_bytes, 1};
    return cui3d_voice_step_slab(sv, vw, vh, dpr, theme_code, dt_raw, hv, iv, av, lv, luv);
}

bool cui3d_bridge_slab_verify_bytes(
    const uint8_t *raw,
    size_t byte_len,
    uint32_t max_instances,
    uint32_t max_glyphs,
    uint32_t max_a11y
) {
    if (!raw || byte_len == 0) return false;
    coax_rv_u8 rv = {raw, (int64_t)byte_len};
    return cui3d_slab_verify_bytes(rv, max_instances, max_glyphs, max_a11y);
}

// ---- M5 (#15080) Pure-GPU Tier-3 Zeratul 3D Workbench & Fenwick C11 Bridge ----

_Static_assert(sizeof(cui3d_zeratul_turn_item_t) == sizeof(coax_t_ZeratulTurnItem), "ZeratulTurnItem layout match");
_Static_assert(sizeof(cui3d_zeratul_approval_broker_t) == sizeof(coax_t_ZeratulApprovalBroker), "ZeratulApprovalBroker layout match");
_Static_assert(sizeof(cui3d_zeratul_dictation_undo_t) == sizeof(coax_t_ZeratulDictationUndo), "ZeratulDictationUndo layout match");
_Static_assert(sizeof(cui3d_zeratul_state_t) == sizeof(coax_t_ZeratulSceneState), "ZeratulSceneState layout match");

uint32_t cui3d_bridge_zeratul_coerce_ui_mode(uint32_t raw_mode) {
    return cui3d_zeratul_coerce_ui_mode(raw_mode);
}

bool cui3d_bridge_zeratul_is_exploratory_tool(uint32_t tool_kind) {
    return cui3d_zeratul_is_exploratory_tool(tool_kind);
}

bool cui3d_bridge_zeratul_should_coalesce_burst(uint32_t prev_turn_kind, uint32_t next_tool_kind) {
    return cui3d_zeratul_should_coalesce_burst(prev_turn_kind, next_tool_kind);
}

int64_t cui3d_bridge_zeratul_turn_height_px(const cui3d_zeratul_turn_item_t *item) {
    if (!item) return 44;
    coax_t_ZeratulTurnItem it;
    memcpy(&it, item, sizeof(it));
    return cui3d_zeratul_turn_height_px(it);
}

void cui3d_bridge_zeratul_fenwick_clear(int64_t *tree, size_t tree_len, int64_t *heights, size_t heights_len) {
    if (!tree || !heights || tree_len == 0 || heights_len == 0) return;
    coax_v_s64 tv = {tree, (int64_t)tree_len};
    coax_v_s64 hv = {heights, (int64_t)heights_len};
    cui3d_zeratul_fenwick_clear(tv, hv);
}

void cui3d_bridge_zeratul_fenwick_set_height(
    int64_t *tree,
    size_t tree_len,
    int64_t *heights,
    size_t heights_len,
    int64_t idx_1based,
    int64_t new_height_px
) {
    if (!tree || !heights || tree_len == 0 || heights_len == 0) return;
    coax_v_s64 tv = {tree, (int64_t)tree_len};
    coax_v_s64 hv = {heights, (int64_t)heights_len};
    cui3d_zeratul_fenwick_set_height(tv, hv, idx_1based, new_height_px);
}

int64_t cui3d_bridge_zeratul_fenwick_prefix(const int64_t *tree, size_t tree_len, int64_t active_count, int64_t idx_1based) {
    if (!tree || tree_len == 0) return 0;
    coax_rv_s64 tv = {tree, (int64_t)tree_len};
    return cui3d_zeratul_fenwick_prefix(tv, active_count, idx_1based);
}

int64_t cui3d_bridge_zeratul_fenwick_first_visible(const int64_t *tree, size_t tree_len, int64_t active_count, int64_t scroll_top_px) {
    if (!tree || tree_len == 0) return 0;
    coax_rv_s64 tv = {tree, (int64_t)tree_len};
    return cui3d_zeratul_fenwick_first_visible(tv, active_count, scroll_top_px);
}

bool cui3d_bridge_zeratul_scroll_is_at_bottom(int64_t scroll_top_px, int64_t viewport_h_px, int64_t total_h_px, int64_t threshold_px) {
    return cui3d_zeratul_scroll_is_at_bottom(scroll_top_px, viewport_h_px, total_h_px, threshold_px);
}

bool cui3d_bridge_zeratul_scroll_follow_next(bool is_following_tail, bool at_bottom, uint32_t event_code) {
    return cui3d_zeratul_scroll_follow_next(is_following_tail, at_bottom, event_code);
}

int64_t cui3d_bridge_zeratul_scroll_target_top(
    bool is_following_tail,
    int64_t current_top_px,
    int64_t viewport_h_px,
    int64_t keyboard_inset_px,
    int64_t next_total_h_px
) {
    return cui3d_zeratul_scroll_target_top(is_following_tail, current_top_px, viewport_h_px, keyboard_inset_px, next_total_h_px);
}

cui3d_zeratul_approval_broker_t cui3d_bridge_zeratul_approval_init(uint64_t approval_id, uint32_t risk_bps) {
    coax_t_ZeratulApprovalBroker b = cui3d_zeratul_approval_init(approval_id, risk_bps);
    cui3d_zeratul_approval_broker_t out;
    memcpy(&out, &b, sizeof(out));
    return out;
}

bool cui3d_bridge_zeratul_approval_settle(
    cui3d_zeratul_approval_broker_t *broker,
    uint64_t approval_id,
    uint32_t decision,
    uint64_t epoch
) {
    if (!broker) return false;
    coax_v_t_ZeratulApprovalBroker bv = {(coax_t_ZeratulApprovalBroker *)broker, 1};
    return cui3d_zeratul_approval_settle(bv, approval_id, decision, epoch);
}

float cui3d_bridge_zeratul_composer_height_pt(uint32_t line_count) {
    return cui3d_zeratul_composer_height_pt(line_count);
}

uint32_t cui3d_bridge_zeratul_composer_action_mode(uint32_t draft_byte_len, uint32_t is_streaming, uint32_t voice_state_code) {
    return cui3d_zeratul_composer_action_mode(draft_byte_len, is_streaming, voice_state_code);
}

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
) {
    if (!draft_buf || !undo_out || !backup_buf || !insert_utf8) return -1;
    coax_v_u8 dv = {draft_buf, (int64_t)draft_cap};
    coax_string ins = {insert_utf8, (int64_t)insert_len};
    coax_v_t_ZeratulDictationUndo uv = {(coax_t_ZeratulDictationUndo *)undo_out, 1};
    coax_v_u8 bv = {backup_buf, (int64_t)backup_cap};
    return cui3d_zeratul_apply_dictation_range(dv, cur_len, range_start, range_end, ins, now_ms, uv, bv);
}

int64_t cui3d_bridge_zeratul_undo_dictation(
    uint8_t *draft_buf,
    size_t draft_cap,
    int64_t cur_len,
    uint64_t now_ms,
    cui3d_zeratul_dictation_undo_t *undo,
    const uint8_t *backup_buf,
    size_t backup_cap
) {
    if (!draft_buf || !undo || !backup_buf) return cur_len;
    coax_v_u8 dv = {draft_buf, (int64_t)draft_cap};
    coax_v_t_ZeratulDictationUndo uv = {(coax_t_ZeratulDictationUndo *)undo, 1};
    coax_rv_u8 bv = {backup_buf, (int64_t)backup_cap};
    return cui3d_zeratul_undo_dictation(dv, cur_len, now_ms, uv, bv);
}

cui3d_zeratul_state_t cui3d_bridge_zeratul_init(uint32_t reduced_motion) {
    coax_t_ZeratulSceneState s = cui3d_zeratul_init(reduced_motion);
    cui3d_zeratul_state_t out;
    memcpy(&out, &s, sizeof(out));
    return out;
}

void cui3d_bridge_zeratul_ingest_voice_pcm(
    cui3d_zeratul_state_t *st,
    uint32_t rms_q15,
    const uint8_t *bars_q8,
    size_t bar_count,
    uint32_t orb_state,
    uint32_t voice_open
) {
    if (!st || !bars_q8 || bar_count == 0) return;
    coax_v_t_ZeratulSceneState sv = {(coax_t_ZeratulSceneState *)st, 1};
    coax_rv_u8 bv = {bars_q8, (int64_t)bar_count};
    cui3d_zeratul_ingest_voice_pcm(sv, rms_q15, bv, orb_state, voice_open);
}

bool cui3d_bridge_zeratul_is_static(const cui3d_zeratul_state_t *st) {
    if (!st) return true;
    coax_t_ZeratulSceneState s;
    memcpy(&s, st, sizeof(s));
    return cui3d_zeratul_is_static(s);
}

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
) {
    if (!st || !turns || !fenwick_tree || !out_hdr || !out_insts || !out_a11y || !out_labels || !out_label_bytes) {
        return false;
    }
    coax_v_t_ZeratulSceneState sv = {(coax_t_ZeratulSceneState *)st, 1};
    coax_rv_t_ZeratulTurnItem tv = {(const coax_t_ZeratulTurnItem *)turns, (int64_t)turns_cap};
    coax_rv_s64 fv = {fenwick_tree, (int64_t)tree_len};
    coax_v_t_GpuDrawSlabHeader hv = {(coax_t_GpuDrawSlabHeader *)out_hdr, 1};
    coax_v_t_Ui3dInstance iv = {(coax_t_Ui3dInstance *)out_insts, (int64_t)max_insts};
    coax_v_t_A11yNodeRect av = {(coax_t_A11yNodeRect *)out_a11y, (int64_t)max_a11y};
    coax_v_u8 lv = {out_labels, (int64_t)max_labels};
    coax_v_u32 luv = {out_label_bytes, 1};
    return cui3d_zeratul_step_slab(
        sv, tv, fv, turn_count, vw, vh, dpr, top_in, bot_in, dt_raw,
        hv, iv, av, lv, luv
    );
}
