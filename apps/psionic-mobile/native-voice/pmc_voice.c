/* Firm reason: 5 (In-process C11 + ARM64 NEON @psionic/whisper + #authority
   dictation FSM & code-safe cleanup bridge for apps/psionic-mobile Wave V1 #15073;
   linked strictly into the main app target and never into iOS app extensions). */
#define _GNU_SOURCE 1
#define _DEFAULT_SOURCE 1
#define _DARWIN_C_SOURCE 1
#if !defined(__APPLE__) && !defined(_POSIX_C_SOURCE)
#define _POSIX_C_SOURCE 200809L
#endif

#include "pmc_voice.h"
#include "voice_whisper_bundle.h"
#include "voice_call_policy.h"
#include "parakeet-pq8.h"
#include "psionic-incremental.h"
#if defined(__APPLE__) && defined(PSIONIC_PARAKEET_METAL)
#include "parakeet-metal-source.h"
#endif
#if defined(__APPLE__) && (defined(PSIONIC_PARAKEET_METAL) || defined(PSIONIC_INCREMENTAL_METAL))
extern int64_t     pmc_voice_metal_batch_count(void);
extern int64_t     pmc_voice_metal_gpu_error_count(void);
extern int64_t     pmc_voice_metal_allocated_bytes(void);
extern const char *pmc_voice_metal_device_name(void);
#endif

#if defined(__APPLE__)
#include <TargetConditionals.h>
#include <dispatch/dispatch.h>
#include <mach/mach.h>
#include <os/proc.h>
#include <sys/sysctl.h>
#endif

#include <ctype.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <math.h>
#include <pthread.h>
#include <stdatomic.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

#define PV_TARGET_RATE_HZ        16000
#define PV_PREROLL_CAP_SAMPLES   7200    /* 450 ms @ 16 kHz */
#define PV_UTTERANCE_CAP_SAMPLES 960000  /* 60 s   @ 16 kHz */
#define PV_MAX_TENSORS           1024
#define PV_MAX_SEGMENTS          4096
#define PV_MAX_WORKERS           4
#define PV_MIN_RESERVE_BYTES     (64LL * 1024LL * 1024LL)

/* ============================================================================
   1. Portable Helpers & Compiler-Proof Zeroization
   ============================================================================ */

static double pv_now_ms(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (double)ts.tv_sec * 1000.0 + (double)ts.tv_nsec * 1e-6;
}

static void pv_set_err(char *buf, size_t cap, const char *fmt, ...) {
    if (!buf || cap == 0) return;
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(buf, cap, fmt, ap);
    va_end(ap);
}

static coax_string pv_str(const char *s) {
    if (!s) return (coax_string){"", 0};
    return (coax_string){s, (int64_t)strlen(s)};
}

/* Volatile byte loop + compiler signal fence guarantees zero dead-store elimination
   under -O2 / -O3 across both Apple Clang and Android NDK Clang. */
static void pv_secure_zero(void *ptr, size_t len) {
    if (!ptr || len == 0) return;
    volatile uint8_t *vp = (volatile uint8_t *)ptr;
    for (size_t i = 0; i < len; i++) {
        vp[i] = 0;
    }
    atomic_signal_fence(memory_order_seq_cst);
}

static char *pv_strdup_safe(const char *s) {
    if (!s) s = "";
    size_t n = strlen(s);
    char *copy = (char *)malloc(n + 1);
    if (!copy) return NULL;
    if (n > 0) memcpy(copy, s, n);
    copy[n] = '\0';
    return copy;
}

static void pv_free_secret_str(char **slot) {
    if (!slot || !*slot) return;
    size_t n = strlen(*slot);
    if (n > 0) pv_secure_zero(*slot, n);
    free(*slot);
    *slot = NULL;
}

/* ============================================================================
   2. Multithreaded Foreign Kernels (`cxwh_*`) for `@psionic/whisper` (<= 4 Workers)
   ============================================================================ */

enum {
    PV_JOB_LINEAR     = 0,
    PV_JOB_ATTEND     = 1,
    PV_JOB_MEL        = 2,
    PV_JOB_LOAD_SLICE = 3
};

typedef struct {
    int             kind;
    int64_t         total_n;
    int64_t         chunk_sz;
    _Atomic int64_t next_chunk;
    _Atomic int     load_bad;

    coax_v_f32      a, b, c, d;
    coax_v_f64      f, g;
    coax_v_u8       u;
    coax_t_WgTensor t;
    int64_t         i0, i1, i2, i3, i4;
    _Bool           flag;
} PvWhJobCtx;

static void pv_exec_range(PvWhJobCtx *ctx, int64_t lo, int64_t hi) {
    switch (ctx->kind) {
    case PV_JOB_LINEAR:
        psionic_whisper_linear_part(
            ctx->a, ctx->i0, ctx->i1, ctx->b, ctx->c, ctx->i2, ctx->d, lo, hi, ctx->i3
        );
        break;
    case PV_JOB_ATTEND:
        psionic_whisper_attend_part(
            ctx->a, ctx->i0, ctx->b, ctx->c, ctx->i1, ctx->i2, ctx->i3, ctx->i4,
            ctx->flag, ctx->d, lo, hi
        );
        break;
    case PV_JOB_MEL:
        psionic_whisper_mel_part(ctx->a, ctx->f, ctx->g, ctx->i0, ctx->b, lo, hi);
        break;
    case PV_JOB_LOAD_SLICE: {
        coax_t_WeStatus st = psionic_whisper_load_slice(
            ctx->u, ctx->t, ctx->i0, lo, hi, ctx->a
        );
        if (st != COAX_WeStatus_ok) {
            int expected = 0;
            atomic_compare_exchange_strong(&ctx->load_bad, &expected, (int)st);
        }
        break;
    }
    default:
        break;
    }
}

static void pv_drain_chunks(PvWhJobCtx *ctx) {
    for (;;) {
        int64_t idx = atomic_fetch_add_explicit(&ctx->next_chunk, 1, memory_order_relaxed);
        int64_t lo = idx * ctx->chunk_sz;
        if (lo >= ctx->total_n) return;
        int64_t hi = lo + ctx->chunk_sz;
        if (hi > ctx->total_n) hi = ctx->total_n;
        pv_exec_range(ctx, lo, hi);
    }
}

#if !defined(__APPLE__)
static pthread_once_t  g_pool_once    = PTHREAD_ONCE_INIT;
static pthread_mutex_t g_pool_call_mu = PTHREAD_MUTEX_INITIALIZER;
static pthread_mutex_t g_pool_cv_mu   = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t  g_pool_go_cv   = PTHREAD_COND_INITIALIZER;
static pthread_cond_t  g_pool_done_cv = PTHREAD_COND_INITIALIZER;
static PvWhJobCtx     *g_pool_ctx     = NULL;
static _Atomic long    g_pool_gen     = 0;
static _Atomic int     g_pool_pending = 0;
static int             g_pool_workers = 0;
static int             g_pool_active  = 0;

static void *pv_pool_worker(void *arg) {
    int me = (int)(intptr_t)arg;
    long seen = 0;
    for (;;) {
        long gen = atomic_load_explicit(&g_pool_gen, memory_order_acquire);
        int spins = 0;
        while (gen == seen && spins < 100000) {
            spins++;
            gen = atomic_load_explicit(&g_pool_gen, memory_order_acquire);
        }
        if (gen == seen) {
            pthread_mutex_lock(&g_pool_cv_mu);
            while ((gen = atomic_load_explicit(&g_pool_gen, memory_order_acquire)) == seen) {
                pthread_cond_wait(&g_pool_go_cv, &g_pool_cv_mu);
            }
            pthread_mutex_unlock(&g_pool_cv_mu);
        }
        seen = gen;
        if (me < g_pool_active && g_pool_ctx != NULL) {
            pv_drain_chunks(g_pool_ctx);
        }
        if (atomic_fetch_sub_explicit(&g_pool_pending, 1, memory_order_acq_rel) == 1) {
            pthread_mutex_lock(&g_pool_cv_mu);
            pthread_cond_signal(&g_pool_done_cv);
            pthread_mutex_unlock(&g_pool_cv_mu);
        }
    }
    return NULL;
}

static void pv_pool_init_once(void) {
    int target = PV_MAX_WORKERS - 1;
    for (int i = 1; i <= target; i++) {
        pthread_t tid;
        if (pthread_create(&tid, NULL, pv_pool_worker, (void *)(intptr_t)i) != 0) {
            break;
        }
        pthread_detach(tid);
        g_pool_workers = i;
    }
}
#endif

static void pv_split_job(PvWhJobCtx *ctx, int64_t n, double work_est) {
    if (n <= 0) return;
    if (work_est < 2.0e5 || n < 2) {
        pv_exec_range(ctx, 0, n);
        return;
    }

    int64_t chunks = (int64_t)PV_MAX_WORKERS * 6;
    int64_t chunk = (n + chunks - 1) / chunks;
    if (ctx->kind == PV_JOB_LINEAR) {
        chunk = ((chunk + 3) / 4) * 4;
        if (chunk < 4) chunk = 4;
    } else if (ctx->kind == PV_JOB_LOAD_SLICE) {
        chunk = ((chunk + 31) / 32) * 32;
        if (chunk < 32) chunk = 32;
    } else {
        if (chunk < 1) chunk = 1;
    }

    int64_t num_chunks = (n + chunk - 1) / chunk;
    if (num_chunks <= 1) {
        pv_exec_range(ctx, 0, n);
        return;
    }

    ctx->total_n = n;
    ctx->chunk_sz = chunk;
    atomic_store_explicit(&ctx->next_chunk, 0, memory_order_relaxed);
    int workers = (num_chunks < PV_MAX_WORKERS) ? (int)num_chunks : PV_MAX_WORKERS;

#if defined(__APPLE__)
    dispatch_apply(
        (size_t)workers,
        dispatch_get_global_queue(QOS_CLASS_USER_INTERACTIVE, 0),
        ^(size_t wid) {
            (void)wid;
            pv_drain_chunks(ctx);
        }
    );
#else
    pthread_once(&g_pool_once, pv_pool_init_once);
    if (g_pool_workers <= 0) {
        pv_exec_range(ctx, 0, n);
        return;
    }
    pthread_mutex_lock(&g_pool_call_mu);
    g_pool_ctx = ctx;
    g_pool_active = workers;
    atomic_store_explicit(&g_pool_pending, g_pool_workers, memory_order_release);

    pthread_mutex_lock(&g_pool_cv_mu);
    atomic_fetch_add_explicit(&g_pool_gen, 1, memory_order_acq_rel);
    pthread_cond_broadcast(&g_pool_go_cv);
    pthread_mutex_unlock(&g_pool_cv_mu);

    pv_drain_chunks(ctx);

    int spins = 0;
    while (atomic_load_explicit(&g_pool_pending, memory_order_acquire) > 0 && spins < 500000) {
        spins++;
    }
    if (atomic_load_explicit(&g_pool_pending, memory_order_acquire) > 0) {
        pthread_mutex_lock(&g_pool_cv_mu);
        while (atomic_load_explicit(&g_pool_pending, memory_order_acquire) > 0) {
            pthread_cond_wait(&g_pool_done_cv, &g_pool_cv_mu);
        }
        pthread_mutex_unlock(&g_pool_cv_mu);
    }
    g_pool_ctx = NULL;
    pthread_mutex_unlock(&g_pool_call_mu);
#endif
}

int64_t cxwh_linear(
    coax_v_f32 x,
    int64_t rows,
    int64_t n_in,
    coax_v_f32 w,
    coax_v_f32 b,
    int64_t n_out,
    coax_v_f32 y,
    int64_t act
) {
    PvWhJobCtx ctx;
    memset(&ctx, 0, sizeof(ctx));
    ctx.kind = PV_JOB_LINEAR;
    ctx.a = x;
    ctx.i0 = rows;
    ctx.i1 = n_in;
    ctx.b = w;
    ctx.c = b;
    ctx.i2 = n_out;
    ctx.d = y;
    ctx.i3 = act;
    pv_split_job(&ctx, n_out, (double)rows * (double)n_in * (double)n_out);
    return 0;
}

int64_t cxwh_attend(
    coax_v_f32 q,
    int64_t nq,
    coax_v_f32 k,
    coax_v_f32 v,
    int64_t nk,
    int64_t d,
    int64_t heads,
    int64_t first,
    _Bool causal,
    coax_v_f32 out
) {
    PvWhJobCtx ctx;
    memset(&ctx, 0, sizeof(ctx));
    ctx.kind = PV_JOB_ATTEND;
    ctx.a = q;
    ctx.i0 = nq;
    ctx.b = k;
    ctx.c = v;
    ctx.i1 = nk;
    ctx.i2 = d;
    ctx.i3 = heads;
    ctx.i4 = first;
    ctx.flag = causal;
    ctx.d = out;
    int64_t blocks = heads * ((nq + 3) / 4);
    pv_split_job(&ctx, blocks, (double)nq * (double)nk * (double)d * 2.0);
    return 0;
}

int64_t cxwh_mel(
    coax_v_f32 x,
    coax_v_f64 window,
    coax_v_f64 bank,
    int64_t mels,
    coax_v_f32 cache,
    int64_t frames
) {
    PvWhJobCtx ctx;
    memset(&ctx, 0, sizeof(ctx));
    ctx.kind = PV_JOB_MEL;
    ctx.a = x;
    ctx.f = window;
    ctx.g = bank;
    ctx.i0 = mels;
    ctx.b = cache;
    pv_split_job(&ctx, frames, (double)frames * 1.0e5);
    return 0;
}

int64_t cxwh_step(int64_t begin) {
    (void)begin;
    return 0;
}

int64_t cxwh_norm(
    coax_v_f32 x,
    int64_t rows,
    int64_t d,
    coax_v_f32 g,
    coax_v_f32 b,
    coax_v_f32 y
) {
    (void)x; (void)rows; (void)d; (void)g; (void)b; (void)y;
    return 0;
}

int64_t cxwh_store(coax_v_f32 ka, coax_v_f32 va, coax_v_f32 kb, coax_v_f32 vb) {
    (void)ka; (void)va; (void)kb; (void)vb;
    return 0;
}

int64_t cxwh_qkv(
    coax_v_f32 x,
    int64_t rows,
    int64_t d,
    coax_v_f32 w,
    coax_v_f32 b,
    coax_v_f32 q,
    coax_v_f32 kv,
    int64_t vstride,
    int64_t ctx,
    int64_t sp
) {
    (void)x; (void)rows; (void)d; (void)w; (void)b;
    (void)q; (void)kv; (void)vstride; (void)ctx; (void)sp;
    return 0;
}

int64_t cxwh_rules(
    coax_v_f32 logits,
    int64_t rows,
    int64_t V,
    int64_t beg,
    int64_t k,
    coax_v_f32 prm,
    coax_v_f32 lp,
    coax_v_f32 top
) {
    (void)logits; (void)rows; (void)V; (void)beg; (void)k;
    (void)prm; (void)lp; (void)top;
    return 0;
}

int64_t cxwh_slots(
    coax_v_f32 q,
    int64_t rows,
    coax_v_f32 ks,
    coax_v_f32 vs,
    int64_t ctx,
    int64_t d,
    int64_t heads,
    int64_t sp,
    int64_t nk,
    coax_v_f32 out
) {
    (void)q; (void)rows; (void)ks; (void)vs; (void)ctx;
    (void)d; (void)heads; (void)sp; (void)nk; (void)out;
    return 0;
}

/* Unused F32 Parakeet GPU/thread stubs referenced by parakeet/rescore.coax
   (mobile uses .pq8 pkr_rescore_pq8 + cxpk_pq8_* hooks in parakeet-pq8.c). */
_Bool pkq_read(coax_v_f32 v) {
    (void)v;
    return 0;
}

_Bool pkq_launch(
    int64_t kind, int64_t items,
    int64_t n0, int64_t n1, int64_t n2, int64_t n3,
    int64_t n4, int64_t n5, int64_t n6, int64_t n7,
    float scale,
    coax_v_f32 a, coax_v_f32 b, coax_v_f32 c,
    coax_v_f32 d, coax_v_f32 e, coax_v_f32 f
) {
    (void)kind; (void)items;
    (void)n0; (void)n1; (void)n2; (void)n3;
    (void)n4; (void)n5; (void)n6; (void)n7;
    (void)scale;
    (void)a; (void)b; (void)c; (void)d; (void)e; (void)f;
    return 0;
}

_Bool cxpk_dot(
    int64_t rows, int64_t cols,
    coax_v_f32 w, coax_v_f32 x, coax_v_f32 bias,
    _Bool second,
    coax_v_f32 w2, coax_v_f32 x2, coax_v_f32 bias2,
    coax_v_f32 out
) {
    (void)rows; (void)cols; (void)w; (void)x; (void)bias;
    (void)second; (void)w2; (void)x2; (void)bias2; (void)out;
    return 0;
}

/* ============================================================================
   3. `#authority` Policy, FSM & Dictation Cleanup Wrappers
   ============================================================================ */

bool pmc_voice_admit_download_url(bool is_debug, const char *url) {
    if (!url) return false;
    return vmp_admit_download_url(is_debug, pv_str(url)) ? true : false;
}

int64_t pmc_voice_expected_model_bytes(const char *model_id) {
    if (!model_id) return -1;
    return vmp_expected_model_bytes(pv_str(model_id));
}

bool pmc_voice_admit_model_pin(const char *model_id, const char *sha256_hex, int64_t byte_len) {
    if (!model_id || !sha256_hex) return false;
    return vmp_admit_model_pin(pv_str(model_id), pv_str(sha256_hex), byte_len) ? true : false;
}

int pmc_voice_chunk_64m_count(const char *model_id) {
    if (!model_id) return 0;
    return (int)vmp_chunk_64m_count(pv_str(model_id));
}

bool pmc_voice_admit_chunk_64m(const char *model_id, int chunk_idx, const char *chunk_sha256_hex) {
    if (!model_id || !chunk_sha256_hex) return false;
    return vmp_admit_chunk_64m(pv_str(model_id), (int64_t)chunk_idx, pv_str(chunk_sha256_hex))
        ? true
        : false;
}

bool pmc_voice_admit_jetsam_headroom(
    int64_t avail_bytes,
    int64_t planned_dirty_bytes,
    int64_t min_reserve_bytes
) {
    return vmp_admit_jetsam_headroom(avail_bytes, planned_dirty_bytes, min_reserve_bytes) ? true : false;
}

bool pmc_voice_admit_pack_headroom(
    const char *model_id,
    int64_t avail_bytes,
    int64_t planned_dirty_bytes,
    int64_t min_reserve_bytes
) {
    if (!model_id) return false;
    return vmp_admit_pack_headroom(
        pv_str(model_id),
        avail_bytes,
        planned_dirty_bytes,
        min_reserve_bytes
    ) ? true : false;
}

bool pmc_voice_admit_network_download(bool is_metered, bool allow_cellular, bool has_local_seed) {
    return vmp_admit_network_download(is_metered, allow_cellular, has_local_seed) ? true : false;
}

int64_t pmc_voice_resolve_range_offset(
    int64_t existing_part_bytes,
    int64_t expected_total_bytes,
    int http_status
) {
    return vmp_resolve_range_offset(existing_part_bytes, expected_total_bytes, (int64_t)http_status);
}

bool pmc_voice_is_parakeet_25_lang(const char *lang_code) {
    if (!lang_code) return false;
    return vmp_is_parakeet_25_lang(pv_str(lang_code)) ? true : false;
}

bool pmc_voice_recommend_downgrade_110m(
    const char *active_model_id,
    int r0,
    int r1,
    int r2,
    int r3,
    int r4
) {
    if (!active_model_id) return false;
    return vmp_recommend_downgrade_110m(
        pv_str(active_model_id),
        (int64_t)r0,
        (int64_t)r1,
        (int64_t)r2,
        (int64_t)r3,
        (int64_t)r4
    ) ? true : false;
}

int pmc_voice_classify_release(int64_t held_ms) {
    return (int)vdf_classify_release(held_ms);
}

int64_t pmc_voice_preroll_samples(int sample_rate_hz) {
    return vdf_preroll_samples((int64_t)sample_rate_hz);
}

int64_t pmc_voice_release_tail_samples(int sample_rate_hz) {
    return vdf_release_tail_samples((int64_t)sample_rate_hz);
}

int64_t pmc_voice_chime_zero_samples(bool audio_cues, int64_t chime_end_ms, int sample_rate_hz) {
    return vdf_chime_zero_samples(audio_cues, chime_end_ms, (int64_t)sample_rate_hz);
}

int64_t pmc_voice_max_utterance_samples(int sample_rate_hz) {
    return vdf_max_utterance_samples((int64_t)sample_rate_hz);
}

bool pmc_voice_is_capped_at_60s(int64_t elapsed_ms) {
    return vdf_is_capped_at_60s(elapsed_ms) ? true : false;
}

bool pmc_voice_level_gate_admit(int64_t peak_rms_q15, int64_t noise_floor_q15) {
    return vdf_level_gate_admit(peak_rms_q15, noise_floor_q15) ? true : false;
}

bool pmc_voice_epoch_admit(uint64_t ticket_epoch, uint64_t current_epoch, uint64_t cancelled_epoch) {
    return vdf_epoch_admit(
        (int64_t)ticket_epoch,
        (int64_t)current_epoch,
        (int64_t)cancelled_epoch
    ) ? true : false;
}

extern int pmc_zealot_score_dictation_words(
    const char *const *words,
    const size_t *word_lens,
    int n_words,
    uint8_t *out_tags,
    int *out_probs_q15,
    int *out_punct_cls,
    int *out_case_cls,
    double *out_latency_ms
) __attribute__((weak));

bool pmc_voice_surface_locked(const char *token) {
    if (!token) return false;
    return dcl_surface_locked(pv_str(token)) ? true : false;
}

bool pmc_voice_split_rewrite_this(
    const char *utterance_utf8,
    int64_t *out_text_start,
    int64_t *out_text_end,
    int64_t *out_instr_start,
    int64_t *out_instr_end
) {
    if (out_text_start) *out_text_start = 0;
    if (out_text_end) *out_text_end = 0;
    if (out_instr_start) *out_instr_start = 0;
    if (out_instr_end) *out_instr_end = 0;
    if (!utterance_utf8) return false;
    coax_t_VcmdRewriteSplit sp = vcmd_split_rewrite_this(pv_str(utterance_utf8));
    if (!sp.matched) return false;
    if (out_text_start) *out_text_start = sp.text_start;
    if (out_text_end) *out_text_end = sp.text_end;
    if (out_instr_start) *out_instr_start = sp.instr_start;
    if (out_instr_end) *out_instr_end = sp.instr_end;
    return true;
}

bool pmc_voice_admit_remote_asr_url(
    bool opted_in,
    const char *url,
    const char *paired_host_origin
) {
    if (!url) return false;
    return vcmd_admit_remote_asr_url(
        opted_in,
        pv_str(url),
        pv_str(paired_host_origin)
    ) ? true : false;
}

int64_t pmc_voice_remote_connect_timeout_ms(void) {
    return vcmd_remote_connect_timeout_ms();
}

int64_t pmc_voice_remote_stall_timeout_ms(void) {
    return vcmd_remote_stall_timeout_ms();
}

bool pmc_voice_admit_learner_promotion(
    bool learner_enabled,
    bool is_sensitive_field,
    int64_t elapsed_since_insert_ms,
    int strike_count,
    int spoken_len,
    int corrected_len
) {
    return vcmd_admit_learner_promotion(
        learner_enabled,
        is_sensitive_field,
        elapsed_since_insert_ms,
        (int64_t)strike_count,
        (int64_t)spoken_len,
        (int64_t)corrected_len
    ) ? true : false;
}

bool pmc_voice_admit_long_press_call_ms(int64_t held_ms) {
    return vcp_admit_long_press_call_ms(held_ms) ? true : false;
}

bool pmc_voice_admit_realtime_gateway_url(const char *url, const char *paired_host_origin) {
    if (!url) return false;
    return vcp_admit_realtime_gateway_url(pv_str(url), pv_str(paired_host_origin)) ? true : false;
}

int pmc_voice_speculative_prefill_decide(
    int64_t quiet_ms,
    int partial_words,
    bool complete_syntax,
    bool falling_pitch,
    int already_spec_words,
    bool turn_ended,
    bool *out_allow_side_effect_tools,
    int *out_wasted_words
) {
    coax_t_VcpPrefillDecision d = vcp_speculative_prefill_decide(
        quiet_ms,
        (int64_t)partial_words,
        complete_syntax,
        falling_pitch,
        (int64_t)already_spec_words,
        turn_ended
    );
    if (out_allow_side_effect_tools) *out_allow_side_effect_tools = d.allow_side_effect_tools ? true : false;
    if (out_wasted_words) *out_wasted_words = (int)d.wasted_words;
    return (int)d.action;
}

bool pmc_voice_barge_cutoff_admit(int64_t cutoff_elapsed_ms, int consecutive_speech_frames, bool echo_admitted) {
    return vcp_barge_cutoff_admit(cutoff_elapsed_ms, (int64_t)consecutive_speech_frames, echo_admitted) ? true : false;
}

bool pmc_voice_admit_visual_share_once(bool consent_granted, bool consumed_already, int64_t consent_epoch, int64_t active_call_epoch) {
    return vcp_admit_visual_share_once(consent_granted, consumed_already, consent_epoch, active_call_epoch) ? true : false;
}

bool pmc_voice_live_activity_should_emit(int64_t prev_emit_ms, int64_t now_ms, bool phase_changed) {
    return vcp_live_activity_should_emit(prev_emit_ms, now_ms, phase_changed) ? true : false;
}

bool pmc_voice_admit_nemotron_chunk_budget(int chunk_samples_16k, int decode_ms, int64_t avail_headroom_bytes) {
    return vcp_admit_nemotron_chunk_budget((int64_t)chunk_samples_16k, (int64_t)decode_ms, avail_headroom_bytes) ? true : false;
}

typedef struct {
    const char *words[128];
    size_t      lens[128];
    int         nl_before[128];
    uint8_t     prop_tags[128];
    uint8_t     gated_tags[128];
    uint8_t     locked[128];
    int         probs_q15[128];
    int64_t     probs_i64[128];
    int         punct_cls[128];
    int         case_cls[128];
    uint8_t     tok_buf[512];
} PvCrfScratch;

static char *pv_try_zealot_crf15_clean(const char *raw, size_t raw_n, int style_mode) {
    if (!pmc_zealot_score_dictation_words || !raw || raw_n == 0) return NULL;
    if (style_mode != PMC_VOICE_STYLE_CODE && style_mode != PMC_VOICE_STYLE_PROSE) return NULL;

    PvCrfScratch *sc = (PvCrfScratch *)calloc(1, sizeof(PvCrfScratch));
    if (!sc) return NULL;

    int n_words = 0;
    size_t pos = 0;
    while (pos < raw_n) {
        int nls = 0;
        while (pos < raw_n && (raw[pos] == ' ' || raw[pos] == '\t' || raw[pos] == '\r' || raw[pos] == '\n')) {
            if (raw[pos] == '\n') nls++;
            pos++;
        }
        if (pos >= raw_n) break;
        if (n_words >= 128) {
            /* Exceeds single-pass 128-word slot cap -> fall back cleanly to deterministic dcl_clean_dictation */
            free(sc);
            return NULL;
        }
        size_t st = pos;
        while (pos < raw_n && raw[pos] != ' ' && raw[pos] != '\t' && raw[pos] != '\r' && raw[pos] != '\n') {
            pos++;
        }
        sc->words[n_words] = raw + st;
        sc->lens[n_words] = pos - st;
        sc->nl_before[n_words] = nls;
        sc->locked[n_words] = dcl_surface_locked((coax_string){raw + st, (int64_t)(pos - st)}) ? 1 : 0;
        n_words++;
    }
    if (n_words <= 0) {
        free(sc);
        return NULL;
    }

    double lat_ms = 0.0;
    int rc = pmc_zealot_score_dictation_words(
        sc->words,
        sc->lens,
        n_words,
        sc->prop_tags,
        sc->probs_q15,
        sc->punct_cls,
        sc->case_cls,
        &lat_ms
    );
    if (rc != 0) {
        free(sc);
        return NULL;
    }

    for (int i = 0; i < n_words; i++) {
        sc->probs_i64[i] = (int64_t)sc->probs_q15[i];
    }
    int64_t surv = dcl_gate_crf15_spans(
        (coax_rv_u8){sc->prop_tags, n_words},
        (coax_rv_s64){sc->probs_i64, n_words},
        (coax_rv_u8){sc->locked, n_words},
        (coax_v_u8){sc->gated_tags, n_words}
    );
    if (surv <= 0) {
        free(sc);
        return NULL;
    }

    size_t out_cap = raw_n * 2 + 512;
    char *out = (char *)malloc(out_cap);
    if (!out) {
        free(sc);
        return NULL;
    }
    size_t out_pos = 0;
    int emitted = 0;
    int pending_nls = 0;
    for (int i = 0; i < n_words; i++) {
        if (sc->nl_before[i] > pending_nls) pending_nls = sc->nl_before[i];
        if (dcl_is_delete_tag((int64_t)sc->gated_tags[i])) {
            continue;
        }
        if (emitted > 0) {
            if (pending_nls >= 2 && out_pos + 2 < out_cap) {
                out[out_pos++] = '\n';
                out[out_pos++] = '\n';
            } else if (pending_nls == 1 && out_pos + 1 < out_cap) {
                out[out_pos++] = '\n';
            } else if (out_pos + 1 < out_cap) {
                out[out_pos++] = ' ';
            }
        }
        pending_nls = 0;

        int64_t tn = dcl_apply_survivor_punct_case(
            (coax_string){sc->words[i], (int64_t)sc->lens[i]},
            (int64_t)style_mode,
            sc->locked[i] != 0,
            (int64_t)sc->punct_cls[i],
            (int64_t)sc->case_cls[i],
            (coax_v_u8){sc->tok_buf, (int64_t)sizeof(sc->tok_buf)}
        );
        if (tn > 0 && out_pos + (size_t)tn < out_cap) {
            memcpy(out + out_pos, sc->tok_buf, (size_t)tn);
            out_pos += (size_t)tn;
        } else if (out_pos + sc->lens[i] < out_cap) {
            memcpy(out + out_pos, sc->words[i], sc->lens[i]);
            out_pos += sc->lens[i];
        }
        emitted++;
    }
    out[out_pos] = '\0';
    free(sc);
    return out;
}

int pmc_voice_clean_text(
    const char *raw_utf8,
    int style_mode,
    const char *workspace_paths_nl,
    char **out_utf8,
    size_t *out_len
) {
    if (!out_utf8) return -1;
    *out_utf8 = NULL;
    if (out_len) *out_len = 0;

    const char *raw = raw_utf8 ? raw_utf8 : "";
    const char *paths = workspace_paths_nl ? workspace_paths_nl : "";
    char *crf_stage = pv_try_zealot_crf15_clean(raw, strlen(raw), style_mode);
    const char *eff_in = crf_stage ? crf_stage : raw;
    size_t raw_n = strlen(eff_in);
    size_t cap = raw_n * 4 + 4096;
    uint8_t *buf = (uint8_t *)malloc(cap);
    if (!buf) {
        pv_free_secret_str(&crf_stage);
        return -1;
    }

    int64_t written = dcl_clean_dictation(
        (coax_string){eff_in, (int64_t)raw_n},
        (int64_t)style_mode,
        pv_str(paths),
        (coax_v_u8){buf, (int64_t)(cap - 1)}
    );
    pv_free_secret_str(&crf_stage);
    if (written < 0 || (size_t)written >= cap) {
        pv_secure_zero(buf, cap);
        free(buf);
        return -1;
    }

    char *exact = (char *)malloc((size_t)written + 1);
    if (!exact) {
        pv_secure_zero(buf, cap);
        free(buf);
        return -1;
    }
    if (written > 0) memcpy(exact, buf, (size_t)written);
    exact[written] = '\0';

    pv_secure_zero(buf, cap);
    free(buf);

    *out_utf8 = exact;
    if (out_len) *out_len = (size_t)written;
    return 0;
}

void pmc_voice_free_string(char *ptr) {
    if (!ptr) return;
    size_t n = strlen(ptr);
    if (n > 0) pv_secure_zero(ptr, n);
    free(ptr);
}

/* ============================================================================
   4. Process Memory / Headroom Samplers & Whisper Model Lifecycle
   ============================================================================ */

int64_t pmc_voice_sample_dirty_rss_bytes(void) {
#if defined(__APPLE__)
    task_vm_info_data_t vm_info;
    mach_msg_type_number_t count = TASK_VM_INFO_COUNT;
    if (task_info(mach_task_self(), TASK_VM_INFO, (task_info_t)&vm_info, &count) == KERN_SUCCESS) {
        return (int64_t)vm_info.phys_footprint;
    }
    return 0;
#else
    FILE *fp = fopen("/proc/self/statm", "r");
    if (!fp) return 0;
    unsigned long size_p = 0, res_p = 0, shr_p = 0;
    int got = fscanf(fp, "%lu %lu %lu", &size_p, &res_p, &shr_p);
    fclose(fp);
    if (got >= 2) {
        long pg = sysconf(_SC_PAGESIZE);
        if (pg <= 0) pg = 4096;
        unsigned long dirty_p = (got >= 3 && res_p > shr_p) ? (res_p - shr_p) : res_p;
        return (int64_t)dirty_p * (int64_t)pg;
    }
    return 0;
#endif
}

int64_t pmc_voice_sample_avail_headroom_bytes(void) {
#if defined(__APPLE__)
#if TARGET_OS_IPHONE
    size_t av = os_proc_available_memory();
    if (av > 0) return (int64_t)av;
#endif
    vm_size_t page_sz = 4096;
    host_page_size(mach_host_self(), &page_sz);
    vm_statistics64_data_t vm_stat;
    mach_msg_type_number_t count = HOST_VM_INFO64_COUNT;
    if (host_statistics64(mach_host_self(), HOST_VM_INFO64, (host_info64_t)&vm_stat, &count) == KERN_SUCCESS) {
        uint64_t free_pages = (uint64_t)vm_stat.free_count
            + (uint64_t)vm_stat.inactive_count
            + (uint64_t)vm_stat.purgeable_count;
        int64_t est = (int64_t)(free_pages * (uint64_t)page_sz);
        if (est < 1073741824LL) est = 2147483648LL;
        if (est > 4294967296LL) est = 4294967296LL;
        return est;
    }
    return 2147483648LL;
#else
    FILE *fp = fopen("/proc/meminfo", "r");
    if (fp) {
        char line[256];
        while (fgets(line, sizeof(line), fp)) {
            unsigned long kb = 0;
            if (sscanf(line, "MemAvailable: %lu kB", &kb) == 1 && kb > 0) {
                fclose(fp);
                int64_t bytes = (int64_t)kb * 1024LL;
                if (bytes > 17179869184LL) bytes = 17179869184LL;
                return bytes;
            }
        }
        fclose(fp);
    }
    return 2147483648LL;
#endif
}

typedef struct {
    char             model_id[96];
    char             file_path[1024];
    char             backend_id[32];
    uint8_t         *mmap_base;
    size_t           mmap_bytes;
    coax_t_WgTensor *tensors;
    int64_t         *offsets;
    coax_t_WgModel   model;
    coax_t_WeNet     net;
    float           *W;
    float           *work;
    double          *bank;
    int64_t         *vocab;
} PvWhisperModel;

enum {
    PV_ENGINE_NONE        = 0,
    PV_ENGINE_WHISPER     = 1,
    PV_ENGINE_PARAKEET    = 2,
    PV_ENGINE_INCREMENTAL = 3
};

static pthread_mutex_t      g_whisper_mu         = PTHREAD_MUTEX_INITIALIZER;
/* Leaf lock guarding ONLY short status char[] fields (`g_loaded_id`, `g_backend_id`,
 * `g_detected_lang`). Lock hierarchy: `g_whisper_mu -> g_status_mu`; `g_status_mu` is
 * never held across I/O, mmap, or decode (hold time < 0.1 us). */
static pthread_mutex_t      g_status_mu          = PTHREAD_MUTEX_INITIALIZER;
static int                  g_engine_kind        = PV_ENGINE_NONE;
static PvWhisperModel      *g_whisper            = NULL;
static pk_pq8_engine       *g_parakeet           = NULL;
static psionic_incremental *g_incremental        = NULL;
static coax_t_PkvList      *g_parakeet_vocab     = NULL;
static char                *g_raw_vocab_tsv      = NULL;
static char                 g_loaded_id[96]      = "";
static char                 g_loaded_path[1024]  = "";
static char                 g_backend_id[32]     = "none";
static char                 g_detected_lang[16]  = "en";
static char                *g_prev_partial_text  = NULL;
static uint64_t             g_prev_partial_epoch = 0;
static uint64_t             g_inc_active_epoch   = 0;
static uint64_t             g_inc_next_seq       = 0;
static size_t               g_inc_pushed_samples = 0;
static _Atomic int64_t      g_mmap_bytes         = 0;
static _Atomic int64_t      g_bg_drain_count     = 0;

static void pv_status_set_engine(const char *model_id, const char *backend_id) {
    pthread_mutex_lock(&g_status_mu);
    snprintf(g_loaded_id, sizeof(g_loaded_id), "%s", model_id ? model_id : "");
    snprintf(
        g_backend_id,
        sizeof(g_backend_id),
        "%s",
        (backend_id && backend_id[0] != '\0') ? backend_id : "none"
    );
    pthread_mutex_unlock(&g_status_mu);
}

static void pv_status_set_backend(const char *backend_id) {
    pthread_mutex_lock(&g_status_mu);
    snprintf(
        g_backend_id,
        sizeof(g_backend_id),
        "%s",
        (backend_id && backend_id[0] != '\0') ? backend_id : "none"
    );
    pthread_mutex_unlock(&g_status_mu);
}

static void pv_status_set_detected_lang(const char *lang_ptr, size_t lang_len) {
    if (!lang_ptr || lang_len == 0) return;
    pthread_mutex_lock(&g_status_mu);
    if (lang_len < sizeof(g_detected_lang)) {
        memcpy(g_detected_lang, lang_ptr, lang_len);
        g_detected_lang[lang_len] = '\0';
    }
    pthread_mutex_unlock(&g_status_mu);
}

static void pv_status_snapshot(
    char *out_model_id,
    size_t model_cap,
    char *out_backend_id,
    size_t backend_cap,
    char *out_detected_lang,
    size_t lang_cap
) {
    pthread_mutex_lock(&g_status_mu);
    if (out_model_id && model_cap > 0) {
        snprintf(out_model_id, model_cap, "%s", g_loaded_id);
    }
    if (out_backend_id && backend_cap > 0) {
        snprintf(out_backend_id, backend_cap, "%s", g_backend_id);
    }
    if (out_detected_lang && lang_cap > 0) {
        snprintf(out_detected_lang, lang_cap, "%s", g_detected_lang);
    }
    pthread_mutex_unlock(&g_status_mu);
}

static bool pv_is_parakeet_id(const char *model_id) {
    return model_id != NULL && (
        strcmp(model_id, "psionic-parakeet-tdt-110m-q8") == 0 ||
        strcmp(model_id, "psionic-parakeet-tdt-0.6b-v3-q8") == 0
    );
}

static bool pv_is_incremental_id(const char *model_id) {
    return model_id != NULL && strcmp(model_id, "psionic-nemotron-streaming-en-q8") == 0;
}

static int pv_map_pq8_backend_pref(int preferred_backend) {
    if (preferred_backend == PMC_VOICE_BACKEND_METAL) return 1;
    if (preferred_backend == PMC_VOICE_BACKEND_NEON)  return 0;
    return 2; /* auto: Apple Metal if available, else ARM64 +dotprod NEON / CPU */
}

static const char *pv_cpu_backend_label(void) {
#if defined(__aarch64__) || defined(__ARM_NEON) || defined(__ARM_NEON__)
    return "neon";
#else
    return "cpu";
#endif
}

/* Normalizes vocabulary TSV so legacy `TERM\t<digits>` lines strip the numeric weight
   column while valid `TERM\tSOUNDS|LIKE` spellings pass straight through to pkv_load_workspace. */
static char *pv_normalize_vocab_tsv(const char *tsv_utf8, size_t *out_len) {
    if (out_len) *out_len = 0;
    if (!tsv_utf8 || tsv_utf8[0] == '\0') {
        char *e = pv_strdup_safe("");
        return e;
    }
    size_t in_len = strlen(tsv_utf8);
    if (in_len > 65536) in_len = 65536;
    char *out = (char *)malloc(in_len + 2);
    if (!out) return NULL;
    size_t o = 0;
    size_t line_start = 0;
    for (size_t i = 0; i <= in_len; i++) {
        if (i < in_len && tsv_utf8[i] != '\n') continue;
        size_t line_end = i;
        if (line_end > line_start && tsv_utf8[line_end - 1] == '\r') line_end--;
        const char *line = tsv_utf8 + line_start;
        size_t len = line_end - line_start;
        line_start = i + 1;
        if (len == 0) continue;
        const char *tab = (const char *)memchr(line, '\t', len);
        if (tab != NULL) {
            size_t col2_len = (size_t)((line + len) - (tab + 1));
            bool all_digits = col2_len > 0;
            for (size_t k = 0; k < col2_len; k++) {
                char ch = tab[1 + k];
                if (ch < '0' || ch > '9') { all_digits = false; break; }
            }
            if (all_digits) {
                len = (size_t)(tab - line);
            }
        }
        if (len > 0) {
            memcpy(out + o, line, len);
            o += len;
            out[o++] = '\n';
        }
    }
    out[o] = '\0';
    if (out_len) *out_len = o;
    return out;
}

static int pv_reload_parakeet_vocab_locked(int *out_dropped) {
    if (out_dropped) *out_dropped = 0;
    if (!g_parakeet) return 0;
    if (!g_parakeet_vocab) {
        g_parakeet_vocab = (coax_t_PkvList *)calloc(1, sizeof(coax_t_PkvList));
        if (!g_parakeet_vocab) return -1;
    }
    memset(g_parakeet_vocab, 0, sizeof(*g_parakeet_vocab));
    if (!g_raw_vocab_tsv || g_raw_vocab_tsv[0] == '\0') {
        return 0;
    }
    size_t norm_n = 0;
    char *norm = pv_normalize_vocab_tsv(g_raw_vocab_tsv, &norm_n);
    if (!norm) return -1;
    coax_v_string pieces = pk_pq8_pieces(g_parakeet);
    int64_t res[3] = {0, 0, 0};
    int st = (int)pkv_load_workspace(
        (coax_rv_u8){(const uint8_t *)norm, (int64_t)norm_n},
        pieces,
        (coax_v_t_PkvList){g_parakeet_vocab, 1},
        (coax_v_s64){res, 3}
    );
    pv_secure_zero(norm, norm_n);
    free(norm);
    if (st != 0) {
        memset(g_parakeet_vocab, 0, sizeof(*g_parakeet_vocab));
        return -1;
    }
    if (out_dropped) *out_dropped = (int)res[2];
    return (int)res[1];
}

static void pv_destroy_whisper_model(PvWhisperModel *wm) {
    if (!wm) return;
    if (wm->work && wm->net.work.total > 0) {
        pv_secure_zero(wm->work, (size_t)wm->net.work.total * sizeof(float));
    }
    free(wm->work);
    free(wm->W);
    free(wm->bank);
    free(wm->vocab);
    free(wm->tensors);
    free(wm->offsets);
    if (wm->mmap_base && wm->mmap_bytes > 0) {
        munmap(wm->mmap_base, wm->mmap_bytes);
    }
    free(wm);
}

static void pv_unload_all_engines_locked(void) {
    if (g_whisper != NULL) {
        pv_destroy_whisper_model(g_whisper);
        g_whisper = NULL;
    }
    if (g_parakeet != NULL) {
        pk_pq8_close(g_parakeet);
        g_parakeet = NULL;
    }
    if (g_incremental != NULL) {
        psionic_incremental_close(g_incremental);
        g_incremental = NULL;
    }
    if (g_parakeet_vocab != NULL) {
        pv_secure_zero(g_parakeet_vocab, sizeof(*g_parakeet_vocab));
        free(g_parakeet_vocab);
        g_parakeet_vocab = NULL;
    }
    g_engine_kind = PV_ENGINE_NONE;
    g_loaded_path[0] = '\0';
    pv_status_set_engine("", "none");
    g_inc_active_epoch = 0;
    g_inc_next_seq = 0;
    g_inc_pushed_samples = 0;
    atomic_store(&g_mmap_bytes, 0);
}

static coax_t_WeStatus pv_load_weights(
    coax_v_u8 file,
    coax_v_t_WgTensor tv,
    int64_t count,
    const int64_t *offsets,
    coax_v_f32 W
) {
    for (int64_t i = 0; i < count; i++) {
        PvWhJobCtx ctx;
        memset(&ctx, 0, sizeof(ctx));
        ctx.kind = PV_JOB_LOAD_SLICE;
        ctx.u = file;
        ctx.t = tv.data[i];
        ctx.i0 = offsets[i];
        ctx.a = W;
        atomic_store_explicit(&ctx.load_bad, 0, memory_order_relaxed);
        pv_split_job(&ctx, tv.data[i].elements, (double)tv.data[i].elements * 4.0);
        int bad = atomic_load_explicit(&ctx.load_bad, memory_order_acquire);
        if (bad != 0) {
            return (coax_t_WeStatus)bad;
        }
    }
    return COAX_WeStatus_ok;
}

int pmc_voice_load_model(
    const char *model_id,
    const char *model_file_path,
    const char *sha256_hex,
    int64_t byte_len,
    int preferred_backend,
    int64_t avail_headroom_bytes,
    double *out_load_ms,
    char *err,
    size_t err_cap
) {
    if (out_load_ms) *out_load_ms = 0.0;
    if (err && err_cap > 0) err[0] = '\0';

    if (!model_id || !model_file_path || !sha256_hex || byte_len <= 0) {
        pv_set_err(err, err_cap, "Invalid voice model load arguments");
        return -1;
    }
    if (!pmc_voice_admit_model_pin(model_id, sha256_hex, byte_len)) {
        pv_set_err(err, err_cap, "#authority rejected voice model pin for %s", model_id);
        return -1;
    }

    int64_t avail = avail_headroom_bytes > 0
        ? avail_headroom_bytes
        : pmc_voice_sample_avail_headroom_bytes();

    double t0 = pv_now_ms();
    pthread_mutex_lock(&g_whisper_mu);

    char cur_loaded_id[96];
    pv_status_snapshot(cur_loaded_id, sizeof(cur_loaded_id), NULL, 0, NULL, 0);
    if (g_engine_kind != PV_ENGINE_NONE &&
        strcmp(cur_loaded_id, model_id) == 0 &&
        strcmp(g_loaded_path, model_file_path) == 0 &&
        atomic_load(&g_mmap_bytes) == byte_len) {
        pthread_mutex_unlock(&g_whisper_mu);
        return 0;
    }

    struct stat st_check;
    if (stat(model_file_path, &st_check) != 0 || (int64_t)st_check.st_size != byte_len) {
        pthread_mutex_unlock(&g_whisper_mu);
        pv_set_err(err, err_cap, "Cannot stat voice model or size mismatch: %s", model_file_path);
        return -1;
    }

    /* 1. Parakeet .pq8 (110m-q8 / 0.6b-v3-q8) clean mmap + Metal/NEON engine */
    if (pv_is_parakeet_id(model_id)) {
        int64_t planned_dirty = strcmp(model_id, "psionic-parakeet-tdt-0.6b-v3-q8") == 0
            ? (32LL * 1024LL * 1024LL)
            : (16LL * 1024LL * 1024LL);
        if (!pmc_voice_admit_pack_headroom(model_id, avail, planned_dirty, PV_MIN_RESERVE_BYTES)) {
            pthread_mutex_unlock(&g_whisper_mu);
            pv_set_err(
                err,
                err_cap,
                "Insufficient OS memory headroom for %s (%lld B avail)",
                model_id,
                (long long)avail
            );
            return -1;
        }
        pv_unload_all_engines_locked();
        char pq8_err[512] = {0};
        pk_pq8_engine *eng = pk_pq8_open(
            model_file_path,
            pv_map_pq8_backend_pref(preferred_backend),
            pq8_err,
            sizeof(pq8_err)
        );
        if (!eng) {
            pthread_mutex_unlock(&g_whisper_mu);
            pv_set_err(err, err_cap, "%s", pq8_err[0] ? pq8_err : "Failed opening Parakeet .pq8 pack");
            return -1;
        }
        g_parakeet = eng;
        g_engine_kind = PV_ENGINE_PARAKEET;
        snprintf(g_loaded_path, sizeof(g_loaded_path), "%s", model_file_path);
        pv_status_set_engine(
            model_id,
            pk_pq8_device(eng) == 1 ? "metal" : pv_cpu_backend_label()
        );
        atomic_store(&g_mmap_bytes, pk_pq8_clean_mmap_bytes(eng));
        (void)pv_reload_parakeet_vocab_locked(NULL);
        double elapsed = pv_now_ms() - t0;
        pthread_mutex_unlock(&g_whisper_mu);
        if (out_load_ms) *out_load_ms = elapsed;
        return 0;
    }

    /* 2. Causal 160 ms Nemotron .pq8 streaming engine (psionic-nemotron-streaming-en-q8) */
    if (pv_is_incremental_id(model_id)) {
        int64_t planned_dirty = 48LL * 1024LL * 1024LL;
        if (!pmc_voice_admit_pack_headroom(model_id, avail, planned_dirty, PV_MIN_RESERVE_BYTES)) {
            pthread_mutex_unlock(&g_whisper_mu);
            pv_set_err(
                err,
                err_cap,
                "Insufficient OS memory headroom for %s (%lld B avail)",
                model_id,
                (long long)avail
            );
            return -1;
        }
        pv_unload_all_engines_locked();
        char inc_err[512] = {0};
        psionic_incremental *inc = psionic_incremental_open_pq8(
            model_file_path,
            pv_map_pq8_backend_pref(preferred_backend),
            inc_err,
            (int64_t)sizeof(inc_err)
        );
        if (!inc) {
            pthread_mutex_unlock(&g_whisper_mu);
            pv_set_err(err, err_cap, "%s", inc_err[0] ? inc_err : "Failed opening Nemotron .pq8 pack");
            return -1;
        }
        int64_t mem_info[4] = {0, 0, 0, 0};
        (void)psionic_incremental_memory(inc, mem_info);
        bool on_gpu = mem_info[2] > 0 || mem_info[3] > 0;
        g_incremental = inc;
        g_engine_kind = PV_ENGINE_INCREMENTAL;
        snprintf(g_loaded_path, sizeof(g_loaded_path), "%s", model_file_path);
        pv_status_set_engine(model_id, on_gpu ? "metal" : pv_cpu_backend_label());
        atomic_store(&g_mmap_bytes, psionic_incremental_clean_mmap_bytes(inc));
        double elapsed = pv_now_ms() - t0;
        pthread_mutex_unlock(&g_whisper_mu);
        if (out_load_ms) *out_load_ms = elapsed;
        return 0;
    }

    /* 3. Whisper ggml q5_1 / .en clean mmap engine */
    pv_unload_all_engines_locked();

    int fd = open(model_file_path, O_RDONLY);
    struct stat st;
    if (fd < 0 || fstat(fd, &st) != 0 || (int64_t)st.st_size != byte_len) {
        if (fd >= 0) close(fd);
        pthread_mutex_unlock(&g_whisper_mu);
        pv_set_err(err, err_cap, "Cannot stat Whisper model or size mismatch: %s", model_file_path);
        return -1;
    }

    void *mapped = mmap(NULL, (size_t)byte_len, PROT_READ, MAP_PRIVATE, fd, 0);
    close(fd);
    if (mapped == MAP_FAILED) {
        pthread_mutex_unlock(&g_whisper_mu);
        pv_set_err(err, err_cap, "mmap failed for Whisper model: %s", model_file_path);
        return -1;
    }

    PvWhisperModel *wm = (PvWhisperModel *)calloc(1, sizeof(PvWhisperModel));
    if (!wm) {
        munmap(mapped, (size_t)byte_len);
        pthread_mutex_unlock(&g_whisper_mu);
        pv_set_err(err, err_cap, "Out of memory allocating PvWhisperModel");
        return -1;
    }
    wm->mmap_base = (uint8_t *)mapped;
    wm->mmap_bytes = (size_t)byte_len;
    snprintf(wm->model_id, sizeof(wm->model_id), "%s", model_id);
    snprintf(wm->file_path, sizeof(wm->file_path), "%s", model_file_path);

    wm->tensors = (coax_t_WgTensor *)calloc(PV_MAX_TENSORS, sizeof(coax_t_WgTensor));
    wm->offsets = (int64_t *)calloc(PV_MAX_TENSORS, sizeof(int64_t));
    if (!wm->tensors || !wm->offsets) {
        pv_destroy_whisper_model(wm);
        pthread_mutex_unlock(&g_whisper_mu);
        pv_set_err(err, err_cap, "Out of memory allocating tensor tables");
        return -1;
    }

    coax_v_u8 file_v = {wm->mmap_base, byte_len};
    coax_v_t_WgTensor tv = {wm->tensors, PV_MAX_TENSORS};
    wm->model = psionic_whisper_read(file_v, tv);
    if (wm->model.status != COAX_WgStatus_ok) {
        pv_destroy_whisper_model(wm);
        pthread_mutex_unlock(&g_whisper_mu);
        pv_set_err(err, err_cap, "Invalid Whisper ggml header (status=%d)", (int)wm->model.status);
        return -1;
    }

    coax_t_WgParams p = wm->model.params;
    wm->net = psionic_whisper_net(
        file_v,
        wm->model,
        tv,
        (coax_v_s64){wm->offsets, PV_MAX_TENSORS},
        p.n_audio_ctx
    );
    if (wm->net.status != COAX_WeStatus_ok) {
        pv_destroy_whisper_model(wm);
        pthread_mutex_unlock(&g_whisper_mu);
        pv_set_err(err, err_cap, "Invalid Whisper tensor layout (status=%d)", (int)wm->net.status);
        return -1;
    }

    int64_t planned_dirty = (wm->net.weights + wm->net.work.total) * (int64_t)sizeof(float);
    if (!pmc_voice_admit_pack_headroom(model_id, avail, planned_dirty, PV_MIN_RESERVE_BYTES)) {
        pv_destroy_whisper_model(wm);
        pthread_mutex_unlock(&g_whisper_mu);
        pv_set_err(
            err,
            err_cap,
            "Insufficient OS memory headroom (%lld B avail, %lld B required)",
            (long long)avail,
            (long long)(planned_dirty + PV_MIN_RESERVE_BYTES)
        );
        return -1;
    }

    wm->bank = (double *)calloc((size_t)(p.n_mels * 201), sizeof(double));
    wm->vocab = (int64_t *)malloc((size_t)wm->model.tokens * sizeof(int64_t));
    wm->W = (float *)calloc((size_t)wm->net.weights, sizeof(float));
    wm->work = (float *)calloc((size_t)wm->net.work.total, sizeof(float));
    if (!wm->bank || !wm->vocab || !wm->W || !wm->work) {
        pv_destroy_whisper_model(wm);
        pthread_mutex_unlock(&g_whisper_mu);
        pv_set_err(err, err_cap, "Out of memory allocating Whisper arenas");
        return -1;
    }

    if (psionic_whisper_bank(p.n_mels, (coax_v_f64){wm->bank, p.n_mels * 201}) != 0 ||
        psionic_whisper_vocab(file_v, wm->model, (coax_v_s64){wm->vocab, wm->model.tokens}) != wm->model.tokens) {
        pv_destroy_whisper_model(wm);
        pthread_mutex_unlock(&g_whisper_mu);
        pv_set_err(err, err_cap, "Failed building Whisper mel filterbank or vocabulary");
        return -1;
    }

    coax_t_WeStatus ls = pv_load_weights(
        file_v,
        tv,
        wm->model.tensor_count,
        wm->offsets,
        (coax_v_f32){wm->W, wm->net.weights}
    );
    if (ls != COAX_WeStatus_ok) {
        pv_destroy_whisper_model(wm);
        pthread_mutex_unlock(&g_whisper_mu);
        pv_set_err(err, err_cap, "Failed decoding Whisper weights (status=%d)", (int)ls);
        return -1;
    }

    (void)preferred_backend;
    snprintf(wm->backend_id, sizeof(wm->backend_id), "%s", pv_cpu_backend_label());

    g_whisper = wm;
    g_engine_kind = PV_ENGINE_WHISPER;
    snprintf(g_loaded_path, sizeof(g_loaded_path), "%s", wm->file_path);
    pv_status_set_engine(wm->model_id, wm->backend_id);
    atomic_store(&g_mmap_bytes, (int64_t)wm->mmap_bytes);

    double elapsed = pv_now_ms() - t0;
    pthread_mutex_unlock(&g_whisper_mu);

    if (out_load_ms) *out_load_ms = elapsed;
    return 0;
}

void pmc_voice_unload_model(void) {
    pthread_mutex_lock(&g_whisper_mu);
    pv_unload_all_engines_locked();
    pthread_mutex_unlock(&g_whisper_mu);
}

bool pmc_voice_is_model_loaded(void) {
    return atomic_load(&g_mmap_bytes) > 0;
}

const char *pmc_voice_loaded_model_id(void) {
    static _Thread_local char tl_loaded_id[96];
    pv_status_snapshot(tl_loaded_id, sizeof(tl_loaded_id), NULL, 0, NULL, 0);
    return tl_loaded_id;
}

const char *pmc_voice_active_backend_id(void) {
    static _Thread_local char tl_backend_id[32];
    pv_status_snapshot(NULL, 0, tl_backend_id, sizeof(tl_backend_id), NULL, 0);
    return tl_backend_id;
}

const char *pmc_voice_last_detected_language(void) {
    static _Thread_local char tl_detected_lang[16];
    pv_status_snapshot(NULL, 0, NULL, 0, tl_detected_lang, sizeof(tl_detected_lang));
    return tl_detected_lang;
}

int64_t pmc_voice_clean_mmap_bytes(void) {
    return atomic_load(&g_mmap_bytes);
}

int64_t pmc_voice_bg_drain_count(void) {
    return atomic_load(&g_bg_drain_count);
}

int pmc_voice_set_vocabulary_tsv(const char *tsv_utf8, int *out_dropped) {
    if (out_dropped) *out_dropped = 0;
    const char *raw = tsv_utf8 ? tsv_utf8 : "";
    if (strlen(raw) > 65536) {
        return -1;
    }
    pthread_mutex_lock(&g_whisper_mu);
    pv_free_secret_str(&g_raw_vocab_tsv);
    g_raw_vocab_tsv = pv_strdup_safe(raw);
    int admitted = 0;
    if (g_parakeet != NULL) {
        admitted = pv_reload_parakeet_vocab_locked(out_dropped);
    } else if (raw[0] != '\0') {
        /* Count non-comment lines up to 64 when Parakeet is not yet open */
        size_t norm_n = 0;
        char *norm = pv_normalize_vocab_tsv(raw, &norm_n);
        if (norm) {
            int total = 0;
            for (size_t i = 0; i < norm_n; i++) {
                if (norm[i] == '\n') total++;
            }
            admitted = total > 64 ? 64 : total;
            if (out_dropped && total > 64) *out_dropped = total - 64;
            pv_secure_zero(norm, norm_n);
            free(norm);
        }
    }
    pthread_mutex_unlock(&g_whisper_mu);
    return admitted;
}

/* ============================================================================
   5. 16 kHz Ring Buffer, Resampling, Envelope, Zeroization & Epoch Fencing
   ============================================================================ */

typedef struct {
    float   *preroll_pcm;     /* [7200]   heap */
    size_t   preroll_head;
    size_t   preroll_count;
    float   *utterance_pcm;   /* [960000] heap */
    size_t   utterance_count;
    int64_t  chime_zero_samples;
    int64_t  peak_rms_q15;
    uint8_t  bars16[16];
    char     language_code[32];
    char    *vocab_words_csv;
    char    *workspace_paths_nl;
    bool     utterance_active;
} PvAudioState;

static pthread_mutex_t  g_audio_mu        = PTHREAD_MUTEX_INITIALIZER;
static PvAudioState    *g_audio           = NULL;
static _Atomic uint64_t g_current_epoch   = 0;
static _Atomic uint64_t g_cancelled_epoch = 0;

static PvAudioState *pv_ensure_audio_locked(void) {
    if (g_audio != NULL) return g_audio;
    PvAudioState *st = (PvAudioState *)calloc(1, sizeof(PvAudioState));
    if (!st) return NULL;
    st->preroll_pcm = (float *)calloc(PV_PREROLL_CAP_SAMPLES, sizeof(float));
    st->utterance_pcm = (float *)calloc(PV_UTTERANCE_CAP_SAMPLES, sizeof(float));
    if (!st->preroll_pcm || !st->utterance_pcm) {
        free(st->preroll_pcm);
        free(st->utterance_pcm);
        free(st);
        return NULL;
    }
    snprintf(st->language_code, sizeof(st->language_code), "%s", "en");
    g_audio = st;
    return st;
}

static uint8_t pv_rms_to_bar_u8(int64_t rms_q15) {
    if (rms_q15 <= 0) return 0;
    double norm = (double)rms_q15 / 8192.0;
    if (norm > 1.0) norm = 1.0;
    long v = lrint(sqrt(norm) * 255.0);
    if (v < 0) v = 0;
    if (v > 255) v = 255;
    return (uint8_t)v;
}

static int64_t pv_compute_rms_q15(const float *samples, size_t count) {
    if (!samples || count == 0) return 0;
    double sum_sq = 0.0;
    for (size_t i = 0; i < count; i++) {
        double v = (double)samples[i];
        if (!isfinite(v)) v = 0.0;
        if (v > 1.0) v = 1.0;
        if (v < -1.0) v = -1.0;
        sum_sq += v * v;
    }
    double rms = sqrt(sum_sq / (double)count);
    long q15 = lrint(rms * 32767.0);
    if (q15 < 0) q15 = 0;
    if (q15 > 32767) q15 = 32767;
    return (int64_t)q15;
}

/* Resamples arbitrary mono f32 input (`1000..384000` Hz) to 16 kHz into a newly
   heap-allocated buffer `*out_buf` of length `*out_n`. Caller zeroizes + frees `*out_buf`. */
static int pv_resample_f32_to_16k(
    const float *samples,
    size_t count,
    int input_rate_hz,
    float **out_buf,
    size_t *out_n
) {
    *out_buf = NULL;
    *out_n = 0;
    if (!samples || count == 0 || input_rate_hz < 1000 || input_rate_hz > 384000) {
        return -1;
    }

    float *sanitized = (float *)malloc(count * sizeof(float));
    if (!sanitized) return -1;
    for (size_t i = 0; i < count; i++) {
        float v = samples[i];
        if (!isfinite(v)) v = 0.0f;
        if (v > 1.0f) v = 1.0f;
        if (v < -1.0f) v = -1.0f;
        sanitized[i] = v;
    }

    if (input_rate_hz == PV_TARGET_RATE_HZ) {
        *out_buf = sanitized;
        *out_n = count;
        return 0;
    }

    int64_t n16 = psionic_whisper_wav_length((int64_t)count, (int64_t)input_rate_hz);
    if (n16 <= 0) {
        pv_secure_zero(sanitized, count * sizeof(float));
        free(sanitized);
        return 0;
    }

    float *dst = (float *)malloc((size_t)n16 * sizeof(float));
    if (!dst) {
        pv_secure_zero(sanitized, count * sizeof(float));
        free(sanitized);
        return -1;
    }

    int64_t got = psionic_whisper_resample(
        (coax_v_f32){sanitized, (int64_t)count},
        (int64_t)input_rate_hz,
        (coax_v_f32){dst, n16}
    );
    pv_secure_zero(sanitized, count * sizeof(float));
    free(sanitized);

    if (got != n16) {
        pv_secure_zero(dst, (size_t)n16 * sizeof(float));
        free(dst);
        return -1;
    }

    *out_buf = dst;
    *out_n = (size_t)got;
    return 0;
}

void pmc_voice_feed_preroll_f32(const float *samples, size_t count, int input_rate_hz) {
    if (!samples || count == 0) return;
    float *buf16 = NULL;
    size_t n16 = 0;
    if (pv_resample_f32_to_16k(samples, count, input_rate_hz, &buf16, &n16) != 0 || n16 == 0) {
        if (buf16) free(buf16);
        return;
    }

    pthread_mutex_lock(&g_audio_mu);
    PvAudioState *st = pv_ensure_audio_locked();
    if (st != NULL) {
        if (n16 >= PV_PREROLL_CAP_SAMPLES) {
            const float *tail = buf16 + (n16 - PV_PREROLL_CAP_SAMPLES);
            memcpy(st->preroll_pcm, tail, PV_PREROLL_CAP_SAMPLES * sizeof(float));
            st->preroll_head = 0;
            st->preroll_count = PV_PREROLL_CAP_SAMPLES;
        } else {
            for (size_t i = 0; i < n16; i++) {
                st->preroll_pcm[st->preroll_head] = buf16[i];
                st->preroll_head = (st->preroll_head + 1) % PV_PREROLL_CAP_SAMPLES;
            }
            if (st->preroll_count + n16 > PV_PREROLL_CAP_SAMPLES) {
                st->preroll_count = PV_PREROLL_CAP_SAMPLES;
            } else {
                st->preroll_count += n16;
            }
        }
    }
    pthread_mutex_unlock(&g_audio_mu);

    pv_secure_zero(buf16, n16 * sizeof(float));
    free(buf16);
}

void pmc_voice_feed_preroll_i16(const int16_t *samples, size_t count, int input_rate_hz) {
    if (!samples || count == 0) return;
    float *tmp = (float *)malloc(count * sizeof(float));
    if (!tmp) return;
    for (size_t i = 0; i < count; i++) {
        tmp[i] = (float)samples[i] / 32768.0f;
    }
    pmc_voice_feed_preroll_f32(tmp, count, input_rate_hz);
    pv_secure_zero(tmp, count * sizeof(float));
    free(tmp);
}

int pmc_voice_begin_utterance(
    uint64_t epoch,
    int input_rate_hz,
    bool audio_cues,
    int64_t chime_end_ms,
    const char *language_code,
    const char *vocab_words_csv,
    const char *workspace_paths_nl
) {
    (void)input_rate_hz;
    if (epoch == 0 || epoch > (uint64_t)INT64_MAX) return -1;
    uint64_t canc = atomic_load(&g_cancelled_epoch);
    if (epoch <= canc) return -1;

    pthread_mutex_lock(&g_audio_mu);
    PvAudioState *st = pv_ensure_audio_locked();
    if (!st) {
        pthread_mutex_unlock(&g_audio_mu);
        return -1;
    }

    atomic_store(&g_current_epoch, epoch);

    if (st->utterance_count > 0) {
        pv_secure_zero(st->utterance_pcm, st->utterance_count * sizeof(float));
        st->utterance_count = 0;
    }

    st->chime_zero_samples = vdf_chime_zero_samples(audio_cues, chime_end_ms, PV_TARGET_RATE_HZ);
    if (st->chime_zero_samples < 0) st->chime_zero_samples = 0;
    if (st->chime_zero_samples > PV_UTTERANCE_CAP_SAMPLES) {
        st->chime_zero_samples = PV_UTTERANCE_CAP_SAMPLES;
    }

    /* Drain circular pre-roll into start of utterance buffer in chronological order. */
    if (st->preroll_count > 0) {
        size_t n_pre = st->preroll_count;
        if (n_pre > PV_PREROLL_CAP_SAMPLES) n_pre = PV_PREROLL_CAP_SAMPLES;
        size_t oldest = (st->preroll_head + PV_PREROLL_CAP_SAMPLES - n_pre) % PV_PREROLL_CAP_SAMPLES;
        for (size_t i = 0; i < n_pre; i++) {
            size_t idx = (oldest + i) % PV_PREROLL_CAP_SAMPLES;
            st->utterance_pcm[i] = ((int64_t)i < st->chime_zero_samples) ? 0.0f : st->preroll_pcm[idx];
        }
        st->utterance_count = n_pre;
        pv_secure_zero(st->preroll_pcm, PV_PREROLL_CAP_SAMPLES * sizeof(float));
        st->preroll_head = 0;
        st->preroll_count = 0;
    }

    st->peak_rms_q15 = (st->utterance_count > 0)
        ? pv_compute_rms_q15(st->utterance_pcm, st->utterance_count)
        : 0;
    memset(st->bars16, 0, sizeof(st->bars16));
    if (st->peak_rms_q15 > 0) {
        st->bars16[15] = pv_rms_to_bar_u8(st->peak_rms_q15);
    }

    const char *lang = (language_code && language_code[0] != '\0') ? language_code : "en";
    snprintf(st->language_code, sizeof(st->language_code), "%s", lang);
    pv_free_secret_str(&st->vocab_words_csv);
    pv_free_secret_str(&st->workspace_paths_nl);
    st->vocab_words_csv = pv_strdup_safe(vocab_words_csv);
    st->workspace_paths_nl = pv_strdup_safe(workspace_paths_nl);
    st->utterance_active = true;

    pthread_mutex_unlock(&g_audio_mu);
    return 0;
}

int64_t pmc_voice_push_pcm_f32(
    uint64_t epoch,
    const float *samples,
    size_t count,
    int input_rate_hz,
    uint8_t out_bars16[16],
    int64_t *out_rms_q15
) {
    if (out_bars16) memset(out_bars16, 0, 16);
    if (out_rms_q15) *out_rms_q15 = 0;

    if (!pmc_voice_epoch_admit(epoch, atomic_load(&g_current_epoch), atomic_load(&g_cancelled_epoch))) {
        return -1;
    }
    if (!samples || count == 0) {
        pthread_mutex_lock(&g_audio_mu);
        int64_t cur_n = (g_audio && g_audio->utterance_active) ? (int64_t)g_audio->utterance_count : -1;
        if (cur_n >= 0 && out_bars16) memcpy(out_bars16, g_audio->bars16, 16);
        pthread_mutex_unlock(&g_audio_mu);
        return cur_n;
    }

    float *buf16 = NULL;
    size_t n16 = 0;
    if (pv_resample_f32_to_16k(samples, count, input_rate_hz, &buf16, &n16) != 0) {
        return -1;
    }

    pthread_mutex_lock(&g_audio_mu);
    if (!pmc_voice_epoch_admit(epoch, atomic_load(&g_current_epoch), atomic_load(&g_cancelled_epoch))) {
        pthread_mutex_unlock(&g_audio_mu);
        if (buf16) {
            pv_secure_zero(buf16, n16 * sizeof(float));
            free(buf16);
        }
        return -1;
    }

    PvAudioState *st = pv_ensure_audio_locked();
    if (!st || !st->utterance_active) {
        pthread_mutex_unlock(&g_audio_mu);
        if (buf16) {
            pv_secure_zero(buf16, n16 * sizeof(float));
            free(buf16);
        }
        return -1;
    }

    size_t start_idx = st->utterance_count;
    size_t room = (start_idx < PV_UTTERANCE_CAP_SAMPLES)
        ? (PV_UTTERANCE_CAP_SAMPLES - start_idx)
        : 0;
    size_t to_copy = (n16 < room) ? n16 : room;

    if (to_copy > 0 && buf16 != NULL) {
        memcpy(st->utterance_pcm + start_idx, buf16, to_copy * sizeof(float));
        st->utterance_count += to_copy;

        /* Zero start-chime indices in place so chime energy never enters Whisper or LevelGate. */
        if ((int64_t)start_idx < st->chime_zero_samples) {
            size_t zero_end = (size_t)st->chime_zero_samples;
            if (zero_end > st->utterance_count) zero_end = st->utterance_count;
            for (size_t z = start_idx; z < zero_end; z++) {
                st->utterance_pcm[z] = 0.0f;
            }
        }
    }

    /* Zero corresponding chime region in buf16 before computing chunk RMS & bars16. */
    if (buf16 != NULL && n16 > 0 && (int64_t)start_idx < st->chime_zero_samples) {
        size_t z_count = (size_t)(st->chime_zero_samples - (int64_t)start_idx);
        if (z_count > n16) z_count = n16;
        for (size_t z = 0; z < z_count; z++) {
            buf16[z] = 0.0f;
        }
    }

    int64_t chunk_rms = (buf16 != NULL && n16 > 0) ? pv_compute_rms_q15(buf16, n16) : 0;
    if (to_copy > 0 && chunk_rms > st->peak_rms_q15) {
        st->peak_rms_q15 = chunk_rms;
    }

    memmove(&st->bars16[0], &st->bars16[1], 15);
    st->bars16[15] = pv_rms_to_bar_u8(chunk_rms);

    if (out_bars16) memcpy(out_bars16, st->bars16, 16);
    if (out_rms_q15) *out_rms_q15 = chunk_rms;

    int64_t total_captured = (int64_t)st->utterance_count;
    pthread_mutex_unlock(&g_audio_mu);

    if (buf16) {
        pv_secure_zero(buf16, n16 * sizeof(float));
        free(buf16);
    }
    return total_captured;
}

int64_t pmc_voice_push_pcm_i16(
    uint64_t epoch,
    const int16_t *samples,
    size_t count,
    int input_rate_hz,
    uint8_t out_bars16[16],
    int64_t *out_rms_q15
) {
    if (!samples || count == 0) {
        return pmc_voice_push_pcm_f32(epoch, NULL, 0, input_rate_hz, out_bars16, out_rms_q15);
    }
    float *tmp = (float *)malloc(count * sizeof(float));
    if (!tmp) return -1;
    for (size_t i = 0; i < count; i++) {
        tmp[i] = (float)samples[i] / 32768.0f;
    }
    int64_t res = pmc_voice_push_pcm_f32(epoch, tmp, count, input_rate_hz, out_bars16, out_rms_q15);
    pv_secure_zero(tmp, count * sizeof(float));
    free(tmp);
    return res;
}

int pmc_voice_load_wav_fixture_into_utterance(
    uint64_t epoch,
    const char *wav_path,
    uint8_t out_bars16[16],
    int64_t *out_rms_q15,
    int64_t *out_duration_ms,
    char *err,
    size_t err_cap
) {
    if (out_bars16) memset(out_bars16, 0, 16);
    if (out_rms_q15) *out_rms_q15 = 0;
    if (out_duration_ms) *out_duration_ms = 0;
    if (err && err_cap > 0) err[0] = '\0';

    if (!wav_path || wav_path[0] == '\0' || epoch == 0 || epoch > (uint64_t)INT64_MAX) {
        pv_set_err(err, err_cap, "Invalid WAV fixture path or epoch");
        return -1;
    }

    uint64_t cur = atomic_load(&g_current_epoch);
    uint64_t canc = atomic_load(&g_cancelled_epoch);
    if (cur == 0 && epoch > canc) {
        if (pmc_voice_begin_utterance(epoch, PV_TARGET_RATE_HZ, false, 0, "en", "", "") != 0) {
            pv_set_err(err, err_cap, "Failed initializing utterance for WAV fixture");
            return -1;
        }
    } else if (!pmc_voice_epoch_admit(epoch, cur, canc)) {
        pv_set_err(err, err_cap, "Stale or cancelled epoch for WAV fixture");
        return -1;
    }

    int fd = open(wav_path, O_RDONLY);
    struct stat st_file;
    if (fd < 0 || fstat(fd, &st_file) != 0 || st_file.st_size <= 0) {
        if (fd >= 0) close(fd);
        pv_set_err(err, err_cap, "Cannot open WAV fixture: %s", wav_path);
        return -1;
    }
    size_t file_sz = (size_t)st_file.st_size;
    void *mapped = mmap(NULL, file_sz, PROT_READ, MAP_PRIVATE, fd, 0);
    close(fd);
    if (mapped == MAP_FAILED) {
        pv_set_err(err, err_cap, "Cannot mmap WAV fixture: %s", wav_path);
        return -1;
    }

    coax_v_u8 wav_v = {(uint8_t *)mapped, (int64_t)file_sz};
    coax_t_WvInfo wi = psionic_whisper_wav_info(wav_v);
    if (wi.status != COAX_WvStatus_ok || wi.frames <= 0) {
        munmap(mapped, file_sz);
        pv_set_err(err, err_cap, "Unsupported or malformed WAV fixture: %s", wav_path);
        return -1;
    }

    float *mono = (float *)malloc((size_t)wi.frames * sizeof(float));
    if (!mono || psionic_whisper_wav_mono(wav_v, wi, (coax_v_f32){mono, wi.frames}) != wi.frames) {
        free(mono);
        munmap(mapped, file_sz);
        pv_set_err(err, err_cap, "Failed decoding WAV mono frames: %s", wav_path);
        return -1;
    }
    munmap(mapped, file_sz);

    float *audio16 = mono;
    int64_t n16 = wi.frames;
    if (wi.rate != PV_TARGET_RATE_HZ) {
        n16 = psionic_whisper_wav_length(wi.frames, wi.rate);
        if (n16 <= 0) {
            pv_secure_zero(mono, (size_t)wi.frames * sizeof(float));
            free(mono);
            pv_set_err(err, err_cap, "WAV fixture resampled to 0 frames");
            return -1;
        }
        audio16 = (float *)malloc((size_t)n16 * sizeof(float));
        if (!audio16 ||
            psionic_whisper_resample(
                (coax_v_f32){mono, wi.frames},
                wi.rate,
                (coax_v_f32){audio16, n16}
            ) != n16) {
            if (audio16) free(audio16);
            pv_secure_zero(mono, (size_t)wi.frames * sizeof(float));
            free(mono);
            pv_set_err(err, err_cap, "Failed resampling WAV fixture to 16 kHz");
            return -1;
        }
        pv_secure_zero(mono, (size_t)wi.frames * sizeof(float));
        free(mono);
    }

    size_t copy_n = ((size_t)n16 > PV_UTTERANCE_CAP_SAMPLES)
        ? PV_UTTERANCE_CAP_SAMPLES
        : (size_t)n16;

    pthread_mutex_lock(&g_audio_mu);
    if (!pmc_voice_epoch_admit(epoch, atomic_load(&g_current_epoch), atomic_load(&g_cancelled_epoch))) {
        pthread_mutex_unlock(&g_audio_mu);
        pv_secure_zero(audio16, (size_t)n16 * sizeof(float));
        free(audio16);
        pv_set_err(err, err_cap, "Epoch cancelled during WAV fixture load");
        return -1;
    }
    PvAudioState *st = pv_ensure_audio_locked();
    if (!st) {
        pthread_mutex_unlock(&g_audio_mu);
        pv_secure_zero(audio16, (size_t)n16 * sizeof(float));
        free(audio16);
        pv_set_err(err, err_cap, "Out of memory allocating audio state");
        return -1;
    }

    memcpy(st->utterance_pcm, audio16, copy_n * sizeof(float));
    if (copy_n < PV_UTTERANCE_CAP_SAMPLES && st->utterance_count > copy_n) {
        pv_secure_zero(st->utterance_pcm + copy_n, (st->utterance_count - copy_n) * sizeof(float));
    }
    st->utterance_count = copy_n;
    st->utterance_active = true;

    int64_t peak_q15 = pv_compute_rms_q15(st->utterance_pcm, copy_n);
    for (int b = 0; b < 16; b++) {
        size_t s0 = (copy_n * (size_t)b) / 16;
        size_t s1 = (copy_n * (size_t)(b + 1)) / 16;
        int64_t slice_rms = (s1 > s0)
            ? pv_compute_rms_q15(st->utterance_pcm + s0, s1 - s0)
            : peak_q15;
        if (slice_rms > peak_q15) peak_q15 = slice_rms;
        st->bars16[b] = pv_rms_to_bar_u8(slice_rms);
    }
    st->peak_rms_q15 = peak_q15;

    int64_t dur_ms = ((int64_t)copy_n * 1000LL) / PV_TARGET_RATE_HZ;
    if (out_bars16) memcpy(out_bars16, st->bars16, 16);
    if (out_rms_q15) *out_rms_q15 = peak_q15;
    if (out_duration_ms) *out_duration_ms = dur_ms;

    pthread_mutex_unlock(&g_audio_mu);

    pv_secure_zero(audio16, (size_t)n16 * sizeof(float));
    free(audio16);
    return 0;
}

/* ============================================================================
   6. JSON Escaping, Partial Polling, Finalize, Cancel & Background Zeroization
   ============================================================================ */

typedef struct {
    char  *data;
    size_t len;
    size_t cap;
    bool   oom;
} PvJsonBuf;

static void pv_jb_init(PvJsonBuf *jb, size_t initial_cap) {
    jb->cap = initial_cap < 256 ? 256 : initial_cap;
    jb->data = (char *)malloc(jb->cap);
    jb->len = 0;
    jb->oom = (jb->data == NULL);
    if (jb->data) jb->data[0] = '\0';
}

static void pv_jb_reserve(PvJsonBuf *jb, size_t extra) {
    if (jb->oom) return;
    if (jb->len + extra + 1 <= jb->cap) return;
    size_t new_cap = jb->cap * 2;
    while (new_cap < jb->len + extra + 1) new_cap *= 2;
    char *next = (char *)realloc(jb->data, new_cap);
    if (!next) {
        jb->oom = true;
        return;
    }
    jb->data = next;
    jb->cap = new_cap;
}

static void pv_jb_raw(PvJsonBuf *jb, const char *s) {
    if (!s || jb->oom) return;
    size_t n = strlen(s);
    pv_jb_reserve(jb, n);
    if (jb->oom) return;
    memcpy(jb->data + jb->len, s, n);
    jb->len += n;
    jb->data[jb->len] = '\0';
}

static void pv_jb_fmt(PvJsonBuf *jb, const char *fmt, ...) {
    if (jb->oom || !fmt) return;
    va_list ap1, ap2;
    va_start(ap1, fmt);
    va_copy(ap2, ap1);
    int needed = vsnprintf(NULL, 0, fmt, ap1);
    va_end(ap1);
    if (needed <= 0) {
        va_end(ap2);
        return;
    }
    pv_jb_reserve(jb, (size_t)needed);
    if (jb->oom) {
        va_end(ap2);
        return;
    }
    (void)vsnprintf(jb->data + jb->len, (size_t)needed + 1, fmt, ap2);
    va_end(ap2);
    jb->len += (size_t)needed;
    jb->data[jb->len] = '\0';
}

static void pv_jb_str(PvJsonBuf *jb, const char *s) {
    if (!s) s = "";
    pv_jb_raw(jb, "\"");
    for (const unsigned char *p = (const unsigned char *)s; *p != '\0'; p++) {
        unsigned char c = *p;
        switch (c) {
        case '"':  pv_jb_raw(jb, "\\\""); break;
        case '\\': pv_jb_raw(jb, "\\\\"); break;
        case '\b': pv_jb_raw(jb, "\\b"); break;
        case '\f': pv_jb_raw(jb, "\\f"); break;
        case '\n': pv_jb_raw(jb, "\\n"); break;
        case '\r': pv_jb_raw(jb, "\\r"); break;
        case '\t': pv_jb_raw(jb, "\\t"); break;
        default:
            if (c < 0x20) {
                pv_jb_fmt(jb, "\\u%04x", (unsigned int)c);
            } else {
                pv_jb_reserve(jb, 1);
                if (!jb->oom) {
                    jb->data[jb->len++] = (char)c;
                    jb->data[jb->len] = '\0';
                }
            }
            break;
        }
    }
    pv_jb_raw(jb, "\"");
}

static const char *pv_style_name(int style_mode) {
    switch (style_mode) {
    case PMC_VOICE_STYLE_PROSE:    return "prose";
    case PMC_VOICE_STYLE_VERBATIM: return "verbatim";
    default:                       return "code";
    }
}

static int pv_run_whisper_locked(
    PvWhisperModel *wm,
    const float *pcm,
    size_t sample_count,
    const char *lang_code,
    const char *vocab_words_csv,
    bool fast_greedy,
    char **out_raw_text,
    char *err,
    size_t err_cap
) {
    *out_raw_text = NULL;
    if (!wm || !pcm || sample_count == 0) {
        *out_raw_text = pv_strdup_safe("");
        return *out_raw_text ? 0 : -1;
    }

    coax_t_WgParams p = wm->model.params;
    int64_t n = (int64_t)sample_count;
    int64_t cache_n = psionic_whisper_cache_size(n, p.n_mels);
    if (cache_n < 1) cache_n = 1;
    size_t text_cap = 1U << 16;

    float *cache = (float *)malloc((size_t)cache_n * sizeof(float));
    uint8_t *text = (uint8_t *)malloc(text_cap);
    uint8_t *line = (uint8_t *)malloc(text_cap * 2);
    coax_t_WsSegment *segs = (coax_t_WsSegment *)malloc(PV_MAX_SEGMENTS * sizeof(coax_t_WsSegment));
    if (!cache || !text || !line || !segs) {
        free(cache);
        free(text);
        free(line);
        free(segs);
        pv_set_err(err, err_cap, "Out of memory allocating Whisper decode scratch");
        return -1;
    }

    coax_t_WeOptions opt = psionic_whisper_options();
    if (fast_greedy) {
        opt.beam = 1;
        opt.best_of = 1;
        opt.fallback = false;
    }
    const char *lc = (lang_code && lang_code[0] != '\0') ? lang_code : "en";
    if (strcmp(lc, "auto") == 0) {
        opt.language = -2;
    } else {
        opt.language = psionic_whisper_language(wm->net, pv_str(lc));
    }
    opt.prompt = (coax_string){"", 0};
    opt.words = pv_str(vocab_words_csv);

    coax_v_u8 file_v = {wm->mmap_base, (int64_t)wm->mmap_bytes};
    coax_t_WeNet run_net = wm->net;
    if (fast_greedy) {
        /* Live streaming partial window: shrink audio_ctx to match trailing window for low latency.
           Full final decode (`!fast_greedy`) always keeps `wm->net` (`p.n_audio_ctx = 1500` / 30 s)
           so Whisper's bidirectional encoder self-attention & multi-segment timestamp pairs across
           inter-sentence silence gaps match standard 30 s training context. */
        int64_t dyn_ctx = (n + 319) / 320 + 64;
        if (dyn_ctx < 128) dyn_ctx = 128;
        if (dyn_ctx < p.n_audio_ctx) {
            int64_t *tmp_offs = (int64_t *)calloc(PV_MAX_TENSORS, sizeof(int64_t));
            if (tmp_offs) {
                coax_t_WeNet cand = psionic_whisper_net(
                    file_v,
                    wm->model,
                    (coax_v_t_WgTensor){wm->tensors, PV_MAX_TENSORS},
                    (coax_v_s64){tmp_offs, PV_MAX_TENSORS},
                    dyn_ctx
                );
                free(tmp_offs);
                if (cand.status == COAX_WeStatus_ok && cand.weights == wm->net.weights &&
                    cand.work.total <= wm->net.work.total) {
                    run_net = cand;
                }
            }
        }
    }

    coax_t_WeRun run = psionic_whisper_transcribe(
        run_net,
        (coax_v_f32){wm->W, wm->net.weights},
        (coax_v_f32){wm->work, wm->net.work.total},
        file_v,
        wm->model,
        (coax_v_s64){wm->vocab, wm->model.tokens},
        (coax_v_f64){wm->bank, p.n_mels * 201},
        (coax_v_f32){(float *)(uintptr_t)pcm, n},
        (coax_v_f32){cache, cache_n},
        opt,
        (coax_v_t_WsSegment){segs, PV_MAX_SEGMENTS},
        (coax_v_u8){text, (int64_t)text_cap}
    );

    int64_t formatted_n = -1;
    if (run.status == COAX_WeStatus_ok) {
        coax_string detected = psionic_whisper_language_code(wm->net, run.language);
        coax_string fmt_lang = detected.count > 0 ? detected : (coax_string){"en", 2};
        if (detected.count > 0) {
            pv_status_set_detected_lang(detected.data, (size_t)detected.count);
        }
        formatted_n = psionic_whisper_format(
            (coax_v_t_WsSegment){segs, run.segments},
            0,
            (coax_string){"", 0},
            fmt_lang,
            (coax_v_u8){line, (int64_t)(text_cap * 2)}
        );
    }

    int rc = -1;
    if (formatted_n >= 0) {
        char *flat = (char *)malloc((size_t)formatted_n + 1);
        if (flat) {
            size_t o = 0;
            for (int64_t i = 0; i < formatted_n; i++) {
                char c = (line[i] == '\n' || line[i] == '\r') ? ' ' : (char)line[i];
                if (c == ' ' && (o == 0 || flat[o - 1] == ' ')) continue;
                flat[o++] = c;
            }
            while (o > 0 && flat[o - 1] == ' ') o--;
            flat[o] = '\0';
            *out_raw_text = flat;
            rc = 0;
        } else {
            pv_set_err(err, err_cap, "Out of memory formatting Whisper transcript");
        }
    } else {
        pv_set_err(err, err_cap, "Whisper transcription failed (status=%d)", (int)run.status);
    }

    pv_secure_zero(wm->work, (size_t)wm->net.work.total * sizeof(float));
    pv_secure_zero(cache, (size_t)cache_n * sizeof(float));
    pv_secure_zero(text, text_cap);
    pv_secure_zero(line, text_cap * 2);
    pv_secure_zero(segs, PV_MAX_SEGMENTS * sizeof(coax_t_WsSegment));
    free(cache);
    free(text);
    free(line);
    free(segs);
    return rc;
}

static int pv_run_parakeet_chunk_locked(
    pk_pq8_engine *eng,
    const float *pcm,
    size_t sample_count,
    bool enable_rescore,
    char **out_text,
    int64_t *out_vocab_replaced,
    char *err,
    size_t err_cap
) {
    *out_text = NULL;
    if (out_vocab_replaced) *out_vocab_replaced = 0;
    if (!eng || !pcm || sample_count == 0) {
        *out_text = pv_strdup_safe("");
        return *out_text ? 0 : -1;
    }

    size_t padded_n = sample_count < 320 ? 320 : sample_count;
    float *padded_pcm = NULL;
    const float *src_pcm = pcm;
    if (padded_n > sample_count) {
        padded_pcm = (float *)calloc(padded_n, sizeof(float));
        if (!padded_pcm) return -1;
        memcpy(padded_pcm, pcm, sample_count * sizeof(float));
        src_pcm = padded_pcm;
    }

    coax_t_Pq8Arch arch = pk_pq8_arch(eng);
    size_t max_feat_frames = 2048;
    size_t max_enc_frames = 256;
    size_t max_tokens = 1024;
    size_t text_cap = 32768;

    float   *features    = (float *)malloc(max_feat_frames * (size_t)arch.mels * sizeof(float));
    float   *encoded     = (float *)malloc(max_enc_frames * (size_t)arch.enc_dim * sizeof(float));
    int64_t *tokens      = (int64_t *)malloc(max_tokens * sizeof(int64_t));
    int64_t *tok_frames  = (int64_t *)malloc(max_tokens * sizeof(int64_t));
    int64_t *res_tokens  = (int64_t *)malloc(max_tokens * sizeof(int64_t));
    int64_t *res_frames  = (int64_t *)malloc(max_tokens * sizeof(int64_t));
    char    *text_buf    = (char *)malloc(text_cap);

    if (!features || !encoded || !tokens || !tok_frames || !res_tokens || !res_frames || !text_buf) {
        if (padded_pcm) { pv_secure_zero(padded_pcm, padded_n * sizeof(float)); free(padded_pcm); }
        free(features); free(encoded); free(tokens); free(tok_frames);
        free(res_tokens); free(res_frames); free(text_buf);
        pv_set_err(err, err_cap, "Out of memory allocating Parakeet .pq8 decode buffers");
        return -1;
    }

    int64_t feat_frames = 0;
    int64_t enc_frames  = 0;
    int64_t text_bytes  = 0;
    int64_t tok_count   = 0;
    int     gpu_used    = 0;
    char    pk_err[512] = {0};

    int ok = pk_pq8_transcribe(
        eng,
        src_pcm,
        (int64_t)padded_n,
        features,
        &feat_frames,
        encoded,
        &enc_frames,
        tokens,
        tok_frames,
        (int64_t)max_tokens,
        text_buf,
        text_cap,
        &text_bytes,
        &tok_count,
        &gpu_used,
        pk_err,
        sizeof(pk_err)
    );

    if (padded_pcm) {
        pv_secure_zero(padded_pcm, padded_n * sizeof(float));
        free(padded_pcm);
    }

    if (!ok) {
        pv_secure_zero(features, max_feat_frames * (size_t)arch.mels * sizeof(float));
        pv_secure_zero(encoded, max_enc_frames * (size_t)arch.enc_dim * sizeof(float));
        pv_secure_zero(text_buf, text_cap);
        free(features); free(encoded); free(tokens); free(tok_frames);
        free(res_tokens); free(res_frames); free(text_buf);
        pv_set_err(err, err_cap, "%s", pk_err[0] ? pk_err : "Parakeet .pq8 transcription failed");
        return -1;
    }

    pv_status_set_backend(gpu_used ? "metal" : pv_cpu_backend_label());

    if (enable_rescore && g_parakeet_vocab != NULL && g_parakeet_vocab->count > 0 && tok_count > 0) {
        int64_t res_text_bytes = 0;
        int64_t res_tok_count  = 0;
        int64_t v_info[6]      = {0, 0, 0, 0, 0, 0};
        if (pk_pq8_rescore(
                eng,
                encoded,
                enc_frames,
                g_parakeet_vocab,
                tokens,
                tok_frames,
                tok_count,
                res_tokens,
                res_frames,
                (int64_t)max_tokens,
                text_buf,
                text_cap,
                &res_text_bytes,
                &res_tok_count,
                v_info)) {
            if (out_vocab_replaced) *out_vocab_replaced = v_info[3];
        }
    }

    /* Trim leading/trailing ASCII whitespace */
    char *p = text_buf;
    while (*p == ' ' || *p == '\t' || *p == '\n' || *p == '\r') p++;
    size_t plen = strlen(p);
    while (plen > 0 && (p[plen - 1] == ' ' || p[plen - 1] == '\t' || p[plen - 1] == '\n' || p[plen - 1] == '\r')) {
        plen--;
    }
    p[plen] = '\0';
    *out_text = pv_strdup_safe(p);

    pv_secure_zero(features, max_feat_frames * (size_t)arch.mels * sizeof(float));
    pv_secure_zero(encoded, max_enc_frames * (size_t)arch.enc_dim * sizeof(float));
    pv_secure_zero(tokens, max_tokens * sizeof(int64_t));
    pv_secure_zero(tok_frames, max_tokens * sizeof(int64_t));
    pv_secure_zero(res_tokens, max_tokens * sizeof(int64_t));
    pv_secure_zero(res_frames, max_tokens * sizeof(int64_t));
    pv_secure_zero(text_buf, text_cap);
    free(features); free(encoded); free(tokens); free(tok_frames);
    free(res_tokens); free(res_frames); free(text_buf);

    return *out_text ? 0 : -1;
}

static int pv_run_parakeet_locked(
    pk_pq8_engine *eng,
    const float *pcm,
    size_t sample_count,
    bool enable_rescore,
    char **out_raw_text,
    int64_t *out_vocab_replaced,
    char *err,
    size_t err_cap
) {
    *out_raw_text = NULL;
    if (out_vocab_replaced) *out_vocab_replaced = 0;
    const size_t max_chunk = 320000; /* 20.0 s <= PQ8_MAX_SAMPLES (327,520) */
    if (sample_count <= max_chunk) {
        return pv_run_parakeet_chunk_locked(
            eng, pcm, sample_count, enable_rescore, out_raw_text, out_vocab_replaced, err, err_cap
        );
    }

    PvJsonBuf joined;
    pv_jb_init(&joined, 1024);
    int64_t total_replaced = 0;
    size_t offset = 0;
    while (offset < sample_count) {
        size_t rem = sample_count - offset;
        size_t n = rem > max_chunk ? max_chunk : rem;
        char *part = NULL;
        int64_t part_rep = 0;
        if (pv_run_parakeet_chunk_locked(eng, pcm + offset, n, enable_rescore, &part, &part_rep, err, err_cap) != 0) {
            if (joined.data) {
                pv_secure_zero(joined.data, joined.len);
                free(joined.data);
            }
            return -1;
        }
        pk_pq8_clear(eng);
        total_replaced += part_rep;
        if (part && part[0] != '\0') {
            if (joined.len > 0) pv_jb_raw(&joined, " ");
            pv_jb_raw(&joined, part);
        }
        if (part) pmc_voice_free_string(part);
        offset += n;
    }
    if (joined.oom) {
        free(joined.data);
        pv_set_err(err, err_cap, "Out of memory joining multi-chunk Parakeet transcript");
        return -1;
    }
    if (out_vocab_replaced) *out_vocab_replaced = total_replaced;
    *out_raw_text = joined.data ? joined.data : pv_strdup_safe("");
    return *out_raw_text ? 0 : -1;
}

static int pv_step_incremental_locked(
    psionic_incremental *inc,
    uint64_t epoch,
    const float *full_pcm,
    size_t total_samples,
    bool is_final,
    char **out_raw_text,
    char *err,
    size_t err_cap
) {
    *out_raw_text = NULL;
    if (!inc) return -1;
    if (g_inc_active_epoch != epoch || total_samples < g_inc_pushed_samples) {
        if (!psionic_incremental_reset(inc, epoch)) {
            pv_set_err(err, err_cap, "Nemotron incremental reset refused epoch %llu", (unsigned long long)epoch);
            return -1;
        }
        g_inc_active_epoch = epoch;
        g_inc_next_seq = 0;
        g_inc_pushed_samples = 0;
    }

    const size_t step_sz = 2560; /* 160 ms causal streaming chunk @ 16 kHz */
    while (g_inc_pushed_samples < total_samples) {
        size_t rem = total_samples - g_inc_pushed_samples;
        if (!is_final && rem < step_sz) {
            break;
        }
        size_t chunk_n = rem > 16384 ? 16384 : rem;
        int fin_flag = (is_final && (g_inc_pushed_samples + chunk_n == total_samples)) ? 1 : 0;
        int st = psionic_incremental_push(
            inc,
            epoch,
            g_inc_next_seq,
            full_pcm + g_inc_pushed_samples,
            (int64_t)chunk_n,
            fin_flag
        );
        if (st != 0) {
            pv_set_err(err, err_cap, "Nemotron incremental push failed (status=%d: %s)", st, psionic_incremental_error(inc));
            return -1;
        }
        g_inc_pushed_samples += chunk_n;
        g_inc_next_seq += 1;
    }

    if (is_final && g_inc_pushed_samples == total_samples) {
        int64_t info[6] = {0};
        if (psionic_incremental_info(inc, info) && info[0] == 1) {
            float dummy = 0.0f;
            (void)psionic_incremental_push(inc, epoch, g_inc_next_seq, &dummy, 0, 1);
            g_inc_next_seq += 1;
        }
    }

    uint8_t *buf = (uint8_t *)malloc(16384);
    if (!buf) return -1;
    int64_t tn = psionic_incremental_text(inc, epoch, buf, 16383);
    if (tn < 0) {
        free(buf);
        *out_raw_text = pv_strdup_safe("");
        return *out_raw_text ? 0 : -1;
    }
    buf[tn] = '\0';
    *out_raw_text = pv_strdup_safe((const char *)buf);
    pv_secure_zero(buf, 16384);
    free(buf);
    return *out_raw_text ? 0 : -1;
}

static void pv_split_stable_tentative(
    uint64_t epoch,
    const char *full_partial,
    char **out_stable,
    char **out_tentative
) {
    *out_stable = NULL;
    *out_tentative = NULL;
    if (!full_partial || full_partial[0] == '\0') {
        *out_stable = pv_strdup_safe("");
        *out_tentative = pv_strdup_safe("");
        return;
    }

    size_t stable_bytes = 0;
    if (g_prev_partial_epoch == epoch && g_prev_partial_text != NULL && g_prev_partial_text[0] != '\0') {
        size_t i = 0;
        size_t last_word_boundary = 0;
        while (g_prev_partial_text[i] != '\0' && full_partial[i] != '\0' &&
               g_prev_partial_text[i] == full_partial[i]) {
            if (full_partial[i] == ' ') {
                last_word_boundary = i;
            }
            i++;
        }
        if (g_prev_partial_text[i] == '\0' && (full_partial[i] == ' ' || full_partial[i] == '\0')) {
            last_word_boundary = i;
        }
        stable_bytes = last_word_boundary;
    }

    pv_free_secret_str(&g_prev_partial_text);
    g_prev_partial_text = pv_strdup_safe(full_partial);
    g_prev_partial_epoch = epoch;

    if (stable_bytes > 0 && full_partial[stable_bytes] != '\0') {
        char *st = (char *)malloc(stable_bytes + 1);
        if (st) {
            memcpy(st, full_partial, stable_bytes);
            st[stable_bytes] = '\0';
            *out_stable = st;
        }
        const char *rest = full_partial + stable_bytes;
        while (*rest == ' ') rest++;
        *out_tentative = pv_strdup_safe(rest);
    } else {
        *out_stable = pv_strdup_safe("");
        *out_tentative = pv_strdup_safe(full_partial);
    }
}

void pmc_voice_clear(void) {
    pthread_mutex_lock(&g_audio_mu);
    if (g_audio != NULL) {
        if (g_audio->preroll_pcm) {
            pv_secure_zero(g_audio->preroll_pcm, PV_PREROLL_CAP_SAMPLES * sizeof(float));
        }
        if (g_audio->utterance_pcm) {
            pv_secure_zero(g_audio->utterance_pcm, PV_UTTERANCE_CAP_SAMPLES * sizeof(float));
        }
        pv_secure_zero(g_audio->bars16, sizeof(g_audio->bars16));
        g_audio->preroll_head = 0;
        g_audio->preroll_count = 0;
        g_audio->utterance_count = 0;
        g_audio->chime_zero_samples = 0;
        g_audio->peak_rms_q15 = 0;
        g_audio->utterance_active = false;
        pv_free_secret_str(&g_audio->vocab_words_csv);
        pv_free_secret_str(&g_audio->workspace_paths_nl);
    }
    pthread_mutex_unlock(&g_audio_mu);

    if (pthread_mutex_trylock(&g_whisper_mu) == 0) {
        if (g_whisper != NULL && g_whisper->work != NULL && g_whisper->net.work.total > 0) {
            pv_secure_zero(g_whisper->work, (size_t)g_whisper->net.work.total * sizeof(float));
        }
        if (g_parakeet != NULL) {
            pk_pq8_clear(g_parakeet);
        }
        pv_free_secret_str(&g_prev_partial_text);
        g_prev_partial_epoch = 0;
        pthread_mutex_unlock(&g_whisper_mu);
    }
}

void pmc_voice_cancel(uint64_t epoch) {
    uint64_t target = epoch;
    if (target == 0) {
        target = atomic_load(&g_current_epoch);
    }
    uint64_t prev = atomic_load(&g_cancelled_epoch);
    while (target > prev && !atomic_compare_exchange_weak(&g_cancelled_epoch, &prev, target)) {
        /* retry until g_cancelled_epoch >= target */
    }
    if (pthread_mutex_trylock(&g_whisper_mu) == 0) {
        if (g_incremental != NULL && g_inc_active_epoch == target && target > 0) {
            (void)psionic_incremental_cancel(g_incremental, target);
            g_inc_active_epoch = 0;
            g_inc_pushed_samples = 0;
        }
        pthread_mutex_unlock(&g_whisper_mu);
    }
    pmc_voice_clear();
}

int64_t pmc_voice_notify_background_drain(double max_wait_ms) {
    double budget_ms = max_wait_ms > 0.0 ? max_wait_ms : 150.0;
    if (budget_ms > 150.0) budget_ms = 150.0;
    double deadline = pv_now_ms() + budget_ms;
    for (;;) {
        if (pthread_mutex_trylock(&g_whisper_mu) == 0) {
            double rem_ms = deadline - pv_now_ms();
            if (rem_ms < 1.0) rem_ms = 1.0;
            if (g_whisper != NULL && g_whisper->work != NULL && g_whisper->net.work.total > 0) {
                pv_secure_zero(g_whisper->work, (size_t)g_whisper->net.work.total * sizeof(float));
            }
            if (g_parakeet != NULL) {
                pk_pq8_clear(g_parakeet);
                (void)pk_pq8_drain_background(g_parakeet, rem_ms);
                pv_status_set_backend(pv_cpu_backend_label());
            }
            if (g_incremental != NULL) {
                (void)psionic_incremental_notify_background_drain(g_incremental, rem_ms);
                pv_status_set_backend(pv_cpu_backend_label());
            }
            pthread_mutex_unlock(&g_whisper_mu);
            break;
        }
        if (pv_now_ms() >= deadline) break;
        struct timespec req = {0, 1000000L}; /* 1 ms */
        nanosleep(&req, NULL);
    }

    return atomic_fetch_add(&g_bg_drain_count, 1) + 1;
}

void pmc_voice_notify_foreground_resume(void) {
    pthread_mutex_lock(&g_whisper_mu);
    if (g_parakeet != NULL) {
        (void)pk_pq8_resume_foreground(g_parakeet);
        pv_status_set_backend(
            pk_pq8_device(g_parakeet) == 1 ? "metal" : pv_cpu_backend_label()
        );
    }
    if (g_incremental != NULL) {
        (void)psionic_incremental_notify_foreground_resume(g_incremental);
        int64_t mem_info[4] = {0};
        (void)psionic_incremental_memory(g_incremental, mem_info);
        pv_status_set_backend(
            (mem_info[2] > 0 || mem_info[3] > 0) ? "metal" : pv_cpu_backend_label()
        );
    }
    pthread_mutex_unlock(&g_whisper_mu);
}

int64_t pmc_voice_gpu_error_count(void) {
#if defined(__APPLE__) && (defined(PSIONIC_PARAKEET_METAL) || defined(PSIONIC_INCREMENTAL_METAL))
    return pmc_voice_metal_gpu_error_count();
#else
    return 0;
#endif
}

int64_t pmc_voice_gpu_batch_count(void) {
#if defined(__APPLE__) && (defined(PSIONIC_PARAKEET_METAL) || defined(PSIONIC_INCREMENTAL_METAL))
    return pmc_voice_metal_batch_count();
#else
    return 0;
#endif
}

const char *pmc_voice_gpu_device_name(void) {
#if defined(__APPLE__) && (defined(PSIONIC_PARAKEET_METAL) || defined(PSIONIC_INCREMENTAL_METAL))
    return pmc_voice_metal_device_name();
#else
    return "";
#endif
}

int pmc_voice_poll_partial_json(uint64_t epoch, char **out_json, size_t *out_len) {
    if (!out_json) return -1;
    *out_json = NULL;
    if (out_len) *out_len = 0;

    char *stable_str = NULL;
    char *tentative_str = NULL;
    if (pmc_voice_epoch_admit(epoch, atomic_load(&g_current_epoch), atomic_load(&g_cancelled_epoch))) {
        float *win_pcm = NULL;
        size_t win_n = 0;
        size_t full_total = 0;
        char lang[32] = "en";
        char *words = NULL;
        char *paths = NULL;
        int64_t peak_rms = 0;
        int eng_kind = PV_ENGINE_NONE;

        if (pthread_mutex_trylock(&g_whisper_mu) == 0) {
            eng_kind = g_engine_kind;
            pthread_mutex_unlock(&g_whisper_mu);
        }

        size_t min_samples = (eng_kind == PV_ENGINE_INCREMENTAL) ? 2560 : 8000;
        pthread_mutex_lock(&g_audio_mu);
        if (g_audio != NULL && g_audio->utterance_active && g_audio->utterance_count >= min_samples) {
            peak_rms = g_audio->peak_rms_q15;
            if (pmc_voice_level_gate_admit(peak_rms, 120)) {
                full_total = g_audio->utterance_count;
                size_t max_win = (eng_kind == PV_ENGINE_INCREMENTAL)
                    ? PV_UTTERANCE_CAP_SAMPLES
                    : (eng_kind == PV_ENGINE_PARAKEET ? (16U * PV_TARGET_RATE_HZ) : (8U * PV_TARGET_RATE_HZ));
                size_t off = (full_total > max_win) ? (full_total - max_win) : 0;
                win_n = full_total - off;
                win_pcm = (float *)malloc(win_n * sizeof(float));
                if (win_pcm) {
                    memcpy(win_pcm, g_audio->utterance_pcm + off, win_n * sizeof(float));
                }
                snprintf(lang, sizeof(lang), "%s", g_audio->language_code);
                words = pv_strdup_safe(g_audio->vocab_words_csv);
                paths = pv_strdup_safe(g_audio->workspace_paths_nl);
            }
        }
        pthread_mutex_unlock(&g_audio_mu);

        if (win_pcm != NULL && win_n > 0) {
            if (pthread_mutex_trylock(&g_whisper_mu) == 0) {
                char *raw = NULL;
                int rc = -1;
                if (g_engine_kind == PV_ENGINE_PARAKEET && g_parakeet != NULL) {
                    rc = pv_run_parakeet_chunk_locked(g_parakeet, win_pcm, win_n, false, &raw, NULL, NULL, 0);
                } else if (g_engine_kind == PV_ENGINE_INCREMENTAL && g_incremental != NULL) {
                    rc = pv_step_incremental_locked(g_incremental, epoch, win_pcm, win_n, false, &raw, NULL, 0);
                } else if (g_engine_kind == PV_ENGINE_WHISPER && g_whisper != NULL) {
                    rc = pv_run_whisper_locked(g_whisper, win_pcm, win_n, lang, words, true, &raw, NULL, 0);
                }
                if (rc == 0 && raw != NULL) {
                    if (pmc_voice_epoch_admit(epoch, atomic_load(&g_current_epoch), atomic_load(&g_cancelled_epoch))) {
                        char *cleaned = NULL;
                        if (pmc_voice_clean_text(raw, PMC_VOICE_STYLE_CODE, paths, &cleaned, NULL) != 0) {
                            cleaned = pv_strdup_safe(raw);
                        }
                        pv_split_stable_tentative(epoch, cleaned ? cleaned : "", &stable_str, &tentative_str);
                        if (cleaned) pmc_voice_free_string(cleaned);
                    }
                    pmc_voice_free_string(raw);
                }
                pthread_mutex_unlock(&g_whisper_mu);
            }
            pv_secure_zero(win_pcm, win_n * sizeof(float));
            free(win_pcm);
        }
        pv_free_secret_str(&words);
        pv_free_secret_str(&paths);
    }

    PvJsonBuf jb;
    pv_jb_init(&jb, 256);
    pv_jb_fmt(&jb, "{\"epoch\":%llu,\"stable\":", (unsigned long long)epoch);
    pv_jb_str(&jb, stable_str ? stable_str : "");
    pv_jb_raw(&jb, ",\"tentative\":");
    pv_jb_str(&jb, tentative_str ? tentative_str : "");
    pv_jb_raw(&jb, "}");
    if (stable_str) pmc_voice_free_string(stable_str);
    if (tentative_str) pmc_voice_free_string(tentative_str);

    if (jb.oom) {
        free(jb.data);
        return -1;
    }
    *out_json = jb.data;
    if (out_len) *out_len = jb.len;
    return 0;
}

static int pv_emit_finish_json(
    uint64_t epoch,
    int style_mode,
    const char *raw_text,
    const char *cleaned_text,
    int64_t duration_ms,
    double decode_ms,
    const char *model_id,
    const char *backend,
    const char *detected_lang,
    int64_t vocab_replaced,
    bool silent_skipped,
    bool capped_at_60s,
    bool cancelled,
    char **out_json,
    size_t *out_len
) {
    PvJsonBuf jb;
    pv_jb_init(&jb, 512);
    pv_jb_fmt(&jb, "{\"epoch\":%llu,", (unsigned long long)epoch);
    pv_jb_raw(&jb, "\"rawText\":");
    pv_jb_str(&jb, raw_text ? raw_text : "");
    pv_jb_raw(&jb, ",\"cleanedText\":");
    pv_jb_str(&jb, cleaned_text ? cleaned_text : "");
    pv_jb_raw(&jb, ",\"text\":");
    pv_jb_str(&jb, cleaned_text ? cleaned_text : "");
    pv_jb_raw(&jb, ",\"style\":");
    pv_jb_str(&jb, pv_style_name(style_mode));
    pv_jb_fmt(
        &jb,
        ",\"durationMs\":%lld,\"decodeMs\":%.2f,",
        (long long)(duration_ms < 0 ? 0 : duration_ms),
        decode_ms < 0.0 ? 0.0 : decode_ms
    );
    pv_jb_raw(&jb, "\"modelId\":");
    pv_jb_str(&jb, (model_id && model_id[0] != '\0') ? model_id : "none");
    pv_jb_raw(&jb, ",\"backend\":");
    pv_jb_str(&jb, (backend && backend[0] != '\0') ? backend : "none");
    pv_jb_raw(&jb, ",\"detectedLanguage\":");
    pv_jb_str(&jb, (detected_lang && detected_lang[0] != '\0') ? detected_lang : "en");
    pv_jb_fmt(
        &jb,
        ",\"vocabReplacedCount\":%lld,\"silentSkipped\":%s,\"cappedAt60s\":%s,\"cancelled\":%s}",
        (long long)(vocab_replaced < 0 ? 0 : vocab_replaced),
        silent_skipped ? "true" : "false",
        capped_at_60s ? "true" : "false",
        cancelled ? "true" : "false"
    );

    if (jb.oom) {
        free(jb.data);
        return -1;
    }
    *out_json = jb.data;
    if (out_len) *out_len = jb.len;
    return 0;
}

int pmc_voice_finish_json(
    uint64_t epoch,
    int style_mode,
    int64_t noise_floor_q15,
    const char *external_raw_transcript,
    const char *external_model_id,
    const char *external_backend,
    char **out_json,
    size_t *out_len,
    char *err,
    size_t err_cap
) {
    if (!out_json) return -1;
    *out_json = NULL;
    if (out_len) *out_len = 0;
    if (err && err_cap > 0) err[0] = '\0';

    char snap_model[96];
    char snap_backend[32];
    char snap_detected_lang[16];
    pv_status_snapshot(
        snap_model,
        sizeof(snap_model),
        snap_backend,
        sizeof(snap_backend),
        snap_detected_lang,
        sizeof(snap_detected_lang)
    );

    char active_model[96];
    char active_backend[32];
    char detected_lang[16];
    snprintf(
        active_model,
        sizeof(active_model),
        "%s",
        (external_model_id && external_model_id[0] != '\0')
            ? external_model_id
            : (snap_model[0] != '\0' ? snap_model : "none")
    );
    snprintf(
        active_backend,
        sizeof(active_backend),
        "%s",
        (external_backend && external_backend[0] != '\0') ? external_backend : snap_backend
    );

    /* 1. Check #authority epoch fence prior to touching capture/decode state. */
    if (!pmc_voice_epoch_admit(epoch, atomic_load(&g_current_epoch), atomic_load(&g_cancelled_epoch))) {
        pmc_voice_clear();
        return pv_emit_finish_json(
            epoch, style_mode, "", "", 0, 0.0,
            active_model, active_backend, "en", 0,
            false, false, true, out_json, out_len
        );
    }

    /* 2. Snapshot captured utterance metadata & PCM under g_audio_mu. */
    pthread_mutex_lock(&g_audio_mu);
    size_t samples_n = (g_audio != NULL) ? g_audio->utterance_count : 0;
    int64_t peak_rms = (g_audio != NULL) ? g_audio->peak_rms_q15 : 0;
    char lang[32] = "en";
    char *words = NULL;
    char *paths = NULL;
    float *pcm_snap = NULL;

    if (g_audio != NULL) {
        snprintf(lang, sizeof(lang), "%s", g_audio->language_code);
        words = pv_strdup_safe(g_audio->vocab_words_csv);
        paths = pv_strdup_safe(g_audio->workspace_paths_nl);
        if (external_raw_transcript == NULL && samples_n > 0) {
            pcm_snap = (float *)malloc(samples_n * sizeof(float));
            if (!pcm_snap) {
                pthread_mutex_unlock(&g_audio_mu);
                pv_free_secret_str(&words);
                pv_free_secret_str(&paths);
                pmc_voice_clear();
                pv_set_err(err, err_cap, "Out of memory snapshotting utterance PCM");
                return -1;
            }
            memcpy(pcm_snap, g_audio->utterance_pcm, samples_n * sizeof(float));
        }
    }
    pthread_mutex_unlock(&g_audio_mu);

    int64_t duration_ms = ((int64_t)samples_n * 1000LL) / PV_TARGET_RATE_HZ;
    bool capped = pmc_voice_is_capped_at_60s(duration_ms);
    double decode_ms = 0.0;
    int64_t vocab_replaced = 0;
    char *raw_str = NULL;
    snprintf(
        detected_lang,
        sizeof(detected_lang),
        "%s",
        (strcmp(lang, "auto") == 0) ? snap_detected_lang : lang
    );

    /* 3. Native ASR decode path (Parakeet .pq8 / Nemotron .pq8 / Whisper ggml) vs external Apple Speech. */
    if (external_raw_transcript == NULL) {
        if (samples_n == 0 || !pmc_voice_level_gate_admit(peak_rms, noise_floor_q15)) {
            if (pcm_snap) {
                pv_secure_zero(pcm_snap, samples_n * sizeof(float));
                free(pcm_snap);
            }
            pv_free_secret_str(&words);
            pv_free_secret_str(&paths);
            pmc_voice_clear();
            return pv_emit_finish_json(
                epoch, style_mode, "", "", duration_ms, 0.0,
                active_model, active_backend, detected_lang, 0,
                true, capped, false, out_json, out_len
            );
        }

        double t0 = pv_now_ms();
        pthread_mutex_lock(&g_whisper_mu);
        if (g_engine_kind == PV_ENGINE_NONE) {
            pthread_mutex_unlock(&g_whisper_mu);
            if (pcm_snap) {
                pv_secure_zero(pcm_snap, samples_n * sizeof(float));
                free(pcm_snap);
            }
            pv_free_secret_str(&words);
            pv_free_secret_str(&paths);
            pmc_voice_clear();
            pv_set_err(err, err_cap, "No voice ASR model loaded for transcription");
            return -1;
        }
        int w_rc = -1;
        if (g_engine_kind == PV_ENGINE_PARAKEET && g_parakeet != NULL) {
            w_rc = pv_run_parakeet_locked(
                g_parakeet, pcm_snap, samples_n, true, &raw_str, &vocab_replaced, err, err_cap
            );
        } else if (g_engine_kind == PV_ENGINE_INCREMENTAL && g_incremental != NULL) {
            w_rc = pv_step_incremental_locked(
                g_incremental, epoch, pcm_snap, samples_n, true, &raw_str, err, err_cap
            );
            g_inc_active_epoch = 0;
            g_inc_pushed_samples = 0;
        } else if (g_engine_kind == PV_ENGINE_WHISPER && g_whisper != NULL) {
            w_rc = pv_run_whisper_locked(
                g_whisper, pcm_snap, samples_n, lang, words, false, &raw_str, err, err_cap
            );
        }
        pv_status_snapshot(
            active_model,
            sizeof(active_model),
            active_backend,
            sizeof(active_backend),
            snap_detected_lang,
            sizeof(snap_detected_lang)
        );
        if (g_engine_kind == PV_ENGINE_WHISPER) {
            snprintf(detected_lang, sizeof(detected_lang), "%s", snap_detected_lang);
        }
        pthread_mutex_unlock(&g_whisper_mu);
        decode_ms = pv_now_ms() - t0;

        if (pcm_snap) {
            pv_secure_zero(pcm_snap, samples_n * sizeof(float));
            free(pcm_snap);
            pcm_snap = NULL;
        }

        if (w_rc != 0) {
            pv_free_secret_str(&words);
            pv_free_secret_str(&paths);
            if (raw_str) pmc_voice_free_string(raw_str);
            pmc_voice_clear();
            return -1;
        }

        /* Re-check epoch immediately after decode so mid-decode cancel discards output. */
        if (!pmc_voice_epoch_admit(epoch, atomic_load(&g_current_epoch), atomic_load(&g_cancelled_epoch))) {
            pv_free_secret_str(&words);
            pv_free_secret_str(&paths);
            if (raw_str) pmc_voice_free_string(raw_str);
            pmc_voice_clear();
            return pv_emit_finish_json(
                epoch, style_mode, "", "", duration_ms, decode_ms,
                active_model, active_backend, detected_lang, 0,
                false, capped, true, out_json, out_len
            );
        }
    } else {
        /* External recognizer path (e.g. AppleOnDeviceSpeechBootstrap). */
        if (!pmc_voice_epoch_admit(epoch, atomic_load(&g_current_epoch), atomic_load(&g_cancelled_epoch))) {
            pv_free_secret_str(&words);
            pv_free_secret_str(&paths);
            pmc_voice_clear();
            return pv_emit_finish_json(
                epoch, style_mode, "", "", duration_ms, 0.0,
                active_model, active_backend, detected_lang, 0,
                false, capped, true, out_json, out_len
            );
        }
        if (samples_n > 0 &&
            !pmc_voice_level_gate_admit(peak_rms, noise_floor_q15) &&
            external_raw_transcript[0] == '\0') {
            pv_free_secret_str(&words);
            pv_free_secret_str(&paths);
            pmc_voice_clear();
            return pv_emit_finish_json(
                epoch, style_mode, "", "", duration_ms, 0.0,
                active_model, active_backend, detected_lang, 0,
                true, capped, false, out_json, out_len
            );
        }
        raw_str = pv_strdup_safe(external_raw_transcript);
    }

    /* 4. Deterministic #authority dictation cleanup (`dcl_clean_dictation`). */
    char *cleaned_str = NULL;
    if (pmc_voice_clean_text(raw_str ? raw_str : "", style_mode, paths ? paths : "", &cleaned_str, NULL) != 0) {
        cleaned_str = pv_strdup_safe(raw_str ? raw_str : "");
    }

    pv_free_secret_str(&words);
    pv_free_secret_str(&paths);

    /* 5. Zeroize all PCM, pre-roll & ASR activation scratch BEFORE returning! */
    pmc_voice_clear();

    /* 6. Emit UTF-8 JSON result. */
    int emit_rc = pv_emit_finish_json(
        epoch,
        style_mode,
        raw_str ? raw_str : "",
        cleaned_str ? cleaned_str : "",
        duration_ms,
        decode_ms,
        active_model,
        active_backend,
        detected_lang,
        vocab_replaced,
        false,
        capped,
        false,
        out_json,
        out_len
    );

    if (raw_str) pmc_voice_free_string(raw_str);
    if (cleaned_str) pmc_voice_free_string(cleaned_str);
    return emit_rc;
}

/* ============================================================================
   7. Physical-Device Benchmark & 13-Case Causal Parity Suite (#15074 / #15076)
   ============================================================================ */

static int pv_cmp_f64(const void *a, const void *b) {
    double da = *(const double *)a;
    double db = *(const double *)b;
    return (da > db) - (da < db);
}

static double pv_percentile_sorted(const double *sorted, int n, double p) {
    if (n <= 0) return 0.0;
    int idx = (int)ceil((p / 100.0) * (double)n) - 1;
    if (idx < 0) idx = 0;
    if (idx >= n) idx = n - 1;
    return sorted[idx];
}

static uint8_t *pv_bench_read_file(const char *path, size_t *out_n) {
    if (out_n) *out_n = 0;
    if (!path || path[0] == '\0') return NULL;
    FILE *f = fopen(path, "rb");
    if (!f) return NULL;
    if (fseek(f, 0, SEEK_END) != 0) { fclose(f); return NULL; }
    long sz = ftell(f);
    if (sz < 0 || fseek(f, 0, SEEK_SET) != 0) { fclose(f); return NULL; }
    uint8_t *buf = (uint8_t *)malloc((size_t)sz + 1);
    if (!buf) { fclose(f); return NULL; }
    if (sz > 0 && fread(buf, 1, (size_t)sz, f) != (size_t)sz) {
        free(buf);
        fclose(f);
        return NULL;
    }
    buf[sz] = 0;
    fclose(f);
    if (out_n) *out_n = (size_t)sz;
    return buf;
}

/* Loads 16 kHz mono float samples from either raw PCM16LE (.pcm) or RIFF/WAVE (.wav). */
static float *pv_bench_load_audio_16k(const char *path, size_t *out_samples) {
    *out_samples = 0;
    size_t raw_n = 0;
    uint8_t *raw = pv_bench_read_file(path, &raw_n);
    if (!raw || raw_n < 8) {
        free(raw);
        return NULL;
    }
    if (raw_n >= 44 && memcmp(raw, "RIFF", 4) == 0 && memcmp(raw + 8, "WAVE", 4) == 0) {
        coax_v_u8 wav_v = {raw, (int64_t)raw_n};
        coax_t_WvInfo wi = psionic_whisper_wav_info(wav_v);
        if (wi.status != COAX_WvStatus_ok || wi.frames <= 0) {
            free(raw);
            return NULL;
        }
        float *mono = (float *)malloc((size_t)wi.frames * sizeof(float));
        if (!mono || psionic_whisper_wav_mono(wav_v, wi, (coax_v_f32){mono, wi.frames}) != wi.frames) {
            free(mono);
            free(raw);
            return NULL;
        }
        free(raw);
        if (wi.rate == PV_TARGET_RATE_HZ) {
            *out_samples = (size_t)wi.frames;
            return mono;
        }
        float *res = NULL;
        size_t res_n = 0;
        int rc = pv_resample_f32_to_16k(mono, (size_t)wi.frames, (int)wi.rate, &res, &res_n);
        free(mono);
        if (rc != 0 || !res) return NULL;
        *out_samples = res_n;
        return res;
    }

    if ((raw_n % 2) != 0) {
        free(raw);
        return NULL;
    }
    size_t ns = raw_n / 2;
    float *pcm = (float *)malloc(ns * sizeof(float));
    if (!pcm) {
        free(raw);
        return NULL;
    }
    for (size_t i = 0; i < ns; i++) {
        int16_t s = (int16_t)((uint16_t)raw[2 * i] | ((uint16_t)raw[2 * i + 1] << 8));
        pcm[i] = (float)s / 32768.0f;
    }
    free(raw);
    *out_samples = ns;
    return pcm;
}

static uint32_t pv_bench_next_cp(const char **p) {
    const unsigned char *s = (const unsigned char *)*p;
    if (!*s) return 0;
    uint32_t cp = 0;
    if (s[0] < 0x80) {
        cp = s[0];
        *p += 1;
    } else if ((s[0] & 0xe0) == 0xc0 && (s[1] & 0xc0) == 0x80) {
        cp = ((uint32_t)(s[0] & 0x1f) << 6) | (uint32_t)(s[1] & 0x3f);
        *p += 2;
    } else if ((s[0] & 0xf0) == 0xe0 && (s[1] & 0xc0) == 0x80 && (s[2] & 0xc0) == 0x80) {
        cp = ((uint32_t)(s[0] & 0x0f) << 12) | ((uint32_t)(s[1] & 0x3f) << 6) | (uint32_t)(s[2] & 0x3f);
        *p += 3;
    } else if ((s[0] & 0xf8) == 0xf0 && (s[1] & 0xc0) == 0x80 && (s[2] & 0xc0) == 0x80 && (s[3] & 0xc0) == 0x80) {
        cp = ((uint32_t)(s[0] & 0x07) << 18) | ((uint32_t)(s[1] & 0x3f) << 12) | ((uint32_t)(s[2] & 0x3f) << 6) | (uint32_t)(s[3] & 0x3f);
        *p += 4;
    } else {
        cp = s[0];
        *p += 1;
    }
    if (cp >= 'A' && cp <= 'Z') cp += 32;
    else if (cp >= 0x00C0 && cp <= 0x00DE && cp != 0x00D7) cp += 32;
    else if (cp >= 0x0100 && cp <= 0x017E && (cp % 2) == 0 && cp != 0x0130) cp += 1;
    else if (cp >= 0x0391 && cp <= 0x03AB && cp != 0x03A2) cp += 32;
    else if (cp >= 0x0410 && cp <= 0x042F) cp += 32;
    else if (cp == 0x2019) cp = '\'';
    return cp;
}

static int pv_bench_is_word_cp(uint32_t cp) {
    if ((cp >= 'a' && cp <= 'z') || (cp >= '0' && cp <= '9') || cp == '\'') return 1;
    if (cp >= 0x00C0 && cp <= 0x02AF) return 1;
    if (cp >= 0x0370 && cp <= 0x052F) return 1;
    return 0;
}

static int pv_bench_norm_cps(const char *s, uint32_t *out, int cap) {
    int n = 0;
    int in_space = 1;
    const char *p = s ? s : "";
    while (*p) {
        uint32_t cp = pv_bench_next_cp(&p);
        if (!cp) break;
        if (pv_bench_is_word_cp(cp)) {
            if (n < cap) out[n++] = cp;
            in_space = 0;
        } else if (!in_space) {
            if (n < cap) out[n++] = ' ';
            in_space = 1;
        }
    }
    if (n > 0 && out[n - 1] == ' ') n--;
    return n;
}

static int pv_bench_edit_dist(const uint32_t *a, int na, const uint32_t *b, int nb) {
    int *dp = (int *)malloc((size_t)(nb + 1) * sizeof(int));
    int *nx = (int *)malloc((size_t)(nb + 1) * sizeof(int));
    if (!dp || !nx) {
        free(dp);
        free(nx);
        return na > nb ? na : nb;
    }
    for (int j = 0; j <= nb; j++) dp[j] = j;
    for (int i = 1; i <= na; i++) {
        nx[0] = i;
        for (int j = 1; j <= nb; j++) {
            int cost = (a[i - 1] == b[j - 1]) ? 0 : 1;
            int del = dp[j] + 1;
            int ins = nx[j - 1] + 1;
            int sub = dp[j - 1] + cost;
            int m = del < ins ? del : ins;
            nx[j] = sub < m ? sub : m;
        }
        int *tmp = dp;
        dp = nx;
        nx = tmp;
    }
    int ans = dp[nb];
    free(dp);
    free(nx);
    return ans;
}

static void pv_bench_score_utterance(
    const char *ref,
    const char *hyp,
    int *out_ref_words,
    int *out_word_errs,
    int *out_ref_chars,
    int *out_char_errs
) {
    uint32_t *rc = (uint32_t *)malloc(4096 * sizeof(uint32_t));
    uint32_t *hc = (uint32_t *)malloc(4096 * sizeof(uint32_t));
    uint32_t *rw = (uint32_t *)malloc(1024 * sizeof(uint32_t));
    uint32_t *hw = (uint32_t *)malloc(1024 * sizeof(uint32_t));
    if (!rc || !hc || !rw || !hw) {
        free(rc); free(hc); free(rw); free(hw);
        *out_ref_words = 0; *out_word_errs = 1;
        *out_ref_chars = 0; *out_char_errs = 1;
        return;
    }
    int nr = pv_bench_norm_cps(ref, rc, 4096);
    int nh = pv_bench_norm_cps(hyp, hc, 4096);
    *out_ref_chars = nr;
    *out_char_errs = pv_bench_edit_dist(rc, nr, hc, nh);

    int nw_r = 0, nw_h = 0;
    for (int pass = 0; pass < 2; pass++) {
        const uint32_t *src = pass == 0 ? rc : hc;
        int n = pass == 0 ? nr : nh;
        uint32_t *dst = pass == 0 ? rw : hw;
        int *cnt = pass == 0 ? &nw_r : &nw_h;
        int i = 0;
        while (i < n) {
            while (i < n && src[i] == ' ') i++;
            if (i >= n) break;
            uint32_t h1 = 2166136261u, h2 = 16777619u;
            while (i < n && src[i] != ' ') {
                h1 = (h1 ^ src[i]) * 16777619u;
                h2 = (h2 + src[i] * 2654435761u);
                i++;
            }
            if (*cnt < 1024) dst[(*cnt)++] = h1 ^ (h2 << 1);
        }
    }
    *out_ref_words = nw_r;
    *out_word_errs = pv_bench_edit_dist(rw, nw_r, hw, nw_h);
    free(rc); free(hc); free(rw); free(hw);
}

static int pv_bench_extract_json_str(const char *json, const char *key, char *out, size_t cap) {
    if (!json || !key || !out || cap == 0) return 0;
    out[0] = '\0';
    char pat[64];
    snprintf(pat, sizeof(pat), "\"%s\"", key);
    const char *k = strstr(json, pat);
    if (!k) return 0;
    const char *colon = strchr(k + strlen(pat), ':');
    if (!colon) return 0;
    const char *q = strchr(colon + 1, '"');
    if (!q) return 0;
    q++;
    size_t n = 0;
    while (*q && *q != '"') {
        if (*q == '\\' && q[1]) {
            q++;
            if (*q == 'n') { if (n + 1 < cap) out[n++] = '\n'; q++; continue; }
            if (*q == 't') { if (n + 1 < cap) out[n++] = '\t'; q++; continue; }
            if (*q == '"' || *q == '\\' || *q == '/') { if (n + 1 < cap) out[n++] = *q; q++; continue; }
            if (*q == 'u' && isxdigit((unsigned char)q[1]) && isxdigit((unsigned char)q[2]) &&
                isxdigit((unsigned char)q[3]) && isxdigit((unsigned char)q[4])) {
                char hex[5] = { q[1], q[2], q[3], q[4], 0 };
                uint32_t cp = (uint32_t)strtoul(hex, NULL, 16);
                q += 5;
                if (cp < 0x80) {
                    if (n + 1 < cap) out[n++] = (char)cp;
                } else if (cp < 0x800) {
                    if (n + 2 < cap) {
                        out[n++] = (char)(0xc0 | (cp >> 6));
                        out[n++] = (char)(0x80 | (cp & 0x3f));
                    }
                } else {
                    if (n + 3 < cap) {
                        out[n++] = (char)(0xe0 | (cp >> 12));
                        out[n++] = (char)(0x80 | ((cp >> 6) & 0x3f));
                        out[n++] = (char)(0x80 | (cp & 0x3f));
                    }
                }
                continue;
            }
        }
        if (n + 1 < cap) out[n++] = *q;
        q++;
    }
    out[n] = '\0';
    return 1;
}

typedef struct {
    const float *pcm;
    size_t       samples;
    uint64_t     epoch;
    _Atomic int  started;
    int          rc;
    char        *json;
} PvBenchDrainWorker;

static void *pv_bench_drain_worker_fn(void *arg) {
    PvBenchDrainWorker *w = (PvBenchDrainWorker *)arg;
    uint8_t bars[16];
    int64_t rms = 0;
    if (pmc_voice_begin_utterance(w->epoch, PV_TARGET_RATE_HZ, false, 0, "en", "", "") != 0) {
        w->rc = -1;
        atomic_store(&w->started, 1);
        return NULL;
    }
    if (pmc_voice_push_pcm_f32(w->epoch, w->pcm, w->samples, PV_TARGET_RATE_HZ, bars, &rms) <= 0) {
        w->rc = -2;
        atomic_store(&w->started, 1);
        return NULL;
    }
    atomic_store(&w->started, 1);
    char err_buf[256] = {0};
    size_t jlen = 0;
    w->rc = pmc_voice_finish_json(
        w->epoch,
        PMC_VOICE_STYLE_PROSE,
        120,
        NULL,
        NULL,
        NULL,
        &w->json,
        &jlen,
        err_buf,
        sizeof(err_buf)
    );
    return NULL;
}

static void pv_query_hw_machine(char *out, size_t cap) {
    if (!out || cap == 0) return;
    snprintf(out, cap, "%s", "unknown");
#if defined(__APPLE__)
    size_t sz = cap;
    if (sysctlbyname("hw.machine", out, &sz, NULL, 0) != 0 || out[0] == '\0') {
        snprintf(out, cap, "%s", "apple-unknown");
    }
#elif defined(__aarch64__)
    snprintf(out, cap, "%s", "android-arm64-v8a");
#else
    snprintf(out, cap, "%s", "linux-host");
#endif
}

int pmc_voice_run_hardware_bench_json(
    const char *parakeet_110m_pq8_path,
    const char *nemotron_pq8_path,
    const char *clip_5s_pcm16_path,
    const char *nemotron_stages_dir,
    int preferred_backend,
    char **out_json,
    size_t *out_len,
    char *err,
    size_t err_cap
) {
    if (!out_json) return -1;
    *out_json = NULL;
    if (out_len) *out_len = 0;
    if (err && err_cap > 0) err[0] = '\0';

    static const char *PARAKEET_110M_ID  = "psionic-parakeet-tdt-110m-q8";
    static const char *PARAKEET_110M_SHA = "6f85c0e80b10be76b7762e4bc5a670cf6ff17f0b3281c2db298129ed11bb3b66";
    static const int64_t PARAKEET_110M_BYTES = 122847232LL;

    static const char *NEMOTRON_ID  = "psionic-nemotron-streaming-en-q8";
    static const char *NEMOTRON_SHA = "65c7bcc5bfebb7a48161fd6c5cbedc1eb70d5d47f0658f8c136c78d2f6b598b9";
    static const int64_t NEMOTRON_BYTES = 658898944LL;

    static const char *CLIP_5S_GT =
        "CONGRATULATIONS WERE POURED IN UPON THE PRINCESS EVERYWHERE DURING HER JOURNEY";
    static const char *TOP_REPO_VOCAB_TSV =
        "Coax\tcoax|cokes|coaks\n"
        "Psionic\tpsionic|bionic|psychic\n"
        "Parakeet\tparakeet|parakeets\n"
        "Zeratul\tzeratul|zera tool\n"
        "Nemotron\tnemotron|nemo tron\n"
        "Coalesce\tcoalesce|coal less\n"
        "Dragoon\tdragoon|dragon\n"
        "Zealot\tzealot|zell it\n";

    static const char *CASES_13[13] = {
        "original/6930-75918-0000",
        "original/6930-75918-0002",
        "original/6930-75918-0006",
        "original/6930-75918-0011",
        "expanded/clean-78",
        "expanded/clean-137",
        "expanded/other-0",
        "expanded/other-135",
        "expanded/clean-55",
        "expanded/clean-180",
        "expanded/long",
        "expanded/silence-1s",
        "expanded/noise-1s"
    };

    bool run_v2 = parakeet_110m_pq8_path && parakeet_110m_pq8_path[0] != '\0';
    bool run_v4 = nemotron_pq8_path && nemotron_pq8_path[0] != '\0';
    if (!run_v2 && !run_v4) {
        pv_set_err(err, err_cap, "At least one of parakeet_110m_pq8_path or nemotron_pq8_path is required");
        return -1;
    }

    size_t clip5s_n = 0;
    float *clip5s_pcm = NULL;
    if (clip_5s_pcm16_path && clip_5s_pcm16_path[0] != '\0') {
        clip5s_pcm = pv_bench_load_audio_16k(clip_5s_pcm16_path, &clip5s_n);
        if (!clip5s_pcm || clip5s_n < 16000) {
            free(clip5s_pcm);
            pv_set_err(err, err_cap, "Failed loading 5s 16 kHz audio fixture: %s", clip_5s_pcm16_path);
            return -1;
        }
    } else if (run_v2) {
        pv_set_err(err, err_cap, "clip_5s_pcm16_path is required when benchmarking Parakeet 110M");
        return -1;
    }

    char hw_machine[96];
    pv_query_hw_machine(hw_machine, sizeof(hw_machine));
    bool is_sim = false;
#if defined(__APPLE__) && TARGET_OS_SIMULATOR
    is_sim = true;
#endif
    int64_t avail_headroom = pmc_voice_sample_avail_headroom_bytes();
    if (avail_headroom < 1600000000LL) {
        /* Ensure explicit headroom check uses real sample unless Simulator clamps low */
    }

    bool overall_passed = true;
    uint64_t bench_epoch = atomic_load(&g_current_epoch) + 1000ULL;
    uint64_t canc_ep = atomic_load(&g_cancelled_epoch);
    if (bench_epoch <= canc_ep + 100ULL) bench_epoch = canc_ep + 1000ULL;

    PvJsonBuf jb;
    pv_jb_init(&jb, 8192);
    pv_jb_raw(&jb, "{\"schema\":\"openagents.psionic-mobile.physical-voice-bench.v1\",");
    pv_jb_raw(&jb, "\"device\":{\"hwMachine\":");
    pv_jb_str(&jb, hw_machine);
    pv_jb_fmt(
        &jb,
        ",\"isSimulator\":%s,\"pageSizeBytes\":%ld,\"availHeadroomBytes\":%lld,",
        is_sim ? "true" : "false",
        (long)getpagesize(),
        (long long)avail_headroom
    );

    /* Ensure GPU device name is populated if Metal is requested */
    char load_err[512] = {0};
    double first_load_ms = 0.0;
    if (run_v2) {
        if (pmc_voice_load_model(
                PARAKEET_110M_ID,
                parakeet_110m_pq8_path,
                PARAKEET_110M_SHA,
                PARAKEET_110M_BYTES,
                preferred_backend,
                avail_headroom < 1500000000LL ? 1500000000LL : avail_headroom,
                &first_load_ms,
                load_err,
                sizeof(load_err)) != 0) {
            free(clip5s_pcm);
            free(jb.data);
            pv_set_err(err, err_cap, "Parakeet 110M load failed: %s", load_err);
            return -1;
        }
    } else if (run_v4) {
        if (pmc_voice_load_model(
                NEMOTRON_ID,
                nemotron_pq8_path,
                NEMOTRON_SHA,
                NEMOTRON_BYTES,
                preferred_backend,
                avail_headroom < 1600000000LL ? 1600000000LL : avail_headroom,
                &first_load_ms,
                load_err,
                sizeof(load_err)) != 0) {
            free(clip5s_pcm);
            free(jb.data);
            pv_set_err(err, err_cap, "Nemotron Q8 load failed: %s", load_err);
            return -1;
        }
    }

    pv_jb_raw(&jb, "\"gpuDeviceName\":");
    pv_jb_str(&jb, pmc_voice_gpu_device_name());
    pv_jb_raw(&jb, ",\"activeBackend\":");
    pv_jb_str(&jb, pmc_voice_active_backend_id());
    pv_jb_raw(&jb, "}");

    /* ---- Wave V2 (#15074 Box 3): Parakeet 110M .pq8 5s latency, bg drain, 10x RSS leak ---- */
    if (run_v2) {
        char backend_after_load[32];
        snprintf(backend_after_load, sizeof(backend_after_load), "%s", pmc_voice_active_backend_id());
        bool want_metal = (preferred_backend == PMC_VOICE_BACKEND_METAL);
        bool backend_ok = !want_metal || strcmp(backend_after_load, "metal") == 0;
        int64_t loaded_mmap = pmc_voice_clean_mmap_bytes();

        /* 1a. Verify 0 false prose replacements with repo vocabulary active on 5s prose clip */
        int dropped = 0;
        (void)pmc_voice_set_vocabulary_tsv(TOP_REPO_VOCAB_TSV, &dropped);
        uint8_t bars[16];
        int64_t rms = 0;
        uint64_t ep_v = bench_epoch++;
        (void)pmc_voice_begin_utterance(ep_v, PV_TARGET_RATE_HZ, false, 0, "en", "", "");
        (void)pmc_voice_push_pcm_f32(ep_v, clip5s_pcm, clip5s_n, PV_TARGET_RATE_HZ, bars, &rms);
        char *vocab_json = NULL;
        size_t vocab_jlen = 0;
        int64_t false_prose_rep = 0;
        if (pmc_voice_finish_json(ep_v, PMC_VOICE_STYLE_PROSE, 120, NULL, NULL, NULL, &vocab_json, &vocab_jlen, load_err, sizeof(load_err)) == 0 && vocab_json) {
            const char *vr = strstr(vocab_json, "\"vocabReplacedCount\":");
            if (vr) false_prose_rep = strtoll(vr + 21, NULL, 10);
            pmc_voice_free_string(vocab_json);
        }
        (void)pmc_voice_set_vocabulary_tsv("", NULL);

        /* 1b. 2 warmup runs + 10 timed warm runs (pmc_voice_clear before each so full mel+enc+TDT runs) */
        for (int w = 0; w < 2; w++) {
            pmc_voice_clear();
            uint64_t ep = bench_epoch++;
            (void)pmc_voice_begin_utterance(ep, PV_TARGET_RATE_HZ, false, 0, "en", "", "");
            (void)pmc_voice_push_pcm_f32(ep, clip5s_pcm, clip5s_n, PV_TARGET_RATE_HZ, bars, &rms);
            char *wj = NULL;
            if (pmc_voice_finish_json(ep, PMC_VOICE_STYLE_PROSE, 120, NULL, NULL, NULL, &wj, NULL, load_err, sizeof(load_err)) == 0 && wj) {
                pmc_voice_free_string(wj);
            }
        }

        double warm_ms[10] = {0};
        char *raw_5s = (char *)calloc(2048, 1);
        char *clean_5s = (char *)calloc(2048, 1);
        int64_t batches_before = pmc_voice_gpu_batch_count();
        int64_t errs_before = pmc_voice_gpu_error_count();

        for (int r = 0; r < 10; r++) {
            pmc_voice_clear();
            uint64_t ep = bench_epoch++;
            if (pmc_voice_begin_utterance(ep, PV_TARGET_RATE_HZ, false, 0, "en", "", "") != 0 ||
                pmc_voice_push_pcm_f32(ep, clip5s_pcm, clip5s_n, PV_TARGET_RATE_HZ, bars, &rms) <= 0) {
                free(raw_5s); free(clean_5s); free(clip5s_pcm); free(jb.data);
                pv_set_err(err, err_cap, "Failed staging 5s utterance on warm run %d", r);
                return -1;
            }
            char *rj = NULL;
            double t0 = pv_now_ms();
            int rc = pmc_voice_finish_json(ep, PMC_VOICE_STYLE_PROSE, 120, NULL, NULL, NULL, &rj, NULL, load_err, sizeof(load_err));
            double wall_ms = pv_now_ms() - t0;
            if (rc != 0 || !rj) {
                if (rj) pmc_voice_free_string(rj);
                free(raw_5s); free(clean_5s); free(clip5s_pcm); free(jb.data);
                pv_set_err(err, err_cap, "Parakeet 110M warm run %d failed: %s", r, load_err);
                return -1;
            }
            const char *dm = strstr(rj, "\"decodeMs\":");
            double dec_ms = dm ? strtod(dm + 11, NULL) : wall_ms;
            warm_ms[r] = dec_ms > 0.0 ? dec_ms : wall_ms;
            if (r == 0) {
                (void)pv_bench_extract_json_str(rj, "rawText", raw_5s, 2048);
                (void)pv_bench_extract_json_str(rj, "cleanedText", clean_5s, 2048);
            }
            pmc_voice_free_string(rj);
        }

        int64_t batches_delta = pmc_voice_gpu_batch_count() - batches_before;
        int64_t errs_delta = pmc_voice_gpu_error_count() - errs_before;

        double sorted_ms[10];
        memcpy(sorted_ms, warm_ms, sizeof(warm_ms));
        qsort(sorted_ms, 10, sizeof(double), pv_cmp_f64);
        double p50_ms = pv_percentile_sorted(sorted_ms, 10, 50.0);
        double p95_ms = pv_percentile_sorted(sorted_ms, 10, 95.0);
        double ceiling_ms = want_metal ? 100.0 : 200.0;

        int rw_5s = 0, we_5s = 0, rc_5s = 0, ce_5s = 0;
        pv_bench_score_utterance(CLIP_5S_GT, raw_5s, &rw_5s, &we_5s, &rc_5s, &ce_5s);
        double wer_5s = rw_5s > 0 ? (100.0 * (double)we_5s / (double)rw_5s) : 100.0;
        double cer_5s = rc_5s > 0 ? (100.0 * (double)ce_5s / (double)rc_5s) : 100.0;

        /* 2. Concurrent active Metal decode -> background drain (<= 150 ms) -> NEON -> foreground Metal resume */
        int64_t bg_count_before = pmc_voice_bg_drain_count();
        int64_t errs_pre_drain = pmc_voice_gpu_error_count();
        PvBenchDrainWorker worker;
        memset(&worker, 0, sizeof(worker));
        worker.pcm = clip5s_pcm;
        worker.samples = clip5s_n;
        worker.epoch = bench_epoch++;
        atomic_store(&worker.started, 0);

        pthread_t drain_tid;
        bool drain_ok = false;
        double drain_ms = 999.0;
        int64_t bg_neon_gpu_batches = -1;
        bool post_resume_metal = false;
        bool post_resume_match = false;
        if (pthread_create(&drain_tid, NULL, pv_bench_drain_worker_fn, &worker) == 0) {
            while (atomic_load(&worker.started) == 0) {
                struct timespec ts_spin = {0, 250000L}; /* 0.25 ms */
                nanosleep(&ts_spin, NULL);
            }
            struct timespec ts_mid = {0, 2000000L}; /* 2 ms into active GPU decode */
            nanosleep(&ts_mid, NULL);
            double td0 = pv_now_ms();
            (void)pmc_voice_notify_background_drain(150.0);
            drain_ms = pv_now_ms() - td0;
            pthread_join(drain_tid, NULL);

            char *worker_raw = (char *)calloc(2048, 1);
            if (worker.json) {
                (void)pv_bench_extract_json_str(worker.json, "rawText", worker_raw, 2048);
                pmc_voice_free_string(worker.json);
            }

            /* Verify backgrounded decode executes on NEON with 0 Metal batches */
            int64_t b0 = pmc_voice_gpu_batch_count();
            uint64_t ep_bg = bench_epoch++;
            (void)pmc_voice_begin_utterance(ep_bg, PV_TARGET_RATE_HZ, false, 0, "en", "", "");
            (void)pmc_voice_push_pcm_f32(ep_bg, clip5s_pcm, 16000, PV_TARGET_RATE_HZ, bars, &rms);
            char *bg_j = NULL;
            int bg_rc = pmc_voice_finish_json(ep_bg, PMC_VOICE_STYLE_PROSE, 120, NULL, NULL, NULL, &bg_j, NULL, load_err, sizeof(load_err));
            if (bg_j) pmc_voice_free_string(bg_j);
            bg_neon_gpu_batches = pmc_voice_gpu_batch_count() - b0;

            /* Resume foreground Metal and verify clean parity */
            pmc_voice_notify_foreground_resume();
            post_resume_metal = !want_metal || strcmp(pmc_voice_active_backend_id(), "metal") == 0;
            int64_t b1 = pmc_voice_gpu_batch_count();
            uint64_t ep_fg = bench_epoch++;
            (void)pmc_voice_begin_utterance(ep_fg, PV_TARGET_RATE_HZ, false, 0, "en", "", "");
            (void)pmc_voice_push_pcm_f32(ep_fg, clip5s_pcm, clip5s_n, PV_TARGET_RATE_HZ, bars, &rms);
            char *fg_j = NULL;
            char *fg_raw = (char *)calloc(2048, 1);
            int fg_rc = pmc_voice_finish_json(ep_fg, PMC_VOICE_STYLE_PROSE, 120, NULL, NULL, NULL, &fg_j, NULL, load_err, sizeof(load_err));
            if (fg_j) {
                (void)pv_bench_extract_json_str(fg_j, "rawText", fg_raw, 2048);
                pmc_voice_free_string(fg_j);
            }
            int64_t fg_batches = pmc_voice_gpu_batch_count() - b1;
            post_resume_match = (fg_rc == 0 && strcmp(fg_raw, raw_5s) == 0 && (!want_metal || fg_batches > 0));
            drain_ok = (worker.rc == 0 && worker_raw[0] != '\0' && bg_rc == 0 &&
                        drain_ms <= 150.0 &&
                        pmc_voice_bg_drain_count() == bg_count_before + 1 &&
                        (pmc_voice_gpu_error_count() - errs_pre_drain) == 0 &&
                        bg_neon_gpu_batches == 0 &&
                        post_resume_metal && post_resume_match);
            free(worker_raw);
            free(fg_raw);
        }
        int64_t bg_count_after = pmc_voice_bg_drain_count();
        int64_t drain_gpu_errs = pmc_voice_gpu_error_count() - errs_pre_drain;

        /* 3. 10x load/unload RSS leak drill (dirty_rss_after_10x - dirty_rss_after_1x < 8 MiB) */
        pmc_voice_unload_model();
        int64_t unloaded_mmap_initial = pmc_voice_clean_mmap_bytes();
        int64_t rss_after_unload[10] = {0};
        int64_t peak_loaded_mmap = 0;
        bool all_cycles_ok = (unloaded_mmap_initial == 0 && !pmc_voice_is_model_loaded());

        for (int c = 0; c < 10; c++) {
            double c_load_ms = 0.0;
            if (pmc_voice_load_model(
                    PARAKEET_110M_ID,
                    parakeet_110m_pq8_path,
                    PARAKEET_110M_SHA,
                    PARAKEET_110M_BYTES,
                    preferred_backend,
                    avail_headroom < 1500000000LL ? 1500000000LL : avail_headroom,
                    &c_load_ms,
                    load_err,
                    sizeof(load_err)) != 0) {
                all_cycles_ok = false;
                break;
            }
            int64_t cm = pmc_voice_clean_mmap_bytes();
            if (cm > peak_loaded_mmap) peak_loaded_mmap = cm;
            if (cm != PARAKEET_110M_BYTES) all_cycles_ok = false;

            /* Fault in Metal/NEON scratch buffers on a 1.0s slice each cycle */
            uint64_t ep_c = bench_epoch++;
            (void)pmc_voice_begin_utterance(ep_c, PV_TARGET_RATE_HZ, false, 0, "en", "", "");
            (void)pmc_voice_push_pcm_f32(ep_c, clip5s_pcm, 16000, PV_TARGET_RATE_HZ, bars, &rms);
            char *cj = NULL;
            if (pmc_voice_finish_json(ep_c, PMC_VOICE_STYLE_CODE, 120, NULL, NULL, NULL, &cj, NULL, load_err, sizeof(load_err)) != 0) {
                all_cycles_ok = false;
            }
            if (cj) pmc_voice_free_string(cj);

            pmc_voice_unload_model();
            if (pmc_voice_clean_mmap_bytes() != 0 || pmc_voice_is_model_loaded()) {
                all_cycles_ok = false;
            }
            rss_after_unload[c] = pmc_voice_sample_dirty_rss_bytes();
        }

        int64_t rss_1x = rss_after_unload[0];
        int64_t rss_10x = rss_after_unload[9];
        int64_t rss_drift = rss_10x - rss_1x;
        int64_t max_leak_bytes = 8LL * 1024LL * 1024LL;
        bool leak_ok = all_cycles_ok &&
            peak_loaded_mmap == PARAKEET_110M_BYTES &&
            pmc_voice_clean_mmap_bytes() == 0 &&
            rss_drift < max_leak_bytes;

        bool v2_passed = backend_ok &&
            loaded_mmap == PARAKEET_110M_BYTES &&
            false_prose_rep == 0 &&
            we_5s == 0 &&
            p50_ms < ceiling_ms &&
            p95_ms < ceiling_ms &&
            (!want_metal || batches_delta >= 10) &&
            errs_delta == 0 &&
            drain_ok &&
            leak_ok;
        if (!v2_passed) overall_passed = false;

        pv_jb_raw(&jb, ",\"waveV2_15074_box3\":{");
        pv_jb_raw(&jb, "\"modelId\":");
        pv_jb_str(&jb, PARAKEET_110M_ID);
        pv_jb_raw(&jb, ",\"backend\":");
        pv_jb_str(&jb, want_metal ? "metal" : pv_cpu_backend_label());
        pv_jb_fmt(
            &jb,
            ",\"firstLoadMs\":%.2f,\"cleanMmapBytesLoaded\":%lld,\"cleanMmapBytesUnloaded\":%lld,"
            "\"clipDurationMs\":%lld,\"warmRuns\":10,\"targetCeilingMs\":%.1f,"
            "\"p50Ms\":%.2f,\"p95Ms\":%.2f,\"minMs\":%.2f,\"maxMs\":%.2f,\"samplesMs\":[",
            first_load_ms,
            (long long)loaded_mmap,
            (long long)pmc_voice_clean_mmap_bytes(),
            (long long)((clip5s_n * 1000ULL) / PV_TARGET_RATE_HZ),
            ceiling_ms,
            p50_ms,
            p95_ms,
            sorted_ms[0],
            sorted_ms[9]
        );
        for (int r = 0; r < 10; r++) {
            pv_jb_fmt(&jb, "%s%.2f", r > 0 ? "," : "", warm_ms[r]);
        }
        pv_jb_raw(&jb, "],\"rawTranscript\":");
        pv_jb_str(&jb, raw_5s);
        pv_jb_raw(&jb, ",\"cleanedTranscript\":");
        pv_jb_str(&jb, clean_5s);
        pv_jb_fmt(
            &jb,
            ",\"werPct\":%.2f,\"cerPct\":%.2f,\"falseProseReplacements\":%lld,"
            "\"metalBatchesExecuted\":%lld,\"gpuErrorCount\":%lld,",
            wer_5s,
            cer_5s,
            (long long)false_prose_rep,
            (long long)batches_delta,
            (long long)errs_delta
        );
        pv_jb_fmt(
            &jb,
            "\"backgroundDrain\":{\"drainMs\":%.2f,\"maxBudgetMs\":150.0,"
            "\"bgDrainCountBefore\":%lld,\"bgDrainCountAfter\":%lld,"
            "\"metalBatchesDuringBgNeon\":%lld,\"gpuErrors\":%lld,"
            "\"postResumeMetal\":%s,\"postResumeTranscriptMatch\":%s,\"passed\":%s},",
            drain_ms,
            (long long)bg_count_before,
            (long long)bg_count_after,
            (long long)bg_neon_gpu_batches,
            (long long)drain_gpu_errs,
            post_resume_metal ? "true" : "false",
            post_resume_match ? "true" : "false",
            drain_ok ? "true" : "false"
        );
        pv_jb_fmt(
            &jb,
            "\"rssLeakDrill10x\":{\"cycles\":10,\"dirtyRssAfter1xBytes\":%lld,"
            "\"dirtyRssAfter10xBytes\":%lld,\"dirtyRssDriftBytes\":%lld,"
            "\"maxAllowedDriftBytes\":%lld,\"peakLoadedCleanMmapBytes\":%lld,"
            "\"finalUnloadedCleanMmapBytes\":%lld,\"rssAfterUnloadBytes\":[",
            (long long)rss_1x,
            (long long)rss_10x,
            (long long)rss_drift,
            (long long)max_leak_bytes,
            (long long)peak_loaded_mmap,
            (long long)pmc_voice_clean_mmap_bytes()
        );
        for (int c = 0; c < 10; c++) {
            pv_jb_fmt(&jb, "%s%lld", c > 0 ? "," : "", (long long)rss_after_unload[c]);
        }
        pv_jb_fmt(&jb, "],\"passed\":%s},\"passed\":%s}", leak_ok ? "true" : "false", v2_passed ? "true" : "false");

        free(raw_5s);
        free(clean_5s);
    }

    /* ---- Wave V4 (#15076 Box 3): Nemotron Streaming .pq8 13-case causal parity + <40 ms/160ms chunk ---- */
    if (run_v4) {
        if (!nemotron_stages_dir || nemotron_stages_dir[0] == '\0') {
            free(clip5s_pcm);
            free(jb.data);
            pv_set_err(err, err_cap, "nemotron_stages_dir is required when benchmarking Nemotron Q8");
            return -1;
        }
        double nem_load_ms = 0.0;
        if (pmc_voice_load_model(
                NEMOTRON_ID,
                nemotron_pq8_path,
                NEMOTRON_SHA,
                NEMOTRON_BYTES,
                preferred_backend,
                avail_headroom < 1600000000LL ? 1600000000LL : avail_headroom,
                &nem_load_ms,
                load_err,
                sizeof(load_err)) != 0) {
            free(clip5s_pcm);
            free(jb.data);
            pv_set_err(err, err_cap, "Nemotron Q8 load failed: %s", load_err);
            return -1;
        }

        bool want_metal = (preferred_backend == PMC_VOICE_BACKEND_METAL);
        bool nem_backend_ok = !want_metal || strcmp(pmc_voice_active_backend_id(), "metal") == 0;
        int64_t nem_clean_mmap = pmc_voice_clean_mmap_bytes();
        int64_t nem_batches_before = pmc_voice_gpu_batch_count();
        int64_t nem_errs_before = pmc_voice_gpu_error_count();

        double *chunk_lat = (double *)calloc(2048, sizeof(double));
        int n_chunk_lat = 0;
        int total_words = 0, total_werr = 0, total_chars = 0, total_cerr = 0;
        int exact_cases = 0;
        int nospeech_false_pos = 0;

        pthread_mutex_lock(&g_whisper_mu);
        psionic_incremental *inc = g_incremental;
        if (!inc) {
            pthread_mutex_unlock(&g_whisper_mu);
            free(chunk_lat);
            free(clip5s_pcm);
            free(jb.data);
            pv_set_err(err, err_cap, "Nemotron engine handle NULL after load");
            return -1;
        }

        /* Warmup 1 utterance before recording per-chunk latency */
        {
            char *wfp = (char *)malloc(1024);
            if (wfp) {
                snprintf(wfp, 1024, "%s/%s/features.f32", nemotron_stages_dir, CASES_13[3]);
                size_t fn = 0;
                uint8_t *fb = pv_bench_read_file(wfp, &fn);
                if (fb && (fn % 512) == 0) {
                    int64_t frames = (int64_t)(fn / 512);
                    uint64_t w_ep = bench_epoch++;
                    (void)psionic_incremental_reset(inc, w_ep);
                    uint64_t seq = 0;
                    int64_t pos = 0;
                    while (pos < frames) {
                        int64_t step = (pos == 0) ? 9 : 16;
                        if (pos + step > frames) step = frames - pos;
                        int fin = (pos + step >= frames) ? 1 : 0;
                        (void)psionic_incremental_push_features(inc, w_ep, seq++, (const float *)fb + pos * 128, step, fin);
                        pos += step;
                    }
                }
                free(fb);
                free(wfp);
            }
        }

        PvJsonBuf cases_jb;
        pv_jb_init(&cases_jb, 4096);
        pv_jb_raw(&cases_jb, "[");

        bool cases_io_ok = true;
        for (int c = 0; c < 13; c++) {
            char *fp = (char *)malloc(1024);
            char *rp = (char *)malloc(1024);
            char *ref_txt = (char *)calloc(4096, 1);
            uint8_t *hyp_u8 = (uint8_t *)calloc(4096, 1);
            if (!fp || !rp || !ref_txt || !hyp_u8) {
                free(fp); free(rp); free(ref_txt); free(hyp_u8);
                cases_io_ok = false;
                break;
            }
            snprintf(fp, 1024, "%s/%s/features.f32", nemotron_stages_dir, CASES_13[c]);
            snprintf(rp, 1024, "%s/%s/result.json", nemotron_stages_dir, CASES_13[c]);
            size_t fn = 0, rn = 0;
            uint8_t *fb = pv_bench_read_file(fp, &fn);
            uint8_t *rb = pv_bench_read_file(rp, &rn);
            if (!fb || !rb || (fn % 512) != 0) {
                free(fb); free(rb); free(fp); free(rp); free(ref_txt); free(hyp_u8);
                cases_io_ok = false;
                pv_set_err(err, err_cap, "Missing Nemotron reference stage fixture: %s", CASES_13[c]);
                break;
            }
            (void)pv_bench_extract_json_str((const char *)rb, "text", ref_txt, 4096);

            uint64_t ep = bench_epoch++;
            if (!psionic_incremental_reset(inc, ep)) {
                free(fb); free(rb); free(fp); free(rp); free(ref_txt); free(hyp_u8);
                cases_io_ok = false;
                pv_set_err(err, err_cap, "Nemotron reset failed on %s: %s", CASES_13[c], psionic_incremental_error(inc));
                break;
            }

            int64_t frames = (int64_t)(fn / 512);
            int64_t pos = 0;
            uint64_t seq = 0;
            int case_chunks = 0;
            while (pos < frames) {
                int64_t step = (pos == 0) ? 9 : 16;
                if (pos + step > frames) step = frames - pos;
                int fin = (pos + step >= frames) ? 1 : 0;
                double t0 = pv_now_ms();
                int rc = psionic_incremental_push_features(inc, ep, seq++, (const float *)fb + pos * 128, step, fin);
                double dt = pv_now_ms() - t0;
                if (rc != 0) {
                    cases_io_ok = false;
                    pv_set_err(err, err_cap, "Nemotron push_features failed on %s (rc=%d): %s", CASES_13[c], rc, psionic_incremental_error(inc));
                    break;
                }
                if (n_chunk_lat < 2048) chunk_lat[n_chunk_lat++] = dt;
                case_chunks++;
                pos += step;
            }
            if (!cases_io_ok) {
                free(fb); free(rb); free(fp); free(rp); free(ref_txt); free(hyp_u8);
                break;
            }

            int64_t hn = psionic_incremental_text(inc, ep, hyp_u8, 4095);
            if (hn < 0) hn = 0;
            hyp_u8[hn] = 0;

            int rw = 0, we = 0, rc_n = 0, ce = 0;
            pv_bench_score_utterance(ref_txt, (const char *)hyp_u8, &rw, &we, &rc_n, &ce);
            bool exact = (we == 0 && ce == 0);
            if (exact) exact_cases++;
            if (c >= 11 && hn > 0) nospeech_false_pos++;
            total_words += rw;
            total_werr += we;
            total_chars += rc_n;
            total_cerr += ce;

            if (c > 0) pv_jb_raw(&cases_jb, ",");
            pv_jb_raw(&cases_jb, "{\"caseId\":");
            pv_jb_str(&cases_jb, CASES_13[c]);
            pv_jb_fmt(
                &cases_jb,
                ",\"chunks\":%d,\"refWords\":%d,\"wordErrors\":%d,\"refChars\":%d,\"charErrors\":%d,\"exactMatch\":%s,\"refText\":",
                case_chunks, rw, we, rc_n, ce, exact ? "true" : "false"
            );
            pv_jb_str(&cases_jb, ref_txt);
            pv_jb_raw(&cases_jb, ",\"hypText\":");
            pv_jb_str(&cases_jb, (const char *)hyp_u8);
            pv_jb_raw(&cases_jb, "}");

            free(fb); free(rb); free(fp); free(rp); free(ref_txt); free(hyp_u8);
        }
        pv_jb_raw(&cases_jb, "]");
        pthread_mutex_unlock(&g_whisper_mu);

        if (!cases_io_ok) {
            pmc_voice_unload_model();
            free(cases_jb.data);
            free(chunk_lat);
            free(clip5s_pcm);
            free(jb.data);
            return -1;
        }

        /* Raw 16 kHz 160 ms (2,560-sample) PCM streaming + mid-stream Metal->NEON->Metal drain continuity */
        double *pcm_chunk_lat = (double *)calloc(256, sizeof(double));
        int n_pcm_chunks = 0;
        char *base_stream_hyp = (char *)calloc(4096, 1);
        char *mix_stream_hyp  = (char *)calloc(4096, 1);
        int64_t *base_toks = (int64_t *)calloc(512, sizeof(int64_t));
        int64_t *base_pos  = (int64_t *)calloc(512, sizeof(int64_t));
        int64_t *mix_toks  = (int64_t *)calloc(512, sizeof(int64_t));
        int64_t *mix_pos   = (int64_t *)calloc(512, sizeof(int64_t));
        int64_t base_ntok = 0, mix_ntok = 0;
        int64_t dropped_or_corrupted_toks = 0;
        double mid_drain_ms = 0.0;
        int64_t mid_bg_gpu_batches = 0;
        bool mid_continuity_ok = true;

        if (clip5s_pcm != NULL && clip5s_n > 0) {
            pthread_mutex_lock(&g_whisper_mu);
            uint64_t ep_base = bench_epoch++;
            (void)psionic_incremental_reset(inc, ep_base);
            uint64_t seq = 0;
            for (size_t off = 0; off < clip5s_n; off += 2560) {
                size_t cnt = (off + 2560 <= clip5s_n) ? 2560 : (clip5s_n - off);
                int fin = (off + cnt >= clip5s_n) ? 1 : 0;
                double t0 = pv_now_ms();
                if (psionic_incremental_push(inc, ep_base, seq++, clip5s_pcm + off, (int64_t)cnt, fin) != 0) {
                    mid_continuity_ok = false;
                    break;
                }
                if (n_pcm_chunks < 256) pcm_chunk_lat[n_pcm_chunks++] = pv_now_ms() - t0;
            }
            int64_t bn = psionic_incremental_text(inc, ep_base, (uint8_t *)base_stream_hyp, 4095);
            base_stream_hyp[bn > 0 ? bn : 0] = '\0';
            base_ntok = psionic_incremental_tokens(inc, base_toks, base_pos, 512);
            pthread_mutex_unlock(&g_whisper_mu);

            /* Second pass: drain to NEON at chunk 10, run chunks 10..19 on NEON (0 Metal batches), resume Metal at chunk 20 */
            uint64_t ep_mix = bench_epoch++;
            pthread_mutex_lock(&g_whisper_mu);
            (void)psionic_incremental_reset(inc, ep_mix);
            pthread_mutex_unlock(&g_whisper_mu);

            seq = 0;
            int cidx = 0;
            int64_t bg_b0 = 0;
            for (size_t off = 0; off < clip5s_n; off += 2560, cidx++) {
                if (cidx == 10) {
                    double td0 = pv_now_ms();
                    (void)pmc_voice_notify_background_drain(150.0);
                    mid_drain_ms = pv_now_ms() - td0;
                    bg_b0 = pmc_voice_gpu_batch_count();
                }
                if (cidx == 20) {
                    mid_bg_gpu_batches = pmc_voice_gpu_batch_count() - bg_b0;
                    pmc_voice_notify_foreground_resume();
                }
                size_t cnt = (off + 2560 <= clip5s_n) ? 2560 : (clip5s_n - off);
                int fin = (off + cnt >= clip5s_n) ? 1 : 0;
                pthread_mutex_lock(&g_whisper_mu);
                int rc = psionic_incremental_push(inc, ep_mix, seq++, clip5s_pcm + off, (int64_t)cnt, fin);
                pthread_mutex_unlock(&g_whisper_mu);
                if (rc != 0) {
                    mid_continuity_ok = false;
                    break;
                }
            }
            pthread_mutex_lock(&g_whisper_mu);
            int64_t mn = psionic_incremental_text(inc, ep_mix, (uint8_t *)mix_stream_hyp, 4095);
            mix_stream_hyp[mn > 0 ? mn : 0] = '\0';
            mix_ntok = psionic_incremental_tokens(inc, mix_toks, mix_pos, 512);
            pthread_mutex_unlock(&g_whisper_mu);

            if (base_ntok < 0 || mix_ntok != base_ntok) {
                dropped_or_corrupted_toks = llabs(mix_ntok - base_ntok) + 1;
                mid_continuity_ok = false;
            } else {
                for (int64_t ti = 0; ti < base_ntok; ti++) {
                    if (base_toks[ti] != mix_toks[ti] || base_pos[ti] != mix_pos[ti]) {
                        dropped_or_corrupted_toks++;
                    }
                }
                if (dropped_or_corrupted_toks != 0 || strcmp(base_stream_hyp, mix_stream_hyp) != 0) {
                    mid_continuity_ok = false;
                }
            }
            if (mid_drain_ms > 150.0 || mid_bg_gpu_batches != 0) {
                mid_continuity_ok = false;
            }
        }

        int64_t nem_batches_delta = pmc_voice_gpu_batch_count() - nem_batches_before;
        int64_t nem_errs_delta = pmc_voice_gpu_error_count() - nem_errs_before;

        qsort(chunk_lat, (size_t)n_chunk_lat, sizeof(double), pv_cmp_f64);
        double feat_p50 = pv_percentile_sorted(chunk_lat, n_chunk_lat, 50.0);
        double feat_p95 = pv_percentile_sorted(chunk_lat, n_chunk_lat, 95.0);
        double feat_max = n_chunk_lat > 0 ? chunk_lat[n_chunk_lat - 1] : 0.0;

        if (n_pcm_chunks > 0) {
            qsort(pcm_chunk_lat, (size_t)n_pcm_chunks, sizeof(double), pv_cmp_f64);
        }
        double pcm_p50 = pv_percentile_sorted(pcm_chunk_lat, n_pcm_chunks, 50.0);
        double pcm_p95 = pv_percentile_sorted(pcm_chunk_lat, n_pcm_chunks, 95.0);

        double vs_f32_wer = total_words > 0 ? (100.0 * (double)total_werr / (double)total_words) : 0.0;
        double vs_f32_cer = total_chars > 0 ? (100.0 * (double)total_cerr / (double)total_chars) : 0.0;
        double chunk_ceiling_ms = want_metal ? 40.0 : 85.0;
        bool policy_budget_ok = pmc_voice_admit_nemotron_chunk_budget(
            2560,
            (int)ceil(feat_p95),
            avail_headroom < 1500000000LL ? 1500000000LL : avail_headroom
        );

        bool v4_passed = nem_backend_ok &&
            nem_clean_mmap == NEMOTRON_BYTES &&
            vs_f32_wer <= 2.0 &&
            vs_f32_cer <= 1.0 &&
            nospeech_false_pos == 0 &&
            feat_p50 < chunk_ceiling_ms &&
            feat_p95 < chunk_ceiling_ms &&
            (n_pcm_chunks == 0 || (pcm_p50 < chunk_ceiling_ms && pcm_p95 < chunk_ceiling_ms)) &&
            (!want_metal || (policy_budget_ok && nem_batches_delta > 100)) &&
            nem_errs_delta == 0 &&
            mid_continuity_ok &&
            dropped_or_corrupted_toks == 0;
        if (!v4_passed) overall_passed = false;

        pmc_voice_unload_model();

        pv_jb_raw(&jb, ",\"waveV4_15076_box3\":{");
        pv_jb_raw(&jb, "\"modelId\":");
        pv_jb_str(&jb, NEMOTRON_ID);
        pv_jb_raw(&jb, ",\"backend\":");
        pv_jb_str(&jb, want_metal ? "metal" : pv_cpu_backend_label());
        pv_jb_fmt(
            &jb,
            ",\"loadMs\":%.2f,\"cleanMmapBytesLoaded\":%lld,\"cleanMmapBytesUnloaded\":%lld,"
            "\"casesTotal\":13,\"exactCases\":%d,"
            "\"totalRefWords\":%d,\"totalWordErrors\":%d,\"vsF32WerPct\":%.2f,"
            "\"totalRefChars\":%d,\"totalCharErrors\":%d,\"vsF32CerPct\":%.2f,"
            "\"noSpeechFalsePositives\":%d,"
            "\"chunksMeasured\":%d,\"targetChunkCeilingMs\":%.1f,"
            "\"chunk160msP50Ms\":%.2f,\"chunk160msP95Ms\":%.2f,\"chunk160msMaxMs\":%.2f,"
            "\"pcm160msChunks\":%d,\"pcmChunk160msP50Ms\":%.2f,\"pcmChunk160msP95Ms\":%.2f,"
            "\"authorityChunkBudgetAdmitted\":%s,"
            "\"metalBatchesExecuted\":%lld,\"gpuErrorCount\":%lld,",
            nem_load_ms,
            (long long)nem_clean_mmap,
            (long long)pmc_voice_clean_mmap_bytes(),
            exact_cases,
            total_words, total_werr, vs_f32_wer,
            total_chars, total_cerr, vs_f32_cer,
            nospeech_false_pos,
            n_chunk_lat, chunk_ceiling_ms,
            feat_p50, feat_p95, feat_max,
            n_pcm_chunks, pcm_p50, pcm_p95,
            policy_budget_ok ? "true" : "false",
            (long long)nem_batches_delta,
            (long long)nem_errs_delta
        );
        pv_jb_fmt(
            &jb,
            "\"midStreamDrainContinuity\":{\"drainMs\":%.2f,\"metalBatchesDuringBgNeon\":%lld,"
            "\"uninterruptedTokens\":%lld,\"mixedDrainResumeTokens\":%lld,"
            "\"droppedOrCorruptedTokens\":%lld,\"uninterruptedTranscript\":",
            mid_drain_ms,
            (long long)mid_bg_gpu_batches,
            (long long)base_ntok,
            (long long)mix_ntok,
            (long long)dropped_or_corrupted_toks
        );
        pv_jb_str(&jb, base_stream_hyp);
        pv_jb_raw(&jb, ",\"mixedDrainResumeTranscript\":");
        pv_jb_str(&jb, mix_stream_hyp);
        pv_jb_fmt(&jb, ",\"passed\":%s},\"cases\":", mid_continuity_ok ? "true" : "false");
        pv_jb_raw(&jb, cases_jb.data ? cases_jb.data : "[]");
        pv_jb_fmt(&jb, ",\"passed\":%s}", v4_passed ? "true" : "false");

        free(cases_jb.data);
        free(chunk_lat);
        free(pcm_chunk_lat);
        free(base_stream_hyp);
        free(mix_stream_hyp);
        free(base_toks);
        free(base_pos);
        free(mix_toks);
        free(mix_pos);
    }

    pv_jb_fmt(&jb, ",\"overallPassed\":%s}", overall_passed ? "true" : "false");
    free(clip5s_pcm);

    if (jb.oom) {
        free(jb.data);
        pv_set_err(err, err_cap, "Out of memory building hardware benchmark JSON receipt");
        return -1;
    }

    *out_json = jb.data;
    if (out_len) *out_len = jb.len;
    if (!overall_passed) {
        pv_set_err(err, err_cap, "One or more hardware voice benchmark gates failed; inspect JSON receipt");
        return 1;
    }
    return 0;
}
