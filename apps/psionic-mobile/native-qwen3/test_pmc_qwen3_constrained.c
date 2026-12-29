// Standalone C11 unit test for pmc_qwen3_score_choices + pmc_qwen3_generate_constrained +
// #authority zeratul-local-loop.coax + #authority JsSchema + fenix strict:true tool schemas (#15164).
#define _POSIX_C_SOURCE 200809L
#include "pmc_qwen3.h"
#include "qwen4_constrained_decode.h"
#include "zeratul_local_loop.h"
#include "zeratul-local-loop-bridge.h"

#include <assert.h>
#include <math.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

extern const char *fenix_tassadar_zeratul_tool_schemas_json(void);

// ============================================================================
// Mock Metal Backend with Adversarial Logits & Exact KV-Prefix Instrumentation
// ============================================================================

enum {
    MOCK_MODE_SCORE_CHOICES = 0,
    MOCK_MODE_ADVERSARIAL_JSON = 1,
    MOCK_MODE_ADVERSARIAL_PATH_ENUM = 2,
    MOCK_MODE_ADVERSARIAL_FORBID_TOOL = 3,
    MOCK_MODE_ADVERSARIAL_EMPTY_OBJECT = 4
};

struct pmc_q3_metal_state {
    int32_t vocab_size;
    float  *logits;
    int     mode;
    int     prefill_calls;
    int     prefill_tokens_total;
    int     last_prefill_start_pos;
    int     forward_calls;
    int     decode_step;
    int32_t last_token;

    // Known vocab IDs populated after load
    int32_t id_im_end;
    int32_t id_tool_open;
    int32_t id_tool_frag_a;     // "<tool_"
    int32_t id_tool_frag_b;     // "call>"
    int32_t id_repo_peek;       // "repo_peek"
    int32_t id_repo_let;        // "repo_let"
    int32_t id_repo_log;        // "repo_log"
    int32_t id_read;            // "read"
    int32_t id_answer;          // "ANSWER"
    int32_t id_bogus_key;       // "\"bogus\":"
    int32_t id_bogus_path;      // "OpenAgentsInc/opensources"
    int32_t id_agents_md;       // "AGENTS.md"
    int32_t id_readme_md;       // "README.md"
    int32_t id_prose_a;         // "Grounded "
    int32_t id_prose_b;         // "summary."
    int32_t id_quote;           // "\""
    int32_t id_rbrace;          // "}"
    int32_t id_colon;           // ":"
    int32_t id_comma;           // ","
    int32_t id_path_word;       // "path"
    int32_t id_zero;            // "0"
    int32_t id_five;            // "5"
    int32_t id_true;            // "true"
    int32_t id_letter_b;        // "B"
    int32_t id_letter_c;        // "C"
};

static pmc_q3_metal_state_t *g_mock = NULL;

static void fill_mock_logits(pmc_q3_metal_state_t *st) {
    for (int32_t i = 0; i < st->vocab_size; i++) {
        st->logits[i] = -5.0f;
    }
    if (st->mode == MOCK_MODE_SCORE_CHOICES) {
        // Adversarial: hallucinated tools get +100.0f; legal "repo_log" and "C" get +12.0f; others lower
        if (st->id_repo_peek >= 0) st->logits[st->id_repo_peek] = 100.0f;
        if (st->id_repo_let >= 0)  st->logits[st->id_repo_let]  = 99.0f;
        if (st->id_tool_open >= 0) st->logits[st->id_tool_open] = 98.0f;
        if (st->id_repo_log >= 0)  st->logits[st->id_repo_log]  = 12.0f;
        if (st->id_letter_c >= 0)  st->logits[st->id_letter_c]  = 12.0f;
        if (st->id_read >= 0)      st->logits[st->id_read]      = 6.0f;
        if (st->id_letter_b >= 0)  st->logits[st->id_letter_b]  = 6.0f;
        if (st->id_answer >= 0)    st->logits[st->id_answer]    = 4.0f;
    } else if (st->mode == MOCK_MODE_ADVERSARIAL_JSON) {
        // Adversarial: always rank <tool_call> (+100) and invalid key "\"bogus\":" (+95) highest!
        if (st->id_tool_open >= 0) st->logits[st->id_tool_open] = 100.0f;
        if (st->id_bogus_key >= 0) st->logits[st->id_bogus_key] = 95.0f;
        // Valid JSON values & delimiters (after 1 value token, close string/object cleanly)
        bool should_close = (st->last_token == st->id_agents_md || st->last_token == st->id_five || st->last_token == st->id_true);
        if (st->id_agents_md >= 0) st->logits[st->id_agents_md] = should_close ? 4.0f : 17.0f;
        if (st->id_quote >= 0)     st->logits[st->id_quote]     = should_close ? 16.0f : 8.0f;
        if (st->id_rbrace >= 0)    st->logits[st->id_rbrace]    = 15.0f;
        if (st->id_comma >= 0)     st->logits[st->id_comma]     = 14.0f;
        if (st->id_colon >= 0)     st->logits[st->id_colon]     = 14.0f;
        if (st->id_five >= 0)      st->logits[st->id_five]      = 10.0f;
        if (st->id_true >= 0)      st->logits[st->id_true]      = 10.0f;
        if (st->id_im_end >= 0)    st->logits[st->id_im_end]    = 20.0f;
    } else if (st->mode == MOCK_MODE_ADVERSARIAL_PATH_ENUM) {
        // Adversarial: hallucinated path has +100.0f, valid enum path "AGENTS.md" has +8.0f
        if (st->id_bogus_path >= 0) st->logits[st->id_bogus_path] = 100.0f;
        if (st->id_tool_open >= 0)  st->logits[st->id_tool_open]  = 99.0f;
        if (st->id_agents_md >= 0)  st->logits[st->id_agents_md]  = 8.0f;
        if (st->id_readme_md >= 0)  st->logits[st->id_readme_md]  = 4.0f;
        if (st->id_quote >= 0)      st->logits[st->id_quote]      = 12.0f;
        if (st->id_rbrace >= 0)     st->logits[st->id_rbrace]     = 12.0f;
    } else if (st->mode == MOCK_MODE_ADVERSARIAL_FORBID_TOOL) {
        // Adversarial:
        //   step 0: <tool_call> (+100), <|im_end|> (+99), "<tool_" (+98), "Grounded " (+5)
        //   step 1: if last was "<tool_", "call>" (+100) must be blocked; "summary." (+6) allowed
        //   step 2+: <|im_end|> (+20) now allowed because visible prose was emitted!
        if (st->id_tool_open >= 0) st->logits[st->id_tool_open] = 100.0f;
        if (st->decode_step == 0) {
            if (st->id_im_end >= 0)      st->logits[st->id_im_end]      = 99.0f;
            if (st->id_tool_frag_a >= 0) st->logits[st->id_tool_frag_a] = 98.0f;
            if (st->id_prose_a >= 0)     st->logits[st->id_prose_a]     = 5.0f;
        } else if (st->decode_step == 1) {
            if (st->id_tool_frag_b >= 0) st->logits[st->id_tool_frag_b] = 100.0f;
            if (st->id_prose_a >= 0)     st->logits[st->id_prose_a]     = 10.0f;
            if (st->id_prose_b >= 0)     st->logits[st->id_prose_b]     = 12.0f;
        } else if (st->decode_step == 2) {
            if (st->id_prose_b >= 0)     st->logits[st->id_prose_b]     = 10.0f;
            if (st->id_im_end >= 0)      st->logits[st->id_im_end]      = 20.0f;
        } else {
            if (st->id_im_end >= 0)      st->logits[st->id_im_end]      = 30.0f;
        }
    } else if (st->mode == MOCK_MODE_ADVERSARIAL_EMPTY_OBJECT) {
        if (st->id_tool_open >= 0) st->logits[st->id_tool_open] = 100.0f;
        if (st->id_rbrace >= 0)    st->logits[st->id_rbrace]    = 10.0f;
    }
}

pmc_q3_metal_state_t *pmc_q3_metal_init(
    const void *mmap_base,
    size_t mmap_len,
    uint64_t tensor_data_offset,
    const pmc_q3_metal_cfg_t *cfg,
    char *device_name_out,
    size_t device_name_cap,
    char *err_buf,
    size_t err_cap
) {
    (void)mmap_base; (void)mmap_len; (void)tensor_data_offset; (void)err_buf; (void)err_cap;
    pmc_q3_metal_state_t *st = (pmc_q3_metal_state_t *)calloc(1, sizeof(pmc_q3_metal_state_t));
    assert(st != NULL);
    st->vocab_size = cfg->vocab_size;
    st->logits = (float *)calloc((size_t)cfg->vocab_size, sizeof(float));
    assert(st->logits != NULL);
    if (device_name_out && device_name_cap) snprintf(device_name_out, device_name_cap, "MockMetalTest");
    g_mock = st;
    return st;
}

void pmc_q3_metal_free(pmc_q3_metal_state_t *st) {
    if (!st) return;
    if (g_mock == st) g_mock = NULL;
    free(st->logits);
    free(st);
}

void pmc_q3_metal_reset_kv(pmc_q3_metal_state_t *st) { (void)st; }
void pmc_q3_metal_suspend(pmc_q3_metal_state_t *st) { (void)st; }
void pmc_q3_metal_resume(pmc_q3_metal_state_t *st) { (void)st; }
void pmc_q3_metal_set_abort(pmc_q3_metal_state_t *st, bool aborted) { (void)st; (void)aborted; }

const float *pmc_q3_metal_forward_token(
    pmc_q3_metal_state_t *st,
    int32_t token_id,
    int32_t pos,
    bool compute_logits
) {
    (void)pos;
    st->forward_calls++;
    st->decode_step++;
    st->last_token = token_id;
    if (compute_logits) {
        fill_mock_logits(st);
        return st->logits;
    }
    return NULL;
}

const float *pmc_q3_metal_prefill_chunk(
    pmc_q3_metal_state_t *st,
    const int32_t *token_ids,
    int32_t n_tokens,
    int32_t start_pos,
    bool compute_last_logits
) {
    (void)token_ids;
    st->prefill_calls++;
    st->prefill_tokens_total += n_tokens;
    st->last_prefill_start_pos = start_pos;
    st->decode_step = 0;
    if (compute_last_logits) {
        fill_mock_logits(st);
        return st->logits;
    }
    return NULL;
}

// ============================================================================
// Synthetic Minimal GGUF v3 Writer (exercises real pmc_qwen3_load + BPE)
// ============================================================================

static void w_u32(FILE *f, uint32_t v) { assert(fwrite(&v, 4, 1, f) == 1); }
static void w_u64(FILE *f, uint64_t v) { assert(fwrite(&v, 8, 1, f) == 1); }
static void w_str(FILE *f, const char *s) {
    uint64_t n = (uint64_t)strlen(s);
    w_u64(f, n);
    if (n > 0) assert(fwrite(s, 1, (size_t)n, f) == (size_t)n);
}

static void gpt2_encode_byte_utf8(uint8_t b, char out[4]) {
    bool direct = (b >= 33 && b <= 126) || (b >= 161 && b <= 172) || (b >= 174);
    int cp = 0;
    if (direct) {
        cp = b;
    } else {
        int idx = 0;
        for (int x = 0; x < b; x++) {
            bool dx = (x >= 33 && x <= 126) || (x >= 161 && x <= 172) || (x >= 174);
            if (!dx) idx++;
        }
        cp = 256 + idx;
    }
    if (cp < 0x80) {
        out[0] = (char)cp; out[1] = '\0';
    } else {
        out[0] = (char)(0xC0 | (cp >> 6));
        out[1] = (char)(0x80 | (cp & 0x3F));
        out[2] = '\0';
    }
}

static const char *const EXTRA_TOKENS[] = {
    "<|im_start|>",
    "<|im_end|>",
    "<|endoftext|>",
    "<think>",
    "</think>",
    "<tool_call>",
    "</tool_call>",
    "<tool_",
    "call>",
    "repo_peek",
    "repo_let",
    "repo_log",
    "read",
    "ANSWER",
    "\"bogus\":",
    "OpenAgentsInc/opensources",
    "AGENTS.md",
    "README.md",
    "Grounded\xC4\xA0", // GPT-2 space = U+0120 = 0xC4 0xA0
    "summary.",
    "path",
    "true"
};

static int32_t find_extra_id(const char *tok) {
    size_t n = sizeof(EXTRA_TOKENS) / sizeof(EXTRA_TOKENS[0]);
    for (size_t i = 0; i < n; i++) {
        if (strcmp(EXTRA_TOKENS[i], tok) == 0) return (int32_t)(256 + i);
    }
    return -1;
}

static void write_synthetic_gguf(const char *path) {
    FILE *f = fopen(path, "wb");
    assert(f != NULL);
    const size_t n_extra = sizeof(EXTRA_TOKENS) / sizeof(EXTRA_TOKENS[0]);
    const uint64_t n_vocab = 256u + n_extra;

    w_u32(f, 0x46554747u); // GGUF
    w_u32(f, 3u);          // version 3
    w_u64(f, 0u);          // 0 tensors
    w_u64(f, 7u);          // 7 KV entries

    w_str(f, "qwen3.block_count"); w_u32(f, 4u); w_u32(f, 1u);
    w_str(f, "qwen3.embedding_length"); w_u32(f, 4u); w_u32(f, 64u);
    w_str(f, "qwen3.feed_forward_length"); w_u32(f, 4u); w_u32(f, 128u);
    w_str(f, "qwen3.attention.head_count"); w_u32(f, 4u); w_u32(f, 2u);
    w_str(f, "qwen3.attention.head_count_kv"); w_u32(f, 4u); w_u32(f, 2u);
    w_str(f, "qwen3.attention.key_length"); w_u32(f, 4u); w_u32(f, 32u);

    w_str(f, "tokenizer.ggml.tokens");
    w_u32(f, 9u); // array
    w_u32(f, 8u); // string elements
    w_u64(f, n_vocab);
    for (int b = 0; b < 256; b++) {
        char enc[4];
        gpt2_encode_byte_utf8((uint8_t)b, enc);
        w_str(f, enc);
    }
    for (size_t i = 0; i < n_extra; i++) {
        w_str(f, EXTRA_TOKENS[i]);
    }
    // Pad past 1024 bytes minimum
    uint8_t zeros[1024];
    memset(zeros, 0, sizeof(zeros));
    assert(fwrite(zeros, 1, sizeof(zeros), f) == sizeof(zeros));
    fclose(f);
}

typedef struct {
    char  *buf;
    size_t len;
    size_t cap;
} str_accum_t;

static bool accum_cb(const char *piece, bool is_thinking, void *ud) {
    (void)is_thinking;
    str_accum_t *a = (str_accum_t *)ud;
    size_t pl = strlen(piece);
    if (a->len + pl + 1 > a->cap) {
        size_t nc = (a->cap ? a->cap * 2 : 512) + pl;
        char *nb = (char *)realloc(a->buf, nc);
        assert(nb != NULL);
        a->buf = nb;
        a->cap = nc;
    }
    memcpy(a->buf + a->len, piece, pl);
    a->len += pl;
    a->buf[a->len] = '\0';
    return true;
}

static bool validate_js_schema(const char *schema_json, const char *candidate_json) {
    coax_t_JsSchema *sc = (coax_t_JsSchema *)calloc(1, sizeof(coax_t_JsSchema));
    coax_t_JsState  *st = (coax_t_JsState  *)calloc(1, sizeof(coax_t_JsState));
    assert(sc && st);
    coax_v_t_JsSchema scv = { sc, 1 };
    coax_v_t_JsState  stv = { st, 1 };
    coax_string sstr = { schema_json, (int64_t)strlen(schema_json) };
    coax_string cstr = { candidate_json, (int64_t)strlen(candidate_json) };
    bool ok = (ink_js_compile_schema(scv, sstr) == 1) &&
              (ink_js_reset(scv, stv) == 1) &&
              (ink_js_step(scv, stv, cstr) == 1) &&
              (ink_js_can_finish(scv, stv) == 1);
    free(sc);
    free(st);
    return ok;
}

int main(void) {
    char tmp_path[] = "/tmp/pmc_qwen3_test_XXXXXX";
    int fd = mkstemp(tmp_path);
    assert(fd >= 0);
    close(fd);
    write_synthetic_gguf(tmp_path);

    char err[256] = {0};
    pmc_qwen3_ctx_t *ctx = pmc_qwen3_load(tmp_path, 512, NULL, NULL, err, sizeof(err));
    assert(ctx != NULL);
    assert(g_mock != NULL);

    g_mock->id_im_end       = find_extra_id("<|im_end|>");
    g_mock->id_tool_open    = find_extra_id("<tool_call>");
    g_mock->id_tool_frag_a  = find_extra_id("<tool_");
    g_mock->id_tool_frag_b  = find_extra_id("call>");
    g_mock->id_repo_peek    = find_extra_id("repo_peek");
    g_mock->id_repo_let     = find_extra_id("repo_let");
    g_mock->id_repo_log     = find_extra_id("repo_log");
    g_mock->id_read         = find_extra_id("read");
    g_mock->id_answer       = find_extra_id("ANSWER");
    g_mock->id_bogus_key    = find_extra_id("\"bogus\":");
    g_mock->id_bogus_path   = find_extra_id("OpenAgentsInc/opensources");
    g_mock->id_agents_md    = find_extra_id("AGENTS.md");
    g_mock->id_readme_md    = find_extra_id("README.md");
    g_mock->id_prose_a      = find_extra_id("Grounded\xC4\xA0");
    g_mock->id_prose_b      = find_extra_id("summary.");
    g_mock->id_path_word    = find_extra_id("path");
    g_mock->id_true         = find_extra_id("true");
    g_mock->id_quote        = (int32_t)'"';
    g_mock->id_rbrace       = (int32_t)'}';
    g_mock->id_colon        = (int32_t)':';
    g_mock->id_comma        = (int32_t)',';
    g_mock->id_zero         = (int32_t)'0';
    g_mock->id_five         = (int32_t)'5';
    g_mock->id_letter_b     = (int32_t)'B';
    g_mock->id_letter_c     = (int32_t)'C';

    const char *base_prompt =
        "<|im_start|>system\nZeratul<|im_end|>\n"
        "<|im_start|>user\nShow recent commits<|im_end|>\n"
        "<|im_start|>assistant\n<think>\n\n</think>\n\n";

    // ------------------------------------------------------------------------
    // Test 1: Stage A closed-enum logit scoring (single-token + multi-token + KV reuse)
    // ------------------------------------------------------------------------
    g_mock->mode = MOCK_MODE_SCORE_CHOICES;
    const char *single_keys[3] = { "A", "B", "C" };
    float lp_single[3] = {0};
    g_mock->prefill_tokens_total = 0;
    g_mock->forward_calls = 0;
    int32_t win1 = pmc_qwen3_score_choices(ctx, base_prompt, single_keys, 3, lp_single, err, sizeof(err));
    assert(win1 == 2); // "C" wins despite repo_peek/repo_let having +100.0f!
    assert(g_mock->forward_calls == 0); // Single-token menu uses 0 extra decode steps!
    assert(lp_single[2] > lp_single[1] && lp_single[1] > lp_single[0]);
    int first_prefill_toks = g_mock->prefill_tokens_total;
    assert(first_prefill_toks > 10);

    // Multi-token choice scoring on the SAME prompt must reuse KV cache (prefill only 1 final token!)
    const char *tool_choices[3] = { "ANSWER", "read", "repo_log" };
    float lp_multi[3] = {0};
    g_mock->prefill_tokens_total = 0;
    int32_t win2 = pmc_qwen3_score_choices(ctx, base_prompt, tool_choices, 3, lp_multi, err, sizeof(err));
    assert(win2 >= 0 && win2 < 3);
    assert(zll_bridge_tool_id_from_name(tool_choices[win2]) >= 0); // 0 unknown tool names!
    assert(g_mock->prefill_tokens_total == 1); // Exact KV-cache prefix reuse!
    printf("[PASS] Test 1: pmc_qwen3_score_choices closed-enum + exact KV prefix reuse (%d -> 1 tok)\n", first_prefill_toks);

    // ------------------------------------------------------------------------
    // Test 2: Stage B JsSchema + jump-forward + repeat_penalty=1.0 across ALL 16 tools
    // ------------------------------------------------------------------------
    int32_t n_tools = zll_bridge_tool_count();
    assert(n_tools == 17);
    for (int32_t tid = 1; tid < n_tools; tid++) {
        char tname[64];
        char schema[1024];
        assert(zll_bridge_tool_name(tid, tname, sizeof(tname)) > 0);
        assert(zll_bridge_tool_schema_json(tid, schema, sizeof(schema)) > 0);

        char forced_pfx[256];
        snprintf(forced_pfx, sizeof(forced_pfx), "<tool_call>\n{\"name\":\"%s\",\"arguments\":", tname);

        g_mock->mode = (tid == 15) ? MOCK_MODE_ADVERSARIAL_EMPTY_OBJECT : MOCK_MODE_ADVERSARIAL_JSON;
        g_mock->forward_calls = 0;

        pmc_qwen3_constrained_opts_t copts;
        memset(&copts, 0, sizeof(copts));
        copts.base.max_tokens = 48;
        copts.base.temperature = 0.0f;
        copts.base.top_p = 1.0f;
        copts.base.repeat_penalty = 1.5f; // Intentionally aggressive; pmc_qwen3.c MUST override to 1.0 inside JSON!
        copts.forced_prefix = forced_pfx;
        copts.json_schema = schema;
        copts.stop_suffix = "}\n</tool_call>";
        copts.forbid_tool_open = false;

        str_accum_t acc = {0};
        pmc_qwen3_gen_stats_t stats = {0};
        bool ok = pmc_qwen3_generate_constrained(ctx, base_prompt, &copts, accum_cb, &acc, &stats, err, sizeof(err));
        assert(ok);
        assert(acc.buf != NULL);
        // Extract arguments JSON between forced_prefix and stop_suffix
        size_t pfx_len = strlen(forced_pfx);
        size_t sfx_len = strlen(copts.stop_suffix);
        assert(acc.len >= pfx_len + sfx_len + 2);
        assert(memcmp(acc.buf, forced_pfx, pfx_len) == 0);
        assert(memcmp(acc.buf + acc.len - sfx_len, copts.stop_suffix, sfx_len) == 0);
        size_t args_len = acc.len - pfx_len - sfx_len;
        char *args_json = (char *)malloc(args_len + 1);
        assert(args_json != NULL);
        memcpy(args_json, acc.buf + pfx_len, args_len);
        args_json[args_len] = '\0';

        // Prove 100% valid JsSchema JSON args and zero bogus keys (tool name locked to tname by forced_prefix)!
        assert(strstr(args_json, "\"bogus\"") == NULL);
        if (!validate_js_schema(schema, args_json)) {
            fprintf(stderr, "FAIL tid=%d (%s): args_json=%s\n", tid, tname, args_json);
            assert(false);
        }
        if (tid == 15) {
            // device_status ("properties":{},"additionalProperties":false) MUST jump-forward "{}" in 0 decode steps!
            assert(strcmp(args_json, "{}") == 0);
            assert(g_mock->forward_calls == 0);
        }
        free(args_json);
        free(acc.buf);
    }
    printf("[PASS] Test 2: 16/16 tools generated 100%% valid JsSchema JSON under adversarial logits (device_status = 0 GPU decode steps)\n");

    // ------------------------------------------------------------------------
    // Test 3: Dynamic OARP1/S1 path-enum grounding blocks hallucinated paths
    // ------------------------------------------------------------------------
    {
        const char *paths[2] = { "AGENTS.md", "README.md" };
        char grounded_schema[2048];
        size_t gl = zll_bridge_build_grounded_schema_json(5 /* read */, paths, 2, grounded_schema, sizeof(grounded_schema));
        assert(gl > 0);
        assert(strstr(grounded_schema, "\"enum\":[\"AGENTS.md\",\"README.md\"]") != NULL);

        g_mock->mode = MOCK_MODE_ADVERSARIAL_PATH_ENUM;
        pmc_qwen3_constrained_opts_t copts;
        memset(&copts, 0, sizeof(copts));
        copts.base.max_tokens = 32;
        copts.base.temperature = 0.0f;
        copts.base.top_p = 1.0f;
        copts.base.repeat_penalty = 1.08f;
        copts.forced_prefix = "<tool_call>\n{\"name\":\"read\",\"arguments\":";
        copts.json_schema = grounded_schema;
        copts.stop_suffix = "}\n</tool_call>";

        str_accum_t acc = {0};
        assert(pmc_qwen3_generate_constrained(ctx, base_prompt, &copts, accum_cb, &acc, NULL, err, sizeof(err)));
        assert(acc.buf != NULL);
        assert(strstr(acc.buf, "OpenAgentsInc/opensources") == NULL);
        assert(strstr(acc.buf, "\"path\":\"AGENTS.md\"") != NULL);
        free(acc.buf);
    }
    printf("[PASS] Test 3: S1/OARP1 path-enum grounding rejected hallucinated path (+100 logit) -> emitted AGENTS.md\n");

    // ------------------------------------------------------------------------
    // Test 4: Stage C forbid_tool_open=true emits 0 <tool_call> tokens & non-empty prose
    // ------------------------------------------------------------------------
    {
        g_mock->mode = MOCK_MODE_ADVERSARIAL_FORBID_TOOL;
        pmc_qwen3_constrained_opts_t copts;
        memset(&copts, 0, sizeof(copts));
        copts.base.max_tokens = 16;
        copts.base.temperature = 0.0f;
        copts.base.top_p = 1.0f;
        copts.base.repeat_penalty = 1.0f;
        copts.forbid_tool_open = true;

        str_accum_t acc = {0};
        pmc_qwen3_gen_stats_t stats = {0};
        assert(pmc_qwen3_generate_constrained(ctx, base_prompt, &copts, accum_cb, &acc, &stats, err, sizeof(err)));
        assert(acc.buf != NULL && acc.len > 0);
        assert(strstr(acc.buf, "<tool_call") == NULL);
        assert(strstr(acc.buf, "Grounded") != NULL || strstr(acc.buf, "summary.") != NULL);
        free(acc.buf);
    }
    printf("[PASS] Test 4: Stage C forbid_tool_open=true blocked <tool_call> + split '<tool_'+'call>' + empty EOS -> emitted non-empty prose\n");

    // ------------------------------------------------------------------------
    // Test 5: fenix_tassadar_zeratul_tool_schemas_json() has strict:true + additionalProperties:false on 16/16 tools
    // ------------------------------------------------------------------------
    {
        const char *fenix_json = fenix_tassadar_zeratul_tool_schemas_json();
        assert(fenix_json != NULL);
        int strict_cnt = 0;
        int addl_cnt = 0;
        const char *p = fenix_json;
        while ((p = strstr(p, "\"strict\":true")) != NULL) { strict_cnt++; p += 13; }
        p = fenix_json;
        while ((p = strstr(p, "\"additionalProperties\":false")) != NULL) { addl_cnt++; p += 28; }
        assert(strict_cnt == 16);
        assert(addl_cnt == 16);
        for (int32_t tid = 1; tid < 17; tid++) {
            char nm[64], pat[80];
            zll_bridge_tool_name(tid, nm, sizeof(nm));
            snprintf(pat, sizeof(pat), "\"name\":\"%s\",\"strict\":true", nm);
            assert(strstr(fenix_json, pat) != NULL);
        }
    }
    printf("[PASS] Test 5: fenix_tassadar_zeratul_tool_schemas_json() verified 16/16 strict:true & additionalProperties:false\n");

    pmc_qwen3_free(ctx);
    unlink(tmp_path);
    printf("ALL C11 CONSTRAINED DECODING TESTS PASSED.\n");
    return 0;
}
