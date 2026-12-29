// Firm reason: 6 (C11 ABI header exposing single-source Coax Zeron Coalesce GPU Component Library Gallery kernel).
#ifndef COALESCE_ZERON_GALLERY_BRIDGE_H
#define COALESCE_ZERON_GALLERY_BRIDGE_H

#include <stdint.h>
#include <stdbool.h>
#include "../ui3d/coalesce-ui3d-core-bridge.h"
#include "../ui3d/coalesce-ui3d-desktop-bridge.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef struct {
  uint32_t active_page;
  uint32_t theme_id;
  uint32_t frosted;
  uint32_t sidebar_open;

  float scroll_y;
  float content_height;
  float slider_pct;
  float time_s;

  uint64_t hover_hit_id;
  uint64_t pressed_hit_id;

  uint32_t switch_a;
  uint32_t switch_b;
  uint32_t switch_c;
  uint32_t check_a;

  uint32_t check_b;
  uint32_t check_mixed;
  uint32_t radio_idx;
  uint32_t seg_idx;

  uint32_t effort_level;
  int32_t  stepper_val;
  uint32_t tab_underline_idx;
  uint32_t tab_pill_idx;

  uint32_t private_revealed;
  uint32_t password_shown;
  uint32_t accent_idx;
  uint32_t scheme_idx;

  uint32_t select_open;
  uint32_t select_idx;
  uint32_t date_day;
  uint32_t emoji_cat;

  uint32_t emoji_tone;
  uint32_t composer_mode;
  uint32_t activity_expanded;
  uint32_t diff_split;

  uint32_t step_idx;
  uint32_t option_card_idx;
  uint32_t settings_nav_idx;
  uint32_t toggle_a;

  uint32_t toggle_b;
  uint32_t busy_btn;
  uint32_t overlay_showcase;
  uint32_t pad0;
} czk_gallery_state_t;

typedef struct {
  uint32_t flags;
  uint32_t total_issues;
  uint32_t text_overflow_count;
  uint32_t hit_clipped_out_count;
  uint32_t hit_overlap_count;
  uint32_t canvas_overflow_count;
  uint32_t slab_count;
  uint32_t visible_slab_count;
  uint32_t run_count;
  uint32_t hit_count;
  int32_t  first_bad_index;
  uint32_t pad0;
} czk_audit_summary_t;

void czk_state_init(czk_gallery_state_t *st);
uint32_t czk_page_count(void);
cui3d_core_v4_t czk_window_bg(uint32_t theme_id, uint32_t frosted);
cui3d_core_v4_t czk_accent_color(uint32_t theme_id, uint32_t frosted);

uint32_t czk_emit_frame(
  czk_gallery_state_t *st,
  cui3d_frame_cursors_t *cur,
  cui3d_core_slab_header_t *hdr,
  cui3d_core_instance_t *slabs,
  uint32_t slab_cap,
  cui3d_text_run_t *runs,
  uint32_t run_cap,
  cui3d_hit_rect_t *hits,
  uint32_t hit_cap,
  cui3d_core_a11y_node_t *a11y,
  uint32_t a11y_cap,
  uint8_t *utf8_buf,
  uint32_t utf8_cap,
  float vw,
  float vh,
  uint32_t frame_seq
);

uint32_t czk_handle_pointer(
  czk_gallery_state_t *st,
  const cui3d_hit_rect_t *hits,
  uint32_t hit_count,
  uint32_t event_kind,
  float x_pt,
  float y_pt,
  float delta_y,
  float vh
);

czk_audit_summary_t czk_audit_current(
  const cui3d_frame_cursors_t *cur,
  const cui3d_core_instance_t *slabs,
  uint32_t slab_cap,
  const cui3d_text_run_t *runs,
  uint32_t run_cap,
  const cui3d_hit_rect_t *hits,
  uint32_t hit_cap,
  float vw,
  float vh
);

#ifdef __cplusplus
}
#endif

#endif
