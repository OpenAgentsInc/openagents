// Firm reason: 6 (thin C11 wrapper forwarding Swift PureGpuZeratulViewController calls into #authority Coax Generated/zeratul_workbench_3d.c).
#include <string.h>
#include "zeratul-jarvis-bridge.h"
#include "zeratul_workbench_3d.h"

static coax_t_MobileJarvisWorkbench g_jarvis_wb;
static bool g_jarvis_wb_inited = false;

static void ensure_jarvis_wb_inited(void) {
    if (!g_jarvis_wb_inited) {
        coax_v_t_MobileJarvisWorkbench v = {&g_jarvis_wb, 1};
        (void)zwb3d_init(v, false);
        g_jarvis_wb_inited = true;
    }
}

const char *cui3d_bridge_jarvis_schema_id(void) {
    return zwb3d_schema_id().data;
}

void cui3d_bridge_jarvis_reset(bool enabled) {
    coax_v_t_MobileJarvisWorkbench v = {&g_jarvis_wb, 1};
    (void)zwb3d_init(v, enabled);
    g_jarvis_wb_inited = true;
}

void cui3d_bridge_jarvis_set_enabled(bool enabled) {
    ensure_jarvis_wb_inited();
    g_jarvis_wb.jarvis_enabled = enabled;
}

cui3d_jarvis_snapshot_t cui3d_bridge_jarvis_snapshot(void) {
    ensure_jarvis_wb_inited();
    cui3d_jarvis_snapshot_t snap;
    memset(&snap, 0, sizeof(snap));
    int64_t acc = zwb3d_active_accent_code(g_jarvis_wb);
    snap.jarvis_enabled = g_jarvis_wb.jarvis_enabled ? 1u : 0u;
    snap.voice_enabled = zwb3d_voice_is_enabled(g_jarvis_wb) ? 1u : 0u;
    snap.accent_code = (uint32_t)(acc >= 0 ? acc : 0);
    snap.has_pending_confirm = g_jarvis_wb.has_pending_confirm ? 1u : 0u;
    snap.can_undo = g_jarvis_wb.last_undo.valid ? 1u : 0u;
    snap.last_status = (int32_t)g_jarvis_wb.last_status;
    snap.accent_r = zwb3d_accent_rgb(acc, 0);
    snap.accent_g = zwb3d_accent_rgb(acc, 1);
    snap.accent_b = zwb3d_accent_rgb(acc, 2);

    int32_t pc = (int32_t)g_jarvis_wb.scene.pane_count;
    if (pc < 0) pc = 0;
    if (pc > 8) pc = 8;
    snap.pane_count = pc;
    for (int32_t i = 0; i < pc; i++) {
        coax_t_UiPaneSlot p = g_jarvis_wb.scene.panes.e[i];
        snap.panes[i].pane_id = (int32_t)p.pane_id;
        snap.panes[i].kind = (int32_t)p.kind;
        snap.panes[i].zone = (int32_t)p.zone;
        snap.panes[i].state = (int32_t)p.state;
        snap.panes[i].focused = p.focused ? 1u : 0u;
        snap.panes[i].dirty = p.dirty ? 1u : 0u;
    }

    int32_t fc = (int32_t)g_jarvis_wb.scene.floor_count;
    if (fc < 0) fc = 0;
    if (fc > 6) fc = 6;
    snap.floor_count = fc;
    for (int32_t i = 0; i < fc; i++) {
        coax_t_UiFloorSlot f = g_jarvis_wb.scene.floor_objs.e[i];
        snap.floor_objs[i].obj_id = (int32_t)f.obj_id;
        snap.floor_objs[i].pane_id = (int32_t)f.pane_id;
        snap.floor_objs[i].mesh_id = (int32_t)f.mesh_id;
        snap.floor_objs[i].grid_x = (int32_t)f.grid_x;
        snap.floor_objs[i].grid_z = (int32_t)f.grid_z;
    }
    return snap;
}

int32_t cui3d_bridge_jarvis_apply_ops(const cui3d_jarvis_op_t *ops, size_t count, bool confirmed) {
    ensure_jarvis_wb_inited();
    if (!ops || count == 0 || count > 4) {
        return 6;
    }
    coax_t_UiCmdInstruction buf[4];
    memset(buf, 0, sizeof(buf));
    for (size_t i = 0; i < count; i++) {
        buf[i].op = ops[i].op;
        buf[i].key_id = ops[i].key_id;
        buf[i].value_code = ops[i].value_code;
        buf[i].target_id = ops[i].target_id;
        buf[i].alias_id = ops[i].alias_id;
        buf[i].pane_kind = ops[i].pane_kind;
        buf[i].zone = ops[i].zone;
        buf[i].min_mode = ops[i].min_mode;
        buf[i].mesh_id = ops[i].mesh_id;
        buf[i].grid_x = ops[i].grid_x;
        buf[i].grid_z = ops[i].grid_z;
        buf[i].every_nth = ops[i].every_nth;
        buf[i].offset = ops[i].offset;
        buf[i].filter_kind = ops[i].filter_kind;
        buf[i].filter_zone = ops[i].filter_zone;
        buf[i].batch_sub_op = ops[i].batch_sub_op;
        buf[i].confirm_flag = ops[i].confirm_flag != 0;
    }
    coax_v_t_MobileJarvisWorkbench v = {&g_jarvis_wb, 1};
    coax_rv_t_UiCmdInstruction rv = {buf, (int64_t)count};
    return (int32_t)zwb3d_apply_ops(v, rv, confirmed);
}

int32_t cui3d_bridge_jarvis_confirm_pending(void) {
    ensure_jarvis_wb_inited();
    coax_v_t_MobileJarvisWorkbench v = {&g_jarvis_wb, 1};
    return (int32_t)zwb3d_confirm_pending(v);
}

bool cui3d_bridge_jarvis_cancel_pending(void) {
    ensure_jarvis_wb_inited();
    coax_v_t_MobileJarvisWorkbench v = {&g_jarvis_wb, 1};
    return zwb3d_cancel_pending(v);
}

bool cui3d_bridge_jarvis_undo_last(void) {
    ensure_jarvis_wb_inited();
    coax_v_t_MobileJarvisWorkbench v = {&g_jarvis_wb, 1};
    return zwb3d_undo_last(v);
}

bool cui3d_bridge_jarvis_restore_floor_slot(int32_t floor_idx) {
    ensure_jarvis_wb_inited();
    coax_v_t_MobileJarvisWorkbench v = {&g_jarvis_wb, 1};
    return zwb3d_restore_floor_slot(v, (int64_t)floor_idx);
}

float cui3d_bridge_jarvis_floor_card_x(int32_t slot_idx, int32_t slot_count, float viewport_w, float card_w, float gap_w) {
    return zwb3d_floor_card_x((int64_t)slot_idx, (int64_t)slot_count, viewport_w, card_w, gap_w);
}
