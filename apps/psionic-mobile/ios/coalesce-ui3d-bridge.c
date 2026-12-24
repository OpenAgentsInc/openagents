// Firm reason: 6 (thin C wrapper forwarding Swift Pure-GPU Component Library calls into #authority Coax compiled in Generated/coalesce_ui3d_demo.c).
#include "coalesce-ui3d-bridge.h"
#include "coalesce_ui3d_demo.h"

const char *cui3d_bridge_schema_id(void) {
    return cui3d_schema_id().data;
}

cui3d_spring_result_t cui3d_bridge_spring_step(
    float pos,
    float vel,
    float target,
    float stiffness,
    float damping,
    float dt_raw
) {
    coax_t_SpringStep s = cui3d_spring_step(pos, vel, target, stiffness, damping, dt_raw);
    return (cui3d_spring_result_t){s.pos, s.vel};
}

float cui3d_bridge_quantize_shift(float offset_pt, float dpr) {
    return cui3d_quantize_shift(offset_pt, dpr);
}

float cui3d_bridge_stream_token_alpha(float age_ms) {
    return cui3d_stream_token_alpha(age_ms);
}

float cui3d_bridge_stream_token_lift_pt(float age_ms, float dpr) {
    return cui3d_stream_token_lift_pt(age_ms, dpr);
}

int64_t cui3d_bridge_vlist_prefix(const int64_t *heights, size_t count, int64_t upto) {
    if (!heights || count == 0) {
        return 0;
    }
    return cui3d_vlist_prefix_from_heights(
        (coax_v_s64){(int64_t *)(uintptr_t)heights, (int64_t)count},
        upto
    );
}

int64_t cui3d_bridge_vlist_first_visible(const int64_t *heights, size_t count, int64_t scroll_y) {
    if (!heights || count == 0) {
        return 0;
    }
    return cui3d_vlist_first_visible_from_heights(
        (coax_v_s64){(int64_t *)(uintptr_t)heights, (int64_t)count},
        scroll_y
    );
}

bool cui3d_bridge_scroll_follow_next(
    bool was_following,
    bool user_scrolled_up,
    bool tapped_latest,
    float distance_from_bottom_pt
) {
    return cui3d_scroll_follow_next(was_following, user_scrolled_up, tapped_latest, distance_from_bottom_pt);
}

int64_t cui3d_bridge_admit_approval(int64_t current_state, int64_t action) {
    return cui3d_admit_approval(current_state, action);
}
