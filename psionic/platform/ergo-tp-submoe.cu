/* Firm reason: 5 (native single-host TP=8 / TP=4 / TP=16 NVSwitch/NVLink Tensor Core BF16 + Q8_0 trunk + MXFP4 dynamic Sub-MoE + Split-KV Flash-Decoding + lossless Amazon-FMR/Ergo-dspark CUDA Graph engine + OpenAI HTTP SSE server for 564B Ergo-E128 and Ergo variants; math matches psionic/lib/ergo/submoe.coax) */
/* psionic-ergo-tp-submoe: 64-layer Ergo Sub-MoE (e.g. 564.25B Ergo-E128 / E64 / E256) +
 * 5-layer Qwen3 Ergo-dspark speculative decoding + OpenAI HTTP SSE server across
 * single-host TP=8 (8x A100-SXM4-40GB, a2-highgpu-8g) as well as TP=4 and TP=16:
 *   - Compile-time -DTP_RANKS=8 (default) / 4 / 16 with exact KV sharding (KV_LOCAL_HEADS=1
 *     at TP=8 with zero replication; KV_LOCAL_HEADS=2 at TP=4; 2x KV replication at TP=16)
 *   - Dynamic num_experts in [8, 256] parsed from config.json (e.g. 128 for Ergo-E128)
 *   - Fast parallel on-load BF16 -> Q8_0 dense-trunk quantization (--q8-trunk, auto-enabled on
 *     40 GB GPUs) + UVA pinned host F32 tok_embeddings (--pinned-emb) so 564B Ergo-E128 +
 *     TP=8 Ergo-dspark + 16K/32K KV cache fits 100% in 8x A100-40GB (~37.5 GiB/GPU, zero spill!)
 *   - Inline register Q8_0 -> BF16x2 dequant inside mma.sync.aligned.m16n8k16 Tensor Core tiles
 *     (zero HBM staging buffer, bit-identical per-token reduction across B=1 and B=8!) plus
 *     optional B=1 dp4a vectorized int8 dot (--q8-dp4a)
 *   - Cyclic-stripe Split-KV global GQA (100% B- and pos0-invariant floating-point order!)
 *   - Full 64-layer target verify pass AND 5-layer DSpark draft pass captured as CUDA Graphs
 *   - Built-in HuggingFace BPE tokenizer.json & OpenAI HTTP SSE server (--serve)
 *
 * Build:
 *   nvcc -O3 -arch=sm_80 -use_fast_math -std=c++14 psionic/platform/ergo-tp-submoe.cu -o psionic-ergo-tp-submoe -lm -lpthread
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

#ifndef TP_RANKS
#define TP_RANKS 8
#endif
#if TP_RANKS != 4 && TP_RANKS != 8 && TP_RANKS != 16
#error "TP_RANKS must be 4, 8, or 16"
#endif

#ifndef ER_KV_FP32
#define ER_KV_FP32 0
#endif
#ifndef ER_P2P_BF16
#define ER_P2P_BF16 1
#endif
#ifndef ER_MX_TC
#define ER_MX_TC 1
#endif
#ifndef ER_OVERLAP_AUX
#define ER_OVERLAP_AUX 1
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

#define NRANKS TP_RANKS
#define TP_SIZE TP_RANKS
#define TP_MASK (TP_RANKS - 1)

/* Target Ergo architecture constants */
#define ER_LAYERS 64
#define ER_HIDDEN 8192
#define ER_VOCAB 262144
#define ER_Q_HEADS 64
#define ER_KV_HEADS 8
#define ER_HEAD_DIM 128
#define ER_KV_DIM 1024
#define ER_DENSE_INTER 32768
#define ER_MAX_EXPERTS 256
#define ER_TOP_K 8
#define ER_MOE_INTER 4096
#define ER_SHARED_INTER 8192
#define ER_LOCAL_WINDOW 512
#define ER_GLOBAL_EVERY 4
#define ER_RMS_EPS 1e-12
#define ER_ROPE_THETA 1000000.0
#define ER_ROUTED_SCALE 2.8284271247461903f
#define ER_EOS_TOKEN 1
#define ER_CTRL100_TOKEN 248

/* Local attention ring buffer (4096 slots = 96 MiB BF16 @ TP=8) */
#define LOCAL_KV_SLOTS 4096
#define LOCAL_KV_MASK  (LOCAL_KV_SLOTS - 1)

/* Per-rank TP dimensions (exact for TP=4, TP=8, TP=16) */
#define Q_LOCAL_HEADS    (ER_Q_HEADS / TP_SIZE)
#define KV_LOCAL_HEADS   ((TP_SIZE <= ER_KV_HEADS) ? (ER_KV_HEADS / TP_SIZE) : 1)
#define Q_PER_KV         (Q_LOCAL_HEADS / KV_LOCAL_HEADS)
#define TOK_PER_GQA_BLK  (32 / Q_PER_KV)
#define Q_LOCAL_DIM      (Q_LOCAL_HEADS * ER_HEAD_DIM)
#define KV_LOCAL_DIM     (KV_LOCAL_HEADS * ER_HEAD_DIM)
#define QKV_LOCAL_ROWS   (Q_LOCAL_DIM + 2 * KV_LOCAL_DIM)
#define DENSE_LOCAL_INTER  (ER_DENSE_INTER / TP_SIZE)
#define SHARED_LOCAL_INTER (ER_SHARED_INTER / TP_SIZE)
#define MOE_UP_LOCAL     (ER_MOE_INTER / TP_SIZE)
#define MOE_DN_LOCAL     (ER_HIDDEN / TP_SIZE)
#define VOCAB_LOCAL      (ER_VOCAB / TP_SIZE)
#define P2P_UP_ELEMS     (ER_TOP_K * MOE_UP_LOCAL + SHARED_LOCAL_INTER)

/* Amazon-FMR/Ergo-dspark constants */
#define DS_LAYERS 5
#define DS_INTER 16384
#define DS_LOCAL_INTER (DS_INTER / TP_SIZE)
#define DS_BLOCK 8
#define DS_MASK_TOK 4
#define DS_MARKOV_RANK 256
#define DS_NTAPS 5
#define B_MAX (DS_BLOCK + 1)
#define B_PREFILL_MAX 128
#define MAX_PREFILL_PAIRS (B_PREFILL_MAX * ER_TOP_K)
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

/* ---- Safetensors mmap reader & config.json num_experts parser ------------ */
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

static int parse_model_num_experts(const char *model_dir) {
    char path[512];
    snprintf(path, sizeof(path), "%s/config.json", model_dir);
    FILE *f = fopen(path, "rb");
    if (!f) return 256;
    fseek(f, 0, SEEK_END);
    long sz = ftell(f);
    if (sz <= 0 || sz > 16 * 1024 * 1024) { fclose(f); return 256; }
    fseek(f, 0, SEEK_SET);
    std::string buf((size_t)sz, '\0');
    if (fread(&buf[0], 1, (size_t)sz, f) != (size_t)sz) { fclose(f); return 256; }
    fclose(f);
    EjParser jp{buf.data(), buf.size(), 0};
    EjVal root;
    if (jp.parse_value(root) && root.type == EJ_OBJ) {
        if (const EjVal *ne = root.get("num_experts")) {
            if (ne->type == EJ_NUM && ne->nval >= 8.0 && ne->nval <= 256.0) {
                return (int)ne->nval;
            }
        }
    }
    return 256;
}

/* ---- CUDA device primitives & NVLink/NVSwitch P2P barrier ---------------- */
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
    uint32_t u = (b & 0x0FU) | ((b & 0xF0U) << 12);
    uint32_t s = (u & 0x00080008U) << 12;
    uint32_t m = u & 0x00070007U;
    uint32_t is_nz  = (m | (m >> 1) | (m >> 2)) & 0x00010001U;
    uint32_t is_ge2 = ((m >> 1) | (m >> 2)) & 0x00010001U;
    uint32_t base   = (is_nz << 14) - (is_nz << 8);
    uint32_t off    = (m & (is_ge2 * 7U)) << 6;
    return s | (base + off);
}
__device__ __forceinline__ uint32_t q8pair_to_bf16x2(uint16_t u) {
    int8_t c0 = (int8_t)(u & 0xFFU);
    int8_t c1 = (int8_t)(u >> 8);
    __nv_bfloat162 v = __floats2bfloat162_rn((float)c0, (float)c1);
    return *reinterpret_cast<const uint32_t *>(&v);
}
__device__ __forceinline__ float fp16_bits_to_f32(uint16_t h) {
    return __half2float(*reinterpret_cast<const __half *>(&h));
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
    uint32_t    *arrive[NRANKS];
    p2p_t       *proj[2][NRANKS];
    uint16_t    *up_buf[NRANKS];
    double      *sq9[NRANKS];
    p2p_t       *ex_loc[NRANKS];
    p2p_t       *sh_loc[NRANKS];
    float       *tok_emb[NRANKS];     /* non-NULL when embeddings are sharded in GPU VRAM */
    const float *pinned_tok_emb;      /* non-NULL when embeddings live in UVA pinned host RAM */
    float       *ctx_loc[NRANKS];
    uint16_t    *markov_w1[NRANKS];
    float       *arg_val[NRANKS];
    int         *arg_idx[NRANKS];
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

/* ---- Embedding (UVA pinned host RAM OR sharded GPU VRAM) + RMSNorm ------- */
__global__ void k_embed_norm_batch(
    PeerTable peers, const int * __restrict__ d_tokens,
    const float * __restrict__ norm_w, float * __restrict__ x_out,
    float * __restrict__ normed_f32, uint16_t * __restrict__ normed_bf16
) {
    __shared__ double smem[32];
    int b = blockIdx.x;
    int tid = threadIdx.x;
    int tok = d_tokens[b];
    const float4 *src4 = NULL;
    if (peers.pinned_tok_emb != NULL) {
        src4 = (const float4 *)(peers.pinned_tok_emb + (size_t)tok * ER_HIDDEN);
    } else {
        int owner = tok / VOCAB_LOCAL;
        int local_id = tok - owner * VOCAB_LOCAL;
        src4 = (const float4 *)(peers.tok_emb[owner] + (size_t)local_id * ER_HIDDEN);
    }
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

/* ---- Fast GPU On-Load BF16 -> Q8_0 Quantizer (32 int8 + 1 fp16 scale) ---- */
__global__ void k_quantize_bf16_to_q8_0(
    const uint16_t * __restrict__ src_bf16, size_t n_blocks32,
    int8_t * __restrict__ dst_qs, uint16_t * __restrict__ dst_sc
) {
    size_t blk = (size_t)blockIdx.x * 8U + (size_t)(threadIdx.x >> 5);
    if (blk >= n_blocks32) return;
    int lane = threadIdx.x & 31;
    uint16_t raw = src_bf16[blk * 32U + (size_t)lane];
    float val = __bfloat162float(*reinterpret_cast<const __nv_bfloat16 *>(&raw));
    float amax = fabsf(val);
    #pragma unroll
    for (int off = 16; off > 0; off >>= 1) {
        amax = fmaxf(amax, __shfl_xor_sync(0xffffffffU, amax, off));
    }
    __half h_sc = __float2half(amax / 127.0f);
    float d_rec = __half2float(h_sc);
    float inv_d = (d_rec > 0.0f) ? (1.0f / d_rec) : 0.0f;
    int q = __float2int_rn(val * inv_d);
    if (q < -127) q = -127;
    if (q > 127) q = 127;
    dst_qs[blk * 32U + (size_t)lane] = (int8_t)q;
    if (lane == 0) {
        dst_sc[blk] = *reinterpret_cast<const uint16_t *>(&h_sc);
    }
}

/* ---- Native A100 BF16 Tensor Core GEMMs (DSpark, Router, & --bf16-trunk) -- */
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
        if (b0 + 8 < B) __syncthreads();
    }
}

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
}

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

/* ---- Native A100 Q8_0 Tensor Core GEMMs (Zero HBM Staging, Exact MMA!) --- */
__device__ __forceinline__ void q8_unpack_step16(
    uint2 q0, uint2 q8, int quad, int t, int m_base,
    uint32_t &a0, uint32_t &a1, uint32_t &a2, uint32_t &a3
) {
    int sh16 = (t & 1) << 4;
    uint32_t q0_m0_x = __shfl_sync(0xffffffffU, q0.x, quad + m_base + 0);
    uint32_t q0_m0_y = __shfl_sync(0xffffffffU, q0.y, quad + m_base + 0);
    uint32_t q8_m0_x = __shfl_sync(0xffffffffU, q8.x, quad + m_base + 0);
    uint32_t q8_m0_y = __shfl_sync(0xffffffffU, q8.y, quad + m_base + 0);
    uint32_t q0_m1_x = __shfl_sync(0xffffffffU, q0.x, quad + m_base + 1);
    uint32_t q0_m1_y = __shfl_sync(0xffffffffU, q0.y, quad + m_base + 1);
    uint32_t q8_m1_x = __shfl_sync(0xffffffffU, q8.x, quad + m_base + 1);
    uint32_t q8_m1_y = __shfl_sync(0xffffffffU, q8.y, quad + m_base + 1);

    a0 = q8pair_to_bf16x2((uint16_t)(((t < 2) ? q0_m0_x : q0_m0_y) >> sh16));
    a1 = q8pair_to_bf16x2((uint16_t)(((t < 2) ? q8_m0_x : q8_m0_y) >> sh16));
    a2 = q8pair_to_bf16x2((uint16_t)(((t < 2) ? q0_m1_x : q0_m1_y) >> sh16));
    a3 = q8pair_to_bf16x2((uint16_t)(((t < 2) ? q8_m1_x : q8_m1_y) >> sh16));
}

template <bool RELU2, int WPB, bool ACCUM_ADD, bool ACCUM_SQ9, bool OUT_P2P>
__global__ void __launch_bounds__(WPB * 32, 2) k_q8_tc(
    const int8_t * __restrict__ w_qs, const uint16_t * __restrict__ w_sc,
    const uint16_t * __restrict__ x_bf16,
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
    int quad = g << 2;

    int n_blk = cols >> 5;
    const uint2 *p_g0 = (const uint2 *)(w_qs + (size_t)(row0 + g) * (size_t)cols);
    const uint2 *p_g8 = (const uint2 *)(w_qs + (size_t)(row0 + g + 8) * (size_t)cols);
    const uint16_t *s_g0 = w_sc + (size_t)(row0 + g) * (size_t)n_blk;
    const uint16_t *s_g8 = w_sc + (size_t)(row0 + g + 8) * (size_t)n_blk;
    __shared__ float sm[WPB][16][8];

    for (int b0 = 0; b0 < B; b0 += 8) {
        int c = (B - b0 < 8) ? (B - b0) : 8;
        int bg = (g < c) ? (b0 + g) : b0;
        const uint32_t *x_g = (const uint32_t *)(x_bf16 + (size_t)bg * (size_t)x_stride);

        float d0 = 0.0f, d1 = 0.0f, d2 = 0.0f, d3 = 0.0f;
        for (int blk = wid; blk < n_blk; blk += WPB) {
            uint2 q0 = __ldg(p_g0 + (blk << 2) + t);
            uint2 q8 = __ldg(p_g8 + (blk << 2) + t);
            float sc0 = fp16_bits_to_f32(__ldg(s_g0 + blk));
            float sc8 = fp16_bits_to_f32(__ldg(s_g8 + blk));
            int xbase = (blk << 4) + t;
            float t0 = 0.0f, t1 = 0.0f, t2 = 0.0f, t3 = 0.0f;
            {
                uint32_t a0, a1, a2, a3;
                q8_unpack_step16(q0, q8, quad, t, 0, a0, a1, a2, a3);
                uint32_t bl = __ldg(x_g + xbase), bh = __ldg(x_g + xbase + 4);
                asm volatile("mma.sync.aligned.m16n8k16.row.col.f32.bf16.bf16.f32 {%0,%1,%2,%3},{%4,%5,%6,%7},{%8,%9},{%0,%1,%2,%3};"
                    : "+f"(t0),"+f"(t1),"+f"(t2),"+f"(t3) : "r"(a0),"r"(a1),"r"(a2),"r"(a3),"r"(bl),"r"(bh));
            }
            {
                uint32_t a0, a1, a2, a3;
                q8_unpack_step16(q0, q8, quad, t, 2, a0, a1, a2, a3);
                uint32_t bl = __ldg(x_g + xbase + 8), bh = __ldg(x_g + xbase + 12);
                asm volatile("mma.sync.aligned.m16n8k16.row.col.f32.bf16.bf16.f32 {%0,%1,%2,%3},{%4,%5,%6,%7},{%8,%9},{%0,%1,%2,%3};"
                    : "+f"(t0),"+f"(t1),"+f"(t2),"+f"(t3) : "r"(a0),"r"(a1),"r"(a2),"r"(a3),"r"(bl),"r"(bh));
            }
            d0 = fmaf(t0, sc0, d0); d1 = fmaf(t1, sc0, d1);
            d2 = fmaf(t2, sc8, d2); d3 = fmaf(t3, sc8, d3);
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
        if (b0 + 8 < B) __syncthreads();
    }
}

template <int WPB>
__global__ void __launch_bounds__(WPB * 32, 2) k_q8_tc_splitk(
    const int8_t * __restrict__ w_qs, const uint16_t * __restrict__ w_sc,
    const uint16_t * __restrict__ x_bf16,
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
    int quad = g << 2;

    int n_blk = cols >> 5;
    int blk_per = n_blk / SK;
    int blk0 = sk * blk_per;
    int blk1 = blk0 + blk_per;

    const uint2 *p_g0 = (const uint2 *)(w_qs + (size_t)(row0 + g) * (size_t)cols);
    const uint2 *p_g8 = (const uint2 *)(w_qs + (size_t)(row0 + g + 8) * (size_t)cols);
    const uint16_t *s_g0 = w_sc + (size_t)(row0 + g) * (size_t)n_blk;
    const uint16_t *s_g8 = w_sc + (size_t)(row0 + g + 8) * (size_t)n_blk;

    __shared__ float sm[WPB][16][8];
    float *out_base = out_sk + (size_t)sk * (size_t)B * (size_t)rows;

    for (int b0 = 0; b0 < B; b0 += 8) {
        int c = (B - b0 < 8) ? (B - b0) : 8;
        int bg = (g < c) ? (b0 + g) : b0;
        const uint32_t *x_g = (const uint32_t *)(x_bf16 + (size_t)bg * (size_t)x_stride);

        float d0 = 0.0f, d1 = 0.0f, d2 = 0.0f, d3 = 0.0f;
        for (int blk = blk0 + wid; blk < blk1; blk += WPB) {
            uint2 q0 = __ldg(p_g0 + (blk << 2) + t);
            uint2 q8 = __ldg(p_g8 + (blk << 2) + t);
            float sc0 = fp16_bits_to_f32(__ldg(s_g0 + blk));
            float sc8 = fp16_bits_to_f32(__ldg(s_g8 + blk));
            int xbase = (blk << 4) + t;
            float t0 = 0.0f, t1 = 0.0f, t2 = 0.0f, t3 = 0.0f;
            {
                uint32_t a0, a1, a2, a3;
                q8_unpack_step16(q0, q8, quad, t, 0, a0, a1, a2, a3);
                uint32_t bl = __ldg(x_g + xbase), bh = __ldg(x_g + xbase + 4);
                asm volatile("mma.sync.aligned.m16n8k16.row.col.f32.bf16.bf16.f32 {%0,%1,%2,%3},{%4,%5,%6,%7},{%8,%9},{%0,%1,%2,%3};"
                    : "+f"(t0),"+f"(t1),"+f"(t2),"+f"(t3) : "r"(a0),"r"(a1),"r"(a2),"r"(a3),"r"(bl),"r"(bh));
            }
            {
                uint32_t a0, a1, a2, a3;
                q8_unpack_step16(q0, q8, quad, t, 2, a0, a1, a2, a3);
                uint32_t bl = __ldg(x_g + xbase + 8), bh = __ldg(x_g + xbase + 12);
                asm volatile("mma.sync.aligned.m16n8k16.row.col.f32.bf16.bf16.f32 {%0,%1,%2,%3},{%4,%5,%6,%7},{%8,%9},{%0,%1,%2,%3};"
                    : "+f"(t0),"+f"(t1),"+f"(t2),"+f"(t3) : "r"(a0),"r"(a1),"r"(a2),"r"(a3),"r"(bl),"r"(bh));
            }
            d0 = fmaf(t0, sc0, d0); d1 = fmaf(t1, sc0, d1);
            d2 = fmaf(t2, sc8, d2); d3 = fmaf(t3, sc8, d3);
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

/* 4-Tile (N=32 tokens/block) Q8_0 Tensor Core GEMM for fast chunked prefill (B > 8)! */
template <bool RELU2, int WPB, bool ACCUM_ADD, bool ACCUM_SQ9, bool OUT_P2P>
__global__ void __launch_bounds__(WPB * 32, 2) k_q8_tc_prefill(
    const int8_t * __restrict__ w_qs, const uint16_t * __restrict__ w_sc,
    const uint16_t * __restrict__ x_bf16,
    float * __restrict__ out_f32, uint16_t * __restrict__ out_bf16, p2p_t * __restrict__ out_p2p,
    int rows, int cols, int B, int x_stride, int out_stride,
    const float * __restrict__ out_norm, double * __restrict__ d_sq9
) {
    int row0 = blockIdx.x * 16;
    if (row0 >= rows) return;
    int b_base = blockIdx.y * 32;
    if (b_base >= B) return;

    int tid = threadIdx.x;
    int wid = tid >> 5;
    int lane = tid & 31;
    int g = lane >> 2;
    int t = lane & 3;
    int quad = g << 2;

    int n_blk = cols >> 5;
    const uint2 *p_g0 = (const uint2 *)(w_qs + (size_t)(row0 + g) * (size_t)cols);
    const uint2 *p_g8 = (const uint2 *)(w_qs + (size_t)(row0 + g + 8) * (size_t)cols);
    const uint16_t *s_g0 = w_sc + (size_t)(row0 + g) * (size_t)n_blk;
    const uint16_t *s_g8 = w_sc + (size_t)(row0 + g + 8) * (size_t)n_blk;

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

    for (int blk = wid; blk < n_blk; blk += WPB) {
        uint2 q0 = __ldg(p_g0 + (blk << 2) + t);
        uint2 q8 = __ldg(p_g8 + (blk << 2) + t);
        float sc0 = fp16_bits_to_f32(__ldg(s_g0 + blk));
        float sc8 = fp16_bits_to_f32(__ldg(s_g8 + blk));
        int xbase = (blk << 4) + t;

        float t_acc[4][4];
        #pragma unroll
        for (int nt = 0; nt < 4; nt++) t_acc[nt][0] = t_acc[nt][1] = t_acc[nt][2] = t_acc[nt][3] = 0.0f;
        {
            uint32_t a0, a1, a2, a3;
            q8_unpack_step16(q0, q8, quad, t, 0, a0, a1, a2, a3);
            #pragma unroll
            for (int nt = 0; nt < 4; nt++) {
                uint32_t bl = __ldg(xg[nt] + xbase), bh = __ldg(xg[nt] + xbase + 4);
                asm volatile("mma.sync.aligned.m16n8k16.row.col.f32.bf16.bf16.f32 {%0,%1,%2,%3},{%4,%5,%6,%7},{%8,%9},{%0,%1,%2,%3};"
                    : "+f"(t_acc[nt][0]),"+f"(t_acc[nt][1]),"+f"(t_acc[nt][2]),"+f"(t_acc[nt][3])
                    : "r"(a0),"r"(a1),"r"(a2),"r"(a3),"r"(bl),"r"(bh));
            }
        }
        {
            uint32_t a0, a1, a2, a3;
            q8_unpack_step16(q0, q8, quad, t, 2, a0, a1, a2, a3);
            #pragma unroll
            for (int nt = 0; nt < 4; nt++) {
                uint32_t bl = __ldg(xg[nt] + xbase + 8), bh = __ldg(xg[nt] + xbase + 12);
                asm volatile("mma.sync.aligned.m16n8k16.row.col.f32.bf16.bf16.f32 {%0,%1,%2,%3},{%4,%5,%6,%7},{%8,%9},{%0,%1,%2,%3};"
                    : "+f"(t_acc[nt][0]),"+f"(t_acc[nt][1]),"+f"(t_acc[nt][2]),"+f"(t_acc[nt][3])
                    : "r"(a0),"r"(a1),"r"(a2),"r"(a3),"r"(bl),"r"(bh));
            }
        }
        #pragma unroll
        for (int nt = 0; nt < 4; nt++) {
            d[nt][0] = fmaf(t_acc[nt][0], sc0, d[nt][0]);
            d[nt][1] = fmaf(t_acc[nt][1], sc0, d[nt][1]);
            d[nt][2] = fmaf(t_acc[nt][2], sc8, d[nt][2]);
            d[nt][3] = fmaf(t_acc[nt][3], sc8, d[nt][3]);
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
}

/* Optional B=1 vectorized int8 __dp4a GEMV (--q8-dp4a) */
__global__ void k_quantize_act_q8_1(
    const uint16_t * __restrict__ x_bf16, int cols, int8_t * __restrict__ x_qs, float * __restrict__ x_sc
) {
    int blk = blockIdx.x * 8 + (threadIdx.x >> 5);
    if (blk >= (cols >> 5)) return;
    int lane = threadIdx.x & 31;
    uint16_t raw = x_bf16[blk * 32 + lane];
    float v = __bfloat162float(*reinterpret_cast<const __nv_bfloat16 *>(&raw));
    float amax = fabsf(v);
    for (int off = 16; off > 0; off >>= 1) amax = fmaxf(amax, __shfl_xor_sync(0xffffffffU, amax, off));
    float sc = amax / 127.0f;
    float inv = (sc > 0.0f) ? (1.0f / sc) : 0.0f;
    int q = __float2int_rn(v * inv);
    if (q < -127) q = -127;
    if (q > 127) q = 127;
    x_qs[blk * 32 + lane] = (int8_t)q;
    if (lane == 0) x_sc[blk] = sc;
}

template <bool RELU2, bool ACCUM_SQ9, bool OUT_P2P>
__global__ void k_q8_dp4a_b1(
    const int8_t * __restrict__ w_qs, const uint16_t * __restrict__ w_sc,
    const int8_t * __restrict__ x_qs, const float * __restrict__ x_sc,
    float * __restrict__ out_f32, uint16_t * __restrict__ out_bf16, p2p_t * __restrict__ out_p2p,
    int rows, int cols, const float * __restrict__ out_norm, double * __restrict__ d_sq9
) {
    int wid = threadIdx.x >> 5;
    int lane = threadIdx.x & 31;
    int row = blockIdx.x * 8 + wid;
    if (row >= rows) return;
    int n_blk = cols >> 5;
    const int *w4 = (const int *)(w_qs + (size_t)row * (size_t)cols);
    const uint16_t *sc_r = w_sc + (size_t)row * (size_t)n_blk;
    const int *x4 = (const int *)x_qs;

    float sum = 0.0f;
    int sub = lane & 7;
    int grp = lane >> 3;
    for (int blk = grp; blk < n_blk; blk += 4) {
        int wi = __ldg(w4 + blk * 8 + sub);
        int xi = __ldg(x4 + blk * 8 + sub);
        int dot = __dp4a(wi, xi, 0);
        dot += __shfl_down_sync(0xffffffffU, dot, 4, 8);
        dot += __shfl_down_sync(0xffffffffU, dot, 2, 8);
        dot += __shfl_down_sync(0xffffffffU, dot, 1, 8);
        if (sub == 0) sum = fmaf((float)dot, fp16_bits_to_f32(__ldg(sc_r + blk)) * __ldg(x_sc + blk), sum);
    }
    sum += __shfl_down_sync(0xffffffffU, sum, 16);
    sum += __shfl_down_sync(0xffffffffU, sum, 8);
    if (lane == 0) {
        float v = RELU2 ? ((sum > 0.0f) ? (sum * sum) : 0.0f) : sum;
        if (ACCUM_SQ9) {
            atomicAdd(&d_sq9[8], (double)v * (double)v);
            float vn = v * out_norm[row];
            if (OUT_P2P && out_p2p != NULL) out_p2p[row] = f_to_p2p(vn);
            else if (out_f32 != NULL) out_f32[row] = vn;
        } else {
            if (OUT_P2P && out_p2p != NULL) out_p2p[row] = f_to_p2p(v);
            else if (out_f32 != NULL) out_f32[row] = v;
            if (out_bf16 != NULL) out_bf16[row] = __bfloat16_as_ushort(__float2bfloat16(v));
        }
    }
}

typedef struct {
    uint16_t *bf16;
    int8_t   *qs;
    uint16_t *sc;
    int rows;
    int cols;
} TrunkMat;

template <bool RELU2, int WPB, bool ACCUM_ADD, bool ACCUM_SQ9, bool OUT_P2P>
static inline void launch_trunk_decode(
    const TrunkMat &m, const uint16_t *x_bf16,
    int8_t *d_act_qs, float *d_act_sc, int use_dp4a,
    float *out_f32, uint16_t *out_bf16, p2p_t *out_p2p,
    int B, int x_stride, int out_stride,
    const float *out_norm, double *d_sq9, cudaStream_t s
) {
    if (m.qs != NULL) {
        if (use_dp4a && B == 1 && !ACCUM_ADD) {
            k_quantize_act_q8_1<<<((m.cols >> 5) + 7) / 8, 256, 0, s>>>(x_bf16, m.cols, d_act_qs, d_act_sc);
            k_q8_dp4a_b1<RELU2, ACCUM_SQ9, OUT_P2P><<<(m.rows + 7) / 8, 256, 0, s>>>(
                m.qs, m.sc, d_act_qs, d_act_sc, out_f32, out_bf16, out_p2p, m.rows, m.cols, out_norm, d_sq9);
        } else {
            k_q8_tc<RELU2, WPB, ACCUM_ADD, ACCUM_SQ9, OUT_P2P><<<m.rows / 16, WPB * 32, 0, s>>>(
                m.qs, m.sc, x_bf16, out_f32, out_bf16, out_p2p,
                m.rows, m.cols, B, x_stride, out_stride, out_norm, d_sq9);
        }
    } else {
        k_bf16_tc<RELU2, WPB, ACCUM_ADD, ACCUM_SQ9, OUT_P2P><<<m.rows / 16, WPB * 32, 0, s>>>(
            m.bf16, x_bf16, out_f32, out_bf16, out_p2p,
            m.rows, m.cols, B, x_stride, out_stride, out_norm, d_sq9);
    }
}

template <int WPB>
static inline void launch_trunk_splitk(
    const TrunkMat &m, const uint16_t *x_bf16,
    float *out_sk, int B, int x_stride, int SK, cudaStream_t s
) {
    if (m.qs != NULL) {
        k_q8_tc_splitk<WPB><<<dim3(m.rows / 16, SK), WPB * 32, 0, s>>>(
            m.qs, m.sc, x_bf16, out_sk, m.rows, m.cols, B, x_stride, SK);
    } else {
        k_bf16_tc_splitk<WPB><<<dim3(m.rows / 16, SK), WPB * 32, 0, s>>>(
            m.bf16, x_bf16, out_sk, m.rows, m.cols, B, x_stride, SK);
    }
}

template <bool RELU2, int WPB, bool ACCUM_ADD, bool ACCUM_SQ9, bool OUT_P2P>
static inline void launch_trunk_prefill(
    const TrunkMat &m, const uint16_t *x_bf16,
    float *out_f32, uint16_t *out_bf16, p2p_t *out_p2p,
    int B, int b_tiles32, int x_stride, int out_stride,
    const float *out_norm, double *d_sq9, cudaStream_t s
) {
    if (m.qs != NULL) {
        k_q8_tc_prefill<RELU2, WPB, ACCUM_ADD, ACCUM_SQ9, OUT_P2P><<<dim3(m.rows / 16, b_tiles32), WPB * 32, 0, s>>>(
            m.qs, m.sc, x_bf16, out_f32, out_bf16, out_p2p,
            m.rows, m.cols, B, x_stride, out_stride, out_norm, d_sq9);
    } else {
        k_bf16_tc_prefill<RELU2, WPB, ACCUM_ADD, ACCUM_SQ9, OUT_P2P><<<dim3(m.rows / 16, b_tiles32), WPB * 32, 0, s>>>(
            m.bf16, x_bf16, out_f32, out_bf16, out_p2p,
            m.rows, m.cols, B, x_stride, out_stride, out_norm, d_sq9);
    }
}

/* ---- Target Ergo Attention (KV_LOCAL_HEADS >= 1 + Cyclic Split-KV) ------- */
__global__ void k_qk_norm_rope_kv_batch(
    float * __restrict__ qkv_batch, int SK, int B,
    const float * __restrict__ q_norm, const float * __restrict__ k_norm,
    const float2 * __restrict__ rope_cs,
    kv_t * __restrict__ k_cache, kv_t * __restrict__ v_cache,
    size_t kv_slots_per_head, const int * __restrict__ d_pos0, bool is_local
) {
    int b = blockIdx.y;
    int pos = (*d_pos0) + b;
    size_t slot = is_local ? (size_t)(pos & LOCAL_KV_MASK) : (size_t)pos;
    int head = blockIdx.x;
    int pair = threadIdx.x;
    size_t sk_stride = (size_t)B * QKV_LOCAL_ROWS;
    size_t b_off = (size_t)b * QKV_LOCAL_ROWS;
    float *qkv_local = qkv_batch + b_off;

    if (head >= Q_LOCAL_HEADS + KV_LOCAL_HEADS) {
        int vh = head - (Q_LOCAL_HEADS + KV_LOCAL_HEADS);
        size_t vo = (size_t)head * ER_HEAD_DIM + 2 * pair;
        float v0 = qkv_local[vo], v1 = qkv_local[vo + 1];
        for (int sk = 1; sk < SK; sk++) {
            const float *p = qkv_batch + (size_t)sk * sk_stride + b_off + vo;
            v0 += p[0]; v1 += p[1];
        }
        size_t dst_off = ((size_t)vh * kv_slots_per_head + slot) * ER_HEAD_DIM + 2 * pair;
        v_cache[dst_off]     = f_to_kv(v0);
        v_cache[dst_off + 1] = f_to_kv(v1);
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
        int kh = head - Q_LOCAL_HEADS;
        size_t dst_off = ((size_t)kh * kv_slots_per_head + slot) * ER_HEAD_DIM + 2 * pair;
        k_cache[dst_off]     = f_to_kv(n0);
        k_cache[dst_off + 1] = f_to_kv(n1);
    }
}

/* Unified 32-warp Split-KV Multi-Query Flash-Decoding GQA:
 * Uses cyclic 8-position stripes (global_start + sp*8 + k*(n_splits*8)) so every token at
 * absolute sequence position `my_pos` accumulates the EXACT SAME split partials in the
 * EXACT SAME order regardless of B=1 (--spec-k 0) vs B=8 (--spec-k 7)! */
template <bool BIDIR>
__global__ void k_gqa_flash_split(
    const float * __restrict__ qkv_batch, const kv_t * __restrict__ k_cache, const kv_t * __restrict__ v_cache,
    size_t kv_slots_per_head, uint16_t * __restrict__ out_bf16_batch,
    float * __restrict__ part_m, float * __restrict__ part_l, float * __restrict__ part_o,
    const int * __restrict__ d_pos0, int B, bool is_local, int n_splits
) {
    int tid = threadIdx.x;
    int wid = tid >> 5;
    int lane = tid & 31;
    int kh = blockIdx.z;
    int b_rel = wid / Q_PER_KV;
    int qh_rel = wid % Q_PER_KV;
    int qh = kh * Q_PER_KV + qh_rel;
    int b = blockIdx.x * TOK_PER_GQA_BLK + b_rel;
    int sp = blockIdx.y;
    bool valid_q = (b < B);

    int pos0 = *d_pos0;
    int b_first = blockIdx.x * TOK_PER_GQA_BLK;
    int b_last = b_first + TOK_PER_GQA_BLK - 1;
    if (b_last >= B) b_last = B - 1;
    int pos_first = pos0 + b_first;
    int pos_last  = pos0 + b_last;

    int global_start = (is_local && pos_first + 1 > ER_LOCAL_WINDOW) ? ((pos_first + 1 - ER_LOCAL_WINDOW) & ~7) : 0;
    int global_end   = BIDIR ? (pos0 + DS_BLOCK) : (pos_last + 1);
    int first_tile   = global_start + sp * 8;

    if (first_tile >= global_end) {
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

    const kv_t *kh_cache = k_cache + (size_t)kh * kv_slots_per_head * ER_HEAD_DIM;
    const kv_t *vh_cache = v_cache + (size_t)kh * kv_slots_per_head * ER_HEAD_DIM;
    float m_w = -1e30f, l_w = 0.0f;
    float o0 = 0.0f, o1 = 0.0f, o2 = 0.0f, o3 = 0.0f;
    __shared__ float sm_k[8][ER_HEAD_DIM];
    __shared__ float sm_v[8][ER_HEAD_DIM];

    int stride_t = n_splits * 8;
    for (int t_base = first_tile; t_base < global_end; t_base += stride_t) {
        int cnt = global_end - t_base;
        if (cnt > 8) cnt = 8;
        if (tid < 512) {
            int ki = tid >> 6;
            int d2 = (tid & 63) << 1;
            if (ki < cnt) {
                int t = t_base + ki;
                float2 kv;
                if (BIDIR && t >= pos0) {
                    const float *kp = qkv_batch + (size_t)(t - pos0) * QKV_LOCAL_ROWS + (Q_LOCAL_HEADS + kh) * ER_HEAD_DIM + d2;
                    kv = make_float2(kp[0], kp[1]);
                } else {
                    size_t slot = is_local ? (size_t)(t & LOCAL_KV_MASK) : (size_t)t;
                    kv = ld_kv2(kh_cache + slot * ER_HEAD_DIM + d2);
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
                    const float *vp = qkv_batch + (size_t)(t - pos0) * QKV_LOCAL_ROWS + (Q_LOCAL_HEADS + KV_LOCAL_HEADS + kh) * ER_HEAD_DIM + d2;
                    vv = make_float2(vp[0], vp[1]);
                } else {
                    size_t slot = is_local ? (size_t)(t & LOCAL_KV_MASK) : (size_t)t;
                    vv = ld_kv2(vh_cache + slot * ER_HEAD_DIM + d2);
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

__global__ void k_gqa_decode_local(
    const float * __restrict__ qkv_batch, const kv_t * __restrict__ k_cache, const kv_t * __restrict__ v_cache,
    size_t kv_slots_per_head, uint16_t * __restrict__ out_bf16_batch, const int * __restrict__ d_pos0
) {
    int b = blockIdx.y;
    int pos = (*d_pos0) + b;
    int qh = blockIdx.x;
    int kh = qh / Q_PER_KV;
    int tid = threadIdx.x;
    int wid = tid >> 5;
    int lane = tid & 31;
    int start = (pos + 1 > ER_LOCAL_WINDOW) ? (pos + 1 - ER_LOCAL_WINDOW) : 0;
    int span = pos + 1 - start;
    float scale = rsqrtf((float)ER_HEAD_DIM);

    const float *qp = qkv_batch + (size_t)b * QKV_LOCAL_ROWS + qh * ER_HEAD_DIM;
    const kv_t *kh_cache = k_cache + (size_t)kh * kv_slots_per_head * ER_HEAD_DIM;
    const kv_t *vh_cache = v_cache + (size_t)kh * kv_slots_per_head * ER_HEAD_DIM;
    int l2 = lane * 2;
    float q0 = qp[l2], q1 = qp[l2 + 1], q2 = qp[l2 + 64], q3 = qp[l2 + 65];

    float m_w = -1e30f, l_w = 0.0f;
    float o0 = 0.0f, o1 = 0.0f, o2 = 0.0f, o3 = 0.0f;
    for (int t = wid; t < span; t += 4) {
        size_t slot = (size_t)((start + t) & LOCAL_KV_MASK);
        const kv_t *kp = kh_cache + slot * ER_HEAD_DIM;
        float2 k01 = ld_kv2(kp + l2);
        float2 k23 = ld_kv2(kp + l2 + 64);
        float dot = q0 * k01.x + q1 * k01.y + q2 * k23.x + q3 * k23.y;
        dot = warp_sum_f(dot);
        float sc = __shfl_sync(0xffffffffU, dot, 0) * scale;
        float m_new = fmaxf(m_w, sc);
        float alpha = (l_w > 0.0f) ? expf(m_w - m_new) : 0.0f;
        float beta = expf(sc - m_new);
        const kv_t *vp = vh_cache + slot * ER_HEAD_DIM;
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
    int d  = threadIdx.x;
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

/* ---- Single-Kernel Fused Incast-Free 128-bit P2P Collectives (TP=4/8/16) - */
__global__ void __launch_bounds__(1024, 1) k_ar_post_res_norm_batch(
    int my_rank, PeerTable peers, int pslot,
    const float * __restrict__ post_norm_w, const float2 * __restrict__ resid_bg_rg,
    float * __restrict__ x_batch, uint16_t * __restrict__ x_bf16_batch,
    const float * __restrict__ next_norm_w,
    uint16_t * __restrict__ next_normed_bf16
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
        uint4 v0 = *reinterpret_cast<const uint4 *>(peers.proj[pslot][(my_rank + step + 0) & TP_MASK] + elem_off);
        uint4 v1 = *reinterpret_cast<const uint4 *>(peers.proj[pslot][(my_rank + step + 1) & TP_MASK] + elem_off);
        uint4 v2 = *reinterpret_cast<const uint4 *>(peers.proj[pslot][(my_rank + step + 2) & TP_MASK] + elem_off);
        uint4 v3 = *reinterpret_cast<const uint4 *>(peers.proj[pslot][(my_rank + step + 3) & TP_MASK] + elem_off);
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
        int r = (my_rank + step) & TP_MASK;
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
    int tid = threadIdx.x;

    /* Phase 1: 1-round parallel sq9 reduction across NRANKS peers (full-warp safe!) */
    constexpr int SQ_ACTIVE = (9 * NRANKS + 31) & ~31;
    if (tid < SQ_ACTIVE) {
        int slot = tid / NRANKS;
        int lane_r = tid & TP_MASK;
        int peer = (my_rank + lane_r) & TP_MASK;
        double v = (slot < 9) ? peers.sq9[peer][b * 9 + slot] : 0.0;
        for (int off = NRANKS / 2; off > 0; off >>= 1) {
            v += __shfl_down_sync(0xffffffffU, v, off, NRANKS);
        }
        if (slot < 9 && lane_r == 0) {
            float inv = (float)rsqrt(v / (double)ER_HIDDEN + ER_RMS_EPS);
            s_inv[slot] = inv;
            if (slot < ER_TOP_K) s_winv[slot] = weights_batch[b * ER_TOP_K + slot] * inv;
        }
    }
    __syncthreads();

    /* Each group of (1024 / NRANKS) threads owns one peer GPU (MOE_DN_LOCAL = 8 * THREADS_PER_PEER)! */
    constexpr int THREADS_PER_PEER = 1024 / NRANKS;
    int owner = (my_rank + (tid / THREADS_PER_PEER)) & TP_MASK;
    int loc = tid & (THREADS_PER_PEER - 1);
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
        float4 a = ld_p2p4(ex_p, ex_b4 + (size_t)k * (MOE_DN_LOCAL >> 2) + loc * 2);
        float4 e = ld_p2p4(ex_p, ex_b4 + (size_t)k * (MOE_DN_LOCAL >> 2) + loc * 2 + 1);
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

__global__ void __launch_bounds__(1024, 1) k_ar_qwen_fused(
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
        uint4 v0 = *reinterpret_cast<const uint4 *>(peers.proj[pslot][(my_rank + step + 0) & TP_MASK] + elem_off);
        uint4 v1 = *reinterpret_cast<const uint4 *>(peers.proj[pslot][(my_rank + step + 1) & TP_MASK] + elem_off);
        uint4 v2 = *reinterpret_cast<const uint4 *>(peers.proj[pslot][(my_rank + step + 2) & TP_MASK] + elem_off);
        uint4 v3 = *reinterpret_cast<const uint4 *>(peers.proj[pslot][(my_rank + step + 3) & TP_MASK] + elem_off);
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
        int r = (my_rank + step) & TP_MASK;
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

/* ---- Dynamic num_experts Batched MoE Router + Expert Deduplication ------- */
__global__ void k_route_topk8_batch(
    const float * __restrict__ logits_batch, int SK, int B,
    int num_experts, int gate_rows, const float * __restrict__ bias,
    int * __restrict__ ids_batch, float * __restrict__ weights_batch
) {
    __shared__ float s_score[ER_MAX_EXPERTS];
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

    float s = 0.0f;
    float r = -1e30f;
    if (tid < num_experts) {
        float z = 0.0f;
        size_t sk_stride = (size_t)B * (size_t)gate_rows;
        for (int sk = 0; sk < SK; sk++) {
            z += logits_batch[(size_t)sk * sk_stride + (size_t)b * (size_t)gate_rows + tid];
        }
        s = (z >= 0.0f) ? (1.0f / (1.0f + expf(-z))) : (expf(z) / (1.0f + expf(z)));
        r = s + bias[tid];
    }
    s_score[tid] = s;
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

__global__ void k_group_experts(
    const int * __restrict__ ids_batch, int B, int num_experts, int pairs_stride,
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
    if (tid < num_experts) {
        for (int p = 0; p < total_pairs; p++) if (s_ids[p] == tid) cnt++;
    }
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

__global__ void k_group_experts_split(
    const int * __restrict__ ids_batch, int B, int num_experts, int pairs_stride,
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
    if (tid < num_experts) {
        for (int p = 0; p < total_pairs; p++) {
            if (s_ids[p] == tid) { if (cnt == 0) first_p = p; cnt++; }
        }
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

/* ---- Native A100 MXFP4 Grouped GEMMs (Prefill Tensor Core + Decode C1/CM) */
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

    int expert = d_u_exp[u];
    int cnt = d_u_cnt[u];
    const int *up = d_u_pairs + (size_t)u * (size_t)pairs_stride;

    size_t row_p_b = (size_t)(COLS >> 1);
    size_t row_s_b = (size_t)(COLS >> 5);
    const uint2 *p_g0 = (const uint2 *)(packed + ((size_t)expert * local_rows + row0 + g) * row_p_b);
    const uint2 *p_g8 = (const uint2 *)(packed + ((size_t)expert * local_rows + row0 + g + 8) * row_p_b);
    const uint16_t *s_g0 = (const uint16_t *)(scales + ((size_t)expert * local_rows + row0 + g) * row_s_b);
    const uint16_t *s_g8 = (const uint16_t *)(scales + ((size_t)expert * local_rows + row0 + g + 8) * row_s_b);
    int n_blk2 = COLS >> 6;

    __shared__ float sm[WPB][16][8];

    int c0 = 0;
    while (c0 < cnt) {
        int rem = cnt - c0;
        if (rem > 8) {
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
                int xbase = (blk2 << 5) + t;

                float sc0 = d_ue8m0((uint8_t)(sc0p & 0xFFU));
                float sc8 = d_ue8m0((uint8_t)(sc8p & 0xFFU));
                float t00 = 0.f, t01 = 0.f, t02 = 0.f, t03 = 0.f;
                float t10 = 0.f, t11 = 0.f, t12 = 0.f, t13 = 0.f;
                {
                    uint32_t w0l = __shfl_sync(0xffffffffU, v0.x, quad + 0);
                    uint32_t w0h = __shfl_sync(0xffffffffU, v0.y, quad + 0);
                    uint32_t w8l = __shfl_sync(0xffffffffU, v8.x, quad + 0);
                    uint32_t w8h = __shfl_sync(0xffffffffU, v8.y, quad + 0);
                    uint32_t a0 = e2m1_byte_to_bf16x2((w0l >> sh) & 0xFFU);
                    uint32_t a1 = e2m1_byte_to_bf16x2((w8l >> sh) & 0xFFU);
                    uint32_t a2 = e2m1_byte_to_bf16x2((w0h >> sh) & 0xFFU);
                    uint32_t a3 = e2m1_byte_to_bf16x2((w8h >> sh) & 0xFFU);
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
                    uint32_t a0 = e2m1_byte_to_bf16x2((w0l >> sh) & 0xFFU);
                    uint32_t a1 = e2m1_byte_to_bf16x2((w8l >> sh) & 0xFFU);
                    uint32_t a2 = e2m1_byte_to_bf16x2((w0h >> sh) & 0xFFU);
                    uint32_t a3 = e2m1_byte_to_bf16x2((w8h >> sh) & 0xFFU);
                    uint32_t b0l = __ldg(x0 + xbase + 8), b0h = __ldg(x0 + xbase + 12);
                    uint32_t b1l = __ldg(x1 + xbase + 8), b1h = __ldg(x1 + xbase + 12);
                    asm volatile("mma.sync.aligned.m16n8k16.row.col.f32.bf16.bf16.f32 {%0,%1,%2,%3},{%4,%5,%6,%7},{%8,%9},{%0,%1,%2,%3};"
                        : "+f"(t00),"+f"(t01),"+f"(t02),"+f"(t03) : "r"(a0),"r"(a1),"r"(a2),"r"(a3),"r"(b0l),"r"(b0h));
                    asm volatile("mma.sync.aligned.m16n8k16.row.col.f32.bf16.bf16.f32 {%0,%1,%2,%3},{%4,%5,%6,%7},{%8,%9},{%0,%1,%2,%3};"
                        : "+f"(t10),"+f"(t11),"+f"(t12),"+f"(t13) : "r"(a0),"r"(a1),"r"(a2),"r"(a3),"r"(b1l),"r"(b1h));
                }
                d00 = fmaf(t00, sc0, d00); d01 = fmaf(t01, sc0, d01); d02 = fmaf(t02, sc8, d02); d03 = fmaf(t03, sc8, d03);
                d10 = fmaf(t10, sc0, d10); d11 = fmaf(t11, sc0, d11); d12 = fmaf(t12, sc8, d12); d13 = fmaf(t13, sc8, d13);

                sc0 = d_ue8m0((uint8_t)(sc0p >> 8));
                sc8 = d_ue8m0((uint8_t)(sc8p >> 8));
                t00 = t01 = t02 = t03 = 0.f;
                t10 = t11 = t12 = t13 = 0.f;
                {
                    uint32_t w0l = __shfl_sync(0xffffffffU, v0.x, quad + 2);
                    uint32_t w0h = __shfl_sync(0xffffffffU, v0.y, quad + 2);
                    uint32_t w8l = __shfl_sync(0xffffffffU, v8.x, quad + 2);
                    uint32_t w8h = __shfl_sync(0xffffffffU, v8.y, quad + 2);
                    uint32_t a0 = e2m1_byte_to_bf16x2((w0l >> sh) & 0xFFU);
                    uint32_t a1 = e2m1_byte_to_bf16x2((w8l >> sh) & 0xFFU);
                    uint32_t a2 = e2m1_byte_to_bf16x2((w0h >> sh) & 0xFFU);
                    uint32_t a3 = e2m1_byte_to_bf16x2((w8h >> sh) & 0xFFU);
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
                    uint32_t a0 = e2m1_byte_to_bf16x2((w0l >> sh) & 0xFFU);
                    uint32_t a1 = e2m1_byte_to_bf16x2((w8l >> sh) & 0xFFU);
                    uint32_t a2 = e2m1_byte_to_bf16x2((w0h >> sh) & 0xFFU);
                    uint32_t a3 = e2m1_byte_to_bf16x2((w8h >> sh) & 0xFFU);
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

                float sc0 = d_ue8m0((uint8_t)(sc0p & 0xFFU));
                float sc8 = d_ue8m0((uint8_t)(sc8p & 0xFFU));
                float t0 = 0.f, t1 = 0.f, t2 = 0.f, t3 = 0.f;
                {
                    uint32_t w0l = __shfl_sync(0xffffffffU, v0.x, quad + 0);
                    uint32_t w0h = __shfl_sync(0xffffffffU, v0.y, quad + 0);
                    uint32_t w8l = __shfl_sync(0xffffffffU, v8.x, quad + 0);
                    uint32_t w8h = __shfl_sync(0xffffffffU, v8.y, quad + 0);
                    uint32_t a0 = e2m1_byte_to_bf16x2((w0l >> sh) & 0xFFU);
                    uint32_t a1 = e2m1_byte_to_bf16x2((w8l >> sh) & 0xFFU);
                    uint32_t a2 = e2m1_byte_to_bf16x2((w0h >> sh) & 0xFFU);
                    uint32_t a3 = e2m1_byte_to_bf16x2((w8h >> sh) & 0xFFU);
                    uint32_t bl = __ldg(x0 + xbase), bh = __ldg(x0 + xbase + 4);
                    asm volatile("mma.sync.aligned.m16n8k16.row.col.f32.bf16.bf16.f32 {%0,%1,%2,%3},{%4,%5,%6,%7},{%8,%9},{%0,%1,%2,%3};"
                        : "+f"(t0),"+f"(t1),"+f"(t2),"+f"(t3) : "r"(a0),"r"(a1),"r"(a2),"r"(a3),"r"(bl),"r"(bh));
                }
                {
                    uint32_t w0l = __shfl_sync(0xffffffffU, v0.x, quad + 1);
                    uint32_t w0h = __shfl_sync(0xffffffffU, v0.y, quad + 1);
                    uint32_t w8l = __shfl_sync(0xffffffffU, v8.x, quad + 1);
                    uint32_t w8h = __shfl_sync(0xffffffffU, v8.y, quad + 1);
                    uint32_t a0 = e2m1_byte_to_bf16x2((w0l >> sh) & 0xFFU);
                    uint32_t a1 = e2m1_byte_to_bf16x2((w8l >> sh) & 0xFFU);
                    uint32_t a2 = e2m1_byte_to_bf16x2((w0h >> sh) & 0xFFU);
                    uint32_t a3 = e2m1_byte_to_bf16x2((w8h >> sh) & 0xFFU);
                    uint32_t bl = __ldg(x0 + xbase + 8), bh = __ldg(x0 + xbase + 12);
                    asm volatile("mma.sync.aligned.m16n8k16.row.col.f32.bf16.bf16.f32 {%0,%1,%2,%3},{%4,%5,%6,%7},{%8,%9},{%0,%1,%2,%3};"
                        : "+f"(t0),"+f"(t1),"+f"(t2),"+f"(t3) : "r"(a0),"r"(a1),"r"(a2),"r"(a3),"r"(bl),"r"(bh));
                }
                d0 = fmaf(t0, sc0, d0); d1 = fmaf(t1, sc0, d1); d2 = fmaf(t2, sc8, d2); d3 = fmaf(t3, sc8, d3);

                sc0 = d_ue8m0((uint8_t)(sc0p >> 8));
                sc8 = d_ue8m0((uint8_t)(sc8p >> 8));
                t0 = t1 = t2 = t3 = 0.f;
                {
                    uint32_t w0l = __shfl_sync(0xffffffffU, v0.x, quad + 2);
                    uint32_t w0h = __shfl_sync(0xffffffffU, v0.y, quad + 2);
                    uint32_t w8l = __shfl_sync(0xffffffffU, v8.x, quad + 2);
                    uint32_t w8h = __shfl_sync(0xffffffffU, v8.y, quad + 2);
                    uint32_t a0 = e2m1_byte_to_bf16x2((w0l >> sh) & 0xFFU);
                    uint32_t a1 = e2m1_byte_to_bf16x2((w8l >> sh) & 0xFFU);
                    uint32_t a2 = e2m1_byte_to_bf16x2((w0h >> sh) & 0xFFU);
                    uint32_t a3 = e2m1_byte_to_bf16x2((w8h >> sh) & 0xFFU);
                    uint32_t bl = __ldg(x0 + xbase + 16), bh = __ldg(x0 + xbase + 20);
                    asm volatile("mma.sync.aligned.m16n8k16.row.col.f32.bf16.bf16.f32 {%0,%1,%2,%3},{%4,%5,%6,%7},{%8,%9},{%0,%1,%2,%3};"
                        : "+f"(t0),"+f"(t1),"+f"(t2),"+f"(t3) : "r"(a0),"r"(a1),"r"(a2),"r"(a3),"r"(bl),"r"(bh));
                }
                {
                    uint32_t w0l = __shfl_sync(0xffffffffU, v0.x, quad + 3);
                    uint32_t w0h = __shfl_sync(0xffffffffU, v0.y, quad + 3);
                    uint32_t w8l = __shfl_sync(0xffffffffU, v8.x, quad + 3);
                    uint32_t w8h = __shfl_sync(0xffffffffU, v8.y, quad + 3);
                    uint32_t a0 = e2m1_byte_to_bf16x2((w0l >> sh) & 0xFFU);
                    uint32_t a1 = e2m1_byte_to_bf16x2((w8l >> sh) & 0xFFU);
                    uint32_t a2 = e2m1_byte_to_bf16x2((w0h >> sh) & 0xFFU);
                    uint32_t a3 = e2m1_byte_to_bf16x2((w8h >> sh) & 0xFFU);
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
}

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
        size_t xo = (size_t)(g << 2) + (sub << 1);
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

/* <<<dim3(B, 9), 256>>>: 128-bit uint4 Latin-square P2P AllGather of BF16 up_buf (TP=4/8/16!) */
__global__ void k_gather_up_batch(
    int my_rank, PeerTable peers, uint16_t * __restrict__ h_full_bf16, uint16_t * __restrict__ sh_full_bf16, double * __restrict__ d_sq9
) {
    int b = blockIdx.x;
    int slot = blockIdx.y;
    int tid = threadIdx.x;
    if (slot == 0 && tid < 9) d_sq9[b * 9 + tid] = 0.0;
    constexpr int T_PER_PEER = 256 / NRANKS;
    int r = (my_rank + (tid / T_PER_PEER)) & TP_MASK;
    int c = tid & (T_PER_PEER - 1);

    if (slot < ER_TOP_K) {
        const uint4 *src = (const uint4 *)(peers.up_buf[r] + (size_t)b * P2P_UP_ELEMS + (size_t)slot * MOE_UP_LOCAL);
        uint4 *dst = (uint4 *)(h_full_bf16 + ((size_t)b * ER_TOP_K + slot) * ER_MOE_INTER + (size_t)r * MOE_UP_LOCAL);
        dst[c]              = src[c];
        dst[c + T_PER_PEER] = src[c + T_PER_PEER];
    } else {
        const uint4 *src = (const uint4 *)(peers.up_buf[r] + (size_t)b * P2P_UP_ELEMS + ER_TOP_K * MOE_UP_LOCAL);
        uint4 *dst = (uint4 *)(sh_full_bf16 + (size_t)b * ER_SHARED_INTER + (size_t)r * SHARED_LOCAL_INTER);
        dst[c]                  = src[c];
        dst[c + T_PER_PEER]     = src[c + T_PER_PEER];
        dst[c + 2 * T_PER_PEER] = src[c + 2 * T_PER_PEER];
        dst[c + 3 * T_PER_PEER] = src[c + 3 * T_PER_PEER];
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
        if (tid < s && (sv[tid + s] > sv[tid] || (sv[tid + s] == sv[tid] && si[tid + s] < si[tid]))) {
            sv[tid] = sv[tid + s];
            si[tid] = si[tid + s];
        }
        __syncthreads();
    }
    if (tid == 0) { out_val[b] = sv[0]; out_idx[b] = si[0]; }
}

__global__ void k_fused_p2p_argmax_batch(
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
            int idx = peers.arg_idx[r][b];
            if (v > best_v || (v == best_v && idx < best_i)) { best_v = v; best_i = idx; }
        }
        d_out_toks[b] = best_i;
    }
}

/* ---- DSpark Draft Kernels (Exact for TP=4/8/16 + CUDA Graph safe!) ------- */
__global__ void k_gather_ctx_hidden_norm_dyn(
    PeerTable peers, const int * __restrict__ d_n_ctx,
    const float * __restrict__ hidden_norm_w, uint16_t * __restrict__ ctx_full_bf16
) {
    int c = blockIdx.x;
    if (c >= *d_n_ctx) return;
    __shared__ double smem[32];
    int tid = threadIdx.x;
    int i0 = tid, i1 = tid + 1024;
    constexpr int DN_F4 = MOE_DN_LOCAL >> 2;
    int owner0 = i0 / DN_F4, off0 = i0 & (DN_F4 - 1);
    int owner1 = i1 / DN_F4, off1 = i1 & (DN_F4 - 1);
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
    size_t max_seq, const int * __restrict__ d_n_ctx, const int * __restrict__ d_pos_base
) {
    int c = blockIdx.y;
    if (c >= *d_n_ctx) return;
    int pos = (*d_pos_base) + c;
    int h_idx = blockIdx.x;
    bool is_v = (h_idx >= KV_LOCAL_HEADS);
    int kh = is_v ? (h_idx - KV_LOCAL_HEADS) : h_idx;
    int i = threadIdx.x;
    const float *src = kv_ctx + (size_t)c * (2 * KV_LOCAL_DIM) + (size_t)h_idx * ER_HEAD_DIM;
    size_t dst_off = ((size_t)kh * max_seq + (size_t)pos) * ER_HEAD_DIM;
    if (is_v) {
        v_cache[dst_off + i]      = f_to_kv(src[i]);
        v_cache[dst_off + i + 64] = f_to_kv(src[i + 64]);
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
    k_cache[dst_off + i]      = f_to_kv(n0 * cs.x - n1 * cs.y);
    k_cache[dst_off + i + 64] = f_to_kv(n1 * cs.x + n0 * cs.y);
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

__global__ void k_silu_mul_bf16_batch(
    const float * __restrict__ gate, const float * __restrict__ up, uint16_t * __restrict__ out_bf16, int n_total
) {
    int idx = blockIdx.x * 256 + threadIdx.x;
    if (idx >= n_total) return;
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
    if (row >= VOCAB_LOCAL) return;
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

__global__ void k_p2p_argmax_markov(
    int my_rank, uint32_t *d_seq, PeerTable peers, int m, int * __restrict__ d_prev_tok, int * __restrict__ d_slot_out
) {
    p2p_barrier_warp(my_rank, d_seq, peers);
    if (threadIdx.x == 0) {
        float best_v = peers.arg_val[0][m];
        int best_i = peers.arg_idx[0][m];
        #pragma unroll
        for (int r = 1; r < NRANKS; r++) {
            float v = peers.arg_val[r][m];
            int idx = peers.arg_idx[r][m];
            if (v > best_v || (v == best_v && idx < best_i)) { best_v = v; best_i = idx; }
        }
        *d_prev_tok = best_i;
        *d_slot_out = best_i;
    }
}

/* ---- Per-GPU bump slab allocator & parallel BF16 / Q8_0 upload helpers --- */
typedef struct { uint8_t *base; size_t cap; size_t used; } GpuSlab;

static void slab_init(GpuSlab *slab, size_t bytes) {
    CUDA_CHECK(cudaMalloc(&slab->base, bytes));
    slab->cap = bytes;
    slab->used = 0;
}

static void *slab_alloc(GpuSlab *slab, size_t bytes) {
    size_t aligned = (bytes + 255ULL) & ~255ULL;
    if (slab->used + aligned > slab->cap) {
        fprintf(stderr, "Slab OOM %zu + %zu > %zu (%.2f GiB > %.2f GiB)\n",
                slab->used, aligned, slab->cap,
                (double)(slab->used + aligned) / (1024.0 * 1024.0 * 1024.0),
                (double)slab->cap / (1024.0 * 1024.0 * 1024.0));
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
    for (int r = 0; r < rows; r++) {
        memcpy(tmp + (size_t)r * sub_cols, src + (size_t)r * full_cols + col0, (size_t)sub_cols * sizeof(uint16_t));
    }
    uint16_t *dst = (uint16_t *)up_raw(slab, tmp, (size_t)rows * sub_cols * sizeof(uint16_t));
    free(tmp);
    return dst;
}

static uint16_t *up_bf16_t_padded(GpuSlab *slab, const uint16_t *src, int in_dim, int full_out, int padded_out) {
    uint16_t *tmp = (uint16_t *)calloc((size_t)padded_out * (size_t)in_dim, sizeof(uint16_t));
    for (int i = 0; i < in_dim; i++) {
        for (int o = 0; o < full_out; o++) {
            tmp[(size_t)o * in_dim + i] = src[(size_t)i * full_out + o];
        }
    }
    uint16_t *dst = (uint16_t *)up_raw(slab, tmp, (size_t)padded_out * (size_t)in_dim * sizeof(uint16_t));
    free(tmp);
    return dst;
}

static TrunkMat up_trunk_mat(
    GpuSlab *slab, cudaStream_t stream, uint16_t *d_stage, size_t stage_elems,
    const uint16_t *h_src, int rows, int cols, int q8_trunk
) {
    TrunkMat m;
    m.bf16 = NULL; m.qs = NULL; m.sc = NULL;
    m.rows = rows; m.cols = cols;
    size_t total_elems = (size_t)rows * (size_t)cols;
    if (!q8_trunk) {
        m.bf16 = (uint16_t *)up_raw(slab, h_src, total_elems * sizeof(uint16_t));
        return m;
    }
    size_t total_blks = total_elems / 32U;
    m.qs = (int8_t *)slab_alloc(slab, total_elems * sizeof(int8_t));
    m.sc = (uint16_t *)slab_alloc(slab, total_blks * sizeof(uint16_t));
    if (slab->used + stage_elems * sizeof(uint16_t) > slab->cap) {
        fprintf(stderr, "Q8 stage overlap %zu + %zu > %zu\n", slab->used, stage_elems * 2, slab->cap);
        exit(1);
    }
    size_t off = 0;
    while (off < total_elems) {
        size_t chunk = total_elems - off;
        if (chunk > stage_elems) chunk = stage_elems;
        size_t cblks = chunk / 32U;
        CUDA_CHECK(cudaMemcpyAsync(d_stage, h_src + off, chunk * sizeof(uint16_t), cudaMemcpyHostToDevice, stream));
        k_quantize_bf16_to_q8_0<<<(unsigned int)((cblks + 7U) / 8U), 256, 0, stream>>>(
            d_stage, cblks, m.qs + off, m.sc + (off / 32U));
        off += chunk;
    }
    CUDA_CHECK(cudaStreamSynchronize(stream));
    return m;
}

static TrunkMat up_trunk_col_slice(
    GpuSlab *slab, cudaStream_t stream, uint16_t *d_stage, size_t stage_elems,
    const uint16_t *src, int rows, int full_cols, int col0, int sub_cols, int q8_trunk
) {
    uint16_t *tmp = (uint16_t *)malloc((size_t)rows * (size_t)sub_cols * sizeof(uint16_t));
    for (int r = 0; r < rows; r++) {
        memcpy(tmp + (size_t)r * sub_cols, src + (size_t)r * full_cols + col0, (size_t)sub_cols * sizeof(uint16_t));
    }
    TrunkMat m = up_trunk_mat(slab, stream, d_stage, stage_elems, tmp, rows, sub_cols, q8_trunk);
    free(tmp);
    return m;
}

static TrunkMat up_trunk_t_row_slice(
    GpuSlab *slab, cudaStream_t stream, uint16_t *d_stage, size_t stage_elems,
    const uint16_t *src, int in_dim, int full_out, int out0, int sub_out, int q8_trunk
) {
    uint16_t *tmp = (uint16_t *)malloc((size_t)sub_out * (size_t)in_dim * sizeof(uint16_t));
    for (int i = 0; i < in_dim; i++) {
        for (int o = 0; o < sub_out; o++) {
            tmp[(size_t)o * in_dim + i] = src[(size_t)i * full_out + (out0 + o)];
        }
    }
    TrunkMat m = up_trunk_mat(slab, stream, d_stage, stage_elems, tmp, sub_out, in_dim, q8_trunk);
    free(tmp);
    return m;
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
    TrunkMat wqkv_local, wo;
    TrunkMat dense_up, dense_down;
    uint16_t *gate_t;
    int gate_rows;
    float *router_bias;
    uint8_t *up_proj, *up_proj_scale;
    uint8_t *down_proj, *down_proj_scale;
    float *expert_out_norm;
    TrunkMat shared_up_t, shared_down_t;
    float *shared_out_norm;
    kv_t *k_cache, *v_cache;
    size_t kv_slots;
} LayerWeights;

typedef struct {
    float *in_norm, *post_norm, *q_norm, *k_norm;
    uint16_t *wqkv_local, *wo;
    uint16_t *wgate, *wup, *wdown;
    kv_t *k_cache, *v_cache;
} DSparkLayer;

typedef struct {
    bool loaded;
    uint16_t *fc_slice[DS_NTAPS];
    float *hidden_norm;
    float *norm;
    DSparkLayer layers[DS_LAYERS];
    uint16_t *markov_w1;
    uint16_t *markov_w2;
} DSparkWeights;

enum CmdKind { CMD_EXIT = 0, CMD_GENERATE = 1 };

struct GenReq {
    const int *prompt;
    int n_prompt;
    int cached_prefix;
    int max_new;
    bool cli_print;
    ErgoStreamState *sse;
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
    int num_experts;
    int q8_trunk;     /* -1 = auto, 0 = bf16, 1 = q8_0 */
    int pinned_emb;   /* -1 = auto, 0 = gpu,  1 = host pinned UVA */
    int q8_dp4a;
    const float *h_tok_emb;
    float *h_pinned_emb;
    const float *d_pinned_emb;
    std::vector<int> cli_prompt;
    int max_new;
    int max_seq;
    int max_seq_explicit;
    int spec_k;
    int prefill_chunk;
    int use_graph;
    int do_diag;
    pthread_barrier_t host_barrier;
    pthread_barrier_t cmd_barrier;
    pthread_barrier_t step_barrier;
    volatile int cmd;
    volatile int step_abort;
    GenReq req;
    std::vector<int> kv_tokens;
    int dspark_kv_len;
    int kv_high_water;
    double slab_used_gib[NRANKS];
    double slab_cap_gib[NRANKS];
    double vram_free_gib[NRANKS];
    double vram_total_gib[NRANKS];
    ErgoTokenizer tok;
    PeerTable peers;
};

typedef struct { int rank; SharedCtx *ctx; } WorkerArg;

static int tap_index_for_layer(int l) {
    for (int t = 0; t < DS_NTAPS; t++) if (DS_TAP_LAYERS[t] == l) return t;
    return -1;
}

struct ScratchBufs {
    uint32_t *d_arrive, *d_seq;
    int *d_pos0, *d_ds_params;
    int *d_verify_toks, *d_out_toks, *d_draft_in_toks, *d_prev_tok;
    float *d_x, *d_normed, *d_qkv;
    p2p_t *d_proj0, *d_proj1, *d_ex_local, *d_sh_out_local;
    uint16_t *d_x_bf16, *d_normed_bf16, *d_attn_out_bf16, *d_dense_mid_bf16;
    uint16_t *d_p2p_up, *d_h_full_bf16, *d_sh_full_bf16;
    int8_t *d_act_qs;
    float *d_act_sc;
    float *d_r_logits, *d_r_weights;
    int *d_r_ids, *d_n_unique, *d_u_exp, *d_u_cnt, *d_u_pairs;
    int *d_n_c1, *d_c1_exp, *d_c1_pair;
    double *d_sq9;
    float *d_ctx_loc, *d_dx, *d_dqkv_noise, *d_dkv_ctx, *d_dgate, *d_dup;
    uint16_t *d_ctx_full_bf16, *d_dnorm_bf16, *d_dattn_out_bf16, *d_dmid_bf16;
    float *d_logits, *d_step_logits, *d_arg_val;
    int *d_arg_idx;
    float *d_attn_pm, *d_attn_pl, *d_attn_po;
};

/* ---- Unified Target Forward (B=1, B<=9 DSpark Verify, & B<=128 Prefill!) - */
static void record_target_forward(
    int rank, cudaStream_t stream, cudaStream_t stream_aux,
    cudaEvent_t ev_fork, cudaEvent_t ev_join, cudaEvent_t ev_tap_done,
    PeerTable peers, const LayerWeights *lw, const DSparkWeights *ds, const float2 *d_rope_cs,
    const float *d_final_norm, const TrunkMat &lm_head,
    int num_experts, int use_dp4a, bool do_taps,
    int B, const ScratchBufs &sb, bool do_lm_head, bool lm_last_only
) {
    bool is_prefill = (B > B_MAX);
    int pairs_stride = is_prefill ? B_PREFILL_MAX : B_MAX;
    int max_u_grid = is_prefill ? num_experts : (B * ER_TOP_K);
    if (max_u_grid > num_experts) max_u_grid = num_experts;
    int max_cm_grid = (max_u_grid / 2 > 0) ? (max_u_grid / 2) : 1;
    int q_blocks = (B + TOK_PER_GQA_BLK - 1) / TOK_PER_GQA_BLK;
    int b_tiles32 = (B + 31) / 32;
    bool tap_pending = false;

    k_embed_norm_batch<<<B, 1024, 0, stream>>>(
        peers, sb.d_verify_toks, lw[0].attn_norm, sb.d_x, sb.d_normed, sb.d_normed_bf16);

    for (int l = 0; l < ER_LAYERS; l++) {
        const LayerWeights *w = &lw[l];
        bool is_local = ((l + 1) % ER_GLOBAL_EVERY) != 0;
        int tap = do_taps ? tap_index_for_layer(l) : -1;
        uint16_t *x_bf16_opt = (tap >= 0) ? sb.d_x_bf16 : NULL;

        /* 1. Attention */
        if (is_prefill) {
            launch_trunk_prefill<false, 8, false, false, false>(
                w->wqkv_local, sb.d_normed_bf16, sb.d_qkv, NULL, NULL,
                B, b_tiles32, ER_HIDDEN, QKV_LOCAL_ROWS, NULL, NULL, stream);
            k_qk_norm_rope_kv_batch<<<dim3(Q_LOCAL_HEADS + 2 * KV_LOCAL_HEADS, B), 64, 0, stream>>>(
                sb.d_qkv, 1, B, w->q_norm, w->k_norm, d_rope_cs,
                w->k_cache, w->v_cache, w->kv_slots, sb.d_pos0, is_local);
            int n_sp = is_local ? 1 : GQA_SPLITS_PREFILL;
            k_gqa_flash_split<false><<<dim3(q_blocks, n_sp, KV_LOCAL_HEADS), 1024, 0, stream>>>(
                sb.d_qkv, w->k_cache, w->v_cache, w->kv_slots, sb.d_attn_out_bf16,
                sb.d_attn_pm, sb.d_attn_pl, sb.d_attn_po, sb.d_pos0, B, is_local, n_sp);
            if (n_sp > 1) {
                k_gqa_flash_merge<<<dim3(Q_LOCAL_HEADS, B), 128, 0, stream>>>(
                    sb.d_attn_pm, sb.d_attn_pl, sb.d_attn_po, sb.d_attn_out_bf16, n_sp);
            }
        } else {
            launch_trunk_splitk<8>(w->wqkv_local, sb.d_normed_bf16, sb.d_qkv, B, ER_HIDDEN, 2, stream);
            k_qk_norm_rope_kv_batch<<<dim3(Q_LOCAL_HEADS + 2 * KV_LOCAL_HEADS, B), 64, 0, stream>>>(
                sb.d_qkv, 2, B, w->q_norm, w->k_norm, d_rope_cs,
                w->k_cache, w->v_cache, w->kv_slots, sb.d_pos0, is_local);
            if (is_local) {
                k_gqa_decode_local<<<dim3(Q_LOCAL_HEADS, B), 128, 0, stream>>>(
                    sb.d_qkv, w->k_cache, w->v_cache, w->kv_slots, sb.d_attn_out_bf16, sb.d_pos0);
            } else {
                k_gqa_flash_split<false><<<dim3(q_blocks, GQA_SPLITS_GLOBAL, KV_LOCAL_HEADS), 1024, 0, stream>>>(
                    sb.d_qkv, w->k_cache, w->v_cache, w->kv_slots, sb.d_attn_out_bf16,
                    sb.d_attn_pm, sb.d_attn_pl, sb.d_attn_po, sb.d_pos0, B, false, GQA_SPLITS_GLOBAL);
                k_gqa_flash_merge<<<dim3(Q_LOCAL_HEADS, B), 128, 0, stream>>>(
                    sb.d_attn_pm, sb.d_attn_pl, sb.d_attn_po, sb.d_attn_out_bf16, GQA_SPLITS_GLOBAL);
            }
        }

        if (is_prefill) {
            launch_trunk_prefill<false, 4, false, false, true>(
                w->wo, sb.d_attn_out_bf16, NULL, NULL, sb.d_proj0,
                B, b_tiles32, Q_LOCAL_DIM, ER_HIDDEN, NULL, NULL, stream);
        } else {
            launch_trunk_decode<false, 4, false, false, true>(
                w->wo, sb.d_attn_out_bf16, sb.d_act_qs, sb.d_act_sc, use_dp4a,
                NULL, NULL, sb.d_proj0, B, Q_LOCAL_DIM, ER_HIDDEN, NULL, NULL, stream);
        }

        k_p2p_barrier<<<1, 32, 0, stream>>>(rank, sb.d_seq, peers);
        k_ar_post_res_norm_batch<<<B, 1024, 0, stream>>>(
            rank, peers, 0, w->post_attn_norm, w->post_attn_bg_rg,
            sb.d_x, NULL, w->ffn_norm, sb.d_normed_bf16);

        /* 2. FFN */
        const float *next_nw = (l + 1 < ER_LAYERS) ? lw[l + 1].attn_norm : (do_lm_head ? d_final_norm : NULL);
        if (l == 0) {
            if (is_prefill) {
                launch_trunk_prefill<true, 8, false, false, false>(
                    w->dense_up, sb.d_normed_bf16, NULL, sb.d_dense_mid_bf16, NULL,
                    B, b_tiles32, ER_HIDDEN, DENSE_LOCAL_INTER, NULL, NULL, stream);
                launch_trunk_prefill<false, 4, false, false, true>(
                    w->dense_down, sb.d_dense_mid_bf16, NULL, NULL, sb.d_proj1,
                    B, b_tiles32, DENSE_LOCAL_INTER, ER_HIDDEN, NULL, NULL, stream);
            } else {
                launch_trunk_decode<true, 8, false, false, false>(
                    w->dense_up, sb.d_normed_bf16, sb.d_act_qs, sb.d_act_sc, use_dp4a,
                    NULL, sb.d_dense_mid_bf16, NULL, B, ER_HIDDEN, DENSE_LOCAL_INTER, NULL, NULL, stream);
                launch_trunk_decode<false, 4, false, false, true>(
                    w->dense_down, sb.d_dense_mid_bf16, sb.d_act_qs, sb.d_act_sc, use_dp4a,
                    NULL, NULL, sb.d_proj1, B, DENSE_LOCAL_INTER, ER_HIDDEN, NULL, NULL, stream);
            }
            k_p2p_barrier<<<1, 32, 0, stream>>>(rank, sb.d_seq, peers);
            k_ar_post_res_norm_batch<<<B, 1024, 0, stream>>>(
                rank, peers, 1, w->post_ffn_norm, w->post_ffn_bg_rg,
                sb.d_x, x_bf16_opt, next_nw, sb.d_normed_bf16);
        } else {
            if (is_prefill) {
                k_bf16_tc_prefill<false, 8, false, false, false><<<dim3(w->gate_rows / 16, b_tiles32), 256, 0, stream>>>(
                    w->gate_t, sb.d_normed_bf16, sb.d_r_logits, NULL, NULL,
                    w->gate_rows, ER_HIDDEN, B, ER_HIDDEN, w->gate_rows, NULL, NULL);
                k_route_topk8_batch<<<B, 256, 0, stream>>>(
                    sb.d_r_logits, 1, B, num_experts, w->gate_rows, w->router_bias, sb.d_r_ids, sb.d_r_weights);
                k_group_experts<<<1, 256, 0, stream>>>(
                    sb.d_r_ids, B, num_experts, pairs_stride, sb.d_n_unique, sb.d_u_exp, sb.d_u_cnt, sb.d_u_pairs);
            } else {
                k_bf16_tc_splitk<4><<<dim3(w->gate_rows / 16, 8), 128, 0, stream>>>(
                    w->gate_t, sb.d_normed_bf16, sb.d_r_logits, w->gate_rows, ER_HIDDEN, B, ER_HIDDEN, 8);
                k_route_topk8_batch<<<B, 256, 0, stream>>>(
                    sb.d_r_logits, 8, B, num_experts, w->gate_rows, w->router_bias, sb.d_r_ids, sb.d_r_weights);
                k_group_experts_split<<<1, 256, 0, stream>>>(
                    sb.d_r_ids, B, num_experts, pairs_stride,
                    sb.d_n_c1, sb.d_c1_exp, sb.d_c1_pair,
                    sb.d_n_unique, sb.d_u_exp, sb.d_u_cnt, sb.d_u_pairs);
            }

#if ER_OVERLAP_AUX
            CUDA_CHECK(cudaEventRecord(ev_fork, stream));
            CUDA_CHECK(cudaStreamWaitEvent(stream_aux, ev_fork, 0));
            cudaStream_t sh_stream = stream_aux;
#else
            cudaStream_t sh_stream = stream;
#endif
            if (is_prefill) {
                launch_trunk_prefill<true, 8, false, false, false>(
                    w->shared_up_t, sb.d_normed_bf16, NULL, sb.d_p2p_up + ER_TOP_K * MOE_UP_LOCAL, NULL,
                    B, b_tiles32, ER_HIDDEN, P2P_UP_ELEMS, NULL, NULL, sh_stream);
                k_mx_tc_grouped<true, ER_HIDDEN, 8><<<dim3(MOE_UP_LOCAL / 16, max_u_grid), 256, 0, stream>>>(
                    w->up_proj, w->up_proj_scale, sb.d_n_unique, sb.d_u_exp, sb.d_u_cnt, sb.d_u_pairs, pairs_stride,
                    sb.d_normed_bf16, sb.d_p2p_up, NULL, MOE_UP_LOCAL, NULL, NULL);
            } else {
                launch_trunk_decode<true, 8, false, false, false>(
                    w->shared_up_t, sb.d_normed_bf16, sb.d_act_qs, sb.d_act_sc, use_dp4a,
                    NULL, sb.d_p2p_up + ER_TOP_K * MOE_UP_LOCAL, NULL, B, ER_HIDDEN, P2P_UP_ELEMS, NULL, NULL, sh_stream);
                k_mx_u2_bf16_cm<true, ER_HIDDEN, 8><<<dim3(MOE_UP_LOCAL / 4, max_cm_grid), 256, 0, sh_stream>>>(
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
            k_gather_up_batch<<<dim3(B, 9), 256, 0, stream>>>(
                rank, peers, sb.d_h_full_bf16, sb.d_sh_full_bf16, sb.d_sq9);

#if ER_OVERLAP_AUX
            CUDA_CHECK(cudaEventRecord(ev_fork, stream));
            CUDA_CHECK(cudaStreamWaitEvent(stream_aux, ev_fork, 0));
#endif
            if (is_prefill) {
                launch_trunk_prefill<false, 8, false, true, true>(
                    w->shared_down_t, sb.d_sh_full_bf16, NULL, NULL, sb.d_sh_out_local,
                    B, b_tiles32, ER_SHARED_INTER, MOE_DN_LOCAL, w->shared_out_norm, sb.d_sq9, sh_stream);
                k_mx_tc_grouped<false, ER_MOE_INTER, 4><<<dim3(MOE_DN_LOCAL / 16, max_u_grid), 128, 0, stream>>>(
                    w->down_proj, w->down_proj_scale, sb.d_n_unique, sb.d_u_exp, sb.d_u_cnt, sb.d_u_pairs, pairs_stride,
                    sb.d_h_full_bf16, NULL, sb.d_ex_local, MOE_DN_LOCAL, w->expert_out_norm, sb.d_sq9);
            } else {
                launch_trunk_decode<false, 8, false, true, true>(
                    w->shared_down_t, sb.d_sh_full_bf16, sb.d_act_qs, sb.d_act_sc, use_dp4a,
                    NULL, NULL, sb.d_sh_out_local, B, ER_SHARED_INTER, MOE_DN_LOCAL, w->shared_out_norm, sb.d_sq9, sh_stream);
                k_mx_u2_bf16_cm<false, ER_MOE_INTER, 4><<<dim3(MOE_DN_LOCAL / 4, max_cm_grid), 128, 0, sh_stream>>>(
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
        launch_trunk_decode<false, 4, false, false, false>(
            lm_head, lm_in, sb.d_act_qs, sb.d_act_sc, use_dp4a,
            sb.d_logits, NULL, NULL, lm_B, ER_HIDDEN, VOCAB_LOCAL, NULL, NULL, stream);
        k_argmax_local_batch<<<lm_B, 256, 0, stream>>>(sb.d_logits, sb.d_arg_val, sb.d_arg_idx, rank * VOCAB_LOCAL);
        k_fused_p2p_argmax_batch<<<1, 32, 0, stream>>>(rank, sb.d_seq, peers, lm_B, sb.d_out_toks);
    }
}

static void run_dspark_kv_prefill(
    int rank, cudaStream_t stream, PeerTable peers,
    const DSparkWeights *ds, const float2 *d_rope_cs, size_t max_seq,
    int chunk, int pos_base, const ScratchBufs &sb, int *h_ds_params
) {
    if (chunk <= 0 || !ds->loaded) return;
    h_ds_params[0] = chunk;
    h_ds_params[1] = pos_base;
    h_ds_params[2] = pos_base + chunk;
    CUDA_CHECK(cudaMemcpyAsync(sb.d_ds_params, h_ds_params, 3 * sizeof(int), cudaMemcpyHostToDevice, stream));
    k_p2p_barrier<<<1, 32, 0, stream>>>(rank, sb.d_seq, peers);
    k_gather_ctx_hidden_norm_dyn<<<chunk, 1024, 0, stream>>>(peers, &sb.d_ds_params[0], ds->hidden_norm, sb.d_ctx_full_bf16);

    int b_tiles32 = (chunk + 31) / 32;
    int kv_rows = 2 * KV_LOCAL_DIM;
    for (int dl = 0; dl < DS_LAYERS; dl++) {
        const DSparkLayer *w = &ds->layers[dl];
        const uint16_t *wkv_local = w->wqkv_local + (size_t)Q_LOCAL_DIM * ER_HIDDEN;
        if (chunk > 8) {
            k_bf16_tc_prefill<false, 8, false, false, false><<<dim3(kv_rows / 16, b_tiles32), 256, 0, stream>>>(
                wkv_local, sb.d_ctx_full_bf16, sb.d_dkv_ctx, NULL, NULL,
                kv_rows, ER_HIDDEN, chunk, ER_HIDDEN, kv_rows, NULL, NULL);
        } else {
            k_bf16_tc<false, 8, false, false, false><<<kv_rows / 16, 256, 0, stream>>>(
                wkv_local, sb.d_ctx_full_bf16, sb.d_dkv_ctx, NULL, NULL,
                kv_rows, ER_HIDDEN, chunk, ER_HIDDEN, kv_rows, NULL, NULL);
        }
        k_dspark_ctx_kv_store_dyn<<<dim3(2 * KV_LOCAL_HEADS, chunk), 64, 0, stream>>>(
            sb.d_dkv_ctx, w->k_norm, d_rope_cs, w->k_cache, w->v_cache, max_seq, &sb.d_ds_params[0], &sb.d_ds_params[1]);
    }
}

static void record_dspark_draft(
    int rank, cudaStream_t stream, cudaStream_t stream_aux,
    cudaEvent_t ev_fork, cudaEvent_t ev_join,
    PeerTable peers, const DSparkWeights *ds, const float2 *d_rope_cs,
    size_t max_seq, const TrunkMat &lm_head, int use_dp4a,
    int K, const ScratchBufs &sb
) {
    int kv_rows = 2 * KV_LOCAL_DIM;
    int ds_q_blocks = (DS_BLOCK + TOK_PER_GQA_BLK - 1) / TOK_PER_GQA_BLK;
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
        k_bf16_tc_dynB<8><<<kv_rows / 16, 256, 0, stream>>>(
            wkv_local, sb.d_ctx_full_bf16, sb.d_dkv_ctx,
            kv_rows, ER_HIDDEN, &sb.d_ds_params[0], ER_HIDDEN, kv_rows);
        k_dspark_ctx_kv_store_dyn<<<dim3(2 * KV_LOCAL_HEADS, B_MAX), 64, 0, stream>>>(
            sb.d_dkv_ctx, w->k_norm, d_rope_cs, w->k_cache, w->v_cache, max_seq, &sb.d_ds_params[0], &sb.d_ds_params[1]);

        k_dspark_noise_qk_rope_dyn<<<dim3(Q_LOCAL_HEADS + KV_LOCAL_HEADS, DS_BLOCK), 64, 0, stream>>>(
            sb.d_dqkv_noise, w->q_norm, w->k_norm, d_rope_cs, &sb.d_ds_params[2]);
        k_gqa_flash_split<true><<<dim3(ds_q_blocks, DS_GQA_SPLITS, KV_LOCAL_HEADS), 1024, 0, stream>>>(
            sb.d_dqkv_noise, w->k_cache, w->v_cache, max_seq, sb.d_dattn_out_bf16,
            sb.d_attn_pm, sb.d_attn_pl, sb.d_attn_po, &sb.d_ds_params[2], DS_BLOCK, false, DS_GQA_SPLITS);
        k_gqa_flash_merge<<<dim3(Q_LOCAL_HEADS, DS_BLOCK), 128, 0, stream>>>(
            sb.d_attn_pm, sb.d_attn_pl, sb.d_attn_po, sb.d_dattn_out_bf16, DS_GQA_SPLITS);

        k_bf16_tc<false, 4, false, false, true><<<ER_HIDDEN / 16, 128, 0, stream>>>(
            w->wo, sb.d_dattn_out_bf16, NULL, NULL, sb.d_proj0,
            ER_HIDDEN, Q_LOCAL_DIM, DS_BLOCK, Q_LOCAL_DIM, ER_HIDDEN, NULL, NULL);
        k_p2p_barrier<<<1, 32, 0, stream>>>(rank, sb.d_seq, peers);
        k_ar_qwen_fused<<<DS_BLOCK, 1024, 0, stream>>>(rank, peers, 0, sb.d_dx, w->post_norm, sb.d_dnorm_bf16);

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
        int silu_tot = DS_BLOCK * DS_LOCAL_INTER;
        k_silu_mul_bf16_batch<<<(silu_tot + 255) / 256, 256, 0, stream>>>(
            sb.d_dgate, sb.d_dup, sb.d_dmid_bf16, silu_tot);
        k_bf16_tc<false, 4, false, false, true><<<ER_HIDDEN / 16, 128, 0, stream>>>(
            w->wdown, sb.d_dmid_bf16, NULL, NULL, sb.d_proj1,
            ER_HIDDEN, DS_LOCAL_INTER, DS_BLOCK, DS_LOCAL_INTER, ER_HIDDEN, NULL, NULL);
        k_p2p_barrier<<<1, 32, 0, stream>>>(rank, sb.d_seq, peers);
        k_ar_qwen_fused<<<DS_BLOCK, 1024, 0, stream>>>(
            rank, peers, 1, sb.d_dx, (dl == DS_LAYERS - 1) ? ds->norm : NULL, (dl == DS_LAYERS - 1) ? sb.d_dnorm_bf16 : NULL);
    }

    launch_trunk_decode<false, 4, false, false, false>(
        lm_head, sb.d_dnorm_bf16, sb.d_act_qs, sb.d_act_sc, use_dp4a,
        sb.d_logits, NULL, NULL, K, ER_HIDDEN, VOCAB_LOCAL, NULL, NULL, stream);

    for (int m = 0; m < K; m++) {
        k_markov_add_bias<<<(VOCAB_LOCAL + 7) / 8, 256, 0, stream>>>(
            peers, sb.d_prev_tok, ds->markov_w2, sb.d_logits + (size_t)m * VOCAB_LOCAL, sb.d_step_logits);
        k_argmax_local_batch<<<1, 256, 0, stream>>>(sb.d_step_logits, sb.d_arg_val + m, sb.d_arg_idx + m, rank * VOCAB_LOCAL);
        k_p2p_argmax_markov<<<1, 32, 0, stream>>>(rank, sb.d_seq, peers, m, sb.d_prev_tok, sb.d_verify_toks + (m + 1));
    }
}

/* ---- Execute ONE generation request across all NRANKS GPUs in lockstep --- */
static void execute_generation(
    int rank, SharedCtx *ctx, cudaStream_t stream, cudaStream_t stream_aux,
    cudaEvent_t ev_fork, cudaEvent_t ev_join, cudaEvent_t ev_tap_done,
    PeerTable peers, const LayerWeights *lw, const DSparkWeights *ds, const float2 *d_rope_cs,
    const float *d_final_norm, const TrunkMat &lm_head,
    const ScratchBufs &sb, cudaGraphExec_t verify_exec, cudaGraphExec_t dspark_exec,
    int *h_tok_buf, int *h_ver_buf, int *h_draft_buf, int *h_pos_buf, int *h_ds_params
) {
    GenReq &req = ctx->req;
    int K = (ds->loaded && ctx->spec_k > 0) ? ctx->spec_k : 0;
    int B_VER = K + 1;
    int max_seq = ctx->max_seq;
    int n_prompt = req.n_prompt;
    int cached = req.cached_prefix;
    int pchunk = ctx->prefill_chunk;
    if (pchunk < 8) pchunk = 8;
    if (pchunk > B_PREFILL_MAX) pchunk = B_PREFILL_MAX;
    bool do_taps = (K > 0);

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
            peers, lw, ds, d_rope_cs, d_final_norm, lm_head,
            ctx->num_experts, ctx->q8_dp4a, do_taps,
            chunk, sb, is_last, true
        );
        if (do_taps) {
            run_dspark_kv_prefill(rank, stream, peers, ds, d_rope_cs, (size_t)max_seq, chunk, p0, sb, h_ds_params);
        }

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

    int start = n_prompt;
    int anchor_tok = first_tok;
    int n_ctx_new = 0;
    int ctx_pos_base = n_prompt;
    int cycles = 0;
    int total_accepted_draft = 0;
    double sum_draft_ms = 0.0, sum_verify_ms = 0.0, sum_cycle_ms = 0.0;
    int high_water = n_prompt;

    while (!stopped && generated < req.max_new && start + B_VER <= max_seq) {
        double tc0 = now_sec();

        if (K == 0) {
            h_ver_buf[0] = anchor_tok;
            *h_pos_buf = start;
            CUDA_CHECK(cudaMemcpyAsync(sb.d_verify_toks, h_ver_buf, sizeof(int), cudaMemcpyHostToDevice, stream));
            CUDA_CHECK(cudaMemcpyAsync(sb.d_pos0, h_pos_buf, sizeof(int), cudaMemcpyHostToDevice, stream));
            if (verify_exec) {
                CUDA_CHECK(cudaGraphLaunch(verify_exec, stream));
            } else {
                record_target_forward(
                    rank, stream, stream_aux, ev_fork, ev_join, ev_tap_done,
                    peers, lw, ds, d_rope_cs, d_final_norm, lm_head,
                    ctx->num_experts, ctx->q8_dp4a, false, 1, sb, true, false
                );
            }
            CUDA_CHECK(cudaMemcpyAsync(h_tok_buf, sb.d_out_toks, sizeof(int), cudaMemcpyDeviceToHost, stream));
            CUDA_CHECK(cudaStreamSynchronize(stream));
            double tc2 = now_sec();
            sum_cycle_ms += (tc2 - tc0) * 1000.0;
            cycles++;
            int bonus = h_tok_buf[0];
            if (rank == 0) {
                req.out_tokens.push_back(bonus);
                if (req.cli_print) { printf("TOKEN %d %.4f\n", bonus, tc2 - tc0); fflush(stdout); }
                if (req.sse && req.sse->on_token(bonus, ctx->tok)) stopped = true;
            }
            generated++;
            if (bonus == ER_EOS_TOKEN || bonus == ER_CTRL100_TOKEN) stopped = true;
            start += 1;
            if (start > high_water) high_water = start;
            anchor_tok = bonus;
        } else {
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
                record_dspark_draft(
                    rank, stream, stream_aux, ev_fork, ev_join,
                    peers, ds, d_rope_cs, (size_t)max_seq, lm_head, ctx->q8_dp4a, K, sb);
            }

            double tc1 = tc0;
            if (ctx->do_diag) {
                CUDA_CHECK(cudaStreamSynchronize(stream));
                tc1 = now_sec();
                sum_draft_ms += (tc1 - tc0) * 1000.0;
            }

            if (verify_exec) {
                CUDA_CHECK(cudaGraphLaunch(verify_exec, stream));
            } else {
                record_target_forward(
                    rank, stream, stream_aux, ev_fork, ev_join, ev_tap_done,
                    peers, lw, ds, d_rope_cs, d_final_norm, lm_head,
                    ctx->num_experts, ctx->q8_dp4a, true, B_VER, sb, true, false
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
        }

        if (req.sse) {
            if (rank == 0) ctx->step_abort = stopped ? 1 : 0;
            pthread_barrier_wait(&ctx->step_barrier);
            if (ctx->step_abort) stopped = true;
        }
    }

    if (do_taps && n_ctx_new > 0) {
        run_dspark_kv_prefill(rank, stream, peers, ds, d_rope_cs, (size_t)max_seq, n_ctx_new, ctx_pos_base, sb, h_ds_params);
        CUDA_CHECK(cudaStreamSynchronize(stream));
    }

    double t_end = now_sec();
    double decode_s = t_end - t_gen0;
    double decode_tok_s = (generated > 1 && decode_s > 0.0) ? ((double)(generated - 1) / decode_s) : 0.0;
    double avg_acc = (K > 0 && cycles > 0) ? ((double)total_accepted_draft / (double)cycles) : 0.0;
    double avg_emit = cycles > 0 ? ((double)(generated - 1) / (double)cycles) : 0.0;
    double avg_cyc_ms = cycles > 0 ? (sum_cycle_ms / (double)cycles) : 0.0;

    if (rank == 0) {
        req.prefill_ms = prefill_ms;
        req.decode_ms = decode_s * 1000.0;
        req.decode_tok_s = decode_tok_s;
        req.avg_accept = avg_acc;
        req.generated = generated;
        if (req.sse && !req.sse->all_tools.empty() && stopped) req.finish_reason = "tool_calls";
        else if (stopped) req.finish_reason = "stop";
        else req.finish_reason = "length";

        ctx->kv_tokens.assign(req.prompt, req.prompt + n_prompt);
        int verified_gen = start - n_prompt;
        if (verified_gen > (int)req.out_tokens.size()) verified_gen = (int)req.out_tokens.size();
        for (int i = 0; i < verified_gen; i++) ctx->kv_tokens.push_back(req.out_tokens[i]);
        ctx->dspark_kv_len = do_taps ? (int)ctx->kv_tokens.size() : 0;
        ctx->kv_high_water = high_water;

        int uncached = n_prompt - cached;
        double prefill_tps = (prefill_ms > 0.0) ? ((double)uncached / (prefill_ms / 1000.0)) : 0.0;
        fprintf(stderr,
                "[ergo-tp%d-submoe] E=%d trunk=%s | prompt=%d (cached=%d, prefill=%.1f ms @ %.0f tok/s) | "
                "gen=%d tok (%.2f s, %.2f tok/s after first | spec_k=%d, cycles=%d, avg_accept=%.2f/%d, avg_emit=%.2f, avg_cyc=%.2f ms",
                TP_SIZE, ctx->num_experts, ctx->q8_trunk ? "q8_0" : "bf16",
                n_prompt, cached, prefill_ms, prefill_tps,
                generated, decode_s, decode_tok_s, K, cycles, avg_acc, K, avg_emit, avg_cyc_ms);
        if (ctx->do_diag && K > 0 && cycles > 0) {
            fprintf(stderr, " [draft=%.2f ms, verify=%.2f ms]", sum_draft_ms / cycles, sum_verify_ms / cycles);
        }
        fprintf(stderr, ")\n");
    }
}

/* ---- Built-in Persistent OpenAI HTTP SSE Server Loop (Rank 0) ------------ */
static void run_http_server(
    SharedCtx *ctx, cudaStream_t stream, cudaStream_t stream_aux,
    cudaEvent_t ev_fork, cudaEvent_t ev_join, cudaEvent_t ev_tap_done,
    PeerTable peers, const LayerWeights *lw, const DSparkWeights *ds, const float2 *d_rope_cs,
    const float *d_final_norm, const TrunkMat &lm_head,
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

    char model_id[64];
    if (ctx->num_experts == 256) snprintf(model_id, sizeof(model_id), "ergo-1.1t");
    else snprintf(model_id, sizeof(model_id), "ergo-e%d", ctx->num_experts);

    double max_slab = 0.0;
    for (int r = 0; r < NRANKS; r++) if (ctx->slab_used_gib[r] > max_slab) max_slab = ctx->slab_used_gib[r];

    fprintf(stderr,
        "[ergo-tp%d-submoe] HTTP SSE server ready on http://%s:%d (model=%s, gpus=%d, experts=%d, trunk=%s, max_slab=%.2f GiB, spec_k=%d, max_ctx=%d)\n",
        TP_SIZE, ctx->serve_host, ctx->serve_port, model_id, TP_SIZE, ctx->num_experts,
        ctx->q8_trunk ? "q8_0" : "bf16", max_slab, ctx->spec_k, ctx->max_seq);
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
            char j[768];
            snprintf(j, sizeof(j),
                "{\"ok\":true,\"model\":\"%s\",\"backend\":\"psionic-cuda-tp%d-submoe\","
                "\"gpus\":%d,\"num_experts\":%d,\"trunk_dtype\":\"%s\",\"pinned_embeddings\":%s,"
                "\"dspark_loaded\":%s,\"spec_k\":%d,\"max_ctx\":%d,\"prefill_chunk\":%d,"
                "\"max_gpu_slab_gib\":%.3f,\"vram_total_gib\":%.3f}",
                model_id, TP_SIZE, TP_SIZE, ctx->num_experts,
                ctx->q8_trunk ? "q8_0" : "bf16",
                ctx->pinned_emb ? "true" : "false",
                ds->loaded ? "true" : "false",
                ctx->spec_k, ctx->max_seq, ctx->prefill_chunk,
                max_slab, ctx->vram_total_gib[0]);
            http_send_json(cfd, 200, "OK", j);
            close(cfd);
            continue;
        }

        if (hreq.method == "GET" && hreq.path == "/v1/models") {
            char j[512];
            snprintf(j, sizeof(j),
                "{\"object\":\"list\",\"data\":[{\"id\":\"%s\",\"object\":\"model\","
                "\"created\":%ld,\"owned_by\":\"psionic\",\"num_experts\":%d,\"max_context_length\":%d}]}",
                model_id, (long)time(NULL), ctx->num_experts, ctx->max_seq);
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

            int cached = 0;
            int max_match = n_prompt - 1;
            int avail_kv = (ctx->spec_k > 0 && ds->loaded) ? ctx->dspark_kv_len : (int)ctx->kv_tokens.size();
            if (max_match > avail_kv) max_match = avail_kv;
            while (cached < max_match && prompt_ids[cached] == ctx->kv_tokens[cached]) cached++;
            if (cached > 0 && (ctx->kv_high_water - cached) > (LOCAL_KV_SLOTS - ER_LOCAL_WINDOW)) {
                cached = 0;
            }

            char rid[64];
            snprintf(rid, sizeof(rid), "chatcmpl-ergo-%lu", ++req_seq);
            long created = (long)time(NULL);
            ErgoStreamState sse;
            sse.init(cfd, is_stream, rid, created, model_id, enable_thinking, stops);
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
                peers, lw, ds, d_rope_cs, d_final_norm, lm_head,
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
    int kv_head_base = (TP_SIZE <= ER_KV_HEADS) ? (rank * KV_LOCAL_HEADS) : (rank / (TP_SIZE / ER_KV_HEADS));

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

    size_t mf = 0, mt = 0;
    CUDA_CHECK(cudaMemGetInfo(&mf, &mt));

    if (rank == 0) {
        int num_e = ctx->num_experts;
        size_t routed_per_gpu = ((size_t)63 * (size_t)num_e * 35651584ULL) / (size_t)TP_SIZE;
        size_t bf16_trunk_per_gpu = 5200936960ULL * 8ULL / (size_t)TP_SIZE;
        size_t emb_per_gpu = (8589934592ULL) / (size_t)TP_SIZE;
        bool need_compact = (routed_per_gpu + bf16_trunk_per_gpu + emb_per_gpu + (2ULL << 30) > mf);
        if (ctx->q8_trunk < 0) ctx->q8_trunk = need_compact ? 1 : 0;
        if (ctx->pinned_emb < 0) ctx->pinned_emb = need_compact ? 1 : 0;
        if (!ctx->max_seq_explicit && mt < (48ULL << 30)) {
            ctx->max_seq = 16384;
        }
        if (ctx->pinned_emb) {
            size_t emb_bytes = (size_t)ER_VOCAB * (size_t)ER_HIDDEN * sizeof(float);
            CUDA_CHECK(cudaHostAlloc((void **)&ctx->h_pinned_emb, emb_bytes, cudaHostAllocPortable | cudaHostAllocMapped));
            memcpy(ctx->h_pinned_emb, ctx->h_tok_emb, emb_bytes);
            void *dptr = NULL;
            CUDA_CHECK(cudaHostGetDevicePointer(&dptr, ctx->h_pinned_emb, 0));
            ctx->d_pinned_emb = (const float *)dptr;
            ctx->peers.pinned_tok_emb = ctx->d_pinned_emb;
        }
        fprintf(stderr,
            "[ergo-tp%d-submoe] post-P2P free=%.2f GiB / total=%.2f GiB (experts=%d, trunk=%s, pinned_emb=%d, max_seq=%d)\n",
            TP_SIZE, (double)mf / (1024.0 * 1024.0 * 1024.0), (double)mt / (1024.0 * 1024.0 * 1024.0),
            ctx->num_experts, ctx->q8_trunk ? "q8_0" : "bf16", ctx->pinned_emb, ctx->max_seq);
    }
    pthread_barrier_wait(&ctx->host_barrier);

    int num_experts = ctx->num_experts;
    int q8_trunk = ctx->q8_trunk;
    int max_seq = ctx->max_seq;

    CUDA_CHECK(cudaMemGetInfo(&mf, &mt));
    GpuSlab slab;
    size_t reserve = 256ULL * 1024ULL * 1024ULL;
    size_t max_safe = (mf > reserve) ? (mf - reserve) : mf;
    slab_init(&slab, max_safe);

    /* Temporary 64 MiB BF16 staging region at the very top of `slab` for GPU Q8_0 quantization */
    size_t q8_stage_elems = 32ULL * 1024ULL * 1024ULL;
    uint16_t *d_q8_stage = (uint16_t *)(slab.base + slab.cap - q8_stage_elems * sizeof(uint16_t));

    double t0 = now_sec();
    char path[512];
    Shard s0;
    snprintf(path, sizeof(path), "%s/model-00001-of-00065.safetensors", ctx->model_dir);
    if (!shard_open(&s0, path)) exit(1);
    size_t sz = 0;
    const void *p_fn = shard_tensor(&s0, "norm.weight", &sz);
    float *d_final_norm = (float *)up_raw(&slab, p_fn, sz);
    const uint16_t *h_lm = (const uint16_t *)shard_tensor(&s0, "output.weight", &sz);
    TrunkMat lm_head = up_trunk_mat(
        &slab, stream, d_q8_stage, q8_stage_elems,
        h_lm + (size_t)rank * VOCAB_LOCAL * ER_HIDDEN, VOCAB_LOCAL, ER_HIDDEN, q8_trunk);
    float *d_tok_emb = NULL;
    if (!ctx->pinned_emb) {
        d_tok_emb = (float *)up_raw(&slab,
            ctx->h_tok_emb + (size_t)rank * VOCAB_LOCAL * ER_HIDDEN,
            (size_t)VOCAB_LOCAL * ER_HIDDEN * sizeof(float));
    }
    shard_close(&s0);
    float2 *d_rope_cs = up_rope_table(&slab, max_seq);

    LayerWeights lw[ER_LAYERS];
    memset(lw, 0, sizeof(lw));
    uint16_t *qkv_tmp = (uint16_t *)malloc((size_t)QKV_LOCAL_ROWS * ER_HIDDEN * sizeof(uint16_t));
    uint8_t *up_p_tmp = (uint8_t *)malloc((size_t)num_experts * MOE_UP_LOCAL * (ER_HIDDEN / 2));
    uint8_t *up_s_tmp = (uint8_t *)malloc((size_t)num_experts * MOE_UP_LOCAL * (ER_HIDDEN / 32));
    uint8_t *dn_p_tmp = (uint8_t *)malloc((size_t)num_experts * MOE_DN_LOCAL * (ER_MOE_INTER / 2));
    uint8_t *dn_s_tmp = (uint8_t *)malloc((size_t)num_experts * MOE_DN_LOCAL * (ER_MOE_INTER / 32));
    float *enw_tmp    = (float *)malloc((size_t)num_experts * MOE_DN_LOCAL * sizeof(float));
    int gate_rows = (num_experts + 15) & ~15;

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
        memcpy(qkv_tmp + (size_t)Q_LOCAL_DIM * ER_HIDDEN,
               wqkv + (size_t)(ER_HIDDEN + kv_head_base * ER_HEAD_DIM) * ER_HIDDEN,
               (size_t)KV_LOCAL_DIM * ER_HIDDEN * sizeof(uint16_t));
        memcpy(qkv_tmp + (size_t)(Q_LOCAL_DIM + KV_LOCAL_DIM) * ER_HIDDEN,
               wqkv + (size_t)(ER_HIDDEN + ER_KV_DIM + kv_head_base * ER_HEAD_DIM) * ER_HIDDEN,
               (size_t)KV_LOCAL_DIM * ER_HIDDEN * sizeof(uint16_t));
        lw[l].wqkv_local = up_trunk_mat(&slab, stream, d_q8_stage, q8_stage_elems, qkv_tmp, QKV_LOCAL_ROWS, ER_HIDDEN, q8_trunk);

        snprintf(nm, sizeof(nm), "layers.%d.attention.wo.weight", l);
        lw[l].wo = up_trunk_col_slice(&slab, stream, d_q8_stage, q8_stage_elems,
            (const uint16_t *)shard_tensor(&sl, nm, &sz), ER_HIDDEN, ER_HIDDEN, rank * Q_LOCAL_DIM, Q_LOCAL_DIM, q8_trunk);

        if (l == 0) {
            snprintf(nm, sizeof(nm), "layers.%d.feed_forward.up.weight", l);
            const uint16_t *up = (const uint16_t *)shard_tensor(&sl, nm, &sz);
            lw[l].dense_up = up_trunk_mat(&slab, stream, d_q8_stage, q8_stage_elems,
                up + (size_t)rank * DENSE_LOCAL_INTER * ER_HIDDEN, DENSE_LOCAL_INTER, ER_HIDDEN, q8_trunk);
            snprintf(nm, sizeof(nm), "layers.%d.feed_forward.down.weight", l);
            lw[l].dense_down = up_trunk_col_slice(&slab, stream, d_q8_stage, q8_stage_elems,
                (const uint16_t *)shard_tensor(&sl, nm, &sz), ER_HIDDEN, ER_DENSE_INTER, rank * DENSE_LOCAL_INTER, DENSE_LOCAL_INTER, q8_trunk);
        } else {
            snprintf(nm, sizeof(nm), "layers.%d.feed_forward.gate_kernel", l);
            lw[l].gate_rows = gate_rows;
            lw[l].gate_t = up_bf16_t_padded(&slab, (const uint16_t *)shard_tensor(&sl, nm, &sz), ER_HIDDEN, num_experts, gate_rows);
            UP(router_bias, float, "layers.%d.feed_forward.router_bias");

            snprintf(nm, sizeof(nm), "layers.%d.feed_forward.up_proj", l);
            const uint8_t *up_p = (const uint8_t *)shard_tensor(&sl, nm, &sz);
            size_t up_row_b = ER_HIDDEN / 2, up_slice_b = (size_t)MOE_UP_LOCAL * up_row_b;
            for (int e = 0; e < num_experts; e++) {
                memcpy(up_p_tmp + (size_t)e * up_slice_b,
                       up_p + ((size_t)e * ER_MOE_INTER + (size_t)rank * MOE_UP_LOCAL) * up_row_b, up_slice_b);
            }
            lw[l].up_proj = (uint8_t *)up_raw(&slab, up_p_tmp, (size_t)num_experts * up_slice_b);

            snprintf(nm, sizeof(nm), "layers.%d.feed_forward.up_proj_scale", l);
            const uint8_t *up_s = (const uint8_t *)shard_tensor(&sl, nm, &sz);
            size_t ups_row_b = ER_HIDDEN / 32, ups_slice_b = (size_t)MOE_UP_LOCAL * ups_row_b;
            for (int e = 0; e < num_experts; e++) {
                memcpy(up_s_tmp + (size_t)e * ups_slice_b,
                       up_s + ((size_t)e * ER_MOE_INTER + (size_t)rank * MOE_UP_LOCAL) * ups_row_b, ups_slice_b);
            }
            lw[l].up_proj_scale = (uint8_t *)up_raw(&slab, up_s_tmp, (size_t)num_experts * ups_slice_b);

            snprintf(nm, sizeof(nm), "layers.%d.feed_forward.down_proj", l);
            const uint8_t *dn_p = (const uint8_t *)shard_tensor(&sl, nm, &sz);
            size_t dn_row_b = ER_MOE_INTER / 2, dn_slice_b = (size_t)MOE_DN_LOCAL * dn_row_b;
            for (int e = 0; e < num_experts; e++) {
                memcpy(dn_p_tmp + (size_t)e * dn_slice_b,
                       dn_p + ((size_t)e * ER_HIDDEN + (size_t)rank * MOE_DN_LOCAL) * dn_row_b, dn_slice_b);
            }
            lw[l].down_proj = (uint8_t *)up_raw(&slab, dn_p_tmp, (size_t)num_experts * dn_slice_b);

            snprintf(nm, sizeof(nm), "layers.%d.feed_forward.down_proj_scale", l);
            const uint8_t *dn_s = (const uint8_t *)shard_tensor(&sl, nm, &sz);
            size_t dns_row_b = ER_MOE_INTER / 32, dns_slice_b = (size_t)MOE_DN_LOCAL * dns_row_b;
            for (int e = 0; e < num_experts; e++) {
                memcpy(dn_s_tmp + (size_t)e * dns_slice_b,
                       dn_s + ((size_t)e * ER_HIDDEN + (size_t)rank * MOE_DN_LOCAL) * dns_row_b, dns_slice_b);
            }
            lw[l].down_proj_scale = (uint8_t *)up_raw(&slab, dn_s_tmp, (size_t)num_experts * dns_slice_b);

            snprintf(nm, sizeof(nm), "layers.%d.feed_forward.expert_output_norm.scale", l);
            const float *enw = (const float *)shard_tensor(&sl, nm, &sz);
            for (int e = 0; e < num_experts; e++) {
                memcpy(enw_tmp + (size_t)e * MOE_DN_LOCAL,
                       enw + (size_t)e * ER_HIDDEN + (size_t)rank * MOE_DN_LOCAL, (size_t)MOE_DN_LOCAL * sizeof(float));
            }
            lw[l].expert_out_norm = (float *)up_raw(&slab, enw_tmp, (size_t)num_experts * MOE_DN_LOCAL * sizeof(float));

            snprintf(nm, sizeof(nm), "layers.%d.feed_forward.shared_up_proj", l);
            lw[l].shared_up_t = up_trunk_t_row_slice(&slab, stream, d_q8_stage, q8_stage_elems,
                (const uint16_t *)shard_tensor(&sl, nm, &sz), ER_HIDDEN, ER_SHARED_INTER, rank * SHARED_LOCAL_INTER, SHARED_LOCAL_INTER, q8_trunk);
            snprintf(nm, sizeof(nm), "layers.%d.feed_forward.shared_down_proj", l);
            lw[l].shared_down_t = up_trunk_t_row_slice(&slab, stream, d_q8_stage, q8_stage_elems,
                (const uint16_t *)shard_tensor(&sl, nm, &sz), ER_SHARED_INTER, ER_HIDDEN, rank * MOE_DN_LOCAL, MOE_DN_LOCAL, q8_trunk);

            snprintf(nm, sizeof(nm), "layers.%d.feed_forward.shared_expert_output_norm.scale", l);
            const float *shnw = (const float *)shard_tensor(&sl, nm, &sz);
            lw[l].shared_out_norm = (float *)up_raw(&slab, shnw + (size_t)rank * MOE_DN_LOCAL, (size_t)MOE_DN_LOCAL * sizeof(float));
        }
        #undef UP
        bool is_local = ((l + 1) % ER_GLOBAL_EVERY) != 0;
        size_t kv_slots = is_local ? ((max_seq < LOCAL_KV_SLOTS) ? (size_t)max_seq : (size_t)LOCAL_KV_SLOTS) : (size_t)max_seq;
        lw[l].kv_slots = kv_slots;
        lw[l].k_cache = (kv_t *)slab_alloc(&slab, (size_t)KV_LOCAL_HEADS * kv_slots * ER_HEAD_DIM * sizeof(kv_t));
        lw[l].v_cache = (kv_t *)slab_alloc(&slab, (size_t)KV_LOCAL_HEADS * kv_slots * ER_HEAD_DIM * sizeof(kv_t));
        shard_close(&sl);
    }

    DSparkWeights ds;
    memset(&ds, 0, sizeof(ds));
    if (ctx->dspark_dir != NULL) {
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
            memcpy(qkv_tmp + (size_t)Q_LOCAL_DIM * ER_HIDDEN,
                   kp + (size_t)kv_head_base * ER_HEAD_DIM * ER_HIDDEN,
                   (size_t)KV_LOCAL_DIM * ER_HIDDEN * sizeof(uint16_t));
            memcpy(qkv_tmp + (size_t)(Q_LOCAL_DIM + KV_LOCAL_DIM) * ER_HIDDEN,
                   vp + (size_t)kv_head_base * ER_HEAD_DIM * ER_HIDDEN,
                   (size_t)KV_LOCAL_DIM * ER_HIDDEN * sizeof(uint16_t));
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

            ds.layers[dl].k_cache = (kv_t *)slab_alloc(&slab, (size_t)KV_LOCAL_HEADS * (size_t)max_seq * ER_HEAD_DIM * sizeof(kv_t));
            ds.layers[dl].v_cache = (kv_t *)slab_alloc(&slab, (size_t)KV_LOCAL_HEADS * (size_t)max_seq * ER_HEAD_DIM * sizeof(kv_t));
        }
        shard_close(&sds);
        ds.loaded = true;
    }
    free(qkv_tmp); free(up_p_tmp); free(up_s_tmp); free(dn_p_tmp); free(dn_s_tmp); free(enw_tmp);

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
    sb.d_qkv           = (float *)slab_alloc(&slab, (size_t)B_PREFILL_MAX * QKV_LOCAL_ROWS * sizeof(float));
    sb.d_attn_out_bf16 = (uint16_t *)slab_alloc(&slab, (size_t)B_PREFILL_MAX * Q_LOCAL_DIM * sizeof(uint16_t));
    sb.d_proj0         = (p2p_t *)slab_alloc(&slab, (size_t)B_PREFILL_MAX * ER_HIDDEN * sizeof(p2p_t));
    sb.d_proj1         = (p2p_t *)slab_alloc(&slab, (size_t)B_PREFILL_MAX * ER_HIDDEN * sizeof(p2p_t));
    sb.d_dense_mid_bf16= (uint16_t *)slab_alloc(&slab, (size_t)B_PREFILL_MAX * DENSE_LOCAL_INTER * sizeof(uint16_t));
    sb.d_act_qs        = (int8_t *)slab_alloc(&slab, ER_DENSE_INTER * sizeof(int8_t));
    sb.d_act_sc        = (float *)slab_alloc(&slab, (ER_DENSE_INTER / 32) * sizeof(float));
    size_t r_log_elems = (size_t)B_PREFILL_MAX * (size_t)gate_rows;
    size_t r_dec_elems = 8ULL * B_MAX * (size_t)gate_rows;
    if (r_dec_elems > r_log_elems) r_log_elems = r_dec_elems;
    sb.d_r_logits      = (float *)slab_alloc(&slab, r_log_elems * sizeof(float));
    sb.d_r_ids         = (int *)slab_alloc(&slab, (size_t)B_PREFILL_MAX * ER_TOP_K * sizeof(int));
    sb.d_r_weights     = (float *)slab_alloc(&slab, (size_t)B_PREFILL_MAX * ER_TOP_K * sizeof(float));
    sb.d_n_unique      = (int *)slab_alloc(&slab, sizeof(int));
    sb.d_u_exp         = (int *)slab_alloc(&slab, num_experts * sizeof(int));
    sb.d_u_cnt         = (int *)slab_alloc(&slab, num_experts * sizeof(int));
    sb.d_u_pairs       = (int *)slab_alloc(&slab, (size_t)num_experts * B_PREFILL_MAX * sizeof(int));
    sb.d_n_c1          = (int *)slab_alloc(&slab, sizeof(int));
    sb.d_c1_exp        = (int *)slab_alloc(&slab, num_experts * sizeof(int));
    sb.d_c1_pair       = (int *)slab_alloc(&slab, num_experts * sizeof(int));
    sb.d_p2p_up        = (uint16_t *)slab_alloc(&slab, (size_t)B_PREFILL_MAX * P2P_UP_ELEMS * sizeof(uint16_t));
    sb.d_h_full_bf16   = (uint16_t *)slab_alloc(&slab, (size_t)B_PREFILL_MAX * ER_TOP_K * ER_MOE_INTER * sizeof(uint16_t));
    sb.d_sh_full_bf16  = (uint16_t *)slab_alloc(&slab, (size_t)B_PREFILL_MAX * ER_SHARED_INTER * sizeof(uint16_t));
    sb.d_ex_local      = (p2p_t *)slab_alloc(&slab, (size_t)B_PREFILL_MAX * ER_TOP_K * MOE_DN_LOCAL * sizeof(p2p_t));
    sb.d_sh_out_local  = (p2p_t *)slab_alloc(&slab, (size_t)B_PREFILL_MAX * MOE_DN_LOCAL * sizeof(p2p_t));
    sb.d_sq9           = (double *)slab_alloc(&slab, (size_t)B_PREFILL_MAX * 9 * sizeof(double));
    if (ds.loaded) {
        sb.d_ctx_loc       = (float *)slab_alloc(&slab, (size_t)B_PREFILL_MAX * MOE_DN_LOCAL * sizeof(float));
        sb.d_ctx_full_bf16 = (uint16_t *)slab_alloc(&slab, (size_t)B_PREFILL_MAX * ER_HIDDEN * sizeof(uint16_t));
        sb.d_dx            = (float *)slab_alloc(&slab, (size_t)DS_BLOCK * ER_HIDDEN * sizeof(float));
        sb.d_dnorm_bf16    = (uint16_t *)slab_alloc(&slab, (size_t)DS_BLOCK * ER_HIDDEN * sizeof(uint16_t));
        sb.d_dqkv_noise    = (float *)slab_alloc(&slab, (size_t)DS_BLOCK * QKV_LOCAL_ROWS * sizeof(float));
        sb.d_dkv_ctx       = (float *)slab_alloc(&slab, (size_t)B_PREFILL_MAX * 2 * KV_LOCAL_DIM * sizeof(float));
        sb.d_dattn_out_bf16= (uint16_t *)slab_alloc(&slab, (size_t)DS_BLOCK * Q_LOCAL_DIM * sizeof(uint16_t));
        sb.d_dgate         = (float *)slab_alloc(&slab, (size_t)DS_BLOCK * DS_LOCAL_INTER * sizeof(float));
        sb.d_dup           = (float *)slab_alloc(&slab, (size_t)DS_BLOCK * DS_LOCAL_INTER * sizeof(float));
        sb.d_dmid_bf16     = (uint16_t *)slab_alloc(&slab, (size_t)DS_BLOCK * DS_LOCAL_INTER * sizeof(uint16_t));
    }
    sb.d_logits        = (float *)slab_alloc(&slab, (size_t)B_MAX * VOCAB_LOCAL * sizeof(float));
    sb.d_step_logits   = (float *)slab_alloc(&slab, (size_t)VOCAB_LOCAL * sizeof(float));
    sb.d_arg_val       = (float *)slab_alloc(&slab, (size_t)B_MAX * sizeof(float));
    sb.d_arg_idx       = (int *)slab_alloc(&slab, (size_t)B_MAX * sizeof(int));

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

    CUDA_CHECK(cudaMemGetInfo(&mf, &mt));
    ctx->slab_used_gib[rank]  = (double)slab.used / (1024.0 * 1024.0 * 1024.0);
    ctx->slab_cap_gib[rank]   = (double)slab.cap / (1024.0 * 1024.0 * 1024.0);
    ctx->vram_free_gib[rank]  = (double)mf / (1024.0 * 1024.0 * 1024.0);
    ctx->vram_total_gib[rank] = (double)mt / (1024.0 * 1024.0 * 1024.0);

    pthread_barrier_wait(&ctx->host_barrier);
    PeerTable peers = ctx->peers;

    int K = (ds.loaded && ctx->spec_k > 0) ? ctx->spec_k : 0;
    int B_VER = K + 1;

    if (rank == 0) {
        double max_used = 0.0;
        for (int r = 0; r < NRANKS; r++) if (ctx->slab_used_gib[r] > max_used) max_used = ctx->slab_used_gib[r];
        fprintf(stderr,
            "[ergo-tp%d-submoe] %d GPUs loaded in %.1f s (slab_used=%.2f GiB / slab_cap=%.2f GiB, post_slab_free=%.2f GiB / total=%.2f GiB, spec_k=%d, graph=%d)\n",
            TP_SIZE, TP_SIZE, now_sec() - t0, max_used, ctx->slab_cap_gib[0],
            ctx->vram_free_gib[0], ctx->vram_total_gib[0], K, ctx->use_graph);
        for (int r = 0; r < NRANKS; r++) {
            fprintf(stderr, "  gpu[%d]: slab_used=%.3f GiB  slab_cap=%.3f GiB  vram_total=%.3f GiB\n",
                    r, ctx->slab_used_gib[r], ctx->slab_cap_gib[r], ctx->vram_total_gib[r]);
        }
    }

    cudaGraph_t verify_graph = NULL, dspark_graph = NULL;
    cudaGraphExec_t verify_exec = NULL, dspark_exec = NULL;
    if (ctx->use_graph) {
        CUDA_CHECK(cudaStreamBeginCapture(stream, cudaStreamCaptureModeRelaxed));
        record_target_forward(
            rank, stream, stream_aux, ev_fork, ev_join, ev_tap_done,
            peers, lw, &ds, d_rope_cs, d_final_norm, lm_head,
            num_experts, ctx->q8_dp4a, (K > 0),
            B_VER, sb, true, false
        );
        CUDA_CHECK(cudaStreamEndCapture(stream, &verify_graph));
        CUDA_CHECK(cudaGraphInstantiate(&verify_exec, verify_graph, 0));

        if (K > 0) {
            CUDA_CHECK(cudaStreamBeginCapture(stream, cudaStreamCaptureModeRelaxed));
            record_dspark_draft(
                rank, stream, stream_aux, ev_fork, ev_join,
                peers, &ds, d_rope_cs, (size_t)max_seq, lm_head, ctx->q8_dp4a, K, sb
            );
            CUDA_CHECK(cudaStreamEndCapture(stream, &dspark_graph));
            CUDA_CHECK(cudaGraphInstantiate(&dspark_exec, dspark_graph, 0));
        }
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
                peers, lw, &ds, d_rope_cs, d_final_norm, lm_head,
                sb, verify_exec, dspark_exec, h_tok_buf, h_ver_buf, h_draft_buf, h_pos_buf, h_ds_params
            );
        } else {
            for (;;) {
                pthread_barrier_wait(&ctx->cmd_barrier);
                if (ctx->cmd == CMD_EXIT) break;
                if (ctx->cmd == CMD_GENERATE) {
                    execute_generation(
                        rank, ctx, stream, stream_aux, ev_fork, ev_join, ev_tap_done,
                        peers, lw, &ds, d_rope_cs, d_final_norm, lm_head,
                        sb, verify_exec, dspark_exec, h_tok_buf, h_ver_buf, h_draft_buf, h_pos_buf, h_ds_params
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
            peers, lw, &ds, d_rope_cs, d_final_norm, lm_head,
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
    cudaFree(slab.base);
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
    int max_seq = 32768;
    int max_seq_explicit = 0;
    int spec_k = 7;
    int prefill_chunk = 128;
    int use_graph = 1;
    int do_diag = 0;
    int q8_trunk = -1;
    int pinned_emb = -1;
    int q8_dp4a = 0;

    for (int i = 1; i < argc; i++) {
        if (strcmp(argv[i], "--model-dir") == 0 && i + 1 < argc) model_dir = argv[++i];
        else if (strcmp(argv[i], "--dspark-dir") == 0 && i + 1 < argc) dspark_dir = argv[++i];
        else if (strcmp(argv[i], "--tokens") == 0 && i + 1 < argc) tokens_str = argv[++i];
        else if (strcmp(argv[i], "--tokens-file") == 0 && i + 1 < argc) tokens_file = argv[++i];
        else if (strcmp(argv[i], "--prompt") == 0 && i + 1 < argc) prompt_text = argv[++i];
        else if (strcmp(argv[i], "--tokenizer") == 0 && i + 1 < argc) tok_path = argv[++i];
        else if (strcmp(argv[i], "--max-new") == 0 && i + 1 < argc) max_new = atoi(argv[++i]);
        else if (strcmp(argv[i], "--max-seq") == 0 && i + 1 < argc) { max_seq = atoi(argv[++i]); max_seq_explicit = 1; }
        else if (strcmp(argv[i], "--spec-k") == 0 && i + 1 < argc) spec_k = atoi(argv[++i]);
        else if (strcmp(argv[i], "--prefill-chunk") == 0 && i + 1 < argc) prefill_chunk = atoi(argv[++i]);
        else if (strcmp(argv[i], "--serve") == 0) serve_mode = 1;
        else if (strcmp(argv[i], "--host") == 0 && i + 1 < argc) serve_host = argv[++i];
        else if (strcmp(argv[i], "--port") == 0 && i + 1 < argc) serve_port = atoi(argv[++i]);
        else if (strcmp(argv[i], "--q8-trunk") == 0) q8_trunk = 1;
        else if (strcmp(argv[i], "--bf16-trunk") == 0) q8_trunk = 0;
        else if (strcmp(argv[i], "--pinned-emb") == 0) pinned_emb = 1;
        else if (strcmp(argv[i], "--gpu-emb") == 0) pinned_emb = 0;
        else if (strcmp(argv[i], "--q8-dp4a") == 0) q8_dp4a = 1;
        else if (strcmp(argv[i], "--no-graph") == 0) use_graph = 0;
        else if (strcmp(argv[i], "--diag") == 0) do_diag = 1;
    }

    if (!model_dir || (spec_k > 0 && !dspark_dir)) {
        fprintf(stderr,
            "usage: psionic-ergo-tp-submoe --model-dir DIR [--dspark-dir DIR]\n"
            "  [--serve --host 127.0.0.1 --port 8091] [--tokens ID,... | --tokens-file PATH | --prompt TEXT]\n"
            "  [--max-new 150] [--max-seq 16384] [--spec-k 0..8] [--prefill-chunk 128]\n"
            "  [--q8-trunk | --bf16-trunk] [--pinned-emb | --gpu-emb] [--q8-dp4a] [--diag] [--no-graph]\n");
        return 2;
    }
    if (spec_k < 0) spec_k = 0;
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
    ctx.num_experts = parse_model_num_experts(model_dir);
    ctx.q8_trunk = q8_trunk;
    ctx.pinned_emb = pinned_emb;
    ctx.q8_dp4a = q8_dp4a;
    ctx.h_tok_emb = NULL;
    ctx.h_pinned_emb = NULL;
    ctx.d_pinned_emb = NULL;
    ctx.max_new = max_new;
    ctx.max_seq = max_seq;
    ctx.max_seq_explicit = max_seq_explicit;
    ctx.spec_k = spec_k;
    ctx.prefill_chunk = prefill_chunk;
    ctx.use_graph = use_graph;
    ctx.do_diag = do_diag;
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
        fprintf(stderr, "[ergo-tp%d-submoe] loaded tokenizer (%d vocab) in %.2f s\n",
                TP_SIZE, ctx.tok.vocab_size, now_sec() - tt0);
    }

    if (!serve_mode) {
        if (tokens_file != NULL) {
            FILE *f = fopen(tokens_file, "rb");
            if (!f) { perror(tokens_file); return 1; }
            fseek(f, 0, SEEK_END); long fsz = ftell(f); fseek(f, 0, SEEK_SET);
            std::string buf((size_t)fsz, '\0');
            if (fread(&buf[0], 1, (size_t)fsz, f) != (size_t)fsz) { fclose(f); return 1; }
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
    if (ctx.h_pinned_emb) cudaFreeHost(ctx.h_pinned_emb);
    pthread_barrier_destroy(&ctx.host_barrier);
    pthread_barrier_destroy(&ctx.cmd_barrier);
    pthread_barrier_destroy(&ctx.step_barrier);
    shard_close(&s0);
    return 0;
}
