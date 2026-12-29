#include "zeratul-local-loop-bridge.h"
#include "zeratul_local_loop.h"
#include "qwen4_constrained_decode.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

struct zll_bridge_state {
    coax_t_ZllLoopState inner;
    coax_t_ZllWorkingMemory wm;
};

static size_t copy_coax_str(coax_string s, char *out, size_t cap) {
    if (!out || cap == 0) return 0;
    if (!s.data || s.count <= 0) {
        out[0] = '\0';
        return 0;
    }
    size_t n = (size_t)s.count;
    if (n >= cap) n = cap - 1;
    memcpy(out, s.data, n);
    out[n] = '\0';
    return n;
}

zll_bridge_state_t *zll_bridge_state_new(void) {
    zll_bridge_state_t *st = (zll_bridge_state_t *)calloc(1, sizeof(zll_bridge_state_t));
    if (!st) return NULL;
    coax_v_t_ZllLoopState v = { &st->inner, 1 };
    zll_state_init(v);
    coax_v_t_ZllWorkingMemory wv = { &st->wm, 1 };
    zll_wm_init(wv);
    return st;
}

void zll_bridge_state_free(zll_bridge_state_t *st) {
    free(st);
}

int32_t zll_bridge_tool_count(void) {
    return (int32_t)zll_tool_count();
}

uint32_t zll_bridge_allowed_tool_mask(bool has_repo_pack) {
    return zll_allowed_tool_mask(has_repo_pack);
}

bool zll_bridge_tool_is_callable(int32_t tool_id, uint32_t allowed_mask) {
    return zll_tool_is_callable((int64_t)tool_id, allowed_mask);
}

bool zll_bridge_tool_accepts_repo_path(int32_t tool_id) {
    return zll_tool_accepts_repo_path((int64_t)tool_id);
}

size_t zll_bridge_tool_name(int32_t tool_id, char *out, size_t cap) {
    return copy_coax_str(zll_tool_name((int64_t)tool_id), out, cap);
}

int32_t zll_bridge_tool_id_from_name(const char *name) {
    if (!name) return -1;
    coax_string s = { name, (int64_t)strlen(name) };
    return (int32_t)zll_tool_id_from_name(s);
}

size_t zll_bridge_tool_menu_summary(int32_t tool_id, char *out, size_t cap) {
    return copy_coax_str(zll_tool_menu_summary((int64_t)tool_id), out, cap);
}

size_t zll_bridge_tool_schema_json(int32_t tool_id, char *out, size_t cap) {
    return copy_coax_str(zll_tool_schema_json((int64_t)tool_id), out, cap);
}

size_t zll_bridge_canonical_tool_list(char *out, size_t cap) {
    if (!out || cap == 0) return 0;
    size_t pos = 0;
    int64_t cnt = zll_tool_count();
    for (int64_t i = 1; i < cnt; i++) {
        coax_string nm = zll_tool_name(i);
        if (!nm.data || nm.count <= 0) continue;
        if (pos > 0 && pos + 2 < cap) {
            out[pos++] = ',';
            out[pos++] = ' ';
        }
        size_t n = (size_t)nm.count;
        if (pos + n >= cap) break;
        memcpy(out + pos, nm.data, n);
        pos += n;
    }
    out[pos] = '\0';
    return pos;
}

uint64_t zll_bridge_fnv1a64(const char *text) {
    if (!text) return zll_fnv1a64((coax_string){ "", 0 });
    coax_string s = { text, (int64_t)strlen(text) };
    return zll_fnv1a64(s);
}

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
) {
    coax_t_ZllLoopState copy = st ? st->inner : (coax_t_ZllLoopState){0};
    coax_v_t_ZllLoopState v = st ? (coax_v_t_ZllLoopState){ &copy, 1 } : (coax_v_t_ZllLoopState){ NULL, 0 };
    coax_t_ZllRoundPlan p = zll_plan_round_for_state(
        v,
        (int64_t)round_idx,
        (int64_t)max_rounds,
        (int64_t)max_ctx,
        (int64_t)prompt_est_tokens,
        has_repo_pack,
        (int64_t)s1_route_class,
        (int64_t)s1_action_id,
        (int64_t)s1_action_conf_q15
    );
    zll_bridge_round_plan_t out;
    out.mode = (int32_t)p.mode;
    out.allowed_tool_mask = p.allowed_tool_mask;
    out.forced_tool_id = (int32_t)p.forced_tool_id;
    out.max_gen_tokens = (int32_t)p.max_gen_tokens;
    out.compact_budget_chars = (int32_t)p.compact_budget_chars;
    return out;
}

int32_t zll_bridge_admit_tool_call(
    zll_bridge_state_t *st,
    int32_t tool_id,
    const char *args_json,
    uint32_t allowed_mask
) {
    if (!st) return ZLL_BRIDGE_ADMIT_INVALID;
    uint64_t h = zll_bridge_fnv1a64(args_json ? args_json : "{}");
    coax_v_t_ZllLoopState v = { &st->inner, 1 };
    return (int32_t)zll_admit_tool_call(v, (int64_t)tool_id, h, allowed_mask);
}

bool zll_bridge_record_tool_outcome(
    zll_bridge_state_t *st,
    int32_t tool_id,
    bool ok
) {
    if (!st) return true;
    coax_v_t_ZllLoopState v = { &st->inner, 1 };
    return zll_record_tool_outcome(v, (int64_t)tool_id, ok);
}

static bool append_json_escaped(const char *s, size_t len, char *out, size_t cap, size_t *pos) {
    if (*pos + 2 >= cap) return false;
    out[(*pos)++] = '"';
    for (size_t i = 0; i < len; i++) {
        unsigned char c = (unsigned char)s[i];
        if (c == '"' || c == '\\') {
            if (*pos + 2 >= cap) return false;
            out[(*pos)++] = '\\';
            out[(*pos)++] = (char)c;
        } else if (c < 0x20) {
            return false;
        } else {
            if (*pos + 1 >= cap) return false;
            out[(*pos)++] = (char)c;
        }
    }
    if (*pos + 1 >= cap) return false;
    out[(*pos)++] = '"';
    return true;
}

size_t zll_bridge_build_grounded_schema_json(
    int32_t tool_id,
    const char *const *candidate_paths,
    int32_t n_paths,
    char *out,
    size_t cap
) {
    if (!out || cap == 0) return 0;
    size_t base_len = zll_bridge_tool_schema_json(tool_id, out, cap);
    if (base_len == 0 || !zll_tool_accepts_repo_path((int64_t)tool_id) ||
        !candidate_paths || n_paths <= 0) {
        return base_len;
    }

    // Inject `"enum":[...]` into `"path":{"type":"string"}` while respecting JsSchema limits
    // (JS_KEY_MAX = 64 bytes per enum string, JS_MAX_ENUMS = 64, JS_STR_POOL = 8192).
    const char *needle = "\"path\":{\"type\":\"string\"}";
    const char *hit = strstr(out, needle);
    if (!hit) return base_len;

    char *tmp = (char *)malloc(cap);
    if (!tmp) return base_len;

    size_t pfx_len = (size_t)(hit - out);
    size_t needle_len = strlen(needle);
    size_t sfx_len = base_len - (pfx_len + needle_len);
    size_t pos = 0;

    const char *open_enum = "\"path\":{\"type\":\"string\",\"enum\":[";
    size_t open_len = strlen(open_enum);
    if (pfx_len + open_len + sfx_len + 16 >= cap) {
        free(tmp);
        return base_len;
    }
    memcpy(tmp + pos, out, pfx_len);
    pos += pfx_len;
    memcpy(tmp + pos, open_enum, open_len);
    pos += open_len;

    int32_t added = 0;
    size_t enum_bytes = 0;
    for (int32_t i = 0; i < n_paths && added < 48; i++) {
        const char *p = candidate_paths[i];
        if (!p || !p[0]) continue;
        size_t pl = strlen(p);
        if (pl == 0 || pl > 64 || enum_bytes + pl > 3500) continue;
        if (added > 0) {
            if (pos + 2 >= cap) break;
            tmp[pos++] = ',';
        }
        size_t saved = pos;
        if (!append_json_escaped(p, pl, tmp, cap - sfx_len - 4, &pos)) {
            pos = saved;
            if (added > 0 && pos > 0 && tmp[pos - 1] == ',') pos--;
            break;
        }
        enum_bytes += pl;
        added++;
    }

    if (added == 0) {
        free(tmp);
        return base_len;
    }
    if (pos + 2 + sfx_len >= cap) {
        free(tmp);
        return base_len;
    }
    tmp[pos++] = ']';
    tmp[pos++] = '}';
    memcpy(tmp + pos, hit + needle_len, sfx_len);
    pos += sfx_len;
    tmp[pos] = '\0';

    // Validate compiled JsSchema with #authority ink_js_compile_schema; fall back to base on any overflow
    coax_t_JsSchema *sc = (coax_t_JsSchema *)calloc(1, sizeof(coax_t_JsSchema));
    bool valid = false;
    if (sc) {
        coax_v_t_JsSchema scv = { sc, 1 };
        coax_string s = { tmp, (int64_t)pos };
        valid = (ink_js_compile_schema(scv, s) == 1);
        free(sc);
    }
    if (!valid) {
        free(tmp);
        return base_len;
    }
    memcpy(out, tmp, pos + 1);
    free(tmp);
    return pos;
}

static coax_string cstr_to_coax(const char *s) {
    if (!s) return (coax_string){ "", 0 };
    return (coax_string){ s, (int64_t)strlen(s) };
}

int32_t zll_bridge_wm_estimate_tokens(int32_t byte_len) {
    return (int32_t)zll_wm_estimate_tokens((int64_t)byte_len);
}

int32_t zll_bridge_wm_set_goal(
    zll_bridge_state_t *st,
    const char *goal,
    const char *repo_ctx,
    int32_t round_idx,
    int32_t max_rounds
) {
    if (!st) return 0;
    coax_v_t_ZllWorkingMemory wv = { &st->wm, 1 };
    return (int32_t)zll_wm_set_goal(wv, cstr_to_coax(goal), cstr_to_coax(repo_ctx), (int64_t)round_idx, (int64_t)max_rounds);
}

int32_t zll_bridge_wm_upsert_file_slot(
    zll_bridge_state_t *st,
    const char *path,
    int32_t start_line,
    int32_t end_line,
    int32_t relevance_q15,
    const char *excerpt
) {
    if (!st) return 0;
    coax_v_t_ZllWorkingMemory wv = { &st->wm, 1 };
    return (int32_t)zll_wm_upsert_file_slot(
        wv,
        cstr_to_coax(path),
        (int64_t)start_line,
        (int64_t)end_line,
        (int64_t)relevance_q15,
        cstr_to_coax(excerpt)
    );
}

int32_t zll_bridge_wm_record_tool_digest(
    zll_bridge_state_t *st,
    int32_t tool_id,
    int32_t round_idx,
    bool ok,
    const char *label,
    const char *digest
) {
    if (!st) return 0;
    coax_v_t_ZllWorkingMemory wv = { &st->wm, 1 };
    return (int32_t)zll_wm_record_tool_digest(
        wv,
        (int64_t)tool_id,
        (int64_t)round_idx,
        ok,
        cstr_to_coax(label),
        cstr_to_coax(digest)
    );
}

size_t zll_bridge_wm_compile_prompt(
    zll_bridge_state_t *st,
    int32_t stage,
    uint32_t allowed_mask,
    int32_t target_tool_id,
    const char *extra_note,
    int32_t max_prompt_bytes,
    char *out,
    size_t cap
) {
    if (!st || !out || cap <= 1) return 0;
    coax_v_t_ZllWorkingMemory wv = { &st->wm, 1 };
    coax_v_u8 ov = { (uint8_t *)out, (int64_t)(cap - 1) };
    int64_t n = zll_wm_compile_prompt(
        wv,
        (int64_t)stage,
        allowed_mask,
        (int64_t)target_tool_id,
        cstr_to_coax(extra_note),
        (int64_t)max_prompt_bytes,
        ov
    );
    if (n < 0) n = 0;
    if ((size_t)n >= cap) n = (int64_t)(cap - 1);
    out[n] = '\0';
    return (size_t)n;
}

int32_t zll_bridge_wm_evidence_count(const zll_bridge_state_t *st) {
    return st ? (int32_t)st->wm.evidence.count : 0;
}

int32_t zll_bridge_wm_evidence_evicted(const zll_bridge_state_t *st) {
    return st ? (int32_t)st->wm.evidence.evicted : 0;
}

int32_t zll_bridge_wm_file_count(const zll_bridge_state_t *st) {
    return st ? (int32_t)st->wm.file_count : 0;
}
