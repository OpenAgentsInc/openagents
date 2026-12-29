#ifndef PSIONIC_MOBILE_ZERATUL_LOCAL_LOOP_BRIDGE_H
#define PSIONIC_MOBILE_ZERATUL_LOCAL_LOOP_BRIDGE_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define ZLL_BRIDGE_TOOL_ANSWER        0
#define ZLL_BRIDGE_TOOL_COUNT         17

#define ZLL_BRIDGE_MODE_SELECT_ACTION 0
#define ZLL_BRIDGE_MODE_FORCED_TOOL   1
#define ZLL_BRIDGE_MODE_FORCE_ANSWER  2

#define ZLL_BRIDGE_ADMIT_INVALID      -1
#define ZLL_BRIDGE_ADMIT_DUP_FORCE    0
#define ZLL_BRIDGE_ADMIT_OK           1

typedef struct {
    int32_t  mode;
    uint32_t allowed_tool_mask;
    int32_t  forced_tool_id;
    int32_t  max_gen_tokens;
    int32_t  compact_budget_chars;
} zll_bridge_round_plan_t;

typedef struct zll_bridge_state zll_bridge_state_t;

zll_bridge_state_t *zll_bridge_state_new(void);
void zll_bridge_state_free(zll_bridge_state_t *st);

int32_t zll_bridge_tool_count(void);
uint32_t zll_bridge_allowed_tool_mask(bool has_repo_pack);
bool zll_bridge_tool_is_callable(int32_t tool_id, uint32_t allowed_mask);
bool zll_bridge_tool_accepts_repo_path(int32_t tool_id);
size_t zll_bridge_tool_name(int32_t tool_id, char *out, size_t cap);
int32_t zll_bridge_tool_id_from_name(const char *name);
size_t zll_bridge_tool_menu_summary(int32_t tool_id, char *out, size_t cap);
size_t zll_bridge_tool_schema_json(int32_t tool_id, char *out, size_t cap);
size_t zll_bridge_canonical_tool_list(char *out, size_t cap);

uint64_t zll_bridge_fnv1a64(const char *text);

zll_bridge_round_plan_t zll_bridge_plan_round(
    const zll_bridge_state_t *st,
    int32_t round_idx,
    int32_t max_rounds,
    int32_t max_ctx,
    int32_t prompt_est_tokens,
    bool has_repo_pack,
    int32_t s1_route_class,
    int32_t s1_action_id,
    int32_t s1_action_conf_q15
);

int32_t zll_bridge_admit_tool_call(
    zll_bridge_state_t *st,
    int32_t tool_id,
    const char *args_json,
    uint32_t allowed_mask
);

bool zll_bridge_record_tool_outcome(
    zll_bridge_state_t *st,
    int32_t tool_id,
    bool ok
);

// Builds a JsSchema JSON for `tool_id`, injecting `path` enum grounding when `tool_id`
// accepts repo paths and valid candidate paths (`<= 64` bytes each) are provided.
size_t zll_bridge_build_grounded_schema_json(
    int32_t tool_id,
    const char *const *candidate_paths,
    int32_t n_paths,
    char *out,
    size_t cap
);

#ifdef __cplusplus
}
#endif

#endif
