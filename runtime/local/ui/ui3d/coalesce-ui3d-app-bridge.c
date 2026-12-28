// Firm reason: 6 (C11 ABI bridge exposing the 4 coarse Single-Source Coax Desktop App Kernel entrypoints to macOS Swift & Linux C++).
#include <stddef.h>
#include <stdlib.h>
#include <string.h>
#include "coalesce-ui3d-app-bridge.h"

#if defined(CUI3D_APP_GENERATED_HEADER)
#include CUI3D_APP_GENERATED_HEADER
#else
#include "coalesce_ui3d_app.h"
#endif
#include "coalesce_ui3d_app_ext.h"

_Static_assert(sizeof(cui3d_host_effect_t) == 48, "cui3d_host_effect_t == 48 B");
_Static_assert(sizeof(coax_t_Ui3dHostEffect) == 48, "coax_t_Ui3dHostEffect == 48 B");
_Static_assert(offsetof(cui3d_host_effect_t, id_hash) == offsetof(coax_t_Ui3dHostEffect, id_hash), "Ui3dHostEffect.id_hash offset");

_Static_assert(sizeof(cui3d_app_snapshot_t) == 128, "cui3d_app_snapshot_t == 128 B");
_Static_assert(sizeof(coax_t_Ui3dAppSnapshot) == 128, "coax_t_Ui3dAppSnapshot == 128 B");
_Static_assert(offsetof(cui3d_app_snapshot_t, reveal_anim) == offsetof(coax_t_Ui3dAppSnapshot, reveal_anim), "Ui3dAppSnapshot.reveal_anim offset");

_Static_assert(sizeof(cui3d_audit_report_t) == 48, "cui3d_audit_report_t == 48 B");
_Static_assert(sizeof(coax_t_Ui3dAuditReport) == 48, "coax_t_Ui3dAuditReport == 48 B");
_Static_assert(offsetof(cui3d_audit_report_t, first_bad_index) == offsetof(coax_t_Ui3dAuditReport, first_bad_index), "Ui3dAuditReport.first_bad_index offset");

_Static_assert(sizeof(cui3d_selection_state_t) == 32, "cui3d_selection_state_t == 32 B");
_Static_assert(sizeof(coax_t_Ui3dSelectionState) == 32, "coax_t_Ui3dSelectionState == 32 B");
_Static_assert(sizeof(cui3d_sel_range_t) == 16, "cui3d_sel_range_t == 16 B");
_Static_assert(sizeof(coax_t_Ui3dSelRange) == 16, "coax_t_Ui3dSelRange == 16 B");
_Static_assert(sizeof(cui3d_find_match_t) == 16, "cui3d_find_match_t == 16 B");
_Static_assert(sizeof(coax_t_Ui3dFindMatch) == 16, "coax_t_Ui3dFindMatch == 16 B");
_Static_assert(sizeof(cui3d_app_perf_stats_t) == 32, "cui3d_app_perf_stats_t == 32 B");
_Static_assert(sizeof(coax_t_Ui3dAppPerfStats) == 32, "coax_t_Ui3dAppPerfStats == 32 B");
_Static_assert(sizeof(cui3d_stroke_instance_t) == 80, "cui3d_stroke_instance_t == 80 B");
_Static_assert(sizeof(coax_t_StrokeInstance) == 80, "coax_t_StrokeInstance == 80 B");
_Static_assert(sizeof(cui3d_tri_instance_t) == 96, "cui3d_tri_instance_t == 96 B");
_Static_assert(sizeof(coax_t_TriInstance) == 96, "coax_t_TriInstance == 96 B");
_Static_assert(sizeof(cui3d_term_row_hash_t) == 16, "cui3d_term_row_hash_t == 16 B");
_Static_assert(sizeof(coax_t_TermRowHash) == 16, "coax_t_TermRowHash == 16 B");
_Static_assert(sizeof(cui3d_needs_gpu_verdict_t) == 16, "cui3d_needs_gpu_verdict_t == 16 B");
_Static_assert(sizeof(coax_t_NeedsGpuVerdict) == 16, "coax_t_NeedsGpuVerdict == 16 B");
_Static_assert(offsetof(cui3d_needs_gpu_verdict_t, degradable) == offsetof(coax_t_NeedsGpuVerdict, degradable), "NeedsGpuVerdict.degradable offset");
_Static_assert(sizeof(cui3d_gpu_probe_state_t) == 24, "cui3d_gpu_probe_state_t == 24 B");
_Static_assert(sizeof(coax_t_GpuProbeState) == 24, "coax_t_GpuProbeState == 24 B");
_Static_assert(offsetof(cui3d_gpu_probe_state_t, settled) == offsetof(coax_t_GpuProbeState, settled), "GpuProbeState.settled offset");
_Static_assert(offsetof(cui3d_gpu_probe_state_t, crash_recovered) == offsetof(coax_t_GpuProbeState, crash_recovered), "GpuProbeState.crash_recovered offset");
_Static_assert(offsetof(cui3d_gpu_probe_state_t, boot_marker_byte) == offsetof(coax_t_GpuProbeState, boot_marker_byte), "GpuProbeState.boot_marker_byte offset");
_Static_assert(sizeof(cui3d_plugin_shader_quota_t) == 24, "cui3d_plugin_shader_quota_t == 24 B");
_Static_assert(sizeof(coax_t_PluginShaderQuotaState) == 24, "coax_t_PluginShaderQuotaState == 24 B");
_Static_assert(offsetof(cui3d_plugin_shader_quota_t, rejected_count) == offsetof(coax_t_PluginShaderQuotaState, rejected_count), "PluginShaderQuotaState.rejected_count offset");
_Static_assert(sizeof(cui3d_sidecar_slot_t) == 16, "cui3d_sidecar_slot_t == 16 B");
_Static_assert(sizeof(coax_t_SidecarSlot) == 16, "coax_t_SidecarSlot == 16 B");
_Static_assert(offsetof(cui3d_sidecar_slot_t, generation) == offsetof(coax_t_SidecarSlot, generation), "SidecarSlot.generation offset");
_Static_assert(sizeof(cui3d_rewind_sample_t) == 32, "cui3d_rewind_sample_t == 32 B");
_Static_assert(sizeof(coax_t_RewindSample) == 32, "coax_t_RewindSample == 32 B");
_Static_assert(offsetof(cui3d_rewind_sample_t, rect) == offsetof(coax_t_RewindSample, rect), "RewindSample.rect offset");
_Static_assert(sizeof(cui3d_rewind_ring_header_t) == 24, "cui3d_rewind_ring_header_t == 24 B");
_Static_assert(sizeof(coax_t_RewindRingHeader) == 24, "coax_t_RewindRingHeader == 24 B");
_Static_assert(offsetof(cui3d_rewind_ring_header_t, digest_hi) == offsetof(coax_t_RewindRingHeader, digest_hi), "RewindRingHeader.digest_hi offset");
_Static_assert(sizeof(cui3d_setup_snapshot_t) == 64, "cui3d_setup_snapshot_t == 64 B");
_Static_assert(sizeof(coax_t_Ui3dSetupSnapshot) == 64, "coax_t_Ui3dSetupSnapshot == 64 B");
_Static_assert(offsetof(cui3d_setup_snapshot_t, occluded_bg) == offsetof(coax_t_Ui3dSetupSnapshot, occluded_bg), "Ui3dSetupSnapshot.occluded_bg offset");

struct cui3d_app_state_s {
    coax_t_Ui3dAppState inner;
};

cui3d_app_state_t *cui3d_app_state_alloc(void) {
    return (cui3d_app_state_t *)calloc(1, sizeof(cui3d_app_state_t));
}

void cui3d_app_state_free(cui3d_app_state_t *state) {
    free(state);
}

void cui3d_app_init(cui3d_app_state_t *state, float viewport_w, float viewport_h, float dpr, uint32_t theme_code) {
    if (!state) return;
    coax_v_t_Ui3dAppState sv = {&state->inner, 1};
    cui3d_desktop_app_init(sv, viewport_w, viewport_h, dpr, theme_code);
}

uint32_t cui3d_app_push_input(
    cui3d_app_state_t *state,
    cui3d_input_event_t evt,
    cui3d_host_effect_t *out_effects,
    size_t effect_cap
) {
    if (!state) return 0u;
    coax_v_t_Ui3dAppState sv = {&state->inner, 1};
    coax_t_Ui3dInputEvent ce;
    memcpy(&ce, &evt, sizeof(ce));
    coax_v_t_Ui3dHostEffect ev = {(coax_t_Ui3dHostEffect *)out_effects, out_effects ? (int64_t)effect_cap : 0};
    return cui3d_desktop_app_push_input(sv, ce, ev);
}

void cui3d_app_push_daemon_bytes(
    cui3d_app_state_t *state,
    uint32_t kind,
    const uint8_t *bytes,
    size_t len
) {
    if (!state) return;
    coax_v_t_Ui3dAppState sv = {&state->inner, 1};
    coax_rv_u8 bv = {bytes, (bytes && len > 0) ? (int64_t)len : 0};
    cui3d_desktop_app_push_daemon_bytes(sv, kind, bv);
}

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
) {
    if (!state || !out_cur || !out_hdr || !out_slabs || !out_text_runs || !out_hit_rects || !out_a11y || !out_utf8) {
        return;
    }
    coax_v_t_Ui3dAppState sv = {&state->inner, 1};
    if (measure_utf8_fn && state->inner.ascii_widths_ready == 0u) {
        for (uint32_t style = 0; style < 9u; style++) {
            for (uint32_t ch = 32; ch < 127u; ch++) {
                uint8_t b = (uint8_t)ch;
                float w = measure_utf8_fn(measure_ctx, style, &b, 1u);
                cui3d_desktop_app_set_ascii_width(sv, style, ch, w);
            }
        }
        state->inner.ascii_widths_ready = 1u;
    }
    coax_v_t_Ui3dFrameCursors cv = {(coax_t_Ui3dFrameCursors *)out_cur, 1};
    coax_v_t_GpuDrawSlabHeader hv = {(coax_t_GpuDrawSlabHeader *)out_hdr, 1};
    coax_v_t_Ui3dInstance slv = {(coax_t_Ui3dInstance *)out_slabs, (int64_t)slab_cap};
    coax_v_t_Ui3dTextRun rv = {(coax_t_Ui3dTextRun *)out_text_runs, (int64_t)run_cap};
    coax_v_t_Ui3dHitRect htv = {(coax_t_Ui3dHitRect *)out_hit_rects, (int64_t)hit_cap};
    coax_v_t_A11yNodeRect av = {(coax_t_A11yNodeRect *)out_a11y, (int64_t)a11y_cap};
    coax_v_u8 uv = {out_utf8, (int64_t)utf8_cap};
    coax_t_InputAirlockRect tmp_air = {0};
    coax_v_t_InputAirlockRect airv = {
        out_airlock_rect ? (coax_t_InputAirlockRect *)out_airlock_rect : &tmp_air,
        1
    };
    cui3d_desktop_app_render(sv, dt, cv, hv, slv, rv, htv, av, uv, airv);
}

cui3d_app_snapshot_t cui3d_app_get_snapshot(const cui3d_app_state_t *state) {
    cui3d_app_snapshot_t out = {0};
    if (!state) return out;
    coax_rv_t_Ui3dAppState sv = {&state->inner, 1};
    coax_t_Ui3dAppSnapshot s = cui3d_desktop_app_snapshot(sv);
    memcpy(&out, &s, sizeof(out));
    return out;
}

cui3d_setup_snapshot_t cui3d_app_get_setup_snapshot(const cui3d_app_state_t *state) {
    cui3d_setup_snapshot_t out = {0};
    if (!state) return out;
    coax_rv_t_Ui3dAppState sv = {&state->inner, 1};
    coax_t_Ui3dSetupSnapshot s = cui3d_desktop_app_setup_snapshot(sv);
    memcpy(&out, &s, sizeof(out));
    return out;
}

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
) {
    if (!state) return;
    coax_v_t_Ui3dAppState sv = {&state->inner, 1};
    cui3d_desktop_app_set_view(sv, screen, theme_code, modal, sidebar_open_mode, hover_peek, row_menu, split_enabled, diff_open, sidebar_tab);
}

size_t cui3d_app_copy_arena(const cui3d_app_state_t *state, uint32_t offset, uint32_t len, uint8_t *out_buf, size_t out_cap) {
    if (!state || !out_buf || out_cap == 0 || len == 0) return 0;
    const size_t arena_cap = sizeof(state->inner.arena.e);
    if ((size_t)offset >= arena_cap) return 0;
    size_t avail = arena_cap - (size_t)offset;
    size_t n = (size_t)len;
    if (n > avail) n = avail;
    if (n > out_cap) n = out_cap;
    memcpy(out_buf, state->inner.arena.e + offset, n);
    return n;
}

size_t cui3d_app_plugin_id_at(const cui3d_app_state_t *state, uint32_t idx, uint8_t *out_buf, size_t out_cap) {
    if (!state || idx >= state->inner.plugin_count) return 0;
    return cui3d_app_copy_arena(state, state->inner.plugins.e[idx].id_off, state->inner.plugins.e[idx].id_len, out_buf, out_cap);
}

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
) {
    cui3d_audit_report_t out = {0};
    // Convert Ui3dTextRun.clip_rect (x0, y0, x1, y1) -> (x0, y0, w, h) expected by #authority audit.coax
    coax_t_Ui3dTextRun norm_runs[1024];
    size_t rn = run_count > 1024u ? 1024u : run_count;
    for (size_t i = 0; i < rn; ++i) {
        memcpy(&norm_runs[i], &runs[i], sizeof(coax_t_Ui3dTextRun));
        float w = norm_runs[i].clip_rect.z - norm_runs[i].clip_rect.x;
        float h = norm_runs[i].clip_rect.w - norm_runs[i].clip_rect.y;
        norm_runs[i].clip_rect.z = w > 0.0f ? w : 0.0f;
        norm_runs[i].clip_rect.w = h > 0.0f ? h : 0.0f;
    }
    coax_rv_t_Ui3dInstance slv = {(const coax_t_Ui3dInstance *)slabs, slabs ? (int64_t)slab_count : 0};
    coax_rv_t_Ui3dTextRun rv = {norm_runs, runs ? (int64_t)rn : 0};
    coax_rv_f32 advv = {run_advances_pt, run_advances_pt ? (int64_t)rn : 0};
    coax_rv_t_Ui3dHitRect htv = {(const coax_t_Ui3dHitRect *)hits, hits ? (int64_t)hit_count : 0};
    coax_t_Ui3dAuditReport rep = cui3d_desktop_app_audit_frame(
        slv, rv, advv, htv, viewport_w, viewport_h, dropped_strokes, dropped_tris
    );
    memcpy(&out, &rep, sizeof(out));
    return out;
}

cui3d_app_perf_stats_t cui3d_app_get_perf_stats(const cui3d_app_state_t *state) {
    cui3d_app_perf_stats_t out = {0};
    if (!state) return out;
    coax_rv_t_Ui3dAppState sv = {&state->inner, 1};
    coax_t_Ui3dAppPerfStats s = cui3d_desktop_app_perf_stats(sv);
    memcpy(&out, &s, sizeof(out));
    return out;
}

void cui3d_app_set_find_state(
    cui3d_app_state_t *state,
    uint32_t open,
    const uint8_t *query,
    size_t query_len,
    uint32_t match_count,
    uint32_t active_idx
) {
    if (!state) return;
    coax_v_t_Ui3dAppState sv = {&state->inner, 1};
    coax_rv_u8 qv = {query, (query && query_len > 0) ? (int64_t)query_len : 0};
    cui3d_desktop_app_set_find_state(sv, open, qv, match_count, active_idx);
}

cui3d_sel_range_t cui3d_app_sel_normalize(cui3d_selection_state_t sel) {
    coax_t_Ui3dSelectionState cs;
    memcpy(&cs, &sel, sizeof(cs));
    coax_t_Ui3dSelRange r = cui3d_desktop_app_sel_normalize(cs);
    cui3d_sel_range_t out;
    memcpy(&out, &r, sizeof(out));
    return out;
}

uint32_t cui3d_app_sel_byte_at_x(const uint8_t *text, size_t len, float x_local_pt, float char_w_pt) {
    coax_rv_u8 tv = {text, (text && len > 0) ? (int64_t)len : 0};
    return cui3d_desktop_app_sel_byte_at_x(tv, x_local_pt, char_w_pt);
}

void cui3d_app_sel_word_bounds(const uint8_t *text, size_t len, uint32_t byte_idx, uint32_t *out_start, uint32_t *out_end) {
    coax_rv_u8 tv = {text, (text && len > 0) ? (int64_t)len : 0};
    coax_t_V2 b = cui3d_desktop_app_sel_word_bounds(tv, byte_idx);
    if (out_start) *out_start = (uint32_t)(b.x < 0.0f ? 0.0f : b.x);
    if (out_end) *out_end = (uint32_t)(b.y < 0.0f ? 0.0f : b.y);
}

uint32_t cui3d_app_sel_extract_utf8(
    const cui3d_text_run_t *runs,
    size_t run_count,
    const uint8_t *utf8_buf,
    size_t utf8_len,
    cui3d_selection_state_t sel,
    uint8_t *out_buf,
    size_t out_cap
) {
    coax_rv_t_Ui3dTextRun rv = {(const coax_t_Ui3dTextRun *)runs, (runs && run_count > 0) ? (int64_t)run_count : 0};
    coax_rv_u8 uv = {utf8_buf, (utf8_buf && utf8_len > 0) ? (int64_t)utf8_len : 0};
    coax_t_Ui3dSelectionState cs;
    memcpy(&cs, &sel, sizeof(cs));
    coax_v_u8 ov = {out_buf, (out_buf && out_cap > 0) ? (int64_t)out_cap : 0};
    return cui3d_desktop_app_sel_extract_utf8(rv, uv, cs, ov);
}

uint32_t cui3d_app_find_ascii_ci(
    const cui3d_text_run_t *runs,
    size_t run_count,
    const uint8_t *utf8_buf,
    size_t utf8_len,
    const uint8_t *query,
    size_t query_len,
    cui3d_find_match_t *out_matches,
    size_t match_cap
) {
    coax_rv_t_Ui3dTextRun rv = {(const coax_t_Ui3dTextRun *)runs, (runs && run_count > 0) ? (int64_t)run_count : 0};
    coax_rv_u8 uv = {utf8_buf, (utf8_buf && utf8_len > 0) ? (int64_t)utf8_len : 0};
    coax_rv_u8 qv = {query, (query && query_len > 0) ? (int64_t)query_len : 0};
    coax_v_t_Ui3dFindMatch mv = {(coax_t_Ui3dFindMatch *)out_matches, (out_matches && match_cap > 0) ? (int64_t)match_cap : 0};
    return cui3d_desktop_app_find_ascii_ci(rv, uv, qv, mv);
}

uint32_t cui3d_app_find_step_index(uint32_t cur, uint32_t total, int32_t delta) {
    return cui3d_desktop_app_find_step_index(cur, total, delta);
}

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
) {
    if (!io_stroke_count || !io_tri_count) return 0u;
    coax_t_V4 cr = {cell_rect.x, cell_rect.y, cell_rect.z, cell_rect.w};
    coax_t_V4 ci = {ink.x, ink.y, ink.z, ink.w};
    coax_v_t_StrokeInstance sv = {(coax_t_StrokeInstance *)strokes, (strokes && stroke_cap > 0) ? (int64_t)stroke_cap : 0};
    coax_v_u32 scv = {io_stroke_count, 1};
    coax_v_t_TriInstance tv = {(coax_t_TriInstance *)tris, (tris && tri_cap > 0) ? (int64_t)tri_cap : 0};
    coax_v_u32 tcv = {io_tri_count, 1};
    return cui3d_desktop_app_term_emit_cell_art(codepoint, cr, ci, dpr, sv, scv, tv, tcv);
}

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
) {
    if (!io_stroke_count) return 0u;
    coax_t_V4 ci = {ink.x, ink.y, ink.z, ink.w};
    coax_v_t_StrokeInstance sv = {(coax_t_StrokeInstance *)strokes, (strokes && stroke_cap > 0) ? (int64_t)stroke_cap : 0};
    coax_v_u32 scv = {io_stroke_count, 1};
    return cui3d_desktop_app_term_emit_underline(style, x0, y_pt, width_pt, ci, dpr, sv, scv);
}

uint32_t cui3d_app_term_row_cache_update(
    cui3d_term_row_hash_t *cache,
    size_t cache_len,
    uint32_t row,
    uint64_t new_hash
) {
    coax_v_t_TermRowHash cv = {(coax_t_TermRowHash *)cache, (cache && cache_len > 0) ? (int64_t)cache_len : 0};
    return cui3d_desktop_app_term_row_cache_update(cv, row, new_hash);
}

cui3d_needs_gpu_verdict_t cui3d_app_classify_needs_gpu(uint32_t feature_mask) {
    coax_t_NeedsGpuVerdict v = coalesce_classify_needs_gpu(feature_mask);
    cui3d_needs_gpu_verdict_t out;
    memcpy(&out, &v, sizeof(out));
    return out;
}

cui3d_gpu_probe_state_t cui3d_app_gpu_probe_on_launch(uint32_t saved_mode, uint32_t prev_marker_byte) {
    coax_t_GpuProbeState s = gpu_probe_on_launch(saved_mode, prev_marker_byte);
    cui3d_gpu_probe_state_t out;
    memcpy(&out, &s, sizeof(out));
    return out;
}

cui3d_gpu_probe_state_t cui3d_app_gpu_probe_on_frame_settled(cui3d_gpu_probe_state_t st, uint32_t used_gpu, uint32_t db_durable) {
    coax_t_GpuProbeState cs;
    memcpy(&cs, &st, sizeof(cs));
    coax_t_GpuProbeState res = gpu_probe_on_frame_settled(cs, used_gpu, db_durable);
    cui3d_gpu_probe_state_t out;
    memcpy(&out, &res, sizeof(out));
    return out;
}

uint32_t cui3d_app_resolve_boot_renderer(uint32_t role, uint32_t feature_mask, cui3d_gpu_probe_state_t probe, uint32_t has_shared_device) {
    coax_t_GpuProbeState cp;
    memcpy(&cp, &probe, sizeof(cp));
    return coalesce_resolve_boot_renderer(role, feature_mask, cp, has_shared_device);
}

uint32_t cui3d_app_plugin_shader_admit(cui3d_plugin_shader_quota_t *st, uint32_t wgsl_bytes, uint32_t entry_len, const uint8_t *path, size_t path_len) {
    coax_v_t_PluginShaderQuotaState sv = {(coax_t_PluginShaderQuotaState *)st, st ? 1 : 0};
    coax_rv_u8 pv = {path, (path && path_len > 0) ? (int64_t)path_len : 0};
    return cui3d_desktop_app_plugin_shader_admit(sv, wgsl_bytes, entry_len, pv);
}

uint32_t cui3d_app_plugin_uniform_admit(cui3d_plugin_shader_quota_t *st) {
    coax_v_t_PluginShaderQuotaState sv = {(coax_t_PluginShaderQuotaState *)st, st ? 1 : 0};
    return cui3d_desktop_app_plugin_uniform_admit(sv);
}

cui3d_core_v4_t cui3d_app_plugin_uniform_sanitize(cui3d_core_v4_t u) {
    coax_t_V4 cu = {u.x, u.y, u.z, u.w};
    coax_t_V4 res = cui3d_desktop_app_plugin_uniform_sanitize(cu);
    cui3d_core_v4_t out = {res.x, res.y, res.z, res.w};
    return out;
}

uint32_t cui3d_app_sidecar_select_mode(uint32_t has_native_surface, uint32_t cpu_settled) {
    return cui3d_desktop_app_sidecar_select_mode(has_native_surface, cpu_settled);
}

uint32_t cui3d_app_sidecar_publish(cui3d_sidecar_slot_t *slots, size_t count, uint32_t idx, uint32_t device_epoch) {
    coax_v_t_SidecarSlot sv = {(coax_t_SidecarSlot *)slots, (slots && count > 0) ? (int64_t)count : 0};
    return cui3d_desktop_app_sidecar_publish(sv, idx, device_epoch);
}

uint32_t cui3d_app_sidecar_import(cui3d_sidecar_slot_t *slots, size_t count, uint32_t idx, uint32_t current_epoch) {
    coax_v_t_SidecarSlot sv = {(coax_t_SidecarSlot *)slots, (slots && count > 0) ? (int64_t)count : 0};
    return cui3d_desktop_app_sidecar_import(sv, idx, current_epoch);
}

uint32_t cui3d_app_sidecar_retire(cui3d_sidecar_slot_t *slots, size_t count, uint32_t idx) {
    coax_v_t_SidecarSlot sv = {(coax_t_SidecarSlot *)slots, (slots && count > 0) ? (int64_t)count : 0};
    return cui3d_desktop_app_sidecar_retire(sv, idx);
}

uint32_t cui3d_app_sidecar_mark_frame_read(cui3d_sidecar_slot_t *slots, size_t count, uint32_t idx) {
    coax_v_t_SidecarSlot sv = {(coax_t_SidecarSlot *)slots, (slots && count > 0) ? (int64_t)count : 0};
    return cui3d_desktop_app_sidecar_mark_frame_read(sv, idx);
}

uint32_t cui3d_app_sidecar_invalidate_device(cui3d_sidecar_slot_t *slots, size_t count, uint32_t new_epoch) {
    coax_v_t_SidecarSlot sv = {(coax_t_SidecarSlot *)slots, (slots && count > 0) ? (int64_t)count : 0};
    return cui3d_desktop_app_sidecar_invalidate_device(sv, new_epoch);
}

uint32_t cui3d_app_sidecar_vulkan_icd_is_hardware(uint32_t is_lavapipe, uint32_t is_llvmpipe, uint32_t is_swiftshader, uint32_t has_device) {
    return cui3d_desktop_app_sidecar_vulkan_icd_is_hardware(is_lavapipe, is_llvmpipe, is_swiftshader, has_device);
}

uint32_t cui3d_app_rewind_init(cui3d_rewind_ring_header_t *hdr, uint32_t cap) {
    coax_v_t_RewindRingHeader hv = {(coax_t_RewindRingHeader *)hdr, hdr ? 1 : 0};
    return cui3d_desktop_app_rewind_init(hv, cap);
}

uint32_t cui3d_app_rewind_push(cui3d_rewind_ring_header_t *hdr, cui3d_rewind_sample_t *ring, size_t ring_cap, cui3d_rewind_sample_t sample) {
    coax_v_t_RewindRingHeader hv = {(coax_t_RewindRingHeader *)hdr, hdr ? 1 : 0};
    coax_v_t_RewindSample rv = {(coax_t_RewindSample *)ring, (ring && ring_cap > 0) ? (int64_t)ring_cap : 0};
    coax_t_RewindSample cs;
    memcpy(&cs, &sample, sizeof(cs));
    return cui3d_desktop_app_rewind_push(hv, rv, cs);
}

cui3d_rewind_sample_t cui3d_app_rewind_get_age(cui3d_rewind_ring_header_t hdr, const cui3d_rewind_sample_t *ring, size_t ring_cap, uint32_t age_from_latest) {
    coax_t_RewindRingHeader ch;
    memcpy(&ch, &hdr, sizeof(ch));
    coax_rv_t_RewindSample rv = {(const coax_t_RewindSample *)ring, (ring && ring_cap > 0) ? (int64_t)ring_cap : 0};
    coax_t_RewindSample res = cui3d_desktop_app_rewind_get_age(ch, rv, age_from_latest);
    cui3d_rewind_sample_t out;
    memcpy(&out, &res, sizeof(out));
    return out;
}

uint32_t cui3d_app_disjoint_layer_can_fold(const cui3d_core_v4_t *rects, size_t count) {
    coax_rv_t_V4 rv = {(const coax_t_V4 *)rects, (rects && count > 0) ? (int64_t)count : 0};
    return cui3d_desktop_app_disjoint_layer_can_fold(rv);
}

uint32_t cui3d_app_resolve_http_effect(
    cui3d_app_state_t *state,
    cui3d_host_effect_t fx,
    cui3d_http_meta_t *out_meta,
    uint8_t *out_path,
    size_t path_cap,
    uint8_t *out_body,
    size_t body_cap
) {
    if (!state || !out_meta || !out_path || path_cap < 2 || !out_body || body_cap < 2) return 0u;
    memset(out_meta, 0, sizeof(*out_meta));
    coax_v_t_Ui3dAppState sv = {&state->inner, 1};
    coax_t_Ui3dHostEffect cf;
    memcpy(&cf, &fx, sizeof(cf));
    uint32_t m[4] = {0, 0, 0, 0};
    coax_v_u32 mv = {m, 4};
    coax_v_u8 pv = {out_path, (int64_t)(path_cap - 1)};
    coax_v_u8 bv = {out_body, (int64_t)(body_cap - 1)};
    uint32_t ok = cui3d_desktop_app_resolve_http(sv, cf, mv, pv, bv);
    out_meta->method = m[0];
    out_meta->path_len = m[1];
    out_meta->body_len = m[2];
    out_meta->daemon_kind = m[3];
    out_path[m[1] < path_cap ? m[1] : (path_cap - 1)] = 0u;
    out_body[m[2] < body_cap ? m[2] : (body_cap - 1)] = 0u;
    return ok;
}

size_t cui3d_app_resolve_open_url(
    const cui3d_app_state_t *state,
    cui3d_host_effect_t fx,
    uint8_t *out_url,
    size_t out_cap
) {
    if (!state || !out_url || out_cap < 10) return 0u;
    coax_rv_t_Ui3dAppState sv = {&state->inner, 1};
    coax_t_Ui3dHostEffect cf;
    memcpy(&cf, &fx, sizeof(cf));
    coax_v_u8 uv = {out_url, (int64_t)(out_cap - 1)};
    uint32_t n = cui3d_desktop_app_resolve_open_url(sv, cf, uv);
    out_url[n < out_cap ? n : (out_cap - 1)] = 0u;
    return (size_t)n;
}

uint32_t cui3d_app_drain_daemon_effects(
    cui3d_app_state_t *state,
    cui3d_host_effect_t *out_effects,
    size_t effect_cap
) {
    if (!state || !out_effects || effect_cap == 0) return 0u;
    coax_v_t_Ui3dAppState sv = {&state->inner, 1};
    coax_v_t_Ui3dHostEffect ev = {(coax_t_Ui3dHostEffect *)out_effects, (int64_t)effect_cap};
    return cui3d_desktop_app_drain_daemon_effects(sv, ev);
}

void cui3d_app_set_sideload_path(
    cui3d_app_state_t *state,
    const uint8_t *path_utf8,
    size_t len
) {
    if (!state) return;
    coax_v_t_Ui3dAppState sv = {&state->inner, 1};
    coax_rv_u8 bv = {path_utf8, (path_utf8 && len > 0) ? (int64_t)len : 0};
    cui3d_desktop_app_set_sideload_path(sv, bv);
}
