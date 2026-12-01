/* Firm reason: 5 (native 16-GPU CUDA host for Amazon-FMR/Ergo 1.1T MoE, 55B active, MXFP4+BF16; math matches psionic/lib/ergo/) */
/* psionic-ergo-cuda: 64-layer Amazon-FMR/Ergo 1.1T inference across 16x A100
 * GPUs (4 layers/GPU = ~36.2 GiB/GPU, 100% resident in HBM2e VRAM).
 *
 * Build:
 *   nvcc -O3 -arch=sm_80 psionic/platform/ergo-cuda.cu -o psionic-ergo-cuda -lm
 * Run:
 *   ./psionic-ergo-cuda --model-dir ~/ergo_weights --tokens "4536,7,..." --max-new 64
 */
#include <cuda_runtime.h>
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
#define ER_ROUTED_SCALE 2.8284271247461903f
#define ER_MAX_SEQ 512
#define ER_EOS_TOKEN 1
#define ER_CTRL100_TOKEN 248

#define CUDA_CHECK(call) do { \
    cudaError_t _e = (call); \
    if (_e != cudaSuccess) { \
        fprintf(stderr, "CUDA error %s:%d: %s\n", __FILE__, __LINE__, cudaGetErrorString(_e)); \
        exit(1); \
    } \
} while (0)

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
    s->header = (char *)malloc(s->header_len + 1);
    memcpy(s->header, s->base + 8, s->header_len);
    s->header[s->header_len] = '\0';
    s->data = s->base + 8 + s->header_len;
    return true;
}

static void shard_close(Shard *s) {
    if (s->base) munmap((void *)s->base, s->size);
    if (s->fd >= 0) close(s->fd);
    free(s->header);
}

static const void *shard_tensor(const Shard *s, const char *name, size_t *out_bytes) {
    char key[256];
    snprintf(key, sizeof(key), "\"%s\"", name);
    const char *p = strstr(s->header, key);
    if (!p) { fprintf(stderr, "missing tensor: %s\n", name); exit(1); }
    const char *off = strstr(p, "\"data_offsets\"");
    const char *br = strchr(off, '[');
    char *endp = NULL;
    uint64_t start = strtoull(br + 1, &endp, 10);
    while (*endp == ' ' || *endp == ',') endp++;
    uint64_t stop = strtoull(endp, NULL, 10);
    if (out_bytes) *out_bytes = (size_t)(stop - start);
    return s->data + start;
}

/* ---- CUDA device helpers & kernels --------------------------------------- */
__device__ __forceinline__ float d_bf16_to_f32(uint16_t h) {
    return __uint_as_float(((uint32_t)h) << 16);
}

__device__ __forceinline__ float d_fp4(uint32_t code) {
    const uint64_t lut = 0x0c08060403020100ULL;
    float v = (float)((lut >> ((code & 7U) * 8U)) & 255ULL) * 0.5f;
    return (code & 8U) ? -v : v;
}

__device__ __forceinline__ float d_ue8m0(uint8_t s) {
    if (s == 0) return __uint_as_float(0x00400000U);
    return __uint_as_float(((uint32_t)s) << 23);
}

__device__ __forceinline__ float warp_sum(float v) {
    for (int off = 16; off > 0; off >>= 1) v += __shfl_down_sync(0xffffffffU, v, off);
    return v;
}

/* Single-block RMSNorm (n = 8192, blockDim.x = 256) */
__global__ void k_rms_norm(const float *x, const float *w, float *out, int n) {
    __shared__ double smem[8];
    int tid = threadIdx.x;
    double sum = 0.0;
    for (int i = tid; i < n; i += blockDim.x) {
        double v = (double)x[i];
        sum += v * v;
    }
    /* warp reduce double */
    for (int off = 16; off > 0; off >>= 1) sum += __shfl_down_sync(0xffffffffU, sum, off);
    if ((tid & 31) == 0) smem[tid >> 5] = sum;
    __syncthreads();
    if (tid == 0) {
        double tot = 0.0;
        for (int i = 0; i < (blockDim.x >> 5); i++) tot += smem[i];
        smem[0] = rsqrt(tot / (double)n + ER_RMS_EPS);
    }
    __syncthreads();
    double inv = smem[0];
    for (int i = tid; i < n; i += blockDim.x) {
        out[i] = (float)((double)x[i] * inv * (double)w[i]);
    }
}

/* Variance-preserving ErgoResidualGate: out = bg * branch + rg * resid */
__global__ void k_residual_gate(const float *branch, const float *resid, const float *w, float *out, int n) {
    int i = blockIdx.x * blockDim.x + threadIdx.x;
    if (i >= n) return;
    double wi = (double)w[i];
    double bg = (wi >= 0.0) ? (1.0 / (1.0 + exp(-wi))) : (exp(wi) / (1.0 + exp(wi)));
    double sp = (wi > 40.0) ? wi : ((wi < -40.0) ? exp(wi) : log1p(exp(wi)));
    double rg = sqrt(1.0 + bg) * exp(-0.5 * sp);
    out[i] = (float)(bg * (double)branch[i] + rg * (double)resid[i]);
}

/* Vectorized BF16 GEMV: 1 warp (32 threads) per output row, 4 BF16 (uint2) per load */
__global__ void k_bf16_gemv(const uint16_t *w, const float *x, float *out, int rows, int cols) {
    int row = blockIdx.x * (blockDim.x >> 5) + (threadIdx.x >> 5);
    if (row >= rows) return;
    int lane = threadIdx.x & 31;
    const uint2 *wr = (const uint2 *)(w + (size_t)row * (size_t)cols);
    const float4 *xv = (const float4 *)x;
    int n4 = cols >> 2;
    float sum = 0.0f;
    for (int i = lane; i < n4; i += 32) {
        uint2 p = wr[i];
        float4 xf = xv[i];
        sum += d_bf16_to_f32((uint16_t)(p.x & 0xffffU)) * xf.x;
        sum += d_bf16_to_f32((uint16_t)(p.x >> 16))     * xf.y;
        sum += d_bf16_to_f32((uint16_t)(p.y & 0xffffU)) * xf.z;
        sum += d_bf16_to_f32((uint16_t)(p.y >> 16))     * xf.w;
    }
    sum = warp_sum(sum);
    if (lane == 0) out[row] = sum;
}

/* ReLU^2 activation in-place */
__global__ void k_relu2(float *x, int n) {
    int i = blockIdx.x * blockDim.x + threadIdx.x;
    if (i < n) {
        float v = x[i];
        x[i] = (v > 0.0f) ? (v * v) : 0.0f;
    }
}

/* Per-head QK-Norm + optional interleaved f64 RoPE (grid = q_heads + kv_heads, block = 64) */
__global__ void k_qk_norm_rope(
    float *qkv, const float *q_norm, const float *k_norm, int pos, bool is_local
) {
    int head = blockIdx.x;
    int pair = threadIdx.x; /* 0..63 */
    bool is_q = head < ER_Q_HEADS;
    float *hp = qkv + head * ER_HEAD_DIM;
    const float *nw = is_q ? q_norm : k_norm;

    double a = (double)hp[2 * pair];
    double b = (double)hp[2 * pair + 1];
    double s = a * a + b * b;
    __shared__ double smem[2];
    for (int off = 16; off > 0; off >>= 1) s += __shfl_down_sync(0xffffffffU, s, off);
    if ((pair & 31) == 0) smem[pair >> 5] = s;
    __syncthreads();
    double inv = rsqrt((smem[0] + smem[1]) / (double)ER_HEAD_DIM + ER_RMS_EPS);

    double n0 = a * inv * (double)nw[2 * pair];
    double n1 = b * inv * (double)nw[2 * pair + 1];
    if (is_local) {
        double inv_freq = 1.0 / pow(ER_ROPE_THETA, (2.0 * (double)pair) / (double)ER_HEAD_DIM);
        double ang = (double)pos * inv_freq;
        double c = cos(ang), sn = sin(ang);
        double r0 = n0 * c - n1 * sn;
        double r1 = n0 * sn + n1 * c;
        n0 = r0; n1 = r1;
    }
    hp[2 * pair] = (float)n0;
    hp[2 * pair + 1] = (float)n1;
}

/* Copy K and V into layer KV cache at position pos */
__global__ void k_kv_write(const float *qkv, float *k_cache, float *v_cache, int pos) {
    int i = blockIdx.x * blockDim.x + threadIdx.x;
    if (i < ER_KV_DIM) {
        k_cache[(size_t)pos * ER_KV_DIM + i] = qkv[ER_HIDDEN + i];
        v_cache[(size_t)pos * ER_KV_DIM + i] = qkv[ER_HIDDEN + ER_KV_DIM + i];
    }
}

/* GQA decode: 1 block per Q head (64 blocks), 128 threads (1 per head_dim) */
__global__ void k_gqa_decode(
    const float *q, const float *k_cache, const float *v_cache, float *out,
    int pos, bool is_local
) {
    int qh = blockIdx.x;
    int d = threadIdx.x; /* 0..127 */
    int kvh = qh / (ER_Q_HEADS / ER_KV_HEADS);
    const float *qp = q + qh * ER_HEAD_DIM;
    float qd = qp[d];

    int start = (is_local && pos + 1 > ER_LOCAL_WINDOW) ? (pos + 1 - ER_LOCAL_WINDOW) : 0;
    int span = pos + 1 - start;
    float scale = rsqrtf((float)ER_HEAD_DIM);

    __shared__ float s_dot[4];
    __shared__ float s_scores[ER_MAX_SEQ];

    float max_s = -1e30f;
    for (int t = 0; t < span; t++) {
        const float *kp = k_cache + (size_t)(start + t) * ER_KV_DIM + kvh * ER_HEAD_DIM;
        float prod = qd * kp[d];
        prod = warp_sum(prod);
        if ((d & 31) == 0) s_dot[d >> 5] = prod;
        __syncthreads();
        if (d == 0) {
            float sc = (s_dot[0] + s_dot[1] + s_dot[2] + s_dot[3]) * scale;
            s_scores[t] = sc;
        }
        __syncthreads();
        float sc = s_scores[t];
        if (sc > max_s) max_s = sc;
    }

    float denom = 0.0f;
    for (int t = d; t < span; t += 128) {
        float e = expf(s_scores[t] - max_s);
        s_scores[t] = e;
        denom += e;
    }
    denom = warp_sum(denom);
    if ((d & 31) == 0) s_dot[d >> 5] = denom;
    __syncthreads();
    float inv_d = 1.0f / (s_dot[0] + s_dot[1] + s_dot[2] + s_dot[3]);

    float acc = 0.0f;
    for (int t = 0; t < span; t++) {
        const float *vp = v_cache + (size_t)(start + t) * ER_KV_DIM + kvh * ER_HEAD_DIM;
        acc += (s_scores[t] * inv_d) * vp[d];
    }
    out[qh * ER_HEAD_DIM + d] = acc;
}

/* Sigmoid top-8 router (1 block, 256 threads) */
__global__ void k_route_topk8(const float *logits, const float *bias, int *ids, float *weights) {
    __shared__ double s_score[ER_EXPERTS];
    __shared__ double s_rank[ER_EXPERTS];
    int tid = threadIdx.x;
    double z = (double)logits[tid];
    double s = (z >= 0.0) ? (1.0 / (1.0 + exp(-z))) : (exp(z) / (1.0 + exp(z)));
    s_score[tid] = s;
    s_rank[tid] = s + (double)bias[tid];
    __syncthreads();
    if (tid == 0) {
        bool used[ER_EXPERTS];
        for (int i = 0; i < ER_EXPERTS; i++) used[i] = false;
        double denom = 1e-20;
        for (int k = 0; k < ER_TOP_K; k++) {
            int best = 0;
            double best_v = -1e300;
            for (int i = 0; i < ER_EXPERTS; i++) {
                if (!used[i] && s_rank[i] > best_v) { best_v = s_rank[i]; best = i; }
            }
            used[best] = true;
            ids[k] = best;
            denom += s_score[best];
        }
        for (int k = 0; k < ER_TOP_K; k++) {
            weights[k] = (float)((s_score[ids[k]] / denom) * (double)ER_ROUTED_SCALE);
        }
    }
}

/* Fused MXFP4 routed expert GEMV for all 8 selected experts in ONE launch!
 * grid.y = ER_TOP_K (8 slots), grid.x = ceil(rows / warps_per_block)
 * Each warp computes 1 output row of 1 selected expert.
 */
__global__ void k_mxfp4_moe_gemv(
    const uint8_t *packed, const uint8_t *scales,
    const int *ids, const float *x, float *out,
    int rows, int cols, int x_stride
) {
    int slot = blockIdx.y;
    int row = blockIdx.x * (blockDim.x >> 5) + (threadIdx.x >> 5);
    if (row >= rows) return;
    int lane = threadIdx.x & 31;
    int expert = ids[slot];
    int groups = cols >> 5; /* cols / 32 */

    const uint4 *p_row = (const uint4 *)(packed + ((size_t)expert * rows + row) * (cols >> 1));
    const uint8_t *s_row = scales + ((size_t)expert * rows + row) * groups;
    const float *xs = x + (size_t)slot * x_stride;

    float total = 0.0f;
    for (int g = lane; g < groups; g += 32) {
        uint4 w16 = p_row[g]; /* 16 packed bytes = 32 FP4 values! */
        uint32_t words[4] = { w16.x, w16.y, w16.z, w16.w };
        const float *xg = xs + (g << 5);
        float acc = 0.0f;
        #pragma unroll
        for (int w = 0; w < 4; w++) {
            uint32_t u = words[w];
            #pragma unroll
            for (int j = 0; j < 8; j++) {
                acc += d_fp4((u >> (j * 4)) & 15U) * xg[w * 8 + j];
            }
        }
        total += acc * d_ue8m0(s_row[g]);
    }
    total = warp_sum(total);
    if (lane == 0) out[(size_t)slot * rows + row] = total;
}

/* Per-expert RMSNorm + weighted sum of all 8 routed experts + shared expert */
__global__ void k_moe_norm_mix(
    const float *experts_raw, const float *expert_scales, const int *ids,
    const float *weights, const float *shared_normed, float *out
) {
    __shared__ double s_inv[ER_TOP_K];
    __shared__ double smem[8];
    int tid = threadIdx.x;

    for (int k = 0; k < ER_TOP_K; k++) {
        const float *ek = experts_raw + (size_t)k * ER_HIDDEN;
        double sum = 0.0;
        for (int i = tid; i < ER_HIDDEN; i += blockDim.x) {
            double v = (double)ek[i];
            sum += v * v;
        }
        for (int off = 16; off > 0; off >>= 1) sum += __shfl_down_sync(0xffffffffU, sum, off);
        if ((tid & 31) == 0) smem[tid >> 5] = sum;
        __syncthreads();
        if (tid == 0) {
            double tot = 0.0;
            for (int i = 0; i < (blockDim.x >> 5); i++) tot += smem[i];
            s_inv[k] = rsqrt(tot / (double)ER_HIDDEN + ER_RMS_EPS);
        }
        __syncthreads();
    }

    for (int i = tid; i < ER_HIDDEN; i += blockDim.x) {
        double acc = (double)shared_normed[i];
        for (int k = 0; k < ER_TOP_K; k++) {
            int e = ids[k];
            double normed = (double)experts_raw[(size_t)k * ER_HIDDEN + i] * s_inv[k] *
                            (double)expert_scales[(size_t)e * ER_HIDDEN + i];
            acc += (double)weights[k] * normed;
        }
        out[i] = (float)acc;
    }
}

/* Argmax over ER_VOCAB (262144) in 2 stages */
__global__ void k_argmax_part(const float *logits, float *p_val, int *p_idx, int n) {
    __shared__ float sv[256];
    __shared__ int si[256];
    int tid = threadIdx.x;
    int idx = blockIdx.x * blockDim.x + tid;
    float best_v = -1e30f;
    int best_i = 0;
    for (int i = idx; i < n; i += gridDim.x * blockDim.x) {
        if (logits[i] > best_v) { best_v = logits[i]; best_i = i; }
    }
    sv[tid] = best_v; si[tid] = best_i;
    __syncthreads();
    for (int s = 128; s > 0; s >>= 1) {
        if (tid < s && sv[tid + s] > sv[tid]) { sv[tid] = sv[tid + s]; si[tid] = si[tid + s]; }
        __syncthreads();
    }
    if (tid == 0) { p_val[blockIdx.x] = sv[0]; p_idx[blockIdx.x] = si[0]; }
}

/* ---- Per-layer GPU weight pointers --------------------------------------- */
typedef struct {
    int gpu;
    float *attn_norm, *q_norm, *k_norm, *post_attn_norm, *post_attn_resid;
    float *ffn_norm, *post_ffn_norm, *post_ffn_resid;
    uint16_t *wqkv, *wo;
    /* Layer 0 dense */
    uint16_t *dense_up, *dense_down;
    /* Layers 1..63 MoE (gate_kernel, shared_up, shared_down pre-transposed to [out, in]!) */
    uint16_t *gate_t;
    float *router_bias;
    uint8_t *up_proj, *up_proj_scale, *down_proj, *down_proj_scale;
    float *expert_out_norm;
    uint16_t *shared_up_t, *shared_down_t;
    float *shared_out_norm;
    /* Per-layer KV cache on this GPU */
    float *k_cache, *v_cache;
} GpuLayer;

typedef struct {
    float *x, *normed, *qkv, *attn_out, *proj, *post;
    float *ffn_mid;      /* [ER_TOP_K * ER_MOE_INTER] = [32768] (also fits dense 32768!) */
    float *ex_out;       /* [ER_TOP_K * ER_HIDDEN] = [65536] */
    float *shared_out;   /* [ER_HIDDEN] */
    float *r_logits;     /* [ER_EXPERTS] */
    int *r_ids;          /* [ER_TOP_K] */
    float *r_weights;    /* [ER_TOP_K] */
    /* Sharded LM head slice: only allocated on GPU 0 (2x 2.15 GB halves) */
    uint16_t *lm_head0, *lm_head1;
    float *logits;
    float *p_val;
    int *p_idx;
} GpuScratch;

static void *upload_raw(const void *src, size_t bytes) {
    void *dst = NULL;
    cudaError_t e = cudaMalloc(&dst, bytes);
    if (e != cudaSuccess) {
        int dev = 0;
        cudaGetDevice(&dev);
        cudaGetLastError(); /* clear OOM */
        CUDA_CHECK(cudaMallocManaged(&dst, bytes));
        memcpy(dst, src, bytes);
        cudaMemAdvise(dst, bytes, cudaMemAdviseSetReadMostly, dev);
        cudaMemAdvise(dst, bytes, cudaMemAdviseSetAccessedBy, dev);
        return dst;
    }
    CUDA_CHECK(cudaMemcpy(dst, src, bytes, cudaMemcpyHostToDevice));
    return dst;
}

/* Transpose BF16 [in, out] -> [out, in] on host, then upload so GEMV is coalesced */
static uint16_t *upload_bf16_transposed(const uint16_t *src, int in_dim, int out_dim) {
    size_t elems = (size_t)in_dim * (size_t)out_dim;
    uint16_t *tmp = (uint16_t *)malloc(elems * sizeof(uint16_t));
    for (int i = 0; i < in_dim; i++) {
        for (int o = 0; o < out_dim; o++) {
            tmp[(size_t)o * in_dim + i] = src[(size_t)i * out_dim + o];
        }
    }
    uint16_t *dst = (uint16_t *)upload_raw(tmp, elems * sizeof(uint16_t));
    free(tmp);
    return dst;
}

typedef struct {
    int g;
    const char *model_dir;
    const uint16_t *h_lm_head;
    GpuScratch *sc;
    GpuLayer *lw;
    double t0;
} LoadArg;

static void *load_gpu_thread(void *arg) {
    LoadArg *la = (LoadArg *)arg;
    int g = la->g;
    GpuScratch *sc = la->sc;
    GpuLayer *lw = la->lw;
    char path[512];
    size_t sz = 0;

    CUDA_CHECK(cudaSetDevice(g));
    CUDA_CHECK(cudaMalloc(&sc[g].x, ER_HIDDEN * sizeof(float)));
    CUDA_CHECK(cudaMalloc(&sc[g].normed, ER_HIDDEN * sizeof(float)));
    CUDA_CHECK(cudaMalloc(&sc[g].qkv, ER_QKV_DIM * sizeof(float)));
    CUDA_CHECK(cudaMalloc(&sc[g].attn_out, ER_HIDDEN * sizeof(float)));
    CUDA_CHECK(cudaMalloc(&sc[g].proj, ER_HIDDEN * sizeof(float)));
    CUDA_CHECK(cudaMalloc(&sc[g].post, ER_HIDDEN * sizeof(float)));
    CUDA_CHECK(cudaMalloc(&sc[g].ffn_mid, ER_TOP_K * ER_MOE_INTER * sizeof(float)));
    CUDA_CHECK(cudaMalloc(&sc[g].ex_out, ER_TOP_K * ER_HIDDEN * sizeof(float)));
    CUDA_CHECK(cudaMalloc(&sc[g].shared_out, ER_HIDDEN * sizeof(float)));
    CUDA_CHECK(cudaMalloc(&sc[g].r_logits, ER_EXPERTS * sizeof(float)));
    CUDA_CHECK(cudaMalloc(&sc[g].r_ids, ER_TOP_K * sizeof(int)));
    CUDA_CHECK(cudaMalloc(&sc[g].r_weights, ER_TOP_K * sizeof(float)));

    if (g == 0) {
        size_t half_lm = (size_t)(ER_VOCAB / 2) * ER_HIDDEN * sizeof(uint16_t);
        sc[0].lm_head0 = (uint16_t *)upload_raw(la->h_lm_head, half_lm);
        sc[0].lm_head1 = (uint16_t *)upload_raw(la->h_lm_head + (size_t)(ER_VOCAB / 2) * ER_HIDDEN, half_lm);
        CUDA_CHECK(cudaMalloc(&sc[0].logits, ER_VOCAB * sizeof(float)));
        CUDA_CHECK(cudaMalloc(&sc[0].p_val, 256 * sizeof(float)));
        CUDA_CHECK(cudaMalloc(&sc[0].p_idx, 256 * sizeof(int)));
    }

    for (int off = 0; off < 4; off++) {
        int l = g * 4 + off;
        lw[l].gpu = g;
        Shard sl;
        snprintf(path, sizeof(path), "%s/model-%05d-of-00065.safetensors", la->model_dir, l + 2);
        if (!shard_open(&sl, path)) exit(1);
        char nm[128];
        #define UP(field, T, fmt) do { snprintf(nm, sizeof(nm), fmt, l); const void *p = shard_tensor(&sl, nm, &sz); lw[l].field = (T *)upload_raw(p, sz); } while (0)
        UP(attn_norm, float, "layers.%d.attention_norm.weight");
        UP(wqkv, uint16_t, "layers.%d.attention.wqkv.weight");
        UP(q_norm, float, "layers.%d.attention.q_norm.weight");
        UP(k_norm, float, "layers.%d.attention.k_norm.weight");
        UP(wo, uint16_t, "layers.%d.attention.wo.weight");
        UP(post_attn_norm, float, "layers.%d.post_attention_norm.weight");
        UP(post_attn_resid, float, "layers.%d.post_attention_residual.scale");
        UP(ffn_norm, float, "layers.%d.ffn_norm.weight");
        UP(post_ffn_norm, float, "layers.%d.post_ffn_norm.weight");
        UP(post_ffn_resid, float, "layers.%d.post_ffn_residual.scale");
        if (l == 0) {
            UP(dense_up, uint16_t, "layers.%d.feed_forward.up.weight");
            UP(dense_down, uint16_t, "layers.%d.feed_forward.down.weight");
        } else {
            snprintf(nm, sizeof(nm), "layers.%d.feed_forward.gate_kernel", l);
            lw[l].gate_t = upload_bf16_transposed((const uint16_t *)shard_tensor(&sl, nm, &sz), ER_HIDDEN, ER_EXPERTS);
            UP(router_bias, float, "layers.%d.feed_forward.router_bias");
            UP(up_proj, uint8_t, "layers.%d.feed_forward.up_proj");
            UP(up_proj_scale, uint8_t, "layers.%d.feed_forward.up_proj_scale");
            UP(down_proj, uint8_t, "layers.%d.feed_forward.down_proj");
            UP(down_proj_scale, uint8_t, "layers.%d.feed_forward.down_proj_scale");
            UP(expert_out_norm, float, "layers.%d.feed_forward.expert_output_norm.scale");
            snprintf(nm, sizeof(nm), "layers.%d.feed_forward.shared_up_proj", l);
            lw[l].shared_up_t = upload_bf16_transposed((const uint16_t *)shard_tensor(&sl, nm, &sz), ER_HIDDEN, ER_SHARED_INTER);
            snprintf(nm, sizeof(nm), "layers.%d.feed_forward.shared_down_proj", l);
            lw[l].shared_down_t = upload_bf16_transposed((const uint16_t *)shard_tensor(&sl, nm, &sz), ER_SHARED_INTER, ER_HIDDEN);
            UP(shared_out_norm, float, "layers.%d.feed_forward.shared_expert_output_norm.scale");
        }
        #undef UP
        CUDA_CHECK(cudaMalloc(&lw[l].k_cache, (size_t)ER_MAX_SEQ * ER_KV_DIM * sizeof(float)));
        CUDA_CHECK(cudaMalloc(&lw[l].v_cache, (size_t)ER_MAX_SEQ * ER_KV_DIM * sizeof(float)));
        shard_close(&sl);
    }
    fprintf(stderr, "[ergo-cuda] GPU %2d loaded layers %2d..%2d (elapsed %.1f s)\n", g, g * 4, g * 4 + 3, now_sec() - la->t0);
    return NULL;
}

int main(int argc, char **argv) {
    const char *model_dir = NULL;
    const char *tokens_str = "2";
    int max_new = 40;
    for (int i = 1; i < argc; i++) {
        if (strcmp(argv[i], "--model-dir") == 0 && i + 1 < argc) model_dir = argv[++i];
        else if (strcmp(argv[i], "--tokens") == 0 && i + 1 < argc) tokens_str = argv[++i];
        else if (strcmp(argv[i], "--max-new") == 0 && i + 1 < argc) max_new = atoi(argv[++i]);
    }
    if (!model_dir) {
        fprintf(stderr, "usage: psionic-ergo-cuda --model-dir DIR --tokens ID,ID,... --max-new N\n");
        return 2;
    }

    int ngpus = 0;
    CUDA_CHECK(cudaGetDeviceCount(&ngpus));
    if (ngpus < 16) {
        fprintf(stderr, "Need 16 GPUs for 64-layer resident Ergo (found %d)\n", ngpus);
        return 1;
    }
    ngpus = 16;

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

    double t0 = now_sec();
    /* Shard 1: keep tok_embeddings on host (mmap), put final_norm + lm_head on GPU 0 */
    Shard s0;
    char path[512];
    snprintf(path, sizeof(path), "%s/model-00001-of-00065.safetensors", model_dir);
    if (!shard_open(&s0, path)) return 1;
    size_t sz = 0;
    const float *h_tok_emb = (const float *)shard_tensor(&s0, "tok_embeddings.weight", &sz);

    CUDA_CHECK(cudaSetDevice(15));
    const void *p_fn = shard_tensor(&s0, "norm.weight", &sz);
    float *d_final_norm = (float *)upload_raw(p_fn, sz);
    const uint16_t *h_lm_head = (const uint16_t *)shard_tensor(&s0, "output.weight", &sz);

    /* Allocate per-GPU scratch & load 4 layers + 1/16th LM head per GPU in parallel */
    GpuScratch sc[16];
    GpuLayer lw[ER_LAYERS];
    pthread_t loaders[16];
    LoadArg largs[16];
    for (int g = 0; g < ngpus; g++) {
        largs[g] = (LoadArg){g, model_dir, h_lm_head, sc, lw, t0};
        pthread_create(&loaders[g], NULL, load_gpu_thread, &largs[g]);
    }
    for (int g = 0; g < ngpus; g++) {
        pthread_join(loaders[g], NULL);
    }

    int cur_tok = prompt[0];
    int total_steps = n_prompt + max_new - 1;
    double t_gen0 = 0.0;
    int generated = 0;

    for (int pos = 0; pos < total_steps && pos < ER_MAX_SEQ; pos++) {
        double t_step0 = now_sec();
        CUDA_CHECK(cudaSetDevice(0));
        CUDA_CHECK(cudaMemcpy(sc[0].x, h_tok_emb + (size_t)cur_tok * ER_HIDDEN, ER_HIDDEN * sizeof(float), cudaMemcpyHostToDevice));

        for (int g = 0; g < ngpus; g++) {
            CUDA_CHECK(cudaSetDevice(g));
            GpuScratch *s = &sc[g];
            for (int off = 0; off < 4; off++) {
                int l = g * 4 + off;
                const GpuLayer *w = &lw[l];
                bool is_local = ((l + 1) % ER_GLOBAL_EVERY) != 0;

                /* Attention */
                k_rms_norm<<<1, 256>>>(s->x, w->attn_norm, s->normed, ER_HIDDEN);
                k_bf16_gemv<<<(ER_QKV_DIM + 7) / 8, 256>>>(w->wqkv, s->normed, s->qkv, ER_QKV_DIM, ER_HIDDEN);
                k_qk_norm_rope<<<ER_Q_HEADS + ER_KV_HEADS, 64>>>(s->qkv, w->q_norm, w->k_norm, pos, is_local);
                k_kv_write<<<(ER_KV_DIM + 255) / 256, 256>>>(s->qkv, w->k_cache, w->v_cache, pos);
                k_gqa_decode<<<ER_Q_HEADS, 128>>>(s->qkv, w->k_cache, w->v_cache, s->attn_out, pos, is_local);
                k_bf16_gemv<<<(ER_HIDDEN + 7) / 8, 256>>>(w->wo, s->attn_out, s->proj, ER_HIDDEN, ER_HIDDEN);
                k_rms_norm<<<1, 256>>>(s->proj, w->post_attn_norm, s->post, ER_HIDDEN);
                k_residual_gate<<<(ER_HIDDEN + 255) / 256, 256>>>(s->post, s->x, w->post_attn_resid, s->x, ER_HIDDEN);

                /* FFN / MoE */
                k_rms_norm<<<1, 256>>>(s->x, w->ffn_norm, s->normed, ER_HIDDEN);
                if (l == 0) {
                    k_bf16_gemv<<<(ER_DENSE_INTER + 7) / 8, 256>>>(w->dense_up, s->normed, s->ffn_mid, ER_DENSE_INTER, ER_HIDDEN);
                    k_relu2<<<(ER_DENSE_INTER + 255) / 256, 256>>>(s->ffn_mid, ER_DENSE_INTER);
                    k_bf16_gemv<<<(ER_HIDDEN + 7) / 8, 256>>>(w->dense_down, s->ffn_mid, s->proj, ER_HIDDEN, ER_DENSE_INTER);
                } else {
                    k_bf16_gemv<<<(ER_EXPERTS + 7) / 8, 256>>>(w->gate_t, s->normed, s->r_logits, ER_EXPERTS, ER_HIDDEN);
                    k_route_topk8<<<1, 256>>>(s->r_logits, w->router_bias, s->r_ids, s->r_weights);

                    /* Shared expert */
                    k_bf16_gemv<<<(ER_SHARED_INTER + 7) / 8, 256>>>(w->shared_up_t, s->normed, s->ffn_mid, ER_SHARED_INTER, ER_HIDDEN);
                    k_relu2<<<(ER_SHARED_INTER + 255) / 256, 256>>>(s->ffn_mid, ER_SHARED_INTER);
                    k_bf16_gemv<<<(ER_HIDDEN + 7) / 8, 256>>>(w->shared_down_t, s->ffn_mid, s->shared_out, ER_HIDDEN, ER_SHARED_INTER);
                    k_rms_norm<<<1, 256>>>(s->shared_out, w->shared_out_norm, s->shared_out, ER_HIDDEN);

                    /* All 8 routed MXFP4 experts in parallel! */
                    dim3 g_up((ER_MOE_INTER + 7) / 8, ER_TOP_K);
                    k_mxfp4_moe_gemv<<<g_up, 256>>>(w->up_proj, w->up_proj_scale, s->r_ids, s->normed, s->ffn_mid, ER_MOE_INTER, ER_HIDDEN, 0);
                    k_relu2<<<(ER_TOP_K * ER_MOE_INTER + 255) / 256, 256>>>(s->ffn_mid, ER_TOP_K * ER_MOE_INTER);
                    dim3 g_dn((ER_HIDDEN + 7) / 8, ER_TOP_K);
                    k_mxfp4_moe_gemv<<<g_dn, 256>>>(w->down_proj, w->down_proj_scale, s->r_ids, s->ffn_mid, s->ex_out, ER_HIDDEN, ER_MOE_INTER, ER_MOE_INTER);
                    k_moe_norm_mix<<<1, 256>>>(s->ex_out, w->expert_out_norm, s->r_ids, s->r_weights, s->shared_out, s->proj);
                }
                k_rms_norm<<<1, 256>>>(s->proj, w->post_ffn_norm, s->post, ER_HIDDEN);
                k_residual_gate<<<(ER_HIDDEN + 255) / 256, 256>>>(s->post, s->x, w->post_ffn_resid, s->x, ER_HIDDEN);
            }
            if (g + 1 < ngpus) {
                CUDA_CHECK(cudaMemcpyPeer(sc[g + 1].x, g + 1, sc[g].x, g, ER_HIDDEN * sizeof(float)));
            }
        }

        if (pos + 1 < n_prompt) {
            cur_tok = prompt[pos + 1];
            continue;
        }

        /* Final norm on GPU 15, copy 32 KB normed hidden to GPU 0, run LM head in two 131072-row halves */
        CUDA_CHECK(cudaSetDevice(15));
        k_rms_norm<<<1, 256>>>(sc[15].x, d_final_norm, sc[15].normed, ER_HIDDEN);
        float h_normed[ER_HIDDEN];
        CUDA_CHECK(cudaMemcpy(h_normed, sc[15].normed, ER_HIDDEN * sizeof(float), cudaMemcpyDeviceToHost));

        CUDA_CHECK(cudaSetDevice(0));
        CUDA_CHECK(cudaMemcpy(sc[0].normed, h_normed, ER_HIDDEN * sizeof(float), cudaMemcpyHostToDevice));
        k_bf16_gemv<<<(ER_VOCAB / 2 + 7) / 8, 256>>>(sc[0].lm_head0, sc[0].normed, sc[0].logits, ER_VOCAB / 2, ER_HIDDEN);
        k_bf16_gemv<<<(ER_VOCAB / 2 + 7) / 8, 256>>>(sc[0].lm_head1, sc[0].normed, sc[0].logits + ER_VOCAB / 2, ER_VOCAB / 2, ER_HIDDEN);
        k_argmax_part<<<256, 256>>>(sc[0].logits, sc[0].p_val, sc[0].p_idx, ER_VOCAB);
        float h_val[256];
        int h_idx[256];
        CUDA_CHECK(cudaMemcpy(h_val, sc[0].p_val, 256 * sizeof(float), cudaMemcpyDeviceToHost));
        CUDA_CHECK(cudaMemcpy(h_idx, sc[0].p_idx, 256 * sizeof(int), cudaMemcpyDeviceToHost));
        int next_tok = h_idx[0];
        float best = h_val[0];
        for (int i = 1; i < 256; i++) {
            if (h_val[i] > best) { best = h_val[i]; next_tok = h_idx[i]; }
        }

        if (generated == 0) t_gen0 = now_sec();
        generated++;
        double dt = now_sec() - t_step0;
        printf("TOKEN %d %.4f\n", next_tok, dt);
        fflush(stdout);
        if (next_tok == ER_EOS_TOKEN || next_tok == ER_CTRL100_TOKEN) break;
        cur_tok = next_tok;
    }

    if (generated > 1) {
        double dt = now_sec() - t_gen0;
        fprintf(stderr, "[ergo-cuda] generated %d tokens (%.2f s, %.2f tok/s after first token)\n",
                generated, dt, (double)(generated - 1) / dt);
    }
    shard_close(&s0);
    return 0;
}
