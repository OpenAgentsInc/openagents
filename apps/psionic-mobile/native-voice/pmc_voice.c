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

/* ============================================================================
   3. `#authority` Policy, FSM & Dictation Cleanup Wrappers
   ============================================================================ */

bool pmc_voice_admit_download_url(bool is_debug, const char *url) {
    if (!url) return false;
    return vmp_admit_download_url(is_debug, pv_str(url)) ? true : false;
}

bool pmc_voice_admit_model_pin(const char *model_id, const char *sha256_hex, int64_t byte_len) {
    if (!model_id || !sha256_hex) return false;
    return vmp_admit_model_pin(pv_str(model_id), pv_str(sha256_hex), byte_len) ? true : false;
}

bool pmc_voice_admit_jetsam_headroom(
    int64_t avail_bytes,
    int64_t planned_dirty_bytes,
    int64_t min_reserve_bytes
) {
    return vmp_admit_jetsam_headroom(avail_bytes, planned_dirty_bytes, min_reserve_bytes) ? true : false;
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

bool pmc_voice_surface_locked(const char *token) {
    if (!token) return false;
    return dcl_surface_locked(pv_str(token)) ? true : false;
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
    size_t raw_n = strlen(raw);
    size_t cap = raw_n * 4 + 4096;
    uint8_t *buf = (uint8_t *)malloc(cap);
    if (!buf) return -1;

    int64_t written = dcl_clean_dictation(
        (coax_string){raw, (int64_t)raw_n},
        (int64_t)style_mode,
        pv_str(paths),
        (coax_v_u8){buf, (int64_t)(cap - 1)}
    );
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

static pthread_mutex_t g_whisper_mu     = PTHREAD_MUTEX_INITIALIZER;
static PvWhisperModel *g_whisper        = NULL;
static char            g_loaded_id[96]  = "";
static char            g_backend_id[32] = "none";
static _Atomic int64_t g_mmap_bytes     = 0;
static _Atomic int64_t g_bg_drain_count = 0;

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
        pv_set_err(err, err_cap, "Invalid Whisper model load arguments");
        return -1;
    }
    if (!pmc_voice_admit_model_pin(model_id, sha256_hex, byte_len)) {
        pv_set_err(err, err_cap, "#authority rejected voice model pin for %s", model_id);
        return -1;
    }

    double t0 = pv_now_ms();
    pthread_mutex_lock(&g_whisper_mu);

    if (g_whisper != NULL &&
        strcmp(g_whisper->model_id, model_id) == 0 &&
        strcmp(g_whisper->file_path, model_file_path) == 0 &&
        (int64_t)g_whisper->mmap_bytes == byte_len) {
        pthread_mutex_unlock(&g_whisper_mu);
        return 0;
    }

    if (g_whisper != NULL) {
        pv_destroy_whisper_model(g_whisper);
        g_whisper = NULL;
        g_loaded_id[0] = '\0';
        snprintf(g_backend_id, sizeof(g_backend_id), "%s", "none");
        atomic_store(&g_mmap_bytes, 0);
    }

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

    int64_t avail = avail_headroom_bytes > 0
        ? avail_headroom_bytes
        : pmc_voice_sample_avail_headroom_bytes();
    int64_t planned_dirty = (wm->net.weights + wm->net.work.total) * (int64_t)sizeof(float);
    if (!pmc_voice_admit_jetsam_headroom(avail, planned_dirty, PV_MIN_RESERVE_BYTES)) {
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
#if defined(__aarch64__) || defined(__ARM_NEON) || defined(__ARM_NEON__)
    snprintf(wm->backend_id, sizeof(wm->backend_id), "%s", "neon");
#else
    snprintf(wm->backend_id, sizeof(wm->backend_id), "%s", "cpu");
#endif

    g_whisper = wm;
    snprintf(g_loaded_id, sizeof(g_loaded_id), "%s", wm->model_id);
    snprintf(g_backend_id, sizeof(g_backend_id), "%s", wm->backend_id);
    atomic_store(&g_mmap_bytes, (int64_t)wm->mmap_bytes);

    double elapsed = pv_now_ms() - t0;
    pthread_mutex_unlock(&g_whisper_mu);

    if (out_load_ms) *out_load_ms = elapsed;
    return 0;
}

void pmc_voice_unload_model(void) {
    pthread_mutex_lock(&g_whisper_mu);
    if (g_whisper != NULL) {
        pv_destroy_whisper_model(g_whisper);
        g_whisper = NULL;
    }
    g_loaded_id[0] = '\0';
    snprintf(g_backend_id, sizeof(g_backend_id), "%s", "none");
    atomic_store(&g_mmap_bytes, 0);
    pthread_mutex_unlock(&g_whisper_mu);
}

bool pmc_voice_is_model_loaded(void) {
    return atomic_load(&g_mmap_bytes) > 0;
}

const char *pmc_voice_loaded_model_id(void) {
    return g_loaded_id;
}

const char *pmc_voice_active_backend_id(void) {
    return g_backend_id;
}

int64_t pmc_voice_clean_mmap_bytes(void) {
    return atomic_load(&g_mmap_bytes);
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
    if (jb->oom) return;
    char tmp[128];
    va_list ap;
    va_start(ap, fmt);
    int n = vsnprintf(tmp, sizeof(tmp), fmt, ap);
    va_end(ap);
    if (n <= 0) return;
    size_t un = (size_t)n < sizeof(tmp) ? (size_t)n : sizeof(tmp) - 1;
    pv_jb_reserve(jb, un);
    if (jb->oom) return;
    memcpy(jb->data + jb->len, tmp, un);
    jb->len += un;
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
    pmc_voice_clear();
}

int64_t pmc_voice_notify_background_drain(double max_wait_ms) {
    uint64_t cur = atomic_load(&g_current_epoch);
    if (cur > 0) {
        pmc_voice_cancel(cur);
    } else {
        pmc_voice_clear();
    }

    double deadline = pv_now_ms() + (max_wait_ms > 0.0 ? max_wait_ms : 0.0);
    for (;;) {
        if (pthread_mutex_trylock(&g_whisper_mu) == 0) {
            if (g_whisper != NULL && g_whisper->work != NULL && g_whisper->net.work.total > 0) {
                pv_secure_zero(g_whisper->work, (size_t)g_whisper->net.work.total * sizeof(float));
            }
            pthread_mutex_unlock(&g_whisper_mu);
            break;
        }
        if (pv_now_ms() >= deadline) break;
        struct timespec req = {0, 2000000L}; /* 2 ms */
        nanosleep(&req, NULL);
    }

    return atomic_fetch_add(&g_bg_drain_count, 1) + 1;
}

int pmc_voice_poll_partial_json(uint64_t epoch, char **out_json, size_t *out_len) {
    if (!out_json) return -1;
    *out_json = NULL;
    if (out_len) *out_len = 0;

    char *tentative = NULL;
    if (pmc_voice_epoch_admit(epoch, atomic_load(&g_current_epoch), atomic_load(&g_cancelled_epoch))) {
        float *win_pcm = NULL;
        size_t win_n = 0;
        char lang[32] = "en";
        char *words = NULL;
        char *paths = NULL;
        int64_t peak_rms = 0;

        pthread_mutex_lock(&g_audio_mu);
        if (g_audio != NULL && g_audio->utterance_active && g_audio->utterance_count >= 8000) {
            peak_rms = g_audio->peak_rms_q15;
            if (pmc_voice_level_gate_admit(peak_rms, 120)) {
                size_t max_win = 8U * PV_TARGET_RATE_HZ; /* trailing 8 s window */
                size_t total = g_audio->utterance_count;
                size_t off = (total > max_win) ? (total - max_win) : 0;
                win_n = total - off;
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
                if (g_whisper != NULL &&
                    pv_run_whisper_locked(g_whisper, win_pcm, win_n, lang, words, true, &raw, NULL, 0) == 0 &&
                    raw != NULL) {
                    if (pmc_voice_epoch_admit(epoch, atomic_load(&g_current_epoch), atomic_load(&g_cancelled_epoch))) {
                        if (pmc_voice_clean_text(raw, PMC_VOICE_STYLE_CODE, paths, &tentative, NULL) != 0) {
                            tentative = pv_strdup_safe(raw);
                        }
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
    pv_jb_fmt(&jb, "{\"epoch\":%llu,\"stable\":\"\",", (unsigned long long)epoch);
    pv_jb_raw(&jb, "\"tentative\":");
    pv_jb_str(&jb, tentative ? tentative : "");
    pv_jb_raw(&jb, "}");
    if (tentative) pmc_voice_free_string(tentative);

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
    pv_jb_fmt(
        &jb,
        ",\"silentSkipped\":%s,\"cappedAt60s\":%s,\"cancelled\":%s}",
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

    const char *fallback_model = (external_model_id && external_model_id[0] != '\0')
        ? external_model_id
        : (g_loaded_id[0] != '\0' ? g_loaded_id : "none");
    const char *fallback_backend = (external_backend && external_backend[0] != '\0')
        ? external_backend
        : g_backend_id;

    /* 1. Check #authority epoch fence prior to touching capture/decode state. */
    if (!pmc_voice_epoch_admit(epoch, atomic_load(&g_current_epoch), atomic_load(&g_cancelled_epoch))) {
        pmc_voice_clear();
        return pv_emit_finish_json(
            epoch, style_mode, "", "", 0, 0.0,
            fallback_model, fallback_backend,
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
    char *raw_str = NULL;
    char active_model[96];
    char active_backend[32];
    snprintf(active_model, sizeof(active_model), "%s", fallback_model);
    snprintf(active_backend, sizeof(active_backend), "%s", fallback_backend);

    /* 3. Whisper decode path vs external AppleOnDeviceSpeechBootstrap transcript path. */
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
                active_model, active_backend,
                true, capped, false, out_json, out_len
            );
        }

        double t0 = pv_now_ms();
        pthread_mutex_lock(&g_whisper_mu);
        if (g_whisper == NULL) {
            pthread_mutex_unlock(&g_whisper_mu);
            if (pcm_snap) {
                pv_secure_zero(pcm_snap, samples_n * sizeof(float));
                free(pcm_snap);
            }
            pv_free_secret_str(&words);
            pv_free_secret_str(&paths);
            pmc_voice_clear();
            pv_set_err(err, err_cap, "No Whisper model loaded for transcription");
            return -1;
        }
        snprintf(active_model, sizeof(active_model), "%s", g_whisper->model_id);
        snprintf(active_backend, sizeof(active_backend), "%s", g_whisper->backend_id);
        int w_rc = pv_run_whisper_locked(
            g_whisper, pcm_snap, samples_n, lang, words, false, &raw_str, err, err_cap
        );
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
                active_model, active_backend,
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
                active_model, active_backend,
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
                active_model, active_backend,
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

    /* 5. Zeroize all PCM, pre-roll & Whisper activation scratch BEFORE returning! */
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
