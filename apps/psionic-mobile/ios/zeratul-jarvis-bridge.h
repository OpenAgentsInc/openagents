// Firm reason: 6 (opaque C header exposing #authority Coax zeratul-workbench-3d JARVIS UI navigation state to Swift PureGpuZeratulViewController).
#ifndef PSIONIC_MOBILE_ZERATUL_JARVIS_BRIDGE_H
#define PSIONIC_MOBILE_ZERATUL_JARVIS_BRIDGE_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct {
    int32_t op;
    int32_t key_id;
    int32_t value_code;
    int32_t target_id;
    int32_t alias_id;
    int32_t pane_kind;
    int32_t zone;
    int32_t min_mode;
    int32_t mesh_id;
    int32_t grid_x;
    int32_t grid_z;
    int32_t every_nth;
    int32_t offset;
    int32_t filter_kind;
    int32_t filter_zone;
    int32_t batch_sub_op;
    uint32_t confirm_flag;
} cui3d_jarvis_op_t;

typedef struct {
    int32_t pane_id;
    int32_t kind;
    int32_t zone;
    int32_t state;
    uint32_t focused;
    uint32_t dirty;
} cui3d_jarvis_pane_t;

typedef struct {
    int32_t obj_id;
    int32_t pane_id;
    int32_t mesh_id;
    int32_t grid_x;
    int32_t grid_z;
} cui3d_jarvis_floor_t;

typedef struct {
    uint32_t jarvis_enabled;
    uint32_t voice_enabled;
    uint32_t accent_code;
    uint32_t has_pending_confirm;
    uint32_t can_undo;
    int32_t last_status;
    int32_t pane_count;
    int32_t floor_count;
    float accent_r;
    float accent_g;
    float accent_b;
    cui3d_jarvis_pane_t panes[8];
    cui3d_jarvis_floor_t floor_objs[6];
} cui3d_jarvis_snapshot_t;

const char *cui3d_bridge_jarvis_schema_id(void);
void cui3d_bridge_jarvis_reset(bool enabled);
void cui3d_bridge_jarvis_set_enabled(bool enabled);
cui3d_jarvis_snapshot_t cui3d_bridge_jarvis_snapshot(void);
int32_t cui3d_bridge_jarvis_apply_ops(const cui3d_jarvis_op_t *ops, size_t count, bool confirmed);
int32_t cui3d_bridge_jarvis_confirm_pending(void);
bool cui3d_bridge_jarvis_cancel_pending(void);
bool cui3d_bridge_jarvis_undo_last(void);
bool cui3d_bridge_jarvis_restore_floor_slot(int32_t floor_idx);
float cui3d_bridge_jarvis_floor_card_x(int32_t slot_idx, int32_t slot_count, float viewport_w, float card_w, float gap_w);

#ifdef __cplusplus
}
#endif

#endif
