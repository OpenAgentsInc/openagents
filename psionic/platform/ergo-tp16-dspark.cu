/* Firm reason: 5 (native 16-GPU direct-NVSwitch TP=16 + Tensor Core BF16/MXFP4 + Split-KV Flash-Decoding + lossless Amazon-FMR/Ergo-dspark CUDA Graph engine + built-in OpenAI HTTP SSE server for Amazon-FMR/Ergo 1.1T MoE; math matches psionic/lib/ergo/) */
/* psionic-ergo-tp16-dspark: 64-layer Amazon-FMR/Ergo 1.1T + 5-layer Qwen3 Ergo-dspark
 * high-throughput long-context speculative decoding + OpenAI HTTP SSE server across
 * 16x A100-SXM4-40GB (all-to-all NV12 NVSwitch P2P):
 *   - Full TP=16 across attention, dense layer 0, shared experts, all 256 routed MXFP4 experts,
 *     AND the 3.24B BF16 Ergo-dspark drafter (100% VRAM resident, ZERO spill!)
 *   - Native A100 Tensor Core BF16 GEMM (PTX mma.sync.aligned.m16n8k16) for decode (B<=8) and
 *     4-tile N=32 prefill (B<=128)
 *   - Native A100 Tensor Core MXFP4 grouped GEMM with 64-bit sector-coalesced loads, inline
 *     E2M1->BF16x2 LUT/bitmath, per-32 UE8M0 scaling, and 2-tile N=16 prefill reuse
 *   - Unified 32-warp Split-KV Multi-Query Flash-Decoding GQA (reads K/V once across all 4 Q
 *     heads x 8 tokens) + 1024-slot ring buffer for 48 local sliding-window layers -> 32K+ context!
 *   - Full 64-layer target verify pass AND 5-layer DSpark draft pass captured as CUDA Graphs
 *     with parallel multi-stream overlap (shared expert + DSpark taps overlapped with MoE/attn)
 *   - Chunked batched prefill (B=128) + multi-turn prefix KV cache reuse + built-in C++
 *     HuggingFace tokenizer.json & OpenAI HTTP SSE server (--serve --host 127.0.0.1 --port 8091)
 *
 * Build:
 *   nvcc -O3 -arch=sm_80 -use_fast_math -std=c++14 psionic/platform/ergo-tp16-dspark.cu -o psionic-ergo-tp16-dspark -lm -lpthread
 */
#include <cuda_runtime.h>
#include <cuda_bf16.h>
#include <cuda_fp16.h>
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

#include "ergo-serve.h"

/* ---- Compile-time optimization toggles (all verified for parity & speed) - */
#ifndef ER_KV_FP32
#define ER_KV_FP32 0       /* 0 = BF16 KV cache (360 MiB @ 32K, 2x long-ctx BW), 1 = FP32 */
#endif
#ifndef ER_P2P_BF16
#define ER_P2P_BF16 1      /* 1 = BF16 P2P collectives (2x less NVSwitch traffic), 0 = FP32 */
#endif
#ifndef ER_MX_TC
#define ER_MX_TC 1         /* 1 = BF16 Tensor Core MXFP4 grouped GEMM, 0 = scalar FP32 */
#endif
#ifndef ER_MX_LUT
#define ER_MX_LUT 0        /* 0 = pure-register bitmath (zero smem bank conflicts!), 1 = 1KB smem LUT */
#endif
#ifndef ER_OVERLAP_AUX
#define ER_OVERLAP_AUX 1   /* 1 = overlap shared expert & fc taps on stream_aux in Graph */
#endif

#if ER_KV_FP32
typedef float kv_t;
#else
typedef uint16_t kv_t;
#endif

#if ER_P2P_BF16
typedef uint16_t p2p_t;
#else
typedef float p2p_t;
#endif

#define NRANKS 16
#define TP_SIZE 16

/* Target Ergo 1.1T constants */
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
#define ER_DEFAULT_MAX_SEQ 32768
#define ER_EOS_TOKEN 1
#define ER_CTRL100_TOKEN 248

/* Local attention ring buffer (power of 2; 4096 slots = 96 MiB BF16 -> 3584-tok Turn-2 rewind margin!) */
#define LOCAL_KV_SLOTS 4096
#define LOCAL_KV_MASK  (LOCAL_KV_SLOTS - 1)

/* Per-rank TP=16 dimensions */
#define Q_LOCAL_HEADS (ER_Q_HEADS / TP_SIZE)           /* 4 Q heads/GPU */
#define Q_LOCAL_DIM (Q_LOCAL_HEADS * ER_HEAD_DIM)      /* 512 */
#define QKV_LOCAL_ROWS (Q_LOCAL_DIM + 2 * ER_HEAD_DIM) /* 768 */
#define DENSE_LOCAL_INTER (ER_DENSE_INTER / TP_SIZE)   /* 2048 */
#define SHARED_LOCAL_INTER (ER_SHARED_INTER / TP_SIZE) /* 512 */
#define MOE_UP_LOCAL (ER_MOE_INTER / TP_SIZE)          /* 256 rows/expert/GPU */
#define MOE_DN_LOCAL (ER_HIDDEN / TP_SIZE)             /* 512 rows/expert/GPU */
#define VOCAB_LOCAL (ER_VOCAB / TP_SIZE)               /* 16384 vocab/GPU */
#define P2P_UP_ELEMS (ER_TOP_K * MOE_UP_LOCAL + SHARED_LOCAL_INTER) /* 2560 */

/* Amazon-FMR/Ergo-dspark constants */
#define DS_LAYERS 5
#define DS_INTER 16384
#define DS_LOCAL_INTER (DS_INTER / TP_SIZE)            /* 1024 */
#define DS_BLOCK 8                                     /* block_size = 8 */
#define DS_MASK_TOK 4                                  /* mask_token_id = 4 */
#define DS_MARKOV_RANK 256
#define DS_NTAPS 5
#define B_MAX (DS_BLOCK + 1)                           /* max verify batch = 9 */
#define B_PREFILL_MAX 128                              /* max chunked prefill batch */
#define MAX_PREFILL_PAIRS (B_PREFILL_MAX * ER_TOP_K)   /* 1024 */
#define GQA_SPLITS_LOCAL 1
#define GQA_SPLITS_GLOBAL 32
#define DS_GQA_SPLITS 32
#define GQA_SPLITS_PREFILL 8

static const int DS_TAP_LAYERS[DS_NTAPS] = { 1, 16, 31, 46, 61 };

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

/* ---- CUDA device primitives & NVSwitch P2P barrier ----------------------- */
__device__ __forceinline__ float d_ue8m0(uint8_t s) {
    if (s == 0) return __uint_as_float(0x00400000U);
    return __uint_as_float(((uint32_t)s) << 23);
}
__device__ __forceinline__ float warp_sum_f(float v) {
    for (int off = 16; off > 0; off >>= 1) v += __shfl_down_sync(0xffffffffU, v, off);
    return v;
}
__device__ __forceinline__ double warp_sum_d(double v) {
    for (int off = 16; off > 0; off >>= 1) v += __shfl_down_sync(0xffffffffU, v, off);
    return v;
}
__device__ __forceinline__ uint2 f4_to_bf16x4(float4 v) {
    __nv_bfloat162 lo = __floats2bfloat162_rn(v.x, v.y);
    __nv_bfloat162 hi = __floats2bfloat162_rn(v.z, v.w);
    return make_uint2(*reinterpret_cast<const uint32_t *>(&lo), *reinterpret_cast<const uint32_t *>(&hi));
}
__device__ __forceinline__ float4 bf16x4_to_f4(uint2 v) {
    float2 lo = __bfloat1622float2(*reinterpret_cast<const __nv_bfloat162 *>(&v.x));
    float2 hi = __bfloat1622float2(*reinterpret_cast<const __nv_bfloat162 *>(&v.y));
    return make_float4(lo.x, lo.y, hi.x, hi.y);
}
__device__ __forceinline__ uint32_t e2m1_byte_to_bf16x2(uint32_t b) {
    /* Exact bitmath E2M1 pair (lo nibble -> low bf16, hi nibble -> high bf16), ZERO subnormals! */
    uint32_t u = (b & 0x0FU) | ((b & 0xF0U) << 12);
    uint32_t s = (u & 0x00080008U) << 12;
    uint32_t m = u & 0x00070007U;
    uint32_t is_nz  = (m | (m >> 1) | (m >> 2)) & 0x00010001U;
    uint32_t is_ge2 = ((m >> 1) | (m >> 2)) & 0x00010001U;
    uint32_t base   = (is_nz << 14) - (is_nz << 8);
    uint32_t off    = (m & (is_ge2 * 7U)) << 6;
    return s | (base + off);
}
__device__ __forceinline__ p2p_t f_to_p2p(float v) {
#if ER_P2P_BF16
    return __bfloat16_as_ushort(__float2bfloat16(v));
#else
    return v;
#endif
}
__device__ __forceinline__ float4 ld_p2p4(const p2p_t *base, size_t idx4) {
#if ER_P2P_BF16
    uint2 raw = ((const uint2 *)base)[idx4];
    return bf16x4_to_f4(raw);
#else
    return ((const float4 *)base)[idx4];
#endif
}
__device__ __forceinline__ kv_t f_to_kv(float v) {
#if ER_KV_FP32
    return v;
#else
    return __bfloat16_as_ushort(__float2bfloat16(v));
#endif
}
__device__ __forceinline__ float2 ld_kv2(const kv_t *ptr) {
#if ER_KV_FP32
    return *reinterpret_cast<const float2 *>(ptr);
#else
    uint32_t raw = *reinterpret_cast<const uint32_t *>(ptr);
    return __bfloat1622float2(*reinterpret_cast<const __nv_bfloat162 *>(&raw));
#endif
}

__device__ __forceinline__ void st_release_sys_u32(uint32_t *ptr, uint32_t val) {
    asm volatile("st.release.sys.global.u32 [%0], %1;" :: "l"(ptr), "r"(val) : "memory");
}
__device__ __forceinline__ uint32_t ld_acquire_sys_u32(const uint32_t *ptr) {
    uint32_t val;
    asm volatile("ld.acquire.sys.global.u32 %0, [%1];" : "=r"(val) : "l"(ptr) : "memory");
    return val;
}

typedef struct {
    uint32_t *arrive[NRANKS];      /* uint32_t[16] */
    p2p_t    *proj[2][NRANKS];     /* double-buffered p2p_t[B_PREFILL_MAX * 8192] */
    uint16_t *up_buf[NRANKS];      /* BF16 uint16_t[B_PREFILL_MAX * 2560] */
    double   *sq9[NRANKS];         /* double[B_PREFILL_MAX * 9] */
    p2p_t    *ex_loc[NRANKS];      /* p2p_t[B_PREFILL_MAX * 8 * 512] */
    p2p_t    *sh_loc[NRANKS];      /* p2p_t[B_PREFILL_MAX * 512] */
    float    *tok_emb[NRANKS];     /* float[16384 * 8192] sharded F32 embeddings */
    float    *ctx_loc[NRANKS];     /* float[B_PREFILL_MAX * 512] sharded fc(5 taps) */
    uint16_t *markov_w1[NRANKS];   /* uint16_t[16384 * 256] sharded BF16 markov_w1 */
    float    *arg_val[NRANKS];     /* float[B_MAX] */
    int      *arg_idx[NRANKS];     /* int[B_MAX] */
} PeerTable;

__device__ __forceinline__ void p2p_barrier_warp(int my_rank, uint32_t *d_seq, const PeerTable &peers) {
    int tid = threadIdx.x;
    if (tid < 32) {
        uint32_t seq = 0;
        if (tid == 0) {
            __threadfence_system();
            seq = (*d_seq) + 1U;
            *d_seq = seq;
        }
        seq = __shfl_sync(0xffffffffU, seq, 0);
        if (tid < NRANKS) {
            st_release_sys_u32(peers.arrive[tid] + my_rank, seq);
            const uint32_t *my_slot = peers.arrive[my_rank] + tid;
            while (ld_acquire_sys_u32(my_slot) < seq) {}
        }
        __syncwarp();
    }
}

__global__ void k_p2p_barrier(int my_rank, uint32_t *d_seq, PeerTable peers) {
    p2p_barrier_warp(my_rank, d_seq, peers);
}

__device__ __forceinline__ double block_sum_d_1024(double v, double *smem32) {
    int tid = threadIdx.x;
    v = warp_sum_d(v);
    if ((tid & 31) == 0) smem32[tid >> 5] = v;
    __syncthreads();
    if (tid < 32) {
        double w = warp_sum_d(smem32[tid]);
        if (tid == 0) smem32[0] = w;
    }
    __syncthreads();
    return smem32[0];
}

/* ---- Embedding & RMSNorm kernels (dual FP32 + BF16 output) --------------- */
__global__ void k_embed_norm_batch(
    PeerTable peers, const int * __restrict__ d_tokens,
    const float * __restrict__ norm_w, float * __restrict__ x_out,
    float * __restrict__ normed_f32, uint16_t * __restrict__ normed_bf16
) {
    __shared__ double smem[32];
    int b = blockIdx.x;
    int tid = threadIdx.x;
    int tok = d_tokens[b];
    int owner = tok / VOCAB_LOCAL;
    int local_id = tok - owner * VOCAB_LOCAL;
    const float4 *src4 = (const float4 *)(peers.tok_emb[owner] + (size_t)local_id * ER_HIDDEN);
    float4 *xo4 = (float4 *)(x_out + (size_t)b * ER_HIDDEN);
    int i0 = tid, i1 = tid + 1024;
    float4 xv0 = src4[i0], xv1 = src4[i1];
    xo4[i0] = xv0;
    xo4[i1] = xv1;

    if (norm_w != NULL) {
        double nsq = (double)xv0.x*xv0.x + (double)xv0.y*xv0.y + (double)xv0.z*xv0.z + (double)xv0.w*xv0.w
                   + (double)xv1.x*xv1.x + (double)xv1.y*xv1.y + (double)xv1.z*xv1.z + (double)xv1.w*xv1.w;
        float inv_n = (float)rsqrt(block_sum_d_1024(nsq, smem) / (double)ER_HIDDEN + ER_RMS_EPS);
        const float4 *nw4 = (const float4 *)norm_w;
        float4 nw0 = nw4[i0], nw1 = nw4[i1];
        float4 o0 = make_float4(xv0.x * inv_n * nw0.x, xv0.y * inv_n * nw0.y, xv0.z * inv_n * nw0.z, xv0.w * inv_n * nw0.w);
        float4 o1 = make_float4(xv1.x * inv_n * nw1.x, xv1.y * inv_n * nw1.y, xv1.z * inv_n * nw1.z, xv1.w * inv_n * nw1.w);
        if (normed_f32 != NULL) {
            float4 *o4 = (float4 *)(normed_f32 + (size_t)b * ER_HIDDEN);
            o4[i0] = o0; o4[i1] = o1;
        }
        if (normed_bf16 != NULL) {
            uint2 *ob = (uint2 *)(normed_bf16 + (size_t)b * ER_HIDDEN);
            ob[i0] = f4_to_bf16x4(o0); ob[i1] = f4_to_bf16x4(o1);
        }
    }
}

__global__ void k_rms_norm_batch(
    const float * __restrict__ x, const float * __restrict__ w,
    float * __restrict__ out_f32, uint16_t * __restrict__ out_bf16
) {
    __shared__ double smem[32];
    int b = blockIdx.x;
    int tid = threadIdx.x;
    int i0 = tid, i1 = tid + 1024;
    const float4 *x4 = (const float4 *)(x + (size_t)b * ER_HIDDEN);
    float4 xv0 = x4[i0], xv1 = x4[i1];
    double nsq = (double)xv0.x*xv0.x + (double)xv0.y*xv0.y + (double)xv0.z*xv0.z + (double)xv0.w*xv0.w
               + (double)xv1.x*xv1.x + (double)xv1.y*xv1.y + (double)xv1.z*xv1.z + (double)xv1.w*xv1.w;
    float inv_n = (float)rsqrt(block_sum_d_1024(nsq, smem) / (double)ER_HIDDEN + ER_RMS_EPS);
    const float4 *nw4 = (const float4 *)w;
    float4 nw0 = nw4[i0], nw1 = nw4[i1];
    float4 o0 = make_float4(xv0.x * inv_n * nw0.x, xv0.y * inv_n * nw0.y, xv0.z * inv_n * nw0.z, xv0.w * inv_n * nw0.w);
    float4 o1 = make_float4(xv1.x * inv_n * nw1.x, xv1.y * inv_n * nw1.y, xv1.z * inv_n * nw1.z, xv1.w * inv_n * nw1.w);
    if (out_f32 != NULL) {
        float4 *o4 = (float4 *)(out_f32 + (size_t)b * ER_HIDDEN);
        o4[i0] = o0; o4[i1] = o1;
    }
    if (out_bf16 != NULL) {
        uint2 *ob = (uint2 *)(out_bf16 + (size_t)b * ER_HIDDEN);
        ob[i0] = f4_to_bf16x4(o0); ob[i1] = f4_to_bf16x4(o1);
    }
}

/* ---- NATIVE A100 TENSOR CORE BF16 GEMM (Decode B<=8 & Prefill N=32!) ----- */
template <bool RELU2, int WPB, bool ACCUM_ADD, bool ACCUM_SQ9, bool OUT_P2P>
__global__ void __launch_bounds__(WPB * 32, 2) k_bf16_tc(
    const uint16_t * __restrict__ w, const uint16_t * __restrict__ x_bf16,
    float * __restrict__ out_f32, uint16_t * __restrict__ out_bf16, p2p_t * __restrict__ out_p2p,
    int rows, int cols, int B, int x_stride, int out_stride,
    const float * __restrict__ out_norm, double * __restrict__ d_sq9
) {
    int row0 = blockIdx.x * 16;
    if (row0 >= rows) return;
    int tid = threadIdx.x;
    int wid = tid >> 5;
    int lane = tid & 31;
    int g = lane >> 2;
    int t = lane & 3;

    const uint32_t *w_g0 = (const uint32_t *)(w + (size_t)(row0 + g) * (size_t)cols);
    const uint32_t *w_g8 = (const uint32_t *)(w + (size_t)(row0 + g + 8) * (size_t)cols);
    int k_steps = cols >> 4;
    __shared__ float sm[WPB][16][8];

    for (int b0 = 0; b0 < B; b0 += 8) {
        int c = (B - b0 < 8) ? (B - b0) : 8;
        int bg = (g < c) ? (b0 + g) : b0;
        const uint32_t *x_g = (const uint32_t *)(x_bf16 + (size_t)bg * (size_t)x_stride);

        float d0 = 0.0f, d1 = 0.0f, d2 = 0.0f, d3 = 0.0f;
        #pragma unroll 2
        for (int ks = wid; ks < k_steps; ks += WPB) {
            int ko = (ks << 3) + t;
            uint32_t a0 = __ldg(w_g0 + ko);
            uint32_t a1 = __ldg(w_g8 + ko);
            uint32_t a2 = __ldg(w_g0 + ko + 4);
            uint32_t a3 = __ldg(w_g8 + ko + 4);
            uint32_t b_lo = __ldg(x_g + ko);
            uint32_t b_hi = __ldg(x_g + ko + 4);
            asm volatile(
                "mma.sync.aligned.m16n8k16.row.col.f32.bf16.bf16.f32 "
                "{%0, %1, %2, %3}, {%4, %5, %6, %7}, {%8, %9}, {%0, %1, %2, %3};"
                : "+f"(d0), "+f"(d1), "+f"(d2), "+f"(d3)
                : "r"(a0), "r"(a1), "r"(a2), "r"(a3), "r"(b_lo), "r"(b_hi)
            );
        }

        sm[wid][g][2 * t]         = d0;
        sm[wid][g][2 * t + 1]     = d1;
        sm[wid][g + 8][2 * t]     = d2;
        sm[wid][g + 8][2 * t + 1] = d3;
        __syncthreads();

        if (tid < 128) {
            int j = tid >> 4;  /* 0..7 token */
            int r = tid & 15;  /* 0..15 contiguous row -> coalesced store + half-warp sq9! */
            float v = 0.0f;
            if (j < c) {
                #pragma unroll
                for (int wi = 0; wi < WPB; wi++) v += sm[wi][r][j];
                if (RELU2) v = (v > 0.0f) ? (v * v) : 0.0f;
            }
            if (ACCUM_SQ9) {
                double sq = (j < c) ? ((double)v * (double)v) : 0.0;
                for (int off = 8; off > 0; off >>= 1) sq += __shfl_down_sync(0xffffffffU, sq, off, 16);
                if (j < c) {
                    int b = b0 + j;
                    if (r == 0) atomicAdd(&d_sq9[b * 9 + 8], sq);
                    float vn = v * out_norm[row0 + r];
                    if (OUT_P2P && out_p2p != NULL) out_p2p[(size_t)b * (size_t)out_stride + (row0 + r)] = f_to_p2p(vn);
                    else if (out_f32 != NULL) out_f32[(size_t)b * (size_t)out_stride + (row0 + r)] = vn;
                }
            } else if (j < c) {
                int b = b0 + j;
                size_t idx = (size_t)b * (size_t)out_stride + (row0 + r);
                if (OUT_P2P && out_p2p != NULL) {
                    out_p2p[idx] = f_to_p2p(v);
                } else if (out_f32 != NULL) {
                    if (ACCUM_ADD) out_f32[idx] += v;
                    else out_f32[idx] = v;
                }
                if (out_bf16 != NULL) {
                    out_bf16[idx] = __bfloat16_as_ushort(__float2bfloat16(v));
                }
            }
        }
        if (b0 + 8 < B) __syncthreads();
    }
}

/* Dynamic-B variant for graphed DSpark context KV projection (B = *d_B <= B_MAX) */
template <int WPB>
__global__ void __launch_bounds__(WPB * 32, 2) k_bf16_tc_dynB(
    const uint16_t * __restrict__ w, const uint16_t * __restrict__ x_bf16,
    float * __restrict__ out_f32, int rows, int cols,
    const int * __restrict__ d_B, int x_stride, int out_stride
) {
    int B = *d_B;
    if (B <= 0) return;
    int row0 = blockIdx.x * 16;
    if (row0 >= rows) return;
    int tid = threadIdx.x;
    int wid = tid >> 5;
    int lane = tid & 31;
    int g = lane >> 2;
    int t = lane & 3;
    const uint32_t *w_g0 = (const uint32_t *)(w + (size_t)(row0 + g) * (size_t)cols);
    const uint32_t *w_g8 = (const uint32_t *)(w + (size_t)(row0 + g + 8) * (size_t)cols);
    int k_steps = cols >> 4;
    __shared__ float sm[WPB][16][8];

    for (int b0 = 0; b0 < B; b0 += 8) {
        int c = (B - b0 < 8) ? (B - b0) : 8;
        int bg = (g < c) ? (b0 + g) : b0;
        const uint32_t *x_g = (const uint32_t *)(x_bf16 + (size_t)bg * (size_t)x_stride);
        float d0 = 0.0f, d1 = 0.0f, d2 = 0.0f, d3 = 0.0f;
        #pragma unroll 2
        for (int ks = wid; ks < k_steps; ks += WPB) {
            int ko = (ks << 3) + t;
            uint32_t a0 = __ldg(w_g0 + ko);
            uint32_t a1 = __ldg(w_g8 + ko);
            uint32_t a2 = __ldg(w_g0 + ko + 4);
            uint32_t a3 = __ldg(w_g8 + ko + 4);
            uint32_t b_lo = __ldg(x_g + ko);
            uint32_t b_hi = __ldg(x_g + ko + 4);
            asm volatile(
                "mma.sync.aligned.m16n8k16.row.col.f32.bf16.bf16.f32 "
                "{%0, %1, %2, %3}, {%4, %5, %6, %7}, {%8, %9}, {%0, %1, %2, %3};"
                : "+f"(d0), "+f"(d1), "+f"(d2), "+f"(d3)
                : "r"(a0), "r"(a1), "r"(a2), "r"(a3), "r"(b_lo), "r"(b_hi)
            );
        }
        sm[wid][g][2 * t]         = d0;
        sm[wid][g][2 * t + 1]     = d1;
        sm[wid][g + 8][2 * t]     = d2;
        sm[wid][g + 8][2 * t + 1] = d3;
        __syncthreads();
        if (tid < 128) {
            int j = tid >> 4;
            int r = tid & 15;
            if (j < c) {
                float v = 0.0f;
                #pragma unroll
                for (int wi = 0; wi < WPB; wi++) v += sm[wi][r][j];
                out_f32[(size_t)(b0 + j) * (size_t)out_stride + (row0 + r)] = v;
            }
        }
        if (b0 + 8 < B) __syncthreads();
    }
}

/* 4-Tile (N=32 tokens/block) BF16 Tensor Core GEMM for fast chunked prefill (B > 8)!
 * Reads W ONCE across 32 tokens (4x weight reuse + 4x grid blocks saturating all 108 SMs!). */
template <bool RELU2, int WPB, bool ACCUM_ADD, bool ACCUM_SQ9, bool OUT_P2P>
__global__ void __launch_bounds__(WPB * 32, 2) k_bf16_tc_prefill(
    const uint16_t * __restrict__ w, const uint16_t * __restrict__ x_bf16,
    float * __restrict__ out_f32, uint16_t * __restrict__ out_bf16, p2p_t * __restrict__ out_p2p,
    int rows, int cols, int B, int x_stride, int out_stride,
    const float * __restrict__ out_norm, double * __restrict__ d_sq9
) {
    int row0 = blockIdx.x * 16;
    if (row0 >= rows) return;
    int b_base = blockIdx.y * 32;
    if (b_base >= B) return;
    int b_cnt = (B - b_base < 32) ? (B - b_base) : 32;

    int tid = threadIdx.x;
    int wid = tid >> 5;
    int lane = tid & 31;
    int g = lane >> 2;
    int t = lane & 3;

    const uint32_t *w_g0 = (const uint32_t *)(w + (size_t)(row0 + g) * (size_t)cols);
    const uint32_t *w_g8 = (const uint32_t *)(w + (size_t)(row0 + g + 8) * (size_t)cols);
    const uint32_t *xg[4];
    #pragma unroll
    for (int nt = 0; nt < 4; nt++) {
        int bg = b_base + nt * 8 + g;
        if (bg >= B) bg = B - 1;
        xg[nt] = (const uint32_t *)(x_bf16 + (size_t)bg * (size_t)x_stride);
    }

    float d[4][4];
    #pragma unroll
    for (int nt = 0; nt < 4; nt++) d[nt][0] = d[nt][1] = d[nt][2] = d[nt][3] = 0.0f;

    int k_steps = cols >> 4;
    for (int ks = wid; ks < k_steps; ks += WPB) {
        int ko = (ks << 3) + t;
        uint32_t a0 = __ldg(w_g0 + ko);
        uint32_t a1 = __ldg(w_g8 + ko);
        uint32_t a2 = __ldg(w_g0 + ko + 4);
        uint32_t a3 = __ldg(w_g8 + ko + 4);
        #pragma unroll
        for (int nt = 0; nt < 4; nt++) {
            uint32_t b_lo = __ldg(xg[nt] + ko);
            uint32_t b_hi = __ldg(xg[nt] + ko + 4);
            asm volatile(
                "mma.sync.aligned.m16n8k16.row.col.f32.bf16.bf16.f32 "
                "{%0, %1, %2, %3}, {%4, %5, %6, %7}, {%8, %9}, {%0, %1, %2, %3};"
                : "+f"(d[nt][0]), "+f"(d[nt][1]), "+f"(d[nt][2]), "+f"(d[nt][3])
                : "r"(a0), "r"(a1), "r"(a2), "r"(a3), "r"(b_lo), "r"(b_hi)
            );
        }
    }

    __shared__ float sm[WPB][16][8];
    #pragma unroll
    for (int nt = 0; nt < 4; nt++) {
        int b0 = b_base + nt * 8;
        if (b0 >= B) break;
        int c = (B - b0 < 8) ? (B - b0) : 8;
        sm[wid][g][2 * t]         = d[nt][0];
        sm[wid][g][2 * t + 1]     = d[nt][1];
        sm[wid][g + 8][2 * t]     = d[nt][2];
        sm[wid][g + 8][2 * t + 1] = d[nt][3];
        __syncthreads();
        if (tid < 128) {
            int j = tid >> 4;
            int r = tid & 15;
            float v = 0.0f;
            if (j < c) {
                #pragma unroll
                for (int wi = 0; wi < WPB; wi++) v += sm[wi][r][j];
                if (RELU2) v = (v > 0.0f) ? (v * v) : 0.0f;
            }
            if (ACCUM_SQ9) {
                double sq = (j < c) ? ((double)v * (double)v) : 0.0;
                for (int off = 8; off > 0; off >>= 1) sq += __shfl_down_sync(0xffffffffU, sq, off, 16);
                if (j < c) {
                    int b = b0 + j;
                    if (r == 0) atomicAdd(&d_sq9[b * 9 + 8], sq);
                    float vn = v * out_norm[row0 + r];
                    if (OUT_P2P && out_p2p != NULL) out_p2p[(size_t)b * (size_t)out_stride + (row0 + r)] = f_to_p2p(vn);
                    else if (out_f32 != NULL) out_f32[(size_t)b * (size_t)out_stride + (row0 + r)] = vn;
                }
            } else if (j < c) {
                int b = b0 + j;
                size_t idx = (size_t)b * (size_t)out_stride + (row0 + r);
                if (OUT_P2P && out_p2p != NULL) out_p2p[idx] = f_to_p2p(v);
                else if (out_f32 != NULL) {
                    if (ACCUM_ADD) out_f32[idx] += v;
                    else out_f32[idx] = v;
                }
                if (out_bf16 != NULL) out_bf16[idx] = __bfloat16_as_ushort(__float2bfloat16(v));
            }
        }
        if (nt < 3) __syncthreads();
    }
    (void)b_cnt;
}

/* Split-K BF16 Tensor Core GEMM for low-row decode matrices (wqkv SK=2 -> 96 blks, gate SK=8 -> 128 blks)!
 * Writes sk partials to out_sk[sk * B * rows + b * rows + row], reduced with ZERO extra launch in consumer! */
template <int WPB>
__global__ void __launch_bounds__(WPB * 32, 2) k_bf16_tc_splitk(
    const uint16_t * __restrict__ w, const uint16_t * __restrict__ x_bf16,
    float * __restrict__ out_sk, int rows, int cols, int B, int x_stride, int SK
) {
    int row0 = blockIdx.x * 16;
    if (row0 >= rows) return;
    int sk = blockIdx.y;
    int tid = threadIdx.x;
    int wid = tid >> 5;
    int lane = tid & 31;
    int g = lane >> 2;
    int t = lane & 3;

    const uint32_t *w_g0 = (const uint32_t *)(w + (size_t)(row0 + g) * (size_t)cols);
    const uint32_t *w_g8 = (const uint32_t *)(w + (size_t)(row0 + g + 8) * (size_t)cols);
    int k_steps = cols >> 4;
    int ks_per = k_steps / SK;
    int ks0 = sk * ks_per;
    int ks1 = ks0 + ks_per;

    __shared__ float sm[WPB][16][8];
    float *out_base = out_sk + (size_t)sk * (size_t)B * (size_t)rows;

    for (int b0 = 0; b0 < B; b0 += 8) {
        int c = (B - b0 < 8) ? (B - b0) : 8;
        int bg = (g < c) ? (b0 + g) : b0;
        const uint32_t *x_g = (const uint32_t *)(x_bf16 + (size_t)bg * (size_t)x_stride);

        float d0 = 0.0f, d1 = 0.0f, d2 = 0.0f, d3 = 0.0f;
        #pragma unroll 2
        for (int ks = ks0 + wid; ks < ks1; ks += WPB) {
            int ko = (ks << 3) + t;
            uint32_t a0 = __ldg(w_g0 + ko);
            uint32_t a1 = __ldg(w_g8 + ko);
            uint32_t a2 = __ldg(w_g0 + ko + 4);
            uint32_t a3 = __ldg(w_g8 + ko + 4);
            uint32_t b_lo = __ldg(x_g + ko);
            uint32_t b_hi = __ldg(x_g + ko + 4);
            asm volatile(
                "mma.sync.aligned.m16n8k16.row.col.f32.bf16.bf16.f32 "
                "{%0, %1, %2, %3}, {%4, %5, %6, %7}, {%8, %9}, {%0, %1, %2, %3};"
                : "+f"(d0), "+f"(d1), "+f"(d2), "+f"(d3)
                : "r"(a0), "r"(a1), "r"(a2), "r"(a3), "r"(b_lo), "r"(b_hi)
            );
        }
        sm[wid][g][2 * t]         = d0;
        sm[wid][g][2 * t + 1]     = d1;
        sm[wid][g + 8][2 * t]     = d2;
        sm[wid][g + 8][2 * t + 1] = d3;
        __syncthreads();
        if (tid < 128) {
            int j = tid >> 4;
            int r = tid & 15;
            if (j < c) {
                float v = 0.0f;
                #pragma unroll
                for (int wi = 0; wi < WPB; wi++) v += sm[wi][r][j];
                out_base[(size_t)(b0 + j) * (size_t)rows + (row0 + r)] = v;
            }
        }
        if (b0 + 8 < B) __syncthreads();
    }
}

/* ---- Target Ergo Attention (Ring-Buffer Local KV + Split-KV Flash-Decode) */
/* Supports optional SK-way split-K fusion (SK=1 for prefill, SK=4 for decode wqkv -> 192 blocks!) */
__global__ void k_qk_norm_rope_kv_batch(
    float * __restrict__ qkv_batch, int SK, int B,
    const float * __restrict__ q_norm, const float * __restrict__ k_norm,
    const float2 * __restrict__ rope_cs,
    kv_t * __restrict__ k_cache, kv_t * __restrict__ v_cache,
    const int * __restrict__ d_pos0, bool is_local
) {
    int b = blockIdx.y;
    int pos = (*d_pos0) + b;
    int slot = is_local ? (pos & LOCAL_KV_MASK) : pos;
    int head = blockIdx.x;
    int pair = threadIdx.x;
    size_t sk_stride = (size_t)B * QKV_LOCAL_ROWS;
    size_t b_off = (size_t)b * QKV_LOCAL_ROWS;
    float *qkv_local = qkv_batch + b_off;

    if (head == Q_LOCAL_HEADS + 1) {
        size_t vo = (Q_LOCAL_HEADS + 1) * ER_HEAD_DIM + 2 * pair;
        float v0 = qkv_local[vo], v1 = qkv_local[vo + 1];
        for (int sk = 1; sk < SK; sk++) {
            const float *p = qkv_batch + (size_t)sk * sk_stride + b_off + vo;
            v0 += p[0]; v1 += p[1];
        }
        v_cache[(size_t)slot * ER_HEAD_DIM + 2 * pair]     = f_to_kv(v0);
        v_cache[(size_t)slot * ER_HEAD_DIM + 2 * pair + 1] = f_to_kv(v1);
        return;
    }
    bool is_q = head < Q_LOCAL_HEADS;
    size_t ho = (size_t)head * ER_HEAD_DIM + 2 * pair;
    float *hp = qkv_local + (size_t)head * ER_HEAD_DIM;
    const float *nw = is_q ? q_norm : k_norm;
    float f0 = qkv_local[ho], f1 = qkv_local[ho + 1];
    for (int sk = 1; sk < SK; sk++) {
        const float *p = qkv_batch + (size_t)sk * sk_stride + b_off + ho;
        f0 += p[0]; f1 += p[1];
    }
    double a = (double)f0, bval = (double)f1;
    double s = warp_sum_d(a * a + bval * bval);
    __shared__ double smem[2];
    if ((pair & 31) == 0) smem[pair >> 5] = s;
    __syncthreads();
    float inv = (float)rsqrt((smem[0] + smem[1]) / (double)ER_HEAD_DIM + ER_RMS_EPS);

    float n0 = (float)a * inv * nw[2 * pair];
    float n1 = (float)bval * inv * nw[2 * pair + 1];
    if (is_local) {
        float2 cs = rope_cs[(size_t)pos * 64 + pair];
        float r0 = n0 * cs.x - n1 * cs.y;
        float r1 = n0 * cs.y + n1 * cs.x;
        n0 = r0; n1 = r1;
    }
    hp[2 * pair]     = n0;
    hp[2 * pair + 1] = n1;
    if (!is_q) {
        k_cache[(size_t)slot * ER_HEAD_DIM + 2 * pair]     = f_to_kv(n0);
        k_cache[(size_t)slot * ER_HEAD_DIM + 2 * pair + 1] = f_to_kv(n1);
    }
}

/* Unified 32-warp (8 tokens x 4 Q heads = 32 queries sharing 1 KV head!)
 * Split-KV Flash-Decoding / FlashAttention kernel.
 * Works for BOTH Target (BIDIR=false, local ring or global) AND DSpark (BIDIR=true)! */
template <bool BIDIR>
__global__ void k_gqa_flash_split(
    const float * __restrict__ qkv_batch, const kv_t * __restrict__ k_cache, const kv_t * __restrict__ v_cache,
    uint16_t * __restrict__ out_bf16_batch,
    float * __restrict__ part_m, float * __restrict__ part_l, float * __restrict__ part_o,
    const int * __restrict__ d_pos0, int B, bool is_local, int n_splits
) {
    int tid = threadIdx.x;
    int wid = tid >> 5;       /* 0..31 */
    int lane = tid & 31;
    int b_rel = wid >> 2;     /* 0..7 */
    int qh = wid & 3;         /* 0..3 */
    int b = blockIdx.x * 8 + b_rel;
    int sp = blockIdx.y;
    bool valid_q = (b < B);

    int pos0 = *d_pos0;
    int b_first = blockIdx.x * 8;
    int b_last = b_first + 7;
    if (b_last >= B) b_last = B - 1;
    int pos_first = pos0 + b_first;
    int pos_last  = pos0 + b_last;

    int global_start = (is_local && pos_first + 1 > ER_LOCAL_WINDOW) ? (pos_first + 1 - ER_LOCAL_WINDOW) : 0;
    int global_end   = BIDIR ? (pos0 + DS_BLOCK) : (pos_last + 1);
    int total_span   = global_end - global_start;
    int chunk_sp     = (total_span + n_splits - 1) / n_splits;
    int t_begin      = global_start + sp * chunk_sp;
    int t_end        = t_begin + chunk_sp;
    if (t_end > global_end) t_end = global_end;

    if (t_begin >= t_end) {
        if (n_splits > 1 && valid_q && lane == 0) {
            size_t pidx = ((size_t)b * Q_LOCAL_HEADS + qh) * (size_t)n_splits + sp;
            part_m[pidx] = -1e30f;
            part_l[pidx] = 0.0f;
        }
        return;
    }

    float scale = rsqrtf((float)ER_HEAD_DIM);
    float q0 = 0.0f, q1 = 0.0f, q2 = 0.0f, q3 = 0.0f;
    int my_win_start = 0, my_win_end = 0;
    if (valid_q) {
        const float *qp = qkv_batch + (size_t)b * QKV_LOCAL_ROWS + qh * ER_HEAD_DIM;
        q0 = qp[lane]; q1 = qp[lane + 32]; q2 = qp[lane + 64]; q3 = qp[lane + 96];
        int my_pos = pos0 + b;
        my_win_start = (is_local && my_pos + 1 > ER_LOCAL_WINDOW) ? (my_pos + 1 - ER_LOCAL_WINDOW) : 0;
        my_win_end   = BIDIR ? (pos0 + DS_BLOCK) : (my_pos + 1);
    }

    float m_w = -1e30f, l_w = 0.0f;
    float o0 = 0.0f, o1 = 0.0f, o2 = 0.0f, o3 = 0.0f;
    __shared__ float sm_k[8][ER_HEAD_DIM];
    __shared__ float sm_v[8][ER_HEAD_DIM];

    for (int t_base = t_begin; t_base < t_end; t_base += 8) {
        int cnt = t_end - t_base;
        if (cnt > 8) cnt = 8;
        if (tid < 512) {
            int ki = tid >> 6;
            int d2 = (tid & 63) << 1;
            if (ki < cnt) {
                int t = t_base + ki;
                float2 kv;
                if (BIDIR && t >= pos0) {
                    const float *kp = qkv_batch + (size_t)(t - pos0) * QKV_LOCAL_ROWS + Q_LOCAL_HEADS * ER_HEAD_DIM + d2;
                    kv = make_float2(kp[0], kp[1]);
                } else {
                    int slot = is_local ? (t & LOCAL_KV_MASK) : t;
                    kv = ld_kv2(k_cache + (size_t)slot * ER_HEAD_DIM + d2);
                }
                sm_k[ki][d2] = kv.x; sm_k[ki][d2 + 1] = kv.y;
            }
        } else {
            int vi = (tid - 512) >> 6;
            int d2 = (tid & 63) << 1;
            if (vi < cnt) {
                int t = t_base + vi;
                float2 vv;
                if (BIDIR && t >= pos0) {
                    const float *vp = qkv_batch + (size_t)(t - pos0) * QKV_LOCAL_ROWS + (Q_LOCAL_HEADS + 1) * ER_HEAD_DIM + d2;
                    vv = make_float2(vp[0], vp[1]);
                } else {
                    int slot = is_local ? (t & LOCAL_KV_MASK) : t;
                    vv = ld_kv2(v_cache + (size_t)slot * ER_HEAD_DIM + d2);
                }
                sm_v[vi][d2] = vv.x; sm_v[vi][d2 + 1] = vv.y;
            }
        }
        __syncthreads();

        if (valid_q) {
            #pragma unroll
            for (int j = 0; j < 8; j++) {
                if (j >= cnt) break;
                int t = t_base + j;
                if (t < my_win_start || t >= my_win_end) continue;
                float dot = q0 * sm_k[j][lane] + q1 * sm_k[j][lane + 32]
                          + q2 * sm_k[j][lane + 64] + q3 * sm_k[j][lane + 96];
                dot = warp_sum_f(dot);
                float sc = __shfl_sync(0xffffffffU, dot, 0) * scale;
                float m_new = fmaxf(m_w, sc);
                float alpha = (l_w > 0.0f) ? expf(m_w - m_new) : 0.0f;
                float beta  = expf(sc - m_new);
                o0 = fmaf(beta, sm_v[j][lane],      o0 * alpha);
                o1 = fmaf(beta, sm_v[j][lane + 32], o1 * alpha);
                o2 = fmaf(beta, sm_v[j][lane + 64], o2 * alpha);
                o3 = fmaf(beta, sm_v[j][lane + 96], o3 * alpha);
                l_w = l_w * alpha + beta;
                m_w = m_new;
            }
        }
        __syncthreads();
    }

    if (!valid_q) return;
    if (n_splits == 1) {
        float inv_l = (l_w > 0.0f) ? (1.0f / l_w) : 0.0f;
        uint16_t *op = out_bf16_batch + (size_t)b * Q_LOCAL_DIM + qh * ER_HEAD_DIM;
        op[lane]      = __bfloat16_as_ushort(__float2bfloat16(o0 * inv_l));
        op[lane + 32] = __bfloat16_as_ushort(__float2bfloat16(o1 * inv_l));
        op[lane + 64] = __bfloat16_as_ushort(__float2bfloat16(o2 * inv_l));
        op[lane + 96] = __bfloat16_as_ushort(__float2bfloat16(o3 * inv_l));
    } else {
        size_t pidx = ((size_t)b * Q_LOCAL_HEADS + qh) * (size_t)n_splits + sp;
        if (lane == 0) { part_m[pidx] = m_w; part_l[pidx] = l_w; }
        float *po = part_o + pidx * ER_HEAD_DIM;
        po[lane] = o0; po[lane + 32] = o1; po[lane + 64] = o2; po[lane + 96] = o3;
    }
}

/* Fast 32-block zero-merge local sliding-window GQA decode (span <= 512, ring-buffered BF16/FP32 KV!) */
__global__ void k_gqa_decode_local(
    const float * __restrict__ qkv_batch, const kv_t * __restrict__ k_cache, const kv_t * __restrict__ v_cache,
    uint16_t * __restrict__ out_bf16_batch, const int * __restrict__ d_pos0
) {
    int b = blockIdx.y;
    int pos = (*d_pos0) + b;
    int qh = blockIdx.x;
    int tid = threadIdx.x;
    int wid = tid >> 5;
    int lane = tid & 31;
    int start = (pos + 1 > ER_LOCAL_WINDOW) ? (pos + 1 - ER_LOCAL_WINDOW) : 0;
    int span = pos + 1 - start;
    float scale = rsqrtf((float)ER_HEAD_DIM);

    const float *qp = qkv_batch + (size_t)b * QKV_LOCAL_ROWS + qh * ER_HEAD_DIM;
    int l2 = lane * 2;
    float q0 = qp[l2], q1 = qp[l2 + 1], q2 = qp[l2 + 64], q3 = qp[l2 + 65];

    float m_w = -1e30f, l_w = 0.0f;
    float o0 = 0.0f, o1 = 0.0f, o2 = 0.0f, o3 = 0.0f;
    for (int t = wid; t < span; t += 4) {
        int slot = (start + t) & LOCAL_KV_MASK;
        const kv_t *kp = k_cache + (size_t)slot * ER_HEAD_DIM;
        float2 k01 = ld_kv2(kp + l2);
        float2 k23 = ld_kv2(kp + l2 + 64);
        float dot = q0 * k01.x + q1 * k01.y + q2 * k23.x + q3 * k23.y;
        dot = warp_sum_f(dot);
        float sc = __shfl_sync(0xffffffffU, dot, 0) * scale;
        float m_new = fmaxf(m_w, sc);
        float alpha = (l_w > 0.0f) ? expf(m_w - m_new) : 0.0f;
        float beta = expf(sc - m_new);
        const kv_t *vp = v_cache + (size_t)slot * ER_HEAD_DIM;
        float2 v01 = ld_kv2(vp + l2);
        float2 v23 = ld_kv2(vp + l2 + 64);
        o0 = fmaf(beta, v01.x, o0 * alpha);
        o1 = fmaf(beta, v01.y, o1 * alpha);
        o2 = fmaf(beta, v23.x, o2 * alpha);
        o3 = fmaf(beta, v23.y, o3 * alpha);
        l_w = l_w * alpha + beta;
        m_w = m_new;
    }

    __shared__ float sm_m[4], sm_l[4], sm_o[4][ER_HEAD_DIM];
    if (lane == 0) { sm_m[wid] = m_w; sm_l[wid] = l_w; }
    sm_o[wid][l2] = o0; sm_o[wid][l2 + 1] = o1; sm_o[wid][l2 + 64] = o2; sm_o[wid][l2 + 65] = o3;
    __syncthreads();

    float mg = fmaxf(fmaxf(sm_m[0], sm_m[1]), fmaxf(sm_m[2], sm_m[3]));
    float w0 = (sm_l[0] > 0.0f) ? expf(sm_m[0] - mg) : 0.0f;
    float w1 = (sm_l[1] > 0.0f) ? expf(sm_m[1] - mg) : 0.0f;
    float w2 = (sm_l[2] > 0.0f) ? expf(sm_m[2] - mg) : 0.0f;
    float w3 = (sm_l[3] > 0.0f) ? expf(sm_m[3] - mg) : 0.0f;
    float inv_l = 1.0f / (w0 * sm_l[0] + w1 * sm_l[1] + w2 * sm_l[2] + w3 * sm_l[3]);
    float val = (w0 * sm_o[0][tid] + w1 * sm_o[1][tid] + w2 * sm_o[2][tid] + w3 * sm_o[3][tid]) * inv_l;
    out_bf16_batch[(size_t)b * Q_LOCAL_DIM + qh * ER_HEAD_DIM + tid] = __bfloat16_as_ushort(__float2bfloat16(val));
}

__global__ void k_gqa_flash_merge(
    const float * __restrict__ part_m, const float * __restrict__ part_l, const float * __restrict__ part_o,
    uint16_t * __restrict__ out_bf16_batch, int n_splits
) {
    int qh = blockIdx.x;
    int b  = blockIdx.y;
    int d  = threadIdx.x; /* 0..127 */
    size_t base = ((size_t)b * Q_LOCAL_HEADS + qh) * (size_t)n_splits;

    __shared__ float sm_m[32], sm_l[32];
    if (d < n_splits) {
        sm_m[d] = part_m[base + d];
        sm_l[d] = part_l[base + d];
    }
    __syncthreads();

    float mg = -1e30f;
    for (int s = 0; s < n_splits; s++) if (sm_l[s] > 0.0f) mg = fmaxf(mg, sm_m[s]);

    float acc = 0.0f, den = 0.0f;
    for (int s = 0; s < n_splits; s++) {
        float ls = sm_l[s];
        if (ls > 0.0f) {
            float w = expf(sm_m[s] - mg);
            den += w * ls;
            acc = fmaf(w, part_o[(base + s) * ER_HEAD_DIM + d], acc);
        }
    }
    float val = (den > 0.0f) ? (acc / den) : 0.0f;
    out_bf16_batch[(size_t)b * Q_LOCAL_DIM + qh * ER_HEAD_DIM + d] = __bfloat16_as_ushort(__float2bfloat16(val));
}

/* ---- Single-Kernel Fused Incast-Free 128-bit P2P Collectives ------------- */
/* <<<B, 1024>>>: Each thread owns 8 contiguous hidden dims (1 uint4 BF16 = 128 bits!).
 * Latin-square peer rotation (my_rank + step) & 15 + 4-peer pipelined loads (<= 48 regs, 0 spill!),
 * ZERO intermediate d_ar_sum write/read, ZERO 2nd kernel launch! */
__global__ void __launch_bounds__(1024, 1) k_ar16_post_res_norm_batch(
    int my_rank, PeerTable peers, int pslot,
    const float * __restrict__ post_norm_w, const float2 * __restrict__ resid_bg_rg,
    float * __restrict__ x_batch, uint16_t * __restrict__ x_bf16_batch,
    const float * __restrict__ next_norm_w,
    uint16_t * __restrict__ next_normed_bf16
) {
    __shared__ double smem[32];
    int b = blockIdx.x;
    int tid = threadIdx.x; /* 0..1023 -> 8 contiguous elems at tid*8 */
    size_t elem_off = (size_t)b * ER_HIDDEN + (size_t)tid * 8;
    float4 s0 = make_float4(0.0f, 0.0f, 0.0f, 0.0f);
    float4 s1 = make_float4(0.0f, 0.0f, 0.0f, 0.0f);
#if ER_P2P_BF16
    #pragma unroll
    for (int step = 0; step < NRANKS; step += 4) {
        uint4 v0 = *reinterpret_cast<const uint4 *>(peers.proj[pslot][(my_rank + step + 0) & 15] + elem_off);
        uint4 v1 = *reinterpret_cast<const uint4 *>(peers.proj[pslot][(my_rank + step + 1) & 15] + elem_off);
        uint4 v2 = *reinterpret_cast<const uint4 *>(peers.proj[pslot][(my_rank + step + 2) & 15] + elem_off);
        uint4 v3 = *reinterpret_cast<const uint4 *>(peers.proj[pslot][(my_rank + step + 3) & 15] + elem_off);
        float4 a0 = bf16x4_to_f4(make_uint2(v0.x, v0.y)), b0 = bf16x4_to_f4(make_uint2(v0.z, v0.w));
        float4 a1 = bf16x4_to_f4(make_uint2(v1.x, v1.y)), b1 = bf16x4_to_f4(make_uint2(v1.z, v1.w));
        float4 a2 = bf16x4_to_f4(make_uint2(v2.x, v2.y)), b2 = bf16x4_to_f4(make_uint2(v2.z, v2.w));
        float4 a3 = bf16x4_to_f4(make_uint2(v3.x, v3.y)), b3 = bf16x4_to_f4(make_uint2(v3.z, v3.w));
        s0.x += (a0.x + a1.x) + (a2.x + a3.x);
        s0.y += (a0.y + a1.y) + (a2.y + a3.y);
        s0.z += (a0.z + a1.z) + (a2.z + a3.z);
        s0.w += (a0.w + a1.w) + (a2.w + a3.w);
        s1.x += (b0.x + b1.x) + (b2.x + b3.x);
        s1.y += (b0.y + b1.y) + (b2.y + b3.y);
        s1.z += (b0.z + b1.z) + (b2.z + b3.z);
        s1.w += (b0.w + b1.w) + (b2.w + b3.w);
    }
#else
    size_t idx4 = elem_off >> 2;
    #pragma unroll
    for (int step = 0; step < NRANKS; step++) {
        int r = (my_rank + step) & 15;
        float4 a0 = ld_p2p4(peers.proj[pslot][r], idx4);
        float4 a1 = ld_p2p4(peers.proj[pslot][r], idx4 + 1);
        s0.x += a0.x; s0.y += a0.y; s0.z += a0.z; s0.w += a0.w;
        s1.x += a1.x; s1.y += a1.y; s1.z += a1.z; s1.w += a1.w;
    }
#endif
    double sq = (double)s0.x*s0.x + (double)s0.y*s0.y + (double)s0.z*s0.z + (double)s0.w*s0.w
              + (double)s1.x*s1.x + (double)s1.y*s1.y + (double)s1.z*s1.z + (double)s1.w*s1.w;
    float inv_p = (float)rsqrt(block_sum_d_1024(sq, smem) / (double)ER_HIDDEN + ER_RMS_EPS);

    int t4 = tid * 2;
    const float4 *pw4 = (const float4 *)post_norm_w;
    float4 *x4 = (float4 *)(x_batch + elem_off);
    float4 pw0 = pw4[t4], pw1 = pw4[t4 + 1];
    float4 xv0 = x4[0],   xv1 = x4[1];
    int b0 = tid * 8;
    float2 g00 = resid_bg_rg[b0+0], g01 = resid_bg_rg[b0+1], g02 = resid_bg_rg[b0+2], g03 = resid_bg_rg[b0+3];
    float2 g10 = resid_bg_rg[b0+4], g11 = resid_bg_rg[b0+5], g12 = resid_bg_rg[b0+6], g13 = resid_bg_rg[b0+7];

    xv0.x = fmaf(g00.x, s0.x * inv_p * pw0.x, g00.y * xv0.x);
    xv0.y = fmaf(g01.x, s0.y * inv_p * pw0.y, g01.y * xv0.y);
    xv0.z = fmaf(g02.x, s0.z * inv_p * pw0.z, g02.y * xv0.z);
    xv0.w = fmaf(g03.x, s0.w * inv_p * pw0.w, g03.y * xv0.w);
    xv1.x = fmaf(g10.x, s1.x * inv_p * pw1.x, g10.y * xv1.x);
    xv1.y = fmaf(g11.x, s1.y * inv_p * pw1.y, g11.y * xv1.y);
    xv1.z = fmaf(g12.x, s1.z * inv_p * pw1.z, g12.y * xv1.z);
    xv1.w = fmaf(g13.x, s1.w * inv_p * pw1.w, g13.y * xv1.w);
    x4[0] = xv0;
    x4[1] = xv1;
    if (x_bf16_batch != NULL) {
        uint2 *xb = (uint2 *)(x_bf16_batch + elem_off);
        xb[0] = f4_to_bf16x4(xv0);
        xb[1] = f4_to_bf16x4(xv1);
    }

    if (next_norm_w != NULL) {
        double nsq = (double)xv0.x*xv0.x + (double)xv0.y*xv0.y + (double)xv0.z*xv0.z + (double)xv0.w*xv0.w
                   + (double)xv1.x*xv1.x + (double)xv1.y*xv1.y + (double)xv1.z*xv1.z + (double)xv1.w*xv1.w;
        float inv_n = (float)rsqrt(block_sum_d_1024(nsq, smem) / (double)ER_HIDDEN + ER_RMS_EPS);
        const float4 *nw4 = (const float4 *)next_norm_w;
        float4 nw0 = nw4[t4], nw1 = nw4[t4 + 1];
        float4 o0 = make_float4(xv0.x * inv_n * nw0.x, xv0.y * inv_n * nw0.y, xv0.z * inv_n * nw0.z, xv0.w * inv_n * nw0.w);
        float4 o1 = make_float4(xv1.x * inv_n * nw1.x, xv1.y * inv_n * nw1.y, xv1.z * inv_n * nw1.z, xv1.w * inv_n * nw1.w);
        uint2 *ob = (uint2 *)(next_normed_bf16 + elem_off);
        ob[0] = f4_to_bf16x4(o0);
        ob[1] = f4_to_bf16x4(o1);
    }
}

/* <<<B, 1024>>>: Single-kernel MoE combine + post_ffn_norm + ErgoResidualGate + next_norm!
 * 1-round parallel sq9 across 144 threads + Latin-square rotated peer owner + 128-bit uint4 8-expert pipelining! */
__global__ void __launch_bounds__(1024, 1) k_moe_post_res_norm_fused(
    int my_rank, PeerTable peers, const float * __restrict__ weights_batch,
    const float * __restrict__ post_norm_w, const float2 * __restrict__ resid_bg_rg,
    float * __restrict__ x_batch, uint16_t * __restrict__ x_bf16_batch,
    const float * __restrict__ next_norm_w,
    uint16_t * __restrict__ next_normed_bf16
) {
    __shared__ float s_inv[9];
    __shared__ float s_winv[ER_TOP_K];
    __shared__ double smem[32];
    int b = blockIdx.x;
    int tid = threadIdx.x; /* 0..1023 */

    /* Phase 1: 1-round parallel sq9 reduction across threads 0..143 */
    if (tid < 160) {
        int slot = tid >> 4;
        int peer = (my_rank + (tid & 15)) & 15;
        double v = (slot < 9) ? peers.sq9[peer][b * 9 + slot] : 0.0;
        for (int off = 8; off > 0; off >>= 1) v += __shfl_down_sync(0xffffffffU, v, off, 16);
        if (slot < 9 && (tid & 15) == 0) {
            float inv = (float)rsqrt(v / (double)ER_HIDDEN + ER_RMS_EPS);
            s_inv[slot] = inv;
            if (slot < ER_TOP_K) s_winv[slot] = weights_batch[b * ER_TOP_K + slot] * inv;
        }
    }
    __syncthreads();

    /* Each group of 64 threads owns one peer GPU (512 dims = 64 x 8 elems), Latin-square rotated! */
    int owner = (my_rank + (tid >> 6)) & 15;
    int loc = tid & 63; /* 0..63 */
    size_t loc_off = (size_t)loc * 8;
    size_t h_off = (size_t)owner * MOE_DN_LOCAL + loc_off;
    size_t elem_off = (size_t)b * ER_HIDDEN + h_off;
    float sh_inv = s_inv[8];
    float4 c0, c1;

#if ER_P2P_BF16
    {
        uint4 shv = *reinterpret_cast<const uint4 *>(peers.sh_loc[owner] + (size_t)b * MOE_DN_LOCAL + loc_off);
        float4 sh0 = bf16x4_to_f4(make_uint2(shv.x, shv.y));
        float4 sh1 = bf16x4_to_f4(make_uint2(shv.z, shv.w));
        c0 = make_float4(sh0.x * sh_inv, sh0.y * sh_inv, sh0.z * sh_inv, sh0.w * sh_inv);
        c1 = make_float4(sh1.x * sh_inv, sh1.y * sh_inv, sh1.z * sh_inv, sh1.w * sh_inv);
    }
    const uint16_t *ex_base = peers.ex_loc[owner] + (size_t)b * ER_TOP_K * MOE_DN_LOCAL + loc_off;
    uint4 v0 = *reinterpret_cast<const uint4 *>(ex_base + 0 * MOE_DN_LOCAL);
    uint4 v1 = *reinterpret_cast<const uint4 *>(ex_base + 1 * MOE_DN_LOCAL);
    uint4 v2 = *reinterpret_cast<const uint4 *>(ex_base + 2 * MOE_DN_LOCAL);
    uint4 v3 = *reinterpret_cast<const uint4 *>(ex_base + 3 * MOE_DN_LOCAL);
    uint4 v4 = *reinterpret_cast<const uint4 *>(ex_base + 4 * MOE_DN_LOCAL);
    uint4 v5 = *reinterpret_cast<const uint4 *>(ex_base + 5 * MOE_DN_LOCAL);
    uint4 v6 = *reinterpret_cast<const uint4 *>(ex_base + 6 * MOE_DN_LOCAL);
    uint4 v7 = *reinterpret_cast<const uint4 *>(ex_base + 7 * MOE_DN_LOCAL);
    float w0 = s_winv[0], w1 = s_winv[1], w2 = s_winv[2], w3 = s_winv[3];
    float w4 = s_winv[4], w5 = s_winv[5], w6 = s_winv[6], w7 = s_winv[7];
    #define ACC_EX2(vv, wk) do { \
        float4 _a = bf16x4_to_f4(make_uint2((vv).x, (vv).y)); \
        float4 _b = bf16x4_to_f4(make_uint2((vv).z, (vv).w)); \
        c0.x = fmaf((wk), _a.x, c0.x); c0.y = fmaf((wk), _a.y, c0.y); c0.z = fmaf((wk), _a.z, c0.z); c0.w = fmaf((wk), _a.w, c0.w); \
        c1.x = fmaf((wk), _b.x, c1.x); c1.y = fmaf((wk), _b.y, c1.y); c1.z = fmaf((wk), _b.z, c1.z); c1.w = fmaf((wk), _b.w, c1.w); \
    } while (0)
    ACC_EX2(v0, w0); ACC_EX2(v1, w1); ACC_EX2(v2, w2); ACC_EX2(v3, w3);
    ACC_EX2(v4, w4); ACC_EX2(v5, w5); ACC_EX2(v6, w6); ACC_EX2(v7, w7);
    #undef ACC_EX2
#else
    {
        float4 sh0 = ld_p2p4(peers.sh_loc[owner], (size_t)b * (MOE_DN_LOCAL >> 2) + loc * 2);
        float4 sh1 = ld_p2p4(peers.sh_loc[owner], (size_t)b * (MOE_DN_LOCAL >> 2) + loc * 2 + 1);
        c0 = make_float4(sh0.x * sh_inv, sh0.y * sh_inv, sh0.z * sh_inv, sh0.w * sh_inv);
        c1 = make_float4(sh1.x * sh_inv, sh1.y * sh_inv, sh1.z * sh_inv, sh1.w * sh_inv);
    }
    size_t ex_b4 = (size_t)b * ER_TOP_K * (MOE_DN_LOCAL >> 2);
    const p2p_t *ex_p = peers.ex_loc[owner];
    #pragma unroll
    for (int k = 0; k < ER_TOP_K; k++) {
        float wk = s_winv[k];
        float4 a = ld_p2p4(ex_p, ex_b4 + k * 128 + loc * 2);
        float4 e = ld_p2p4(ex_p, ex_b4 + k * 128 + loc * 2 + 1);
        c0.x = fmaf(wk, a.x, c0.x); c0.y = fmaf(wk, a.y, c0.y); c0.z = fmaf(wk, a.z, c0.z); c0.w = fmaf(wk, a.w, c0.w);
        c1.x = fmaf(wk, e.x, c1.x); c1.y = fmaf(wk, e.y, c1.y); c1.z = fmaf(wk, e.z, c1.z); c1.w = fmaf(wk, e.w, c1.w);
    }
#endif

    double sq = (double)c0.x*c0.x + (double)c0.y*c0.y + (double)c0.z*c0.z + (double)c0.w*c0.w
              + (double)c1.x*c1.x + (double)c1.y*c1.y + (double)c1.z*c1.z + (double)c1.w*c1.w;
    float inv_p = (float)rsqrt(block_sum_d_1024(sq, smem) / (double)ER_HIDDEN + ER_RMS_EPS);

    size_t h4 = h_off >> 2;
    const float4 *pw4 = (const float4 *)post_norm_w;
    float4 *x4 = (float4 *)(x_batch + elem_off);
    float4 pw0 = pw4[h4], pw1 = pw4[h4 + 1];
    float4 xv0 = x4[0],   xv1 = x4[1];
    float2 g00 = resid_bg_rg[h_off+0], g01 = resid_bg_rg[h_off+1], g02 = resid_bg_rg[h_off+2], g03 = resid_bg_rg[h_off+3];
    float2 g10 = resid_bg_rg[h_off+4], g11 = resid_bg_rg[h_off+5], g12 = resid_bg_rg[h_off+6], g13 = resid_bg_rg[h_off+7];

    xv0.x = fmaf(g00.x, c0.x * inv_p * pw0.x, g00.y * xv0.x);
    xv0.y = fmaf(g01.x, c0.y * inv_p * pw0.y, g01.y * xv0.y);
    xv0.z = fmaf(g02.x, c0.z * inv_p * pw0.z, g02.y * xv0.z);
    xv0.w = fmaf(g03.x, c0.w * inv_p * pw0.w, g03.y * xv0.w);
    xv1.x = fmaf(g10.x, c1.x * inv_p * pw1.x, g10.y * xv1.x);
    xv1.y = fmaf(g11.x, c1.y * inv_p * pw1.y, g11.y * xv1.y);
    xv1.z = fmaf(g12.x, c1.z * inv_p * pw1.z, g12.y * xv1.z);
    xv1.w = fmaf(g13.x, c1.w * inv_p * pw1.w, g13.y * xv1.w);
    x4[0] = xv0;
    x4[1] = xv1;
    if (x_bf16_batch != NULL) {
        uint2 *xb = (uint2 *)(x_bf16_batch + elem_off);
        xb[0] = f4_to_bf16x4(xv0);
        xb[1] = f4_to_bf16x4(xv1);
    }

    if (next_norm_w != NULL) {
        double nsq = (double)xv0.x*xv0.x + (double)xv0.y*xv0.y + (double)xv0.z*xv0.z + (double)xv0.w*xv0.w
                   + (double)xv1.x*xv1.x + (double)xv1.y*xv1.y + (double)xv1.z*xv1.z + (double)xv1.w*xv1.w;
        float inv_n = (float)rsqrt(block_sum_d_1024(nsq, smem) / (double)ER_HIDDEN + ER_RMS_EPS);
        const float4 *nw4 = (const float4 *)next_norm_w;
        float4 nw0 = nw4[h4], nw1 = nw4[h4 + 1];
        float4 o0 = make_float4(xv0.x * inv_n * nw0.x, xv0.y * inv_n * nw0.y, xv0.z * inv_n * nw0.z, xv0.w * inv_n * nw0.w);
        float4 o1 = make_float4(xv1.x * inv_n * nw1.x, xv1.y * inv_n * nw1.y, xv1.z * inv_n * nw1.z, xv1.w * inv_n * nw1.w);
        uint2 *ob = (uint2 *)(next_normed_bf16 + elem_off);
        ob[0] = f4_to_bf16x4(o0);
        ob[1] = f4_to_bf16x4(o1);
    }
}

/* <<<DS_BLOCK, 1024>>>: Single-kernel fused Qwen3 AR16 + Add + RMSNorm (4-way pipelined BF16 uint4!) */
__global__ void __launch_bounds__(1024, 1) k_ar16_qwen_fused(
    int my_rank, PeerTable peers, int pslot, float * __restrict__ x_batch,
    const float * __restrict__ next_norm_w, uint16_t * __restrict__ next_normed_bf16
) {
    __shared__ double smem[32];
    int b = blockIdx.x;
    int tid = threadIdx.x;
    size_t elem_off = (size_t)b * ER_HIDDEN + (size_t)tid * 8;
    float4 s0 = make_float4(0.0f, 0.0f, 0.0f, 0.0f);
    float4 s1 = make_float4(0.0f, 0.0f, 0.0f, 0.0f);
#if ER_P2P_BF16
    #pragma unroll
    for (int step = 0; step < NRANKS; step += 4) {
        uint4 v0 = *reinterpret_cast<const uint4 *>(peers.proj[pslot][(my_rank + step + 0) & 15] + elem_off);
        uint4 v1 = *reinterpret_cast<const uint4 *>(peers.proj[pslot][(my_rank + step + 1) & 15] + elem_off);
        uint4 v2 = *reinterpret_cast<const uint4 *>(peers.proj[pslot][(my_rank + step + 2) & 15] + elem_off);
        uint4 v3 = *reinterpret_cast<const uint4 *>(peers.proj[pslot][(my_rank + step + 3) & 15] + elem_off);
        float4 a0 = bf16x4_to_f4(make_uint2(v0.x, v0.y)), b0 = bf16x4_to_f4(make_uint2(v0.z, v0.w));
        float4 a1 = bf16x4_to_f4(make_uint2(v1.x, v1.y)), b1 = bf16x4_to_f4(make_uint2(v1.z, v1.w));
        float4 a2 = bf16x4_to_f4(make_uint2(v2.x, v2.y)), b2 = bf16x4_to_f4(make_uint2(v2.z, v2.w));
        float4 a3 = bf16x4_to_f4(make_uint2(v3.x, v3.y)), b3 = bf16x4_to_f4(make_uint2(v3.z, v3.w));
        s0.x += (a0.x + a1.x) + (a2.x + a3.x);
        s0.y += (a0.y + a1.y) + (a2.y + a3.y);
        s0.z += (a0.z + a1.z) + (a2.z + a3.z);
        s0.w += (a0.w + a1.w) + (a2.w + a3.w);
        s1.x += (b0.x + b1.x) + (b2.x + b3.x);
        s1.y += (b0.y + b1.y) + (b2.y + b3.y);
        s1.z += (b0.z + b1.z) + (b2.z + b3.z);
        s1.w += (b0.w + b1.w) + (b2.w + b3.w);
    }
#else
    size_t idx4 = elem_off >> 2;
    #pragma unroll
    for (int step = 0; step < NRANKS; step++) {
        int r = (my_rank + step) & 15;
        float4 a0 = ld_p2p4(peers.proj[pslot][r], idx4);
        float4 a1 = ld_p2p4(peers.proj[pslot][r], idx4 + 1);
        s0.x += a0.x; s0.y += a0.y; s0.z += a0.z; s0.w += a0.w;
        s1.x += a1.x; s1.y += a1.y; s1.z += a1.z; s1.w += a1.w;
    }
#endif
    float4 *x4 = (float4 *)(x_batch + elem_off);
    float4 xv0 = x4[0], xv1 = x4[1];
    xv0.x += s0.x; xv0.y += s0.y; xv0.z += s0.z; xv0.w += s0.w;
    xv1.x += s1.x; xv1.y += s1.y; xv1.z += s1.z; xv1.w += s1.w;
    x4[0] = xv0;
    x4[1] = xv1;
    if (next_norm_w != NULL) {
        double nsq = (double)xv0.x*xv0.x + (double)xv0.y*xv0.y + (double)xv0.z*xv0.z + (double)xv0.w*xv0.w
                   + (double)xv1.x*xv1.x + (double)xv1.y*xv1.y + (double)xv1.z*xv1.z + (double)xv1.w*xv1.w;
        float inv_n = (float)rsqrt(block_sum_d_1024(nsq, smem) / (double)ER_HIDDEN + ER_RMS_EPS);
        const float4 *nw4 = (const float4 *)next_norm_w;
        int t4 = tid * 2;
        float4 nw0 = nw4[t4], nw1 = nw4[t4 + 1];
        uint2 *ob = (uint2 *)(next_normed_bf16 + elem_off);
        ob[0] = f4_to_bf16x4(make_float4(xv0.x * inv_n * nw0.x, xv0.y * inv_n * nw0.y, xv0.z * inv_n * nw0.z, xv0.w * inv_n * nw0.w));
        ob[1] = f4_to_bf16x4(make_float4(xv1.x * inv_n * nw1.x, xv1.y * inv_n * nw1.y, xv1.z * inv_n * nw1.z, xv1.w * inv_n * nw1.w));
    }
}

/* ---- Multi-SM Incast-Free P2P AllReduce (kept for reference) ---- */
/* <<<dim3(B, 16), 64>>>: 16 SMs/token (128 SMs @ B=8), Latin-square peer rotation (my_rank+r)&15
 * eliminates 16-to-1 NVSwitch incast, 128-bit uint4 BF16 loads (8 elems/thread), 4-way pipelined! */
__global__ void k_ar16_p2p_sum_part(
    int my_rank, PeerTable peers, int pslot, float * __restrict__ ar_sum, double * __restrict__ ar_sq16
) {
    __shared__ double smem[2];
    int b = blockIdx.x;
    int s = blockIdx.y; /* 0..15 -> 512 hidden dims = 64 x 8 elems */
    int tid = threadIdx.x; /* 0..63 */
    int wid = tid >> 5;
    int lane = tid & 31;
    size_t elem_off = (size_t)b * ER_HIDDEN + (size_t)s * 512 + (size_t)tid * 8;
    float4 acc0 = make_float4(0.0f, 0.0f, 0.0f, 0.0f);
    float4 acc1 = make_float4(0.0f, 0.0f, 0.0f, 0.0f);

#if ER_P2P_BF16
    /* Software-pipelined 8-peer unroll (only 2 NVSwitch latency rounds!) with 128-bit uint4 loads */
    #pragma unroll
    for (int step = 0; step < NRANKS; step += 8) {
        uint4 v0 = *reinterpret_cast<const uint4 *>(peers.proj[pslot][(my_rank + step + 0) & 15] + elem_off);
        uint4 v1 = *reinterpret_cast<const uint4 *>(peers.proj[pslot][(my_rank + step + 1) & 15] + elem_off);
        uint4 v2 = *reinterpret_cast<const uint4 *>(peers.proj[pslot][(my_rank + step + 2) & 15] + elem_off);
        uint4 v3 = *reinterpret_cast<const uint4 *>(peers.proj[pslot][(my_rank + step + 3) & 15] + elem_off);
        uint4 v4 = *reinterpret_cast<const uint4 *>(peers.proj[pslot][(my_rank + step + 4) & 15] + elem_off);
        uint4 v5 = *reinterpret_cast<const uint4 *>(peers.proj[pslot][(my_rank + step + 5) & 15] + elem_off);
        uint4 v6 = *reinterpret_cast<const uint4 *>(peers.proj[pslot][(my_rank + step + 6) & 15] + elem_off);
        uint4 v7 = *reinterpret_cast<const uint4 *>(peers.proj[pslot][(my_rank + step + 7) & 15] + elem_off);
        float4 a0 = bf16x4_to_f4(make_uint2(v0.x, v0.y)), b0 = bf16x4_to_f4(make_uint2(v0.z, v0.w));
        float4 a1 = bf16x4_to_f4(make_uint2(v1.x, v1.y)), b1 = bf16x4_to_f4(make_uint2(v1.z, v1.w));
        float4 a2 = bf16x4_to_f4(make_uint2(v2.x, v2.y)), b2 = bf16x4_to_f4(make_uint2(v2.z, v2.w));
        float4 a3 = bf16x4_to_f4(make_uint2(v3.x, v3.y)), b3 = bf16x4_to_f4(make_uint2(v3.z, v3.w));
        float4 a4 = bf16x4_to_f4(make_uint2(v4.x, v4.y)), b4 = bf16x4_to_f4(make_uint2(v4.z, v4.w));
        float4 a5 = bf16x4_to_f4(make_uint2(v5.x, v5.y)), b5 = bf16x4_to_f4(make_uint2(v5.z, v5.w));
        float4 a6 = bf16x4_to_f4(make_uint2(v6.x, v6.y)), b6 = bf16x4_to_f4(make_uint2(v6.z, v6.w));
        float4 a7 = bf16x4_to_f4(make_uint2(v7.x, v7.y)), b7 = bf16x4_to_f4(make_uint2(v7.z, v7.w));
        acc0.x += (a0.x + a1.x + a2.x + a3.x) + (a4.x + a5.x + a6.x + a7.x);
        acc0.y += (a0.y + a1.y + a2.y + a3.y) + (a4.y + a5.y + a6.y + a7.y);
        acc0.z += (a0.z + a1.z + a2.z + a3.z) + (a4.z + a5.z + a6.z + a7.z);
        acc0.w += (a0.w + a1.w + a2.w + a3.w) + (a4.w + a5.w + a6.w + a7.w);
        acc1.x += (b0.x + b1.x + b2.x + b3.x) + (b4.x + b5.x + b6.x + b7.x);
        acc1.y += (b0.y + b1.y + b2.y + b3.y) + (b4.y + b5.y + b6.y + b7.y);
        acc1.z += (b0.z + b1.z + b2.z + b3.z) + (b4.z + b5.z + b6.z + b7.z);
        acc1.w += (b0.w + b1.w + b2.w + b3.w) + (b4.w + b5.w + b6.w + b7.w);
    }
#else
    size_t idx4 = elem_off >> 2;
    #pragma unroll
    for (int step = 0; step < NRANKS; step++) {
        int r = (my_rank + step) & 15;
        float4 a0 = ld_p2p4(peers.proj[pslot][r], idx4);
        float4 a1 = ld_p2p4(peers.proj[pslot][r], idx4 + 1);
        acc0.x += a0.x; acc0.y += a0.y; acc0.z += a0.z; acc0.w += a0.w;
        acc1.x += a1.x; acc1.y += a1.y; acc1.z += a1.z; acc1.w += a1.w;
    }
#endif
    float4 *dst4 = (float4 *)(ar_sum + elem_off);
    dst4[0] = acc0;
    dst4[1] = acc1;
    if (ar_sq16 != NULL) {
        double sq = (double)acc0.x*acc0.x + (double)acc0.y*acc0.y + (double)acc0.z*acc0.z + (double)acc0.w*acc0.w
                  + (double)acc1.x*acc1.x + (double)acc1.y*acc1.y + (double)acc1.z*acc1.z + (double)acc1.w*acc1.w;
        sq = warp_sum_d(sq);
        if (lane == 0) smem[wid] = sq;
        __syncthreads();
        if (tid == 0) ar_sq16[b * 16 + s] = smem[0] + smem[1];
    }
}

/* <<<dim3(B, 16), 160>>>: 16 SMs/token (128 SMs @ B=8), ONE-ROUND PARALLEL sq9 reduction
 * across 144 threads (instead of 16 serialized round-trips!), Latin-square rotated owner, 128-bit uint4! */
__global__ void k_moe_p2p_combine_part(
    int my_rank, PeerTable peers, const float * __restrict__ weights_batch,
    float * __restrict__ ar_sum, double * __restrict__ ar_sq16
) {
    __shared__ float s_inv[9];
    __shared__ float s_winv[ER_TOP_K];
    __shared__ double smem[2];
    int b = blockIdx.x;
    int owner = (my_rank + blockIdx.y) & 15;
    int tid = threadIdx.x; /* 0..159 (5 warps) */

    /* Phase 1: ALL 9 slots x 16 peers = 144 sq9 loads in ONE parallel NVLink round-trip! */
    {
        int slot = tid >> 4;
        int peer = (my_rank + (tid & 15)) & 15;
        double v = (slot < 9) ? peers.sq9[peer][b * 9 + slot] : 0.0;
        for (int off = 8; off > 0; off >>= 1) v += __shfl_down_sync(0xffffffffU, v, off, 16);
        if (slot < 9 && (tid & 15) == 0) {
            float inv = (float)rsqrt(v / (double)ER_HIDDEN + ER_RMS_EPS);
            s_inv[slot] = inv;
            if (slot < ER_TOP_K) s_winv[slot] = weights_batch[b * ER_TOP_K + slot] * inv;
        }
    }
    __syncthreads();

    if (tid < 64) {
        int wid = tid >> 5;
        int lane = tid & 31;
        float sh_inv = s_inv[8];
        size_t t_off = (size_t)tid * 8;
        float4 c0, c1;
#if ER_P2P_BF16
        {
            uint4 shv = *reinterpret_cast<const uint4 *>(peers.sh_loc[owner] + (size_t)b * MOE_DN_LOCAL + t_off);
            float4 sh0 = bf16x4_to_f4(make_uint2(shv.x, shv.y));
            float4 sh1 = bf16x4_to_f4(make_uint2(shv.z, shv.w));
            c0 = make_float4(sh0.x * sh_inv, sh0.y * sh_inv, sh0.z * sh_inv, sh0.w * sh_inv);
            c1 = make_float4(sh1.x * sh_inv, sh1.y * sh_inv, sh1.z * sh_inv, sh1.w * sh_inv);
        }
        const uint16_t *ex_base = peers.ex_loc[owner] + (size_t)b * ER_TOP_K * MOE_DN_LOCAL + t_off;
        /* All 8 routed experts in ONE parallel 8-way pipelined NVSwitch batch! */
        uint4 v0 = *reinterpret_cast<const uint4 *>(ex_base + 0 * MOE_DN_LOCAL);
        uint4 v1 = *reinterpret_cast<const uint4 *>(ex_base + 1 * MOE_DN_LOCAL);
        uint4 v2 = *reinterpret_cast<const uint4 *>(ex_base + 2 * MOE_DN_LOCAL);
        uint4 v3 = *reinterpret_cast<const uint4 *>(ex_base + 3 * MOE_DN_LOCAL);
        uint4 v4 = *reinterpret_cast<const uint4 *>(ex_base + 4 * MOE_DN_LOCAL);
        uint4 v5 = *reinterpret_cast<const uint4 *>(ex_base + 5 * MOE_DN_LOCAL);
        uint4 v6 = *reinterpret_cast<const uint4 *>(ex_base + 6 * MOE_DN_LOCAL);
        uint4 v7 = *reinterpret_cast<const uint4 *>(ex_base + 7 * MOE_DN_LOCAL);
        float w0 = s_winv[0], w1 = s_winv[1], w2 = s_winv[2], w3 = s_winv[3];
        float w4 = s_winv[4], w5 = s_winv[5], w6 = s_winv[6], w7 = s_winv[7];
        #define ACC_EX(vv, wk) do { \
            float4 _a = bf16x4_to_f4(make_uint2((vv).x, (vv).y)); \
            float4 _b = bf16x4_to_f4(make_uint2((vv).z, (vv).w)); \
            c0.x = fmaf((wk), _a.x, c0.x); c0.y = fmaf((wk), _a.y, c0.y); c0.z = fmaf((wk), _a.z, c0.z); c0.w = fmaf((wk), _a.w, c0.w); \
            c1.x = fmaf((wk), _b.x, c1.x); c1.y = fmaf((wk), _b.y, c1.y); c1.z = fmaf((wk), _b.z, c1.z); c1.w = fmaf((wk), _b.w, c1.w); \
        } while (0)
        ACC_EX(v0, w0); ACC_EX(v1, w1); ACC_EX(v2, w2); ACC_EX(v3, w3);
        ACC_EX(v4, w4); ACC_EX(v5, w5); ACC_EX(v6, w6); ACC_EX(v7, w7);
        #undef ACC_EX
#else
        {
            float4 sh0 = ld_p2p4(peers.sh_loc[owner], (size_t)b * (MOE_DN_LOCAL >> 2) + tid * 2);
            float4 sh1 = ld_p2p4(peers.sh_loc[owner], (size_t)b * (MOE_DN_LOCAL >> 2) + tid * 2 + 1);
            c0 = make_float4(sh0.x * sh_inv, sh0.y * sh_inv, sh0.z * sh_inv, sh0.w * sh_inv);
            c1 = make_float4(sh1.x * sh_inv, sh1.y * sh_inv, sh1.z * sh_inv, sh1.w * sh_inv);
        }
        size_t ex_b4 = (size_t)b * ER_TOP_K * (MOE_DN_LOCAL >> 2);
        const p2p_t *ex_p = peers.ex_loc[owner];
        #pragma unroll
        for (int k = 0; k < ER_TOP_K; k++) {
            float wk = s_winv[k];
            float4 a = ld_p2p4(ex_p, ex_b4 + k * 128 + tid * 2);
            float4 e = ld_p2p4(ex_p, ex_b4 + k * 128 + tid * 2 + 1);
            c0.x = fmaf(wk, a.x, c0.x); c0.y = fmaf(wk, a.y, c0.y); c0.z = fmaf(wk, a.z, c0.z); c0.w = fmaf(wk, a.w, c0.w);
            c1.x = fmaf(wk, e.x, c1.x); c1.y = fmaf(wk, e.y, c1.y); c1.z = fmaf(wk, e.z, c1.z); c1.w = fmaf(wk, e.w, c1.w);
        }
#endif
        float4 *dst4 = (float4 *)(ar_sum + (size_t)b * ER_HIDDEN + (size_t)owner * MOE_DN_LOCAL + t_off);
        dst4[0] = c0;
        dst4[1] = c1;

        double sq = (double)c0.x*c0.x + (double)c0.y*c0.y + (double)c0.z*c0.z + (double)c0.w*c0.w
                  + (double)c1.x*c1.x + (double)c1.y*c1.y + (double)c1.z*c1.z + (double)c1.w*c1.w;
        sq = warp_sum_d(sq);
        if (lane == 0) smem[wid] = sq;
    }
    __syncthreads();
    if (tid == 0) ar_sq16[b * 16 + owner] = smem[0] + smem[1];
}

/* <<<B, 1024>>>: 100% L2-resident post_norm + ErgoResidualGate + next_norm (zero NVLink!) */
template <int NSQ>
__global__ void k_post_res_norm_l2(
    const float * __restrict__ ar_sum, const double * __restrict__ ar_sq,
    const float * __restrict__ post_norm_w, const float2 * __restrict__ resid_bg_rg,
    float * __restrict__ x_batch, uint16_t * __restrict__ x_bf16_batch,
    const float * __restrict__ next_norm_w,
    float * __restrict__ next_normed_f32, uint16_t * __restrict__ next_normed_bf16
) {
    __shared__ double smem[32];
    __shared__ float s_inv_p;
    int b = blockIdx.x;
    int tid = threadIdx.x;
    if (tid == 0) {
        double tot = 0.0;
        #pragma unroll
        for (int k = 0; k < NSQ; k++) tot += ar_sq[b * NSQ + k];
        s_inv_p = (float)rsqrt(tot / (double)ER_HIDDEN + ER_RMS_EPS);
    }
    __syncthreads();
    float inv_p = s_inv_p;

    int i0 = tid, i1 = tid + 1024;
    size_t off4 = (size_t)b * (ER_HIDDEN >> 2);
    const float4 *s4 = ((const float4 *)ar_sum) + off4;
    float4 s0 = s4[i0], s1 = s4[i1];
    const float4 *pw4 = (const float4 *)post_norm_w;
    float4 *x4 = ((float4 *)x_batch) + off4;
    float4 pw0 = pw4[i0], pw1 = pw4[i1];
    float4 xv0 = x4[i0],  xv1 = x4[i1];
    int b0 = i0 << 2, b1 = i1 << 2;
    float2 g00 = resid_bg_rg[b0],   g01 = resid_bg_rg[b0+1], g02 = resid_bg_rg[b0+2], g03 = resid_bg_rg[b0+3];
    float2 g10 = resid_bg_rg[b1],   g11 = resid_bg_rg[b1+1], g12 = resid_bg_rg[b1+2], g13 = resid_bg_rg[b1+3];

    xv0.x = fmaf(g00.x, s0.x * inv_p * pw0.x, g00.y * xv0.x);
    xv0.y = fmaf(g01.x, s0.y * inv_p * pw0.y, g01.y * xv0.y);
    xv0.z = fmaf(g02.x, s0.z * inv_p * pw0.z, g02.y * xv0.z);
    xv0.w = fmaf(g03.x, s0.w * inv_p * pw0.w, g03.y * xv0.w);
    xv1.x = fmaf(g10.x, s1.x * inv_p * pw1.x, g10.y * xv1.x);
    xv1.y = fmaf(g11.x, s1.y * inv_p * pw1.y, g11.y * xv1.y);
    xv1.z = fmaf(g12.x, s1.z * inv_p * pw1.z, g12.y * xv1.z);
    xv1.w = fmaf(g13.x, s1.w * inv_p * pw1.w, g13.y * xv1.w);
    x4[i0] = xv0;
    x4[i1] = xv1;
    if (x_bf16_batch != NULL) {
        uint2 *xb = ((uint2 *)x_bf16_batch) + off4;
        xb[i0] = f4_to_bf16x4(xv0);
        xb[i1] = f4_to_bf16x4(xv1);
    }

    if (next_norm_w != NULL) {
        double nsq = (double)xv0.x*xv0.x + (double)xv0.y*xv0.y + (double)xv0.z*xv0.z + (double)xv0.w*xv0.w
                   + (double)xv1.x*xv1.x + (double)xv1.y*xv1.y + (double)xv1.z*xv1.z + (double)xv1.w*xv1.w;
        float inv_n = (float)rsqrt(block_sum_d_1024(nsq, smem) / (double)ER_HIDDEN + ER_RMS_EPS);
        const float4 *nw4 = (const float4 *)next_norm_w;
        float4 nw0 = nw4[i0], nw1 = nw4[i1];
        float4 o0 = make_float4(xv0.x * inv_n * nw0.x, xv0.y * inv_n * nw0.y, xv0.z * inv_n * nw0.z, xv0.w * inv_n * nw0.w);
        float4 o1 = make_float4(xv1.x * inv_n * nw1.x, xv1.y * inv_n * nw1.y, xv1.z * inv_n * nw1.z, xv1.w * inv_n * nw1.w);
        if (next_normed_f32 != NULL) {
            float4 *o4 = ((float4 *)next_normed_f32) + off4;
            o4[i0] = o0; o4[i1] = o1;
        }
        if (next_normed_bf16 != NULL) {
            uint2 *ob = ((uint2 *)next_normed_bf16) + off4;
            ob[i0] = f4_to_bf16x4(o0); ob[i1] = f4_to_bf16x4(o1);
        }
    }
}

/* <<<B, 1024>>>: L2-resident Qwen3 add + RMSNorm after multi-SM k_ar16_p2p_sum_part */
__global__ void k_qwen_add_norm_l2(
    const float * __restrict__ ar_sum, float * __restrict__ x_batch,
    const float * __restrict__ next_norm_w, uint16_t * __restrict__ next_normed_bf16
) {
    __shared__ double smem[32];
    int b = blockIdx.x;
    int tid = threadIdx.x;
    int i0 = tid, i1 = tid + 1024;
    size_t off4 = (size_t)b * (ER_HIDDEN >> 2);
    const float4 *s4 = ((const float4 *)ar_sum) + off4;
    float4 *x4 = ((float4 *)x_batch) + off4;
    float4 s0 = s4[i0], s1 = s4[i1];
    float4 xv0 = x4[i0], xv1 = x4[i1];
    xv0.x += s0.x; xv0.y += s0.y; xv0.z += s0.z; xv0.w += s0.w;
    xv1.x += s1.x; xv1.y += s1.y; xv1.z += s1.z; xv1.w += s1.w;
    x4[i0] = xv0;
    x4[i1] = xv1;
    if (next_norm_w != NULL) {
        double nsq = (double)xv0.x*xv0.x + (double)xv0.y*xv0.y + (double)xv0.z*xv0.z + (double)xv0.w*xv0.w
                   + (double)xv1.x*xv1.x + (double)xv1.y*xv1.y + (double)xv1.z*xv1.z + (double)xv1.w*xv1.w;
        float inv_n = (float)rsqrt(block_sum_d_1024(nsq, smem) / (double)ER_HIDDEN + ER_RMS_EPS);
        const float4 *nw4 = (const float4 *)next_norm_w;
        uint2 *ob = ((uint2 *)next_normed_bf16) + off4;
        float4 nw0 = nw4[i0], nw1 = nw4[i1];
        ob[i0] = f4_to_bf16x4(make_float4(xv0.x * inv_n * nw0.x, xv0.y * inv_n * nw0.y, xv0.z * inv_n * nw0.z, xv0.w * inv_n * nw0.w));
        ob[i1] = f4_to_bf16x4(make_float4(xv1.x * inv_n * nw1.x, xv1.y * inv_n * nw1.y, xv1.z * inv_n * nw1.z, xv1.w * inv_n * nw1.w));
    }
}

/* ---- Batched MoE Router (supports SK-way split-K sum fused!) + Zero-Stack Grouping ---- */
__global__ void k_route_topk8_batch(
    const float * __restrict__ logits_batch, int SK, int B, const float * __restrict__ bias,
    int * __restrict__ ids_batch, float * __restrict__ weights_batch
) {
    __shared__ float s_score[ER_EXPERTS];
    __shared__ float w_val[8];
    __shared__ int   w_idx[8];
    __shared__ int   s_best;
    __shared__ float s_denom;

    int b = blockIdx.x;
    int tid = threadIdx.x;
    int wid = tid >> 5;
    int lane = tid & 31;
    int *ids = ids_batch + (size_t)b * ER_TOP_K;
    float *weights = weights_batch + (size_t)b * ER_TOP_K;

    float z = 0.0f;
    size_t sk_stride = (size_t)B * ER_EXPERTS;
    for (int sk = 0; sk < SK; sk++) {
        z += logits_batch[(size_t)sk * sk_stride + (size_t)b * ER_EXPERTS + tid];
    }
    float s = (z >= 0.0f) ? (1.0f / (1.0f + expf(-z))) : (expf(z) / (1.0f + expf(z)));
    s_score[tid] = s;
    float r = s + bias[tid];
    if (tid == 0) s_denom = 1e-20f;
    __syncthreads();

    #pragma unroll
    for (int k = 0; k < ER_TOP_K; k++) {
        float v = r;
        int idx = tid;
        #pragma unroll
        for (int off = 16; off > 0; off >>= 1) {
            float ov = __shfl_down_sync(0xffffffffU, v, off);
            int oi = __shfl_down_sync(0xffffffffU, idx, off);
            if (ov > v || (ov == v && oi < idx)) { v = ov; idx = oi; }
        }
        if (lane == 0) { w_val[wid] = v; w_idx[wid] = idx; }
        __syncthreads();
        if (wid == 0) {
            float bv = (lane < 8) ? w_val[lane] : -1e30f;
            int bi = (lane < 8) ? w_idx[lane] : 999;
            #pragma unroll
            for (int off = 4; off > 0; off >>= 1) {
                float ov = __shfl_down_sync(0xffffffffU, bv, off);
                int oi = __shfl_down_sync(0xffffffffU, bi, off);
                if (ov > bv || (ov == bv && oi < bi)) { bv = ov; bi = oi; }
            }
            if (lane == 0) {
                s_best = bi;
                ids[k] = bi;
                s_denom += s_score[bi];
            }
        }
        __syncthreads();
        if (tid == s_best) r = -1e30f;
    }
    if (tid < ER_TOP_K) {
        weights[tid] = (s_score[ids[tid]] / s_denom) * ER_ROUTED_SCALE;
    }
}

/* Zero-stack-frame expert deduplication supporting B up to B_PREFILL_MAX = 128! */
__global__ void k_group_experts(
    const int * __restrict__ ids_batch, int B, int pairs_stride,
    int * __restrict__ d_n_unique, int * __restrict__ d_u_exp,
    int * __restrict__ d_u_cnt, int * __restrict__ d_u_pairs
) {
    __shared__ int s_ids[MAX_PREFILL_PAIRS];
    __shared__ int s_n_unique;
    int tid = threadIdx.x;
    int total_pairs = B * ER_TOP_K;
    for (int p = tid; p < total_pairs; p += 256) s_ids[p] = ids_batch[p];
    if (tid == 0) s_n_unique = 0;
    __syncthreads();

    int cnt = 0;
    for (int p = 0; p < total_pairs; p++) if (s_ids[p] == tid) cnt++;
    if (cnt > 0) {
        int u = atomicAdd(&s_n_unique, 1);
        d_u_exp[u] = tid;
        d_u_cnt[u] = cnt;
        int *dst = d_u_pairs + (size_t)u * (size_t)pairs_stride;
        int j = 0;
        for (int p = 0; p < total_pairs; p++) {
            if (s_ids[p] == tid) dst[j++] = p;
        }
    }
    __syncthreads();
    if (tid == 0) *d_n_unique = s_n_unique;
}

#if ER_MX_TC
/* NATIVE A100 BF16 TENSOR CORE MXFP4 GROUPED GEMM:
 *   - 64-bit sector-coalesced weight loads (uint2 = 2 MXFP4 blocks = 64 weights across t=0..3!)
 *   - Inline E2M1 -> BF16x2 dequant (1KB smem LUT or zero-mem bitmath)
 *   - Exact per-32-element UE8M0 scaling in FP32 accumulators (zero BF16 underflow/overflow!)
 *   - Single-tile (1..8 tokens) fast path for decode + 2-tile (16 tokens) path for prefill! */
template <bool UP_MODE, int COLS, int WPB>
__global__ void __launch_bounds__(WPB * 32, 2) k_mx_tc_grouped(
    const uint8_t * __restrict__ packed, const uint8_t * __restrict__ scales,
    const int * __restrict__ d_n_unique, const int * __restrict__ d_u_exp,
    const int * __restrict__ d_u_cnt, const int * __restrict__ d_u_pairs, int pairs_stride,
    const uint16_t * __restrict__ x_bf16,
    uint16_t * __restrict__ out_up_bf16, p2p_t * __restrict__ out_dn_p2p,
    int local_rows,
    const float * __restrict__ expert_out_norm, double * __restrict__ d_sq9
) {
    int u = blockIdx.y;
    if (u >= *d_n_unique) return;
    int row0 = blockIdx.x * 16;
    if (row0 >= local_rows) return;

    int tid = threadIdx.x;
    int wid = tid >> 5;
    int lane = tid & 31;
    int g = lane >> 2;
    int t = lane & 3;
    int quad = g << 2;
    int sh = t << 3;

#if ER_MX_LUT
    __shared__ uint32_t s_lut[256];
    for (int i = tid; i < 256; i += WPB * 32) s_lut[i] = e2m1_byte_to_bf16x2((uint32_t)i);
    __syncthreads();
    #define DEQUANT_BYTE(b) s_lut[(b)]
#else
    #define DEQUANT_BYTE(b) e2m1_byte_to_bf16x2((b))
#endif

    int expert = d_u_exp[u];
    int cnt = d_u_cnt[u];
    const int *up = d_u_pairs + (size_t)u * (size_t)pairs_stride;

    size_t row_p_b = (size_t)(COLS >> 1);
    size_t row_s_b = (size_t)(COLS >> 5);
    const uint2 *p_g0 = (const uint2 *)(packed + ((size_t)expert * local_rows + row0 + g) * row_p_b);
    const uint2 *p_g8 = (const uint2 *)(packed + ((size_t)expert * local_rows + row0 + g + 8) * row_p_b);
    const uint16_t *s_g0 = (const uint16_t *)(scales + ((size_t)expert * local_rows + row0 + g) * row_s_b);
    const uint16_t *s_g8 = (const uint16_t *)(scales + ((size_t)expert * local_rows + row0 + g + 8) * row_s_b);
    int n_blk2 = COLS >> 6; /* COLS / 64 (2 MXFP4 blocks per iter) */

    __shared__ float sm[WPB][16][8];

    int c0 = 0;
    while (c0 < cnt) {
        int rem = cnt - c0;
        if (rem > 8) {
            /* 2-tile (16 tokens) prefill path: reuse weights + dequant across 2 m16n8k16 tiles! */
            int c1 = (rem - 8 < 8) ? (rem - 8) : 8;
            int p0 = up[c0 + g];
            int p1 = (g < c1) ? up[c0 + 8 + g] : up[c0 + 8];
            const uint32_t *x0 = (const uint32_t *)(x_bf16 + (UP_MODE ? ((size_t)(p0 >> 3) * ER_HIDDEN) : ((size_t)p0 * ER_MOE_INTER)));
            const uint32_t *x1 = (const uint32_t *)(x_bf16 + (UP_MODE ? ((size_t)(p1 >> 3) * ER_HIDDEN) : ((size_t)p1 * ER_MOE_INTER)));

            float d00 = 0.f, d01 = 0.f, d02 = 0.f, d03 = 0.f;
            float d10 = 0.f, d11 = 0.f, d12 = 0.f, d13 = 0.f;

            for (int blk2 = wid; blk2 < n_blk2; blk2 += WPB) {
                uint2 v0 = __ldg(p_g0 + (blk2 << 2) + t);
                uint2 v8 = __ldg(p_g8 + (blk2 << 2) + t);
                uint16_t sc0p = __ldg(s_g0 + blk2);
                uint16_t sc8p = __ldg(s_g8 + blk2);
                int xbase = (blk2 << 5) + t; /* blk2 * 32 uint32_t (= 64 bf16) + t */

                /* Block 0 (cols 0..31) */
                float sc0 = d_ue8m0((uint8_t)(sc0p & 0xFFU));
                float sc8 = d_ue8m0((uint8_t)(sc8p & 0xFFU));
                float t00 = 0.f, t01 = 0.f, t02 = 0.f, t03 = 0.f;
                float t10 = 0.f, t11 = 0.f, t12 = 0.f, t13 = 0.f;
                {
                    uint32_t w0l = __shfl_sync(0xffffffffU, v0.x, quad + 0);
                    uint32_t w0h = __shfl_sync(0xffffffffU, v0.y, quad + 0);
                    uint32_t w8l = __shfl_sync(0xffffffffU, v8.x, quad + 0);
                    uint32_t w8h = __shfl_sync(0xffffffffU, v8.y, quad + 0);
                    uint32_t a0 = DEQUANT_BYTE((w0l >> sh) & 0xFFU);
                    uint32_t a1 = DEQUANT_BYTE((w8l >> sh) & 0xFFU);
                    uint32_t a2 = DEQUANT_BYTE((w0h >> sh) & 0xFFU);
                    uint32_t a3 = DEQUANT_BYTE((w8h >> sh) & 0xFFU);
                    uint32_t b0l = __ldg(x0 + xbase), b0h = __ldg(x0 + xbase + 4);
                    uint32_t b1l = __ldg(x1 + xbase), b1h = __ldg(x1 + xbase + 4);
                    asm volatile("mma.sync.aligned.m16n8k16.row.col.f32.bf16.bf16.f32 {%0,%1,%2,%3},{%4,%5,%6,%7},{%8,%9},{%0,%1,%2,%3};"
                        : "+f"(t00),"+f"(t01),"+f"(t02),"+f"(t03) : "r"(a0),"r"(a1),"r"(a2),"r"(a3),"r"(b0l),"r"(b0h));
                    asm volatile("mma.sync.aligned.m16n8k16.row.col.f32.bf16.bf16.f32 {%0,%1,%2,%3},{%4,%5,%6,%7},{%8,%9},{%0,%1,%2,%3};"
                        : "+f"(t10),"+f"(t11),"+f"(t12),"+f"(t13) : "r"(a0),"r"(a1),"r"(a2),"r"(a3),"r"(b1l),"r"(b1h));
                }
                {
                    uint32_t w0l = __shfl_sync(0xffffffffU, v0.x, quad + 1);
                    uint32_t w0h = __shfl_sync(0xffffffffU, v0.y, quad + 1);
                    uint32_t w8l = __shfl_sync(0xffffffffU, v8.x, quad + 1);
                    uint32_t w8h = __shfl_sync(0xffffffffU, v8.y, quad + 1);
                    uint32_t a0 = DEQUANT_BYTE((w0l >> sh) & 0xFFU);
                    uint32_t a1 = DEQUANT_BYTE((w8l >> sh) & 0xFFU);
                    uint32_t a2 = DEQUANT_BYTE((w0h >> sh) & 0xFFU);
                    uint32_t a3 = DEQUANT_BYTE((w8h >> sh) & 0xFFU);
                    uint32_t b0l = __ldg(x0 + xbase + 8), b0h = __ldg(x0 + xbase + 12);
                    uint32_t b1l = __ldg(x1 + xbase + 8), b1h = __ldg(x1 + xbase + 12);
                    asm volatile("mma.sync.aligned.m16n8k16.row.col.f32.bf16.bf16.f32 {%0,%1,%2,%3},{%4,%5,%6,%7},{%8,%9},{%0,%1,%2,%3};"
                        : "+f"(t00),"+f"(t01),"+f"(t02),"+f"(t03) : "r"(a0),"r"(a1),"r"(a2),"r"(a3),"r"(b0l),"r"(b0h));
                    asm volatile("mma.sync.aligned.m16n8k16.row.col.f32.bf16.bf16.f32 {%0,%1,%2,%3},{%4,%5,%6,%7},{%8,%9},{%0,%1,%2,%3};"
                        : "+f"(t10),"+f"(t11),"+f"(t12),"+f"(t13) : "r"(a0),"r"(a1),"r"(a2),"r"(a3),"r"(b1l),"r"(b1h));
                }
                d00 = fmaf(t00, sc0, d00); d01 = fmaf(t01, sc0, d01); d02 = fmaf(t02, sc8, d02); d03 = fmaf(t03, sc8, d03);
                d10 = fmaf(t10, sc0, d10); d11 = fmaf(t11, sc0, d11); d12 = fmaf(t12, sc8, d12); d13 = fmaf(t13, sc8, d13);

                /* Block 1 (cols 32..63) */
                sc0 = d_ue8m0((uint8_t)(sc0p >> 8));
                sc8 = d_ue8m0((uint8_t)(sc8p >> 8));
                t00 = t01 = t02 = t03 = 0.f;
                t10 = t11 = t12 = t13 = 0.f;
                {
                    uint32_t w0l = __shfl_sync(0xffffffffU, v0.x, quad + 2);
                    uint32_t w0h = __shfl_sync(0xffffffffU, v0.y, quad + 2);
                    uint32_t w8l = __shfl_sync(0xffffffffU, v8.x, quad + 2);
                    uint32_t w8h = __shfl_sync(0xffffffffU, v8.y, quad + 2);
                    uint32_t a0 = DEQUANT_BYTE((w0l >> sh) & 0xFFU);
                    uint32_t a1 = DEQUANT_BYTE((w8l >> sh) & 0xFFU);
                    uint32_t a2 = DEQUANT_BYTE((w0h >> sh) & 0xFFU);
                    uint32_t a3 = DEQUANT_BYTE((w8h >> sh) & 0xFFU);
                    uint32_t b0l = __ldg(x0 + xbase + 16), b0h = __ldg(x0 + xbase + 20);
                    uint32_t b1l = __ldg(x1 + xbase + 16), b1h = __ldg(x1 + xbase + 20);
                    asm volatile("mma.sync.aligned.m16n8k16.row.col.f32.bf16.bf16.f32 {%0,%1,%2,%3},{%4,%5,%6,%7},{%8,%9},{%0,%1,%2,%3};"
                        : "+f"(t00),"+f"(t01),"+f"(t02),"+f"(t03) : "r"(a0),"r"(a1),"r"(a2),"r"(a3),"r"(b0l),"r"(b0h));
                    asm volatile("mma.sync.aligned.m16n8k16.row.col.f32.bf16.bf16.f32 {%0,%1,%2,%3},{%4,%5,%6,%7},{%8,%9},{%0,%1,%2,%3};"
                        : "+f"(t10),"+f"(t11),"+f"(t12),"+f"(t13) : "r"(a0),"r"(a1),"r"(a2),"r"(a3),"r"(b1l),"r"(b1h));
                }
                {
                    uint32_t w0l = __shfl_sync(0xffffffffU, v0.x, quad + 3);
                    uint32_t w0h = __shfl_sync(0xffffffffU, v0.y, quad + 3);
                    uint32_t w8l = __shfl_sync(0xffffffffU, v8.x, quad + 3);
                    uint32_t w8h = __shfl_sync(0xffffffffU, v8.y, quad + 3);
                    uint32_t a0 = DEQUANT_BYTE((w0l >> sh) & 0xFFU);
                    uint32_t a1 = DEQUANT_BYTE((w8l >> sh) & 0xFFU);
                    uint32_t a2 = DEQUANT_BYTE((w0h >> sh) & 0xFFU);
                    uint32_t a3 = DEQUANT_BYTE((w8h >> sh) & 0xFFU);
                    uint32_t b0l = __ldg(x0 + xbase + 24), b0h = __ldg(x0 + xbase + 28);
                    uint32_t b1l = __ldg(x1 + xbase + 24), b1h = __ldg(x1 + xbase + 28);
                    asm volatile("mma.sync.aligned.m16n8k16.row.col.f32.bf16.bf16.f32 {%0,%1,%2,%3},{%4,%5,%6,%7},{%8,%9},{%0,%1,%2,%3};"
                        : "+f"(t00),"+f"(t01),"+f"(t02),"+f"(t03) : "r"(a0),"r"(a1),"r"(a2),"r"(a3),"r"(b0l),"r"(b0h));
                    asm volatile("mma.sync.aligned.m16n8k16.row.col.f32.bf16.bf16.f32 {%0,%1,%2,%3},{%4,%5,%6,%7},{%8,%9},{%0,%1,%2,%3};"
                        : "+f"(t10),"+f"(t11),"+f"(t12),"+f"(t13) : "r"(a0),"r"(a1),"r"(a2),"r"(a3),"r"(b1l),"r"(b1h));
                }
                d00 = fmaf(t00, sc0, d00); d01 = fmaf(t01, sc0, d01); d02 = fmaf(t02, sc8, d02); d03 = fmaf(t03, sc8, d03);
                d10 = fmaf(t10, sc0, d10); d11 = fmaf(t11, sc0, d11); d12 = fmaf(t12, sc8, d12); d13 = fmaf(t13, sc8, d13);
            }

            /* Store tile 0 (8 tokens) & tile 1 (c1 tokens) */
            for (int tile = 0; tile < 2; tile++) {
                int c = (tile == 0) ? 8 : c1;
                int base_c = c0 + tile * 8;
                sm[wid][g][2 * t]         = (tile == 0) ? d00 : d10;
                sm[wid][g][2 * t + 1]     = (tile == 0) ? d01 : d11;
                sm[wid][g + 8][2 * t]     = (tile == 0) ? d02 : d12;
                sm[wid][g + 8][2 * t + 1] = (tile == 0) ? d03 : d13;
                __syncthreads();
                if (tid < 128) {
                    int j = tid >> 4;
                    int r = tid & 15;
                    float v = 0.0f;
                    if (j < c) {
                        #pragma unroll
                        for (int wi = 0; wi < WPB; wi++) v += sm[wi][r][j];
                    }
                    if (UP_MODE) {
                        if (j < c) {
                            v = (v > 0.0f) ? (v * v) : 0.0f;
                            int pair = up[base_c + j];
                            int tok = pair >> 3, slot = pair & 7;
                            out_up_bf16[(size_t)tok * P2P_UP_ELEMS + (size_t)slot * MOE_UP_LOCAL + row0 + r] =
                                __bfloat16_as_ushort(__float2bfloat16(v));
                        }
                    } else {
                        double sq = (j < c) ? ((double)v * (double)v) : 0.0;
                        for (int off = 8; off > 0; off >>= 1) sq += __shfl_down_sync(0xffffffffU, sq, off, 16);
                        if (j < c) {
                            int pair = up[base_c + j];
                            int tok = pair >> 3, slot = pair & 7;
                            if (r == 0) atomicAdd(&d_sq9[tok * 9 + slot], sq);
                            float nw = expert_out_norm[(size_t)expert * (size_t)local_rows + row0 + r];
                            out_dn_p2p[(size_t)pair * (size_t)local_rows + row0 + r] = f_to_p2p(v * nw);
                        }
                    }
                }
                __syncthreads();
            }
            c0 += 16;
        } else {
            /* Single-tile (1..8 tokens) fast path: 100% of decode B=8! */
            int c = rem;
            int pg = (g < c) ? up[c0 + g] : up[c0];
            const uint32_t *x0 = (const uint32_t *)(x_bf16 + (UP_MODE ? ((size_t)(pg >> 3) * ER_HIDDEN) : ((size_t)pg * ER_MOE_INTER)));

            float d0 = 0.f, d1 = 0.f, d2 = 0.f, d3 = 0.f;
            for (int blk2 = wid; blk2 < n_blk2; blk2 += WPB) {
                uint2 v0 = __ldg(p_g0 + (blk2 << 2) + t);
                uint2 v8 = __ldg(p_g8 + (blk2 << 2) + t);
                uint16_t sc0p = __ldg(s_g0 + blk2);
                uint16_t sc8p = __ldg(s_g8 + blk2);
                int xbase = (blk2 << 5) + t;

                /* Block 0 */
                float sc0 = d_ue8m0((uint8_t)(sc0p & 0xFFU));
                float sc8 = d_ue8m0((uint8_t)(sc8p & 0xFFU));
                float t0 = 0.f, t1 = 0.f, t2 = 0.f, t3 = 0.f;
                {
                    uint32_t w0l = __shfl_sync(0xffffffffU, v0.x, quad + 0);
                    uint32_t w0h = __shfl_sync(0xffffffffU, v0.y, quad + 0);
                    uint32_t w8l = __shfl_sync(0xffffffffU, v8.x, quad + 0);
                    uint32_t w8h = __shfl_sync(0xffffffffU, v8.y, quad + 0);
                    uint32_t a0 = DEQUANT_BYTE((w0l >> sh) & 0xFFU);
                    uint32_t a1 = DEQUANT_BYTE((w8l >> sh) & 0xFFU);
                    uint32_t a2 = DEQUANT_BYTE((w0h >> sh) & 0xFFU);
                    uint32_t a3 = DEQUANT_BYTE((w8h >> sh) & 0xFFU);
                    uint32_t bl = __ldg(x0 + xbase), bh = __ldg(x0 + xbase + 4);
                    asm volatile("mma.sync.aligned.m16n8k16.row.col.f32.bf16.bf16.f32 {%0,%1,%2,%3},{%4,%5,%6,%7},{%8,%9},{%0,%1,%2,%3};"
                        : "+f"(t0),"+f"(t1),"+f"(t2),"+f"(t3) : "r"(a0),"r"(a1),"r"(a2),"r"(a3),"r"(bl),"r"(bh));
                }
                {
                    uint32_t w0l = __shfl_sync(0xffffffffU, v0.x, quad + 1);
                    uint32_t w0h = __shfl_sync(0xffffffffU, v0.y, quad + 1);
                    uint32_t w8l = __shfl_sync(0xffffffffU, v8.x, quad + 1);
                    uint32_t w8h = __shfl_sync(0xffffffffU, v8.y, quad + 1);
                    uint32_t a0 = DEQUANT_BYTE((w0l >> sh) & 0xFFU);
                    uint32_t a1 = DEQUANT_BYTE((w8l >> sh) & 0xFFU);
                    uint32_t a2 = DEQUANT_BYTE((w0h >> sh) & 0xFFU);
                    uint32_t a3 = DEQUANT_BYTE((w8h >> sh) & 0xFFU);
                    uint32_t bl = __ldg(x0 + xbase + 8), bh = __ldg(x0 + xbase + 12);
                    asm volatile("mma.sync.aligned.m16n8k16.row.col.f32.bf16.bf16.f32 {%0,%1,%2,%3},{%4,%5,%6,%7},{%8,%9},{%0,%1,%2,%3};"
                        : "+f"(t0),"+f"(t1),"+f"(t2),"+f"(t3) : "r"(a0),"r"(a1),"r"(a2),"r"(a3),"r"(bl),"r"(bh));
                }
                d0 = fmaf(t0, sc0, d0); d1 = fmaf(t1, sc0, d1); d2 = fmaf(t2, sc8, d2); d3 = fmaf(t3, sc8, d3);

                /* Block 1 */
                sc0 = d_ue8m0((uint8_t)(sc0p >> 8));
                sc8 = d_ue8m0((uint8_t)(sc8p >> 8));
                t0 = t1 = t2 = t3 = 0.f;
                {
                    uint32_t w0l = __shfl_sync(0xffffffffU, v0.x, quad + 2);
                    uint32_t w0h = __shfl_sync(0xffffffffU, v0.y, quad + 2);
                    uint32_t w8l = __shfl_sync(0xffffffffU, v8.x, quad + 2);
                    uint32_t w8h = __shfl_sync(0xffffffffU, v8.y, quad + 2);
                    uint32_t a0 = DEQUANT_BYTE((w0l >> sh) & 0xFFU);
                    uint32_t a1 = DEQUANT_BYTE((w8l >> sh) & 0xFFU);
                    uint32_t a2 = DEQUANT_BYTE((w0h >> sh) & 0xFFU);
                    uint32_t a3 = DEQUANT_BYTE((w8h >> sh) & 0xFFU);
                    uint32_t bl = __ldg(x0 + xbase + 16), bh = __ldg(x0 + xbase + 20);
                    asm volatile("mma.sync.aligned.m16n8k16.row.col.f32.bf16.bf16.f32 {%0,%1,%2,%3},{%4,%5,%6,%7},{%8,%9},{%0,%1,%2,%3};"
                        : "+f"(t0),"+f"(t1),"+f"(t2),"+f"(t3) : "r"(a0),"r"(a1),"r"(a2),"r"(a3),"r"(bl),"r"(bh));
                }
                {
                    uint32_t w0l = __shfl_sync(0xffffffffU, v0.x, quad + 3);
                    uint32_t w0h = __shfl_sync(0xffffffffU, v0.y, quad + 3);
                    uint32_t w8l = __shfl_sync(0xffffffffU, v8.x, quad + 3);
                    uint32_t w8h = __shfl_sync(0xffffffffU, v8.y, quad + 3);
                    uint32_t a0 = DEQUANT_BYTE((w0l >> sh) & 0xFFU);
                    uint32_t a1 = DEQUANT_BYTE((w8l >> sh) & 0xFFU);
                    uint32_t a2 = DEQUANT_BYTE((w0h >> sh) & 0xFFU);
                    uint32_t a3 = DEQUANT_BYTE((w8h >> sh) & 0xFFU);
                    uint32_t bl = __ldg(x0 + xbase + 24), bh = __ldg(x0 + xbase + 28);
                    asm volatile("mma.sync.aligned.m16n8k16.row.col.f32.bf16.bf16.f32 {%0,%1,%2,%3},{%4,%5,%6,%7},{%8,%9},{%0,%1,%2,%3};"
                        : "+f"(t0),"+f"(t1),"+f"(t2),"+f"(t3) : "r"(a0),"r"(a1),"r"(a2),"r"(a3),"r"(bl),"r"(bh));
                }
                d0 = fmaf(t0, sc0, d0); d1 = fmaf(t1, sc0, d1); d2 = fmaf(t2, sc8, d2); d3 = fmaf(t3, sc8, d3);
            }

            sm[wid][g][2 * t]         = d0;
            sm[wid][g][2 * t + 1]     = d1;
            sm[wid][g + 8][2 * t]     = d2;
            sm[wid][g + 8][2 * t + 1] = d3;
            __syncthreads();
            if (tid < 128) {
                int j = tid >> 4;
                int r = tid & 15;
                float v = 0.0f;
                if (j < c) {
                    #pragma unroll
                    for (int wi = 0; wi < WPB; wi++) v += sm[wi][r][j];
                }
                if (UP_MODE) {
                    if (j < c) {
                        v = (v > 0.0f) ? (v * v) : 0.0f;
                        int pair = up[c0 + j];
                        int tok = pair >> 3, slot = pair & 7;
                        out_up_bf16[(size_t)tok * P2P_UP_ELEMS + (size_t)slot * MOE_UP_LOCAL + row0 + r] =
                            __bfloat16_as_ushort(__float2bfloat16(v));
                    }
                } else {
                    double sq = (j < c) ? ((double)v * (double)v) : 0.0;
                    for (int off = 8; off > 0; off >>= 1) sq += __shfl_down_sync(0xffffffffU, sq, off, 16);
                    if (j < c) {
                        int pair = up[c0 + j];
                        int tok = pair >> 3, slot = pair & 7;
                        if (r == 0) atomicAdd(&d_sq9[tok * 9 + slot], sq);
                        float nw = expert_out_norm[(size_t)expert * (size_t)local_rows + row0 + r];
                        out_dn_p2p[(size_t)pair * (size_t)local_rows + row0 + r] = f_to_p2p(v * nw);
                    }
                }
            }
            c0 += 8;
        }
    }
    #undef DEQUANT_BYTE
}
#endif

template <int C>
__device__ __forceinline__ void mx_accum_word8(
    uint32_t u, const uint4 * const xp[C], size_t xo_word, float acc[C]
) {
    uint32_t r0 = ((u & 0x00080008U) << 12) | ((u & 0x00070007U) << 9);
    uint32_t r1 = ((u & 0x00800080U) << 8)  | ((u & 0x00700070U) << 5);
    uint32_t r2 = ((u & 0x08000800U) << 4)  | ((u & 0x07000700U) << 1);
    uint32_t r3 =  (u & 0x80008000U)        | ((u & 0x70007000U) >> 3);
    float2 a04 = __half22float2(*reinterpret_cast<const __half2 *>(&r0));
    float2 a15 = __half22float2(*reinterpret_cast<const __half2 *>(&r1));
    float2 a26 = __half22float2(*reinterpret_cast<const __half2 *>(&r2));
    float2 a37 = __half22float2(*reinterpret_cast<const __half2 *>(&r3));
    #pragma unroll
    for (int j = 0; j < C; j++) {
        uint4 xb = __ldg(xp[j] + xo_word);
        float2 f01 = __bfloat1622float2(*reinterpret_cast<const __nv_bfloat162 *>(&xb.x));
        float2 f23 = __bfloat1622float2(*reinterpret_cast<const __nv_bfloat162 *>(&xb.y));
        float2 f45 = __bfloat1622float2(*reinterpret_cast<const __nv_bfloat162 *>(&xb.z));
        float2 f67 = __bfloat1622float2(*reinterpret_cast<const __nv_bfloat162 *>(&xb.w));
        float a = acc[j];
        a = fmaf(a04.x, f01.x, a); a = fmaf(a15.x, f01.y, a);
        a = fmaf(a26.x, f23.x, a); a = fmaf(a37.x, f23.y, a);
        a = fmaf(a04.y, f45.x, a); a = fmaf(a15.y, f45.y, a);
        a = fmaf(a26.y, f67.x, a); a = fmaf(a37.y, f67.y, a);
        acc[j] = a;
    }
}

/* Partitioned decode expert grouping: splits c==1 (~64% of experts -> ultra-low-reg k_mx_u2_bf16_c1!)
 * from c>=2 (~36% of experts -> 4-row simultaneous k_mx_u2_bf16_cm!). Zero stack frame! */
__global__ void k_group_experts_split(
    const int * __restrict__ ids_batch, int B, int pairs_stride,
    int * __restrict__ d_n_c1, int * __restrict__ d_c1_exp, int * __restrict__ d_c1_pair,
    int * __restrict__ d_n_cm, int * __restrict__ d_cm_exp, int * __restrict__ d_cm_cnt, int * __restrict__ d_cm_pairs
) {
    __shared__ int s_ids[B_MAX * ER_TOP_K];
    __shared__ int s_n_c1, s_n_cm;
    int tid = threadIdx.x;
    int total_pairs = B * ER_TOP_K;
    if (tid < total_pairs) s_ids[tid] = ids_batch[tid];
    if (tid == 0) { s_n_c1 = 0; s_n_cm = 0; }
    __syncthreads();

    int cnt = 0, first_p = 0;
    for (int p = 0; p < total_pairs; p++) {
        if (s_ids[p] == tid) { if (cnt == 0) first_p = p; cnt++; }
    }
    if (cnt == 1) {
        int u = atomicAdd(&s_n_c1, 1);
        d_c1_exp[u] = tid;
        d_c1_pair[u] = first_p;
    } else if (cnt >= 2) {
        int u = atomicAdd(&s_n_cm, 1);
        d_cm_exp[u] = tid;
        d_cm_cnt[u] = cnt;
        int *dst = d_cm_pairs + (size_t)u * (size_t)pairs_stride;
        int j = 0;
        for (int p = 0; p < total_pairs; p++) {
            if (s_ids[p] == tid) dst[j++] = p;
        }
    }
    __syncthreads();
    if (tid == 0) { *d_n_c1 = s_n_c1; *d_n_cm = s_n_cm; }
}

/* ---- ULTRA-FAST SPLIT C==1 (64% OF EXPERTS, ~40 REGS, 0 SPILL, 1 SYNC!) + C>=2 4-ROW BF16 MXFP4 ---- */
template <bool UP_MODE, int COLS, int WPG>
__global__ void k_mx_u2_bf16_c1(
    const uint8_t * __restrict__ packed, const uint8_t * __restrict__ scales,
    const int * __restrict__ d_n_c1, const int * __restrict__ d_c1_exp, const int * __restrict__ d_c1_pair,
    const uint16_t * __restrict__ x_bf16,
    uint16_t * __restrict__ out_up_bf16, p2p_t * __restrict__ out_dn_p2p,
    int local_rows,
    const float * __restrict__ expert_out_norm, double * __restrict__ d_sq9
) {
    int u = blockIdx.y;
    if (u >= *d_n_c1) return;
    int row0 = blockIdx.x * 4;
    if (row0 >= local_rows) return;

    int tid = threadIdx.x;
    int wid = tid >> 5;
    int lane = tid & 31;
    int expert = d_c1_exp[u];
    int pair = d_c1_pair[u];
    int groups = COLS >> 5;
    int sub = tid & 1;
    int g0  = tid >> 1;
    int g_step = WPG * 16;

    size_t row_p_u2 = (size_t)(COLS >> 4);
    size_t row_s_b  = (size_t)(COLS >> 5);
    const uint2 *p_base = (const uint2 *)(packed + ((size_t)expert * local_rows + row0) * (size_t)(COLS >> 1));
    const uint8_t *s_base = scales + ((size_t)expert * local_rows + row0) * row_s_b;
    const uint4 *xp = (const uint4 *)(x_bf16 + (UP_MODE ? ((size_t)(pair >> 3) * ER_HIDDEN) : ((size_t)pair * ER_MOE_INTER)));

    float tot0 = 0.0f, tot1 = 0.0f, tot2 = 0.0f, tot3 = 0.0f;

    for (int g = g0; g < groups; g += g_step) {
        size_t po = (size_t)(g << 1) + sub;
        size_t xo = (size_t)(g << 2) + (sub << 1); /* 2 uint4s = 16 bf16s! */
        uint4 x0 = __ldg(xp + xo + 0);
        uint4 x1 = __ldg(xp + xo + 1);
        float2 f01 = __bfloat1622float2(*reinterpret_cast<const __nv_bfloat162 *>(&x0.x));
        float2 f23 = __bfloat1622float2(*reinterpret_cast<const __nv_bfloat162 *>(&x0.y));
        float2 f45 = __bfloat1622float2(*reinterpret_cast<const __nv_bfloat162 *>(&x0.z));
        float2 f67 = __bfloat1622float2(*reinterpret_cast<const __nv_bfloat162 *>(&x0.w));
        float2 f89 = __bfloat1622float2(*reinterpret_cast<const __nv_bfloat162 *>(&x1.x));
        float2 fab = __bfloat1622float2(*reinterpret_cast<const __nv_bfloat162 *>(&x1.y));
        float2 fcd = __bfloat1622float2(*reinterpret_cast<const __nv_bfloat162 *>(&x1.z));
        float2 fef = __bfloat1622float2(*reinterpret_cast<const __nv_bfloat162 *>(&x1.w));

        #define RUN_ROW_C1(R, TOT) do { \
            uint2 w8 = __ldg(p_base + (size_t)(R) * row_p_u2 + po); \
            float sck = d_ue8m0(__ldg(s_base + (size_t)(R) * row_s_b + g)) * 16384.0f; \
            uint32_t u0 = w8.x; \
            uint32_t r0 = ((u0 & 0x00080008U) << 12) | ((u0 & 0x00070007U) << 9); \
            uint32_t r1 = ((u0 & 0x00800080U) << 8)  | ((u0 & 0x00700070U) << 5); \
            uint32_t r2 = ((u0 & 0x08000800U) << 4)  | ((u0 & 0x07000700U) << 1); \
            uint32_t r3 =  (u0 & 0x80008000U)        | ((u0 & 0x70007000U) >> 3); \
            float2 a04 = __half22float2(*reinterpret_cast<const __half2 *>(&r0)); \
            float2 a15 = __half22float2(*reinterpret_cast<const __half2 *>(&r1)); \
            float2 a26 = __half22float2(*reinterpret_cast<const __half2 *>(&r2)); \
            float2 a37 = __half22float2(*reinterpret_cast<const __half2 *>(&r3)); \
            float acc = a04.x * f01.x; \
            acc = fmaf(a15.x, f01.y, acc); acc = fmaf(a26.x, f23.x, acc); acc = fmaf(a37.x, f23.y, acc); \
            acc = fmaf(a04.y, f45.x, acc); acc = fmaf(a15.y, f45.y, acc); acc = fmaf(a26.y, f67.x, acc); acc = fmaf(a37.y, f67.y, acc); \
            uint32_t u1 = w8.y; \
            r0 = ((u1 & 0x00080008U) << 12) | ((u1 & 0x00070007U) << 9); \
            r1 = ((u1 & 0x00800080U) << 8)  | ((u1 & 0x00700070U) << 5); \
            r2 = ((u1 & 0x08000800U) << 4)  | ((u1 & 0x07000700U) << 1); \
            r3 =  (u1 & 0x80008000U)        | ((u1 & 0x70007000U) >> 3); \
            a04 = __half22float2(*reinterpret_cast<const __half2 *>(&r0)); \
            a15 = __half22float2(*reinterpret_cast<const __half2 *>(&r1)); \
            a26 = __half22float2(*reinterpret_cast<const __half2 *>(&r2)); \
            a37 = __half22float2(*reinterpret_cast<const __half2 *>(&r3)); \
            acc = fmaf(a04.x, f89.x, acc); acc = fmaf(a15.x, f89.y, acc); acc = fmaf(a26.x, fab.x, acc); acc = fmaf(a37.x, fab.y, acc); \
            acc = fmaf(a04.y, fcd.x, acc); acc = fmaf(a15.y, fcd.y, acc); acc = fmaf(a26.y, fef.x, acc); acc = fmaf(a37.y, fef.y, acc); \
            TOT = fmaf(acc, sck, TOT); \
        } while (0)
        RUN_ROW_C1(0, tot0);
        RUN_ROW_C1(1, tot1);
        RUN_ROW_C1(2, tot2);
        RUN_ROW_C1(3, tot3);
        #undef RUN_ROW_C1
    }

    __shared__ float sm[4][WPG];
    tot0 = warp_sum_f(tot0); tot1 = warp_sum_f(tot1); tot2 = warp_sum_f(tot2); tot3 = warp_sum_f(tot3);
    if (lane == 0) { sm[0][wid] = tot0; sm[1][wid] = tot1; sm[2][wid] = tot2; sm[3][wid] = tot3; }
    __syncthreads();

    if (tid == 0) {
        int tok = pair >> 3, slot = pair & 7;
        double sq = 0.0;
        #pragma unroll
        for (int r = 0; r < 4; r++) {
            float v = 0.0f;
            #pragma unroll
            for (int w = 0; w < WPG; w++) v += sm[r][w];
            if (UP_MODE) {
                v = (v > 0.0f) ? (v * v) : 0.0f;
                out_up_bf16[(size_t)tok * P2P_UP_ELEMS + (size_t)slot * MOE_UP_LOCAL + row0 + r] =
                    __bfloat16_as_ushort(__float2bfloat16(v));
            } else {
                sq += (double)v * (double)v;
                float nw = expert_out_norm[(size_t)expert * (size_t)local_rows + row0 + r];
                out_dn_p2p[(size_t)pair * (size_t)local_rows + row0 + r] = f_to_p2p(v * nw);
            }
        }
        if (!UP_MODE) atomicAdd(&d_sq9[tok * 9 + slot], sq);
    }
}

/* 4-row simultaneous grouped BF16 MXFP4 for experts with cnt >= 2 (~13 experts/layer!) */
template <bool UP_MODE, int COLS, int WPG, int C>
__device__ __forceinline__ void mx_u2_bf16_chunk(
    const uint2 *p_base, const uint8_t *s_base, size_t row_p_u2, size_t row_s_b,
    const uint16_t *x_bf16, const int *pairs_c, int expert,
    int tid, int wid, int lane, int local_rows, int row0,
    uint16_t *out_up_bf16, p2p_t *out_dn_p2p, const float *expert_out_norm, double *d_sq9
) {
    int groups = COLS >> 5;
    int sub = tid & 1;
    int g0  = tid >> 1;
    int g_step = WPG * 16;

    const uint4 *xp[C];
    #pragma unroll
    for (int j = 0; j < C; j++) {
        int pair = pairs_c[j];
        xp[j] = (const uint4 *)(x_bf16 + (UP_MODE ? ((size_t)(pair >> 3) * ER_HIDDEN) : ((size_t)pair * ER_MOE_INTER)));
    }
    float tot[4][C];
    #pragma unroll
    for (int r = 0; r < 4; r++)
        #pragma unroll
        for (int j = 0; j < C; j++) tot[r][j] = 0.0f;

    for (int g = g0; g < groups; g += g_step) {
        size_t po = (size_t)(g << 1) + sub;
        size_t xo = (size_t)(g << 2) + (sub << 1);
        #pragma unroll
        for (int r = 0; r < 4; r++) {
            uint2 w8 = __ldg(p_base + (size_t)r * row_p_u2 + po);
            float sck = d_ue8m0(__ldg(s_base + (size_t)r * row_s_b + g)) * 16384.0f;
            float acc[C];
            #pragma unroll
            for (int j = 0; j < C; j++) acc[j] = 0.0f;
            mx_accum_word8<C>(w8.x, xp, xo + 0, acc);
            mx_accum_word8<C>(w8.y, xp, xo + 1, acc);
            #pragma unroll
            for (int j = 0; j < C; j++) tot[r][j] = fmaf(acc[j], sck, tot[r][j]);
        }
    }

    __shared__ float sm[4][4][WPG];
    #pragma unroll
    for (int j = 0; j < C; j++) {
        #pragma unroll
        for (int r = 0; r < 4; r++) {
            float v = warp_sum_f(tot[r][j]);
            if (lane == 0) sm[r][j][wid] = v;
        }
    }
    __syncthreads();

    if (tid < C) {
        int pair = pairs_c[tid];
        int tok = pair >> 3, slot = pair & 7;
        double sq = 0.0;
        #pragma unroll
        for (int r = 0; r < 4; r++) {
            float v = 0.0f;
            #pragma unroll
            for (int w = 0; w < WPG; w++) v += sm[r][tid][w];
            if (UP_MODE) {
                v = (v > 0.0f) ? (v * v) : 0.0f;
                out_up_bf16[(size_t)tok * P2P_UP_ELEMS + (size_t)slot * MOE_UP_LOCAL + row0 + r] =
                    __bfloat16_as_ushort(__float2bfloat16(v));
            } else {
                sq += (double)v * (double)v;
                float nw = expert_out_norm[(size_t)expert * (size_t)local_rows + row0 + r];
                out_dn_p2p[(size_t)pair * (size_t)local_rows + row0 + r] = f_to_p2p(v * nw);
            }
        }
        if (!UP_MODE) atomicAdd(&d_sq9[tok * 9 + slot], sq);
    }
    __syncthreads();
}

template <bool UP_MODE, int COLS, int WPG>
__global__ void k_mx_u2_bf16_cm(
    const uint8_t * __restrict__ packed, const uint8_t * __restrict__ scales,
    const int * __restrict__ d_n_cm, const int * __restrict__ d_cm_exp,
    const int * __restrict__ d_cm_cnt, const int * __restrict__ d_cm_pairs, int pairs_stride,
    const uint16_t * __restrict__ x_bf16,
    uint16_t * __restrict__ out_up_bf16, p2p_t * __restrict__ out_dn_p2p,
    int local_rows,
    const float * __restrict__ expert_out_norm, double * __restrict__ d_sq9
) {
    int u = blockIdx.y;
    if (u >= *d_n_cm) return;
    int row0 = blockIdx.x * 4;
    if (row0 >= local_rows) return;
    int tid = threadIdx.x;
    int wid = tid >> 5;
    int lane = tid & 31;
    int expert = d_cm_exp[u];
    int cnt = d_cm_cnt[u];
    const int *up = d_cm_pairs + (size_t)u * (size_t)pairs_stride;
    size_t row_p_u2 = (size_t)(COLS >> 4);
    size_t row_s_b  = (size_t)(COLS >> 5);
    const uint2 *p_base = (const uint2 *)(packed + ((size_t)expert * local_rows + row0) * (size_t)(COLS >> 1));
    const uint8_t *s_base = scales + ((size_t)expert * local_rows + row0) * row_s_b;

    int off = 0;
    while (cnt - off >= 4) {
        mx_u2_bf16_chunk<UP_MODE, COLS, WPG, 4>(p_base, s_base, row_p_u2, row_s_b, x_bf16, up + off, expert, tid, wid, lane, local_rows, row0, out_up_bf16, out_dn_p2p, expert_out_norm, d_sq9);
        off += 4;
    }
    int rem = cnt - off;
    if (rem == 1)      mx_u2_bf16_chunk<UP_MODE, COLS, WPG, 1>(p_base, s_base, row_p_u2, row_s_b, x_bf16, up + off, expert, tid, wid, lane, local_rows, row0, out_up_bf16, out_dn_p2p, expert_out_norm, d_sq9);
    else if (rem == 2) mx_u2_bf16_chunk<UP_MODE, COLS, WPG, 2>(p_base, s_base, row_p_u2, row_s_b, x_bf16, up + off, expert, tid, wid, lane, local_rows, row0, out_up_bf16, out_dn_p2p, expert_out_norm, d_sq9);
    else if (rem == 3) mx_u2_bf16_chunk<UP_MODE, COLS, WPG, 3>(p_base, s_base, row_p_u2, row_s_b, x_bf16, up + off, expert, tid, wid, lane, local_rows, row0, out_up_bf16, out_dn_p2p, expert_out_norm, d_sq9);
}

/* ---- ZERO-SPILL 128-BIT uint4 MXFP4 DECODE KERNEL (kept for reference) --- */
/* RPT=4 (1 row at a time -> only C<=4 accumulators live -> <= 52 regs, 0 bytes stack/spill!):
 *   - Dequantizes each uint32_t (8 weights) ONCE and reuses across all C tokens!
 *   - 128-bit LDG.E.128 weight load = 1 full 32-element MXFP4 block per thread!
 *   - 128-bit LDG.E.128 BF16 activation load (L1 cached across the 4 rows!).
 *   - Balanced grid (64/128 blocks/expert) so high-priority stream_aux shared expert overlaps cleanly! */
template <bool UP_MODE, int COLS, int C>
__device__ __forceinline__ void mx_u4_chunk(
    const uint4 *p_base, const uint8_t *s_base, size_t row_p_u4, size_t row_s_b,
    const uint16_t *x_bf16, const int *pairs_c, int expert,
    int tid, int wid, int lane, int local_rows, int row0,
    uint16_t *out_up_bf16, p2p_t *out_dn_p2p, const float *expert_out_norm, double *d_sq9
) {
    const uint4 *xp[C];
    #pragma unroll
    for (int j = 0; j < C; j++) {
        int pair = pairs_c[j];
        xp[j] = (const uint4 *)(x_bf16 + (UP_MODE ? ((size_t)(pair >> 3) * ER_HIDDEN) : ((size_t)pair * ER_MOE_INTER)));
    }
    constexpr int GROUPS = COLS >> 5;
    __shared__ float sm[4][4]; /* [j][wid] */
    double sq_acc = 0.0;

    #pragma unroll 1
    for (int r = 0; r < 4; r++) {
        float tot[C];
        #pragma unroll
        for (int j = 0; j < C; j++) tot[j] = 0.0f;

        #pragma unroll 1
        for (int g = tid; g < GROUPS; g += 128) {
            uint4 w = __ldg(p_base + (size_t)r * row_p_u4 + g);
            float sc = d_ue8m0(__ldg(s_base + (size_t)r * row_s_b + g)) * 16384.0f;
            size_t xo = (size_t)g << 2;
            float acc[C];
            #pragma unroll
            for (int j = 0; j < C; j++) acc[j] = 0.0f;
            mx_accum_word8<C>(w.x, xp, xo + 0, acc);
            mx_accum_word8<C>(w.y, xp, xo + 1, acc);
            mx_accum_word8<C>(w.z, xp, xo + 2, acc);
            mx_accum_word8<C>(w.w, xp, xo + 3, acc);
            #pragma unroll
            for (int j = 0; j < C; j++) tot[j] = fmaf(acc[j], sc, tot[j]);
        }

        #pragma unroll
        for (int j = 0; j < C; j++) {
            float v = warp_sum_f(tot[j]);
            if (lane == 0) sm[j][wid] = v;
        }
        __syncthreads();

        if (tid < C) {
            int pair = pairs_c[tid];
            int tok = pair >> 3, slot = pair & 7;
            float v = sm[tid][0] + sm[tid][1] + sm[tid][2] + sm[tid][3];
            if (UP_MODE) {
                v = (v > 0.0f) ? (v * v) : 0.0f;
                out_up_bf16[(size_t)tok * P2P_UP_ELEMS + (size_t)slot * MOE_UP_LOCAL + row0 + r] =
                    __bfloat16_as_ushort(__float2bfloat16(v));
            } else {
                sq_acc += (double)v * (double)v;
                float nw = expert_out_norm[(size_t)expert * (size_t)local_rows + row0 + r];
                out_dn_p2p[(size_t)pair * (size_t)local_rows + row0 + r] = f_to_p2p(v * nw);
            }
        }
        __syncthreads();
    }
    if (!UP_MODE && tid < C) {
        int pair = pairs_c[tid];
        atomicAdd(&d_sq9[(pair >> 3) * 9 + (pair & 7)], sq_acc);
    }
}

template <bool UP_MODE, int COLS>
__global__ void k_mx_u4_bf16_decode(
    const uint8_t * __restrict__ packed, const uint8_t * __restrict__ scales,
    const int * __restrict__ d_n_unique, const int * __restrict__ d_u_exp,
    const int * __restrict__ d_u_cnt, const int * __restrict__ d_u_pairs, int pairs_stride,
    const uint16_t * __restrict__ x_bf16,
    uint16_t * __restrict__ out_up_bf16, p2p_t * __restrict__ out_dn_p2p,
    int local_rows,
    const float * __restrict__ expert_out_norm, double * __restrict__ d_sq9
) {
    int u = blockIdx.y;
    if (u >= *d_n_unique) return;
    int row0 = blockIdx.x * 4;
    if (row0 >= local_rows) return;
    int tid = threadIdx.x;
    int wid = tid >> 5;
    int lane = tid & 31;
    int expert = d_u_exp[u];
    int cnt = d_u_cnt[u];
    const int *up = d_u_pairs + (size_t)u * (size_t)pairs_stride;
    size_t row_p_u4 = (size_t)(COLS >> 5);
    size_t row_s_b  = (size_t)(COLS >> 5);
    const uint4 *p_base = (const uint4 *)(packed + ((size_t)expert * local_rows + row0) * (size_t)(COLS >> 1));
    const uint8_t *s_base = scales + ((size_t)expert * local_rows + row0) * row_s_b;

    int off = 0;
    while (cnt - off >= 4) {
        mx_u4_chunk<UP_MODE, COLS, 4>(p_base, s_base, row_p_u4, row_s_b, x_bf16, up + off, expert, tid, wid, lane, local_rows, row0, out_up_bf16, out_dn_p2p, expert_out_norm, d_sq9);
        off += 4;
    }
    int rem = cnt - off;
    if (rem == 1)      mx_u4_chunk<UP_MODE, COLS, 1>(p_base, s_base, row_p_u4, row_s_b, x_bf16, up + off, expert, tid, wid, lane, local_rows, row0, out_up_bf16, out_dn_p2p, expert_out_norm, d_sq9);
    else if (rem == 2) mx_u4_chunk<UP_MODE, COLS, 2>(p_base, s_base, row_p_u4, row_s_b, x_bf16, up + off, expert, tid, wid, lane, local_rows, row0, out_up_bf16, out_dn_p2p, expert_out_norm, d_sq9);
    else if (rem == 3) mx_u4_chunk<UP_MODE, COLS, 3>(p_base, s_base, row_p_u4, row_s_b, x_bf16, up + off, expert, tid, wid, lane, local_rows, row0, out_up_bf16, out_dn_p2p, expert_out_norm, d_sq9);
}

/* <<<dim3(B, 9), 256>>>: 128-bit uint4 Latin-square rotated parallel P2P AllGather of BF16 up_buf + reset sq9! */
__global__ void k_gather_up_batch(
    int my_rank, PeerTable peers, uint16_t * __restrict__ h_full_bf16, uint16_t * __restrict__ sh_full_bf16, double * __restrict__ d_sq9
) {
    int b = blockIdx.x;
    int slot = blockIdx.y;
    int tid = threadIdx.x;
    if (slot == 0 && tid < 9) d_sq9[b * 9 + tid] = 0.0;
    int r = (my_rank + (tid >> 4)) & 15; /* Latin-square rotated peer rank! */
    int c = tid & 15; /* 0..15 */

    if (slot < ER_TOP_K) {
        /* 256 bf16 = 32 uint4 -> 2 uint4 per thread */
        const uint4 *src = (const uint4 *)(peers.up_buf[r] + (size_t)b * P2P_UP_ELEMS + (size_t)slot * MOE_UP_LOCAL);
        uint4 *dst = (uint4 *)(h_full_bf16 + ((size_t)b * ER_TOP_K + slot) * ER_MOE_INTER + (size_t)r * MOE_UP_LOCAL);
        dst[c]      = src[c];
        dst[c + 16] = src[c + 16];
    } else {
        /* Shared expert: 512 bf16 = 64 uint4 -> 4 uint4 per thread */
        const uint4 *src = (const uint4 *)(peers.up_buf[r] + (size_t)b * P2P_UP_ELEMS + ER_TOP_K * MOE_UP_LOCAL);
        uint4 *dst = (uint4 *)(sh_full_bf16 + (size_t)b * ER_SHARED_INTER + (size_t)r * SHARED_LOCAL_INTER);
        dst[c]      = src[c];
        dst[c + 16] = src[c + 16];
        dst[c + 32] = src[c + 32];
        dst[c + 48] = src[c + 48];
    }
}

/* <<<B, 1024>>>: 1-barrier MoE combine + post_ffn_norm + ErgoResidualGate + next_norm */
__global__ void k_moe_post_res_norm_batch(
    PeerTable peers, const float * __restrict__ weights_batch,
    const float * __restrict__ post_norm_w, const float2 * __restrict__ resid_bg_rg,
    float * __restrict__ x_batch, uint16_t * __restrict__ x_bf16_batch,
    const float * __restrict__ next_norm_w,
    float * __restrict__ next_normed_f32, uint16_t * __restrict__ next_normed_bf16
) {
    __shared__ float s_inv[9];
    __shared__ float s_winv[ER_TOP_K];
    __shared__ double smem[32];
    int b = blockIdx.x;
    int tid = threadIdx.x;
    if (tid < 9) {
        double tot = 0.0;
        #pragma unroll
        for (int r = 0; r < NRANKS; r++) tot += peers.sq9[r][b * 9 + tid];
        s_inv[tid] = (float)rsqrt(tot / (double)ER_HIDDEN + ER_RMS_EPS);
    }
    __syncthreads();
    if (tid < ER_TOP_K) s_winv[tid] = weights_batch[b * ER_TOP_K + tid] * s_inv[tid];
    __syncthreads();

    float sh_inv = s_inv[8];
    int i0 = tid, i1 = tid + 1024;
    int owner0 = i0 >> 7, off0 = i0 & 127;
    int owner1 = i1 >> 7, off1 = i1 & 127;

    float4 sh0 = ld_p2p4(peers.sh_loc[owner0], (size_t)b * (MOE_DN_LOCAL >> 2) + off0);
    float4 sh1 = ld_p2p4(peers.sh_loc[owner1], (size_t)b * (MOE_DN_LOCAL >> 2) + off1);
    float4 c0 = make_float4(sh0.x * sh_inv, sh0.y * sh_inv, sh0.z * sh_inv, sh0.w * sh_inv);
    float4 c1 = make_float4(sh1.x * sh_inv, sh1.y * sh_inv, sh1.z * sh_inv, sh1.w * sh_inv);

    size_t ex_b4 = (size_t)b * ER_TOP_K * (MOE_DN_LOCAL >> 2);
    const p2p_t *ex0_p = peers.ex_loc[owner0];
    const p2p_t *ex1_p = peers.ex_loc[owner1];
    #pragma unroll
    for (int k = 0; k < ER_TOP_K; k++) {
        float wk = s_winv[k];
        float4 e0 = ld_p2p4(ex0_p, ex_b4 + k * 128 + off0);
        float4 e1 = ld_p2p4(ex1_p, ex_b4 + k * 128 + off1);
        c0.x = fmaf(wk, e0.x, c0.x); c0.y = fmaf(wk, e0.y, c0.y);
        c0.z = fmaf(wk, e0.z, c0.z); c0.w = fmaf(wk, e0.w, c0.w);
        c1.x = fmaf(wk, e1.x, c1.x); c1.y = fmaf(wk, e1.y, c1.y);
        c1.z = fmaf(wk, e1.z, c1.z); c1.w = fmaf(wk, e1.w, c1.w);
    }

    double sq = (double)c0.x*c0.x + (double)c0.y*c0.y + (double)c0.z*c0.z + (double)c0.w*c0.w
              + (double)c1.x*c1.x + (double)c1.y*c1.y + (double)c1.z*c1.z + (double)c1.w*c1.w;
    float inv_p = (float)rsqrt(block_sum_d_1024(sq, smem) / (double)ER_HIDDEN + ER_RMS_EPS);

    size_t off4 = (size_t)b * (ER_HIDDEN >> 2);
    const float4 *pw4 = (const float4 *)post_norm_w;
    float4 *x4 = ((float4 *)x_batch) + off4;
    float4 pw0 = pw4[i0], pw1 = pw4[i1];
    float4 xv0 = x4[i0],  xv1 = x4[i1];
    int b0 = i0 << 2, b1 = i1 << 2;
    float2 g00 = resid_bg_rg[b0],   g01 = resid_bg_rg[b0+1], g02 = resid_bg_rg[b0+2], g03 = resid_bg_rg[b0+3];
    float2 g10 = resid_bg_rg[b1],   g11 = resid_bg_rg[b1+1], g12 = resid_bg_rg[b1+2], g13 = resid_bg_rg[b1+3];

    xv0.x = fmaf(g00.x, c0.x * inv_p * pw0.x, g00.y * xv0.x);
    xv0.y = fmaf(g01.x, c0.y * inv_p * pw0.y, g01.y * xv0.y);
    xv0.z = fmaf(g02.x, c0.z * inv_p * pw0.z, g02.y * xv0.z);
    xv0.w = fmaf(g03.x, c0.w * inv_p * pw0.w, g03.y * xv0.w);
    xv1.x = fmaf(g10.x, c1.x * inv_p * pw1.x, g10.y * xv1.x);
    xv1.y = fmaf(g11.x, c1.y * inv_p * pw1.y, g11.y * xv1.y);
    xv1.z = fmaf(g12.x, c1.z * inv_p * pw1.z, g12.y * xv1.z);
    xv1.w = fmaf(g13.x, c1.w * inv_p * pw1.w, g13.y * xv1.w);
    x4[i0] = xv0;
    x4[i1] = xv1;
    if (x_bf16_batch != NULL) {
        uint2 *xb = ((uint2 *)x_bf16_batch) + off4;
        xb[i0] = f4_to_bf16x4(xv0);
        xb[i1] = f4_to_bf16x4(xv1);
    }

    if (next_norm_w != NULL) {
        double nsq = (double)xv0.x*xv0.x + (double)xv0.y*xv0.y + (double)xv0.z*xv0.z + (double)xv0.w*xv0.w
                   + (double)xv1.x*xv1.x + (double)xv1.y*xv1.y + (double)xv1.z*xv1.z + (double)xv1.w*xv1.w;
        float inv_n = (float)rsqrt(block_sum_d_1024(nsq, smem) / (double)ER_HIDDEN + ER_RMS_EPS);
        const float4 *nw4 = (const float4 *)next_norm_w;
        float4 nw0 = nw4[i0], nw1 = nw4[i1];
        float4 o0 = make_float4(xv0.x * inv_n * nw0.x, xv0.y * inv_n * nw0.y, xv0.z * inv_n * nw0.z, xv0.w * inv_n * nw0.w);
        float4 o1 = make_float4(xv1.x * inv_n * nw1.x, xv1.y * inv_n * nw1.y, xv1.z * inv_n * nw1.z, xv1.w * inv_n * nw1.w);
        if (next_normed_f32 != NULL) {
            float4 *o4 = ((float4 *)next_normed_f32) + off4;
            o4[i0] = o0; o4[i1] = o1;
        }
        if (next_normed_bf16 != NULL) {
            uint2 *ob = ((uint2 *)next_normed_bf16) + off4;
            ob[i0] = f4_to_bf16x4(o0); ob[i1] = f4_to_bf16x4(o1);
        }
    }
}

/* ---- Batched Argmax ------------------------------------------------------ */
__global__ void k_argmax_local_batch(
    const float * __restrict__ logits_batch, float * __restrict__ out_val, int * __restrict__ out_idx, int base_idx
) {
    __shared__ float sv[256];
    __shared__ int si[256];
    int b = blockIdx.x;
    int tid = threadIdx.x;
    const float *logits = logits_batch + (size_t)b * VOCAB_LOCAL;
    float best_v = -1e30f;
    int best_i = 0;
    for (int i = tid; i < VOCAB_LOCAL; i += 256) {
        float v = logits[i];
        if (v > best_v) { best_v = v; best_i = i; }
    }
    sv[tid] = best_v;
    si[tid] = base_idx + best_i;
    __syncthreads();
    for (int s = 128; s > 0; s >>= 1) {
        if (tid < s && sv[tid + s] > sv[tid]) { sv[tid] = sv[tid + s]; si[tid] = si[tid + s]; }
        __syncthreads();
    }
    if (tid == 0) { out_val[b] = sv[0]; out_idx[b] = si[0]; }
}

__global__ void k_fused_p2p_argmax16_batch(
    int my_rank, uint32_t *d_seq, PeerTable peers, int B, int * __restrict__ d_out_toks
) {
    p2p_barrier_warp(my_rank, d_seq, peers);
    int b = threadIdx.x;
    if (b < B) {
        float best_v = peers.arg_val[0][b];
        int best_i = peers.arg_idx[0][b];
        #pragma unroll
        for (int r = 1; r < NRANKS; r++) {
            float v = peers.arg_val[r][b];
            if (v > best_v) { best_v = v; best_i = peers.arg_idx[r][b]; }
        }
        d_out_toks[b] = best_i;
    }
}

/* ---- DSpark Draft Kernels (CUDA-Graph-friendly dynamic params!) ---------- */
__global__ void k_gather_ctx_hidden_norm_dyn(
    PeerTable peers, const int * __restrict__ d_n_ctx,
    const float * __restrict__ hidden_norm_w, uint16_t * __restrict__ ctx_full_bf16
) {
    int c = blockIdx.x;
    if (c >= *d_n_ctx) return;
    __shared__ double smem[32];
    int tid = threadIdx.x;
    int i0 = tid, i1 = tid + 1024;
    int owner0 = i0 >> 7, off0 = i0 & 127;
    int owner1 = i1 >> 7, off1 = i1 & 127;
    float4 v0 = ((const float4 *)(peers.ctx_loc[owner0] + (size_t)c * MOE_DN_LOCAL))[off0];
    float4 v1 = ((const float4 *)(peers.ctx_loc[owner1] + (size_t)c * MOE_DN_LOCAL))[off1];
    double sq = (double)v0.x*v0.x + (double)v0.y*v0.y + (double)v0.z*v0.z + (double)v0.w*v0.w
              + (double)v1.x*v1.x + (double)v1.y*v1.y + (double)v1.z*v1.z + (double)v1.w*v1.w;
    float inv = (float)rsqrt(block_sum_d_1024(sq, smem) / (double)ER_HIDDEN + ER_RMS_EPS);
    const float4 *nw4 = (const float4 *)hidden_norm_w;
    uint2 *ob = (uint2 *)(ctx_full_bf16 + (size_t)c * ER_HIDDEN);
    float4 nw0 = nw4[i0], nw1 = nw4[i1];
    ob[i0] = f4_to_bf16x4(make_float4(v0.x * inv * nw0.x, v0.y * inv * nw0.y, v0.z * inv * nw0.z, v0.w * inv * nw0.w));
    ob[i1] = f4_to_bf16x4(make_float4(v1.x * inv * nw1.x, v1.y * inv * nw1.y, v1.z * inv * nw1.z, v1.w * inv * nw1.w));
}

__global__ void k_dspark_ctx_kv_store_dyn(
    const float * __restrict__ kv_ctx,
    const float * __restrict__ k_norm, const float2 * __restrict__ rope_cs,
    kv_t * __restrict__ k_cache, kv_t * __restrict__ v_cache,
    const int * __restrict__ d_n_ctx, const int * __restrict__ d_pos_base
) {
    int c = blockIdx.y;
    if (c >= *d_n_ctx) return;
    int pos = (*d_pos_base) + c;
    int is_v = blockIdx.x;
    int i = threadIdx.x;
    const float *src = kv_ctx + (size_t)c * (2 * ER_HEAD_DIM) + (is_v ? ER_HEAD_DIM : 0);
    if (is_v) {
        v_cache[(size_t)pos * ER_HEAD_DIM + i]      = f_to_kv(src[i]);
        v_cache[(size_t)pos * ER_HEAD_DIM + i + 64] = f_to_kv(src[i + 64]);
        return;
    }
    double a = (double)src[i], b = (double)src[i + 64];
    double s = warp_sum_d(a * a + b * b);
    __shared__ double smem[2];
    if ((i & 31) == 0) smem[i >> 5] = s;
    __syncthreads();
    float inv = (float)rsqrt((smem[0] + smem[1]) / (double)ER_HEAD_DIM + ER_RMS_EPS);
    float n0 = (float)a * inv * k_norm[i];
    float n1 = (float)b * inv * k_norm[i + 64];
    float2 cs = rope_cs[(size_t)pos * 64 + i];
    k_cache[(size_t)pos * ER_HEAD_DIM + i]      = f_to_kv(n0 * cs.x - n1 * cs.y);
    k_cache[(size_t)pos * ER_HEAD_DIM + i + 64] = f_to_kv(n1 * cs.x + n0 * cs.y);
}

__global__ void k_dspark_noise_qk_rope_dyn(
    float * __restrict__ qkv_noise,
    const float * __restrict__ q_norm, const float * __restrict__ k_norm,
    const float2 * __restrict__ rope_cs, const int * __restrict__ d_draft_start
) {
    int m = blockIdx.y;
    int pos = (*d_draft_start) + m;
    int head = blockIdx.x;
    int i = threadIdx.x;
    bool is_q = head < Q_LOCAL_HEADS;
    float *hp = qkv_noise + (size_t)m * QKV_LOCAL_ROWS + head * ER_HEAD_DIM;
    const float *nw = is_q ? q_norm : k_norm;
    double a = (double)hp[i], b = (double)hp[i + 64];
    double s = warp_sum_d(a * a + b * b);
    __shared__ double smem[2];
    if ((i & 31) == 0) smem[i >> 5] = s;
    __syncthreads();
    float inv = (float)rsqrt((smem[0] + smem[1]) / (double)ER_HEAD_DIM + ER_RMS_EPS);
    float n0 = (float)a * inv * nw[i];
    float n1 = (float)b * inv * nw[i + 64];
    float2 cs = rope_cs[(size_t)pos * 64 + i];
    hp[i]      = n0 * cs.x - n1 * cs.y;
    hp[i + 64] = n1 * cs.x + n0 * cs.y;
}

__global__ void k_ar16_qwen_add_norm_batch(
    PeerTable peers, int pslot, float * __restrict__ x_batch,
    const float * __restrict__ next_norm_w, uint16_t * __restrict__ next_normed_bf16
) {
    __shared__ double smem[32];
    int b = blockIdx.x;
    int tid = threadIdx.x;
    int i0 = tid, i1 = tid + 1024;
    size_t off4 = (size_t)b * (ER_HIDDEN >> 2);
    float4 s0 = make_float4(0.0f, 0.0f, 0.0f, 0.0f);
    float4 s1 = make_float4(0.0f, 0.0f, 0.0f, 0.0f);
    #pragma unroll
    for (int r = 0; r < NRANKS; r++) {
        const p2p_t *pb = peers.proj[pslot][r];
        float4 a0 = ld_p2p4(pb, off4 + i0);
        float4 a1 = ld_p2p4(pb, off4 + i1);
        s0.x += a0.x; s0.y += a0.y; s0.z += a0.z; s0.w += a0.w;
        s1.x += a1.x; s1.y += a1.y; s1.z += a1.z; s1.w += a1.w;
    }
    float4 *x4 = ((float4 *)x_batch) + off4;
    float4 xv0 = x4[i0], xv1 = x4[i1];
    xv0.x += s0.x; xv0.y += s0.y; xv0.z += s0.z; xv0.w += s0.w;
    xv1.x += s1.x; xv1.y += s1.y; xv1.z += s1.z; xv1.w += s1.w;
    x4[i0] = xv0;
    x4[i1] = xv1;
    if (next_norm_w != NULL) {
        double nsq = (double)xv0.x*xv0.x + (double)xv0.y*xv0.y + (double)xv0.z*xv0.z + (double)xv0.w*xv0.w
                   + (double)xv1.x*xv1.x + (double)xv1.y*xv1.y + (double)xv1.z*xv1.z + (double)xv1.w*xv1.w;
        float inv_n = (float)rsqrt(block_sum_d_1024(nsq, smem) / (double)ER_HIDDEN + ER_RMS_EPS);
        const float4 *nw4 = (const float4 *)next_norm_w;
        uint2 *ob = ((uint2 *)next_normed_bf16) + off4;
        float4 nw0 = nw4[i0], nw1 = nw4[i1];
        ob[i0] = f4_to_bf16x4(make_float4(xv0.x * inv_n * nw0.x, xv0.y * inv_n * nw0.y, xv0.z * inv_n * nw0.z, xv0.w * inv_n * nw0.w));
        ob[i1] = f4_to_bf16x4(make_float4(xv1.x * inv_n * nw1.x, xv1.y * inv_n * nw1.y, xv1.z * inv_n * nw1.z, xv1.w * inv_n * nw1.w));
    }
}

__global__ void k_silu_mul_bf16_batch(
    const float * __restrict__ gate, const float * __restrict__ up, uint16_t * __restrict__ out_bf16
) {
    int idx = blockIdx.x * DS_LOCAL_INTER + threadIdx.x;
    float g = gate[idx];
    float v = (g / (1.0f + expf(-g))) * up[idx];
    out_bf16[idx] = __bfloat16_as_ushort(__float2bfloat16(v));
}

__global__ void k_markov_add_bias(
    PeerTable peers, const int * __restrict__ d_prev_tok,
    const uint16_t * __restrict__ markov_w2, const float * __restrict__ base_logits,
    float * __restrict__ step_logits
) {
    __shared__ float s_emb[DS_MARKOV_RANK];
    int tid = threadIdx.x;
    int prev = *d_prev_tok;
    int owner = prev / VOCAB_LOCAL;
    int loc = prev - owner * VOCAB_LOCAL;
    if (tid < DS_MARKOV_RANK) {
        s_emb[tid] = __bfloat162float(*reinterpret_cast<const __nv_bfloat16 *>(
            peers.markov_w1[owner] + (size_t)loc * DS_MARKOV_RANK + tid));
    }
    __syncthreads();

    int row = blockIdx.x * 8 + (tid >> 5);
    int lane = tid & 31;
    const uint4 *wr = (const uint4 *)(markov_w2 + (size_t)row * DS_MARKOV_RANK);
    uint4 p = __ldg(wr + lane);
    const float4 *ev = (const float4 *)s_emb;
    float4 x0 = ev[2 * lane], x1 = ev[2 * lane + 1];
    float2 f0 = __bfloat1622float2(*reinterpret_cast<const __nv_bfloat162 *>(&p.x));
    float2 f1 = __bfloat1622float2(*reinterpret_cast<const __nv_bfloat162 *>(&p.y));
    float2 f2 = __bfloat1622float2(*reinterpret_cast<const __nv_bfloat162 *>(&p.z));
    float2 f3 = __bfloat1622float2(*reinterpret_cast<const __nv_bfloat162 *>(&p.w));
    float sum = f0.x * x0.x + f0.y * x0.y + f1.x * x0.z + f1.y * x0.w
              + f2.x * x1.x + f2.y * x1.y + f3.x * x1.z + f3.y * x1.w;
    sum = warp_sum_f(sum);
    if (lane == 0) step_logits[row] = base_logits[row] + sum;
}

__global__ void k_p2p_argmax16_markov(
    int my_rank, uint32_t *d_seq, PeerTable peers, int m, int * __restrict__ d_prev_tok, int * __restrict__ d_slot_out
) {
    p2p_barrier_warp(my_rank, d_seq, peers);
    if (threadIdx.x == 0) {
        float best_v = peers.arg_val[0][m];
        int best_i = peers.arg_idx[0][m];
        #pragma unroll
        for (int r = 1; r < NRANKS; r++) {
            float v = peers.arg_val[r][m];
            if (v > best_v) { best_v = v; best_i = peers.arg_idx[r][m]; }
        }
        *d_prev_tok = best_i;
        *d_slot_out = best_i;
    }
}

/* ---- Per-GPU bump slab allocator & upload helpers ------------------------ */
typedef struct { uint8_t *base; size_t cap; size_t used; } GpuSlab;
static void slab_init(GpuSlab *slab, size_t bytes) {
    CUDA_CHECK(cudaMalloc(&slab->base, bytes));
    slab->cap = bytes;
    slab->used = 0;
}
static void *slab_alloc(GpuSlab *slab, size_t bytes) {
    size_t aligned = (bytes + 255ULL) & ~255ULL;
    if (slab->used + aligned > slab->cap) {
        fprintf(stderr, "Slab OOM %zu + %zu > %zu\n", slab->used, aligned, slab->cap);
        exit(1);
    }
    void *p = slab->base + slab->used;
    slab->used += aligned;
    return p;
}
static void *up_raw(GpuSlab *slab, const void *src, size_t bytes) {
    void *dst = slab_alloc(slab, bytes);
    CUDA_CHECK(cudaMemcpy(dst, src, bytes, cudaMemcpyHostToDevice));
    return dst;
}
static float *up_bf16_as_f32(GpuSlab *slab, const uint16_t *src, size_t n) {
    float *tmp = (float *)malloc(n * sizeof(float));
    for (size_t i = 0; i < n; i++) {
        uint32_t u = ((uint32_t)src[i]) << 16;
        memcpy(&tmp[i], &u, 4);
    }
    float *dst = (float *)up_raw(slab, tmp, n * sizeof(float));
    free(tmp);
    return dst;
}
static uint16_t *up_bf16_col_slice(GpuSlab *slab, const uint16_t *src, int rows, int full_cols, int col0, int sub_cols) {
    uint16_t *tmp = (uint16_t *)malloc((size_t)rows * sub_cols * sizeof(uint16_t));
    for (int r = 0; r < rows; r++) memcpy(tmp + (size_t)r * sub_cols, src + (size_t)r * full_cols + col0, sub_cols * sizeof(uint16_t));
    uint16_t *dst = (uint16_t *)up_raw(slab, tmp, (size_t)rows * sub_cols * sizeof(uint16_t));
    free(tmp);
    return dst;
}
static uint16_t *up_bf16_t_row_slice(GpuSlab *slab, const uint16_t *src, int in_dim, int full_out, int out0, int sub_out) {
    uint16_t *tmp = (uint16_t *)malloc((size_t)sub_out * in_dim * sizeof(uint16_t));
    for (int i = 0; i < in_dim; i++)
        for (int o = 0; o < sub_out; o++)
            tmp[(size_t)o * in_dim + i] = src[(size_t)i * full_out + (out0 + o)];
    uint16_t *dst = (uint16_t *)up_raw(slab, tmp, (size_t)sub_out * in_dim * sizeof(uint16_t));
    free(tmp);
    return dst;
}
static float2 *up_resid_bg_rg(GpuSlab *slab, const float *resid_scale) {
    float2 *tmp = (float2 *)malloc((size_t)ER_HIDDEN * sizeof(float2));
    for (int i = 0; i < ER_HIDDEN; i++) {
        double wi = (double)resid_scale[i];
        double bg = (wi >= 0.0) ? (1.0 / (1.0 + exp(-wi))) : (exp(wi) / (1.0 + exp(wi)));
        double sp = (wi > 40.0) ? wi : ((wi < -40.0) ? exp(wi) : log1p(exp(wi)));
        double rg = sqrt(1.0 + bg) * exp(-0.5 * sp);
        tmp[i].x = (float)bg;
        tmp[i].y = (float)rg;
    }
    float2 *dst = (float2 *)up_raw(slab, tmp, (size_t)ER_HIDDEN * sizeof(float2));
    free(tmp);
    return dst;
}
static float2 *up_rope_table(GpuSlab *slab, int max_seq) {
    float2 *tmp = (float2 *)malloc((size_t)max_seq * 64 * sizeof(float2));
    double inv_freq[64];
    for (int pair = 0; pair < 64; pair++) inv_freq[pair] = 1.0 / pow(ER_ROPE_THETA, (2.0 * (double)pair) / (double)ER_HEAD_DIM);
    for (int pos = 0; pos < max_seq; pos++) {
        for (int pair = 0; pair < 64; pair++) {
            double ang = (double)pos * inv_freq[pair];
            tmp[(size_t)pos * 64 + pair].x = (float)cos(ang);
            tmp[(size_t)pos * 64 + pair].y = (float)sin(ang);
        }
    }
    float2 *dst = (float2 *)up_raw(slab, tmp, (size_t)max_seq * 64 * sizeof(float2));
    free(tmp);
    return dst;
}

typedef struct {
    float *attn_norm, *q_norm, *k_norm, *post_attn_norm;
    float2 *post_attn_bg_rg;
    float *ffn_norm, *post_ffn_norm;
    float2 *post_ffn_bg_rg;
    uint16_t *wqkv_local, *wo;
    uint16_t *dense_up, *dense_down;
    uint16_t *gate_t;
    float *router_bias;
    uint8_t *up_proj, *up_proj_scale;
    uint8_t *down_proj, *down_proj_scale;
    float *expert_out_norm;
    uint16_t *shared_up_t, *shared_down_t;
    float *shared_out_norm;
    kv_t *k_cache, *v_cache;
} LayerWeights;

typedef struct {
    float *in_norm, *post_norm, *q_norm, *k_norm;
    uint16_t *wqkv_local, *wo;
    uint16_t *wgate, *wup, *wdown;
    kv_t *k_cache, *v_cache;
} DSparkLayer;

typedef struct {
    uint16_t *fc_slice[DS_NTAPS];
    float *hidden_norm;
    float *norm;
    DSparkLayer layers[DS_LAYERS];
    uint16_t *markov_w1;
    uint16_t *markov_w2;
} DSparkWeights;

typedef struct {
    double embed, wqkv, qk_rope, gqa_local, gqa_global, wo, attn_bar, attn_ar16;
    double l0_dense, moe_gate, moe_up_mx, shared_up, moe_up_bar, moe_gather;
    double moe_dn_mx, shared_dn, moe_dn_bar, moe_combine, fc_taps, lm_head, argmax_p2p;
    int unique_sum, cnt_hist[10];
} ProfileStats;

enum CmdKind { CMD_EXIT = 0, CMD_GENERATE = 1, CMD_DUMP_TARGETS = 2 };

struct SparseLogit128 {
    int32_t  id[128];
    uint16_t lp_bf16[128];
};
typedef char SparseLogit128SizeCheck[(sizeof(SparseLogit128) == 768) ? 1 : -1];

static inline uint16_t host_f32_to_bf16_rn(float f) {
    uint32_t u = 0;
    memcpy(&u, &f, 4);
    u += 0x7fffU + ((u >> 16) & 1U);
    return (uint16_t)(u >> 16);
}

/* Exact per-rank log-sum-exp (max, sum_exp) + local top-128 extraction over VOCAB_LOCAL = 16,384 */
__global__ void __launch_bounds__(256) k_logit_lse_top128(
    const float * __restrict__ logits, int vocab_local, int vocab_base,
    float * __restrict__ out_lse2, float * __restrict__ out_topv, int * __restrict__ out_topi
) {
    __shared__ float sm_v[256];
    __shared__ int   sm_i[256];
    int b = blockIdx.x;
    int tid = threadIdx.x;
    const float *row = logits + (size_t)b * (size_t)vocab_local;

    float reg[64];
    float m_loc = -1.0e38f;
    #pragma unroll
    for (int j = 0; j < 64; j++) {
        int c = tid + j * 256;
        float v = (c < vocab_local) ? row[c] : -1.0e38f;
        reg[j] = v;
        if (v > m_loc) m_loc = v;
    }
    sm_v[tid] = m_loc;
    __syncthreads();
    for (int s = 128; s > 0; s >>= 1) {
        if (tid < s && sm_v[tid + s] > sm_v[tid]) sm_v[tid] = sm_v[tid + s];
        __syncthreads();
    }
    float m_max = sm_v[0];
    __syncthreads();

    double e_loc = 0.0;
    #pragma unroll
    for (int j = 0; j < 64; j++) {
        int c = tid + j * 256;
        if (c < vocab_local) e_loc += exp((double)reg[j] - (double)m_max);
    }
    sm_v[tid] = (float)e_loc;
    __syncthreads();
    for (int s = 128; s > 0; s >>= 1) {
        if (tid < s) sm_v[tid] += sm_v[tid + s];
        __syncthreads();
    }
    if (tid == 0) {
        out_lse2[b * 2 + 0] = m_max;
        out_lse2[b * 2 + 1] = sm_v[0];
    }
    __syncthreads();

    for (int k = 0; k < 128; k++) {
        float bv = -1.0e38f;
        int bj = 0;
        #pragma unroll
        for (int j = 0; j < 64; j++) {
            if (reg[j] > bv) { bv = reg[j]; bj = j; }
        }
        sm_v[tid] = bv;
        sm_i[tid] = tid + bj * 256;
        __syncthreads();
        for (int s = 128; s > 0; s >>= 1) {
            if (tid < s) {
                float rv = sm_v[tid + s];
                int   ri = sm_i[tid + s];
                if (rv > sm_v[tid] || (rv == sm_v[tid] && ri < sm_i[tid])) {
                    sm_v[tid] = rv;
                    sm_i[tid] = ri;
                }
            }
            __syncthreads();
        }
        int win_c = sm_i[0];
        if (tid == 0) {
            out_topv[b * 128 + k] = sm_v[0];
            out_topi[b * 128 + k] = vocab_base + win_c;
        }
        if ((win_c & 255) == tid) {
            reg[win_c >> 8] = -1.0e38f;
        }
        __syncthreads();
    }
}

struct GenReq {
    const int *prompt;
    int n_prompt;
    int cached_prefix;
    int max_new;
    bool cli_print;
    ErgoStreamState *sse;
    /* Output telemetry populated by rank 0 */
    double prefill_ms;
    double decode_ms;
    double decode_tok_s;
    double avg_accept;
    int generated;
    std::vector<int> out_tokens;
    std::string finish_reason;
};

struct SharedCtx {
    const char *model_dir;
    const char *dspark_dir;
    const char *tok_path;
    const char *serve_host;
    int serve_port;
    int serve_mode;
    const float *h_tok_emb;
    std::vector<int> cli_prompt;
    int max_new;
    int max_seq;
    int spec_k;
    int prefill_chunk;
    int use_graph;
    int do_diag;
    int do_profile;
    pthread_barrier_t host_barrier;
    pthread_barrier_t cmd_barrier;
    pthread_barrier_t step_barrier;
    volatile int cmd;
    volatile int step_abort;
    GenReq req;
    /* Teacher target dump fields (CMD_DUMP_TARGETS) */
    std::string dump_seqs_path;
    std::string dump_sparse_path;
    std::string dump_taps_path;
    int dump_status;
    long long dump_tokens_written;
    float dump_h_lse[NRANKS][B_PREFILL_MAX * 2];
    float dump_h_topv[NRANKS][B_PREFILL_MAX * 128];
    int   dump_h_topi[NRANKS][B_PREFILL_MAX * 128];
    /* Persistent prefix KV cache state (owned by rank 0 between requests) */
    std::vector<int> kv_tokens;
    int dspark_kv_len;
    int kv_high_water;
    ErgoTokenizer tok;
    PeerTable peers;
};

typedef struct { int rank; SharedCtx *ctx; } WorkerArg;

static int tap_index_for_layer(int l) {
    for (int t = 0; t < DS_NTAPS; t++) if (DS_TAP_LAYERS[t] == l) return t;
    return -1;
}

static float ev_ms(cudaEvent_t a, cudaEvent_t b) {
    float ms = 0.0f;
    CUDA_CHECK(cudaEventElapsedTime(&ms, a, b));
    return ms;
}

struct ScratchBufs {
    uint32_t *d_arrive, *d_seq;
    int *d_pos0, *d_ds_params;
    int *d_verify_toks, *d_out_toks, *d_draft_in_toks, *d_prev_tok;
    float *d_x, *d_normed, *d_qkv, *d_ar_sum;
    double *d_ar_sq;
    p2p_t *d_proj0, *d_proj1, *d_ex_local, *d_sh_out_local;
    uint16_t *d_x_bf16, *d_normed_bf16, *d_attn_out_bf16, *d_dense_mid_bf16;
    uint16_t *d_p2p_up, *d_h_full_bf16, *d_sh_full_bf16;
    float *d_r_logits, *d_r_weights;
    int *d_r_ids, *d_n_unique, *d_u_exp, *d_u_cnt, *d_u_pairs;
    int *d_n_c1, *d_c1_exp, *d_c1_pair;
    double *d_sq9;
    float *d_ctx_loc, *d_dx, *d_dqkv_noise, *d_dkv_ctx, *d_dgate, *d_dup;
    uint16_t *d_ctx_full_bf16, *d_dnorm_bf16, *d_dattn_out_bf16, *d_dmid_bf16;
    float *d_logits, *d_step_logits, *d_arg_val;
    int *d_arg_idx;
    float *d_dump_lse, *d_dump_topv;
    int *d_dump_topi;
    uint16_t *d_tap_dump;
    float *d_attn_pm, *d_attn_pl, *d_attn_po;
};

/* Unified Target Forward: fast decode path (B <= B_MAX) + 4-tile/2-tile chunked prefill (B <= 128)! */
static void record_target_forward(
    int rank, cudaStream_t stream, cudaStream_t stream_aux,
    cudaEvent_t ev_fork, cudaEvent_t ev_join, cudaEvent_t ev_tap_done,
    PeerTable peers, const LayerWeights *lw, const DSparkWeights *ds, const float2 *d_rope_cs,
    const float *d_final_norm, const uint16_t *d_lm_head,
    int B, const ScratchBufs &sb, bool do_lm_head, bool lm_last_only,
    uint16_t *d_tap_dump_opt = NULL, bool skip_argmax = false
) {
    bool is_prefill = (B > B_MAX);
    int pairs_stride = is_prefill ? B_PREFILL_MAX : B_MAX;
    int max_u_grid = is_prefill ? ER_EXPERTS : (B * ER_TOP_K);
    int q_blocks = (B + 7) / 8;
    int b_tiles32 = (B + 31) / 32;
    bool tap_pending = false;

    k_embed_norm_batch<<<B, 1024, 0, stream>>>(peers, sb.d_verify_toks, lw[0].attn_norm, sb.d_x, sb.d_normed, sb.d_normed_bf16);

    for (int l = 0; l < ER_LAYERS; l++) {
        const LayerWeights *w = &lw[l];
        bool is_local = ((l + 1) % ER_GLOBAL_EVERY) != 0;
        int tap = tap_index_for_layer(l);
        uint16_t *x_bf16_opt = (tap >= 0) ? sb.d_x_bf16 : NULL;

        /* 1. Attention */
        if (is_prefill) {
            k_bf16_tc_prefill<false, 8, false, false, false><<<dim3(QKV_LOCAL_ROWS / 16, b_tiles32), 256, 0, stream>>>(
                w->wqkv_local, sb.d_normed_bf16, sb.d_qkv, NULL, NULL,
                QKV_LOCAL_ROWS, ER_HIDDEN, B, ER_HIDDEN, QKV_LOCAL_ROWS, NULL, NULL);
            k_qk_norm_rope_kv_batch<<<dim3(Q_LOCAL_HEADS + 2, B), 64, 0, stream>>>(
                sb.d_qkv, 1, B, w->q_norm, w->k_norm, d_rope_cs, w->k_cache, w->v_cache, sb.d_pos0, is_local);
            int n_sp = is_local ? 1 : GQA_SPLITS_PREFILL;
            k_gqa_flash_split<false><<<dim3(q_blocks, n_sp), 1024, 0, stream>>>(
                sb.d_qkv, w->k_cache, w->v_cache, sb.d_attn_out_bf16,
                sb.d_attn_pm, sb.d_attn_pl, sb.d_attn_po, sb.d_pos0, B, is_local, n_sp);
            if (n_sp > 1) {
                k_gqa_flash_merge<<<dim3(Q_LOCAL_HEADS, B), 128, 0, stream>>>(
                    sb.d_attn_pm, sb.d_attn_pl, sb.d_attn_po, sb.d_attn_out_bf16, n_sp);
            }
        } else {
            /* Decode: Split-K=2 wqkv (96 blocks, WPB=8 -> 1.65 ms!), fused into QK-norm/RoPE! */
            k_bf16_tc_splitk<8><<<dim3(QKV_LOCAL_ROWS / 16, 2), 256, 0, stream>>>(
                w->wqkv_local, sb.d_normed_bf16, sb.d_qkv, QKV_LOCAL_ROWS, ER_HIDDEN, B, ER_HIDDEN, 2);
            k_qk_norm_rope_kv_batch<<<dim3(Q_LOCAL_HEADS + 2, B), 64, 0, stream>>>(
                sb.d_qkv, 2, B, w->q_norm, w->k_norm, d_rope_cs, w->k_cache, w->v_cache, sb.d_pos0, is_local);
            if (is_local) {
                k_gqa_decode_local<<<dim3(Q_LOCAL_HEADS, B), 128, 0, stream>>>(
                    sb.d_qkv, w->k_cache, w->v_cache, sb.d_attn_out_bf16, sb.d_pos0);
            } else {
                k_gqa_flash_split<false><<<dim3(1, GQA_SPLITS_GLOBAL), 1024, 0, stream>>>(
                    sb.d_qkv, w->k_cache, w->v_cache, sb.d_attn_out_bf16,
                    sb.d_attn_pm, sb.d_attn_pl, sb.d_attn_po, sb.d_pos0, B, false, GQA_SPLITS_GLOBAL);
                k_gqa_flash_merge<<<dim3(Q_LOCAL_HEADS, B), 128, 0, stream>>>(
                    sb.d_attn_pm, sb.d_attn_pl, sb.d_attn_po, sb.d_attn_out_bf16, GQA_SPLITS_GLOBAL);
            }
        }

        if (is_prefill) {
            k_bf16_tc_prefill<false, 4, false, false, true><<<dim3(ER_HIDDEN / 16, b_tiles32), 128, 0, stream>>>(
                w->wo, sb.d_attn_out_bf16, NULL, NULL, sb.d_proj0,
                ER_HIDDEN, Q_LOCAL_DIM, B, Q_LOCAL_DIM, ER_HIDDEN, NULL, NULL);
        } else {
            k_bf16_tc<false, 4, false, false, true><<<ER_HIDDEN / 16, 128, 0, stream>>>(
                w->wo, sb.d_attn_out_bf16, NULL, NULL, sb.d_proj0,
                ER_HIDDEN, Q_LOCAL_DIM, B, Q_LOCAL_DIM, ER_HIDDEN, NULL, NULL);
        }

        k_p2p_barrier<<<1, 32, 0, stream>>>(rank, sb.d_seq, peers);
        k_ar16_post_res_norm_batch<<<B, 1024, 0, stream>>>(
            rank, peers, 0, w->post_attn_norm, w->post_attn_bg_rg,
            sb.d_x, NULL, w->ffn_norm, sb.d_normed_bf16);

        /* 2. FFN */
        const float *next_nw = (l + 1 < ER_LAYERS) ? lw[l + 1].attn_norm : (do_lm_head ? d_final_norm : NULL);
        if (l == 0) {
            if (is_prefill) {
                k_bf16_tc_prefill<true, 8, false, false, false><<<dim3(DENSE_LOCAL_INTER / 16, b_tiles32), 256, 0, stream>>>(
                    w->dense_up, sb.d_normed_bf16, NULL, sb.d_dense_mid_bf16, NULL,
                    DENSE_LOCAL_INTER, ER_HIDDEN, B, ER_HIDDEN, DENSE_LOCAL_INTER, NULL, NULL);
                k_bf16_tc_prefill<false, 4, false, false, true><<<dim3(ER_HIDDEN / 16, b_tiles32), 128, 0, stream>>>(
                    w->dense_down, sb.d_dense_mid_bf16, NULL, NULL, sb.d_proj1,
                    ER_HIDDEN, DENSE_LOCAL_INTER, B, DENSE_LOCAL_INTER, ER_HIDDEN, NULL, NULL);
            } else {
                k_bf16_tc<true, 8, false, false, false><<<DENSE_LOCAL_INTER / 16, 256, 0, stream>>>(
                    w->dense_up, sb.d_normed_bf16, NULL, sb.d_dense_mid_bf16, NULL,
                    DENSE_LOCAL_INTER, ER_HIDDEN, B, ER_HIDDEN, DENSE_LOCAL_INTER, NULL, NULL);
                k_bf16_tc<false, 4, false, false, true><<<ER_HIDDEN / 16, 128, 0, stream>>>(
                    w->dense_down, sb.d_dense_mid_bf16, NULL, NULL, sb.d_proj1,
                    ER_HIDDEN, DENSE_LOCAL_INTER, B, DENSE_LOCAL_INTER, ER_HIDDEN, NULL, NULL);
            }
            k_p2p_barrier<<<1, 32, 0, stream>>>(rank, sb.d_seq, peers);
            k_ar16_post_res_norm_batch<<<B, 1024, 0, stream>>>(
                rank, peers, 1, w->post_ffn_norm, w->post_ffn_bg_rg,
                sb.d_x, x_bf16_opt, next_nw, sb.d_normed_bf16);
        } else {
            if (is_prefill) {
                k_bf16_tc_prefill<false, 8, false, false, false><<<dim3(ER_EXPERTS / 16, b_tiles32), 256, 0, stream>>>(
                    w->gate_t, sb.d_normed_bf16, sb.d_r_logits, NULL, NULL,
                    ER_EXPERTS, ER_HIDDEN, B, ER_HIDDEN, ER_EXPERTS, NULL, NULL);
                k_route_topk8_batch<<<B, 256, 0, stream>>>(sb.d_r_logits, 1, B, w->router_bias, sb.d_r_ids, sb.d_r_weights);
                k_group_experts<<<1, 256, 0, stream>>>(
                    sb.d_r_ids, B, pairs_stride, sb.d_n_unique, sb.d_u_exp, sb.d_u_cnt, sb.d_u_pairs);
            } else {
                /* Decode: Split-K=8 gate_t (128 blocks) + split c==1 / c>=2 expert grouping! */
                k_bf16_tc_splitk<4><<<dim3(ER_EXPERTS / 16, 8), 128, 0, stream>>>(
                    w->gate_t, sb.d_normed_bf16, sb.d_r_logits, ER_EXPERTS, ER_HIDDEN, B, ER_HIDDEN, 8);
                k_route_topk8_batch<<<B, 256, 0, stream>>>(sb.d_r_logits, 8, B, w->router_bias, sb.d_r_ids, sb.d_r_weights);
                k_group_experts_split<<<1, 256, 0, stream>>>(
                    sb.d_r_ids, B, pairs_stride,
                    sb.d_n_c1, sb.d_c1_exp, sb.d_c1_pair,
                    sb.d_n_unique, sb.d_u_exp, sb.d_u_cnt, sb.d_u_pairs);
            }

            /* MoE Up + Shared Up (overlapped on high-priority stream_aux!) */
#if ER_OVERLAP_AUX
            CUDA_CHECK(cudaEventRecord(ev_fork, stream));
            CUDA_CHECK(cudaStreamWaitEvent(stream_aux, ev_fork, 0));
            cudaStream_t sh_stream = stream_aux;
#else
            cudaStream_t sh_stream = stream;
#endif
            if (is_prefill) {
                k_bf16_tc_prefill<true, 8, false, false, false><<<dim3(SHARED_LOCAL_INTER / 16, b_tiles32), 256, 0, sh_stream>>>(
                    w->shared_up_t, sb.d_normed_bf16, NULL, sb.d_p2p_up + ER_TOP_K * MOE_UP_LOCAL, NULL,
                    SHARED_LOCAL_INTER, ER_HIDDEN, B, ER_HIDDEN, P2P_UP_ELEMS, NULL, NULL);
                k_mx_tc_grouped<true, ER_HIDDEN, 8><<<dim3(MOE_UP_LOCAL / 16, max_u_grid), 256, 0, stream>>>(
                    w->up_proj, w->up_proj_scale, sb.d_n_unique, sb.d_u_exp, sb.d_u_cnt, sb.d_u_pairs, pairs_stride,
                    sb.d_normed_bf16, sb.d_p2p_up, NULL, MOE_UP_LOCAL, NULL, NULL);
            } else {
                k_bf16_tc<true, 8, false, false, false><<<SHARED_LOCAL_INTER / 16, 256, 0, sh_stream>>>(
                    w->shared_up_t, sb.d_normed_bf16, NULL, sb.d_p2p_up + ER_TOP_K * MOE_UP_LOCAL, NULL,
                    SHARED_LOCAL_INTER, ER_HIDDEN, B, ER_HIDDEN, P2P_UP_ELEMS, NULL, NULL);
                k_mx_u2_bf16_cm<true, ER_HIDDEN, 8><<<dim3(MOE_UP_LOCAL / 4, max_u_grid / 2), 256, 0, sh_stream>>>(
                    w->up_proj, w->up_proj_scale, sb.d_n_unique, sb.d_u_exp, sb.d_u_cnt, sb.d_u_pairs, pairs_stride,
                    sb.d_normed_bf16, sb.d_p2p_up, NULL, MOE_UP_LOCAL, NULL, NULL);
                k_mx_u2_bf16_c1<true, ER_HIDDEN, 8><<<dim3(MOE_UP_LOCAL / 4, max_u_grid), 256, 0, stream>>>(
                    w->up_proj, w->up_proj_scale, sb.d_n_c1, sb.d_c1_exp, sb.d_c1_pair,
                    sb.d_normed_bf16, sb.d_p2p_up, NULL, MOE_UP_LOCAL, NULL, NULL);
            }
#if ER_OVERLAP_AUX
            CUDA_CHECK(cudaEventRecord(ev_join, stream_aux));
            CUDA_CHECK(cudaStreamWaitEvent(stream, ev_join, 0));
#endif
            k_p2p_barrier<<<1, 32, 0, stream>>>(rank, sb.d_seq, peers);
            k_gather_up_batch<<<dim3(B, 9), 256, 0, stream>>>(rank, peers, sb.d_h_full_bf16, sb.d_sh_full_bf16, sb.d_sq9);

            /* MoE Down + Shared Down (overlapped on high-priority stream_aux!) */
#if ER_OVERLAP_AUX
            CUDA_CHECK(cudaEventRecord(ev_fork, stream));
            CUDA_CHECK(cudaStreamWaitEvent(stream_aux, ev_fork, 0));
#endif
            if (is_prefill) {
                k_bf16_tc_prefill<false, 8, false, true, true><<<dim3(MOE_DN_LOCAL / 16, b_tiles32), 256, 0, sh_stream>>>(
                    w->shared_down_t, sb.d_sh_full_bf16, NULL, NULL, sb.d_sh_out_local,
                    MOE_DN_LOCAL, ER_SHARED_INTER, B, ER_SHARED_INTER, MOE_DN_LOCAL, w->shared_out_norm, sb.d_sq9);
                k_mx_tc_grouped<false, ER_MOE_INTER, 4><<<dim3(MOE_DN_LOCAL / 16, max_u_grid), 128, 0, stream>>>(
                    w->down_proj, w->down_proj_scale, sb.d_n_unique, sb.d_u_exp, sb.d_u_cnt, sb.d_u_pairs, pairs_stride,
                    sb.d_h_full_bf16, NULL, sb.d_ex_local, MOE_DN_LOCAL, w->expert_out_norm, sb.d_sq9);
            } else {
                k_bf16_tc<false, 8, false, true, true><<<MOE_DN_LOCAL / 16, 256, 0, sh_stream>>>(
                    w->shared_down_t, sb.d_sh_full_bf16, NULL, NULL, sb.d_sh_out_local,
                    MOE_DN_LOCAL, ER_SHARED_INTER, B, ER_SHARED_INTER, MOE_DN_LOCAL, w->shared_out_norm, sb.d_sq9);
                k_mx_u2_bf16_cm<false, ER_MOE_INTER, 4><<<dim3(MOE_DN_LOCAL / 4, max_u_grid / 2), 128, 0, sh_stream>>>(
                    w->down_proj, w->down_proj_scale, sb.d_n_unique, sb.d_u_exp, sb.d_u_cnt, sb.d_u_pairs, pairs_stride,
                    sb.d_h_full_bf16, NULL, sb.d_ex_local, MOE_DN_LOCAL, w->expert_out_norm, sb.d_sq9);
                k_mx_u2_bf16_c1<false, ER_MOE_INTER, 4><<<dim3(MOE_DN_LOCAL / 4, max_u_grid), 128, 0, stream>>>(
                    w->down_proj, w->down_proj_scale, sb.d_n_c1, sb.d_c1_exp, sb.d_c1_pair,
                    sb.d_h_full_bf16, NULL, sb.d_ex_local, MOE_DN_LOCAL, w->expert_out_norm, sb.d_sq9);
            }
#if ER_OVERLAP_AUX
            CUDA_CHECK(cudaEventRecord(ev_join, stream_aux));
            CUDA_CHECK(cudaStreamWaitEvent(stream, ev_join, 0));
#endif
            if (tap_pending) {
                CUDA_CHECK(cudaStreamWaitEvent(stream, ev_tap_done, 0));
                tap_pending = false;
            }
            k_p2p_barrier<<<1, 32, 0, stream>>>(rank, sb.d_seq, peers);
            k_moe_post_res_norm_fused<<<B, 1024, 0, stream>>>(
                rank, peers, sb.d_r_weights, w->post_ffn_norm, w->post_ffn_bg_rg,
                sb.d_x, x_bf16_opt, next_nw, sb.d_normed_bf16);
        }

        if (tap >= 0) {
            if (d_tap_dump_opt != NULL && rank == 0) {
                CUDA_CHECK(cudaMemcpyAsync(
                    d_tap_dump_opt + (size_t)tap * (size_t)B * ER_HIDDEN,
                    sb.d_x_bf16,
                    (size_t)B * ER_HIDDEN * sizeof(uint16_t),
                    cudaMemcpyDeviceToDevice, stream));
            }
#if ER_OVERLAP_AUX
            CUDA_CHECK(cudaEventRecord(ev_fork, stream));
            CUDA_CHECK(cudaStreamWaitEvent(stream_aux, ev_fork, 0));
            cudaStream_t tap_s = stream_aux;
#else
            cudaStream_t tap_s = stream;
#endif
            if (is_prefill) {
                if (tap == 0) {
                    k_bf16_tc_prefill<false, 8, false, false, false><<<dim3(MOE_DN_LOCAL / 16, b_tiles32), 256, 0, tap_s>>>(
                        ds->fc_slice[0], sb.d_x_bf16, sb.d_ctx_loc, NULL, NULL,
                        MOE_DN_LOCAL, ER_HIDDEN, B, ER_HIDDEN, MOE_DN_LOCAL, NULL, NULL);
                } else {
                    k_bf16_tc_prefill<false, 8, true, false, false><<<dim3(MOE_DN_LOCAL / 16, b_tiles32), 256, 0, tap_s>>>(
                        ds->fc_slice[tap], sb.d_x_bf16, sb.d_ctx_loc, NULL, NULL,
                        MOE_DN_LOCAL, ER_HIDDEN, B, ER_HIDDEN, MOE_DN_LOCAL, NULL, NULL);
                }
            } else {
                if (tap == 0) {
                    k_bf16_tc<false, 8, false, false, false><<<MOE_DN_LOCAL / 16, 256, 0, tap_s>>>(
                        ds->fc_slice[0], sb.d_x_bf16, sb.d_ctx_loc, NULL, NULL,
                        MOE_DN_LOCAL, ER_HIDDEN, B, ER_HIDDEN, MOE_DN_LOCAL, NULL, NULL);
                } else {
                    k_bf16_tc<false, 8, true, false, false><<<MOE_DN_LOCAL / 16, 256, 0, tap_s>>>(
                        ds->fc_slice[tap], sb.d_x_bf16, sb.d_ctx_loc, NULL, NULL,
                        MOE_DN_LOCAL, ER_HIDDEN, B, ER_HIDDEN, MOE_DN_LOCAL, NULL, NULL);
                }
            }
#if ER_OVERLAP_AUX
            CUDA_CHECK(cudaEventRecord(ev_tap_done, stream_aux));
            tap_pending = true;
#endif
        }
    }

    if (tap_pending) {
        CUDA_CHECK(cudaStreamWaitEvent(stream, ev_tap_done, 0));
    }

    if (do_lm_head) {
        int lm_B = lm_last_only ? 1 : B;
        const uint16_t *lm_in = lm_last_only ? (sb.d_normed_bf16 + (size_t)(B - 1) * ER_HIDDEN) : sb.d_normed_bf16;
        if (lm_B > B_MAX) {
            k_bf16_tc_prefill<false, 8, false, false, false><<<dim3(VOCAB_LOCAL / 16, (lm_B + 31) / 32), 256, 0, stream>>>(
                d_lm_head, lm_in, sb.d_logits, NULL, NULL,
                VOCAB_LOCAL, ER_HIDDEN, lm_B, ER_HIDDEN, VOCAB_LOCAL, NULL, NULL);
        } else {
            k_bf16_tc<false, 4, false, false, false><<<VOCAB_LOCAL / 16, 128, 0, stream>>>(
                d_lm_head, lm_in, sb.d_logits, NULL, NULL, VOCAB_LOCAL, ER_HIDDEN, lm_B, ER_HIDDEN, VOCAB_LOCAL, NULL, NULL);
        }
        if (!skip_argmax) {
            k_argmax_local_batch<<<lm_B, 256, 0, stream>>>(sb.d_logits, sb.d_arg_val, sb.d_arg_idx, rank * VOCAB_LOCAL);
            k_fused_p2p_argmax16_batch<<<1, 32, 0, stream>>>(rank, sb.d_seq, peers, lm_B, sb.d_out_toks);
        }
    }
}

/* Populate DSpark KV caches from sb.d_ctx_loc[0..chunk-1] (used after each prefill chunk & end-of-turn flush!) */
static void run_dspark_kv_prefill(
    int rank, cudaStream_t stream, PeerTable peers,
    const DSparkWeights *ds, const float2 *d_rope_cs,
    int chunk, int pos_base, const ScratchBufs &sb, int *h_ds_params
) {
    if (chunk <= 0) return;
    h_ds_params[0] = chunk;
    h_ds_params[1] = pos_base;
    h_ds_params[2] = pos_base + chunk;
    CUDA_CHECK(cudaMemcpyAsync(sb.d_ds_params, h_ds_params, 3 * sizeof(int), cudaMemcpyHostToDevice, stream));
    k_p2p_barrier<<<1, 32, 0, stream>>>(rank, sb.d_seq, peers);
    k_gather_ctx_hidden_norm_dyn<<<chunk, 1024, 0, stream>>>(peers, &sb.d_ds_params[0], ds->hidden_norm, sb.d_ctx_full_bf16);

    int b_tiles32 = (chunk + 31) / 32;
    for (int dl = 0; dl < DS_LAYERS; dl++) {
        const DSparkLayer *w = &ds->layers[dl];
        const uint16_t *wkv_local = w->wqkv_local + (size_t)Q_LOCAL_DIM * ER_HIDDEN;
        if (chunk > 8) {
            k_bf16_tc_prefill<false, 8, false, false, false><<<dim3((2 * ER_HEAD_DIM) / 16, b_tiles32), 256, 0, stream>>>(
                wkv_local, sb.d_ctx_full_bf16, sb.d_dkv_ctx, NULL, NULL,
                2 * ER_HEAD_DIM, ER_HIDDEN, chunk, ER_HIDDEN, 2 * ER_HEAD_DIM, NULL, NULL);
        } else {
            k_bf16_tc<false, 8, false, false, false><<<(2 * ER_HEAD_DIM) / 16, 256, 0, stream>>>(
                wkv_local, sb.d_ctx_full_bf16, sb.d_dkv_ctx, NULL, NULL,
                2 * ER_HEAD_DIM, ER_HIDDEN, chunk, ER_HIDDEN, 2 * ER_HEAD_DIM, NULL, NULL);
        }
        k_dspark_ctx_kv_store_dyn<<<dim3(2, chunk), 64, 0, stream>>>(
            sb.d_dkv_ctx, w->k_norm, d_rope_cs, w->k_cache, w->v_cache, &sb.d_ds_params[0], &sb.d_ds_params[1]);
    }
}

/* 100% CUDA-Graphable 5-layer DSpark Draft + K-step Markov head! */
static void record_dspark_draft(
    int rank, cudaStream_t stream, cudaStream_t stream_aux,
    cudaEvent_t ev_fork, cudaEvent_t ev_join,
    PeerTable peers, const DSparkWeights *ds, const float2 *d_rope_cs, const uint16_t *d_lm_head,
    int K, const ScratchBufs &sb
) {
    k_p2p_barrier<<<1, 32, 0, stream>>>(rank, sb.d_seq, peers);
    k_gather_ctx_hidden_norm_dyn<<<B_MAX, 1024, 0, stream>>>(peers, &sb.d_ds_params[0], ds->hidden_norm, sb.d_ctx_full_bf16);
    k_embed_norm_batch<<<DS_BLOCK, 1024, 0, stream>>>(peers, sb.d_draft_in_toks, ds->layers[0].in_norm, sb.d_dx, NULL, sb.d_dnorm_bf16);

    for (int dl = 0; dl < DS_LAYERS; dl++) {
        const DSparkLayer *w = &ds->layers[dl];
        if (dl > 0) {
            k_rms_norm_batch<<<DS_BLOCK, 1024, 0, stream>>>(sb.d_dx, w->in_norm, NULL, sb.d_dnorm_bf16);
        }
        k_bf16_tc<false, 8, false, false, false><<<QKV_LOCAL_ROWS / 16, 256, 0, stream>>>(
            w->wqkv_local, sb.d_dnorm_bf16, sb.d_dqkv_noise, NULL, NULL,
            QKV_LOCAL_ROWS, ER_HIDDEN, DS_BLOCK, ER_HIDDEN, QKV_LOCAL_ROWS, NULL, NULL);

        const uint16_t *wkv_local = w->wqkv_local + (size_t)Q_LOCAL_DIM * ER_HIDDEN;
        k_bf16_tc_dynB<8><<<(2 * ER_HEAD_DIM) / 16, 256, 0, stream>>>(
            wkv_local, sb.d_ctx_full_bf16, sb.d_dkv_ctx,
            2 * ER_HEAD_DIM, ER_HIDDEN, &sb.d_ds_params[0], ER_HIDDEN, 2 * ER_HEAD_DIM);
        k_dspark_ctx_kv_store_dyn<<<dim3(2, B_MAX), 64, 0, stream>>>(
            sb.d_dkv_ctx, w->k_norm, d_rope_cs, w->k_cache, w->v_cache, &sb.d_ds_params[0], &sb.d_ds_params[1]);

        k_dspark_noise_qk_rope_dyn<<<dim3(Q_LOCAL_HEADS + 1, DS_BLOCK), 64, 0, stream>>>(
            sb.d_dqkv_noise, w->q_norm, w->k_norm, d_rope_cs, &sb.d_ds_params[2]);
        k_gqa_flash_split<true><<<dim3(1, DS_GQA_SPLITS), 1024, 0, stream>>>(
            sb.d_dqkv_noise, w->k_cache, w->v_cache, sb.d_dattn_out_bf16,
            sb.d_attn_pm, sb.d_attn_pl, sb.d_attn_po, &sb.d_ds_params[2], DS_BLOCK, false, DS_GQA_SPLITS);
        k_gqa_flash_merge<<<dim3(Q_LOCAL_HEADS, DS_BLOCK), 128, 0, stream>>>(
            sb.d_attn_pm, sb.d_attn_pl, sb.d_attn_po, sb.d_dattn_out_bf16, DS_GQA_SPLITS);

        k_bf16_tc<false, 4, false, false, true><<<ER_HIDDEN / 16, 128, 0, stream>>>(
            w->wo, sb.d_dattn_out_bf16, NULL, NULL, sb.d_proj0,
            ER_HIDDEN, Q_LOCAL_DIM, DS_BLOCK, Q_LOCAL_DIM, ER_HIDDEN, NULL, NULL);
        k_p2p_barrier<<<1, 32, 0, stream>>>(rank, sb.d_seq, peers);
        k_ar16_qwen_fused<<<DS_BLOCK, 1024, 0, stream>>>(rank, peers, 0, sb.d_dx, w->post_norm, sb.d_dnorm_bf16);

#if ER_OVERLAP_AUX
        CUDA_CHECK(cudaEventRecord(ev_fork, stream));
        CUDA_CHECK(cudaStreamWaitEvent(stream_aux, ev_fork, 0));
        k_bf16_tc<false, 8, false, false, false><<<DS_LOCAL_INTER / 16, 256, 0, stream_aux>>>(
            w->wup, sb.d_dnorm_bf16, sb.d_dup, NULL, NULL,
            DS_LOCAL_INTER, ER_HIDDEN, DS_BLOCK, ER_HIDDEN, DS_LOCAL_INTER, NULL, NULL);
        k_bf16_tc<false, 8, false, false, false><<<DS_LOCAL_INTER / 16, 256, 0, stream>>>(
            w->wgate, sb.d_dnorm_bf16, sb.d_dgate, NULL, NULL,
            DS_LOCAL_INTER, ER_HIDDEN, DS_BLOCK, ER_HIDDEN, DS_LOCAL_INTER, NULL, NULL);
        CUDA_CHECK(cudaEventRecord(ev_join, stream_aux));
        CUDA_CHECK(cudaStreamWaitEvent(stream, ev_join, 0));
#else
        k_bf16_tc<false, 8, false, false, false><<<DS_LOCAL_INTER / 16, 256, 0, stream>>>(
            w->wgate, sb.d_dnorm_bf16, sb.d_dgate, NULL, NULL,
            DS_LOCAL_INTER, ER_HIDDEN, DS_BLOCK, ER_HIDDEN, DS_LOCAL_INTER, NULL, NULL);
        k_bf16_tc<false, 8, false, false, false><<<DS_LOCAL_INTER / 16, 256, 0, stream>>>(
            w->wup, sb.d_dnorm_bf16, sb.d_dup, NULL, NULL,
            DS_LOCAL_INTER, ER_HIDDEN, DS_BLOCK, ER_HIDDEN, DS_LOCAL_INTER, NULL, NULL);
#endif
        k_silu_mul_bf16_batch<<<DS_BLOCK, DS_LOCAL_INTER, 0, stream>>>(sb.d_dgate, sb.d_dup, sb.d_dmid_bf16);
        k_bf16_tc<false, 4, false, false, true><<<ER_HIDDEN / 16, 128, 0, stream>>>(
            w->wdown, sb.d_dmid_bf16, NULL, NULL, sb.d_proj1,
            ER_HIDDEN, DS_LOCAL_INTER, DS_BLOCK, DS_LOCAL_INTER, ER_HIDDEN, NULL, NULL);
        k_p2p_barrier<<<1, 32, 0, stream>>>(rank, sb.d_seq, peers);
        k_ar16_qwen_fused<<<DS_BLOCK, 1024, 0, stream>>>(
            rank, peers, 1, sb.d_dx, (dl == DS_LAYERS - 1) ? ds->norm : NULL, (dl == DS_LAYERS - 1) ? sb.d_dnorm_bf16 : NULL);
    }

    k_bf16_tc<false, 4, false, false, false><<<VOCAB_LOCAL / 16, 128, 0, stream>>>(
        d_lm_head, sb.d_dnorm_bf16, sb.d_logits, NULL, NULL,
        VOCAB_LOCAL, ER_HIDDEN, K, ER_HIDDEN, VOCAB_LOCAL, NULL, NULL);

    for (int m = 0; m < K; m++) {
        k_markov_add_bias<<<(VOCAB_LOCAL + 7) / 8, 256, 0, stream>>>(
            peers, sb.d_prev_tok, ds->markov_w2, sb.d_logits + (size_t)m * VOCAB_LOCAL, sb.d_step_logits);
        k_argmax_local_batch<<<1, 256, 0, stream>>>(sb.d_step_logits, sb.d_arg_val + m, sb.d_arg_idx + m, rank * VOCAB_LOCAL);
        k_p2p_argmax16_markov<<<1, 32, 0, stream>>>(rank, sb.d_seq, peers, m, sb.d_prev_tok, sb.d_verify_toks + (m + 1));
    }
}

/* Distortion-free async CUDA event profiler for v2 decode verify pass */
static void run_profile_target(
    int rank, cudaStream_t stream, cudaStream_t stream_aux,
    cudaEvent_t ev_fork, cudaEvent_t ev_join,
    PeerTable peers, const LayerWeights *lw, const DSparkWeights *ds, const float2 *d_rope_cs,
    const float *d_final_norm, const uint16_t *d_lm_head,
    int B, const ScratchBufs &sb, ProfileStats *ps
) {
    cudaEvent_t ev_emb[2], ev_l[ER_LAYERS][16], ev_tap[DS_NTAPS][2], ev_lm[3];
    int *h_nu = NULL, *h_cnt = NULL;
    if (rank == 0) {
        CUDA_CHECK(cudaEventCreate(&ev_emb[0])); CUDA_CHECK(cudaEventCreate(&ev_emb[1]));
        for (int l = 0; l < ER_LAYERS; l++)
            for (int i = 0; i < 16; i++) CUDA_CHECK(cudaEventCreate(&ev_l[l][i]));
        for (int t = 0; t < DS_NTAPS; t++) {
            CUDA_CHECK(cudaEventCreate(&ev_tap[t][0])); CUDA_CHECK(cudaEventCreate(&ev_tap[t][1]));
        }
        for (int i = 0; i < 3; i++) CUDA_CHECK(cudaEventCreate(&ev_lm[i]));
        h_nu = (int *)calloc(ER_LAYERS, sizeof(int));
        h_cnt = (int *)calloc((size_t)ER_LAYERS * ER_EXPERTS, sizeof(int));
    }
    #define REC(e) do { if (rank == 0) CUDA_CHECK(cudaEventRecord((e), stream)); } while (0)

    REC(ev_emb[0]);
    k_embed_norm_batch<<<B, 1024, 0, stream>>>(peers, sb.d_verify_toks, lw[0].attn_norm, sb.d_x, sb.d_normed, sb.d_normed_bf16);
    REC(ev_emb[1]);

    for (int l = 0; l < ER_LAYERS; l++) {
        const LayerWeights *w = &lw[l];
        bool is_local = ((l + 1) % ER_GLOBAL_EVERY) != 0;
        int tap = tap_index_for_layer(l);
        uint16_t *x_bf16_opt = (tap >= 0) ? sb.d_x_bf16 : NULL;

        REC(ev_l[l][0]);
        k_bf16_tc_splitk<8><<<dim3(QKV_LOCAL_ROWS / 16, 2), 256, 0, stream>>>(
            w->wqkv_local, sb.d_normed_bf16, sb.d_qkv, QKV_LOCAL_ROWS, ER_HIDDEN, B, ER_HIDDEN, 2);
        REC(ev_l[l][1]);
        k_qk_norm_rope_kv_batch<<<dim3(Q_LOCAL_HEADS + 2, B), 64, 0, stream>>>(
            sb.d_qkv, 2, B, w->q_norm, w->k_norm, d_rope_cs, w->k_cache, w->v_cache, sb.d_pos0, is_local);
        REC(ev_l[l][2]);
        if (is_local) {
            k_gqa_decode_local<<<dim3(Q_LOCAL_HEADS, B), 128, 0, stream>>>(
                sb.d_qkv, w->k_cache, w->v_cache, sb.d_attn_out_bf16, sb.d_pos0);
        } else {
            k_gqa_flash_split<false><<<dim3(1, GQA_SPLITS_GLOBAL), 1024, 0, stream>>>(
                sb.d_qkv, w->k_cache, w->v_cache, sb.d_attn_out_bf16,
                sb.d_attn_pm, sb.d_attn_pl, sb.d_attn_po, sb.d_pos0, B, false, GQA_SPLITS_GLOBAL);
            k_gqa_flash_merge<<<dim3(Q_LOCAL_HEADS, B), 128, 0, stream>>>(
                sb.d_attn_pm, sb.d_attn_pl, sb.d_attn_po, sb.d_attn_out_bf16, GQA_SPLITS_GLOBAL);
        }
        REC(ev_l[l][3]);
        k_bf16_tc<false, 4, false, false, true><<<ER_HIDDEN / 16, 128, 0, stream>>>(
            w->wo, sb.d_attn_out_bf16, NULL, NULL, sb.d_proj0,
            ER_HIDDEN, Q_LOCAL_DIM, B, Q_LOCAL_DIM, ER_HIDDEN, NULL, NULL);
        REC(ev_l[l][4]);
        k_p2p_barrier<<<1, 32, 0, stream>>>(rank, sb.d_seq, peers);
        REC(ev_l[l][5]);
        k_ar16_post_res_norm_batch<<<B, 1024, 0, stream>>>(
            rank, peers, 0, w->post_attn_norm, w->post_attn_bg_rg,
            sb.d_x, NULL, w->ffn_norm, sb.d_normed_bf16);
        REC(ev_l[l][6]);

        const float *next_nw = (l + 1 < ER_LAYERS) ? lw[l + 1].attn_norm : d_final_norm;
        if (l == 0) {
            k_bf16_tc<true, 8, false, false, false><<<DENSE_LOCAL_INTER / 16, 256, 0, stream>>>(
                w->dense_up, sb.d_normed_bf16, NULL, sb.d_dense_mid_bf16, NULL,
                DENSE_LOCAL_INTER, ER_HIDDEN, B, ER_HIDDEN, DENSE_LOCAL_INTER, NULL, NULL);
            k_bf16_tc<false, 4, false, false, true><<<ER_HIDDEN / 16, 128, 0, stream>>>(
                w->dense_down, sb.d_dense_mid_bf16, NULL, NULL, sb.d_proj1,
                ER_HIDDEN, DENSE_LOCAL_INTER, B, DENSE_LOCAL_INTER, ER_HIDDEN, NULL, NULL);
            k_p2p_barrier<<<1, 32, 0, stream>>>(rank, sb.d_seq, peers);
            k_ar16_post_res_norm_batch<<<B, 1024, 0, stream>>>(
                rank, peers, 1, w->post_ffn_norm, w->post_ffn_bg_rg,
                sb.d_x, x_bf16_opt, next_nw, sb.d_normed_bf16);
            REC(ev_l[l][7]);
        } else {
            k_bf16_tc_splitk<4><<<dim3(ER_EXPERTS / 16, 8), 128, 0, stream>>>(
                w->gate_t, sb.d_normed_bf16, sb.d_r_logits, ER_EXPERTS, ER_HIDDEN, B, ER_HIDDEN, 8);
            k_route_topk8_batch<<<B, 256, 0, stream>>>(sb.d_r_logits, 8, B, w->router_bias, sb.d_r_ids, sb.d_r_weights);
            k_group_experts_split<<<1, 256, 0, stream>>>(
                sb.d_r_ids, B, B_MAX,
                sb.d_n_c1, sb.d_c1_exp, sb.d_c1_pair,
                sb.d_n_unique, sb.d_u_exp, sb.d_u_cnt, sb.d_u_pairs);
            REC(ev_l[l][7]);
#if ER_OVERLAP_AUX
            CUDA_CHECK(cudaEventRecord(ev_fork, stream));
            CUDA_CHECK(cudaStreamWaitEvent(stream_aux, ev_fork, 0));
            k_bf16_tc<true, 8, false, false, false><<<SHARED_LOCAL_INTER / 16, 256, 0, stream_aux>>>(
                w->shared_up_t, sb.d_normed_bf16, NULL, sb.d_p2p_up + ER_TOP_K * MOE_UP_LOCAL, NULL,
                SHARED_LOCAL_INTER, ER_HIDDEN, B, ER_HIDDEN, P2P_UP_ELEMS, NULL, NULL);
            k_mx_u2_bf16_cm<true, ER_HIDDEN, 8><<<dim3(MOE_UP_LOCAL / 4, (B * ER_TOP_K) / 2), 256, 0, stream_aux>>>(
                w->up_proj, w->up_proj_scale, sb.d_n_unique, sb.d_u_exp, sb.d_u_cnt, sb.d_u_pairs, B_MAX,
                sb.d_normed_bf16, sb.d_p2p_up, NULL, MOE_UP_LOCAL, NULL, NULL);
#endif
            k_mx_u2_bf16_c1<true, ER_HIDDEN, 8><<<dim3(MOE_UP_LOCAL / 4, B * ER_TOP_K), 256, 0, stream>>>(
                w->up_proj, w->up_proj_scale, sb.d_n_c1, sb.d_c1_exp, sb.d_c1_pair,
                sb.d_normed_bf16, sb.d_p2p_up, NULL, MOE_UP_LOCAL, NULL, NULL);
            REC(ev_l[l][8]);
#if ER_OVERLAP_AUX
            CUDA_CHECK(cudaEventRecord(ev_join, stream_aux));
            CUDA_CHECK(cudaStreamWaitEvent(stream, ev_join, 0));
#else
            k_mx_u2_bf16_cm<true, ER_HIDDEN, 8><<<dim3(MOE_UP_LOCAL / 4, (B * ER_TOP_K) / 2), 256, 0, stream>>>(
                w->up_proj, w->up_proj_scale, sb.d_n_unique, sb.d_u_exp, sb.d_u_cnt, sb.d_u_pairs, B_MAX,
                sb.d_normed_bf16, sb.d_p2p_up, NULL, MOE_UP_LOCAL, NULL, NULL);
            k_bf16_tc<true, 8, false, false, false><<<SHARED_LOCAL_INTER / 16, 256, 0, stream>>>(
                w->shared_up_t, sb.d_normed_bf16, NULL, sb.d_p2p_up + ER_TOP_K * MOE_UP_LOCAL, NULL,
                SHARED_LOCAL_INTER, ER_HIDDEN, B, ER_HIDDEN, P2P_UP_ELEMS, NULL, NULL);
#endif
            REC(ev_l[l][9]);
            k_p2p_barrier<<<1, 32, 0, stream>>>(rank, sb.d_seq, peers);
            REC(ev_l[l][10]);
            k_gather_up_batch<<<dim3(B, 9), 256, 0, stream>>>(rank, peers, sb.d_h_full_bf16, sb.d_sh_full_bf16, sb.d_sq9);
            REC(ev_l[l][11]);
#if ER_OVERLAP_AUX
            CUDA_CHECK(cudaEventRecord(ev_fork, stream));
            CUDA_CHECK(cudaStreamWaitEvent(stream_aux, ev_fork, 0));
            k_bf16_tc<false, 8, false, true, true><<<MOE_DN_LOCAL / 16, 256, 0, stream_aux>>>(
                w->shared_down_t, sb.d_sh_full_bf16, NULL, NULL, sb.d_sh_out_local,
                MOE_DN_LOCAL, ER_SHARED_INTER, B, ER_SHARED_INTER, MOE_DN_LOCAL, w->shared_out_norm, sb.d_sq9);
            k_mx_u2_bf16_cm<false, ER_MOE_INTER, 4><<<dim3(MOE_DN_LOCAL / 4, (B * ER_TOP_K) / 2), 128, 0, stream_aux>>>(
                w->down_proj, w->down_proj_scale, sb.d_n_unique, sb.d_u_exp, sb.d_u_cnt, sb.d_u_pairs, B_MAX,
                sb.d_h_full_bf16, NULL, sb.d_ex_local, MOE_DN_LOCAL, w->expert_out_norm, sb.d_sq9);
#endif
            k_mx_u2_bf16_c1<false, ER_MOE_INTER, 4><<<dim3(MOE_DN_LOCAL / 4, B * ER_TOP_K), 128, 0, stream>>>(
                w->down_proj, w->down_proj_scale, sb.d_n_c1, sb.d_c1_exp, sb.d_c1_pair,
                sb.d_h_full_bf16, NULL, sb.d_ex_local, MOE_DN_LOCAL, w->expert_out_norm, sb.d_sq9);
            REC(ev_l[l][12]);
#if ER_OVERLAP_AUX
            CUDA_CHECK(cudaEventRecord(ev_join, stream_aux));
            CUDA_CHECK(cudaStreamWaitEvent(stream, ev_join, 0));
#else
            k_mx_u2_bf16_cm<false, ER_MOE_INTER, 4><<<dim3(MOE_DN_LOCAL / 4, (B * ER_TOP_K) / 2), 128, 0, stream>>>(
                w->down_proj, w->down_proj_scale, sb.d_n_unique, sb.d_u_exp, sb.d_u_cnt, sb.d_u_pairs, B_MAX,
                sb.d_h_full_bf16, NULL, sb.d_ex_local, MOE_DN_LOCAL, w->expert_out_norm, sb.d_sq9);
            k_bf16_tc<false, 8, false, true, true><<<MOE_DN_LOCAL / 16, 256, 0, stream>>>(
                w->shared_down_t, sb.d_sh_full_bf16, NULL, NULL, sb.d_sh_out_local,
                MOE_DN_LOCAL, ER_SHARED_INTER, B, ER_SHARED_INTER, MOE_DN_LOCAL, w->shared_out_norm, sb.d_sq9);
#endif
            REC(ev_l[l][13]);
            k_p2p_barrier<<<1, 32, 0, stream>>>(rank, sb.d_seq, peers);
            REC(ev_l[l][14]);
            k_moe_post_res_norm_fused<<<B, 1024, 0, stream>>>(
                rank, peers, sb.d_r_weights, w->post_ffn_norm, w->post_ffn_bg_rg,
                sb.d_x, x_bf16_opt, next_nw, sb.d_normed_bf16);
            REC(ev_l[l][15]);
            if (rank == 0) {
                CUDA_CHECK(cudaMemcpyAsync(&h_nu[l], sb.d_n_unique, sizeof(int), cudaMemcpyDeviceToHost, stream));
                CUDA_CHECK(cudaMemcpyAsync(&h_cnt[(size_t)l * ER_EXPERTS], sb.d_u_cnt, (size_t)B * ER_TOP_K * sizeof(int), cudaMemcpyDeviceToHost, stream));
            }
        }
        if (tap >= 0) {
            REC(ev_tap[tap][0]);
            if (tap == 0) {
                k_bf16_tc<false, 8, false, false, false><<<MOE_DN_LOCAL / 16, 256, 0, stream>>>(
                    ds->fc_slice[0], sb.d_x_bf16, sb.d_ctx_loc, NULL, NULL, MOE_DN_LOCAL, ER_HIDDEN, B, ER_HIDDEN, MOE_DN_LOCAL, NULL, NULL);
            } else {
                k_bf16_tc<false, 8, true, false, false><<<MOE_DN_LOCAL / 16, 256, 0, stream>>>(
                    ds->fc_slice[tap], sb.d_x_bf16, sb.d_ctx_loc, NULL, NULL, MOE_DN_LOCAL, ER_HIDDEN, B, ER_HIDDEN, MOE_DN_LOCAL, NULL, NULL);
            }
            REC(ev_tap[tap][1]);
        }
    }

    REC(ev_lm[0]);
    k_bf16_tc<false, 4, false, false, false><<<VOCAB_LOCAL / 16, 128, 0, stream>>>(
        d_lm_head, sb.d_normed_bf16, sb.d_logits, NULL, NULL, VOCAB_LOCAL, ER_HIDDEN, B, ER_HIDDEN, VOCAB_LOCAL, NULL, NULL);
    REC(ev_lm[1]);
    k_argmax_local_batch<<<B, 256, 0, stream>>>(sb.d_logits, sb.d_arg_val, sb.d_arg_idx, rank * VOCAB_LOCAL);
    k_fused_p2p_argmax16_batch<<<1, 32, 0, stream>>>(rank, sb.d_seq, peers, B, sb.d_out_toks);
    REC(ev_lm[2]);

    CUDA_CHECK(cudaStreamSynchronize(stream));
    if (rank == 0) {
        ps->embed += ev_ms(ev_emb[0], ev_emb[1]);
        for (int l = 0; l < ER_LAYERS; l++) {
            bool is_local = ((l + 1) % ER_GLOBAL_EVERY) != 0;
            ps->wqkv += ev_ms(ev_l[l][0], ev_l[l][1]);
            ps->qk_rope += ev_ms(ev_l[l][1], ev_l[l][2]);
            if (is_local) ps->gqa_local += ev_ms(ev_l[l][2], ev_l[l][3]); else ps->gqa_global += ev_ms(ev_l[l][2], ev_l[l][3]);
            ps->wo += ev_ms(ev_l[l][3], ev_l[l][4]);
            ps->attn_bar += ev_ms(ev_l[l][4], ev_l[l][5]);
            ps->attn_ar16 += ev_ms(ev_l[l][5], ev_l[l][6]);
            if (l == 0) {
                ps->l0_dense += ev_ms(ev_l[l][6], ev_l[l][7]);
            } else {
                ps->moe_gate += ev_ms(ev_l[l][6], ev_l[l][7]);
                ps->moe_up_mx += ev_ms(ev_l[l][7], ev_l[l][8]);
                ps->shared_up += ev_ms(ev_l[l][8], ev_l[l][9]);
                ps->moe_up_bar += ev_ms(ev_l[l][9], ev_l[l][10]);
                ps->moe_gather += ev_ms(ev_l[l][10], ev_l[l][11]);
                ps->moe_dn_mx += ev_ms(ev_l[l][11], ev_l[l][12]);
                ps->shared_dn += ev_ms(ev_l[l][12], ev_l[l][13]);
                ps->moe_dn_bar += ev_ms(ev_l[l][13], ev_l[l][14]);
                ps->moe_combine += ev_ms(ev_l[l][14], ev_l[l][15]);
                ps->unique_sum += h_nu[l];
                for (int u = 0; u < h_nu[l]; u++) {
                    int c = h_cnt[(size_t)l * ER_EXPERTS + u]; if (c > 9) c = 9;
                    ps->cnt_hist[c]++;
                }
            }
        }
        for (int t = 0; t < DS_NTAPS; t++) ps->fc_taps += ev_ms(ev_tap[t][0], ev_tap[t][1]);
        ps->lm_head += ev_ms(ev_lm[0], ev_lm[1]);
        ps->argmax_p2p += ev_ms(ev_lm[1], ev_lm[2]);
        CUDA_CHECK(cudaEventDestroy(ev_emb[0])); CUDA_CHECK(cudaEventDestroy(ev_emb[1]));
        for (int l = 0; l < ER_LAYERS; l++)
            for (int i = 0; i < 16; i++) CUDA_CHECK(cudaEventDestroy(ev_l[l][i]));
        for (int t = 0; t < DS_NTAPS; t++) {
            CUDA_CHECK(cudaEventDestroy(ev_tap[t][0])); CUDA_CHECK(cudaEventDestroy(ev_tap[t][1]));
        }
        for (int i = 0; i < 3; i++) CUDA_CHECK(cudaEventDestroy(ev_lm[i]));
        free(h_nu); free(h_cnt);
    }
    #undef REC
}

/* ---- Execute ONE generation request across all 16 GPUs in lockstep ------- */
static void execute_generation(
    int rank, SharedCtx *ctx, cudaStream_t stream, cudaStream_t stream_aux,
    cudaEvent_t ev_fork, cudaEvent_t ev_join, cudaEvent_t ev_tap_done,
    PeerTable peers, const LayerWeights *lw, const DSparkWeights *ds, const float2 *d_rope_cs,
    const float *d_final_norm, const uint16_t *d_lm_head,
    const ScratchBufs &sb, cudaGraphExec_t verify_exec, cudaGraphExec_t dspark_exec,
    int *h_tok_buf, int *h_ver_buf, int *h_draft_buf, int *h_pos_buf, int *h_ds_params
) {
    GenReq &req = ctx->req;
    int K = ctx->spec_k;
    int B_VER = K + 1;
    int max_seq = ctx->max_seq;
    int n_prompt = req.n_prompt;
    int cached = req.cached_prefix;
    int pchunk = ctx->prefill_chunk;
    if (pchunk < 8) pchunk = 8;
    if (pchunk > B_PREFILL_MAX) pchunk = B_PREFILL_MAX;

    /* 1. Chunked Batched Prefill over uncached suffix [cached .. n_prompt - 1] */
    double t_prefill0 = now_sec();
    int first_tok = 0;
    for (int p0 = cached; p0 < n_prompt; p0 += pchunk) {
        int chunk = (n_prompt - p0 < pchunk) ? (n_prompt - p0) : pchunk;
        bool is_last = (p0 + chunk == n_prompt);
        for (int j = 0; j < chunk; j++) h_ver_buf[j] = req.prompt[p0 + j];
        *h_pos_buf = p0;
        CUDA_CHECK(cudaMemcpyAsync(sb.d_verify_toks, h_ver_buf, (size_t)chunk * sizeof(int), cudaMemcpyHostToDevice, stream));
        CUDA_CHECK(cudaMemcpyAsync(sb.d_pos0, h_pos_buf, sizeof(int), cudaMemcpyHostToDevice, stream));

        record_target_forward(
            rank, stream, stream_aux, ev_fork, ev_join, ev_tap_done,
            peers, lw, ds, d_rope_cs, d_final_norm, d_lm_head,
            chunk, sb, is_last, true
        );
        /* Immediately populate DSpark KV cache for this chunk! */
        run_dspark_kv_prefill(rank, stream, peers, ds, d_rope_cs, chunk, p0, sb, h_ds_params);

        if (is_last) {
            CUDA_CHECK(cudaMemcpyAsync(h_tok_buf, sb.d_out_toks, sizeof(int), cudaMemcpyDeviceToHost, stream));
            CUDA_CHECK(cudaStreamSynchronize(stream));
            first_tok = h_tok_buf[0];
        } else {
            CUDA_CHECK(cudaStreamSynchronize(stream));
        }
    }

    double t_gen0 = now_sec();
    double prefill_ms = (t_gen0 - t_prefill0) * 1000.0;
    int generated = 0;
    bool stopped = false;

    if (rank == 0) {
        req.out_tokens.clear();
        req.out_tokens.push_back(first_tok);
        if (req.cli_print) {
            printf("TOKEN %d %.4f\n", first_tok, t_gen0 - t_prefill0);
            fflush(stdout);
        }
        if (req.sse) {
            req.sse->emit_initial_role();
            if (req.sse->on_token(first_tok, ctx->tok)) stopped = true;
        }
    }
    generated = 1;
    if (first_tok == ER_EOS_TOKEN || first_tok == ER_CTRL100_TOKEN) stopped = true;
    if (rank == 0) ctx->step_abort = stopped ? 1 : 0;
    pthread_barrier_wait(&ctx->step_barrier);
    if (ctx->step_abort) stopped = true;

    /* 2. Lossless Graphed DSpark Speculative Decode Loop */
    int start = n_prompt;
    int anchor_tok = first_tok;
    int n_ctx_new = 0; /* Prefill already populated DSpark KV for 0..n_prompt-1! */
    int ctx_pos_base = n_prompt;
    int cycles = 0;
    int total_accepted_draft = 0;
    double sum_draft_ms = 0.0, sum_verify_ms = 0.0, sum_cycle_ms = 0.0;
    int high_water = n_prompt;
    ProfileStats pstats;
    memset(&pstats, 0, sizeof(pstats));
    int prof_cycles = 0;

    while (!stopped && generated < req.max_new && start + B_VER <= max_seq) {
        double tc0 = now_sec();

        h_draft_buf[0] = anchor_tok;
        for (int m = 1; m < DS_BLOCK; m++) h_draft_buf[m] = DS_MASK_TOK;
        *h_pos_buf = start;
        h_ds_params[0] = n_ctx_new;
        h_ds_params[1] = ctx_pos_base;
        h_ds_params[2] = start;

        CUDA_CHECK(cudaMemcpyAsync(sb.d_draft_in_toks, h_draft_buf, DS_BLOCK * sizeof(int), cudaMemcpyHostToDevice, stream));
        CUDA_CHECK(cudaMemcpyAsync(sb.d_prev_tok, h_draft_buf, sizeof(int), cudaMemcpyHostToDevice, stream));
        CUDA_CHECK(cudaMemcpyAsync(sb.d_verify_toks, h_draft_buf, sizeof(int), cudaMemcpyHostToDevice, stream));
        CUDA_CHECK(cudaMemcpyAsync(sb.d_pos0, h_pos_buf, sizeof(int), cudaMemcpyHostToDevice, stream));
        CUDA_CHECK(cudaMemcpyAsync(sb.d_ds_params, h_ds_params, 3 * sizeof(int), cudaMemcpyHostToDevice, stream));

        if (dspark_exec) {
            CUDA_CHECK(cudaGraphLaunch(dspark_exec, stream));
        } else {
            record_dspark_draft(rank, stream, stream_aux, ev_fork, ev_join, peers, ds, d_rope_cs, d_lm_head, K, sb);
        }

        double tc1 = tc0;
        if (ctx->do_diag) {
            CUDA_CHECK(cudaStreamSynchronize(stream));
            tc1 = now_sec();
            sum_draft_ms += (tc1 - tc0) * 1000.0;
        }

        if (ctx->do_profile && cycles >= 2 && cycles < 7) {
            run_profile_target(
                rank, stream, stream_aux, ev_fork, ev_join,
                peers, lw, ds, d_rope_cs, d_final_norm, d_lm_head, B_VER, sb, &pstats
            );
            prof_cycles++;
        } else if (verify_exec) {
            CUDA_CHECK(cudaGraphLaunch(verify_exec, stream));
        } else {
            record_target_forward(
                rank, stream, stream_aux, ev_fork, ev_join, ev_tap_done,
                peers, lw, ds, d_rope_cs, d_final_norm, d_lm_head, B_VER, sb, true, false
            );
        }
        if (start + B_VER > high_water) high_water = start + B_VER;

        CUDA_CHECK(cudaMemcpyAsync(h_ver_buf, sb.d_verify_toks, (size_t)B_VER * sizeof(int), cudaMemcpyDeviceToHost, stream));
        CUDA_CHECK(cudaMemcpyAsync(h_tok_buf, sb.d_out_toks, (size_t)B_VER * sizeof(int), cudaMemcpyDeviceToHost, stream));
        CUDA_CHECK(cudaStreamSynchronize(stream));
        double tc2 = now_sec();
        if (ctx->do_diag) sum_verify_ms += (tc2 - tc1) * 1000.0;
        sum_cycle_ms += (tc2 - tc0) * 1000.0;

        int acc = 0;
        while (acc < K && h_tok_buf[acc] == h_ver_buf[acc + 1]) acc++;
        int emitted = acc + 1;
        cycles++;
        total_accepted_draft += acc;

        double dt_per = (tc2 - tc0) / (double)emitted;
        for (int i = 0; i < acc && generated < req.max_new; i++) {
            int tk = h_ver_buf[i + 1];
            if (rank == 0) {
                req.out_tokens.push_back(tk);
                if (req.cli_print) { printf("TOKEN %d %.4f\n", tk, dt_per); fflush(stdout); }
                if (req.sse && req.sse->on_token(tk, ctx->tok)) stopped = true;
            }
            generated++;
            if (tk == ER_EOS_TOKEN || tk == ER_CTRL100_TOKEN) { stopped = true; break; }
            if (stopped) break;
        }
        int bonus = h_tok_buf[acc];
        if (!stopped && generated < req.max_new) {
            if (rank == 0) {
                req.out_tokens.push_back(bonus);
                if (req.cli_print) { printf("TOKEN %d %.4f\n", bonus, dt_per); fflush(stdout); }
                if (req.sse && req.sse->on_token(bonus, ctx->tok)) stopped = true;
            }
            generated++;
            if (bonus == ER_EOS_TOKEN || bonus == ER_CTRL100_TOKEN) stopped = true;
        }

        ctx_pos_base = start;
        n_ctx_new = acc + 1;
        start += acc + 1;
        anchor_tok = bonus;

        if (req.sse) {
            if (rank == 0) ctx->step_abort = stopped ? 1 : 0;
            pthread_barrier_wait(&ctx->step_barrier);
            if (ctx->step_abort) stopped = true;
        }
    }

    /* Flush any trailing verified tokens into DSpark KV cache so Turn 2 gets 100% prefix hit! */
    if (n_ctx_new > 0) {
        run_dspark_kv_prefill(rank, stream, peers, ds, d_rope_cs, n_ctx_new, ctx_pos_base, sb, h_ds_params);
        CUDA_CHECK(cudaStreamSynchronize(stream));
    }

    double t_end = now_sec();
    double decode_s = t_end - t_gen0;
    double decode_tok_s = (generated > 1 && decode_s > 0.0) ? ((double)(generated - 1) / decode_s) : 0.0;
    double avg_acc = cycles > 0 ? (double)total_accepted_draft / (double)cycles : 0.0;
    double avg_emit = cycles > 0 ? (double)(generated - 1) / (double)cycles : 0.0;
    double avg_cyc_ms = cycles > 0 ? sum_cycle_ms / (double)cycles : 0.0;

    if (rank == 0) {
        req.prefill_ms = prefill_ms;
        req.decode_ms = decode_s * 1000.0;
        req.decode_tok_s = decode_tok_s;
        req.avg_accept = avg_acc;
        req.generated = generated;
        if (req.sse && !req.sse->all_tools.empty() && stopped) req.finish_reason = "tool_calls";
        else if (stopped) req.finish_reason = "stop";
        else req.finish_reason = "length";

        /* Record valid cached prefix tokens (prompt + all verified tokens up to `start`) */
        ctx->kv_tokens.assign(req.prompt, req.prompt + n_prompt);
        int verified_gen = start - n_prompt;
        if (verified_gen > (int)req.out_tokens.size()) verified_gen = (int)req.out_tokens.size();
        for (int i = 0; i < verified_gen; i++) ctx->kv_tokens.push_back(req.out_tokens[i]);
        ctx->dspark_kv_len = (int)ctx->kv_tokens.size();
        ctx->kv_high_water = high_water;

        int uncached = n_prompt - cached;
        double prefill_tps = (prefill_ms > 0.0) ? ((double)uncached / (prefill_ms / 1000.0)) : 0.0;
        fprintf(stderr,
                "[ergo-tp16-dspark] prompt=%d (cached=%d, prefill=%.1f ms @ %.0f tok/s) | "
                "gen=%d tok (%.2f s, %.2f tok/s after first | cycles=%d, avg_accept=%.2f/%d, avg_emit=%.2f, avg_cyc=%.2f ms",
                n_prompt, cached, prefill_ms, prefill_tps,
                generated, decode_s, decode_tok_s, cycles, avg_acc, K, avg_emit, avg_cyc_ms);
        if (ctx->do_diag && cycles > 0) {
            fprintf(stderr, " [draft=%.2f ms, verify=%.2f ms]", sum_draft_ms / cycles, sum_verify_ms / cycles);
        }
        fprintf(stderr, ")\n");

        if (ctx->do_profile && prof_cycles > 0) {
            double pc = (double)prof_cycles;
            double tot = (pstats.embed + pstats.wqkv + pstats.qk_rope + pstats.gqa_local + pstats.gqa_global +
                          pstats.wo + pstats.attn_bar + pstats.attn_ar16 + pstats.l0_dense + pstats.moe_gate +
                          pstats.moe_up_mx + pstats.shared_up + pstats.moe_up_bar + pstats.moe_gather +
                          pstats.moe_dn_mx + pstats.shared_dn + pstats.moe_dn_bar + pstats.moe_combine +
                          pstats.fc_taps + pstats.lm_head + pstats.argmax_p2p) / pc;
            fprintf(stderr,
                "[profile] avg over %d verify cycles (B=%d, sum=%.2f ms):\n"
                "  embed=%.2f  wqkv=%.2f  qk_rope=%.2f  gqa_loc=%.2f  gqa_glob=%.2f  wo=%.2f\n"
                "  attn_bar=%.2f  attn_ar16=%.2f  l0_dense=%.2f\n"
                "  moe_gate=%.2f  moe_up_mx=%.2f  shared_up=%.2f  moe_up_bar=%.2f  moe_gather=%.2f\n"
                "  moe_dn_mx=%.2f  shared_dn=%.2f  moe_dn_bar=%.2f  moe_combine=%.2f\n"
                "  fc_taps=%.2f  lm_head=%.2f  argmax_p2p=%.2f\n"
                "  avg_unique=%.2f/layer  cnt_hist: c1=%d c2=%d c3=%d c4=%d c5+=%d\n",
                prof_cycles, B_VER, tot,
                pstats.embed/pc, pstats.wqkv/pc, pstats.qk_rope/pc, pstats.gqa_local/pc, pstats.gqa_global/pc, pstats.wo/pc,
                pstats.attn_bar/pc, pstats.attn_ar16/pc, pstats.l0_dense/pc,
                pstats.moe_gate/pc, pstats.moe_up_mx/pc, pstats.shared_up/pc, pstats.moe_up_bar/pc, pstats.moe_gather/pc,
                pstats.moe_dn_mx/pc, pstats.shared_dn/pc, pstats.moe_dn_bar/pc, pstats.moe_combine/pc,
                pstats.fc_taps/pc, pstats.lm_head/pc, pstats.argmax_p2p/pc,
                (double)pstats.unique_sum / (pc * 63.0),
                pstats.cnt_hist[1], pstats.cnt_hist[2], pstats.cnt_hist[3], pstats.cnt_hist[4],
                pstats.cnt_hist[5]+pstats.cnt_hist[6]+pstats.cnt_hist[7]+pstats.cnt_hist[8]+pstats.cnt_hist[9]);
        }
    }
}

/* ---- Execute batch teacher Sparse-KL (768 B/tok) + [1,16,31,46,61] BF16 tap dump ---- */
static void execute_dump_targets(
    int rank, SharedCtx *ctx, cudaStream_t stream, cudaStream_t stream_aux,
    cudaEvent_t ev_fork, cudaEvent_t ev_join, cudaEvent_t ev_tap_done,
    PeerTable peers, const LayerWeights *lw, const DSparkWeights *ds, const float2 *d_rope_cs,
    const float *d_final_norm, const uint16_t *d_lm_head,
    const ScratchBufs &sb, int *h_ver_buf, int *h_pos_buf
) {
    FILE *fi = fopen(ctx->dump_seqs_path.c_str(), "rb");
    FILE *f_sp = (rank == 0) ? fopen(ctx->dump_sparse_path.c_str(), "wb") : NULL;
    FILE *f_tp = (rank == 0) ? fopen(ctx->dump_taps_path.c_str(), "wb") : NULL;
    uint16_t *h_taps_chunk = NULL;
    if (rank == 0) {
        h_taps_chunk = (uint16_t *)malloc((size_t)DS_NTAPS * B_PREFILL_MAX * ER_HIDDEN * sizeof(uint16_t));
        ctx->dump_status = (!fi || !f_sp || !f_tp || !h_taps_chunk) ? -1 : 0;
        ctx->dump_tokens_written = 0;
    }
    pthread_barrier_wait(&ctx->step_barrier);
    if (ctx->dump_status != 0) {
        if (fi) fclose(fi);
        if (f_sp) fclose(f_sp);
        if (f_tp) fclose(f_tp);
        free(h_taps_chunk);
        return;
    }

    int32_t n_seqs = 0;
    if (fread(&n_seqs, sizeof(int32_t), 1, fi) != 1) n_seqs = 0;

    std::vector<int32_t> seq_toks;
    std::vector<SparseLogit128> sp_chunk(B_PREFILL_MAX);
    std::vector<uint16_t> tp_interleaved((size_t)B_PREFILL_MAX * DS_NTAPS * ER_HIDDEN);
    struct CandPair { float v; int32_t id; };
    std::vector<CandPair> cands(NRANKS * 128);

    double t_d0 = now_sec();
    for (int32_t s = 0; s < n_seqs; s++) {
        int32_t hdr[4] = {0, 0, 0, 0}; /* seq_len, family_id, held_flag, loss_start */
        if (fread(hdr, sizeof(int32_t), 4, fi) != 4) break;
        int seq_len = (int)hdr[0];
        if (seq_len <= 0 || seq_len > ctx->max_seq) break;
        seq_toks.resize((size_t)seq_len);
        if (fread(seq_toks.data(), sizeof(int32_t), (size_t)seq_len, fi) != (size_t)seq_len) break;

        for (int p0 = 0; p0 < seq_len; p0 += B_PREFILL_MAX) {
            int chunk = (seq_len - p0 < B_PREFILL_MAX) ? (seq_len - p0) : B_PREFILL_MAX;
            for (int j = 0; j < chunk; j++) h_ver_buf[j] = (int)seq_toks[p0 + j];
            *h_pos_buf = p0;
            CUDA_CHECK(cudaMemcpyAsync(sb.d_verify_toks, h_ver_buf, (size_t)chunk * sizeof(int), cudaMemcpyHostToDevice, stream));
            CUDA_CHECK(cudaMemcpyAsync(sb.d_pos0, h_pos_buf, sizeof(int), cudaMemcpyHostToDevice, stream));

            record_target_forward(
                rank, stream, stream_aux, ev_fork, ev_join, ev_tap_done,
                peers, lw, ds, d_rope_cs, d_final_norm, d_lm_head,
                chunk, sb, true, false, sb.d_tap_dump, true
            );
            k_logit_lse_top128<<<chunk, 256, 0, stream>>>(
                sb.d_logits, VOCAB_LOCAL, rank * VOCAB_LOCAL,
                sb.d_dump_lse, sb.d_dump_topv, sb.d_dump_topi
            );
            CUDA_CHECK(cudaMemcpyAsync(ctx->dump_h_lse[rank], sb.d_dump_lse, (size_t)chunk * 2 * sizeof(float), cudaMemcpyDeviceToHost, stream));
            CUDA_CHECK(cudaMemcpyAsync(ctx->dump_h_topv[rank], sb.d_dump_topv, (size_t)chunk * 128 * sizeof(float), cudaMemcpyDeviceToHost, stream));
            CUDA_CHECK(cudaMemcpyAsync(ctx->dump_h_topi[rank], sb.d_dump_topi, (size_t)chunk * 128 * sizeof(int), cudaMemcpyDeviceToHost, stream));
            if (rank == 0) {
                CUDA_CHECK(cudaMemcpyAsync(
                    h_taps_chunk, sb.d_tap_dump,
                    (size_t)DS_NTAPS * (size_t)chunk * ER_HIDDEN * sizeof(uint16_t),
                    cudaMemcpyDeviceToHost, stream));
            }
            CUDA_CHECK(cudaStreamSynchronize(stream));
            pthread_barrier_wait(&ctx->step_barrier);

            if (rank == 0) {
                for (int b = 0; b < chunk; b++) {
                    double m_glob = -1.0e38;
                    for (int r = 0; r < NRANKS; r++) {
                        double mr = (double)ctx->dump_h_lse[r][b * 2 + 0];
                        if (mr > m_glob) m_glob = mr;
                    }
                    double sum_e = 0.0;
                    for (int r = 0; r < NRANKS; r++) {
                        double mr = (double)ctx->dump_h_lse[r][b * 2 + 0];
                        double sr = (double)ctx->dump_h_lse[r][b * 2 + 1];
                        sum_e += sr * exp(mr - m_glob);
                        const float *tv = &ctx->dump_h_topv[r][b * 128];
                        const int   *ti = &ctx->dump_h_topi[r][b * 128];
                        for (int k = 0; k < 128; k++) {
                            cands[r * 128 + k] = { tv[k], (int32_t)ti[k] };
                        }
                    }
                    double lse = m_glob + log(sum_e > 1e-300 ? sum_e : 1e-300);
                    std::partial_sort(
                        cands.begin(), cands.begin() + 128, cands.end(),
                        [](const CandPair &a, const CandPair &b2) {
                            if (a.v != b2.v) return a.v > b2.v;
                            return a.id < b2.id;
                        }
                    );
                    SparseLogit128 &rec = sp_chunk[b];
                    for (int k = 0; k < 128; k++) {
                        rec.id[k] = cands[k].id;
                        float lp = (float)((double)cands[k].v - lse);
                        rec.lp_bf16[k] = host_f32_to_bf16_rn(lp);
                    }
                    /* Transpose [tap, chunk, H] -> [b, tap, H] so taps_bf16 is 1-to-1 per token! */
                    for (int t = 0; t < DS_NTAPS; t++) {
                        memcpy(
                            &tp_interleaved[((size_t)b * DS_NTAPS + (size_t)t) * ER_HIDDEN],
                            h_taps_chunk + ((size_t)t * (size_t)chunk + (size_t)b) * ER_HIDDEN,
                            ER_HIDDEN * sizeof(uint16_t)
                        );
                    }
                }
                if (fwrite(sp_chunk.data(), sizeof(SparseLogit128), (size_t)chunk, f_sp) != (size_t)chunk ||
                    fwrite(tp_interleaved.data(), sizeof(uint16_t), (size_t)chunk * DS_NTAPS * ER_HIDDEN, f_tp) != (size_t)chunk * DS_NTAPS * ER_HIDDEN) {
                    ctx->dump_status = -2;
                }
                ctx->dump_tokens_written += chunk;
            }
            pthread_barrier_wait(&ctx->step_barrier);
            if (ctx->dump_status != 0) break;
        }
        if (ctx->dump_status != 0) break;
        if (rank == 0 && ((s + 1) % 20 == 0 || s + 1 == n_seqs)) {
            double dt = now_sec() - t_d0;
            fprintf(stderr, "[dump-targets] seq %d/%d | tokens=%lld (%.0f tok/s)\n",
                    (int)(s + 1), (int)n_seqs, ctx->dump_tokens_written,
                    dt > 0.0 ? ((double)ctx->dump_tokens_written / dt) : 0.0);
        }
    }

    fclose(fi);
    if (rank == 0) {
        fclose(f_sp);
        fclose(f_tp);
        free(h_taps_chunk);
        ctx->kv_tokens.clear();
        ctx->dspark_kv_len = 0;
        ctx->kv_high_water = 0;
    }
}

/* ---- Built-in Persistent OpenAI HTTP SSE Server Loop (Rank 0) ------------ */
static void run_http_server(
    SharedCtx *ctx, cudaStream_t stream, cudaStream_t stream_aux,
    cudaEvent_t ev_fork, cudaEvent_t ev_join, cudaEvent_t ev_tap_done,
    PeerTable peers, const LayerWeights *lw, const DSparkWeights *ds, const float2 *d_rope_cs,
    const float *d_final_norm, const uint16_t *d_lm_head,
    const ScratchBufs &sb, cudaGraphExec_t verify_exec, cudaGraphExec_t dspark_exec,
    int *h_tok_buf, int *h_ver_buf, int *h_draft_buf, int *h_pos_buf, int *h_ds_params
) {
    signal(SIGPIPE, SIG_IGN);
    int srv = socket(AF_INET, SOCK_STREAM, 0);
    if (srv < 0) { perror("socket"); exit(1); }
    int opt = 1;
    setsockopt(srv, SOL_SOCKET, SO_REUSEADDR, &opt, sizeof(opt));
    struct sockaddr_in addr;
    memset(&addr, 0, sizeof(addr));
    addr.sin_family = AF_INET;
    addr.sin_port = htons((uint16_t)ctx->serve_port);
    if (inet_pton(AF_INET, ctx->serve_host, &addr.sin_addr) <= 0) {
        fprintf(stderr, "invalid --host: %s\n", ctx->serve_host);
        exit(1);
    }
    if (bind(srv, (struct sockaddr *)&addr, sizeof(addr)) < 0) { perror("bind"); exit(1); }
    if (listen(srv, 16) < 0) { perror("listen"); exit(1); }

    fprintf(stderr,
        "[ergo-tp16-dspark] HTTP SSE server ready on http://%s:%d (model=ergo-1.1t, gpus=16, spec_k=%d, max_ctx=%d, prefill_chunk=%d)\n",
        ctx->serve_host, ctx->serve_port, ctx->spec_k, ctx->max_seq, ctx->prefill_chunk);
    fflush(stderr);

    unsigned long req_seq = 0;
    for (;;) {
        int cfd = accept(srv, NULL, NULL);
        if (cfd < 0) {
            if (errno == EINTR) continue;
            perror("accept");
            break;
        }
        int nodelay = 1;
        setsockopt(cfd, IPPROTO_TCP, TCP_NODELAY, &nodelay, sizeof(nodelay));

        HttpRequest hreq;
        if (!http_read_request(cfd, hreq)) { close(cfd); continue; }

        if (hreq.method == "OPTIONS") {
            static const char cors[] =
                "HTTP/1.1 204 No Content\r\n"
                "Access-Control-Allow-Origin: *\r\n"
                "Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n"
                "Access-Control-Allow-Headers: Content-Type, Authorization, X-OpenAgents-Client\r\n"
                "Connection: close\r\n\r\n";
            http_send_all(cfd, cors, sizeof(cors) - 1);
            close(cfd);
            continue;
        }

        if (hreq.method == "GET" && hreq.path == "/health") {
            char j[512];
            snprintf(j, sizeof(j),
                "{\"ok\":true,\"model\":\"ergo-1.1t\",\"backend\":\"psionic-cuda-tp16-dspark\","
                "\"gpus\":16,\"spec_k\":%d,\"max_ctx\":%d,\"prefill_chunk\":%d,"
                "\"kv_dtype\":\"%s\",\"p2p_dtype\":\"%s\",\"mx_tc\":%d}",
                ctx->spec_k, ctx->max_seq, ctx->prefill_chunk,
                ER_KV_FP32 ? "fp32" : "bf16", ER_P2P_BF16 ? "bf16" : "fp32", ER_MX_TC);
            http_send_json(cfd, 200, "OK", j);
            close(cfd);
            continue;
        }

        if (hreq.method == "GET" && hreq.path == "/v1/models") {
            char j[512];
            snprintf(j, sizeof(j),
                "{\"object\":\"list\",\"data\":[{\"id\":\"ergo-1.1t\",\"object\":\"model\","
                "\"created\":%ld,\"owned_by\":\"psionic\",\"max_context_length\":%d}]}",
                (long)time(NULL), ctx->max_seq);
            http_send_json(cfd, 200, "OK", j);
            close(cfd);
            continue;
        }

        if (hreq.method == "POST" && hreq.path == "/v1/chat/completions") {
            EjParser jp{hreq.body.data(), hreq.body.size(), 0};
            EjVal root;
            if (!jp.parse_value(root) || root.type != EJ_OBJ) {
                http_send_json(cfd, 400, "Bad Request", "{\"error\":{\"message\":\"Invalid JSON body\"}}");
                close(cfd);
                continue;
            }
            const EjVal *msgs = root.get("messages");
            if (!msgs || msgs->type != EJ_ARR) {
                http_send_json(cfd, 400, "Bad Request", "{\"error\":{\"message\":\"Missing messages array\"}}");
                close(cfd);
                continue;
            }

            bool is_stream = false;
            if (const EjVal *sv = root.get("stream")) is_stream = (sv->type == EJ_BOOL && sv->bval);
            int req_max = 1024;
            if (const EjVal *mv = root.get("max_completion_tokens")) {
                if (mv->type == EJ_NUM && mv->nval >= 1.0) req_max = (int)mv->nval;
            } else if (const EjVal *mv2 = root.get("max_tokens")) {
                if (mv2->type == EJ_NUM && mv2->nval >= 1.0) req_max = (int)mv2->nval;
            }
            bool enable_thinking = true;
            if (const EjVal *et = root.get("enable_thinking")) {
                if (et->type == EJ_BOOL) enable_thinking = et->bval;
            }
            std::vector<std::string> stops;
            if (const EjVal *stv = root.get("stop")) {
                if (stv->type == EJ_STR && !stv->sval.empty()) stops.push_back(stv->sval);
                else if (stv->type == EJ_ARR) {
                    for (const auto &s : stv->arr) if (s.type == EJ_STR && !s.sval.empty()) stops.push_back(s.sval);
                }
            }

            std::string prompt_str = ergo_format_chat(msgs, root.get("tools"), enable_thinking);
            std::vector<int> prompt_ids;
            prompt_ids.reserve(prompt_str.size() / 3 + 32);
            ctx->tok.encode(prompt_str, prompt_ids, false);

            int n_prompt = (int)prompt_ids.size();
            if (n_prompt <= 0 || n_prompt + 16 > ctx->max_seq) {
                char eb[256];
                snprintf(eb, sizeof(eb), "{\"error\":{\"message\":\"Prompt tokens (%d) exceed max_ctx (%d)\"}}", n_prompt, ctx->max_seq);
                http_send_json(cfd, 400, "Bad Request", eb);
                close(cfd);
                continue;
            }
            if (n_prompt + req_max + ctx->spec_k + 2 > ctx->max_seq) {
                req_max = ctx->max_seq - n_prompt - ctx->spec_k - 2;
                if (req_max < 1) req_max = 1;
            }

            /* Exact Prefix KV Cache Reuse check (with local ring-buffer overwrite guard!) */
            int cached = 0;
            int max_match = n_prompt - 1;
            if (max_match > ctx->dspark_kv_len) max_match = ctx->dspark_kv_len;
            while (cached < max_match && prompt_ids[cached] == ctx->kv_tokens[cached]) cached++;
            if (cached > 0 && (ctx->kv_high_water - cached) > (LOCAL_KV_SLOTS - ER_LOCAL_WINDOW)) {
                cached = 0;
            }

            char rid[64];
            snprintf(rid, sizeof(rid), "chatcmpl-ergo-%lu", ++req_seq);
            long created = (long)time(NULL);
            ErgoStreamState sse;
            sse.init(cfd, is_stream, rid, created, "ergo-1.1t", enable_thinking, stops);
            if (is_stream) http_begin_sse(cfd);

            ctx->req.prompt = prompt_ids.data();
            ctx->req.n_prompt = n_prompt;
            ctx->req.cached_prefix = cached;
            ctx->req.max_new = req_max;
            ctx->req.cli_print = false;
            ctx->req.sse = &sse;
            ctx->cmd = CMD_GENERATE;
            pthread_barrier_wait(&ctx->cmd_barrier);

            execute_generation(
                0, ctx, stream, stream_aux, ev_fork, ev_join, ev_tap_done,
                peers, lw, ds, d_rope_cs, d_final_norm, d_lm_head,
                sb, verify_exec, dspark_exec, h_tok_buf, h_ver_buf, h_draft_buf, h_pos_buf, h_ds_params
            );
            pthread_barrier_wait(&ctx->host_barrier);

            sse.finish(
                ctx->req.finish_reason.c_str(), n_prompt, cached,
                ctx->req.prefill_ms, ctx->req.decode_ms, ctx->req.decode_tok_s, ctx->req.avg_accept
            );
            close(cfd);
            continue;
        }

        if (hreq.method == "POST" && hreq.path == "/v1/dump_targets") {
            EjParser jp{hreq.body.data(), hreq.body.size(), 0};
            EjVal root;
            if (!jp.parse_value(root) || root.type != EJ_OBJ) {
                http_send_json(cfd, 400, "Bad Request", "{\"error\":{\"message\":\"Invalid JSON\"}}");
                close(cfd);
                continue;
            }
            const EjVal *sp = root.get("seqs_path");
            const EjVal *op = root.get("sparse_path");
            const EjVal *tp = root.get("taps_path");
            if (!sp || sp->type != EJ_STR || !op || op->type != EJ_STR || !tp || tp->type != EJ_STR) {
                http_send_json(cfd, 400, "Bad Request", "{\"error\":{\"message\":\"Missing seqs_path/sparse_path/taps_path\"}}");
                close(cfd);
                continue;
            }
            ctx->dump_seqs_path = sp->sval;
            ctx->dump_sparse_path = op->sval;
            ctx->dump_taps_path = tp->sval;
            ctx->cmd = CMD_DUMP_TARGETS;
            pthread_barrier_wait(&ctx->cmd_barrier);
            execute_dump_targets(
                0, ctx, stream, stream_aux, ev_fork, ev_join, ev_tap_done,
                peers, lw, ds, d_rope_cs, d_final_norm, d_lm_head, sb, h_ver_buf, h_pos_buf
            );
            pthread_barrier_wait(&ctx->host_barrier);
            char jb[256];
            snprintf(jb, sizeof(jb), "{\"ok\":%s,\"status\":%d,\"tokens\":%lld}",
                     ctx->dump_status == 0 ? "true" : "false", ctx->dump_status, ctx->dump_tokens_written);
            http_send_json(cfd, ctx->dump_status == 0 ? 200 : 500, ctx->dump_status == 0 ? "OK" : "Error", jb);
            close(cfd);
            continue;
        }

        if (hreq.method == "POST" && hreq.path == "/v1/shutdown") {
            http_send_json(cfd, 200, "OK", "{\"ok\":true,\"shutting_down\":true}");
            close(cfd);
            break;
        }

        http_send_json(cfd, 404, "Not Found", "{\"error\":{\"message\":\"Not found\"}}");
        close(cfd);
    }

    ctx->cmd = CMD_EXIT;
    pthread_barrier_wait(&ctx->cmd_barrier);
    close(srv);
}

static void *worker_thread(void *arg_p) {
    WorkerArg *wa = (WorkerArg *)arg_p;
    int rank = wa->rank;
    SharedCtx *ctx = wa->ctx;
    int kv_head = rank / 2;
    int K = ctx->spec_k;
    int B_VER = K + 1;
    int max_seq = ctx->max_seq;

    CUDA_CHECK(cudaSetDevice(rank));
    for (int p = 0; p < NRANKS; p++) {
        if (p == rank) continue;
        cudaError_t pe = cudaDeviceEnablePeerAccess(p, 0);
        if (pe != cudaSuccess && pe != cudaErrorPeerAccessAlreadyEnabled) {
            fprintf(stderr, "Rank %d EnablePeerAccess(%d) failed: %s\n", rank, p, cudaGetErrorString(pe));
            exit(1);
        }
        cudaGetLastError();
    }

    cudaStream_t stream, stream_aux;
    cudaEvent_t ev_fork, ev_join, ev_tap_done;
    int low_p = 0, high_p = 0;
    CUDA_CHECK(cudaDeviceGetStreamPriorityRange(&low_p, &high_p));
    CUDA_CHECK(cudaStreamCreateWithPriority(&stream, cudaStreamNonBlocking, low_p));
    CUDA_CHECK(cudaStreamCreateWithPriority(&stream_aux, cudaStreamNonBlocking, high_p));
    CUDA_CHECK(cudaEventCreateWithFlags(&ev_fork, cudaEventDisableTiming));
    CUDA_CHECK(cudaEventCreateWithFlags(&ev_join, cudaEventDisableTiming));
    CUDA_CHECK(cudaEventCreateWithFlags(&ev_tap_done, cudaEventDisableTiming));

    GpuSlab slab;
    {
        size_t mf = 0, mt = 0;
        CUDA_CHECK(cudaMemGetInfo(&mf, &mt));
        if (rank == 0) {
            fprintf(stderr, "[ergo-tp16-dspark] post-P2P free=%.2f GiB / total=%.2f GiB (max_seq=%d, kv=%s, p2p=%s, mx_tc=%d, overlap=%d)\n",
                    (double)mf / (1024.0 * 1024.0 * 1024.0), (double)mt / (1024.0 * 1024.0 * 1024.0),
                    max_seq, ER_KV_FP32 ? "fp32" : "bf16", ER_P2P_BF16 ? "bf16" : "fp32", ER_MX_TC, ER_OVERLAP_AUX);
        }
        size_t max_safe = (mf > 320ULL * 1024ULL * 1024ULL) ? (mf - 320ULL * 1024ULL * 1024ULL) : mf;
        slab_init(&slab, max_safe);
    }

    double t0 = now_sec();
    char path[512];
    Shard s0;
    snprintf(path, sizeof(path), "%s/model-00001-of-00065.safetensors", ctx->model_dir);
    if (!shard_open(&s0, path)) exit(1);
    size_t sz = 0;
    const void *p_fn = shard_tensor(&s0, "norm.weight", &sz);
    float *d_final_norm = (float *)up_raw(&slab, p_fn, sz);
    const uint16_t *h_lm = (const uint16_t *)shard_tensor(&s0, "output.weight", &sz);
    uint16_t *d_lm_head = (uint16_t *)up_raw(&slab,
        h_lm + (size_t)rank * VOCAB_LOCAL * ER_HIDDEN,
        (size_t)VOCAB_LOCAL * ER_HIDDEN * sizeof(uint16_t));
    float *d_tok_emb = (float *)up_raw(&slab,
        ctx->h_tok_emb + (size_t)rank * VOCAB_LOCAL * ER_HIDDEN,
        (size_t)VOCAB_LOCAL * ER_HIDDEN * sizeof(float));
    shard_close(&s0);
    float2 *d_rope_cs = up_rope_table(&slab, max_seq);

    LayerWeights lw[ER_LAYERS];
    uint16_t *qkv_tmp = (uint16_t *)malloc((size_t)QKV_LOCAL_ROWS * ER_HIDDEN * sizeof(uint16_t));
    uint8_t *up_p_tmp = (uint8_t *)malloc((size_t)ER_EXPERTS * MOE_UP_LOCAL * (ER_HIDDEN / 2));
    uint8_t *up_s_tmp = (uint8_t *)malloc((size_t)ER_EXPERTS * MOE_UP_LOCAL * (ER_HIDDEN / 32));
    uint8_t *dn_p_tmp = (uint8_t *)malloc((size_t)ER_EXPERTS * MOE_DN_LOCAL * (ER_MOE_INTER / 2));
    uint8_t *dn_s_tmp = (uint8_t *)malloc((size_t)ER_EXPERTS * MOE_DN_LOCAL * (ER_MOE_INTER / 32));
    float *enw_tmp    = (float *)malloc((size_t)ER_EXPERTS * MOE_DN_LOCAL * sizeof(float));

    for (int l = 0; l < ER_LAYERS; l++) {
        Shard sl;
        snprintf(path, sizeof(path), "%s/model-%05d-of-00065.safetensors", ctx->model_dir, l + 2);
        if (!shard_open(&sl, path)) exit(1);
        char nm[128];
        #define UP(field, T, fmt) do { snprintf(nm, sizeof(nm), fmt, l); const void *p = shard_tensor(&sl, nm, &sz); lw[l].field = (T *)up_raw(&slab, p, sz); } while (0)
        UP(attn_norm, float, "layers.%d.attention_norm.weight");
        UP(q_norm, float, "layers.%d.attention.q_norm.weight");
        UP(k_norm, float, "layers.%d.attention.k_norm.weight");
        UP(post_attn_norm, float, "layers.%d.post_attention_norm.weight");
        { snprintf(nm, sizeof(nm), "layers.%d.post_attention_residual.scale", l); lw[l].post_attn_bg_rg = up_resid_bg_rg(&slab, (const float *)shard_tensor(&sl, nm, &sz)); }
        UP(ffn_norm, float, "layers.%d.ffn_norm.weight");
        UP(post_ffn_norm, float, "layers.%d.post_ffn_norm.weight");
        { snprintf(nm, sizeof(nm), "layers.%d.post_ffn_residual.scale", l); lw[l].post_ffn_bg_rg = up_resid_bg_rg(&slab, (const float *)shard_tensor(&sl, nm, &sz)); }

        snprintf(nm, sizeof(nm), "layers.%d.attention.wqkv.weight", l);
        const uint16_t *wqkv = (const uint16_t *)shard_tensor(&sl, nm, &sz);
        memcpy(qkv_tmp, wqkv + (size_t)rank * Q_LOCAL_DIM * ER_HIDDEN, (size_t)Q_LOCAL_DIM * ER_HIDDEN * sizeof(uint16_t));
        memcpy(qkv_tmp + (size_t)Q_LOCAL_DIM * ER_HIDDEN, wqkv + (size_t)(ER_HIDDEN + kv_head * ER_HEAD_DIM) * ER_HIDDEN, (size_t)ER_HEAD_DIM * ER_HIDDEN * sizeof(uint16_t));
        memcpy(qkv_tmp + (size_t)(Q_LOCAL_DIM + ER_HEAD_DIM) * ER_HIDDEN, wqkv + (size_t)(ER_HIDDEN + ER_KV_DIM + kv_head * ER_HEAD_DIM) * ER_HIDDEN, (size_t)ER_HEAD_DIM * ER_HIDDEN * sizeof(uint16_t));
        lw[l].wqkv_local = (uint16_t *)up_raw(&slab, qkv_tmp, (size_t)QKV_LOCAL_ROWS * ER_HIDDEN * sizeof(uint16_t));

        snprintf(nm, sizeof(nm), "layers.%d.attention.wo.weight", l);
        lw[l].wo = up_bf16_col_slice(&slab, (const uint16_t *)shard_tensor(&sl, nm, &sz), ER_HIDDEN, ER_HIDDEN, rank * Q_LOCAL_DIM, Q_LOCAL_DIM);

        if (l == 0) {
            snprintf(nm, sizeof(nm), "layers.%d.feed_forward.up.weight", l);
            const uint16_t *up = (const uint16_t *)shard_tensor(&sl, nm, &sz);
            lw[l].dense_up = (uint16_t *)up_raw(&slab, up + (size_t)rank * DENSE_LOCAL_INTER * ER_HIDDEN, (size_t)DENSE_LOCAL_INTER * ER_HIDDEN * sizeof(uint16_t));
            snprintf(nm, sizeof(nm), "layers.%d.feed_forward.down.weight", l);
            lw[l].dense_down = up_bf16_col_slice(&slab, (const uint16_t *)shard_tensor(&sl, nm, &sz), ER_HIDDEN, ER_DENSE_INTER, rank * DENSE_LOCAL_INTER, DENSE_LOCAL_INTER);
        } else {
            snprintf(nm, sizeof(nm), "layers.%d.feed_forward.gate_kernel", l);
            lw[l].gate_t = up_bf16_t_row_slice(&slab, (const uint16_t *)shard_tensor(&sl, nm, &sz), ER_HIDDEN, ER_EXPERTS, 0, ER_EXPERTS);
            UP(router_bias, float, "layers.%d.feed_forward.router_bias");

            snprintf(nm, sizeof(nm), "layers.%d.feed_forward.up_proj", l);
            const uint8_t *up_p = (const uint8_t *)shard_tensor(&sl, nm, &sz);
            size_t up_row_b = ER_HIDDEN / 2, up_slice_b = (size_t)MOE_UP_LOCAL * up_row_b;
            for (int e = 0; e < ER_EXPERTS; e++) memcpy(up_p_tmp + (size_t)e * up_slice_b, up_p + ((size_t)e * ER_MOE_INTER + (size_t)rank * MOE_UP_LOCAL) * up_row_b, up_slice_b);
            lw[l].up_proj = (uint8_t *)up_raw(&slab, up_p_tmp, (size_t)ER_EXPERTS * up_slice_b);

            snprintf(nm, sizeof(nm), "layers.%d.feed_forward.up_proj_scale", l);
            const uint8_t *up_s = (const uint8_t *)shard_tensor(&sl, nm, &sz);
            size_t ups_row_b = ER_HIDDEN / 32, ups_slice_b = (size_t)MOE_UP_LOCAL * ups_row_b;
            for (int e = 0; e < ER_EXPERTS; e++) memcpy(up_s_tmp + (size_t)e * ups_slice_b, up_s + ((size_t)e * ER_MOE_INTER + (size_t)rank * MOE_UP_LOCAL) * ups_row_b, ups_slice_b);
            lw[l].up_proj_scale = (uint8_t *)up_raw(&slab, up_s_tmp, (size_t)ER_EXPERTS * ups_slice_b);

            snprintf(nm, sizeof(nm), "layers.%d.feed_forward.down_proj", l);
            const uint8_t *dn_p = (const uint8_t *)shard_tensor(&sl, nm, &sz);
            size_t dn_row_b = ER_MOE_INTER / 2, dn_slice_b = (size_t)MOE_DN_LOCAL * dn_row_b;
            for (int e = 0; e < ER_EXPERTS; e++) memcpy(dn_p_tmp + (size_t)e * dn_slice_b, dn_p + ((size_t)e * ER_HIDDEN + (size_t)rank * MOE_DN_LOCAL) * dn_row_b, dn_slice_b);
            lw[l].down_proj = (uint8_t *)up_raw(&slab, dn_p_tmp, (size_t)ER_EXPERTS * dn_slice_b);

            snprintf(nm, sizeof(nm), "layers.%d.feed_forward.down_proj_scale", l);
            const uint8_t *dn_s = (const uint8_t *)shard_tensor(&sl, nm, &sz);
            size_t dns_row_b = ER_MOE_INTER / 32, dns_slice_b = (size_t)MOE_DN_LOCAL * dns_row_b;
            for (int e = 0; e < ER_EXPERTS; e++) memcpy(dn_s_tmp + (size_t)e * dns_slice_b, dn_s + ((size_t)e * ER_HIDDEN + (size_t)rank * MOE_DN_LOCAL) * dns_row_b, dns_slice_b);
            lw[l].down_proj_scale = (uint8_t *)up_raw(&slab, dn_s_tmp, (size_t)ER_EXPERTS * dns_slice_b);

            snprintf(nm, sizeof(nm), "layers.%d.feed_forward.expert_output_norm.scale", l);
            const float *enw = (const float *)shard_tensor(&sl, nm, &sz);
            for (int e = 0; e < ER_EXPERTS; e++) memcpy(enw_tmp + (size_t)e * MOE_DN_LOCAL, enw + (size_t)e * ER_HIDDEN + (size_t)rank * MOE_DN_LOCAL, (size_t)MOE_DN_LOCAL * sizeof(float));
            lw[l].expert_out_norm = (float *)up_raw(&slab, enw_tmp, (size_t)ER_EXPERTS * MOE_DN_LOCAL * sizeof(float));

            snprintf(nm, sizeof(nm), "layers.%d.feed_forward.shared_up_proj", l);
            lw[l].shared_up_t = up_bf16_t_row_slice(&slab, (const uint16_t *)shard_tensor(&sl, nm, &sz), ER_HIDDEN, ER_SHARED_INTER, rank * SHARED_LOCAL_INTER, SHARED_LOCAL_INTER);
            snprintf(nm, sizeof(nm), "layers.%d.feed_forward.shared_down_proj", l);
            lw[l].shared_down_t = up_bf16_t_row_slice(&slab, (const uint16_t *)shard_tensor(&sl, nm, &sz), ER_SHARED_INTER, ER_HIDDEN, rank * MOE_DN_LOCAL, MOE_DN_LOCAL);

            snprintf(nm, sizeof(nm), "layers.%d.feed_forward.shared_expert_output_norm.scale", l);
            const float *shnw = (const float *)shard_tensor(&sl, nm, &sz);
            lw[l].shared_out_norm = (float *)up_raw(&slab, shnw + (size_t)rank * MOE_DN_LOCAL, (size_t)MOE_DN_LOCAL * sizeof(float));
        }
        #undef UP
        /* Ring buffer (1024 slots) for 48 local layers; full max_seq for 16 global layers! */
        bool is_local = ((l + 1) % ER_GLOBAL_EVERY) != 0;
        size_t kv_slots = is_local ? (size_t)LOCAL_KV_SLOTS : (size_t)max_seq;
        lw[l].k_cache = (kv_t *)slab_alloc(&slab, kv_slots * ER_HEAD_DIM * sizeof(kv_t));
        lw[l].v_cache = (kv_t *)slab_alloc(&slab, kv_slots * ER_HEAD_DIM * sizeof(kv_t));
        shard_close(&sl);
    }

    DSparkWeights ds;
    memset(&ds, 0, sizeof(ds));
    {
        Shard sds;
        snprintf(path, sizeof(path), "%s/model.safetensors", ctx->dspark_dir);
        if (!shard_open(&sds, path)) exit(1);
        const uint16_t *fc = (const uint16_t *)shard_tensor(&sds, "fc.weight", &sz);
        for (int t = 0; t < DS_NTAPS; t++) {
            ds.fc_slice[t] = up_bf16_col_slice(&slab,
                fc + (size_t)rank * MOE_DN_LOCAL * (DS_NTAPS * ER_HIDDEN),
                MOE_DN_LOCAL, DS_NTAPS * ER_HIDDEN, t * ER_HIDDEN, ER_HIDDEN);
        }
        ds.hidden_norm = up_bf16_as_f32(&slab, (const uint16_t *)shard_tensor(&sds, "hidden_norm.weight", &sz), ER_HIDDEN);
        ds.norm = up_bf16_as_f32(&slab, (const uint16_t *)shard_tensor(&sds, "norm.weight", &sz), ER_HIDDEN);

        const uint16_t *mw1 = (const uint16_t *)shard_tensor(&sds, "markov_head.markov_w1.weight", &sz);
        ds.markov_w1 = (uint16_t *)up_raw(&slab, mw1 + (size_t)rank * VOCAB_LOCAL * DS_MARKOV_RANK, (size_t)VOCAB_LOCAL * DS_MARKOV_RANK * sizeof(uint16_t));
        const uint16_t *mw2 = (const uint16_t *)shard_tensor(&sds, "markov_head.markov_w2.weight", &sz);
        ds.markov_w2 = (uint16_t *)up_raw(&slab, mw2 + (size_t)rank * VOCAB_LOCAL * DS_MARKOV_RANK, (size_t)VOCAB_LOCAL * DS_MARKOV_RANK * sizeof(uint16_t));

        for (int dl = 0; dl < DS_LAYERS; dl++) {
            char nm[128];
            snprintf(nm, sizeof(nm), "layers.%d.input_layernorm.weight", dl);
            ds.layers[dl].in_norm = up_bf16_as_f32(&slab, (const uint16_t *)shard_tensor(&sds, nm, &sz), ER_HIDDEN);
            snprintf(nm, sizeof(nm), "layers.%d.post_attention_layernorm.weight", dl);
            ds.layers[dl].post_norm = up_bf16_as_f32(&slab, (const uint16_t *)shard_tensor(&sds, nm, &sz), ER_HIDDEN);
            snprintf(nm, sizeof(nm), "layers.%d.self_attn.q_norm.weight", dl);
            ds.layers[dl].q_norm = up_bf16_as_f32(&slab, (const uint16_t *)shard_tensor(&sds, nm, &sz), ER_HEAD_DIM);
            snprintf(nm, sizeof(nm), "layers.%d.self_attn.k_norm.weight", dl);
            ds.layers[dl].k_norm = up_bf16_as_f32(&slab, (const uint16_t *)shard_tensor(&sds, nm, &sz), ER_HEAD_DIM);

            snprintf(nm, sizeof(nm), "layers.%d.self_attn.q_proj.weight", dl);
            const uint16_t *qp = (const uint16_t *)shard_tensor(&sds, nm, &sz);
            snprintf(nm, sizeof(nm), "layers.%d.self_attn.k_proj.weight", dl);
            const uint16_t *kp = (const uint16_t *)shard_tensor(&sds, nm, &sz);
            snprintf(nm, sizeof(nm), "layers.%d.self_attn.v_proj.weight", dl);
            const uint16_t *vp = (const uint16_t *)shard_tensor(&sds, nm, &sz);
            memcpy(qkv_tmp, qp + (size_t)rank * Q_LOCAL_DIM * ER_HIDDEN, (size_t)Q_LOCAL_DIM * ER_HIDDEN * sizeof(uint16_t));
            memcpy(qkv_tmp + (size_t)Q_LOCAL_DIM * ER_HIDDEN, kp + (size_t)kv_head * ER_HEAD_DIM * ER_HIDDEN, (size_t)ER_HEAD_DIM * ER_HIDDEN * sizeof(uint16_t));
            memcpy(qkv_tmp + (size_t)(Q_LOCAL_DIM + ER_HEAD_DIM) * ER_HIDDEN, vp + (size_t)kv_head * ER_HEAD_DIM * ER_HIDDEN, (size_t)ER_HEAD_DIM * ER_HIDDEN * sizeof(uint16_t));
            ds.layers[dl].wqkv_local = (uint16_t *)up_raw(&slab, qkv_tmp, (size_t)QKV_LOCAL_ROWS * ER_HIDDEN * sizeof(uint16_t));

            snprintf(nm, sizeof(nm), "layers.%d.self_attn.o_proj.weight", dl);
            ds.layers[dl].wo = up_bf16_col_slice(&slab, (const uint16_t *)shard_tensor(&sds, nm, &sz), ER_HIDDEN, ER_HIDDEN, rank * Q_LOCAL_DIM, Q_LOCAL_DIM);

            snprintf(nm, sizeof(nm), "layers.%d.mlp.gate_proj.weight", dl);
            const uint16_t *gp = (const uint16_t *)shard_tensor(&sds, nm, &sz);
            ds.layers[dl].wgate = (uint16_t *)up_raw(&slab, gp + (size_t)rank * DS_LOCAL_INTER * ER_HIDDEN, (size_t)DS_LOCAL_INTER * ER_HIDDEN * sizeof(uint16_t));
            snprintf(nm, sizeof(nm), "layers.%d.mlp.up_proj.weight", dl);
            const uint16_t *up = (const uint16_t *)shard_tensor(&sds, nm, &sz);
            ds.layers[dl].wup = (uint16_t *)up_raw(&slab, up + (size_t)rank * DS_LOCAL_INTER * ER_HIDDEN, (size_t)DS_LOCAL_INTER * ER_HIDDEN * sizeof(uint16_t));
            snprintf(nm, sizeof(nm), "layers.%d.mlp.down_proj.weight", dl);
            ds.layers[dl].wdown = up_bf16_col_slice(&slab, (const uint16_t *)shard_tensor(&sds, nm, &sz), ER_HIDDEN, DS_INTER, rank * DS_LOCAL_INTER, DS_LOCAL_INTER);

            ds.layers[dl].k_cache = (kv_t *)slab_alloc(&slab, (size_t)max_seq * ER_HEAD_DIM * sizeof(kv_t));
            ds.layers[dl].v_cache = (kv_t *)slab_alloc(&slab, (size_t)max_seq * ER_HEAD_DIM * sizeof(kv_t));
        }
        shard_close(&sds);
    }
    free(qkv_tmp); free(up_p_tmp); free(up_s_tmp); free(dn_p_tmp); free(dn_s_tmp); free(enw_tmp);

    /* Allocate scratch & P2P buffers inside slab (sized cleanly for B_PREFILL_MAX = 128!) */
    ScratchBufs sb;
    memset(&sb, 0, sizeof(sb));
    sb.d_arrive        = (uint32_t *)slab_alloc(&slab, NRANKS * sizeof(uint32_t));
    sb.d_seq           = (uint32_t *)slab_alloc(&slab, sizeof(uint32_t));
    CUDA_CHECK(cudaMemset(sb.d_arrive, 0, NRANKS * sizeof(uint32_t)));
    CUDA_CHECK(cudaMemset(sb.d_seq, 0, sizeof(uint32_t)));
    sb.d_pos0          = (int *)slab_alloc(&slab, sizeof(int));
    sb.d_ds_params     = (int *)slab_alloc(&slab, 4 * sizeof(int));
    sb.d_verify_toks   = (int *)slab_alloc(&slab, B_PREFILL_MAX * sizeof(int));
    sb.d_out_toks      = (int *)slab_alloc(&slab, B_MAX * sizeof(int));
    sb.d_draft_in_toks = (int *)slab_alloc(&slab, DS_BLOCK * sizeof(int));
    sb.d_prev_tok      = (int *)slab_alloc(&slab, sizeof(int));
    sb.d_x             = (float *)slab_alloc(&slab, (size_t)B_PREFILL_MAX * ER_HIDDEN * sizeof(float));
    sb.d_x_bf16        = (uint16_t *)slab_alloc(&slab, (size_t)B_PREFILL_MAX * ER_HIDDEN * sizeof(uint16_t));
    sb.d_normed        = (float *)slab_alloc(&slab, (size_t)B_PREFILL_MAX * ER_HIDDEN * sizeof(float));
    sb.d_normed_bf16   = (uint16_t *)slab_alloc(&slab, (size_t)B_PREFILL_MAX * ER_HIDDEN * sizeof(uint16_t));
    /* d_qkv holds either [B_PREFILL_MAX, QKV_LOCAL_ROWS] or [2 * B_MAX, QKV_LOCAL_ROWS] (SK=2) */
    sb.d_qkv           = (float *)slab_alloc(&slab, (size_t)B_PREFILL_MAX * QKV_LOCAL_ROWS * sizeof(float));
    sb.d_attn_out_bf16 = (uint16_t *)slab_alloc(&slab, (size_t)B_PREFILL_MAX * Q_LOCAL_DIM * sizeof(uint16_t));
    sb.d_proj0         = (p2p_t *)slab_alloc(&slab, (size_t)B_PREFILL_MAX * ER_HIDDEN * sizeof(p2p_t));
    sb.d_proj1         = (p2p_t *)slab_alloc(&slab, (size_t)B_PREFILL_MAX * ER_HIDDEN * sizeof(p2p_t));
    sb.d_ar_sum        = (float *)slab_alloc(&slab, (size_t)B_PREFILL_MAX * ER_HIDDEN * sizeof(float));
    sb.d_ar_sq         = (double *)slab_alloc(&slab, (size_t)B_PREFILL_MAX * 16 * sizeof(double));
    sb.d_dense_mid_bf16= (uint16_t *)slab_alloc(&slab, (size_t)B_PREFILL_MAX * DENSE_LOCAL_INTER * sizeof(uint16_t));
    /* d_r_logits holds either [B_PREFILL_MAX, 256] or [8 * B_MAX, 256] (SK=8) */
    sb.d_r_logits      = (float *)slab_alloc(&slab, (size_t)B_PREFILL_MAX * ER_EXPERTS * sizeof(float));
    sb.d_r_ids         = (int *)slab_alloc(&slab, (size_t)B_PREFILL_MAX * ER_TOP_K * sizeof(int));
    sb.d_r_weights     = (float *)slab_alloc(&slab, (size_t)B_PREFILL_MAX * ER_TOP_K * sizeof(float));
    sb.d_n_unique      = (int *)slab_alloc(&slab, sizeof(int));
    sb.d_u_exp         = (int *)slab_alloc(&slab, ER_EXPERTS * sizeof(int));
    sb.d_u_cnt         = (int *)slab_alloc(&slab, ER_EXPERTS * sizeof(int));
    sb.d_u_pairs       = (int *)slab_alloc(&slab, (size_t)ER_EXPERTS * B_PREFILL_MAX * sizeof(int));
    sb.d_n_c1          = (int *)slab_alloc(&slab, sizeof(int));
    sb.d_c1_exp        = (int *)slab_alloc(&slab, ER_EXPERTS * sizeof(int));
    sb.d_c1_pair       = (int *)slab_alloc(&slab, ER_EXPERTS * sizeof(int));
    sb.d_p2p_up        = (uint16_t *)slab_alloc(&slab, (size_t)B_PREFILL_MAX * P2P_UP_ELEMS * sizeof(uint16_t));
    sb.d_h_full_bf16   = (uint16_t *)slab_alloc(&slab, (size_t)B_PREFILL_MAX * ER_TOP_K * ER_MOE_INTER * sizeof(uint16_t));
    sb.d_sh_full_bf16  = (uint16_t *)slab_alloc(&slab, (size_t)B_PREFILL_MAX * ER_SHARED_INTER * sizeof(uint16_t));
    sb.d_ex_local      = (p2p_t *)slab_alloc(&slab, (size_t)B_PREFILL_MAX * ER_TOP_K * MOE_DN_LOCAL * sizeof(p2p_t));
    sb.d_sh_out_local  = (p2p_t *)slab_alloc(&slab, (size_t)B_PREFILL_MAX * MOE_DN_LOCAL * sizeof(p2p_t));
    sb.d_sq9           = (double *)slab_alloc(&slab, (size_t)B_PREFILL_MAX * 9 * sizeof(double));
    sb.d_ctx_loc       = (float *)slab_alloc(&slab, (size_t)B_PREFILL_MAX * MOE_DN_LOCAL * sizeof(float));
    sb.d_ctx_full_bf16 = (uint16_t *)slab_alloc(&slab, (size_t)B_PREFILL_MAX * ER_HIDDEN * sizeof(uint16_t));
    sb.d_dx            = (float *)slab_alloc(&slab, (size_t)DS_BLOCK * ER_HIDDEN * sizeof(float));
    sb.d_dnorm_bf16    = (uint16_t *)slab_alloc(&slab, (size_t)DS_BLOCK * ER_HIDDEN * sizeof(uint16_t));
    sb.d_dqkv_noise    = (float *)slab_alloc(&slab, (size_t)DS_BLOCK * QKV_LOCAL_ROWS * sizeof(float));
    sb.d_dkv_ctx       = (float *)slab_alloc(&slab, (size_t)B_PREFILL_MAX * 2 * ER_HEAD_DIM * sizeof(float));
    sb.d_dattn_out_bf16= (uint16_t *)slab_alloc(&slab, (size_t)DS_BLOCK * Q_LOCAL_DIM * sizeof(uint16_t));
    sb.d_dgate         = (float *)slab_alloc(&slab, (size_t)DS_BLOCK * DS_LOCAL_INTER * sizeof(float));
    sb.d_dup           = (float *)slab_alloc(&slab, (size_t)DS_BLOCK * DS_LOCAL_INTER * sizeof(float));
    sb.d_dmid_bf16     = (uint16_t *)slab_alloc(&slab, (size_t)DS_BLOCK * DS_LOCAL_INTER * sizeof(uint16_t));
    sb.d_logits        = (float *)slab_alloc(&slab, (size_t)B_PREFILL_MAX * VOCAB_LOCAL * sizeof(float));
    sb.d_step_logits   = (float *)slab_alloc(&slab, (size_t)VOCAB_LOCAL * sizeof(float));
    sb.d_arg_val       = (float *)slab_alloc(&slab, (size_t)B_MAX * sizeof(float));
    sb.d_arg_idx       = (int *)slab_alloc(&slab, (size_t)B_MAX * sizeof(int));
    sb.d_dump_lse      = (float *)slab_alloc(&slab, (size_t)B_PREFILL_MAX * 2 * sizeof(float));
    sb.d_dump_topv     = (float *)slab_alloc(&slab, (size_t)B_PREFILL_MAX * 128 * sizeof(float));
    sb.d_dump_topi     = (int *)slab_alloc(&slab, (size_t)B_PREFILL_MAX * 128 * sizeof(int));
    sb.d_tap_dump      = (rank == 0) ? (uint16_t *)slab_alloc(&slab, (size_t)DS_NTAPS * B_PREFILL_MAX * ER_HIDDEN * sizeof(uint16_t)) : NULL;
    /* Split-KV Flash-Decoding partials: max(B_MAX*32, B_PREFILL_MAX*8) = 1024 per head! */
    size_t max_part_slots = (size_t)B_PREFILL_MAX * Q_LOCAL_HEADS * GQA_SPLITS_PREFILL;
    size_t dec_part_slots = (size_t)B_MAX * Q_LOCAL_HEADS * GQA_SPLITS_GLOBAL;
    if (dec_part_slots > max_part_slots) max_part_slots = dec_part_slots;
    sb.d_attn_pm       = (float *)slab_alloc(&slab, max_part_slots * sizeof(float));
    sb.d_attn_pl       = (float *)slab_alloc(&slab, max_part_slots * sizeof(float));
    sb.d_attn_po       = (float *)slab_alloc(&slab, max_part_slots * ER_HEAD_DIM * sizeof(float));

    ctx->peers.arrive[rank]    = sb.d_arrive;
    ctx->peers.proj[0][rank]   = sb.d_proj0;
    ctx->peers.proj[1][rank]   = sb.d_proj1;
    ctx->peers.up_buf[rank]    = sb.d_p2p_up;
    ctx->peers.sq9[rank]       = sb.d_sq9;
    ctx->peers.ex_loc[rank]    = sb.d_ex_local;
    ctx->peers.sh_loc[rank]    = sb.d_sh_out_local;
    ctx->peers.tok_emb[rank]   = d_tok_emb;
    ctx->peers.ctx_loc[rank]   = sb.d_ctx_loc;
    ctx->peers.markov_w1[rank] = ds.markov_w1;
    ctx->peers.arg_val[rank]   = sb.d_arg_val;
    ctx->peers.arg_idx[rank]   = sb.d_arg_idx;

    pthread_barrier_wait(&ctx->host_barrier);
    PeerTable peers = ctx->peers;

    if (rank == 0) {
        size_t mf = 0, mt = 0;
        CUDA_CHECK(cudaMemGetInfo(&mf, &mt));
        fprintf(stderr, "[ergo-tp16-dspark] 16 GPUs loaded in %.1f s (slab=%.2f GiB / cap=%.2f GiB, free=%.2f GiB, spec_k=%d, graph=%d)\n",
                now_sec() - t0, (double)slab.used / (1024.0 * 1024.0 * 1024.0),
                (double)slab.cap / (1024.0 * 1024.0 * 1024.0),
                (double)mf / (1024.0 * 1024.0 * 1024.0), K, ctx->use_graph);
    }

    /* Capture BOTH 64-layer Target Verify AND 5-layer DSpark Draft as CUDA Graphs! */
    cudaGraph_t verify_graph = NULL, dspark_graph = NULL;
    cudaGraphExec_t verify_exec = NULL, dspark_exec = NULL;
    if (ctx->use_graph) {
        CUDA_CHECK(cudaStreamBeginCapture(stream, cudaStreamCaptureModeRelaxed));
        record_target_forward(
            rank, stream, stream_aux, ev_fork, ev_join, ev_tap_done,
            peers, lw, &ds, d_rope_cs, d_final_norm, d_lm_head,
            B_VER, sb, true, false
        );
        CUDA_CHECK(cudaStreamEndCapture(stream, &verify_graph));
        CUDA_CHECK(cudaGraphInstantiate(&verify_exec, verify_graph, 0));

        CUDA_CHECK(cudaStreamBeginCapture(stream, cudaStreamCaptureModeRelaxed));
        record_dspark_draft(
            rank, stream, stream_aux, ev_fork, ev_join,
            peers, &ds, d_rope_cs, d_lm_head, K, sb
        );
        CUDA_CHECK(cudaStreamEndCapture(stream, &dspark_graph));
        CUDA_CHECK(cudaGraphInstantiate(&dspark_exec, dspark_graph, 0));
    }

    int *h_tok_buf = NULL, *h_ver_buf = NULL, *h_draft_buf = NULL, *h_pos_buf = NULL, *h_ds_params = NULL;
    CUDA_CHECK(cudaMallocHost(&h_tok_buf, B_MAX * sizeof(int)));
    CUDA_CHECK(cudaMallocHost(&h_ver_buf, B_PREFILL_MAX * sizeof(int)));
    CUDA_CHECK(cudaMallocHost(&h_draft_buf, DS_BLOCK * sizeof(int)));
    CUDA_CHECK(cudaMallocHost(&h_pos_buf, sizeof(int)));
    CUDA_CHECK(cudaMallocHost(&h_ds_params, 4 * sizeof(int)));

    pthread_barrier_wait(&ctx->host_barrier);

    if (ctx->serve_mode) {
        if (rank == 0) {
            run_http_server(
                ctx, stream, stream_aux, ev_fork, ev_join, ev_tap_done,
                peers, lw, &ds, d_rope_cs, d_final_norm, d_lm_head,
                sb, verify_exec, dspark_exec, h_tok_buf, h_ver_buf, h_draft_buf, h_pos_buf, h_ds_params
            );
        } else {
            for (;;) {
                pthread_barrier_wait(&ctx->cmd_barrier);
                if (ctx->cmd == CMD_EXIT) break;
                if (ctx->cmd == CMD_GENERATE) {
                    execute_generation(
                        rank, ctx, stream, stream_aux, ev_fork, ev_join, ev_tap_done,
                        peers, lw, &ds, d_rope_cs, d_final_norm, d_lm_head,
                        sb, verify_exec, dspark_exec, h_tok_buf, h_ver_buf, h_draft_buf, h_pos_buf, h_ds_params
                    );
                    pthread_barrier_wait(&ctx->host_barrier);
                } else if (ctx->cmd == CMD_DUMP_TARGETS) {
                    execute_dump_targets(
                        rank, ctx, stream, stream_aux, ev_fork, ev_join, ev_tap_done,
                        peers, lw, &ds, d_rope_cs, d_final_norm, d_lm_head, sb, h_ver_buf, h_pos_buf
                    );
                    pthread_barrier_wait(&ctx->host_barrier);
                }
            }
        }
    } else {
        if (rank == 0) {
            ctx->req.prompt = ctx->cli_prompt.data();
            ctx->req.n_prompt = (int)ctx->cli_prompt.size();
            ctx->req.cached_prefix = 0;
            ctx->req.max_new = ctx->max_new;
            ctx->req.cli_print = true;
            ctx->req.sse = NULL;
        }
        pthread_barrier_wait(&ctx->cmd_barrier);
        execute_generation(
            rank, ctx, stream, stream_aux, ev_fork, ev_join, ev_tap_done,
            peers, lw, &ds, d_rope_cs, d_final_norm, d_lm_head,
            sb, verify_exec, dspark_exec, h_tok_buf, h_ver_buf, h_draft_buf, h_pos_buf, h_ds_params
        );
        pthread_barrier_wait(&ctx->host_barrier);
    }

    if (verify_exec) cudaGraphExecDestroy(verify_exec);
    if (verify_graph) cudaGraphDestroy(verify_graph);
    if (dspark_exec) cudaGraphExecDestroy(dspark_exec);
    if (dspark_graph) cudaGraphDestroy(dspark_graph);
    cudaFreeHost(h_tok_buf); cudaFreeHost(h_ver_buf); cudaFreeHost(h_draft_buf);
    cudaFreeHost(h_pos_buf); cudaFreeHost(h_ds_params);
    cudaEventDestroy(ev_fork); cudaEventDestroy(ev_join); cudaEventDestroy(ev_tap_done);
    cudaStreamDestroy(stream_aux); cudaStreamDestroy(stream);
    return NULL;
}

static void parse_csv_tokens(const char *s, std::vector<int> &out) {
    out.clear();
    const char *p = s;
    while (*p) {
        while (*p == ' ' || *p == ',' || *p == '\n' || *p == '\r' || *p == '\t') p++;
        if (!*p) break;
        char *endp = NULL;
        long v = strtol(p, &endp, 10);
        if (endp == p) break;
        out.push_back((int)v);
        p = endp;
    }
}

int main(int argc, char **argv) {
    const char *model_dir = NULL;
    const char *dspark_dir = NULL;
    const char *tokens_str = NULL;
    const char *tokens_file = NULL;
    const char *prompt_text = NULL;
    const char *tok_path = NULL;
    const char *serve_host = "127.0.0.1";
    int serve_port = 8091;
    int serve_mode = 0;
    int max_new = 150;
    int max_seq = ER_DEFAULT_MAX_SEQ;
    int spec_k = 7;
    int prefill_chunk = 128;
    int use_graph = 1;
    int do_diag = 0;
    int do_profile = 0;

    for (int i = 1; i < argc; i++) {
        if (strcmp(argv[i], "--model-dir") == 0 && i + 1 < argc) model_dir = argv[++i];
        else if (strcmp(argv[i], "--dspark-dir") == 0 && i + 1 < argc) dspark_dir = argv[++i];
        else if (strcmp(argv[i], "--tokens") == 0 && i + 1 < argc) tokens_str = argv[++i];
        else if (strcmp(argv[i], "--tokens-file") == 0 && i + 1 < argc) tokens_file = argv[++i];
        else if (strcmp(argv[i], "--prompt") == 0 && i + 1 < argc) prompt_text = argv[++i];
        else if (strcmp(argv[i], "--tokenizer") == 0 && i + 1 < argc) tok_path = argv[++i];
        else if (strcmp(argv[i], "--max-new") == 0 && i + 1 < argc) max_new = atoi(argv[++i]);
        else if (strcmp(argv[i], "--max-seq") == 0 && i + 1 < argc) max_seq = atoi(argv[++i]);
        else if (strcmp(argv[i], "--spec-k") == 0 && i + 1 < argc) spec_k = atoi(argv[++i]);
        else if (strcmp(argv[i], "--prefill-chunk") == 0 && i + 1 < argc) prefill_chunk = atoi(argv[++i]);
        else if (strcmp(argv[i], "--serve") == 0) serve_mode = 1;
        else if (strcmp(argv[i], "--host") == 0 && i + 1 < argc) serve_host = argv[++i];
        else if (strcmp(argv[i], "--port") == 0 && i + 1 < argc) serve_port = atoi(argv[++i]);
        else if (strcmp(argv[i], "--no-graph") == 0) use_graph = 0;
        else if (strcmp(argv[i], "--diag") == 0) do_diag = 1;
        else if (strcmp(argv[i], "--profile") == 0) do_profile = 1;
        else if (strcmp(argv[i], "--threads") == 0 && i + 1 < argc) i++;
    }
    if (!model_dir || !dspark_dir) {
        fprintf(stderr,
            "usage: psionic-ergo-tp16-dspark --model-dir DIR --dspark-dir DIR\n"
            "  [--serve --host 127.0.0.1 --port 8091] [--tokens ID,... | --tokens-file PATH | --prompt TEXT]\n"
            "  [--max-new 150] [--max-seq 32768] [--spec-k 7] [--prefill-chunk 128] [--diag] [--profile] [--no-graph]\n");
        return 2;
    }
    if (spec_k < 1) spec_k = 1;
    if (spec_k > DS_BLOCK) spec_k = DS_BLOCK;
    if (prefill_chunk < 8) prefill_chunk = 8;
    if (prefill_chunk > B_PREFILL_MAX) prefill_chunk = B_PREFILL_MAX;
    if (max_seq < 1024) max_seq = 1024;

    SharedCtx ctx;
    ctx.model_dir = model_dir;
    ctx.dspark_dir = dspark_dir;
    ctx.serve_host = serve_host;
    ctx.serve_port = serve_port;
    ctx.serve_mode = serve_mode;
    ctx.max_new = max_new;
    ctx.max_seq = max_seq;
    ctx.spec_k = spec_k;
    ctx.prefill_chunk = prefill_chunk;
    ctx.use_graph = use_graph;
    ctx.do_diag = do_diag;
    ctx.do_profile = do_profile;
    ctx.cmd = CMD_GENERATE;
    ctx.step_abort = 0;
    ctx.dspark_kv_len = 0;
    ctx.kv_high_water = 0;
    memset(&ctx.peers, 0, sizeof(ctx.peers));

    std::string tok_path_str = tok_path ? std::string(tok_path) : (std::string(model_dir) + "/tokenizer.json");
    ctx.tok_path = tok_path_str.c_str();
    if (serve_mode || prompt_text != NULL) {
        double tt0 = now_sec();
        if (!ctx.tok.load(ctx.tok_path)) {
            fprintf(stderr, "Failed to load tokenizer: %s\n", ctx.tok_path);
            return 1;
        }
        fprintf(stderr, "[ergo-tp16-dspark] loaded tokenizer (%d vocab) in %.2f s\n", ctx.tok.vocab_size, now_sec() - tt0);
    }

    if (!serve_mode) {
        if (tokens_file != NULL) {
            FILE *f = fopen(tokens_file, "rb");
            if (!f) { perror(tokens_file); return 1; }
            fseek(f, 0, SEEK_END); long sz = ftell(f); fseek(f, 0, SEEK_SET);
            std::string buf((size_t)sz, '\0');
            if (fread(&buf[0], 1, (size_t)sz, f) != (size_t)sz) { fclose(f); return 1; }
            fclose(f);
            parse_csv_tokens(buf.c_str(), ctx.cli_prompt);
        } else if (prompt_text != NULL) {
            ctx.tok.encode(prompt_text, ctx.cli_prompt, false);
        } else if (tokens_str != NULL) {
            parse_csv_tokens(tokens_str, ctx.cli_prompt);
        } else {
            ctx.cli_prompt.push_back(2);
        }
        if ((int)ctx.cli_prompt.size() + 16 > ctx.max_seq) {
            fprintf(stderr, "Prompt len %zu exceeds --max-seq %d\n", ctx.cli_prompt.size(), ctx.max_seq);
            return 1;
        }
    }

    Shard s0;
    char path[512];
    snprintf(path, sizeof(path), "%s/model-00001-of-00065.safetensors", model_dir);
    if (!shard_open(&s0, path)) return 1;
    size_t sz = 0;
    ctx.h_tok_emb = (const float *)shard_tensor(&s0, "tok_embeddings.weight", &sz);

    pthread_barrier_init(&ctx.host_barrier, NULL, NRANKS);
    pthread_barrier_init(&ctx.cmd_barrier, NULL, NRANKS);
    pthread_barrier_init(&ctx.step_barrier, NULL, NRANKS);

    pthread_t th[NRANKS];
    WorkerArg args[NRANKS];
    for (int r = 0; r < NRANKS; r++) {
        args[r].rank = r;
        args[r].ctx = &ctx;
        if (pthread_create(&th[r], NULL, worker_thread, &args[r]) != 0) { perror("pthread_create"); return 1; }
    }
    for (int r = 0; r < NRANKS; r++) pthread_join(th[r], NULL);
    pthread_barrier_destroy(&ctx.host_barrier);
    pthread_barrier_destroy(&ctx.cmd_barrier);
    pthread_barrier_destroy(&ctx.step_barrier);
    shard_close(&s0);
    return 0;
}
