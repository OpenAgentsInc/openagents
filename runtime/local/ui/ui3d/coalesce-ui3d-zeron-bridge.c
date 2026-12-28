// Firm reason: 6 (C11 ABI bridge exposing Wave C11 Zeron ZGX Coax UI3D components: Command Palette, File Tree, Diff Viewer, Split Panes, and Dual-Channel Tail Streaming).
#include <stddef.h>
#include <string.h>
#include "coalesce-ui3d-zeron-bridge.h"

#if defined(CUI3D_ZERON_GENERATED_HEADER)
#include CUI3D_ZERON_GENERATED_HEADER
#elif defined(__has_include)
  #if __has_include("coalesce_ui3d_zeron.h")
    #include "coalesce_ui3d_zeron.h"
  #elif __has_include("c11_zeron.h")
    #include "c11_zeron.h"
  #else
    #error "Missing Coax-generated header (coalesce_ui3d_zeron.h or c11_zeron.h)"
  #endif
#else
  #include "coalesce_ui3d_zeron.h"
#endif

// ---- Compile-Time ABI Layout Locks ----

_Static_assert(sizeof(cui3d_core_v4_t) == 16 && sizeof(coax_t_V4) == 16, "V4 == 16 B");
_Static_assert(sizeof(cui3d_palette_t) == 528 && sizeof(coax_t_Ui3dPalette) == 528, "Ui3dPalette == 528 B");
_Static_assert(sizeof(cui3d_core_instance_t) == 96 && sizeof(coax_t_Ui3dInstance) == 96, "Ui3dInstance == 96 B");
_Static_assert(sizeof(cui3d_core_airlock_rect_t) == 32 && sizeof(coax_t_InputAirlockRect) == 32, "InputAirlockRect == 32 B");
_Static_assert(sizeof(cui3d_core_slab_header_t) == 64 && sizeof(coax_t_GpuDrawSlabHeader) == 64, "GpuDrawSlabHeader == 64 B");
_Static_assert(sizeof(cui3d_text_run_t) == 64 && sizeof(coax_t_Ui3dTextRun) == 64, "Ui3dTextRun == 64 B");
_Static_assert(sizeof(cui3d_hit_rect_t) == 48 && sizeof(coax_t_Ui3dHitRect) == 48, "Ui3dHitRect == 48 B");
_Static_assert(sizeof(cui3d_core_a11y_node_t) == 48 && sizeof(coax_t_A11yNodeRect) == 48, "A11yNodeRect == 48 B");
_Static_assert(sizeof(cui3d_frame_cursors_t) == 32 && sizeof(coax_t_Ui3dFrameCursors) == 32, "Ui3dFrameCursors == 32 B");

_Static_assert(sizeof(cui3d_file_tree_entry_t) == 32, "cui3d_file_tree_entry_t == 32 B");
_Static_assert(sizeof(coax_t_FileTreeEntry) == 32, "coax_t_FileTreeEntry == 32 B");
_Static_assert(offsetof(cui3d_file_tree_entry_t, parent_index) == offsetof(coax_t_FileTreeEntry, parent_index), "FileTreeEntry.parent_index");
_Static_assert(offsetof(cui3d_file_tree_entry_t, rollup_status) == offsetof(coax_t_FileTreeEntry, rollup_status), "FileTreeEntry.rollup_status");
_Static_assert(offsetof(cui3d_file_tree_entry_t, name_hash) == offsetof(coax_t_FileTreeEntry, name_hash), "FileTreeEntry.name_hash");

_Static_assert(sizeof(cui3d_diff_row_spec_t) == 32, "cui3d_diff_row_spec_t == 32 B");
_Static_assert(sizeof(coax_t_DiffRowSpec) == 32, "coax_t_DiffRowSpec == 32 B");
_Static_assert(offsetof(cui3d_diff_row_spec_t, file_index) == offsetof(coax_t_DiffRowSpec, file_index), "DiffRowSpec.file_index");
_Static_assert(offsetof(cui3d_diff_row_spec_t, height_px) == offsetof(coax_t_DiffRowSpec, height_px), "DiffRowSpec.height_px");
_Static_assert(offsetof(cui3d_diff_row_spec_t, flags) == offsetof(coax_t_DiffRowSpec, flags), "DiffRowSpec.flags");

_Static_assert(sizeof(cui3d_split_node_t) == 32, "cui3d_split_node_t == 32 B");
_Static_assert(sizeof(coax_t_SplitNode) == 32, "coax_t_SplitNode == 32 B");
_Static_assert(offsetof(cui3d_split_node_t, left_child) == offsetof(coax_t_SplitNode, left_child), "SplitNode.left_child");
_Static_assert(offsetof(cui3d_split_node_t, ratio) == offsetof(coax_t_SplitNode, ratio), "SplitNode.ratio");
_Static_assert(offsetof(cui3d_split_node_t, session_slot) == offsetof(coax_t_SplitNode, session_slot), "SplitNode.session_slot");

_Static_assert(sizeof(cui3d_split_pane_rect_t) == 32, "cui3d_split_pane_rect_t == 32 B");
_Static_assert(sizeof(coax_t_SplitPaneRect) == 32, "coax_t_SplitPaneRect == 32 B");
_Static_assert(offsetof(cui3d_split_pane_rect_t, pane_id) == offsetof(coax_t_SplitPaneRect, pane_id), "SplitPaneRect.pane_id");
_Static_assert(offsetof(cui3d_split_pane_rect_t, focused) == offsetof(coax_t_SplitPaneRect, focused), "SplitPaneRect.focused");

_Static_assert(sizeof(cui3d_split_sash_rect_t) == 32, "cui3d_split_sash_rect_t == 32 B");
_Static_assert(sizeof(coax_t_SplitSashRect) == 32, "coax_t_SplitSashRect == 32 B");
_Static_assert(offsetof(cui3d_split_sash_rect_t, node_index) == offsetof(coax_t_SplitSashRect, node_index), "SplitSashRect.node_index");
_Static_assert(offsetof(cui3d_split_sash_rect_t, ratio) == offsetof(coax_t_SplitSashRect, ratio), "SplitSashRect.ratio");

_Static_assert(sizeof(cui3d_tail_stream_state_t) == 48, "cui3d_tail_stream_state_t == 48 B");
_Static_assert(sizeof(coax_t_TailStreamState) == 48, "coax_t_TailStreamState == 48 B");
_Static_assert(offsetof(cui3d_tail_stream_state_t, tail_fenwick_updates) == offsetof(coax_t_TailStreamState, tail_fenwick_updates), "TailStreamState.tail_fenwick_updates");
_Static_assert(offsetof(cui3d_tail_stream_state_t, full_relayout_count) == offsetof(coax_t_TailStreamState, full_relayout_count), "TailStreamState.full_relayout_count");
_Static_assert(offsetof(cui3d_tail_stream_state_t, folded_turn_count) == offsetof(coax_t_TailStreamState, folded_turn_count), "TailStreamState.folded_turn_count");
_Static_assert(offsetof(cui3d_tail_stream_state_t, scroll_follow) == offsetof(coax_t_TailStreamState, scroll_follow), "TailStreamState.scroll_follow");

static inline coax_t_V4 zeron_to_v4(cui3d_core_v4_t v) {
    return (coax_t_V4){v.x, v.y, v.z, v.w};
}

static inline cui3d_core_v4_t zeron_from_v4(coax_t_V4 v) {
    return (cui3d_core_v4_t){v.x, v.y, v.z, v.w};
}

static inline coax_t_Ui3dPalette zeron_to_pal(cui3d_palette_t pal) {
    coax_t_Ui3dPalette cp;
    memcpy(&cp, &pal, sizeof(cp));
    return cp;
}

const char *cui3d_zeron_bridge_schema_id(void) {
    return cui3d_zeron_schema_id().data;
}

// ---- Command Palette ----

int32_t cui3d_zeron_bridge_cmd_fuzzy_score(const char *query, size_t query_len, const char *label, size_t label_len) {
    coax_rv_u8 qv = {(const uint8_t *)query, query ? (int64_t)query_len : 0};
    coax_rv_u8 lv = {(const uint8_t *)label, label ? (int64_t)label_len : 0};
    return cui3d_zeron_cmd_fuzzy_score(qv, lv);
}

int32_t cui3d_zeron_bridge_cmd_step_selection(int32_t cur, int32_t count, int32_t delta) {
    return cui3d_zeron_cmd_step_selection(cur, count, delta);
}

cui3d_core_v4_t cui3d_zeron_bridge_cmd_modal_rect(float vw, float vh, uint32_t visible_rows) {
    return zeron_from_v4(cui3d_zeron_cmd_modal_rect(vw, vh, visible_rows));
}

cui3d_core_airlock_rect_t cui3d_zeron_bridge_cmd_airlock_rect(cui3d_core_v4_t modal_rect, uint32_t active) {
    coax_t_InputAirlockRect r = cui3d_zeron_cmd_airlock_rect(zeron_to_v4(modal_rect), active);
    cui3d_core_airlock_rect_t out;
    memcpy(&out, &r, sizeof(out));
    return out;
}

bool cui3d_zeron_bridge_cmd_emit_frame(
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
    uint32_t active_scope,
    uint32_t visible_rows,
    const char *query,
    size_t query_len
) {
    if (!cur || !hdr || !slabs || !runs || !hits || !a11y || !utf8_buf) {
        return false;
    }
    coax_v_t_Ui3dFrameCursors cv = {(coax_t_Ui3dFrameCursors *)cur, 1};
    coax_v_t_GpuDrawSlabHeader hv = {(coax_t_GpuDrawSlabHeader *)hdr, 1};
    coax_v_t_Ui3dInstance sv = {(coax_t_Ui3dInstance *)slabs, (int64_t)slab_cap};
    coax_v_t_Ui3dTextRun rv = {(coax_t_Ui3dTextRun *)runs, (int64_t)run_cap};
    coax_v_t_Ui3dHitRect htv = {(coax_t_Ui3dHitRect *)hits, (int64_t)hit_cap};
    coax_v_t_A11yNodeRect av = {(coax_t_A11yNodeRect *)a11y, (int64_t)a11y_cap};
    coax_v_u8 uv = {utf8_buf, (int64_t)utf8_cap};
    coax_rv_u8 qv = {(const uint8_t *)query, query ? (int64_t)query_len : 0};
    return cui3d_zeron_cmd_emit_frame(
        cv, hv, sv, rv, htv, av, uv,
        zeron_to_pal(pal), vw, vh, active_scope, visible_rows, qv
    );
}

bool cui3d_zeron_bridge_cmd_emit_row(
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
    cui3d_core_v4_t modal_rect,
    uint32_t row_index,
    uint32_t selected,
    const char *label,
    size_t label_len,
    const char *shortcut,
    size_t shortcut_len,
    uint64_t action_hash
) {
    if (!cur || !hdr || !slabs || !runs || !hits || !a11y || !utf8_buf) {
        return false;
    }
    coax_v_t_Ui3dFrameCursors cv = {(coax_t_Ui3dFrameCursors *)cur, 1};
    coax_v_t_GpuDrawSlabHeader hv = {(coax_t_GpuDrawSlabHeader *)hdr, 1};
    coax_v_t_Ui3dInstance sv = {(coax_t_Ui3dInstance *)slabs, (int64_t)slab_cap};
    coax_v_t_Ui3dTextRun rv = {(coax_t_Ui3dTextRun *)runs, (int64_t)run_cap};
    coax_v_t_Ui3dHitRect htv = {(coax_t_Ui3dHitRect *)hits, (int64_t)hit_cap};
    coax_v_t_A11yNodeRect av = {(coax_t_A11yNodeRect *)a11y, (int64_t)a11y_cap};
    coax_v_u8 uv = {utf8_buf, (int64_t)utf8_cap};
    coax_rv_u8 lv = {(const uint8_t *)label, label ? (int64_t)label_len : 0};
    coax_rv_u8 scv = {(const uint8_t *)shortcut, shortcut ? (int64_t)shortcut_len : 0};
    return cui3d_zeron_cmd_emit_row(
        cv, hv, sv, rv, htv, av, uv,
        zeron_to_pal(pal), zeron_to_v4(modal_rect), row_index, selected, lv, scv, action_hash
    );
}

// ---- File Tree ----

void cui3d_zeron_bridge_ft_rollup_status(cui3d_file_tree_entry_t *entries, size_t entry_cap, uint32_t count) {
    if (!entries || entry_cap == 0) {
        return;
    }
    coax_v_t_FileTreeEntry ev = {(coax_t_FileTreeEntry *)entries, (int64_t)entry_cap};
    cui3d_zeron_ft_rollup_status(ev, count);
}

uint32_t cui3d_zeron_bridge_ft_visible_count(const cui3d_file_tree_entry_t *entries, size_t entry_cap, uint32_t count) {
    if (!entries || entry_cap == 0) {
        return 0;
    }
    coax_rv_t_FileTreeEntry ev = {(const coax_t_FileTreeEntry *)entries, (int64_t)entry_cap};
    return cui3d_zeron_ft_visible_count(ev, count);
}

int32_t cui3d_zeron_bridge_ft_nth_visible(const cui3d_file_tree_entry_t *entries, size_t entry_cap, uint32_t count, uint32_t visible_rank) {
    if (!entries || entry_cap == 0) {
        return -1;
    }
    coax_rv_t_FileTreeEntry ev = {(const coax_t_FileTreeEntry *)entries, (int64_t)entry_cap};
    return cui3d_zeron_ft_nth_visible(ev, count, visible_rank);
}

uint32_t cui3d_zeron_bridge_ft_sticky_ancestors(
    const cui3d_file_tree_entry_t *entries,
    size_t entry_cap,
    uint32_t count,
    float scroll_y,
    int32_t *out_indices,
    size_t out_cap
) {
    if (!entries || entry_cap == 0 || !out_indices || out_cap == 0) {
        return 0;
    }
    coax_rv_t_FileTreeEntry ev = {(const coax_t_FileTreeEntry *)entries, (int64_t)entry_cap};
    coax_v_s32 ov = {out_indices, (int64_t)out_cap};
    return cui3d_zeron_ft_sticky_ancestors(ev, count, scroll_y, ov);
}

bool cui3d_zeron_bridge_ft_typeahead_should_reset(float elapsed_ms) {
    return cui3d_zeron_ft_typeahead_should_reset(elapsed_ms);
}

bool cui3d_zeron_bridge_ft_prefix_match(const char *prefix, size_t prefix_len, const char *name, size_t name_len) {
    coax_rv_u8 pv = {(const uint8_t *)prefix, prefix ? (int64_t)prefix_len : 0};
    coax_rv_u8 nv = {(const uint8_t *)name, name ? (int64_t)name_len : 0};
    return cui3d_zeron_ft_prefix_match(pv, nv);
}

bool cui3d_zeron_bridge_ft_emit_row(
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
    cui3d_file_tree_entry_t entry,
    int32_t row_index,
    float x_pt,
    float y_pt,
    float width_pt,
    cui3d_core_v4_t clip_rect,
    uint32_t selected,
    const char *name,
    size_t name_len
) {
    if (!cur || !hdr || !slabs || !runs || !hits || !a11y || !utf8_buf) {
        return false;
    }
    coax_t_FileTreeEntry ce;
    memcpy(&ce, &entry, sizeof(ce));
    coax_v_t_Ui3dFrameCursors cv = {(coax_t_Ui3dFrameCursors *)cur, 1};
    coax_v_t_GpuDrawSlabHeader hv = {(coax_t_GpuDrawSlabHeader *)hdr, 1};
    coax_v_t_Ui3dInstance sv = {(coax_t_Ui3dInstance *)slabs, (int64_t)slab_cap};
    coax_v_t_Ui3dTextRun rv = {(coax_t_Ui3dTextRun *)runs, (int64_t)run_cap};
    coax_v_t_Ui3dHitRect htv = {(coax_t_Ui3dHitRect *)hits, (int64_t)hit_cap};
    coax_v_t_A11yNodeRect av = {(coax_t_A11yNodeRect *)a11y, (int64_t)a11y_cap};
    coax_v_u8 uv = {utf8_buf, (int64_t)utf8_cap};
    coax_rv_u8 nv = {(const uint8_t *)name, name ? (int64_t)name_len : 0};
    return cui3d_zeron_ft_emit_row(
        cv, hv, sv, rv, htv, av, uv,
        zeron_to_pal(pal), ce, row_index, x_pt, y_pt, width_pt, zeron_to_v4(clip_rect), selected, nv
    );
}

// ---- Diff Viewer ----

void cui3d_zeron_bridge_diff_set_row(
    int64_t *tree,
    size_t tree_len,
    int64_t *heights,
    size_t heights_len,
    uint32_t row_count,
    uint32_t row_idx_0based,
    uint32_t height_px
) {
    if (!tree || !heights) {
        return;
    }
    coax_v_s64 tv = {tree, (int64_t)tree_len};
    coax_v_s64 hv = {heights, (int64_t)heights_len};
    cui3d_zeron_diff_set_row(tv, hv, row_count, row_idx_0based, height_px);
}

int32_t cui3d_zeron_bridge_diff_first_visible(const int64_t *tree, size_t tree_len, uint32_t row_count, int64_t scroll_top_px) {
    if (!tree || tree_len == 0) {
        return -1;
    }
    coax_rv_s64 tv = {tree, (int64_t)tree_len};
    return cui3d_zeron_diff_first_visible(tv, row_count, scroll_top_px);
}

int64_t cui3d_zeron_bridge_diff_total_height(const int64_t *tree, size_t tree_len, uint32_t row_count) {
    if (!tree || tree_len == 0) {
        return 0;
    }
    coax_rv_s64 tv = {tree, (int64_t)tree_len};
    return cui3d_zeron_diff_total_height(tv, row_count);
}

int32_t cui3d_zeron_bridge_diff_sticky_header(const cui3d_diff_row_spec_t *rows, size_t row_cap, uint32_t row_count, int32_t first_visible_idx) {
    if (!rows || row_cap == 0) {
        return -1;
    }
    coax_rv_t_DiffRowSpec rv = {(const coax_t_DiffRowSpec *)rows, (int64_t)row_cap};
    return cui3d_zeron_diff_sticky_header(rv, row_count, first_visible_idx);
}

cui3d_core_v4_t cui3d_zeron_bridge_diff_column_rects(float x, float w, uint32_t mode) {
    return zeron_from_v4(cui3d_zeron_diff_column_rects(x, w, mode));
}

bool cui3d_zeron_bridge_diff_emit_header(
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
    cui3d_core_v4_t rect,
    uint32_t mode,
    const char *file_path,
    size_t file_path_len,
    const char *stats_label,
    size_t stats_label_len
) {
    if (!cur || !hdr || !slabs || !runs || !hits || !a11y || !utf8_buf) {
        return false;
    }
    coax_v_t_Ui3dFrameCursors cv = {(coax_t_Ui3dFrameCursors *)cur, 1};
    coax_v_t_GpuDrawSlabHeader hv = {(coax_t_GpuDrawSlabHeader *)hdr, 1};
    coax_v_t_Ui3dInstance sv = {(coax_t_Ui3dInstance *)slabs, (int64_t)slab_cap};
    coax_v_t_Ui3dTextRun rv = {(coax_t_Ui3dTextRun *)runs, (int64_t)run_cap};
    coax_v_t_Ui3dHitRect htv = {(coax_t_Ui3dHitRect *)hits, (int64_t)hit_cap};
    coax_v_t_A11yNodeRect av = {(coax_t_A11yNodeRect *)a11y, (int64_t)a11y_cap};
    coax_v_u8 uv = {utf8_buf, (int64_t)utf8_cap};
    coax_rv_u8 fpv = {(const uint8_t *)file_path, file_path ? (int64_t)file_path_len : 0};
    coax_rv_u8 stv = {(const uint8_t *)stats_label, stats_label ? (int64_t)stats_label_len : 0};
    return cui3d_zeron_diff_emit_header(
        cv, hv, sv, rv, htv, av, uv,
        zeron_to_pal(pal), zeron_to_v4(rect), mode, fpv, stv
    );
}

bool cui3d_zeron_bridge_diff_emit_row(
    cui3d_frame_cursors_t *cur,
    cui3d_core_slab_header_t *hdr,
    cui3d_core_instance_t *slabs,
    size_t slab_cap,
    cui3d_text_run_t *runs,
    size_t run_cap,
    uint8_t *utf8_buf,
    size_t utf8_cap,
    cui3d_palette_t pal,
    cui3d_diff_row_spec_t row,
    float x_pt,
    float y_pt,
    float width_pt,
    cui3d_core_v4_t clip_rect,
    uint32_t mode,
    const char *line_num_text,
    size_t line_num_len,
    const char *code_text,
    size_t code_len
) {
    if (!cur || !hdr || !slabs || !runs || !utf8_buf) {
        return false;
    }
    coax_t_DiffRowSpec cr;
    memcpy(&cr, &row, sizeof(cr));
    coax_v_t_Ui3dFrameCursors cv = {(coax_t_Ui3dFrameCursors *)cur, 1};
    coax_v_t_GpuDrawSlabHeader hv = {(coax_t_GpuDrawSlabHeader *)hdr, 1};
    coax_v_t_Ui3dInstance sv = {(coax_t_Ui3dInstance *)slabs, (int64_t)slab_cap};
    coax_v_t_Ui3dTextRun rv = {(coax_t_Ui3dTextRun *)runs, (int64_t)run_cap};
    coax_v_u8 uv = {utf8_buf, (int64_t)utf8_cap};
    coax_rv_u8 lnv = {(const uint8_t *)line_num_text, line_num_text ? (int64_t)line_num_len : 0};
    coax_rv_u8 cdv = {(const uint8_t *)code_text, code_text ? (int64_t)code_len : 0};
    return cui3d_zeron_diff_emit_row(
        cv, hv, sv, rv, uv,
        zeron_to_pal(pal), cr, x_pt, y_pt, width_pt, zeron_to_v4(clip_rect), mode, lnv, cdv
    );
}

// ---- Split Panes ----

float cui3d_zeron_bridge_split_clamp_ratio(float ratio) {
    return cui3d_zeron_split_clamp_ratio(ratio);
}

float cui3d_zeron_bridge_split_drag_ratio(float parent_origin, float parent_extent, float pointer_pos) {
    return cui3d_zeron_split_drag_ratio(parent_origin, parent_extent, pointer_pos);
}

uint32_t cui3d_zeron_bridge_split_compute_rects(
    const cui3d_split_node_t *nodes,
    size_t node_cap,
    uint32_t node_count,
    int32_t root_index,
    cui3d_core_v4_t viewport,
    uint32_t focused_pane_id,
    cui3d_split_pane_rect_t *out_panes,
    size_t out_pane_cap,
    cui3d_split_sash_rect_t *out_sashes,
    size_t out_sash_cap,
    uint32_t *out_sash_count
) {
    if (!nodes || node_cap == 0 || !out_panes || out_pane_cap == 0) {
        if (out_sash_count) {
            *out_sash_count = 0;
        }
        return 0;
    }
    coax_rv_t_SplitNode nv = {(const coax_t_SplitNode *)nodes, (int64_t)node_cap};
    coax_v_t_SplitPaneRect pv = {(coax_t_SplitPaneRect *)out_panes, (int64_t)out_pane_cap};
    coax_v_t_SplitSashRect sv = {(coax_t_SplitSashRect *)out_sashes, out_sashes ? (int64_t)out_sash_cap : 0};
    coax_v_u32 scv = {out_sash_count, out_sash_count ? 1 : 0};
    return cui3d_zeron_split_compute_rects(
        nv, node_count, root_index, zeron_to_v4(viewport), focused_pane_id, pv, sv, scv
    );
}

bool cui3d_zeron_bridge_split_emit_chrome(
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
    const cui3d_split_pane_rect_t *panes,
    size_t pane_cap,
    uint32_t pane_count,
    const cui3d_split_sash_rect_t *sashes,
    size_t sash_cap,
    uint32_t sash_count,
    int32_t hovered_sash_node,
    cui3d_core_v4_t clip_rect
) {
    if (!cur || !hdr || !slabs || !hits || !a11y || !utf8_buf) {
        return false;
    }
    coax_v_t_Ui3dFrameCursors cv = {(coax_t_Ui3dFrameCursors *)cur, 1};
    coax_v_t_GpuDrawSlabHeader hv = {(coax_t_GpuDrawSlabHeader *)hdr, 1};
    coax_v_t_Ui3dInstance sv = {(coax_t_Ui3dInstance *)slabs, (int64_t)slab_cap};
    coax_v_t_Ui3dHitRect htv = {(coax_t_Ui3dHitRect *)hits, (int64_t)hit_cap};
    coax_v_t_A11yNodeRect av = {(coax_t_A11yNodeRect *)a11y, (int64_t)a11y_cap};
    coax_v_u8 uv = {utf8_buf, (int64_t)utf8_cap};
    coax_rv_t_SplitPaneRect pv = {(const coax_t_SplitPaneRect *)panes, panes ? (int64_t)pane_cap : 0};
    coax_rv_t_SplitSashRect shv = {(const coax_t_SplitSashRect *)sashes, sashes ? (int64_t)sash_cap : 0};
    return cui3d_zeron_split_emit_chrome(
        cv, hv, sv, htv, av, uv,
        zeron_to_pal(pal), pv, pane_count, shv, sash_count, hovered_sash_node, zeron_to_v4(clip_rect)
    );
}

// ---- Dual-Channel Tail Streaming ----

void cui3d_zeron_bridge_tail_init(
    cui3d_tail_stream_state_t *st,
    int64_t *tree,
    size_t tree_len,
    int64_t *heights,
    size_t heights_len,
    uint32_t capacity,
    uint32_t window_size
) {
    if (!st || !tree || !heights) {
        return;
    }
    coax_v_t_TailStreamState sv = {(coax_t_TailStreamState *)st, 1};
    coax_v_s64 tv = {tree, (int64_t)tree_len};
    coax_v_s64 hv = {heights, (int64_t)heights_len};
    cui3d_zeron_tail_init(sv, tv, hv, capacity, window_size);
}

bool cui3d_zeron_bridge_tail_append_delta(
    cui3d_tail_stream_state_t *st,
    int64_t *tree,
    size_t tree_len,
    int64_t *heights,
    size_t heights_len,
    uint32_t capacity,
    uint32_t delta_bytes,
    uint32_t delta_lines,
    uint32_t new_draft_height_px
) {
    if (!st || !tree || !heights) {
        return false;
    }
    coax_v_t_TailStreamState sv = {(coax_t_TailStreamState *)st, 1};
    coax_v_s64 tv = {tree, (int64_t)tree_len};
    coax_v_s64 hv = {heights, (int64_t)heights_len};
    return cui3d_zeron_tail_append_delta(sv, tv, hv, capacity, delta_bytes, delta_lines, new_draft_height_px);
}

bool cui3d_zeron_bridge_tail_commit_draft(
    cui3d_tail_stream_state_t *st,
    int64_t *tree,
    size_t tree_len,
    int64_t *heights,
    size_t heights_len,
    uint32_t capacity,
    uint32_t final_height_px,
    uint32_t folded_row_height_px
) {
    if (!st || !tree || !heights) {
        return false;
    }
    coax_v_t_TailStreamState sv = {(coax_t_TailStreamState *)st, 1};
    coax_v_s64 tv = {tree, (int64_t)tree_len};
    coax_v_s64 hv = {heights, (int64_t)heights_len};
    return cui3d_zeron_tail_commit_draft(sv, tv, hv, capacity, final_height_px, folded_row_height_px);
}

uint32_t cui3d_zeron_bridge_tail_is_folded(uint32_t turn_idx, uint32_t total_turns, uint32_t window_size) {
    return cui3d_zeron_tail_is_folded(turn_idx, total_turns, window_size);
}

int64_t cui3d_zeron_bridge_tail_total_height(
    const cui3d_tail_stream_state_t *st,
    const int64_t *tree,
    size_t tree_len,
    uint32_t capacity
) {
    if (!st || !tree || tree_len == 0) {
        return 0;
    }
    coax_rv_t_TailStreamState sv = {(const coax_t_TailStreamState *)st, 1};
    coax_rv_s64 tv = {tree, (int64_t)tree_len};
    return cui3d_zeron_tail_total_height(sv, tv, capacity);
}
