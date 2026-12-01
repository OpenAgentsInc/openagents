/* Firm reason: 5 (native 16-GPU PP=2 x TP=8/EP=8 NVSwitch NCCL inference host for Amazon-FMR/Ergo 1.1T MoE; math matches psionic/lib/ergo/) */
/* psionic-ergo-tp8pp2: 64-layer Amazon-FMR/Ergo 1.1T across 16x A100-SXM4-40GB
 * matching a2-megagpu-16g's exact dual-NVSwitch hardware topology:
 *   - Stage 0 (GPUs 0..7,  NVSwitch A): Layers  0..31, TP=8 + EP=8 (32 experts/GPU)
 *   - Stage 1 (GPUs 8..15, NVSwitch B): Layers 32..63, TP=8 + EP=8 + sharded LM head
 *
 * ZERO cross-socket AllReduces (only 1x 32 KB hop at layer 32 + 4-byte token return).
 * Fused [shared_out, routed_out] 16384-float AllReduce cuts MoE collectives in half.
 * 100% resident in HBM2e VRAM (~35.4 GiB Stage 0, ~37.0 GiB Stage 1, ZERO spill).
 *
 * Build:
 *   nvcc -O3 -arch=sm_80 psionic/platform/ergo-tp8pp2.cu -o psionic-ergo-tp8pp2 -lnccl -lm -lpthread
 */
#include <cuda_runtime.h>
#include <nccl.h>
#include <fcntl.h>
#include <math.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#define NRANKS 16
#define TP_SIZE 8
#define PP_SIZE 2
#define LAYERS_PER_STAGE 32

#define ER_LAYERS 64
#define ER_HIDDEN 8192
#define ER_VOCAB 262144
#define ER_Q_HEADS 64
#define ER_KV_HEADS 8
#define ER_HEAD_DIM 128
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
#define ER_MAX_SEQ 1024
#define ER_EOS_TOKEN 1
#define ER_CTRL100_TOKEN 248

/* Per-rank TP=8 / EP=8 dimensions */
#define Q_LOCAL_HEADS (ER_Q_HEADS / TP_SIZE)          /* 8 Q heads/GPU */
#define Q_LOCAL_DIM (Q_LOCAL_HEADS * ER_HEAD_DIM)     /* 1024 */
#define DENSE_LOCAL_INTER (ER_DENSE_INTER / TP_SIZE)  /* 4096 */
#define SHARED_LOCAL_INTER (ER_SHARED_INTER / TP_SIZE)/* 1024 */
#define EXPERTS_LOCAL (ER_EXPERTS / TP_SIZE)          /* 32 experts/GPU */
#define VOCAB_LOCAL (ER_VOCAB / TP_SIZE)              /* 32768 vocab/GPU (Stage 1) */

#define CUDA_CHECK(call) do { \
    cudaError_t _e = (call); \
    if (_e != cudaSuccess) { \
        fprintf(stderr, "CUDA error %s:%d: %s\n", __FILE__, __LINE__, cudaGetErrorString(_e)); \
        exit(1); \
    } \
} while (0)

#define NCCL_CHECK(call) do { \
    ncclResult_t _r = (call); \
    if (_r != ncclSuccess) { \
        fprintf(stderr, "NCCL error %s:%d: %s\n", __FILE__, __LINE__, ncclGetErrorString(_r)); \
        exit(1); \
    } \
} while (0)

static double now_sec(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (double)ts.tv_sec + (double)ts.tv_nsec * 1e-9;
}

/* ---- Safetensors mmap reader --------------------------------------------- */
typedef struct {
    int fd;
    size_t size;
    const uint8_t *base;
    const uint8_t *data;
    char *header;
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
    s->header = (char *)malloc((size_t)hlen + 1);
    memcpy(s->header, s->base + 8, (size_t)hlen);
    s->header[hlen] = '\0';
    s->data = s->base + 8 + hlen;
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

/* ---- CUDA device kernels (128-bit vectorized loads) ---------------------- */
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

__global__ void k_rms_norm(const float *x, const float *w, float *out, int n) {
    __shared__ double smem[8];
    int tid = threadIdx.x;
    double sum = 0.0;
    for (int i = tid; i < n; i += blockDim.x) { double v = (double)x[i]; sum += v * v; }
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
    for (int i = tid; i < n; i += blockDim.x) out[i] = (float)((double)x[i] * inv * (double)w[i]);
}

/* Fused shared_rms_norm + add(routed) + post_ffn_norm + residual_gate in ONE kernel! */
__global__ void k_moe_post_residual(
    const float *routed, const float *shared_raw, const float *shared_norm_w,
    const float *post_norm_w, const float *resid_scale, float *x, int n
) {
    __shared__ double smem[8];
    __shared__ double s_inv_sh;
    __shared__ double s_inv_post;
    int tid = threadIdx.x;

    double sum_sh = 0.0;
    for (int i = tid; i < n; i += blockDim.x) { double v = (double)shared_raw[i]; sum_sh += v * v; }
    for (int off = 16; off > 0; off >>= 1) sum_sh += __shfl_down_sync(0xffffffffU, sum_sh, off);
    if ((tid & 31) == 0) smem[tid >> 5] = sum_sh;
    __syncthreads();
    if (tid == 0) {
        double tot = 0.0;
        for (int i = 0; i < (blockDim.x >> 5); i++) tot += smem[i];
        s_inv_sh = rsqrt(tot / (double)n + ER_RMS_EPS);
    }
    __syncthreads();
    double inv_sh = s_inv_sh;

    double sum_p = 0.0;
    for (int i = tid; i < n; i += blockDim.x) {
        double comb = (double)routed[i] + (double)shared_raw[i] * inv_sh * (double)shared_norm_w[i];
        sum_p += comb * comb;
    }
    for (int off = 16; off > 0; off >>= 1) sum_p += __shfl_down_sync(0xffffffffU, sum_p, off);
    if ((tid & 31) == 0) smem[tid >> 5] = sum_p;
    __syncthreads();
    if (tid == 0) {
        double tot = 0.0;
        for (int i = 0; i < (blockDim.x >> 5); i++) tot += smem[i];
        s_inv_post = rsqrt(tot / (double)n + ER_RMS_EPS);
    }
    __syncthreads();
    double inv_p = s_inv_post;

    for (int i = tid; i < n; i += blockDim.x) {
        double comb = (double)routed[i] + (double)shared_raw[i] * inv_sh * (double)shared_norm_w[i];
        double post = comb * inv_p * (double)post_norm_w[i];
        double wi = (double)resid_scale[i];
        double bg = (wi >= 0.0) ? (1.0 / (1.0 + exp(-wi))) : (exp(wi) / (1.0 + exp(wi)));
        double sp = (wi > 40.0) ? wi : ((wi < -40.0) ? exp(wi) : log1p(exp(wi)));
        double rg = sqrt(1.0 + bg) * exp(-0.5 * sp);
        x[i] = (float)(bg * post + rg * (double)x[i]);
    }
}

/* Fused post_norm + residual_gate for attention and dense FFN in ONE kernel! */
__global__ void k_post_residual(
    const float *proj, const float *post_norm_w, const float *resid_scale, float *x, int n
) {
    __shared__ double smem[8];
    int tid = threadIdx.x;
    double sum = 0.0;
    for (int i = tid; i < n; i += blockDim.x) { double v = (double)proj[i]; sum += v * v; }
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
        double post = (double)proj[i] * inv * (double)post_norm_w[i];
        double wi = (double)resid_scale[i];
        double bg = (wi >= 0.0) ? (1.0 / (1.0 + exp(-wi))) : (exp(wi) / (1.0 + exp(wi)));
        double sp = (wi > 40.0) ? wi : ((wi < -40.0) ? exp(wi) : log1p(exp(wi)));
        double rg = sqrt(1.0 + bg) * exp(-0.5 * sp);
        x[i] = (float)(bg * post + rg * (double)x[i]);
    }
}

/* 128-bit vectorized BF16 GEMV (8 BF16 per uint4 load, 1 warp per row) */
__global__ void k_bf16_gemv(const uint16_t *w, const float *x, float *out, int rows, int cols) {
    int row = blockIdx.x * (blockDim.x >> 5) + (threadIdx.x >> 5);
    if (row >= rows) return;
    int lane = threadIdx.x & 31;
    const uint4 *wr = (const uint4 *)(w + (size_t)row * (size_t)cols);
    const float4 *xv = (const float4 *)x;
    int n8 = cols >> 3;
    float sum = 0.0f;
    for (int i = lane; i < n8; i += 32) {
        uint4 p = wr[i];
        float4 x0 = xv[2 * i];
        float4 x1 = xv[2 * i + 1];
        sum += d_bf16_to_f32((uint16_t)(p.x & 0xffffU)) * x0.x;
        sum += d_bf16_to_f32((uint16_t)(p.x >> 16))     * x0.y;
        sum += d_bf16_to_f32((uint16_t)(p.y & 0xffffU)) * x0.z;
        sum += d_bf16_to_f32((uint16_t)(p.y >> 16))     * x0.w;
        sum += d_bf16_to_f32((uint16_t)(p.z & 0xffffU)) * x1.x;
        sum += d_bf16_to_f32((uint16_t)(p.z >> 16))     * x1.y;
        sum += d_bf16_to_f32((uint16_t)(p.w & 0xffffU)) * x1.z;
        sum += d_bf16_to_f32((uint16_t)(p.w >> 16))     * x1.w;
    }
    sum = warp_sum(sum);
    if (lane == 0) out[row] = sum;
}

__global__ void k_relu2(float *x, int n) {
    int i = blockIdx.x * blockDim.x + threadIdx.x;
    if (i < n) { float v = x[i]; x[i] = (v > 0.0f) ? (v * v) : 0.0f; }
}

/* Fused QKV split + QK-Norm + interleaved RoPE (9 blocks: 8 Q heads + 1 K head) */
__global__ void k_qk_norm_rope_local(
    float *qkv_local, const float *q_norm, const float *k_norm, int pos, bool is_local
) {
    int head = blockIdx.x; /* 0..7 = Q, 8 = K */
    int pair = threadIdx.x;
    bool is_q = head < Q_LOCAL_HEADS;
    float *hp = qkv_local + head * ER_HEAD_DIM;
    const float *nw = is_q ? q_norm : k_norm;

    double a = (double)hp[2 * pair], b = (double)hp[2 * pair + 1];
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

__global__ void k_kv_write_1head(const float *qkv_local, float *k_cache, float *v_cache, int pos) {
    int d = threadIdx.x;
    k_cache[(size_t)pos * ER_HEAD_DIM + d] = qkv_local[Q_LOCAL_DIM + d];
    v_cache[(size_t)pos * ER_HEAD_DIM + d] = qkv_local[Q_LOCAL_DIM + ER_HEAD_DIM + d];
}

__global__ void k_gqa_decode_local(
    const float *q_local, const float *k_cache, const float *v_cache, float *out,
    int pos, bool is_local
) {
    int qh = blockIdx.x;
    int d = threadIdx.x;
    float qd = q_local[qh * ER_HEAD_DIM + d];
    int start = (is_local && pos + 1 > ER_LOCAL_WINDOW) ? (pos + 1 - ER_LOCAL_WINDOW) : 0;
    int span = pos + 1 - start;
    float scale = rsqrtf((float)ER_HEAD_DIM);

    __shared__ float s_dot[4];
    __shared__ float s_scores[ER_MAX_SEQ];

    float max_s = -1e30f;
    for (int t = 0; t < span; t++) {
        float prod = warp_sum(qd * k_cache[(size_t)(start + t) * ER_HEAD_DIM + d]);
        if ((d & 31) == 0) s_dot[d >> 5] = prod;
        __syncthreads();
        if (d == 0) s_scores[t] = (s_dot[0] + s_dot[1] + s_dot[2] + s_dot[3]) * scale;
        __syncthreads();
        if (s_scores[t] > max_s) max_s = s_scores[t];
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
        acc += (s_scores[t] * inv_d) * v_cache[(size_t)(start + t) * ER_HEAD_DIM + d];
    }
    out[qh * ER_HEAD_DIM + d] = acc;
}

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

__global__ void k_mxfp4_ep_gemv(
    const uint8_t *packed, const uint8_t *scales,
    const int *ids, const float *x, float *out,
    int rows, int cols, int x_stride, int e_start, int e_end
) {
    int slot = blockIdx.y;
    int expert = ids[slot];
    if (expert < e_start || expert >= e_end) return;
    int local_e = expert - e_start;
    int row = blockIdx.x * (blockDim.x >> 5) + (threadIdx.x >> 5);
    if (row >= rows) return;
    int lane = threadIdx.x & 31;
    int groups = cols >> 5;

    const uint4 *p_row = (const uint4 *)(packed + ((size_t)local_e * rows + row) * (cols >> 1));
    const uint8_t *s_row = scales + ((size_t)local_e * rows + row) * groups;
    const float4 *xs4 = (const float4 *)(x + (size_t)slot * x_stride);

    float total = 0.0f;
    for (int g = lane; g < groups; g += 32) {
        uint4 w16 = p_row[g];
        uint32_t words[4] = { w16.x, w16.y, w16.z, w16.w };
        const float4 *xg4 = xs4 + (g << 3);
        float acc = 0.0f;
        #pragma unroll
        for (int w = 0; w < 4; w++) {
            uint32_t u = words[w];
            float4 f0 = xg4[2 * w];
            float4 f1 = xg4[2 * w + 1];
            acc += d_fp4(u & 15U) * f0.x + d_fp4((u >> 4) & 15U) * f0.y
                 + d_fp4((u >> 8) & 15U) * f0.z + d_fp4((u >> 12) & 15U) * f0.w
                 + d_fp4((u >> 16) & 15U) * f1.x + d_fp4((u >> 20) & 15U) * f1.y
                 + d_fp4((u >> 24) & 15U) * f1.z + d_fp4((u >> 28) & 15U) * f1.w;
        }
        total += acc * d_ue8m0(s_row[g]);
    }
    total = warp_sum(total);
    if (lane == 0) out[(size_t)slot * rows + row] = total;
}

__global__ void k_ep_norm_sum(
    const float *experts_raw, const float *local_scales, const int *ids,
    const float *weights, float *out, int e_start, int e_end
) {
    __shared__ double s_inv[ER_TOP_K];
    __shared__ double smem[8];
    int tid = threadIdx.x;
    for (int k = 0; k < ER_TOP_K; k++) {
        int e = ids[k];
        if (e < e_start || e >= e_end) { if (tid == 0) s_inv[k] = 0.0; continue; }
        const float *ek = experts_raw + (size_t)k * ER_HIDDEN;
        double sum = 0.0;
        for (int i = tid; i < ER_HIDDEN; i += blockDim.x) { double v = (double)ek[i]; sum += v * v; }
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
        double acc = 0.0;
        for (int k = 0; k < ER_TOP_K; k++) {
            int e = ids[k];
            if (e >= e_start && e < e_end) {
                int le = e - e_start;
                acc += (double)weights[k] * (double)experts_raw[(size_t)k * ER_HIDDEN + i]
                       * s_inv[k] * (double)local_scales[(size_t)le * ER_HIDDEN + i];
            }
        }
        out[i] = (float)acc;
    }
}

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

/* ---- Single-slab bump allocator ------------------------------------------ */
typedef struct { uint8_t *base; size_t cap; size_t used; } GpuSlab;
static GpuSlab g_slab;
static void slab_init(size_t bytes) { CUDA_CHECK(cudaMalloc(&g_slab.base, bytes)); g_slab.cap = bytes; g_slab.used = 0; }
static void *slab_alloc(size_t bytes) {
    size_t aligned = (bytes + 255ULL) & ~255ULL;
    if (g_slab.used + aligned > g_slab.cap) { fprintf(stderr, "Slab OOM %zu + %zu > %zu\n", g_slab.used, aligned, g_slab.cap); exit(1); }
    void *p = g_slab.base + g_slab.used;
    g_slab.used += aligned;
    return p;
}
static void *up_raw(const void *src, size_t bytes) {
    void *dst = slab_alloc(bytes);
    CUDA_CHECK(cudaMemcpy(dst, src, bytes, cudaMemcpyHostToDevice));
    return dst;
}
static uint16_t *up_bf16_col_slice(const uint16_t *src, int rows, int full_cols, int col0, int sub_cols) {
    uint16_t *tmp = (uint16_t *)malloc((size_t)rows * sub_cols * sizeof(uint16_t));
    for (int r = 0; r < rows; r++) memcpy(tmp + (size_t)r * sub_cols, src + (size_t)r * full_cols + col0, sub_cols * sizeof(uint16_t));
    uint16_t *dst = (uint16_t *)up_raw(tmp, (size_t)rows * sub_cols * sizeof(uint16_t));
    free(tmp);
    return dst;
}
static uint16_t *up_bf16_t_row_slice(const uint16_t *src, int in_dim, int full_out, int out0, int sub_out) {
    uint16_t *tmp = (uint16_t *)malloc((size_t)sub_out * in_dim * sizeof(uint16_t));
    for (int i = 0; i < in_dim; i++)
        for (int o = 0; o < sub_out; o++)
            tmp[(size_t)o * in_dim + i] = src[(size_t)i * full_out + (out0 + o)];
    uint16_t *dst = (uint16_t *)up_raw(tmp, (size_t)sub_out * in_dim * sizeof(uint16_t));
    free(tmp);
    return dst;
}
static uint16_t *up_bf16_t_col_slice(const uint16_t *src, int full_in, int out_dim, int in0, int sub_in) {
    uint16_t *tmp = (uint16_t *)malloc((size_t)out_dim * sub_in * sizeof(uint16_t));
    for (int i = 0; i < sub_in; i++)
        for (int o = 0; o < out_dim; o++)
            tmp[(size_t)o * sub_in + i] = src[(size_t)(in0 + i) * out_dim + o];
    uint16_t *dst = (uint16_t *)up_raw(tmp, (size_t)out_dim * sub_in * sizeof(uint16_t));
    free(tmp);
    return dst;
}

typedef struct {
    float *attn_norm, *q_norm, *k_norm, *post_attn_norm, *post_attn_resid;
    float *ffn_norm, *post_ffn_norm, *post_ffn_resid;
    /* Fused local QKV: [Q_LOCAL_DIM + 2*ER_HEAD_DIM, ER_HIDDEN] = [1280, 8192] */
    uint16_t *wqkv_local, *wo;
    uint16_t *dense_up, *dense_down;
    uint16_t *gate_t;
    float *router_bias;
    uint8_t *up_proj, *up_proj_scale, *down_proj, *down_proj_scale;
    float *expert_out_norm;
    uint16_t *shared_up_t, *shared_down_t;
    float *shared_out_norm;
    float *k_cache, *v_cache;
} StageLayer;

static void run_rank(int rank, ncclUniqueId global_id, ncclUniqueId stage_id, const char *model_dir, const int *prompt, int n_prompt, int max_new) {
    int stage = rank / TP_SIZE;        /* 0 = GPUs 0..7 (NVSwitch A), 1 = GPUs 8..15 (NVSwitch B) */
    int tp_rank = rank % TP_SIZE;      /* 0..7 */
    int l_start = stage * LAYERS_PER_STAGE;
    int l_end = l_start + LAYERS_PER_STAGE;
    int e_start = tp_rank * EXPERTS_LOCAL;
    int e_end = e_start + EXPERTS_LOCAL;

    CUDA_CHECK(cudaSetDevice(rank));
    cudaStream_t stream;
    CUDA_CHECK(cudaStreamCreate(&stream));

    /* 38.0 GiB slab for Stage 1 (32 MoE + LM head), 36.5 GiB for Stage 0 */
    slab_init((stage == 1 ? 38000ULL : 36800ULL) * 1024ULL * 1024ULL);

    double t0 = now_sec();
    Shard s0;
    char path[512];
    snprintf(path, sizeof(path), "%s/model-00001-of-00065.safetensors", model_dir);
    if (!shard_open(&s0, path)) exit(1);
    size_t sz = 0;
    const float *h_tok_emb = (const float *)shard_tensor(&s0, "tok_embeddings.weight", &sz);
    float *d_final_norm = NULL;
    uint16_t *d_lm_head = NULL;
    if (stage == 1) {
        const void *p_fn = shard_tensor(&s0, "norm.weight", &sz);
        d_final_norm = (float *)up_raw(p_fn, sz);
        const uint16_t *h_lm = (const uint16_t *)shard_tensor(&s0, "output.weight", &sz);
        d_lm_head = (uint16_t *)up_raw(
            h_lm + (size_t)tp_rank * VOCAB_LOCAL * ER_HIDDEN,
            (size_t)VOCAB_LOCAL * ER_HIDDEN * sizeof(uint16_t));
    }

    StageLayer lw[LAYERS_PER_STAGE];
    int qkv_local_rows = Q_LOCAL_DIM + 2 * ER_HEAD_DIM; /* 1280 */
    uint16_t *qkv_tmp = (uint16_t *)malloc((size_t)qkv_local_rows * ER_HIDDEN * sizeof(uint16_t));

    for (int li = 0; li < LAYERS_PER_STAGE; li++) {
        int l = l_start + li;
        Shard sl;
        snprintf(path, sizeof(path), "%s/model-%05d-of-00065.safetensors", model_dir, l + 2);
        if (!shard_open(&sl, path)) exit(1);
        char nm[128];
        #define UP(field, T, fmt) do { snprintf(nm, sizeof(nm), fmt, l); const void *p = shard_tensor(&sl, nm, &sz); lw[li].field = (T *)up_raw(p, sz); } while (0)
        UP(attn_norm, float, "layers.%d.attention_norm.weight");
        UP(q_norm, float, "layers.%d.attention.q_norm.weight");
        UP(k_norm, float, "layers.%d.attention.k_norm.weight");
        UP(post_attn_norm, float, "layers.%d.post_attention_norm.weight");
        UP(post_attn_resid, float, "layers.%d.post_attention_residual.scale");
        UP(ffn_norm, float, "layers.%d.ffn_norm.weight");
        UP(post_ffn_norm, float, "layers.%d.post_ffn_norm.weight");
        UP(post_ffn_resid, float, "layers.%d.post_ffn_residual.scale");

        /* Pack [Q_local(1024), K_head(128), V_head(128)] into ONE contiguous GEMV matrix! */
        snprintf(nm, sizeof(nm), "layers.%d.attention.wqkv.weight", l);
        const uint16_t *wqkv = (const uint16_t *)shard_tensor(&sl, nm, &sz);
        memcpy(qkv_tmp, wqkv + (size_t)tp_rank * Q_LOCAL_DIM * ER_HIDDEN, (size_t)Q_LOCAL_DIM * ER_HIDDEN * sizeof(uint16_t));
        memcpy(qkv_tmp + (size_t)Q_LOCAL_DIM * ER_HIDDEN,
               wqkv + (size_t)(ER_HIDDEN + tp_rank * ER_HEAD_DIM) * ER_HIDDEN, (size_t)ER_HEAD_DIM * ER_HIDDEN * sizeof(uint16_t));
        memcpy(qkv_tmp + (size_t)(Q_LOCAL_DIM + ER_HEAD_DIM) * ER_HIDDEN,
               wqkv + (size_t)(ER_HIDDEN + ER_KV_DIM + tp_rank * ER_HEAD_DIM) * ER_HIDDEN, (size_t)ER_HEAD_DIM * ER_HIDDEN * sizeof(uint16_t));
        lw[li].wqkv_local = (uint16_t *)up_raw(qkv_tmp, (size_t)qkv_local_rows * ER_HIDDEN * sizeof(uint16_t));

        snprintf(nm, sizeof(nm), "layers.%d.attention.wo.weight", l);
        const uint16_t *wo = (const uint16_t *)shard_tensor(&sl, nm, &sz);
        lw[li].wo = up_bf16_col_slice(wo, ER_HIDDEN, ER_HIDDEN, tp_rank * Q_LOCAL_DIM, Q_LOCAL_DIM);

        if (l == 0) {
            snprintf(nm, sizeof(nm), "layers.%d.feed_forward.up.weight", l);
            const uint16_t *up = (const uint16_t *)shard_tensor(&sl, nm, &sz);
            lw[li].dense_up = (uint16_t *)up_raw(up + (size_t)tp_rank * DENSE_LOCAL_INTER * ER_HIDDEN, (size_t)DENSE_LOCAL_INTER * ER_HIDDEN * sizeof(uint16_t));
            snprintf(nm, sizeof(nm), "layers.%d.feed_forward.down.weight", l);
            const uint16_t *dn = (const uint16_t *)shard_tensor(&sl, nm, &sz);
            lw[li].dense_down = up_bf16_col_slice(dn, ER_HIDDEN, ER_DENSE_INTER, tp_rank * DENSE_LOCAL_INTER, DENSE_LOCAL_INTER);
        } else {
            snprintf(nm, sizeof(nm), "layers.%d.feed_forward.gate_kernel", l);
            lw[li].gate_t = up_bf16_t_row_slice((const uint16_t *)shard_tensor(&sl, nm, &sz), ER_HIDDEN, ER_EXPERTS, 0, ER_EXPERTS);
            UP(router_bias, float, "layers.%d.feed_forward.router_bias");

            snprintf(nm, sizeof(nm), "layers.%d.feed_forward.up_proj", l);
            const uint8_t *up_p = (const uint8_t *)shard_tensor(&sl, nm, &sz);
            size_t e_up_b = (size_t)ER_MOE_INTER * (ER_HIDDEN / 2);
            lw[li].up_proj = (uint8_t *)up_raw(up_p + (size_t)e_start * e_up_b, (size_t)EXPERTS_LOCAL * e_up_b);

            snprintf(nm, sizeof(nm), "layers.%d.feed_forward.up_proj_scale", l);
            const uint8_t *up_s = (const uint8_t *)shard_tensor(&sl, nm, &sz);
            size_t e_ups_b = (size_t)ER_MOE_INTER * (ER_HIDDEN / 32);
            lw[li].up_proj_scale = (uint8_t *)up_raw(up_s + (size_t)e_start * e_ups_b, (size_t)EXPERTS_LOCAL * e_ups_b);

            snprintf(nm, sizeof(nm), "layers.%d.feed_forward.down_proj", l);
            const uint8_t *dn_p = (const uint8_t *)shard_tensor(&sl, nm, &sz);
            size_t e_dn_b = (size_t)ER_HIDDEN * (ER_MOE_INTER / 2);
            lw[li].down_proj = (uint8_t *)up_raw(dn_p + (size_t)e_start * e_dn_b, (size_t)EXPERTS_LOCAL * e_dn_b);

            snprintf(nm, sizeof(nm), "layers.%d.feed_forward.down_proj_scale", l);
            const uint8_t *dn_s = (const uint8_t *)shard_tensor(&sl, nm, &sz);
            size_t e_dns_b = (size_t)ER_HIDDEN * (ER_MOE_INTER / 32);
            lw[li].down_proj_scale = (uint8_t *)up_raw(dn_s + (size_t)e_start * e_dns_b, (size_t)EXPERTS_LOCAL * e_dns_b);

            snprintf(nm, sizeof(nm), "layers.%d.feed_forward.expert_output_norm.scale", l);
            const float *enw = (const float *)shard_tensor(&sl, nm, &sz);
            lw[li].expert_out_norm = (float *)up_raw(enw + (size_t)e_start * ER_HIDDEN, (size_t)EXPERTS_LOCAL * ER_HIDDEN * sizeof(float));

            snprintf(nm, sizeof(nm), "layers.%d.feed_forward.shared_up_proj", l);
            lw[li].shared_up_t = up_bf16_t_row_slice((const uint16_t *)shard_tensor(&sl, nm, &sz), ER_HIDDEN, ER_SHARED_INTER, tp_rank * SHARED_LOCAL_INTER, SHARED_LOCAL_INTER);
            snprintf(nm, sizeof(nm), "layers.%d.feed_forward.shared_down_proj", l);
            lw[li].shared_down_t = up_bf16_t_col_slice((const uint16_t *)shard_tensor(&sl, nm, &sz), ER_SHARED_INTER, ER_HIDDEN, tp_rank * SHARED_LOCAL_INTER, SHARED_LOCAL_INTER);
            UP(shared_out_norm, float, "layers.%d.feed_forward.shared_expert_output_norm.scale");
        }
        #undef UP
        lw[li].k_cache = (float *)slab_alloc((size_t)ER_MAX_SEQ * ER_HEAD_DIM * sizeof(float));
        lw[li].v_cache = (float *)slab_alloc((size_t)ER_MAX_SEQ * ER_HEAD_DIM * sizeof(float));
        shard_close(&sl);
    }
    free(qkv_tmp);

    /* Init 8-GPU intra-NVSwitch comm + 16-GPU global comm (for single hop at layer 32) */
    ncclComm_t comm_stage, comm_global;
    NCCL_CHECK(ncclCommInitRank(&comm_stage, TP_SIZE, stage_id, tp_rank));
    NCCL_CHECK(ncclCommInitRank(&comm_global, NRANKS, global_id, rank));

    if (rank == 0 || rank == 8) {
        size_t mf = 0, mt = 0;
        CUDA_CHECK(cudaMemGetInfo(&mf, &mt));
        fprintf(stderr, "[ergo-tp8pp2] Stage %d (GPUs %d..%d, layers %2d..%2d) loaded in %.1f s (slab=%.2f GiB, free=%.2f GiB)\n",
                stage, stage * 8, stage * 8 + 7, l_start, l_end - 1, now_sec() - t0,
                (double)g_slab.used / (1024.0 * 1024.0 * 1024.0), (double)mf / (1024.0 * 1024.0 * 1024.0));
    }

    /* Scratch: d_moe_both holds [routed(8192), shared(8192)] contiguously for ONE fused AllReduce! */
    float *d_x, *d_normed, *d_qkv, *d_attn_out, *d_moe_both;
    float *d_ffn_mid, *d_ex_out, *d_shared_mid, *d_r_logits, *d_r_weights;
    float *d_logits = NULL, *d_p_val = NULL;
    int *d_r_ids, *d_p_idx = NULL, *d_next_tok;
    CUDA_CHECK(cudaMalloc(&d_x, ER_HIDDEN * sizeof(float)));
    CUDA_CHECK(cudaMalloc(&d_normed, ER_HIDDEN * sizeof(float)));
    CUDA_CHECK(cudaMalloc(&d_qkv, qkv_local_rows * sizeof(float)));
    CUDA_CHECK(cudaMalloc(&d_attn_out, Q_LOCAL_DIM * sizeof(float)));
    CUDA_CHECK(cudaMalloc(&d_moe_both, 2 * ER_HIDDEN * sizeof(float)));
    CUDA_CHECK(cudaMalloc(&d_ffn_mid, ER_TOP_K * ER_MOE_INTER * sizeof(float)));
    CUDA_CHECK(cudaMalloc(&d_ex_out, ER_TOP_K * ER_HIDDEN * sizeof(float)));
    CUDA_CHECK(cudaMalloc(&d_shared_mid, SHARED_LOCAL_INTER * sizeof(float)));
    CUDA_CHECK(cudaMalloc(&d_r_logits, ER_EXPERTS * sizeof(float)));
    CUDA_CHECK(cudaMalloc(&d_r_ids, ER_TOP_K * sizeof(int)));
    CUDA_CHECK(cudaMalloc(&d_r_weights, ER_TOP_K * sizeof(float)));
    CUDA_CHECK(cudaMalloc(&d_next_tok, sizeof(int)));
    if (stage == 1) {
        CUDA_CHECK(cudaMalloc(&d_logits, VOCAB_LOCAL * sizeof(float)));
        CUDA_CHECK(cudaMalloc(&d_p_val, 64 * sizeof(float)));
        CUDA_CHECK(cudaMalloc(&d_p_idx, 64 * sizeof(int)));
    }
    float *d_proj = d_moe_both;
    float *d_shared_out = d_moe_both + ER_HIDDEN;

    int cur_tok = prompt[0];
    int total_steps = n_prompt + max_new - 1;
    double t_gen0 = 0.0;
    int generated = 0;

    for (int pos = 0; pos < total_steps && pos < ER_MAX_SEQ; pos++) {
        double t_step0 = now_sec();
        if (stage == 0) {
            CUDA_CHECK(cudaMemcpyAsync(d_x, h_tok_emb + (size_t)cur_tok * ER_HIDDEN, ER_HIDDEN * sizeof(float), cudaMemcpyHostToDevice, stream));
        } else {
            /* Stage 1 waits for Stage 0's layer-32 hidden state (1 single 32 KB hop!) */
            NCCL_CHECK(ncclGroupStart());
            NCCL_CHECK(ncclRecv(d_x, ER_HIDDEN, ncclFloat, tp_rank, comm_global, stream));
            NCCL_CHECK(ncclGroupEnd());
        }

        /* Execute all 32 local layers 100% INSIDE our 8-GPU NVSwitch domain! */
        for (int li = 0; li < LAYERS_PER_STAGE; li++) {
            int l = l_start + li;
            const StageLayer *w = &lw[li];
            bool is_local = ((l + 1) % ER_GLOBAL_EVERY) != 0;

            k_rms_norm<<<1, 256, 0, stream>>>(d_x, w->attn_norm, d_normed, ER_HIDDEN);
            k_bf16_gemv<<<(qkv_local_rows + 7) / 8, 256, 0, stream>>>(w->wqkv_local, d_normed, d_qkv, qkv_local_rows, ER_HIDDEN);
            k_qk_norm_rope_local<<<Q_LOCAL_HEADS + 1, 64, 0, stream>>>(d_qkv, w->q_norm, w->k_norm, pos, is_local);
            k_kv_write_1head<<<1, ER_HEAD_DIM, 0, stream>>>(d_qkv, w->k_cache, w->v_cache, pos);
            k_gqa_decode_local<<<Q_LOCAL_HEADS, ER_HEAD_DIM, 0, stream>>>(d_qkv, w->k_cache, w->v_cache, d_attn_out, pos, is_local);
            k_bf16_gemv<<<(ER_HIDDEN + 7) / 8, 256, 0, stream>>>(w->wo, d_attn_out, d_proj, ER_HIDDEN, Q_LOCAL_DIM);
            NCCL_CHECK(ncclAllReduce(d_proj, d_proj, ER_HIDDEN, ncclFloat, ncclSum, comm_stage, stream));
            k_post_residual<<<1, 256, 0, stream>>>(d_proj, w->post_attn_norm, w->post_attn_resid, d_x, ER_HIDDEN);

            k_rms_norm<<<1, 256, 0, stream>>>(d_x, w->ffn_norm, d_normed, ER_HIDDEN);
            if (l == 0) {
                k_bf16_gemv<<<(DENSE_LOCAL_INTER + 7) / 8, 256, 0, stream>>>(w->dense_up, d_normed, d_ffn_mid, DENSE_LOCAL_INTER, ER_HIDDEN);
                k_relu2<<<(DENSE_LOCAL_INTER + 255) / 256, 256, 0, stream>>>(d_ffn_mid, DENSE_LOCAL_INTER);
                k_bf16_gemv<<<(ER_HIDDEN + 7) / 8, 256, 0, stream>>>(w->dense_down, d_ffn_mid, d_proj, ER_HIDDEN, DENSE_LOCAL_INTER);
                NCCL_CHECK(ncclAllReduce(d_proj, d_proj, ER_HIDDEN, ncclFloat, ncclSum, comm_stage, stream));
                k_post_residual<<<1, 256, 0, stream>>>(d_proj, w->post_ffn_norm, w->post_ffn_resid, d_x, ER_HIDDEN);
            } else {
                k_bf16_gemv<<<(ER_EXPERTS + 7) / 8, 256, 0, stream>>>(w->gate_t, d_normed, d_r_logits, ER_EXPERTS, ER_HIDDEN);
                k_route_topk8<<<1, 256, 0, stream>>>(d_r_logits, w->router_bias, d_r_ids, d_r_weights);

                /* Shared expert (TP=8) */
                k_bf16_gemv<<<(SHARED_LOCAL_INTER + 7) / 8, 256, 0, stream>>>(w->shared_up_t, d_normed, d_shared_mid, SHARED_LOCAL_INTER, ER_HIDDEN);
                k_relu2<<<(SHARED_LOCAL_INTER + 255) / 256, 256, 0, stream>>>(d_shared_mid, SHARED_LOCAL_INTER);
                k_bf16_gemv<<<(ER_HIDDEN + 7) / 8, 256, 0, stream>>>(w->shared_down_t, d_shared_mid, d_shared_out, ER_HIDDEN, SHARED_LOCAL_INTER);

                /* Routed MXFP4 experts (EP=8) */
                dim3 g_up((ER_MOE_INTER + 7) / 8, ER_TOP_K);
                k_mxfp4_ep_gemv<<<g_up, 256, 0, stream>>>(w->up_proj, w->up_proj_scale, d_r_ids, d_normed, d_ffn_mid, ER_MOE_INTER, ER_HIDDEN, 0, e_start, e_end);
                k_relu2<<<(ER_TOP_K * ER_MOE_INTER + 255) / 256, 256, 0, stream>>>(d_ffn_mid, ER_TOP_K * ER_MOE_INTER);
                dim3 g_dn((ER_HIDDEN + 7) / 8, ER_TOP_K);
                k_mxfp4_ep_gemv<<<g_dn, 256, 0, stream>>>(w->down_proj, w->down_proj_scale, d_r_ids, d_ffn_mid, d_ex_out, ER_HIDDEN, ER_MOE_INTER, ER_MOE_INTER, e_start, e_end);
                k_ep_norm_sum<<<1, 256, 0, stream>>>(d_ex_out, w->expert_out_norm, d_r_ids, d_r_weights, d_proj, e_start, e_end);

                /* ONE FUSED intra-NVSwitch AllReduce for BOTH routed + shared! */
                NCCL_CHECK(ncclAllReduce(d_moe_both, d_moe_both, 2 * ER_HIDDEN, ncclFloat, ncclSum, comm_stage, stream));
                k_moe_post_residual<<<1, 256, 0, stream>>>(d_proj, d_shared_out, w->shared_out_norm, w->post_ffn_norm, w->post_ffn_resid, d_x, ER_HIDDEN);
            }
        }

        if (stage == 0) {
            /* Send layer-32 hidden to paired rank in Stage 1 (rank + 8) */
            NCCL_CHECK(ncclGroupStart());
            NCCL_CHECK(ncclSend(d_x, ER_HIDDEN, ncclFloat, rank + TP_SIZE, comm_global, stream));
            NCCL_CHECK(ncclGroupEnd());
        }

        if (pos + 1 < n_prompt) {
            cur_tok = prompt[pos + 1];
            continue;
        }

        int next_tok = 0;
        if (stage == 1) {
            k_rms_norm<<<1, 256, 0, stream>>>(d_x, d_final_norm, d_normed, ER_HIDDEN);
            k_bf16_gemv<<<(VOCAB_LOCAL + 7) / 8, 256, 0, stream>>>(d_lm_head, d_normed, d_logits, VOCAB_LOCAL, ER_HIDDEN);
            k_argmax_part<<<64, 256, 0, stream>>>(d_logits, d_p_val, d_p_idx, VOCAB_LOCAL);
            float h_val[64];
            int h_idx[64];
            CUDA_CHECK(cudaMemcpyAsync(h_val, d_p_val, 64 * sizeof(float), cudaMemcpyDeviceToHost, stream));
            CUDA_CHECK(cudaMemcpyAsync(h_idx, d_p_idx, 64 * sizeof(int), cudaMemcpyDeviceToHost, stream));
            CUDA_CHECK(cudaStreamSynchronize(stream));

            float best_v = h_val[0];
            int best_i = tp_rank * VOCAB_LOCAL + h_idx[0];
            for (int i = 1; i < 64; i++) {
                if (h_val[i] > best_v) { best_v = h_val[i]; best_i = tp_rank * VOCAB_LOCAL + h_idx[i]; }
            }
            float pair[2] = { best_v, (float)best_i };
            CUDA_CHECK(cudaMemcpyAsync(d_p_val, pair, 2 * sizeof(float), cudaMemcpyHostToDevice, stream));
            NCCL_CHECK(ncclAllGather(d_p_val, d_logits, 2, ncclFloat, comm_stage, stream));
            float all_p[TP_SIZE * 2];
            CUDA_CHECK(cudaMemcpyAsync(all_p, d_logits, TP_SIZE * 2 * sizeof(float), cudaMemcpyDeviceToHost, stream));
            CUDA_CHECK(cudaStreamSynchronize(stream));
            best_v = all_p[0]; next_tok = (int)all_p[1];
            for (int r = 1; r < TP_SIZE; r++) {
                if (all_p[2 * r] > best_v) { best_v = all_p[2 * r]; next_tok = (int)all_p[2 * r + 1]; }
            }
            CUDA_CHECK(cudaMemcpyAsync(d_next_tok, &next_tok, sizeof(int), cudaMemcpyHostToDevice, stream));
        }

        /* Broadcast 4-byte next_tok from rank 8 to all 16 ranks */
        NCCL_CHECK(ncclBroadcast(d_next_tok, d_next_tok, 1, ncclInt, TP_SIZE, comm_global, stream));
        CUDA_CHECK(cudaMemcpyAsync(&next_tok, d_next_tok, sizeof(int), cudaMemcpyDeviceToHost, stream));
        CUDA_CHECK(cudaStreamSynchronize(stream));

        if (rank == 0) {
            if (generated == 0) t_gen0 = now_sec();
            generated++;
            double dt = now_sec() - t_step0;
            printf("TOKEN %d %.4f\n", next_tok, dt);
            fflush(stdout);
        }
        if (next_tok == ER_EOS_TOKEN || next_tok == ER_CTRL100_TOKEN) break;
        cur_tok = next_tok;
    }

    if (rank == 0 && generated > 1) {
        double dt = now_sec() - t_gen0;
        fprintf(stderr, "[ergo-tp8pp2] generated %d tokens (%.2f s, %.2f tok/s after first token)\n",
                generated, dt, (double)(generated - 1) / dt);
    }
    ncclCommDestroy(comm_stage);
    ncclCommDestroy(comm_global);
    shard_close(&s0);
    exit(0);
}

int main(int argc, char **argv) {
    const char *model_dir = NULL;
    const char *tokens_str = "2";
    int max_new = 150;
    for (int i = 1; i < argc; i++) {
        if (strcmp(argv[i], "--model-dir") == 0 && i + 1 < argc) model_dir = argv[++i];
        else if (strcmp(argv[i], "--tokens") == 0 && i + 1 < argc) tokens_str = argv[++i];
        else if (strcmp(argv[i], "--max-new") == 0 && i + 1 < argc) max_new = atoi(argv[++i]);
    }
    if (!model_dir) {
        fprintf(stderr, "usage: psionic-ergo-tp8pp2 --model-dir DIR --tokens ID,ID,... --max-new N\n");
        return 2;
    }

    int prompt[1024];
    int n_prompt = 0;
    {
        char *dup = strdup(tokens_str);
        for (char *tok = strtok(dup, ","); tok && n_prompt < 1024; tok = strtok(NULL, ",")) {
            prompt[n_prompt++] = atoi(tok);
        }
        free(dup);
    }

    ncclUniqueId global_id, stage_ids[PP_SIZE];
    NCCL_CHECK(ncclGetUniqueId(&global_id));
    for (int s = 0; s < PP_SIZE; s++) NCCL_CHECK(ncclGetUniqueId(&stage_ids[s]));

    pid_t pids[NRANKS];
    for (int r = 0; r < NRANKS; r++) {
        pid_t pid = fork();
        if (pid == 0) {
            run_rank(r, global_id, stage_ids[r / TP_SIZE], model_dir, prompt, n_prompt, max_new);
        }
        pids[r] = pid;
    }

    int status = 0;
    for (int r = 0; r < NRANKS; r++) {
        int st = 0;
        waitpid(pids[r], &st, 0);
        if (!WIFEXITED(st) || WEXITSTATUS(st) != 0) status = 1;
    }
    return status;
}
