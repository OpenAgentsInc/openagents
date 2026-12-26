// Thin C11 wrapper forwarding macOS Swift PureGpuDesktopEngine calls into #authority Coax Generated/coalesce_ui3d_demo.c with compile-time ABI static_asserts.
#include <stddef.h>
#include <string.h>
#include "coalesce-ui3d-bridge.h"
#include "coalesce_ui3d_demo.h"

_Static_assert(sizeof(cui3d_theme_globals_t) == 192, "ThemeGpuGlobals == 192 B");
_Static_assert(sizeof(coax_t_ThemeGpuGlobals) == 192, "coax_t_ThemeGpuGlobals == 192 B");
_Static_assert(sizeof(cui3d_instance_t) == 96, "Ui3dInstance == 96 B");
_Static_assert(sizeof(coax_t_Ui3dInstance) == 96, "coax_t_Ui3dInstance == 96 B");
_Static_assert(sizeof(cui3d_glyph_quad_t) == 64, "GlyphQuadInstance == 64 B");
_Static_assert(sizeof(coax_t_GlyphQuadInstance) == 64, "coax_t_GlyphQuadInstance == 64 B");
_Static_assert(sizeof(cui3d_input_airlock_rect_t) == 32, "InputAirlockRect == 32 B");
_Static_assert(sizeof(coax_t_InputAirlockRect) == 32, "coax_t_InputAirlockRect == 32 B");
_Static_assert(sizeof(cui3d_a11y_node_rect_t) == 48, "A11yNodeRect == 48 B");
_Static_assert(sizeof(coax_t_A11yNodeRect) == 48, "coax_t_A11yNodeRect == 48 B");
_Static_assert(offsetof(cui3d_a11y_node_rect_t, node_id) == offsetof(coax_t_A11yNodeRect, node_id), "A11yNodeRect.node_id offset");
_Static_assert(sizeof(cui3d_slab_header_t) == 64, "GpuDrawSlabHeader == 64 B");
_Static_assert(sizeof(coax_t_GpuDrawSlabHeader) == 64, "coax_t_GpuDrawSlabHeader == 64 B");
_Static_assert(offsetof(cui3d_slab_header_t, input_airlock) == offsetof(coax_t_GpuDrawSlabHeader, input_airlock), "GpuDrawSlabHeader.input_airlock offset");
_Static_assert(sizeof(cui3d_zeratul_approval_broker_t) == sizeof(coax_t_ZeratulApprovalBroker), "ZeratulApprovalBroker layout match");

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

cui3d_theme_globals_t cui3d_bridge_theme_globals(
    uint32_t theme_code,
    float width_phys,
    float height_phys,
    float dpr,
    float time_sec,
    float delta_sec,
    uint32_t reduced_motion,
    float voice_energy
) {
    coax_t_ThemeGpuGlobals g = cui3d_theme_globals(
        theme_code, width_phys, height_phys, dpr, time_sec, delta_sec, reduced_motion, voice_energy
    );
    cui3d_theme_globals_t out;
    memcpy(&out, &g, sizeof(out));
    return out;
}

bool cui3d_bridge_zeratul_is_exploratory_tool(uint32_t tool_kind) {
    return cui3d_zeratul_is_exploratory_tool(tool_kind);
}

bool cui3d_bridge_zeratul_should_coalesce_burst(uint32_t prev_turn_kind, uint32_t next_tool_kind) {
    return cui3d_zeratul_should_coalesce_burst(prev_turn_kind, next_tool_kind);
}

bool cui3d_bridge_zeratul_scroll_follow_next(bool is_following_tail, bool at_bottom, uint32_t event_code) {
    return cui3d_zeratul_scroll_follow_next(is_following_tail, at_bottom, event_code);
}

void cui3d_bridge_zeratul_fenwick_clear(int64_t *tree, size_t tree_len, int64_t *heights, size_t heights_len) {
    if (!tree || !heights || tree_len == 0 || heights_len == 0) return;
    coax_v_s64 tv = {tree, (int64_t)tree_len};
    coax_v_s64 hv = {heights, (int64_t)heights_len};
    cui3d_zeratul_fenwick_clear(tv, hv);
}

void cui3d_bridge_zeratul_fenwick_set_height(
    int64_t *tree,
    size_t tree_len,
    int64_t *heights,
    size_t heights_len,
    int64_t idx_1based,
    int64_t new_height_px
) {
    if (!tree || !heights || tree_len == 0 || heights_len == 0) return;
    coax_v_s64 tv = {tree, (int64_t)tree_len};
    coax_v_s64 hv = {heights, (int64_t)heights_len};
    cui3d_zeratul_fenwick_set_height(tv, hv, idx_1based, new_height_px);
}

int64_t cui3d_bridge_zeratul_fenwick_prefix(const int64_t *tree, size_t tree_len, int64_t active_count, int64_t idx_1based) {
    if (!tree || tree_len == 0) return 0;
    coax_rv_s64 tv = {tree, (int64_t)tree_len};
    return cui3d_zeratul_fenwick_prefix(tv, active_count, idx_1based);
}

int64_t cui3d_bridge_zeratul_fenwick_first_visible(const int64_t *tree, size_t tree_len, int64_t active_count, int64_t scroll_top_px) {
    if (!tree || tree_len == 0) return 0;
    coax_rv_s64 tv = {tree, (int64_t)tree_len};
    return cui3d_zeratul_fenwick_first_visible(tv, active_count, scroll_top_px);
}

cui3d_zeratul_approval_broker_t cui3d_bridge_zeratul_approval_init(uint64_t approval_id, uint32_t risk_bps) {
    coax_t_ZeratulApprovalBroker b = cui3d_zeratul_approval_init(approval_id, risk_bps);
    cui3d_zeratul_approval_broker_t out;
    memcpy(&out, &b, sizeof(out));
    return out;
}

bool cui3d_bridge_zeratul_approval_settle(
    cui3d_zeratul_approval_broker_t *broker,
    uint64_t approval_id,
    uint32_t decision,
    uint64_t epoch
) {
    if (!broker) return false;
    coax_v_t_ZeratulApprovalBroker bv = {(coax_t_ZeratulApprovalBroker *)broker, 1};
    return cui3d_zeratul_approval_settle(bv, approval_id, decision, epoch);
}

int64_t pmc_bridge_fuzzy_score(const char *candidate, const char *query) {
    if (!candidate || !query) return -1;
    size_t qlen = strlen(query);
    if (qlen == 0) return 0;
    size_t clen = strlen(candidate);
    if (qlen > clen) return -1;

    int64_t score = 0;
    size_t qi = 0;
    int64_t consecutive = 0;
    for (size_t ci = 0; ci < clen && qi < qlen; ci++) {
        unsigned char cc = (unsigned char)candidate[ci];
        unsigned char qc = (unsigned char)query[qi];
        unsigned char cl = (cc >= 'A' && cc <= 'Z') ? (unsigned char)(cc + 32) : cc;
        unsigned char ql = (qc >= 'A' && qc <= 'Z') ? (unsigned char)(qc + 32) : qc;
        if (cl == ql) {
            score += 10;
            if (cc == qc) score += 2;
            if (ci == 0 || candidate[ci - 1] == '/' || candidate[ci - 1] == '_' ||
                candidate[ci - 1] == '-' || candidate[ci - 1] == '.') {
                score += 14;
            }
            consecutive++;
            score += consecutive * 4;
            qi++;
        } else {
            consecutive = 0;
            score -= 1;
        }
    }
    return (qi == qlen) ? (score - (int64_t)(clen - qlen)) : -1;
}
