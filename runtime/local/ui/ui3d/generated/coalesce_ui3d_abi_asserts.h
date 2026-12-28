// Firm reason: 6 (Auto-generated C11 _Static_assert ABI parity header derived from Coax @repr(C) structs; do not edit by hand — run `node scripts/gen-ui3d-abi.mjs`).
#ifndef COALESCE_UI3D_ABI_ASSERTS_H
#define COALESCE_UI3D_ABI_ASSERTS_H

#include <stddef.h>
#include <stdint.h>

// Generated from single-source Coax definitions (`gpu.coax`, `frame_emit.coax`, `tokens.coax`).
// Every struct below is verified strict-nopad (0 implicit holes, 0 tail padding, 0 bool fields).

_Static_assert(sizeof(cui3d_core_v4_t) == 16, "V4: bridge size == 16 B");
_Static_assert(sizeof(coax_t_V4) == 16, "V4: coax size == 16 B");
_Static_assert(_Alignof(cui3d_core_v4_t) == 4, "V4: bridge align == 4 B");
_Static_assert(_Alignof(coax_t_V4) == 4, "V4: coax align == 4 B");

// Ui3dInstance (vendor/coax/coax/lib/ui_core/backend/gpu.coax): 96 B, align 4 B, 0 pad bytes
_Static_assert(sizeof(cui3d_core_instance_t) == 96, "Ui3dInstance: bridge size == 96 B");
_Static_assert(_Alignof(cui3d_core_instance_t) == 4, "Ui3dInstance: bridge align == 4 B");
_Static_assert(sizeof(coax_t_Ui3dInstance) == 96, "Ui3dInstance: coax size == 96 B");
_Static_assert(_Alignof(coax_t_Ui3dInstance) == 4, "Ui3dInstance: coax align == 4 B");
_Static_assert(offsetof(cui3d_core_instance_t, rect) == 0, "Ui3dInstance.rect: bridge offset == 0");
_Static_assert(offsetof(coax_t_Ui3dInstance, rect) == 0, "Ui3dInstance.rect: coax offset == 0");
_Static_assert(offsetof(cui3d_core_instance_t, clip_rect) == 16, "Ui3dInstance.clip_rect: bridge offset == 16");
_Static_assert(offsetof(coax_t_Ui3dInstance, clip_rect) == 16, "Ui3dInstance.clip_rect: coax offset == 16");
_Static_assert(offsetof(cui3d_core_instance_t, fill_color) == 32, "Ui3dInstance.fill_color: bridge offset == 32");
_Static_assert(offsetof(coax_t_Ui3dInstance, fill_color) == 32, "Ui3dInstance.fill_color: coax offset == 32");
_Static_assert(offsetof(cui3d_core_instance_t, accent_color) == 48, "Ui3dInstance.accent_color: bridge offset == 48");
_Static_assert(offsetof(coax_t_Ui3dInstance, accent_color) == 48, "Ui3dInstance.accent_color: coax offset == 48");
_Static_assert(offsetof(cui3d_core_instance_t, params) == 64, "Ui3dInstance.params: bridge offset == 64");
_Static_assert(offsetof(coax_t_Ui3dInstance, params) == 64, "Ui3dInstance.params: coax offset == 64");
_Static_assert(offsetof(cui3d_core_instance_t, extra) == 80, "Ui3dInstance.extra: bridge offset == 80");
_Static_assert(offsetof(coax_t_Ui3dInstance, extra) == 80, "Ui3dInstance.extra: coax offset == 80");

// InputAirlockRect (vendor/coax/coax/lib/ui_core/backend/gpu.coax): 32 B, align 4 B, 0 pad bytes
_Static_assert(sizeof(cui3d_core_airlock_rect_t) == 32, "InputAirlockRect: bridge size == 32 B");
_Static_assert(_Alignof(cui3d_core_airlock_rect_t) == 4, "InputAirlockRect: bridge align == 4 B");
_Static_assert(sizeof(coax_t_InputAirlockRect) == 32, "InputAirlockRect: coax size == 32 B");
_Static_assert(_Alignof(coax_t_InputAirlockRect) == 4, "InputAirlockRect: coax align == 4 B");
_Static_assert(offsetof(cui3d_core_airlock_rect_t, x_pt) == 0, "InputAirlockRect.x_pt: bridge offset == 0");
_Static_assert(offsetof(coax_t_InputAirlockRect, x_pt) == 0, "InputAirlockRect.x_pt: coax offset == 0");
_Static_assert(offsetof(cui3d_core_airlock_rect_t, y_pt) == 4, "InputAirlockRect.y_pt: bridge offset == 4");
_Static_assert(offsetof(coax_t_InputAirlockRect, y_pt) == 4, "InputAirlockRect.y_pt: coax offset == 4");
_Static_assert(offsetof(cui3d_core_airlock_rect_t, w_pt) == 8, "InputAirlockRect.w_pt: bridge offset == 8");
_Static_assert(offsetof(coax_t_InputAirlockRect, w_pt) == 8, "InputAirlockRect.w_pt: coax offset == 8");
_Static_assert(offsetof(cui3d_core_airlock_rect_t, h_pt) == 12, "InputAirlockRect.h_pt: bridge offset == 12");
_Static_assert(offsetof(coax_t_InputAirlockRect, h_pt) == 12, "InputAirlockRect.h_pt: coax offset == 12");
_Static_assert(offsetof(cui3d_core_airlock_rect_t, corner_radius_pt) == 16, "InputAirlockRect.corner_radius_pt: bridge offset == 16");
_Static_assert(offsetof(coax_t_InputAirlockRect, corner_radius_pt) == 16, "InputAirlockRect.corner_radius_pt: coax offset == 16");
_Static_assert(offsetof(cui3d_core_airlock_rect_t, font_size_pt) == 20, "InputAirlockRect.font_size_pt: bridge offset == 20");
_Static_assert(offsetof(coax_t_InputAirlockRect, font_size_pt) == 20, "InputAirlockRect.font_size_pt: coax offset == 20");
_Static_assert(offsetof(cui3d_core_airlock_rect_t, flags) == 24, "InputAirlockRect.flags: bridge offset == 24");
_Static_assert(offsetof(coax_t_InputAirlockRect, flags) == 24, "InputAirlockRect.flags: coax offset == 24");
_Static_assert(offsetof(cui3d_core_airlock_rect_t, node_slot) == 28, "InputAirlockRect.node_slot: bridge offset == 28");
_Static_assert(offsetof(coax_t_InputAirlockRect, node_slot) == 28, "InputAirlockRect.node_slot: coax offset == 28");

// A11yNodeRect (vendor/coax/coax/lib/ui_core/backend/gpu.coax): 48 B, align 8 B, 0 pad bytes
_Static_assert(sizeof(cui3d_core_a11y_node_t) == 48, "A11yNodeRect: bridge size == 48 B");
_Static_assert(_Alignof(cui3d_core_a11y_node_t) == 8, "A11yNodeRect: bridge align == 8 B");
_Static_assert(sizeof(coax_t_A11yNodeRect) == 48, "A11yNodeRect: coax size == 48 B");
_Static_assert(_Alignof(coax_t_A11yNodeRect) == 8, "A11yNodeRect: coax align == 8 B");
_Static_assert(offsetof(cui3d_core_a11y_node_t, x_pt) == 0, "A11yNodeRect.x_pt: bridge offset == 0");
_Static_assert(offsetof(coax_t_A11yNodeRect, x_pt) == 0, "A11yNodeRect.x_pt: coax offset == 0");
_Static_assert(offsetof(cui3d_core_a11y_node_t, y_pt) == 4, "A11yNodeRect.y_pt: bridge offset == 4");
_Static_assert(offsetof(coax_t_A11yNodeRect, y_pt) == 4, "A11yNodeRect.y_pt: coax offset == 4");
_Static_assert(offsetof(cui3d_core_a11y_node_t, w_pt) == 8, "A11yNodeRect.w_pt: bridge offset == 8");
_Static_assert(offsetof(coax_t_A11yNodeRect, w_pt) == 8, "A11yNodeRect.w_pt: coax offset == 8");
_Static_assert(offsetof(cui3d_core_a11y_node_t, h_pt) == 12, "A11yNodeRect.h_pt: bridge offset == 12");
_Static_assert(offsetof(coax_t_A11yNodeRect, h_pt) == 12, "A11yNodeRect.h_pt: coax offset == 12");
_Static_assert(offsetof(cui3d_core_a11y_node_t, role) == 16, "A11yNodeRect.role: bridge offset == 16");
_Static_assert(offsetof(coax_t_A11yNodeRect, role) == 16, "A11yNodeRect.role: coax offset == 16");
_Static_assert(offsetof(cui3d_core_a11y_node_t, flags) == 20, "A11yNodeRect.flags: bridge offset == 20");
_Static_assert(offsetof(coax_t_A11yNodeRect, flags) == 20, "A11yNodeRect.flags: coax offset == 20");
_Static_assert(offsetof(cui3d_core_a11y_node_t, label_offset) == 24, "A11yNodeRect.label_offset: bridge offset == 24");
_Static_assert(offsetof(coax_t_A11yNodeRect, label_offset) == 24, "A11yNodeRect.label_offset: coax offset == 24");
_Static_assert(offsetof(cui3d_core_a11y_node_t, label_len) == 28, "A11yNodeRect.label_len: bridge offset == 28");
_Static_assert(offsetof(coax_t_A11yNodeRect, label_len) == 28, "A11yNodeRect.label_len: coax offset == 28");
_Static_assert(offsetof(cui3d_core_a11y_node_t, node_id) == 32, "A11yNodeRect.node_id: bridge offset == 32");
_Static_assert(offsetof(coax_t_A11yNodeRect, node_id) == 32, "A11yNodeRect.node_id: coax offset == 32");
_Static_assert(offsetof(cui3d_core_a11y_node_t, pad0) == 40, "A11yNodeRect.pad0: bridge offset == 40");
_Static_assert(offsetof(coax_t_A11yNodeRect, pad0) == 40, "A11yNodeRect.pad0: coax offset == 40");

// GpuDrawSlabHeader (vendor/coax/coax/lib/ui_core/backend/gpu.coax): 64 B, align 4 B, 0 pad bytes
_Static_assert(sizeof(cui3d_core_slab_header_t) == 64, "GpuDrawSlabHeader: bridge size == 64 B");
_Static_assert(_Alignof(cui3d_core_slab_header_t) == 4, "GpuDrawSlabHeader: bridge align == 4 B");
_Static_assert(sizeof(coax_t_GpuDrawSlabHeader) == 64, "GpuDrawSlabHeader: coax size == 64 B");
_Static_assert(_Alignof(coax_t_GpuDrawSlabHeader) == 4, "GpuDrawSlabHeader: coax align == 4 B");
_Static_assert(offsetof(cui3d_core_slab_header_t, magic) == 0, "GpuDrawSlabHeader.magic: bridge offset == 0");
_Static_assert(offsetof(coax_t_GpuDrawSlabHeader, magic) == 0, "GpuDrawSlabHeader.magic: coax offset == 0");
_Static_assert(offsetof(cui3d_core_slab_header_t, version) == 4, "GpuDrawSlabHeader.version: bridge offset == 4");
_Static_assert(offsetof(coax_t_GpuDrawSlabHeader, version) == 4, "GpuDrawSlabHeader.version: coax offset == 4");
_Static_assert(offsetof(cui3d_core_slab_header_t, instance_count) == 8, "GpuDrawSlabHeader.instance_count: bridge offset == 8");
_Static_assert(offsetof(coax_t_GpuDrawSlabHeader, instance_count) == 8, "GpuDrawSlabHeader.instance_count: coax offset == 8");
_Static_assert(offsetof(cui3d_core_slab_header_t, glyph_count) == 12, "GpuDrawSlabHeader.glyph_count: bridge offset == 12");
_Static_assert(offsetof(coax_t_GpuDrawSlabHeader, glyph_count) == 12, "GpuDrawSlabHeader.glyph_count: coax offset == 12");
_Static_assert(offsetof(cui3d_core_slab_header_t, a11y_count) == 16, "GpuDrawSlabHeader.a11y_count: bridge offset == 16");
_Static_assert(offsetof(coax_t_GpuDrawSlabHeader, a11y_count) == 16, "GpuDrawSlabHeader.a11y_count: coax offset == 16");
_Static_assert(offsetof(cui3d_core_slab_header_t, has_input_airlock) == 20, "GpuDrawSlabHeader.has_input_airlock: bridge offset == 20");
_Static_assert(offsetof(coax_t_GpuDrawSlabHeader, has_input_airlock) == 20, "GpuDrawSlabHeader.has_input_airlock: coax offset == 20");
_Static_assert(offsetof(cui3d_core_slab_header_t, dirty_flags) == 24, "GpuDrawSlabHeader.dirty_flags: bridge offset == 24");
_Static_assert(offsetof(coax_t_GpuDrawSlabHeader, dirty_flags) == 24, "GpuDrawSlabHeader.dirty_flags: coax offset == 24");
_Static_assert(offsetof(cui3d_core_slab_header_t, frame_seq) == 28, "GpuDrawSlabHeader.frame_seq: bridge offset == 28");
_Static_assert(offsetof(coax_t_GpuDrawSlabHeader, frame_seq) == 28, "GpuDrawSlabHeader.frame_seq: coax offset == 28");
_Static_assert(offsetof(cui3d_core_slab_header_t, input_airlock) == 32, "GpuDrawSlabHeader.input_airlock: bridge offset == 32");
_Static_assert(offsetof(coax_t_GpuDrawSlabHeader, input_airlock) == 32, "GpuDrawSlabHeader.input_airlock: coax offset == 32");

// Ui3dPalette (runtime/local/ui/ui3d/tokens.coax): 528 B, align 4 B, 0 pad bytes
_Static_assert(sizeof(cui3d_palette_t) == 528, "Ui3dPalette: bridge size == 528 B");
_Static_assert(_Alignof(cui3d_palette_t) == 4, "Ui3dPalette: bridge align == 4 B");
_Static_assert(sizeof(coax_t_Ui3dPalette) == 528, "Ui3dPalette: coax size == 528 B");
_Static_assert(_Alignof(coax_t_Ui3dPalette) == 4, "Ui3dPalette: coax align == 4 B");
_Static_assert(offsetof(cui3d_palette_t, window) == 0, "Ui3dPalette.window: bridge offset == 0");
_Static_assert(offsetof(coax_t_Ui3dPalette, window) == 0, "Ui3dPalette.window: coax offset == 0");
_Static_assert(offsetof(cui3d_palette_t, composer_bg) == 16, "Ui3dPalette.composer_bg: bridge offset == 16");
_Static_assert(offsetof(coax_t_Ui3dPalette, composer_bg) == 16, "Ui3dPalette.composer_bg: coax offset == 16");
_Static_assert(offsetof(cui3d_palette_t, composer_edge) == 32, "Ui3dPalette.composer_edge: bridge offset == 32");
_Static_assert(offsetof(coax_t_Ui3dPalette, composer_edge) == 32, "Ui3dPalette.composer_edge: coax offset == 32");
_Static_assert(offsetof(cui3d_palette_t, menu_solid) == 48, "Ui3dPalette.menu_solid: bridge offset == 48");
_Static_assert(offsetof(coax_t_Ui3dPalette, menu_solid) == 48, "Ui3dPalette.menu_solid: coax offset == 48");
_Static_assert(offsetof(cui3d_palette_t, overlay) == 64, "Ui3dPalette.overlay: bridge offset == 64");
_Static_assert(offsetof(coax_t_Ui3dPalette, overlay) == 64, "Ui3dPalette.overlay: coax offset == 64");
_Static_assert(offsetof(cui3d_palette_t, card_bg) == 80, "Ui3dPalette.card_bg: bridge offset == 80");
_Static_assert(offsetof(coax_t_Ui3dPalette, card_bg) == 80, "Ui3dPalette.card_bg: coax offset == 80");
_Static_assert(offsetof(cui3d_palette_t, well_sunken) == 96, "Ui3dPalette.well_sunken: bridge offset == 96");
_Static_assert(offsetof(coax_t_Ui3dPalette, well_sunken) == 96, "Ui3dPalette.well_sunken: coax offset == 96");
_Static_assert(offsetof(cui3d_palette_t, bubble_bg) == 112, "Ui3dPalette.bubble_bg: bridge offset == 112");
_Static_assert(offsetof(coax_t_Ui3dPalette, bubble_bg) == 112, "Ui3dPalette.bubble_bg: coax offset == 112");
_Static_assert(offsetof(cui3d_palette_t, surface_base) == 128, "Ui3dPalette.surface_base: bridge offset == 128");
_Static_assert(offsetof(coax_t_Ui3dPalette, surface_base) == 128, "Ui3dPalette.surface_base: coax offset == 128");
_Static_assert(offsetof(cui3d_palette_t, hover_wash) == 144, "Ui3dPalette.hover_wash: bridge offset == 144");
_Static_assert(offsetof(coax_t_Ui3dPalette, hover_wash) == 144, "Ui3dPalette.hover_wash: coax offset == 144");
_Static_assert(offsetof(cui3d_palette_t, selected_wash) == 160, "Ui3dPalette.selected_wash: bridge offset == 160");
_Static_assert(offsetof(coax_t_Ui3dPalette, selected_wash) == 160, "Ui3dPalette.selected_wash: coax offset == 160");
_Static_assert(offsetof(cui3d_palette_t, border) == 176, "Ui3dPalette.border: bridge offset == 176");
_Static_assert(offsetof(coax_t_Ui3dPalette, border) == 176, "Ui3dPalette.border: coax offset == 176");
_Static_assert(offsetof(cui3d_palette_t, border_subtle) == 192, "Ui3dPalette.border_subtle: bridge offset == 192");
_Static_assert(offsetof(coax_t_Ui3dPalette, border_subtle) == 192, "Ui3dPalette.border_subtle: coax offset == 192");
_Static_assert(offsetof(cui3d_palette_t, border_strong) == 208, "Ui3dPalette.border_strong: bridge offset == 208");
_Static_assert(offsetof(coax_t_Ui3dPalette, border_strong) == 208, "Ui3dPalette.border_strong: coax offset == 208");
_Static_assert(offsetof(cui3d_palette_t, tree_line) == 224, "Ui3dPalette.tree_line: bridge offset == 224");
_Static_assert(offsetof(coax_t_Ui3dPalette, tree_line) == 224, "Ui3dPalette.tree_line: coax offset == 224");
_Static_assert(offsetof(cui3d_palette_t, text_primary) == 240, "Ui3dPalette.text_primary: bridge offset == 240");
_Static_assert(offsetof(coax_t_Ui3dPalette, text_primary) == 240, "Ui3dPalette.text_primary: coax offset == 240");
_Static_assert(offsetof(cui3d_palette_t, text_secondary) == 256, "Ui3dPalette.text_secondary: bridge offset == 256");
_Static_assert(offsetof(coax_t_Ui3dPalette, text_secondary) == 256, "Ui3dPalette.text_secondary: coax offset == 256");
_Static_assert(offsetof(cui3d_palette_t, text_tertiary) == 272, "Ui3dPalette.text_tertiary: bridge offset == 272");
_Static_assert(offsetof(coax_t_Ui3dPalette, text_tertiary) == 272, "Ui3dPalette.text_tertiary: coax offset == 272");
_Static_assert(offsetof(cui3d_palette_t, text_disabled) == 288, "Ui3dPalette.text_disabled: bridge offset == 288");
_Static_assert(offsetof(coax_t_Ui3dPalette, text_disabled) == 288, "Ui3dPalette.text_disabled: coax offset == 288");
_Static_assert(offsetof(cui3d_palette_t, primary_bg) == 304, "Ui3dPalette.primary_bg: bridge offset == 304");
_Static_assert(offsetof(coax_t_Ui3dPalette, primary_bg) == 304, "Ui3dPalette.primary_bg: coax offset == 304");
_Static_assert(offsetof(cui3d_palette_t, primary_hover) == 320, "Ui3dPalette.primary_hover: bridge offset == 320");
_Static_assert(offsetof(coax_t_Ui3dPalette, primary_hover) == 320, "Ui3dPalette.primary_hover: coax offset == 320");
_Static_assert(offsetof(cui3d_palette_t, primary_ink) == 336, "Ui3dPalette.primary_ink: bridge offset == 336");
_Static_assert(offsetof(coax_t_Ui3dPalette, primary_ink) == 336, "Ui3dPalette.primary_ink: coax offset == 336");
_Static_assert(offsetof(cui3d_palette_t, accent) == 352, "Ui3dPalette.accent: bridge offset == 352");
_Static_assert(offsetof(coax_t_Ui3dPalette, accent) == 352, "Ui3dPalette.accent: coax offset == 352");
_Static_assert(offsetof(cui3d_palette_t, accent_bright) == 368, "Ui3dPalette.accent_bright: bridge offset == 368");
_Static_assert(offsetof(coax_t_Ui3dPalette, accent_bright) == 368, "Ui3dPalette.accent_bright: coax offset == 368");
_Static_assert(offsetof(cui3d_palette_t, accent_wash) == 384, "Ui3dPalette.accent_wash: bridge offset == 384");
_Static_assert(offsetof(coax_t_Ui3dPalette, accent_wash) == 384, "Ui3dPalette.accent_wash: coax offset == 384");
_Static_assert(offsetof(cui3d_palette_t, violet) == 400, "Ui3dPalette.violet: bridge offset == 400");
_Static_assert(offsetof(coax_t_Ui3dPalette, violet) == 400, "Ui3dPalette.violet: coax offset == 400");
_Static_assert(offsetof(cui3d_palette_t, success) == 416, "Ui3dPalette.success: bridge offset == 416");
_Static_assert(offsetof(coax_t_Ui3dPalette, success) == 416, "Ui3dPalette.success: coax offset == 416");
_Static_assert(offsetof(cui3d_palette_t, success_wash) == 432, "Ui3dPalette.success_wash: bridge offset == 432");
_Static_assert(offsetof(coax_t_Ui3dPalette, success_wash) == 432, "Ui3dPalette.success_wash: coax offset == 432");
_Static_assert(offsetof(cui3d_palette_t, warning) == 448, "Ui3dPalette.warning: bridge offset == 448");
_Static_assert(offsetof(coax_t_Ui3dPalette, warning) == 448, "Ui3dPalette.warning: coax offset == 448");
_Static_assert(offsetof(cui3d_palette_t, warning_wash) == 464, "Ui3dPalette.warning_wash: bridge offset == 464");
_Static_assert(offsetof(coax_t_Ui3dPalette, warning_wash) == 464, "Ui3dPalette.warning_wash: coax offset == 464");
_Static_assert(offsetof(cui3d_palette_t, danger) == 480, "Ui3dPalette.danger: bridge offset == 480");
_Static_assert(offsetof(coax_t_Ui3dPalette, danger) == 480, "Ui3dPalette.danger: coax offset == 480");
_Static_assert(offsetof(cui3d_palette_t, danger_wash) == 496, "Ui3dPalette.danger_wash: bridge offset == 496");
_Static_assert(offsetof(coax_t_Ui3dPalette, danger_wash) == 496, "Ui3dPalette.danger_wash: coax offset == 496");
_Static_assert(offsetof(cui3d_palette_t, info) == 512, "Ui3dPalette.info: bridge offset == 512");
_Static_assert(offsetof(coax_t_Ui3dPalette, info) == 512, "Ui3dPalette.info: coax offset == 512");

// Ui3dTextRun (runtime/local/ui/ui3d/frame_emit.coax): 64 B, align 4 B, 0 pad bytes
_Static_assert(sizeof(cui3d_text_run_t) == 64, "Ui3dTextRun: bridge size == 64 B");
_Static_assert(_Alignof(cui3d_text_run_t) == 4, "Ui3dTextRun: bridge align == 4 B");
_Static_assert(sizeof(coax_t_Ui3dTextRun) == 64, "Ui3dTextRun: coax size == 64 B");
_Static_assert(_Alignof(coax_t_Ui3dTextRun) == 4, "Ui3dTextRun: coax align == 4 B");
_Static_assert(offsetof(cui3d_text_run_t, x_pt) == 0, "Ui3dTextRun.x_pt: bridge offset == 0");
_Static_assert(offsetof(coax_t_Ui3dTextRun, x_pt) == 0, "Ui3dTextRun.x_pt: coax offset == 0");
_Static_assert(offsetof(cui3d_text_run_t, baseline_y_pt) == 4, "Ui3dTextRun.baseline_y_pt: bridge offset == 4");
_Static_assert(offsetof(coax_t_Ui3dTextRun, baseline_y_pt) == 4, "Ui3dTextRun.baseline_y_pt: coax offset == 4");
_Static_assert(offsetof(cui3d_text_run_t, utf8_offset) == 8, "Ui3dTextRun.utf8_offset: bridge offset == 8");
_Static_assert(offsetof(coax_t_Ui3dTextRun, utf8_offset) == 8, "Ui3dTextRun.utf8_offset: coax offset == 8");
_Static_assert(offsetof(cui3d_text_run_t, utf8_len) == 12, "Ui3dTextRun.utf8_len: bridge offset == 12");
_Static_assert(offsetof(coax_t_Ui3dTextRun, utf8_len) == 12, "Ui3dTextRun.utf8_len: coax offset == 12");
_Static_assert(offsetof(cui3d_text_run_t, clip_rect) == 16, "Ui3dTextRun.clip_rect: bridge offset == 16");
_Static_assert(offsetof(coax_t_Ui3dTextRun, clip_rect) == 16, "Ui3dTextRun.clip_rect: coax offset == 16");
_Static_assert(offsetof(cui3d_text_run_t, color) == 32, "Ui3dTextRun.color: bridge offset == 32");
_Static_assert(offsetof(coax_t_Ui3dTextRun, color) == 32, "Ui3dTextRun.color: coax offset == 32");
_Static_assert(offsetof(cui3d_text_run_t, style_id) == 48, "Ui3dTextRun.style_id: bridge offset == 48");
_Static_assert(offsetof(coax_t_Ui3dTextRun, style_id) == 48, "Ui3dTextRun.style_id: coax offset == 48");
_Static_assert(offsetof(cui3d_text_run_t, flags) == 52, "Ui3dTextRun.flags: bridge offset == 52");
_Static_assert(offsetof(coax_t_Ui3dTextRun, flags) == 52, "Ui3dTextRun.flags: coax offset == 52");
_Static_assert(offsetof(cui3d_text_run_t, pad0) == 56, "Ui3dTextRun.pad0: bridge offset == 56");
_Static_assert(offsetof(coax_t_Ui3dTextRun, pad0) == 56, "Ui3dTextRun.pad0: coax offset == 56");
_Static_assert(offsetof(cui3d_text_run_t, pad1) == 60, "Ui3dTextRun.pad1: bridge offset == 60");
_Static_assert(offsetof(coax_t_Ui3dTextRun, pad1) == 60, "Ui3dTextRun.pad1: coax offset == 60");

// Ui3dHitRect (runtime/local/ui/ui3d/frame_emit.coax): 48 B, align 8 B, 0 pad bytes
_Static_assert(sizeof(cui3d_hit_rect_t) == 48, "Ui3dHitRect: bridge size == 48 B");
_Static_assert(_Alignof(cui3d_hit_rect_t) == 8, "Ui3dHitRect: bridge align == 8 B");
_Static_assert(sizeof(coax_t_Ui3dHitRect) == 48, "Ui3dHitRect: coax size == 48 B");
_Static_assert(_Alignof(coax_t_Ui3dHitRect) == 8, "Ui3dHitRect: coax align == 8 B");
_Static_assert(offsetof(cui3d_hit_rect_t, rect) == 0, "Ui3dHitRect.rect: bridge offset == 0");
_Static_assert(offsetof(coax_t_Ui3dHitRect, rect) == 0, "Ui3dHitRect.rect: coax offset == 0");
_Static_assert(offsetof(cui3d_hit_rect_t, target_id_hash) == 16, "Ui3dHitRect.target_id_hash: bridge offset == 16");
_Static_assert(offsetof(coax_t_Ui3dHitRect, target_id_hash) == 16, "Ui3dHitRect.target_id_hash: coax offset == 16");
_Static_assert(offsetof(cui3d_hit_rect_t, target_kind) == 24, "Ui3dHitRect.target_kind: bridge offset == 24");
_Static_assert(offsetof(coax_t_Ui3dHitRect, target_kind) == 24, "Ui3dHitRect.target_kind: coax offset == 24");
_Static_assert(offsetof(cui3d_hit_rect_t, target_index) == 28, "Ui3dHitRect.target_index: bridge offset == 28");
_Static_assert(offsetof(coax_t_Ui3dHitRect, target_index) == 28, "Ui3dHitRect.target_index: coax offset == 28");
_Static_assert(offsetof(cui3d_hit_rect_t, cursor_kind) == 32, "Ui3dHitRect.cursor_kind: bridge offset == 32");
_Static_assert(offsetof(coax_t_Ui3dHitRect, cursor_kind) == 32, "Ui3dHitRect.cursor_kind: coax offset == 32");
_Static_assert(offsetof(cui3d_hit_rect_t, a11y_role) == 36, "Ui3dHitRect.a11y_role: bridge offset == 36");
_Static_assert(offsetof(coax_t_Ui3dHitRect, a11y_role) == 36, "Ui3dHitRect.a11y_role: coax offset == 36");
_Static_assert(offsetof(cui3d_hit_rect_t, label_offset) == 40, "Ui3dHitRect.label_offset: bridge offset == 40");
_Static_assert(offsetof(coax_t_Ui3dHitRect, label_offset) == 40, "Ui3dHitRect.label_offset: coax offset == 40");
_Static_assert(offsetof(cui3d_hit_rect_t, label_len) == 44, "Ui3dHitRect.label_len: bridge offset == 44");
_Static_assert(offsetof(coax_t_Ui3dHitRect, label_len) == 44, "Ui3dHitRect.label_len: coax offset == 44");

// Ui3dFrameCursors (runtime/local/ui/ui3d/frame_emit.coax): 32 B, align 4 B, 0 pad bytes
_Static_assert(sizeof(cui3d_frame_cursors_t) == 32, "Ui3dFrameCursors: bridge size == 32 B");
_Static_assert(_Alignof(cui3d_frame_cursors_t) == 4, "Ui3dFrameCursors: bridge align == 4 B");
_Static_assert(sizeof(coax_t_Ui3dFrameCursors) == 32, "Ui3dFrameCursors: coax size == 32 B");
_Static_assert(_Alignof(coax_t_Ui3dFrameCursors) == 4, "Ui3dFrameCursors: coax align == 4 B");
_Static_assert(offsetof(cui3d_frame_cursors_t, slab_count) == 0, "Ui3dFrameCursors.slab_count: bridge offset == 0");
_Static_assert(offsetof(coax_t_Ui3dFrameCursors, slab_count) == 0, "Ui3dFrameCursors.slab_count: coax offset == 0");
_Static_assert(offsetof(cui3d_frame_cursors_t, text_run_count) == 4, "Ui3dFrameCursors.text_run_count: bridge offset == 4");
_Static_assert(offsetof(coax_t_Ui3dFrameCursors, text_run_count) == 4, "Ui3dFrameCursors.text_run_count: coax offset == 4");
_Static_assert(offsetof(cui3d_frame_cursors_t, hit_count) == 8, "Ui3dFrameCursors.hit_count: bridge offset == 8");
_Static_assert(offsetof(coax_t_Ui3dFrameCursors, hit_count) == 8, "Ui3dFrameCursors.hit_count: coax offset == 8");
_Static_assert(offsetof(cui3d_frame_cursors_t, a11y_count) == 12, "Ui3dFrameCursors.a11y_count: bridge offset == 12");
_Static_assert(offsetof(coax_t_Ui3dFrameCursors, a11y_count) == 12, "Ui3dFrameCursors.a11y_count: coax offset == 12");
_Static_assert(offsetof(cui3d_frame_cursors_t, utf8_bytes_used) == 16, "Ui3dFrameCursors.utf8_bytes_used: bridge offset == 16");
_Static_assert(offsetof(coax_t_Ui3dFrameCursors, utf8_bytes_used) == 16, "Ui3dFrameCursors.utf8_bytes_used: coax offset == 16");
_Static_assert(offsetof(cui3d_frame_cursors_t, has_airlock) == 20, "Ui3dFrameCursors.has_airlock: bridge offset == 20");
_Static_assert(offsetof(coax_t_Ui3dFrameCursors, has_airlock) == 20, "Ui3dFrameCursors.has_airlock: coax offset == 20");
_Static_assert(offsetof(cui3d_frame_cursors_t, dirty_flags) == 24, "Ui3dFrameCursors.dirty_flags: bridge offset == 24");
_Static_assert(offsetof(coax_t_Ui3dFrameCursors, dirty_flags) == 24, "Ui3dFrameCursors.dirty_flags: coax offset == 24");
_Static_assert(offsetof(cui3d_frame_cursors_t, frame_seq) == 28, "Ui3dFrameCursors.frame_seq: bridge offset == 28");
_Static_assert(offsetof(coax_t_Ui3dFrameCursors, frame_seq) == 28, "Ui3dFrameCursors.frame_seq: coax offset == 28");

// Ui3dInputEvent (runtime/local/ui/ui3d/frame_emit.coax): 32 B, align 4 B, 0 pad bytes
_Static_assert(sizeof(cui3d_input_event_t) == 32, "Ui3dInputEvent: bridge size == 32 B");
_Static_assert(_Alignof(cui3d_input_event_t) == 4, "Ui3dInputEvent: bridge align == 4 B");
_Static_assert(offsetof(cui3d_input_event_t, event_kind) == 0, "Ui3dInputEvent.event_kind: bridge offset == 0");
_Static_assert(offsetof(cui3d_input_event_t, x_pt) == 4, "Ui3dInputEvent.x_pt: bridge offset == 4");
_Static_assert(offsetof(cui3d_input_event_t, y_pt) == 8, "Ui3dInputEvent.y_pt: bridge offset == 8");
_Static_assert(offsetof(cui3d_input_event_t, delta_y_pt) == 12, "Ui3dInputEvent.delta_y_pt: bridge offset == 12");
_Static_assert(offsetof(cui3d_input_event_t, viewport_w_pt) == 16, "Ui3dInputEvent.viewport_w_pt: bridge offset == 16");
_Static_assert(offsetof(cui3d_input_event_t, viewport_h_pt) == 20, "Ui3dInputEvent.viewport_h_pt: bridge offset == 20");
_Static_assert(offsetof(cui3d_input_event_t, key_code) == 24, "Ui3dInputEvent.key_code: bridge offset == 24");
_Static_assert(offsetof(cui3d_input_event_t, modifiers) == 28, "Ui3dInputEvent.modifiers: bridge offset == 28");

// Ui3dAction (runtime/local/ui/ui3d/frame_emit.coax): 24 B, align 8 B, 0 pad bytes
_Static_assert(sizeof(cui3d_ui_action_t) == 24, "Ui3dAction: bridge size == 24 B");
_Static_assert(_Alignof(cui3d_ui_action_t) == 8, "Ui3dAction: bridge align == 8 B");
_Static_assert(sizeof(coax_t_Ui3dAction) == 24, "Ui3dAction: coax size == 24 B");
_Static_assert(_Alignof(coax_t_Ui3dAction) == 8, "Ui3dAction: coax align == 8 B");
_Static_assert(offsetof(cui3d_ui_action_t, action_kind) == 0, "Ui3dAction.action_kind: bridge offset == 0");
_Static_assert(offsetof(coax_t_Ui3dAction, action_kind) == 0, "Ui3dAction.action_kind: coax offset == 0");
_Static_assert(offsetof(cui3d_ui_action_t, index_arg) == 4, "Ui3dAction.index_arg: bridge offset == 4");
_Static_assert(offsetof(coax_t_Ui3dAction, index_arg) == 4, "Ui3dAction.index_arg: coax offset == 4");
_Static_assert(offsetof(cui3d_ui_action_t, cursor_kind) == 8, "Ui3dAction.cursor_kind: bridge offset == 8");
_Static_assert(offsetof(coax_t_Ui3dAction, cursor_kind) == 8, "Ui3dAction.cursor_kind: coax offset == 8");
_Static_assert(offsetof(cui3d_ui_action_t, flags) == 12, "Ui3dAction.flags: bridge offset == 12");
_Static_assert(offsetof(coax_t_Ui3dAction, flags) == 12, "Ui3dAction.flags: coax offset == 12");
_Static_assert(offsetof(cui3d_ui_action_t, id_hash) == 16, "Ui3dAction.id_hash: bridge offset == 16");
_Static_assert(offsetof(coax_t_Ui3dAction, id_hash) == 16, "Ui3dAction.id_hash: coax offset == 16");

#endif // COALESCE_UI3D_ABI_ASSERTS_H
