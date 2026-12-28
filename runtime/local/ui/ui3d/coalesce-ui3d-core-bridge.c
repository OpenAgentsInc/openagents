// Firm reason: 6 (C11 ABI bridge exposing Coax Wave C8 UI3D tokens, concentric corners, zero-alloc frame emitter, and input router to Swift/C++/JNI hosts).
#include <stddef.h>
#include <string.h>
#include "coalesce-ui3d-core-bridge.h"

#if defined(CUI3D_CORE_GENERATED_HEADER)
#include CUI3D_CORE_GENERATED_HEADER
#elif defined(__has_include)
  #if __has_include("coalesce_ui3d_core.h")
    #include "coalesce_ui3d_core.h"
  #elif __has_include("c8_core.h")
    #include "c8_core.h"
  #else
    #error "Missing Coax-generated header (coalesce_ui3d_core.h or c8_core.h)"
  #endif
#else
  #include "coalesce_ui3d_core.h"
#endif

// ---- Compile-Time ABI Layout Locks ----

_Static_assert(sizeof(cui3d_core_v4_t) == 16, "cui3d_core_v4_t == 16 B");
_Static_assert(sizeof(coax_t_V4) == 16, "coax_t_V4 == 16 B");

_Static_assert(sizeof(cui3d_core_instance_t) == 96, "cui3d_core_instance_t == 96 B");
_Static_assert(sizeof(coax_t_Ui3dInstance) == 96, "coax_t_Ui3dInstance == 96 B");

_Static_assert(sizeof(cui3d_core_airlock_rect_t) == 32, "cui3d_core_airlock_rect_t == 32 B");
_Static_assert(sizeof(coax_t_InputAirlockRect) == 32, "coax_t_InputAirlockRect == 32 B");

_Static_assert(sizeof(cui3d_core_a11y_node_t) == 48, "cui3d_core_a11y_node_t == 48 B");
_Static_assert(sizeof(coax_t_A11yNodeRect) == 48, "coax_t_A11yNodeRect == 48 B");
_Static_assert(offsetof(cui3d_core_a11y_node_t, node_id) == offsetof(coax_t_A11yNodeRect, node_id), "A11yNodeRect.node_id offset");

_Static_assert(sizeof(cui3d_core_slab_header_t) == 64, "cui3d_core_slab_header_t == 64 B");
_Static_assert(sizeof(coax_t_GpuDrawSlabHeader) == 64, "coax_t_GpuDrawSlabHeader == 64 B");
_Static_assert(offsetof(cui3d_core_slab_header_t, input_airlock) == offsetof(coax_t_GpuDrawSlabHeader, input_airlock), "GpuDrawSlabHeader.input_airlock offset");

_Static_assert(sizeof(cui3d_palette_t) == 528, "cui3d_palette_t == 528 B");
_Static_assert(sizeof(coax_t_Ui3dPalette) == 528, "coax_t_Ui3dPalette == 528 B");
_Static_assert(offsetof(cui3d_palette_t, text_primary) == offsetof(coax_t_Ui3dPalette, text_primary), "Ui3dPalette.text_primary offset");
_Static_assert(offsetof(cui3d_palette_t, info) == offsetof(coax_t_Ui3dPalette, info), "Ui3dPalette.info offset");

_Static_assert(sizeof(cui3d_text_run_t) == 64, "cui3d_text_run_t == 64 B");
_Static_assert(sizeof(coax_t_Ui3dTextRun) == 64, "coax_t_Ui3dTextRun == 64 B");
_Static_assert(offsetof(cui3d_text_run_t, utf8_offset) == offsetof(coax_t_Ui3dTextRun, utf8_offset), "Ui3dTextRun.utf8_offset offset");
_Static_assert(offsetof(cui3d_text_run_t, clip_rect) == offsetof(coax_t_Ui3dTextRun, clip_rect), "Ui3dTextRun.clip_rect offset");
_Static_assert(offsetof(cui3d_text_run_t, color) == offsetof(coax_t_Ui3dTextRun, color), "Ui3dTextRun.color offset");
_Static_assert(offsetof(cui3d_text_run_t, style_id) == offsetof(coax_t_Ui3dTextRun, style_id), "Ui3dTextRun.style_id offset");
_Static_assert(offsetof(cui3d_text_run_t, pad1) == offsetof(coax_t_Ui3dTextRun, pad1), "Ui3dTextRun.pad1 offset");

_Static_assert(sizeof(cui3d_hit_rect_t) == 48, "cui3d_hit_rect_t == 48 B");
_Static_assert(sizeof(coax_t_Ui3dHitRect) == 48, "coax_t_Ui3dHitRect == 48 B");
_Static_assert(offsetof(cui3d_hit_rect_t, target_id_hash) == offsetof(coax_t_Ui3dHitRect, target_id_hash), "Ui3dHitRect.target_id_hash offset");
_Static_assert(offsetof(cui3d_hit_rect_t, target_kind) == offsetof(coax_t_Ui3dHitRect, target_kind), "Ui3dHitRect.target_kind offset");
_Static_assert(offsetof(cui3d_hit_rect_t, target_index) == offsetof(coax_t_Ui3dHitRect, target_index), "Ui3dHitRect.target_index offset");
_Static_assert(offsetof(cui3d_hit_rect_t, cursor_kind) == offsetof(coax_t_Ui3dHitRect, cursor_kind), "Ui3dHitRect.cursor_kind offset");
_Static_assert(offsetof(cui3d_hit_rect_t, a11y_role) == offsetof(coax_t_Ui3dHitRect, a11y_role), "Ui3dHitRect.a11y_role offset");
_Static_assert(offsetof(cui3d_hit_rect_t, label_offset) == offsetof(coax_t_Ui3dHitRect, label_offset), "Ui3dHitRect.label_offset offset");
_Static_assert(offsetof(cui3d_hit_rect_t, label_len) == offsetof(coax_t_Ui3dHitRect, label_len), "Ui3dHitRect.label_len offset");

_Static_assert(sizeof(cui3d_frame_cursors_t) == 32, "cui3d_frame_cursors_t == 32 B");
_Static_assert(sizeof(coax_t_Ui3dFrameCursors) == 32, "coax_t_Ui3dFrameCursors == 32 B");
_Static_assert(offsetof(cui3d_frame_cursors_t, utf8_bytes_used) == offsetof(coax_t_Ui3dFrameCursors, utf8_bytes_used), "Ui3dFrameCursors.utf8_bytes_used offset");
_Static_assert(offsetof(cui3d_frame_cursors_t, frame_seq) == offsetof(coax_t_Ui3dFrameCursors, frame_seq), "Ui3dFrameCursors.frame_seq offset");

_Static_assert(sizeof(cui3d_input_event_t) == 32, "cui3d_input_event_t == 32 B");
_Static_assert(offsetof(cui3d_input_event_t, x_pt) == 4, "cui3d_input_event_t.x_pt offset");
_Static_assert(offsetof(cui3d_input_event_t, delta_y_pt) == 12, "cui3d_input_event_t.delta_y_pt offset");
_Static_assert(offsetof(cui3d_input_event_t, viewport_w_pt) == 16, "cui3d_input_event_t.viewport_w_pt offset");
_Static_assert(offsetof(cui3d_input_event_t, key_code) == 24, "cui3d_input_event_t.key_code offset");
_Static_assert(offsetof(cui3d_input_event_t, modifiers) == 28, "cui3d_input_event_t.modifiers offset");

_Static_assert(sizeof(cui3d_ui_action_t) == 24, "cui3d_ui_action_t == 24 B");
_Static_assert(sizeof(coax_t_Ui3dAction) == 24, "coax_t_Ui3dAction == 24 B");
_Static_assert(offsetof(cui3d_ui_action_t, index_arg) == offsetof(coax_t_Ui3dAction, index_arg), "Ui3dAction.index_arg offset");
_Static_assert(offsetof(cui3d_ui_action_t, cursor_kind) == offsetof(coax_t_Ui3dAction, cursor_kind), "Ui3dAction.cursor_kind offset");
_Static_assert(offsetof(cui3d_ui_action_t, flags) == offsetof(coax_t_Ui3dAction, flags), "Ui3dAction.flags offset");
_Static_assert(offsetof(cui3d_ui_action_t, id_hash) == offsetof(coax_t_Ui3dAction, id_hash), "Ui3dAction.id_hash offset");

static inline coax_t_V4 cui3d_to_coax_v4(cui3d_core_v4_t v) {
    return (coax_t_V4){v.x, v.y, v.z, v.w};
}

static inline cui3d_core_v4_t cui3d_from_coax_v4(coax_t_V4 v) {
    return (cui3d_core_v4_t){v.x, v.y, v.z, v.w};
}

const char *cui3d_bridge_core_schema_id(void) {
    return cui3d_core_schema_id().data;
}

cui3d_palette_t cui3d_bridge_palette(uint32_t theme_code) {
    coax_t_Ui3dPalette p = cui3d_core_palette(theme_code);
    cui3d_palette_t out;
    memcpy(&out, &p, sizeof(out));
    return out;
}

cui3d_core_v4_t cui3d_bridge_with_alpha(cui3d_core_v4_t c, float alpha) {
    return cui3d_from_coax_v4(cui3d_core_with_alpha(cui3d_to_coax_v4(c), alpha));
}

cui3d_core_v4_t cui3d_bridge_syntax_color(uint32_t kind, float alpha) {
    return cui3d_from_coax_v4(cui3d_core_syntax_color(kind, alpha));
}

cui3d_core_v4_t cui3d_bridge_urgency_color(uint32_t urgency, float alpha) {
    return cui3d_from_coax_v4(cui3d_core_urgency_color(urgency, alpha));
}

float cui3d_bridge_rel_luminance(cui3d_core_v4_t rgb) {
    return cui3d_core_rel_luminance(cui3d_to_coax_v4(rgb));
}

float cui3d_bridge_contrast_ratio(cui3d_core_v4_t fg, cui3d_core_v4_t bg) {
    return cui3d_core_contrast_ratio(cui3d_to_coax_v4(fg), cui3d_to_coax_v4(bg));
}

float cui3d_bridge_control_nest(float outer_radius_pt, float inset_pt, float border_pt) {
    return cui3d_core_control_nest(outer_radius_pt, inset_pt, border_pt);
}

float cui3d_bridge_control_contain_radius(float outer_radius_pt, float inset_pt, float border_pt, float fallback_pt) {
    return cui3d_core_control_contain_radius(outer_radius_pt, inset_pt, border_pt, fallback_pt);
}

float cui3d_bridge_motion_sidebar_rate(float width_pt) {
    return cui3d_core_motion_sidebar_rate(width_pt);
}

float cui3d_bridge_motion_exp_step(float cur, float target, float rate, float dt, uint32_t reduced_motion) {
    return cui3d_core_motion_exp_step(cur, target, rate, dt, reduced_motion);
}

void cui3d_bridge_frame_begin(
    cui3d_frame_cursors_t *cur,
    cui3d_core_slab_header_t *hdr,
    uint32_t frame_seq,
    uint32_t dirty_flags
) {
    coax_v_t_Ui3dFrameCursors cv = {(coax_t_Ui3dFrameCursors *)cur, cur ? 1 : 0};
    coax_v_t_GpuDrawSlabHeader hv = {(coax_t_GpuDrawSlabHeader *)hdr, hdr ? 1 : 0};
    cui3d_core_frame_begin(cv, hv, frame_seq, dirty_flags);
}

bool cui3d_bridge_emit_slab(
    cui3d_frame_cursors_t *cur,
    cui3d_core_slab_header_t *hdr,
    cui3d_core_instance_t *slabs,
    size_t slab_cap,
    cui3d_core_instance_t inst
) {
    if (!cur || !hdr || !slabs || slab_cap == 0) {
        return false;
    }
    coax_t_Ui3dInstance ci;
    memcpy(&ci, &inst, sizeof(ci));
    coax_v_t_Ui3dFrameCursors cv = {(coax_t_Ui3dFrameCursors *)cur, 1};
    coax_v_t_GpuDrawSlabHeader hv = {(coax_t_GpuDrawSlabHeader *)hdr, 1};
    coax_v_t_Ui3dInstance sv = {(coax_t_Ui3dInstance *)slabs, (int64_t)slab_cap};
    return cui3d_core_emit_slab(cv, hv, sv, ci);
}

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
) {
    if (!cur || !runs || run_cap == 0 || (text_len > 0 && (!utf8_buf || !text))) {
        return false;
    }
    coax_v_t_Ui3dFrameCursors cv = {(coax_t_Ui3dFrameCursors *)cur, 1};
    coax_v_t_Ui3dTextRun rv = {(coax_t_Ui3dTextRun *)runs, (int64_t)run_cap};
    coax_v_u8 uv = {utf8_buf, (int64_t)utf8_cap};
    coax_rv_u8 tv = {(const uint8_t *)text, (int64_t)text_len};
    return cui3d_core_emit_text_run(
        cv, rv, uv,
        x_pt, baseline_y_pt,
        cui3d_to_coax_v4(clip_rect),
        cui3d_to_coax_v4(color),
        style_id, flags, tv
    );
}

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
) {
    if (!cur || !hits || hit_cap == 0 || !a11y || a11y_cap == 0 || !hdr) {
        return false;
    }
    if (label_len > 0 && (!utf8_buf || !label)) {
        return false;
    }
    coax_v_t_Ui3dFrameCursors cv = {(coax_t_Ui3dFrameCursors *)cur, 1};
    coax_v_t_Ui3dHitRect htv = {(coax_t_Ui3dHitRect *)hits, (int64_t)hit_cap};
    coax_v_t_A11yNodeRect av = {(coax_t_A11yNodeRect *)a11y, (int64_t)a11y_cap};
    coax_v_t_GpuDrawSlabHeader hdv = {(coax_t_GpuDrawSlabHeader *)hdr, 1};
    coax_v_u8 uv = {utf8_buf, (int64_t)utf8_cap};
    coax_rv_u8 lv = {(const uint8_t *)label, (int64_t)label_len};
    return cui3d_core_emit_hit(
        cv, htv, av, hdv, uv,
        cui3d_to_coax_v4(rect),
        target_kind, target_index, target_id_hash, cursor_kind, a11y_role, lv
    );
}

int32_t cui3d_bridge_hit_test_point(
    const cui3d_hit_rect_t *hits,
    size_t hit_cap,
    uint32_t hit_count,
    float px,
    float py,
    float pad_pt
) {
    if (!hits || hit_cap == 0 || hit_count == 0) {
        return -1;
    }
    coax_rv_t_Ui3dHitRect htv = {(const coax_t_Ui3dHitRect *)hits, (int64_t)hit_cap};
    return cui3d_core_hit_test_point(htv, hit_count, px, py, pad_pt);
}

uint64_t cui3d_bridge_fnv1a_64(const void *bytes, size_t len) {
    coax_rv_u8 bv = {(const uint8_t *)bytes, bytes ? (int64_t)len : 0};
    return cui3d_core_fnv1a_64(bv);
}

cui3d_core_v4_t cui3d_bridge_scroll_bubble_step(
    float inner_scroll,
    float inner_max,
    float outer_scroll,
    float outer_max,
    float delta_y
) {
    return cui3d_from_coax_v4(
        cui3d_core_scroll_bubble_step(inner_scroll, inner_max, outer_scroll, outer_max, delta_y)
    );
}

cui3d_ui_action_t cui3d_bridge_dispatch_hit_action(cui3d_hit_rect_t hit, uint32_t event_kind) {
    coax_t_Ui3dHitRect ch;
    memcpy(&ch, &hit, sizeof(ch));
    coax_t_Ui3dAction a = cui3d_core_dispatch_hit_action(ch, event_kind);
    cui3d_ui_action_t out;
    memcpy(&out, &a, sizeof(out));
    return out;
}

static size_t cui3d_utf8_prev_boundary(const char *s, size_t pos) {
    while (pos > 0 && (((unsigned char)s[pos] & 0xC0u) == 0x80u)) {
        pos--;
    }
    return pos;
}

size_t cui3d_bridge_truncate_utf8(
    const char *utf8,
    size_t len,
    float max_width_pt,
    uint32_t style_id,
    cui3d_measure_text_fn measure_fn,
    void *measure_ctx,
    char *out_buf,
    size_t out_cap
) {
    if (!out_buf || out_cap == 0) {
        return 0;
    }
    out_buf[0] = '\0';
    if (!utf8 || len == 0 || max_width_pt <= 0.0f) {
        return 0;
    }

    size_t max_copy = out_cap - 1;
    if (!measure_fn) {
        size_t copy_len = (len < max_copy) ? len : cui3d_utf8_prev_boundary(utf8, max_copy);
        if (copy_len > 0) {
            memcpy(out_buf, utf8, copy_len);
        }
        out_buf[copy_len] = '\0';
        return copy_len;
    }

    if (measure_fn(measure_ctx, utf8, len, style_id) <= max_width_pt) {
        size_t copy_len = (len < max_copy) ? len : cui3d_utf8_prev_boundary(utf8, max_copy);
        if (copy_len > 0) {
            memcpy(out_buf, utf8, copy_len);
        }
        out_buf[copy_len] = '\0';
        return copy_len;
    }

    // UTF-8 horizontal ellipsis U+2026: 0xE2 0x80 0xA6 (3 bytes)
    static const char k_ellipsis[3] = {(char)0xE2, (char)0x80, (char)0xA6};
    const size_t ell_len = 3;
    if (max_copy < ell_len) {
        return 0;
    }
    float ell_w = measure_fn(measure_ctx, k_ellipsis, ell_len, style_id);
    if (ell_w > max_width_pt) {
        return 0;
    }

    float avail_w = max_width_pt - ell_w;
    size_t hi = (len < (max_copy - ell_len)) ? len : cui3d_utf8_prev_boundary(utf8, max_copy - ell_len);
    size_t lo = 0;
    size_t best = 0;

    while (lo <= hi) {
        size_t mid = lo + (hi - lo) / 2;
        size_t b = cui3d_utf8_prev_boundary(utf8, mid);
        float w = (b == 0) ? 0.0f : measure_fn(measure_ctx, utf8, b, style_id);
        if (w <= avail_w) {
            best = b;
            size_t next_cp = mid + 1;
            while (next_cp < hi && (((unsigned char)utf8[next_cp] & 0xC0u) == 0x80u)) {
                next_cp++;
            }
            if (next_cp <= lo) {
                break;
            }
            lo = next_cp;
        } else {
            if (b == 0) {
                break;
            }
            hi = b - 1;
        }
    }

    // Trim trailing ASCII spaces before ellipsis for clean HUD labels
    while (best > 0 && utf8[best - 1] == ' ') {
        best--;
    }

    if (best > 0) {
        memcpy(out_buf, utf8, best);
    }
    memcpy(out_buf + best, k_ellipsis, ell_len);
    size_t total = best + ell_len;
    out_buf[total] = '\0';
    return total;
}
