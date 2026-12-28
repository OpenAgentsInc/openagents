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

_Static_assert(sizeof(cui3d_host_effect_t) == 48, "cui3d_host_effect_t == 48 B");
_Static_assert(sizeof(coax_t_Ui3dHostEffect) == 48, "coax_t_Ui3dHostEffect == 48 B");
_Static_assert(offsetof(cui3d_host_effect_t, id_hash) == offsetof(coax_t_Ui3dHostEffect, id_hash), "Ui3dHostEffect.id_hash offset");

_Static_assert(sizeof(cui3d_app_snapshot_t) == 128, "cui3d_app_snapshot_t == 128 B");
_Static_assert(sizeof(coax_t_Ui3dAppSnapshot) == 128, "coax_t_Ui3dAppSnapshot == 128 B");
_Static_assert(offsetof(cui3d_app_snapshot_t, reveal_anim) == offsetof(coax_t_Ui3dAppSnapshot, reveal_anim), "Ui3dAppSnapshot.reveal_anim offset");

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
    if ((size_t)offset >= 65536u) return 0;
    size_t avail = 65536u - (size_t)offset;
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
