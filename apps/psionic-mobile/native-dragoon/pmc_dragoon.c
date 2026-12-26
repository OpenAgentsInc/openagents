#if defined(__APPLE__) && !defined(_DARWIN_C_SOURCE)
#define _DARWIN_C_SOURCE 1
#endif
#if !defined(__APPLE__) && !defined(_POSIX_C_SOURCE)
#define _POSIX_C_SOURCE 200809L
#endif

#include "pmc_dragoon.h"

#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

static double dg_now_ms(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (double)ts.tv_sec * 1000.0 + (double)ts.tv_nsec * 1e-6;
}

#include "dragoon-model.h"
#include "dragoon-prompt.h"

typedef struct {
    DgBpe    bpe;
    DgModel  compact;
    DgEngine engine;
    int32_t  default_ffn_width;
    double   load_ms;
    bool     loaded;
} PmcDragoonState;

static pthread_mutex_t g_dg_mu = PTHREAD_MUTEX_INITIALIZER;
static PmcDragoonState *g_dg = NULL;

int pmc_dragoon_load(
    const char *dq8_path,
    const char *zbpe_path,
    const char *cache_dir,
    int32_t default_ffn_width,
    char *err_buf,
    size_t err_cap
) {
    if (!dq8_path || !dq8_path[0] || !zbpe_path || !zbpe_path[0]) {
        if (err_buf && err_cap) snprintf(err_buf, err_cap, "Missing Dragoon dq8 or zbpe path");
        return -1;
    }

    pthread_mutex_lock(&g_dg_mu);
    if (g_dg && g_dg->loaded) {
        pthread_mutex_unlock(&g_dg_mu);
        return 0;
    }

    double t0 = dg_now_ms();
    if (cache_dir && cache_dir[0]) {
        dg_set_cache_dir(cache_dir);
    }

    PmcDragoonState *st = (PmcDragoonState *)calloc(1, sizeof(PmcDragoonState));
    if (!st) {
        pthread_mutex_unlock(&g_dg_mu);
        if (err_buf && err_cap) snprintf(err_buf, err_cap, "OOM allocating Dragoon state");
        return -2;
    }

    if (dg_bpe_load(&st->bpe, zbpe_path) != 0) {
        free(st);
        pthread_mutex_unlock(&g_dg_mu);
        if (err_buf && err_cap) snprintf(err_buf, err_cap, "Failed to load zealot-bpe-32k.zbpe");
        return -3;
    }

    if (dg_model_load(&st->compact, dq8_path) != 0) {
        dg_bpe_free(&st->bpe);
        free(st);
        pthread_mutex_unlock(&g_dg_mu);
        if (err_buf && err_cap) snprintf(err_buf, err_cap, "Failed to load Dragoon DQ8 model");
        return -4;
    }

    if (dg_engine_init(&st->engine) != 0) {
        dg_model_free(&st->compact);
        dg_bpe_free(&st->bpe);
        free(st);
        pthread_mutex_unlock(&g_dg_mu);
        if (err_buf && err_cap) snprintf(err_buf, err_cap, "Failed to init Dragoon engine scratch");
        return -5;
    }

    int64_t admitted_w = dq8_admit_ffn_width(default_ffn_width, DG_D_FF_HALF);
    st->default_ffn_width = (admitted_w > 0) ? (int32_t)admitted_w : DG_D_FF_HALF;
    st->load_ms = dg_now_ms() - t0;
    st->loaded = true;

    if (g_dg) {
        dg_engine_free(&g_dg->engine);
        dg_model_free(&g_dg->compact);
        dg_bpe_free(&g_dg->bpe);
        free(g_dg);
    }
    g_dg = st;
    pthread_mutex_unlock(&g_dg_mu);
    return 0;
}

void pmc_dragoon_unload(void) {
    pthread_mutex_lock(&g_dg_mu);
    if (g_dg) {
        dg_engine_free(&g_dg->engine);
        dg_model_free(&g_dg->compact);
        dg_bpe_free(&g_dg->bpe);
        free(g_dg);
        g_dg = NULL;
    }
    pthread_mutex_unlock(&g_dg_mu);
}

bool pmc_dragoon_is_loaded(void) {
    pthread_mutex_lock(&g_dg_mu);
    bool ok = (g_dg != NULL && g_dg->loaded);
    pthread_mutex_unlock(&g_dg_mu);
    return ok;
}

bool pmc_dragoon_get_info(pmc_dragoon_info_t *out_info) {
    if (!out_info) return false;
    memset(out_info, 0, sizeof(*out_info));
    pthread_mutex_lock(&g_dg_mu);
    if (!g_dg || !g_dg->loaded) {
        pthread_mutex_unlock(&g_dg_mu);
        return false;
    }
    out_info->loaded = true;
    out_info->ffn_width = g_dg->default_ffn_width;
    out_info->file_bytes = (int64_t)g_dg->compact.dq8_bytes;
    out_info->load_ms = g_dg->load_ms;
    snprintf(out_info->backend, sizeof(out_info->backend), "%s", dg_backend_name());
    snprintf(out_info->sha256, sizeof(out_info->sha256), "%s", g_dg->compact.sha256_hex);
    pthread_mutex_unlock(&g_dg_mu);
    return true;
}

int pmc_dragoon_compact(
    const char *goal,
    const char *tool_output,
    size_t tool_output_len,
    int32_t max_tokens,
    int32_t ffn_width,
    char **out_text,
    size_t *out_len,
    pmc_dragoon_compact_stats_t *out_stats,
    char *err_buf,
    size_t err_cap
) {
    if (!tool_output || !out_text) {
        if (err_buf && err_cap) snprintf(err_buf, err_cap, "Invalid Dragoon compact args");
        return -1;
    }
    *out_text = NULL;
    if (out_len) *out_len = 0;

    pthread_mutex_lock(&g_dg_mu);
    if (!g_dg || !g_dg->loaded) {
        pthread_mutex_unlock(&g_dg_mu);
        if (err_buf && err_cap) snprintf(err_buf, err_cap, "Dragoon-Compact-300M not loaded");
        return -2;
    }

    int64_t w = dq8_admit_ffn_width(ffn_width, g_dg->default_ffn_width);
    if (w <= 0) w = g_dg->default_ffn_width;
    if (max_tokens < 16) max_tokens = 96;
    if (max_tokens > 256) max_tokens = 256;

    double t_start = dg_now_ms();
    int raw_toks = 0;
    char *window = dg_condense_log_window(&g_dg->bpe, tool_output, tool_output_len, 460, &raw_toks);

    int32_t *prompt = (int32_t *)malloc(640 * sizeof(int32_t));
    int32_t *out_toks = (int32_t *)malloc(256 * sizeof(int32_t));
    if (!prompt || !out_toks) {
        free(window); free(prompt); free(out_toks);
        pthread_mutex_unlock(&g_dg_mu);
        if (err_buf && err_cap) snprintf(err_buf, err_cap, "OOM allocating Dragoon token buffers");
        return -3;
    }

    int n = 0;
    prompt[n++] = DG_TOK_GOAL;
    char hdr[256];
    int hl = snprintf(hdr, sizeof(hdr), "COMPACT | %.180s\n", (goal && goal[0]) ? goal : "tool_output");
    n += dg_bpe_encode(&g_dg->bpe, hdr, (size_t)hl, prompt + n, 48);
    prompt[n++] = DG_TOK_TOOL_OUT;
    if (window) {
        n += dg_bpe_encode(&g_dg->bpe, window, strlen(window), prompt + n, 460);
    }
    prompt[n++] = DG_TOK_SEP;

    DgGenStats st;
    memset(&st, 0, sizeof(st));
    int n_out = dg_generate(&g_dg->engine, &g_dg->compact, prompt, n, max_tokens, 640, (int)w, out_toks, &st);

    size_t dcap = (size_t)(n_out > 0 ? n_out : 1) * 64 + 64;
    char *dec = (char *)malloc(dcap);
    size_t dlen = dec ? dg_bpe_decode(&g_dg->bpe, out_toks, n_out, dec, dcap) : 0;

    int verb_app = 0, hall_drop = 0;
    char *verified = dg_verify_verbatim_errors(tool_output, tool_output_len, dec ? dec : "", dlen, &verb_app, &hall_drop);
    double total_ms = dg_now_ms() - t_start;
    double tps = (st.decode_ms > 0.01 && n_out > 1) ? ((double)(n_out - 1) * 1000.0 / st.decode_ms) : 0.0;

    pthread_mutex_unlock(&g_dg_mu);

    free(dec);
    free(window);
    free(prompt);
    free(out_toks);

    if (!verified) {
        if (err_buf && err_cap) snprintf(err_buf, err_cap, "Dragoon compact verification OOM");
        return -4;
    }

    *out_text = verified;
    if (out_len) *out_len = strlen(verified);
    if (out_stats) {
        out_stats->input_tokens = n;
        out_stats->raw_input_tokens = raw_toks;
        out_stats->output_tokens = n_out;
        out_stats->ffn_width = (int32_t)w;
        out_stats->verbatim_appended = verb_app;
        out_stats->hallucinated_dropped = hall_drop;
        out_stats->prefill_ms = st.prefill_ms;
        out_stats->decode_ms = st.decode_ms;
        out_stats->total_ms = total_ms;
        out_stats->tokens_per_sec = tps;
    }
    return 0;
}

void pmc_dragoon_free_str(char *ptr) {
    free(ptr);
}
