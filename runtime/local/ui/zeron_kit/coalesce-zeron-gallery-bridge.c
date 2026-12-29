// Firm reason: 6 (C11 ABI bridge exposing single-source Coax Zeron Coalesce GPU Component Library Gallery kernel).
#include <stddef.h>
#include <string.h>
#include "coalesce-zeron-gallery-bridge.h"
#include "coalesce_zeron_gallery.h"

_Static_assert(sizeof(czk_gallery_state_t) == sizeof(coax_t_ZeronGalleryState), "ZeronGalleryState size lock");
_Static_assert(sizeof(czk_audit_summary_t) == sizeof(coax_t_Ui3dAuditReport), "Ui3dAuditReport size lock");
_Static_assert(sizeof(cui3d_core_instance_t) == sizeof(coax_t_Ui3dInstance), "Ui3dInstance == 96 B");
_Static_assert(sizeof(cui3d_text_run_t) == sizeof(coax_t_Ui3dTextRun), "Ui3dTextRun == 64 B");
_Static_assert(sizeof(cui3d_hit_rect_t) == sizeof(coax_t_Ui3dHitRect), "Ui3dHitRect == 48 B");
_Static_assert(sizeof(cui3d_frame_cursors_t) == sizeof(coax_t_Ui3dFrameCursors), "Ui3dFrameCursors == 32 B");

void czk_state_init(czk_gallery_state_t *st) {
  if (!st) return;
  coax_v_t_ZeronGalleryState s = { .data = (coax_t_ZeronGalleryState *)st, .count = 1 };
  cui3d_zk_state_init(s);
}

uint32_t czk_page_count(void) {
  return cui3d_zk_page_count();
}

cui3d_core_v4_t czk_window_bg(uint32_t theme_id, uint32_t frosted) {
  coax_t_V4 v = cui3d_zk_window_bg(theme_id, frosted);
  cui3d_core_v4_t out;
  memcpy(&out, &v, sizeof(out));
  return out;
}

cui3d_core_v4_t czk_accent_color(uint32_t theme_id, uint32_t frosted) {
  coax_t_V4 v = cui3d_zk_accent_color(theme_id, frosted);
  cui3d_core_v4_t out;
  memcpy(&out, &v, sizeof(out));
  return out;
}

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
) {
  coax_v_t_ZeronGalleryState s_st = { .data = (coax_t_ZeronGalleryState *)st, .count = st ? 1 : 0 };
  coax_v_t_Ui3dFrameCursors s_cur = { .data = (coax_t_Ui3dFrameCursors *)cur, .count = cur ? 1 : 0 };
  coax_v_t_GpuDrawSlabHeader s_hdr = { .data = (coax_t_GpuDrawSlabHeader *)hdr, .count = hdr ? 1 : 0 };
  coax_v_t_Ui3dInstance s_slabs = { .data = (coax_t_Ui3dInstance *)slabs, .count = slab_cap };
  coax_v_t_Ui3dTextRun s_runs = { .data = (coax_t_Ui3dTextRun *)runs, .count = run_cap };
  coax_v_t_Ui3dHitRect s_hits = { .data = (coax_t_Ui3dHitRect *)hits, .count = hit_cap };
  coax_v_t_A11yNodeRect s_a11y = { .data = (coax_t_A11yNodeRect *)a11y, .count = a11y_cap };
  coax_v_u8 s_utf8 = { .data = utf8_buf, .count = utf8_cap };
  return cui3d_zk_emit_frame(s_st, s_cur, s_hdr, s_slabs, s_runs, s_hits, s_a11y, s_utf8, vw, vh, frame_seq);
}

uint32_t czk_handle_pointer(
  czk_gallery_state_t *st,
  const cui3d_hit_rect_t *hits,
  uint32_t hit_count,
  uint32_t event_kind,
  float x_pt,
  float y_pt,
  float delta_y,
  float vh
) {
  coax_v_t_ZeronGalleryState s_st = { .data = (coax_t_ZeronGalleryState *)st, .count = st ? 1 : 0 };
  coax_rv_t_Ui3dHitRect s_hits = { .data = (const coax_t_Ui3dHitRect *)hits, .count = hit_count };
  return cui3d_zk_handle_pointer(s_st, s_hits, hit_count, event_kind, x_pt, y_pt, delta_y, vh);
}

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
) {
  coax_rv_t_Ui3dFrameCursors s_cur = { .data = (const coax_t_Ui3dFrameCursors *)cur, .count = cur ? 1 : 0 };
  coax_rv_t_Ui3dInstance s_slabs = { .data = (const coax_t_Ui3dInstance *)slabs, .count = slab_cap };
  coax_rv_t_Ui3dTextRun s_runs = { .data = (const coax_t_Ui3dTextRun *)runs, .count = run_cap };
  coax_rv_t_Ui3dHitRect s_hits = { .data = (const coax_t_Ui3dHitRect *)hits, .count = hit_cap };
  coax_t_Ui3dAuditReport a = cui3d_zk_audit_current(s_cur, s_slabs, s_runs, s_hits, vw, vh);
  czk_audit_summary_t out;
  memcpy(&out, &a, sizeof(out));
  return out;
}
