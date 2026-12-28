// Firm reason: 6 (C11 ABI bridge exposing Wave C11 Zeron ZGX Coax UI3D components: Command Palette, File Tree, Diff Viewer, Split Panes, and Dual-Channel Tail Streaming).
#ifndef COALESCE_UI3D_ZERON_BRIDGE_H
#define COALESCE_UI3D_ZERON_BRIDGE_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include "coalesce-ui3d-core-bridge.h"

#ifdef __cplusplus
extern "C" {
#endif

// ---- Command Palette Constants ----
#define CUI3D_CMD_PALETTE_WIDTH_PT         640.0f
#define CUI3D_CMD_SCOPE_ALL                0u
#define CUI3D_CMD_SCOPE_SESSIONS           1u
#define CUI3D_CMD_SCOPE_REPOS              2u
#define CUI3D_CMD_SCOPE_TBENCH             3u
#define CUI3D_CMD_SCOPE_THEMES             4u
#define CUI3D_CMD_SCOPE_ACTIONS            5u
#define CUI3D_CMD_SCOPE_COUNT              6u

// ---- File Tree Constants ----
#define CUI3D_FILE_TREE_ROW_H              26.0f
#define CUI3D_FILE_TREE_INDENT_PT          14.0f
#define CUI3D_FILE_TREE_MAX_STICKY         4u
#define CUI3D_FILE_TREE_TYPEAHEAD_RESET_MS 750.0f

#define CUI3D_FILE_GIT_CLEAN               0u
#define CUI3D_FILE_GIT_IGNORED             1u
#define CUI3D_FILE_GIT_UNTRACKED           2u
#define CUI3D_FILE_GIT_MODIFIED            3u
#define CUI3D_FILE_GIT_ADDED               4u
#define CUI3D_FILE_GIT_DELETED             5u
#define CUI3D_FILE_GIT_CONFLICT            6u

// ---- Diff Viewer Constants ----
#define CUI3D_DIFF_MODE_UNIFIED            0u
#define CUI3D_DIFF_MODE_SPLIT              1u

#define CUI3D_DIFF_LINE_CONTEXT            0u
#define CUI3D_DIFF_LINE_ADDED              1u
#define CUI3D_DIFF_LINE_REMOVED            2u
#define CUI3D_DIFF_LINE_HUNK               3u
#define CUI3D_DIFF_LINE_FILE_HDR           4u

// ---- Split Panes Constants ----
#define CUI3D_SPLIT_MAX_PANES              6u
#define CUI3D_SPLIT_MIN_PANE_W             280.0f
#define CUI3D_SPLIT_MIN_PANE_H             180.0f
#define CUI3D_SPLIT_NARROW_COLLAPSE_W      700.0f
#define CUI3D_SPLIT_SASH_GAP_PT            6.0f

#define CUI3D_SPLIT_KIND_EMPTY             0u
#define CUI3D_SPLIT_KIND_LEAF              1u
#define CUI3D_SPLIT_KIND_HORIZ             2u
#define CUI3D_SPLIT_KIND_VERT              3u

// ---- Dual-Channel Tail Streaming Constants ----
#define CUI3D_TAIL_EXPANDED_WINDOW         32u

// ---- `@repr(C)` Value Types ----

// 32 B exact (ABI-identical to FileTreeEntry)
typedef struct {
    int32_t parent_index;
    uint32_t depth;
    uint32_t is_dir;
    uint32_t expanded;
    uint32_t git_status;
    uint32_t rollup_status;
    uint64_t name_hash;
} cui3d_file_tree_entry_t;

// 32 B exact (ABI-identical to DiffRowSpec)
typedef struct {
    uint32_t kind;
    uint32_t old_line;
    uint32_t new_line;
    uint32_t file_index;
    uint32_t additions;
    uint32_t deletions;
    uint32_t height_px;
    uint32_t flags;
} cui3d_diff_row_spec_t;

// 32 B exact (ABI-identical to SplitNode)
typedef struct {
    uint32_t kind;
    uint32_t pane_id;
    int32_t left_child;
    int32_t right_child;
    float ratio;
    uint32_t session_slot;
    uint32_t pad0;
    uint32_t pad1;
} cui3d_split_node_t;

// 32 B exact (ABI-identical to SplitPaneRect)
typedef struct {
    cui3d_core_v4_t rect;
    uint32_t pane_id;
    uint32_t session_slot;
    uint32_t focused;
    uint32_t pad0;
} cui3d_split_pane_rect_t;

// 32 B exact (ABI-identical to SplitSashRect)
typedef struct {
    cui3d_core_v4_t rect;
    int32_t node_index;
    uint32_t axis_kind;
    float ratio;
    uint32_t pad0;
} cui3d_split_sash_rect_t;

// 48 B exact (ABI-identical to TailStreamState)
typedef struct {
    uint32_t committed_count;
    uint32_t draft_active;
    uint32_t draft_bytes;
    uint32_t draft_lines;
    uint32_t draft_height_px;
    uint32_t tail_fenwick_updates;
    uint32_t full_relayout_count;
    uint32_t folded_turn_count;
    uint32_t window_size;
    uint32_t scroll_follow;
    uint32_t pad0;
    uint32_t pad1;
} cui3d_tail_stream_state_t;

// ---- C11 Bridge Entrypoints ----

const char *cui3d_zeron_bridge_schema_id(void);

// Command Palette
int32_t cui3d_zeron_bridge_cmd_fuzzy_score(const char *query, size_t query_len, const char *label, size_t label_len);
int32_t cui3d_zeron_bridge_cmd_step_selection(int32_t cur, int32_t count, int32_t delta);
cui3d_core_v4_t cui3d_zeron_bridge_cmd_modal_rect(float vw, float vh, uint32_t visible_rows);
cui3d_core_airlock_rect_t cui3d_zeron_bridge_cmd_airlock_rect(cui3d_core_v4_t modal_rect, uint32_t active);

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
);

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
);

// File Tree
void cui3d_zeron_bridge_ft_rollup_status(cui3d_file_tree_entry_t *entries, size_t entry_cap, uint32_t count);
uint32_t cui3d_zeron_bridge_ft_visible_count(const cui3d_file_tree_entry_t *entries, size_t entry_cap, uint32_t count);
int32_t cui3d_zeron_bridge_ft_nth_visible(const cui3d_file_tree_entry_t *entries, size_t entry_cap, uint32_t count, uint32_t visible_rank);
uint32_t cui3d_zeron_bridge_ft_sticky_ancestors(
    const cui3d_file_tree_entry_t *entries,
    size_t entry_cap,
    uint32_t count,
    float scroll_y,
    int32_t *out_indices,
    size_t out_cap
);
bool cui3d_zeron_bridge_ft_typeahead_should_reset(float elapsed_ms);
bool cui3d_zeron_bridge_ft_prefix_match(const char *prefix, size_t prefix_len, const char *name, size_t name_len);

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
);

// Diff Viewer
void cui3d_zeron_bridge_diff_set_row(
    int64_t *tree,
    size_t tree_len,
    int64_t *heights,
    size_t heights_len,
    uint32_t row_count,
    uint32_t row_idx_0based,
    uint32_t height_px
);
int32_t cui3d_zeron_bridge_diff_first_visible(const int64_t *tree, size_t tree_len, uint32_t row_count, int64_t scroll_top_px);
int64_t cui3d_zeron_bridge_diff_total_height(const int64_t *tree, size_t tree_len, uint32_t row_count);
int32_t cui3d_zeron_bridge_diff_sticky_header(const cui3d_diff_row_spec_t *rows, size_t row_cap, uint32_t row_count, int32_t first_visible_idx);
cui3d_core_v4_t cui3d_zeron_bridge_diff_column_rects(float x, float w, uint32_t mode);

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
);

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
);

// Split Panes
float cui3d_zeron_bridge_split_clamp_ratio(float ratio);
float cui3d_zeron_bridge_split_drag_ratio(float parent_origin, float parent_extent, float pointer_pos);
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
);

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
);

// Dual-Channel Tail Streaming
void cui3d_zeron_bridge_tail_init(
    cui3d_tail_stream_state_t *st,
    int64_t *tree,
    size_t tree_len,
    int64_t *heights,
    size_t heights_len,
    uint32_t capacity,
    uint32_t window_size
);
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
);
bool cui3d_zeron_bridge_tail_commit_draft(
    cui3d_tail_stream_state_t *st,
    int64_t *tree,
    size_t tree_len,
    int64_t *heights,
    size_t heights_len,
    uint32_t capacity,
    uint32_t final_height_px,
    uint32_t folded_row_height_px
);
uint32_t cui3d_zeron_bridge_tail_is_folded(uint32_t turn_idx, uint32_t total_turns, uint32_t window_size);
int64_t cui3d_zeron_bridge_tail_total_height(
    const cui3d_tail_stream_state_t *st,
    const int64_t *tree,
    size_t tree_len,
    uint32_t capacity
);

#ifdef __cplusplus
}
#endif

#endif // COALESCE_UI3D_ZERON_BRIDGE_H
