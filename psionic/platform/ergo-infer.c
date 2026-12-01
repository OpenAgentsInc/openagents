/* Firm reason: 5 (thin multi-threaded POSIX mmap safetensors runner for Amazon-FMR/Ergo 65-shard 1.1T checkpoint; math matches psionic/lib/ergo/) */
/* psionic-ergo-infer: 64-layer Amazon-FMR/Ergo (1.1T MoE, 55B active, MXFP4+BF16)
 * native multi-threaded inference host.
 *
 * Usage:
 *   psionic-ergo-infer --model-dir ~/ergo_weights --tokens "2,..." --max-new 32 [--threads 128]
 */
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <math.h>
#include <pthread.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

#define ER_LAYERS 64
#define ER_HIDDEN 8192
#define ER_VOCAB 262144
#define ER_Q_HEADS 64
#define ER_KV_HEADS 8
#define ER_HEAD_DIM 128
#define ER_QKV_DIM 10240
#define ER_KV_DIM 1024
#define ER_DENSE_INTER 32768
#define ER_EXPERTS 256
#define ER_TOP_K 8
#define ER_MOE_INTER 4096
#define ER_SHARED_INTER 8192
#define ER_LOCAL_WINDOW 512
#define ER_GLOBAL_EVERY 4
#define ER_RMS_EPS 1e-12
#define ER_ROPE_THETA 1000000.0
#define ER_ROUTED_SCALE 2.8284271247461903
#define ER_MAX_SEQ 2048
#define ER_EOS_TOKEN 1
#define ER_CTRL100_TOKEN 248

static float g_e2m1_lo[256];
static float g_e2m1_hi[256];
static float g_ue8m0[256];
static double g_inv_freq[ER_HEAD_DIM / 2];

static void init_tables(void) {
    static const float lut[8] = {0.0f, 0.5f, 1.0f, 1.5f, 2.0f, 3.0f, 4.0f, 6.0f};
    for (int b = 0; b < 256; b++) {
        int lo = b & 15;
        int hi = b >> 4;
        g_e2m1_lo[b] = (lo & 8) ? -lut[lo & 7] : lut[lo & 7];
        g_e2m1_hi[b] = (hi & 8) ? -lut[hi & 7] : lut[hi & 7];
        g_ue8m0[b] = (b == 0) ? ldexpf(1.0f, -126) : ldexpf(1.0f, b - 127);
    }
    for (int i = 0; i < ER_HEAD_DIM / 2; i++) {
        g_inv_freq[i] = 1.0 / pow(ER_ROPE_THETA, (2.0 * (double)i) / (double)ER_HEAD_DIM);
    }
}

static inline float bf16_to_f32(uint16_t h) {
    uint32_t u = (uint32_t)h << 16;
    float f;
    memcpy(&f, &u, sizeof(f));
    return f;
}

static double now_sec(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (double)ts.tv_sec + (double)ts.tv_nsec * 1e-9;
}

/* ---- Minimal safetensors mmap reader ------------------------------------- */
typedef struct {
    int fd;
    size_t size;
    const uint8_t *base;
    const uint8_t *data;
    char *header;
    size_t header_len;
} Shard;

static bool shard_open(Shard *s, const char *path) {
    memset(s, 0, sizeof(*s));
    s->fd = open(path, O_RDONLY);
    if (s->fd < 0) { perror(path); return false; }
    struct stat st;
    if (fstat(s->fd, &st) < 0) { close(s->fd); return false; }
    s->size = (size_t)st.st_size;
    void *p = mmap(NULL, s->size, PROT_READ, MAP_PRIVATE, s->fd, 0);
    if (p == MAP_FAILED) { perror("mmap"); close(s->fd); return false; }
    s->base = (const uint8_t *)p;
    uint64_t hlen = 0;
    memcpy(&hlen, s->base, 8);
    s->header_len = (size_t)hlen;
    s->header = malloc(s->header_len + 1);
    if (!s->header) return false;
    memcpy(s->header, s->base + 8, s->header_len);
    s->header[s->header_len] = '\0';
    s->data = s->base + 8 + s->header_len;
    return true;
}

static const void *shard_tensor(const Shard *s, const char *name) {
    char key[256];
    snprintf(key, sizeof(key), "\"%s\"", name);
    const char *p = strstr(s->header, key);
    if (!p) { fprintf(stderr, "missing tensor: %s\n", name); exit(1); }
    const char *off = strstr(p, "\"data_offsets\"");
    if (!off) { fprintf(stderr, "missing data_offsets: %s\n", name); exit(1); }
    const char *br = strchr(off, '[');
    if (!br) { fprintf(stderr, "malformed offsets: %s\n", name); exit(1); }
    uint64_t start = strtoull(br + 1, NULL, 10);
    return s->data + start;
}

/* ---- Thread pool for row-parallel matvecs -------------------------------- */
typedef enum { JOB_BF16 = 0, JOB_MXFP4 = 1, JOB_GATE = 2 } JobKind;

typedef struct {
    JobKind kind;
    int rows;
    int cols;
    const void *w;
    const uint8_t *scales;
    const float *x;
    float *out;
} MatJob;

typedef struct {
    pthread_t *threads;
    int nthreads;
    pthread_mutex_t mu;
    pthread_cond_t cv_go;
    pthread_cond_t cv_done;
    MatJob job;
    int epoch;
    int remaining;
    bool shutdown;
} Pool;

static void run_slice(const MatJob *j, int tid, int nthreads) {
    if (j->kind == JOB_BF16) {
        int r0 = (int)((int64_t)j->rows * tid / nthreads);
        int r1 = (int)((int64_t)j->rows * (tid + 1) / nthreads);
        const uint16_t *w = (const uint16_t *)j->w;
        const float *x = j->x;
        int cols = j->cols;
        for (int r = r0; r < r1; r++) {
            const uint16_t *wr = w + (size_t)r * (size_t)cols;
            float sum = 0.0f;
            for (int c = 0; c < cols; c++) {
                sum += bf16_to_f32(wr[c]) * x[c];
            }
            j->out[r] = sum;
        }
    } else if (j->kind == JOB_MXFP4) {
        int r0 = (int)((int64_t)j->rows * tid / nthreads);
        int r1 = (int)((int64_t)j->rows * (tid + 1) / nthreads);
        const uint8_t *packed = (const uint8_t *)j->w;
        const uint8_t *scales = j->scales;
        const float *x = j->x;
        int cols = j->cols;
        int groups = cols / 32;
        for (int r = r0; r < r1; r++) {
            const uint8_t *pr = packed + (size_t)r * (size_t)(cols / 2);
            const uint8_t *sr = scales + (size_t)r * (size_t)groups;
            float total = 0.0f;
            for (int g = 0; g < groups; g++) {
                const uint8_t *pg = pr + (size_t)g * 16;
                const float *xg = x + (size_t)g * 32;
                float acc = 0.0f;
                for (int i = 0; i < 16; i++) {
                    uint8_t b = pg[i];
                    acc += g_e2m1_lo[b] * xg[2 * i] + g_e2m1_hi[b] * xg[2 * i + 1];
                }
                total += acc * g_ue8m0[sr[g]];
            }
            j->out[r] = total;
        }
    } else if (j->kind == JOB_GATE) {
        /* gate_kernel is BF16 [ER_HIDDEN, ER_EXPERTS] ([cols, rows]) */
        int e0 = (int)((int64_t)j->rows * tid / nthreads);
        int e1 = (int)((int64_t)j->rows * (tid + 1) / nthreads);
        const uint16_t *w = (const uint16_t *)j->w;
        const float *x = j->x;
        int hidden = j->cols;
        int experts = j->rows;
        for (int e = e0; e < e1; e++) j->out[e] = 0.0f;
        for (int d = 0; d < hidden; d++) {
            float xd = x[d];
            const uint16_t *wd = w + (size_t)d * (size_t)experts;
            for (int e = e0; e < e1; e++) {
                j->out[e] += bf16_to_f32(wd[e]) * xd;
            }
        }
    }
}

typedef struct { Pool *pool; int tid; } WorkerArg;

static void *worker_main(void *arg) {
    WorkerArg *wa = (WorkerArg *)arg;
    Pool *p = wa->pool;
    int tid = wa->tid;
    int seen = 0;
    for (;;) {
        pthread_mutex_lock(&p->mu);
        while (!p->shutdown && p->epoch == seen) {
            pthread_cond_wait(&p->cv_go, &p->mu);
        }
        if (p->shutdown) {
            pthread_mutex_unlock(&p->mu);
            break;
        }
        seen = p->epoch;
        MatJob job = p->job;
        pthread_mutex_unlock(&p->mu);

        run_slice(&job, tid, p->nthreads);

        pthread_mutex_lock(&p->mu);
        if (--p->remaining == 0) pthread_cond_signal(&p->cv_done);
        pthread_mutex_unlock(&p->mu);
    }
    return NULL;
}

static void pool_init(Pool *p, int nthreads) {
    memset(p, 0, sizeof(*p));
    p->nthreads = nthreads < 1 ? 1 : nthreads;
    pthread_mutex_init(&p->mu, NULL);
    pthread_cond_init(&p->cv_go, NULL);
    pthread_cond_init(&p->cv_done, NULL);
    if (p->nthreads > 1) {
        p->threads = calloc((size_t)p->nthreads, sizeof(pthread_t));
        WorkerArg *args = calloc((size_t)p->nthreads, sizeof(WorkerArg));
        for (int i = 1; i < p->nthreads; i++) {
            args[i].pool = p;
            args[i].tid = i;
            pthread_create(&p->threads[i], NULL, worker_main, &args[i]);
        }
    }
}

static void pool_run(Pool *p, MatJob job) {
    if (p->nthreads <= 1) {
        run_slice(&job, 0, 1);
        return;
    }
    pthread_mutex_lock(&p->mu);
    p->job = job;
    p->remaining = p->nthreads - 1;
    p->epoch++;
    pthread_cond_broadcast(&p->cv_go);
    pthread_mutex_unlock(&p->mu);

    run_slice(&job, 0, p->nthreads);

    pthread_mutex_lock(&p->mu);
    while (p->remaining > 0) pthread_cond_wait(&p->cv_done, &p->mu);
    pthread_mutex_unlock(&p->mu);
}

/* ---- Ergo math primitives ------------------------------------------------ */
static void rms_norm(const float *x, const float *w, float *out, int n) {
    double sum = 0.0;
    for (int i = 0; i < n; i++) { double v = (double)x[i]; sum += v * v; }
    double inv = 1.0 / sqrt(sum / (double)n + ER_RMS_EPS);
    for (int i = 0; i < n; i++) out[i] = (float)((double)x[i] * inv * (double)w[i]);
}

static void residual_gate(const float *branch, const float *resid, const float *w, float *out, int n) {
    for (int i = 0; i < n; i++) {
        double wi = (double)w[i];
        double bg = (wi >= 0.0) ? (1.0 / (1.0 + exp(-wi))) : (exp(wi) / (1.0 + exp(wi)));
        double sp = (wi > 40.0) ? wi : ((wi < -40.0) ? exp(wi) : log1p(exp(wi)));
        double rg = sqrt(1.0 + bg) * exp(-0.5 * sp);
        out[i] = (float)(bg * (double)branch[i] + rg * (double)resid[i]);
    }
}

static void rope_interleaved(float *v, int pos) {
    for (int i = 0; i < ER_HEAD_DIM / 2; i++) {
        double ang = (double)pos * g_inv_freq[i];
        double c = cos(ang), s = sin(ang);
        double x0 = (double)v[2 * i], x1 = (double)v[2 * i + 1];
        v[2 * i] = (float)(x0 * c - x1 * s);
        v[2 * i + 1] = (float)(x0 * s + x1 * c);
    }
}

typedef struct {
    const float *attn_norm;
    const uint16_t *wqkv;
    const float *q_norm;
    const float *k_norm;
    const uint16_t *wo;
    const float *post_attn_norm;
    const float *post_attn_resid;
    const float *ffn_norm;
    const float *post_ffn_norm;
    const float *post_ffn_resid;
    /* Layer 0 dense */
    const uint16_t *dense_up;
    const uint16_t *dense_down;
    /* Layers 1..63 MoE */
    const uint16_t *gate_kernel;
    const float *router_bias;
    const uint8_t *up_proj;
    const uint8_t *up_proj_scale;
    const uint8_t *down_proj;
    const uint8_t *down_proj_scale;
    const float *expert_out_norm;
    const uint16_t *shared_up;
    const uint16_t *shared_down;
    const float *shared_out_norm;
} LayerW;

static void route_topk8(const float *logits, const float *bias, int ids[ER_TOP_K], float weights[ER_TOP_K]) {
    double scores[ER_EXPERTS], ranked[ER_EXPERTS];
    bool used[ER_EXPERTS];
    for (int i = 0; i < ER_EXPERTS; i++) {
        double z = (double)logits[i];
        double s = (z >= 0.0) ? (1.0 / (1.0 + exp(-z))) : (exp(z) / (1.0 + exp(z)));
        scores[i] = s;
        ranked[i] = s + (double)bias[i];
        used[i] = false;
    }
    double denom = 1e-20;
    for (int k = 0; k < ER_TOP_K; k++) {
        int best = -1;
        double best_v = -1e300;
        for (int i = 0; i < ER_EXPERTS; i++) {
            if (!used[i] && ranked[i] > best_v) { best_v = ranked[i]; best = i; }
        }
        used[best] = true;
        ids[k] = best;
        denom += scores[best];
    }
    for (int k = 0; k < ER_TOP_K; k++) {
        weights[k] = (float)((scores[ids[k]] / denom) * ER_ROUTED_SCALE);
    }
}

int main(int argc, char **argv) {
    const char *model_dir = NULL;
    const char *tokens_str = "2";
    int max_new = 16;
    int num_layers = ER_LAYERS;
    int nthreads = (int)sysconf(_SC_NPROCESSORS_ONLN);

    for (int i = 1; i < argc; i++) {
        if (strcmp(argv[i], "--model-dir") == 0 && i + 1 < argc) model_dir = argv[++i];
        else if (strcmp(argv[i], "--tokens") == 0 && i + 1 < argc) tokens_str = argv[++i];
        else if (strcmp(argv[i], "--max-new") == 0 && i + 1 < argc) max_new = atoi(argv[++i]);
        else if (strcmp(argv[i], "--num-layers") == 0 && i + 1 < argc) num_layers = atoi(argv[++i]);
        else if (strcmp(argv[i], "--threads") == 0 && i + 1 < argc) nthreads = atoi(argv[++i]);
    }
    if (!model_dir || num_layers < 1 || num_layers > ER_LAYERS) {
        fprintf(stderr, "usage: psionic-ergo-infer --model-dir DIR --tokens ID,ID,... --max-new N [--num-layers 1..64] [--threads N]\n");
        return 2;
    }

    init_tables();
    Pool pool;
    pool_init(&pool, nthreads);

    /* Parse prompt tokens */
    int prompt[1024];
    int n_prompt = 0;
    {
        char *dup = strdup(tokens_str);
        for (char *tok = strtok(dup, ","); tok && n_prompt < 1024; tok = strtok(NULL, ",")) {
            prompt[n_prompt++] = atoi(tok);
        }
        free(dup);
    }

    double t_load0 = now_sec();
    Shard shards[65];
    int n_shards = num_layers + 1;
    for (int i = 0; i < n_shards; i++) {
        char path[512];
        snprintf(path, sizeof(path), "%s/model-%05d-of-00065.safetensors", model_dir, i + 1);
        if (!shard_open(&shards[i], path)) return 1;
    }

    const float *tok_emb = (const float *)shard_tensor(&shards[0], "tok_embeddings.weight");
    const float *final_norm = (const float *)shard_tensor(&shards[0], "norm.weight");
    const uint16_t *lm_head = (const uint16_t *)shard_tensor(&shards[0], "output.weight");

    LayerW lw[ER_LAYERS];
    for (int l = 0; l < num_layers; l++) {
        const Shard *s = &shards[l + 1];
        char nm[128];
        #define GET(field, fmt) do { snprintf(nm, sizeof(nm), fmt, l); lw[l].field = shard_tensor(s, nm); } while (0)
        GET(attn_norm, "layers.%d.attention_norm.weight");
        GET(wqkv, "layers.%d.attention.wqkv.weight");
        GET(q_norm, "layers.%d.attention.q_norm.weight");
        GET(k_norm, "layers.%d.attention.k_norm.weight");
        GET(wo, "layers.%d.attention.wo.weight");
        GET(post_attn_norm, "layers.%d.post_attention_norm.weight");
        GET(post_attn_resid, "layers.%d.post_attention_residual.scale");
        GET(ffn_norm, "layers.%d.ffn_norm.weight");
        GET(post_ffn_norm, "layers.%d.post_ffn_norm.weight");
        GET(post_ffn_resid, "layers.%d.post_ffn_residual.scale");
        if (l == 0) {
            GET(dense_up, "layers.%d.feed_forward.up.weight");
            GET(dense_down, "layers.%d.feed_forward.down.weight");
        } else {
            GET(gate_kernel, "layers.%d.feed_forward.gate_kernel");
            GET(router_bias, "layers.%d.feed_forward.router_bias");
            GET(up_proj, "layers.%d.feed_forward.up_proj");
            GET(up_proj_scale, "layers.%d.feed_forward.up_proj_scale");
            GET(down_proj, "layers.%d.feed_forward.down_proj");
            GET(down_proj_scale, "layers.%d.feed_forward.down_proj_scale");
            GET(expert_out_norm, "layers.%d.feed_forward.expert_output_norm.scale");
            GET(shared_up, "layers.%d.feed_forward.shared_up_proj");
            GET(shared_down, "layers.%d.feed_forward.shared_down_proj");
            GET(shared_out_norm, "layers.%d.feed_forward.shared_expert_output_norm.scale");
        }
        #undef GET
    }
    fprintf(stderr, "[ergo] mapped %d shards (%d layers) in %.2f s using %d threads\n", n_shards, num_layers, now_sec() - t_load0, nthreads);

    /* Allocate KV cache and scratch buffers */
    float *k_cache = calloc((size_t)ER_LAYERS * ER_MAX_SEQ * ER_KV_DIM, sizeof(float));
    float *v_cache = calloc((size_t)ER_LAYERS * ER_MAX_SEQ * ER_KV_DIM, sizeof(float));
    float *x = malloc(ER_HIDDEN * sizeof(float));
    float *normed = malloc(ER_HIDDEN * sizeof(float));
    float *qkv = malloc(ER_QKV_DIM * sizeof(float));
    float *attn_out = malloc(ER_HIDDEN * sizeof(float));
    float *proj = malloc(ER_HIDDEN * sizeof(float));
    float *post = malloc(ER_HIDDEN * sizeof(float));
    float *ffn_mid = malloc(ER_DENSE_INTER * sizeof(float));
    float *ex_out = malloc(ER_HIDDEN * sizeof(float));
    float *moe_sum = malloc(ER_HIDDEN * sizeof(float));
    float *logits = malloc(ER_VOCAB * sizeof(float));
    double *scores = malloc(ER_MAX_SEQ * sizeof(double));

    int cur_tok = prompt[0];
    int total_steps = n_prompt + max_new - 1;
    double t_gen0 = 0.0;
    int generated = 0;

    for (int pos = 0; pos < total_steps && pos < ER_MAX_SEQ; pos++) {
        double t_step0 = now_sec();
        memcpy(x, tok_emb + (size_t)cur_tok * ER_HIDDEN, ER_HIDDEN * sizeof(float));

        for (int l = 0; l < num_layers; l++) {
            const LayerW *w = &lw[l];
            bool is_global = ((l + 1) % ER_GLOBAL_EVERY) == 0;

            /* Attention */
            rms_norm(x, w->attn_norm, normed, ER_HIDDEN);
            pool_run(&pool, (MatJob){JOB_BF16, ER_QKV_DIM, ER_HIDDEN, w->wqkv, NULL, normed, qkv});

            float *q = qkv;
            float *k = qkv + ER_HIDDEN;
            float *v = qkv + ER_HIDDEN + ER_KV_DIM;

            for (int h = 0; h < ER_Q_HEADS; h++) {
                float *qh = q + h * ER_HEAD_DIM;
                rms_norm(qh, w->q_norm, qh, ER_HEAD_DIM);
                if (!is_global) rope_interleaved(qh, pos);
            }
            for (int h = 0; h < ER_KV_HEADS; h++) {
                float *kh = k + h * ER_HEAD_DIM;
                rms_norm(kh, w->k_norm, kh, ER_HEAD_DIM);
                if (!is_global) rope_interleaved(kh, pos);
            }

            size_t l_off = (size_t)l * ER_MAX_SEQ * ER_KV_DIM;
            memcpy(k_cache + l_off + (size_t)pos * ER_KV_DIM, k, ER_KV_DIM * sizeof(float));
            memcpy(v_cache + l_off + (size_t)pos * ER_KV_DIM, v, ER_KV_DIM * sizeof(float));

            int start = (!is_global && pos + 1 > ER_LOCAL_WINDOW) ? (pos + 1 - ER_LOCAL_WINDOW) : 0;
            int span = pos + 1 - start;
            double scale = 1.0 / sqrt((double)ER_HEAD_DIM);
            int group = ER_Q_HEADS / ER_KV_HEADS;

            for (int qh = 0; qh < ER_Q_HEADS; qh++) {
                int kvh = qh / group;
                const float *qp = q + qh * ER_HEAD_DIM;
                double max_s = -1e300;
                for (int t = 0; t < span; t++) {
                    const float *kp = k_cache + l_off + (size_t)(start + t) * ER_KV_DIM + kvh * ER_HEAD_DIM;
                    double dot = 0.0;
                    for (int d = 0; d < ER_HEAD_DIM; d++) dot += (double)qp[d] * (double)kp[d];
                    double s = dot * scale;
                    scores[t] = s;
                    if (s > max_s) max_s = s;
                }
                double denom = 0.0;
                for (int t = 0; t < span; t++) { scores[t] = exp(scores[t] - max_s); denom += scores[t]; }
                double inv_d = 1.0 / denom;
                float *op = attn_out + qh * ER_HEAD_DIM;
                memset(op, 0, ER_HEAD_DIM * sizeof(float));
                for (int t = 0; t < span; t++) {
                    float wt = (float)(scores[t] * inv_d);
                    const float *vp = v_cache + l_off + (size_t)(start + t) * ER_KV_DIM + kvh * ER_HEAD_DIM;
                    for (int d = 0; d < ER_HEAD_DIM; d++) op[d] += wt * vp[d];
                }
            }

            pool_run(&pool, (MatJob){JOB_BF16, ER_HIDDEN, ER_HIDDEN, w->wo, NULL, attn_out, proj});
            rms_norm(proj, w->post_attn_norm, post, ER_HIDDEN);
            residual_gate(post, x, w->post_attn_resid, x, ER_HIDDEN);

            /* FFN / MoE */
            rms_norm(x, w->ffn_norm, normed, ER_HIDDEN);
            if (l == 0) {
                pool_run(&pool, (MatJob){JOB_BF16, ER_DENSE_INTER, ER_HIDDEN, w->dense_up, NULL, normed, ffn_mid});
                for (int i = 0; i < ER_DENSE_INTER; i++) ffn_mid[i] = ffn_mid[i] > 0.0f ? ffn_mid[i] * ffn_mid[i] : 0.0f;
                pool_run(&pool, (MatJob){JOB_BF16, ER_HIDDEN, ER_DENSE_INTER, w->dense_down, NULL, ffn_mid, proj});
            } else {
                float r_logits[ER_EXPERTS];
                pool_run(&pool, (MatJob){JOB_GATE, ER_EXPERTS, ER_HIDDEN, w->gate_kernel, NULL, normed, r_logits});
                int ids[ER_TOP_K];
                float r_weights[ER_TOP_K];
                route_topk8(r_logits, w->router_bias, ids, r_weights);

                /* Shared expert (checkpoint stores shared_up_proj & shared_down_proj as [in, out]) */
                pool_run(&pool, (MatJob){JOB_GATE, ER_SHARED_INTER, ER_HIDDEN, w->shared_up, NULL, normed, ffn_mid});
                for (int i = 0; i < ER_SHARED_INTER; i++) ffn_mid[i] = ffn_mid[i] > 0.0f ? ffn_mid[i] * ffn_mid[i] : 0.0f;
                pool_run(&pool, (MatJob){JOB_GATE, ER_HIDDEN, ER_SHARED_INTER, w->shared_down, NULL, ffn_mid, moe_sum});
                rms_norm(moe_sum, w->shared_out_norm, moe_sum, ER_HIDDEN);

                /* 8 routed MXFP4 experts */
                for (int k = 0; k < ER_TOP_K; k++) {
                    int e = ids[k];
                    const uint8_t *up_p = w->up_proj + (size_t)e * ER_MOE_INTER * (ER_HIDDEN / 2);
                    const uint8_t *up_s = w->up_proj_scale + (size_t)e * ER_MOE_INTER * (ER_HIDDEN / 32);
                    const uint8_t *dn_p = w->down_proj + (size_t)e * ER_HIDDEN * (ER_MOE_INTER / 2);
                    const uint8_t *dn_s = w->down_proj_scale + (size_t)e * ER_HIDDEN * (ER_MOE_INTER / 32);
                    const float *enw = w->expert_out_norm + (size_t)e * ER_HIDDEN;

                    pool_run(&pool, (MatJob){JOB_MXFP4, ER_MOE_INTER, ER_HIDDEN, up_p, up_s, normed, ffn_mid});
                    for (int i = 0; i < ER_MOE_INTER; i++) ffn_mid[i] = ffn_mid[i] > 0.0f ? ffn_mid[i] * ffn_mid[i] : 0.0f;
                    pool_run(&pool, (MatJob){JOB_MXFP4, ER_HIDDEN, ER_MOE_INTER, dn_p, dn_s, ffn_mid, ex_out});
                    rms_norm(ex_out, enw, ex_out, ER_HIDDEN);

                    float wt = r_weights[k];
                    for (int i = 0; i < ER_HIDDEN; i++) moe_sum[i] += wt * ex_out[i];
                }
                memcpy(proj, moe_sum, ER_HIDDEN * sizeof(float));
            }

            rms_norm(proj, w->post_ffn_norm, post, ER_HIDDEN);
            residual_gate(post, x, w->post_ffn_resid, x, ER_HIDDEN);
        }

        if (pos + 1 < n_prompt) {
            cur_tok = prompt[pos + 1];
            fprintf(stderr, "[ergo] prefill pos=%d/%d (%.2f s)\n", pos + 1, n_prompt, now_sec() - t_step0);
            continue;
        }

        /* Readout logits & greedy argmax */
        rms_norm(x, final_norm, normed, ER_HIDDEN);
        pool_run(&pool, (MatJob){JOB_BF16, ER_VOCAB, ER_HIDDEN, lm_head, NULL, normed, logits});
        int next_tok = 0;
        float best = logits[0];
        for (int v = 1; v < ER_VOCAB; v++) {
            if (logits[v] > best) { best = logits[v]; next_tok = v; }
        }
        if (generated == 0) t_gen0 = now_sec();
        generated++;
        double dt = now_sec() - t_step0;
        printf("TOKEN %d %.3f\n", next_tok, dt);
        fflush(stdout);
        if (next_tok == ER_EOS_TOKEN || next_tok == ER_CTRL100_TOKEN) break;
        cur_tok = next_tok;
    }

    if (generated > 1) {
        double dt = now_sec() - t_gen0;
        fprintf(stderr, "[ergo] generated %d tokens (%.2f s, %.2f tok/s after first token)\n",
                generated, dt, (double)(generated - 1) / dt);
    }
    return 0;
}
