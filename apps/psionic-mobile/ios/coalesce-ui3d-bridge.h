// Firm reason: 6 (opaque C header exposing #authority Coax 3D UI demo math to Swift).
#ifndef PSIONIC_MOBILE_COALESCE_UI3D_BRIDGE_H
#define PSIONIC_MOBILE_COALESCE_UI3D_BRIDGE_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct {
    float pos;
    float vel;
} cui3d_spring_result_t;

const char *cui3d_bridge_schema_id(void);
cui3d_spring_result_t cui3d_bridge_spring_step(
    float pos,
    float vel,
    float target,
    float stiffness,
    float damping,
    float dt_raw
);
float cui3d_bridge_quantize_shift(float offset_pt, float dpr);
float cui3d_bridge_stream_token_alpha(float age_ms);
float cui3d_bridge_stream_token_lift_pt(float age_ms, float dpr);
int64_t cui3d_bridge_vlist_prefix(const int64_t *heights, size_t count, int64_t upto);
int64_t cui3d_bridge_vlist_first_visible(const int64_t *heights, size_t count, int64_t scroll_y);
bool cui3d_bridge_scroll_follow_next(
    bool was_following,
    bool user_scrolled_up,
    bool tapped_latest,
    float distance_from_bottom_pt
);
int64_t cui3d_bridge_admit_approval(int64_t current_state, int64_t action);

#ifdef __cplusplus
}
#endif

#endif
