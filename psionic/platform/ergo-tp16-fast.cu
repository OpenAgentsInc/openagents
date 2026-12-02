/* Firm reason: 5 (native 16-GPU single-process direct-NVSwitch P2P TP=16 + CUDA Graph inference host for Amazon-FMR/Ergo 1.1T MoE; math matches psionic/lib/ergo/) */
/* psionic-ergo-tp16-fast: 64-layer Amazon-FMR/Ergo 1.1T across 16x A100-SXM4-40GB
 * exploiting all-to-all NV12 NVSwitch (240/240 direct P2P pairs):
 *   - Single process, 16 pthreads (1 thread per GPU), ZERO NCCL overhead
 *   - FULL TP=16 on attention, dense layer 0, shared experts, AND all 256 routed MXFP4 experts
 *     (row-sharded up_proj [256, 8192] + row-sharded down_proj [512, 4096] -> ZERO EP straggler imbalance!)
 *   - Multi-row register-reuse coalesced MXFP4 (uint2) & BF16 GEMVs with branchless IEEE FP4->FP16 unpack
 *   - 3-barrier-per-layer NVSwitch P2P collectives (fused MoE combine + post-norm + resid-gate + next-norm),
 *     fused QK-norm/RoPE/KV/FlashDecode, and on-GPU sharded tok_embeddings (zero H2D copy during decode!)
 *   - Full 64-layer + LM-head + 16-GPU argmax CUDA Graph capture (1 graph launch per decode token!)
 *   - 100% resident in HBM2e VRAM (~36.9 GiB/GPU, ZERO spill, exact greedy parity with ergo-tp8pp2.cu)
 *
 * Build:
 *   nvcc -O3 -arch=sm_80 -use_fast_math psionic/platform/ergo-tp16-fast.cu -o psionic-ergo-tp16-fast -lm -lpthread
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

#define NRANKS 16
#define TP_SIZE 16
#define PROJ_FP16 0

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

/* Per-rank TP=16 dimensions */
#define Q_LOCAL_HEADS (ER_Q_HEADS / TP_SIZE)           /* 4 Q heads/GPU */
#define Q_LOCAL_DIM (Q_LOCAL_HEADS * ER_HEAD_DIM)      /* 512 */
#define QKV_LOCAL_ROWS (Q_LOCAL_DIM + 2 * ER_HEAD_DIM) /* 768 */
#define DENSE_LOCAL_INTER (ER_DENSE_INTER / TP_SIZE)   /* 2048 */
#define SHARED_LOCAL_INTER (ER_SHARED_INTER / TP_SIZE) /* 512 */
#define MOE_UP_LOCAL (ER_MOE_INTER / TP_SIZE)          /* 256 rows/expert/GPU */
#define MOE_DN_LOCAL (ER_HIDDEN / TP_SIZE)             /* 512 rows/expert/GPU */
#define VOCAB_LOCAL (ER_VOCAB / TP_SIZE)               /* 16384 vocab/GPU */
#define P2P_UP_FLOATS (ER_TOP_K * MOE_UP_LOCAL + SHARED_LOCAL_INTER) /* 2560 floats = 10 KB */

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
__device__ __forceinline__ void st_release_sys_u32(uint32_t *ptr, uint32_t val) {
    asm volatile("st.release.sys.global.u32 [%0], %1;" :: "l"(ptr), "r"(val) : "memory");
}
__device__ __forceinline__ uint32_t ld_acquire_sys_u32(const uint32_t *ptr) {
    uint32_t val;
    asm volatile("ld.acquire.sys.global.u32 %0, [%1];" : "=r"(val) : "l"(ptr) : "memory");
    return val;
}

typedef struct {
    uint32_t *arrive[NRANKS];      /* peer_arrive[p] -> uint32_t[16] on GPU p */
#if PROJ_FP16
    __half   *proj_h[NRANKS];      /* peer_proj_h[p] -> __half[8192] on GPU p (16 KB) */
#else
    float    *proj[NRANKS];        /* peer_proj[p] -> float[8192] on GPU p (32 KB) */
#endif
    float    *up_buf[NRANKS];      /* peer_up[p] -> float[2560] on GPU p (10 KB) */
    double   *sq9[NRANKS];         /* peer_sq9[p] -> double[9] on GPU p */
    float    *ex_loc[NRANKS];      /* peer_ex_loc[p] -> float[8 * 512] pre-multiplied by expert_out_norm */
    float    *sh_loc[NRANKS];      /* peer_sh_loc[p] -> float[512] pre-multiplied by shared_out_norm */
    float    *tok_emb[NRANKS];     /* peer_tok_emb[p] -> float[16384 * 8192] sharded F32 embeddings */
    float    *arg_val[NRANKS];     /* peer_arg_val[p] -> float[1] on GPU p */
    int      *arg_idx[NRANKS];     /* peer_arg_idx[p] -> int[1] on GPU p */
} PeerTable;

__device__ __forceinline__ void p2p_barrier_block(int my_rank, uint32_t *d_seq, const PeerTable &peers) {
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
            while (ld_acquire_sys_u32(my_slot) < seq) {
                /* spin on coherent NVSwitch arrival counter */
            }
        }
        __syncwarp();
    }
    __syncthreads();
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

/* FUSED 1-LAUNCH (<<<1, 1024>>>): On-GPU P2P embedding lookup + Layer-0 attn_norm!
 * Eliminates host memcpy(32KB) + 16x PCIe H2D copies + standalone k_rms_norm on every decode token! */
__global__ void k_embed_and_rms_norm(
    PeerTable peers, const int * __restrict__ d_cur_tok,
    const float * __restrict__ norm_w, float * __restrict__ x_out, float * __restrict__ normed_out
) {
    __shared__ double smem[32];
    int tid = threadIdx.x; /* 0..1023 -> 2 float4s (8 floats) per thread = 8192 total */
    int tok = *d_cur_tok;
    int owner = tok / VOCAB_LOCAL;
    int local_id = tok - owner * VOCAB_LOCAL;
    const float4 *src4 = (const float4 *)(peers.tok_emb[owner] + (size_t)local_id * ER_HIDDEN);
    int i0 = tid, i1 = tid + 1024;
    float4 xv0 = src4[i0];
    float4 xv1 = src4[i1];
    ((float4 *)x_out)[i0] = xv0;
    ((float4 *)x_out)[i1] = xv1;

    double nsq = (double)xv0.x*xv0.x + (double)xv0.y*xv0.y + (double)xv0.z*xv0.z + (double)xv0.w*xv0.w
               + (double)xv1.x*xv1.x + (double)xv1.y*xv1.y + (double)xv1.z*xv1.z + (double)xv1.w*xv1.w;
    float inv_n = (float)rsqrt(block_sum_d_1024(nsq, smem) / (double)ER_HIDDEN + ER_RMS_EPS);
    const float4 *nw4 = (const float4 *)norm_w;
    float4 *o4 = (float4 *)normed_out;
    float4 nw0 = nw4[i0], nw1 = nw4[i1];
    o4[i0] = make_float4(xv0.x * inv_n * nw0.x, xv0.y * inv_n * nw0.y, xv0.z * inv_n * nw0.z, xv0.w * inv_n * nw0.w);
    o4[i1] = make_float4(xv1.x * inv_n * nw1.x, xv1.y * inv_n * nw1.y, xv1.z * inv_n * nw1.z, xv1.w * inv_n * nw1.w);
}

/* FUSED 1-LAUNCH (<<<1, 1024>>>): P2P barrier + 16-GPU AllReduce (FP16 256KB or FP32 512KB) +
 * post_norm + precomputed ErgoResidualGate + next rms_norm! */
__global__ void k_fused_ar16_post_res_norm(
    int my_rank, uint32_t *d_seq, PeerTable peers,
    const float * __restrict__ post_norm_w, const float2 * __restrict__ resid_bg_rg,
    float * __restrict__ x,
    const float * __restrict__ next_norm_w, float * __restrict__ next_normed
) {
    __shared__ double smem[32];
    p2p_barrier_block(my_rank, d_seq, peers);

    int tid = threadIdx.x; /* 0..1023 */
    float4 s0 = make_float4(0.0f, 0.0f, 0.0f, 0.0f);
    float4 s1 = make_float4(0.0f, 0.0f, 0.0f, 0.0f);
#if PROJ_FP16
    int i0 = 2 * tid;
    int i1 = 2 * tid + 1;
    #pragma unroll
    for (int r = 0; r < NRANKS; r++) {
        uint4 v = ((const uint4 *)peers.proj_h[r])[tid];
        float2 f0 = __half22float2(*reinterpret_cast<const __half2 *>(&v.x));
        float2 f1 = __half22float2(*reinterpret_cast<const __half2 *>(&v.y));
        float2 f2 = __half22float2(*reinterpret_cast<const __half2 *>(&v.z));
        float2 f3 = __half22float2(*reinterpret_cast<const __half2 *>(&v.w));
        s0.x += f0.x; s0.y += f0.y; s0.z += f1.x; s0.w += f1.y;
        s1.x += f2.x; s1.y += f2.y; s1.z += f3.x; s1.w += f3.y;
    }
#else
    int i0 = tid;
    int i1 = tid + 1024;
    #pragma unroll
    for (int r = 0; r < NRANKS; r++) {
        const float4 *p4 = (const float4 *)peers.proj[r];
        float4 a0 = p4[i0];
        float4 a1 = p4[i1];
        s0.x += a0.x; s0.y += a0.y; s0.z += a0.z; s0.w += a0.w;
        s1.x += a1.x; s1.y += a1.y; s1.z += a1.z; s1.w += a1.w;
    }
#endif

    double sq = (double)s0.x*s0.x + (double)s0.y*s0.y + (double)s0.z*s0.z + (double)s0.w*s0.w
              + (double)s1.x*s1.x + (double)s1.y*s1.y + (double)s1.z*s1.z + (double)s1.w*s1.w;
    float inv_p = (float)rsqrt(block_sum_d_1024(sq, smem) / (double)ER_HIDDEN + ER_RMS_EPS);

    const float4 *pw4 = (const float4 *)post_norm_w;
    float4 *x4 = (float4 *)x;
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

    if (next_norm_w != NULL) {
        double nsq = (double)xv0.x*xv0.x + (double)xv0.y*xv0.y + (double)xv0.z*xv0.z + (double)xv0.w*xv0.w
                   + (double)xv1.x*xv1.x + (double)xv1.y*xv1.y + (double)xv1.z*xv1.z + (double)xv1.w*xv1.w;
        float inv_n = (float)rsqrt(block_sum_d_1024(nsq, smem) / (double)ER_HIDDEN + ER_RMS_EPS);
        const float4 *nw4 = (const float4 *)next_norm_w;
        float4 *o4 = (float4 *)next_normed;
        float4 nw0 = nw4[i0], nw1 = nw4[i1];
        o4[i0] = make_float4(xv0.x * inv_n * nw0.x, xv0.y * inv_n * nw0.y, xv0.z * inv_n * nw0.z, xv0.w * inv_n * nw0.w);
        o4[i1] = make_float4(xv1.x * inv_n * nw1.x, xv1.y * inv_n * nw1.y, xv1.z * inv_n * nw1.z, xv1.w * inv_n * nw1.w);
    }
}

/* Multi-row register-reuse BF16 GEMV (reuses x across RPT rows, saturates >800 GB/s HBM!)
 * Optional: RELU2 activation, and ACCUM_SQ9 (fuses shared_down's sq9[8] + shared_out_norm scaling!) */
template <bool RELU2, int RPT, int WPG, bool ACCUM_SQ9>
__global__ void k_bf16_reuse(
    const uint16_t * __restrict__ w, const float * __restrict__ x, float * __restrict__ out,
    int rows, int cols,
    const float * __restrict__ out_norm, double * __restrict__ d_sq9_slot
) {
    int row0 = blockIdx.x * RPT;
    if (row0 >= rows) return;
    int tid = threadIdx.x;
    int wid = tid >> 5;
    int lane = tid & 31;
    const float4 *xv = (const float4 *)x;
    int n8 = cols >> 3;
    float sum[RPT];
    #pragma unroll
    for (int r = 0; r < RPT; r++) sum[r] = 0.0f;

    for (int i = tid; i < n8; i += WPG * 32) {
        float4 x0 = __ldg(xv + 2 * i);
        float4 x1 = __ldg(xv + 2 * i + 1);
        #pragma unroll
        for (int r = 0; r < RPT; r++) {
            const uint4 *wr = (const uint4 *)(w + (size_t)(row0 + r) * (size_t)cols);
            uint4 p = __ldg(wr + i);
            float2 f0 = __bfloat1622float2(*reinterpret_cast<const __nv_bfloat162 *>(&p.x));
            float2 f1 = __bfloat1622float2(*reinterpret_cast<const __nv_bfloat162 *>(&p.y));
            float2 f2 = __bfloat1622float2(*reinterpret_cast<const __nv_bfloat162 *>(&p.z));
            float2 f3 = __bfloat1622float2(*reinterpret_cast<const __nv_bfloat162 *>(&p.w));
            sum[r] = fmaf(f0.x, x0.x, sum[r]); sum[r] = fmaf(f0.y, x0.y, sum[r]);
            sum[r] = fmaf(f1.x, x0.z, sum[r]); sum[r] = fmaf(f1.y, x0.w, sum[r]);
            sum[r] = fmaf(f2.x, x1.x, sum[r]); sum[r] = fmaf(f2.y, x1.y, sum[r]);
            sum[r] = fmaf(f3.x, x1.z, sum[r]); sum[r] = fmaf(f3.y, x1.w, sum[r]);
        }
    }
    __shared__ float sm[RPT][WPG];
    #pragma unroll
    for (int r = 0; r < RPT; r++) {
        float v = warp_sum_f(sum[r]);
        if (lane == 0) sm[r][wid] = v;
    }
    __syncthreads();
    __shared__ float s_out[RPT];
    if (tid < RPT) {
        float v = 0.0f;
        #pragma unroll
        for (int k = 0; k < WPG; k++) v += sm[tid][k];
        if (RELU2) v = (v > 0.0f) ? (v * v) : 0.0f;
        if (ACCUM_SQ9) {
            s_out[tid] = v;
            out[row0 + tid] = v * out_norm[row0 + tid];
        } else {
            out[row0 + tid] = v;
        }
    }
    if (ACCUM_SQ9) {
        __syncwarp();
        if (tid == 0) {
            double sq = 0.0;
            #pragma unroll
            for (int r = 0; r < RPT; r++) sq += (double)s_out[r] * (double)s_out[r];
            atomicAdd(d_sq9_slot, sq);
        }
    }
}

/* Zero-smem multi-warp BF16 GEMV (for small row count like router gate_t [256, 8192]) */
template <bool RELU2, int WARPS_PER_ROW>
__global__ void k_bf16_gemv_mw(
    const uint16_t * __restrict__ w, const float * __restrict__ x, float * __restrict__ out,
    int rows, int cols
) {
    __shared__ float smem[WARPS_PER_ROW];
    int row = blockIdx.x;
    if (row >= rows) return;
    int tid = threadIdx.x;
    int wid = tid >> 5;
    int lane = tid & 31;
    const uint4 *wr = (const uint4 *)(w + (size_t)row * (size_t)cols);
    const float4 *xv = (const float4 *)x;
    int n8 = cols >> 3;
    float sum = 0.0f;
    for (int i = tid; i < n8; i += WARPS_PER_ROW * 32) {
        uint4 p = __ldg(wr + i);
        float4 x0 = __ldg(xv + 2 * i);
        float4 x1 = __ldg(xv + 2 * i + 1);
        float2 f0 = __bfloat1622float2(*reinterpret_cast<const __nv_bfloat162 *>(&p.x));
        float2 f1 = __bfloat1622float2(*reinterpret_cast<const __nv_bfloat162 *>(&p.y));
        float2 f2 = __bfloat1622float2(*reinterpret_cast<const __nv_bfloat162 *>(&p.z));
        float2 f3 = __bfloat1622float2(*reinterpret_cast<const __nv_bfloat162 *>(&p.w));
        sum = fmaf(f0.x, x0.x, sum); sum = fmaf(f0.y, x0.y, sum);
        sum = fmaf(f1.x, x0.z, sum); sum = fmaf(f1.y, x0.w, sum);
        sum = fmaf(f2.x, x1.x, sum); sum = fmaf(f2.y, x1.y, sum);
        sum = fmaf(f3.x, x1.z, sum); sum = fmaf(f3.y, x1.w, sum);
    }
    sum = warp_sum_f(sum);
    if (lane == 0) smem[wid] = sum;
    __syncthreads();
    if (tid == 0) {
        float v = 0.0f;
        #pragma unroll
        for (int i = 0; i < WARPS_PER_ROW; i++) v += smem[i];
        if (RELU2) v = (v > 0.0f) ? (v * v) : 0.0f;
        out[row] = v;
    }
}

/* 1-warp-per-row BF16 GEMV for tall matrices (wo [8192, 512], dense_down [8192, 2048], lm_head [16384, 8192]) */
template <bool OUT_FP16>
__global__ void k_bf16_gemv_1w(
    const uint16_t * __restrict__ w, const float * __restrict__ x, void * __restrict__ out,
    int rows, int cols
) {
    int row = blockIdx.x * (blockDim.x >> 5) + (threadIdx.x >> 5);
    if (row >= rows) return;
    int lane = threadIdx.x & 31;
    const uint4 *wr = (const uint4 *)(w + (size_t)row * (size_t)cols);
    const float4 *xv = (const float4 *)x;
    int n8 = cols >> 3;
    float sum = 0.0f;
    for (int i = lane; i < n8; i += 32) {
        uint4 p = __ldg(wr + i);
        float4 x0 = __ldg(xv + 2 * i);
        float4 x1 = __ldg(xv + 2 * i + 1);
        float2 f0 = __bfloat1622float2(*reinterpret_cast<const __nv_bfloat162 *>(&p.x));
        float2 f1 = __bfloat1622float2(*reinterpret_cast<const __nv_bfloat162 *>(&p.y));
        float2 f2 = __bfloat1622float2(*reinterpret_cast<const __nv_bfloat162 *>(&p.z));
        float2 f3 = __bfloat1622float2(*reinterpret_cast<const __nv_bfloat162 *>(&p.w));
        sum = fmaf(f0.x, x0.x, sum); sum = fmaf(f0.y, x0.y, sum);
        sum = fmaf(f1.x, x0.z, sum); sum = fmaf(f1.y, x0.w, sum);
        sum = fmaf(f2.x, x1.x, sum); sum = fmaf(f2.y, x1.y, sum);
        sum = fmaf(f3.x, x1.z, sum); sum = fmaf(f3.y, x1.w, sum);
    }
    sum = warp_sum_f(sum);
    if (lane == 0) {
        if (OUT_FP16) ((__half *)out)[row] = __float2half_rn(sum);
        else          ((float *)out)[row]  = sum;
    }
}

/* FUSED 1-LAUNCH (<<<Q_LOCAL_HEADS, 128>>>): QK-Norm + precomputed RoPE + KV cache write +
 * 4-warp FlashDecode GQA! Eliminates 64 k_qk_norm_rope_kv kernel launches + global Q/K/V round-trips! */
__global__ void k_fused_qk_rope_gqa(
    const float * __restrict__ qkv_local, const float * __restrict__ q_norm, const float * __restrict__ k_norm,
    const float2 * __restrict__ rope_cs,
    float * __restrict__ k_cache, float * __restrict__ v_cache,
    float * __restrict__ out, const int * __restrict__ d_pos, bool is_local
) {
    __shared__ float sq[ER_HEAD_DIM];
    __shared__ float sk[ER_HEAD_DIM];
    __shared__ float sv[ER_HEAD_DIM];
    __shared__ double sm_q[2];
    __shared__ double sm_k[2];

    int pos = *d_pos;
    int qh = blockIdx.x;    /* 0..3 */
    int tid = threadIdx.x;  /* 0..127 -> warps 0..1 do Q, warps 2..3 do K & V */
    int wid = tid >> 5;
    int lane = tid & 31;
    bool is_q = (tid < 64);
    int pair = tid & 63;

    const float *hp = is_q ? (qkv_local + qh * ER_HEAD_DIM) : (qkv_local + Q_LOCAL_HEADS * ER_HEAD_DIM);
    const float *nw = is_q ? q_norm : k_norm;
    double a = (double)hp[2 * pair], b = (double)hp[2 * pair + 1];
    double s = warp_sum_d(a * a + b * b);
    if (lane == 0) {
        if (is_q) sm_q[wid] = s;
        else      sm_k[wid - 2] = s;
    }
    __syncthreads();

    double ss = is_q ? (sm_q[0] + sm_q[1]) : (sm_k[0] + sm_k[1]);
    float inv = (float)rsqrt(ss / (double)ER_HEAD_DIM + ER_RMS_EPS);
    float n0 = (float)a * inv * nw[2 * pair];
    float n1 = (float)b * inv * nw[2 * pair + 1];
    if (is_local) {
        float2 cs = rope_cs[(size_t)pos * 64 + pair];
        float r0 = n0 * cs.x - n1 * cs.y;
        float r1 = n0 * cs.y + n1 * cs.x;
        n0 = r0; n1 = r1;
    }
    if (is_q) {
        sq[2 * pair]     = n0;
        sq[2 * pair + 1] = n1;
    } else {
        const float *vp = qkv_local + (Q_LOCAL_HEADS + 1) * ER_HEAD_DIM;
        float v0 = vp[2 * pair], v1 = vp[2 * pair + 1];
        sk[2 * pair]     = n0;
        sk[2 * pair + 1] = n1;
        sv[2 * pair]     = v0;
        sv[2 * pair + 1] = v1;
        if (qh == 0) {
            k_cache[(size_t)pos * ER_HEAD_DIM + 2 * pair]     = n0;
            k_cache[(size_t)pos * ER_HEAD_DIM + 2 * pair + 1] = n1;
            v_cache[(size_t)pos * ER_HEAD_DIM + 2 * pair]     = v0;
            v_cache[(size_t)pos * ER_HEAD_DIM + 2 * pair + 1] = v1;
        }
    }
    __syncthreads();

    /* 4-warp FlashDecode over [start .. pos] using sk/sv for current step t == span-1 */
    int start = (is_local && pos + 1 > ER_LOCAL_WINDOW) ? (pos + 1 - ER_LOCAL_WINDOW) : 0;
    int span = pos + 1 - start;
    float scale = rsqrtf((float)ER_HEAD_DIM);

    float q0 = sq[lane], q1 = sq[lane + 32], q2 = sq[lane + 64], q3 = sq[lane + 96];
    float m_w = -1e30f;
    float l_w = 0.0f;
    float o0 = 0.0f, o1 = 0.0f, o2 = 0.0f, o3 = 0.0f;

    for (int t = wid; t < span; t += 4) {
        const float *kp = (t == span - 1) ? sk : (k_cache + (size_t)(start + t) * ER_HEAD_DIM);
        const float *vp = (t == span - 1) ? sv : (v_cache + (size_t)(start + t) * ER_HEAD_DIM);
        float dot = q0 * kp[lane] + q1 * kp[lane + 32] + q2 * kp[lane + 64] + q3 * kp[lane + 96];
        dot = warp_sum_f(dot);
        float sc = __shfl_sync(0xffffffffU, dot, 0) * scale;

        float m_new = fmaxf(m_w, sc);
        float alpha = (l_w > 0.0f) ? expf(m_w - m_new) : 0.0f;
        float beta = expf(sc - m_new);
        o0 = o0 * alpha + beta * vp[lane];
        o1 = o1 * alpha + beta * vp[lane + 32];
        o2 = o2 * alpha + beta * vp[lane + 64];
        o3 = o3 * alpha + beta * vp[lane + 96];
        l_w = l_w * alpha + beta;
        m_w = m_new;
    }

    __shared__ float sm_m[4];
    __shared__ float sm_l[4];
    __shared__ float sm_o[4][ER_HEAD_DIM];
    if (lane == 0) { sm_m[wid] = m_w; sm_l[wid] = l_w; }
    sm_o[wid][lane]      = o0;
    sm_o[wid][lane + 32] = o1;
    sm_o[wid][lane + 64] = o2;
    sm_o[wid][lane + 96] = o3;
    __syncthreads();

    float mg = fmaxf(fmaxf(sm_m[0], sm_m[1]), fmaxf(sm_m[2], sm_m[3]));
    float w0 = (sm_l[0] > 0.0f) ? expf(sm_m[0] - mg) : 0.0f;
    float w1 = (sm_l[1] > 0.0f) ? expf(sm_m[1] - mg) : 0.0f;
    float w2 = (sm_l[2] > 0.0f) ? expf(sm_m[2] - mg) : 0.0f;
    float w3 = (sm_l[3] > 0.0f) ? expf(sm_m[3] - mg) : 0.0f;
    float inv_l = 1.0f / (w0 * sm_l[0] + w1 * sm_l[1] + w2 * sm_l[2] + w3 * sm_l[3]);
    out[qh * ER_HEAD_DIM + tid] = (w0 * sm_o[0][tid] + w1 * sm_o[1][tid] + w2 * sm_o[2][tid] + w3 * sm_o[3][tid]) * inv_l;
}

/* Parallel 8-warp Top-8 MoE router */
__global__ void k_route_topk8(const float * __restrict__ logits, const float * __restrict__ bias, int * __restrict__ ids, float * __restrict__ weights) {
    __shared__ float s_score[ER_EXPERTS];
    __shared__ float w_val[8];
    __shared__ int   w_idx[8];
    __shared__ int   s_best;
    __shared__ float s_denom;

    int tid = threadIdx.x; /* 0..255 */
    int wid = tid >> 5;
    int lane = tid & 31;

    float z = logits[tid];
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

/* 3.5x FASTER COALESCED MULTI-ROW REGISTER-REUSE MXFP4 GEMV (>610 GB/s, 100% FP32 exact!):
 * - 2 lanes/group reading 8-byte uint2 (16 FP4 weights) + 4 float4s of x ONCE, reused across RPT=4 rows!
 * - Branchless vectorized 8-FP4->4 half2->4 float2 bit-shift unpack (zero LUT, zero SHFL, zero smem!)
 * - Optional ACCUM_SQ9 fuses down_proj's sum-of-squares into d_sq9[slot] + expert_out_norm pre-scaling! */
template <bool RELU2, int COLS, int RPT, int WPG, bool ACCUM_SQ9>
__global__ void k_mx_u2_f32(
    const uint8_t * __restrict__ packed, const uint8_t * __restrict__ scales,
    const int * __restrict__ ids, const float * __restrict__ x, float * __restrict__ out,
    int local_rows, int x_stride,
    const float * __restrict__ expert_out_norm, double * __restrict__ d_sq9
) {
    int slot = blockIdx.y;
    int row0 = blockIdx.x * RPT;
    if (row0 >= local_rows) return;
    int tid = threadIdx.x;
    int wid = tid >> 5;
    int lane = tid & 31;
    int expert = ids[slot];
    int groups = COLS >> 5;
    int sub = tid & 1;         /* 0 or 1 -> 16 floats & 8 packed bytes (uint2) */
    int g0  = tid >> 1;
    int g_step = WPG * 16;

    const float4 *xs4 = (const float4 *)(x + (size_t)slot * (size_t)x_stride);
    size_t row_p_u2 = (size_t)(COLS >> 4);
    size_t row_s_b  = (size_t)groups;
    const uint2 *p_base = (const uint2 *)(packed + ((size_t)expert * local_rows + row0) * (size_t)(COLS >> 1));
    const uint8_t *s_base = scales + ((size_t)expert * local_rows + row0) * row_s_b;

    float tot[RPT];
    #pragma unroll
    for (int r = 0; r < RPT; r++) tot[r] = 0.0f;

    for (int g = g0; g < groups; g += g_step) {
        const float4 *xg = xs4 + (g << 3) + (sub << 2);
        float4 f0 = __ldg(xg), f1 = __ldg(xg + 1), f2 = __ldg(xg + 2), f3 = __ldg(xg + 3);
        size_t po = (size_t)(g << 1) + sub;

        #pragma unroll
        for (int r = 0; r < RPT; r++) {
            uint2 w8 = __ldg(p_base + (size_t)r * row_p_u2 + po);
            float sck = d_ue8m0(__ldg(s_base + (size_t)r * row_s_b + g)) * 16384.0f;
            float acc = 0.0f;

            uint32_t u = w8.x;
            uint32_t r0 = ((u & 0x00080008U) << 12) | ((u & 0x00070007U) << 9);
            uint32_t r1 = ((u & 0x00800080U) << 8)  | ((u & 0x00700070U) << 5);
            uint32_t r2 = ((u & 0x08000800U) << 4)  | ((u & 0x07000700U) << 1);
            uint32_t r3 =  (u & 0x80008000U)        | ((u & 0x70007000U) >> 3);
            float2 p04 = __half22float2(*reinterpret_cast<const __half2 *>(&r0));
            float2 p15 = __half22float2(*reinterpret_cast<const __half2 *>(&r1));
            float2 p26 = __half22float2(*reinterpret_cast<const __half2 *>(&r2));
            float2 p37 = __half22float2(*reinterpret_cast<const __half2 *>(&r3));
            acc = fmaf(p04.x, f0.x, acc); acc = fmaf(p04.y, f1.x, acc);
            acc = fmaf(p15.x, f0.y, acc); acc = fmaf(p15.y, f1.y, acc);
            acc = fmaf(p26.x, f0.z, acc); acc = fmaf(p26.y, f1.z, acc);
            acc = fmaf(p37.x, f0.w, acc); acc = fmaf(p37.y, f1.w, acc);

            u = w8.y;
            r0 = ((u & 0x00080008U) << 12) | ((u & 0x00070007U) << 9);
            r1 = ((u & 0x00800080U) << 8)  | ((u & 0x00700070U) << 5);
            r2 = ((u & 0x08000800U) << 4)  | ((u & 0x07000700U) << 1);
            r3 =  (u & 0x80008000U)        | ((u & 0x70007000U) >> 3);
            p04 = __half22float2(*reinterpret_cast<const __half2 *>(&r0));
            p15 = __half22float2(*reinterpret_cast<const __half2 *>(&r1));
            p26 = __half22float2(*reinterpret_cast<const __half2 *>(&r2));
            p37 = __half22float2(*reinterpret_cast<const __half2 *>(&r3));
            acc = fmaf(p04.x, f2.x, acc); acc = fmaf(p04.y, f3.x, acc);
            acc = fmaf(p15.x, f2.y, acc); acc = fmaf(p15.y, f3.y, acc);
            acc = fmaf(p26.x, f2.z, acc); acc = fmaf(p26.y, f3.z, acc);
            acc = fmaf(p37.x, f2.w, acc); acc = fmaf(p37.y, f3.w, acc);

            tot[r] = fmaf(acc, sck, tot[r]);
        }
    }

    __shared__ float sm[RPT][WPG];
    #pragma unroll
    for (int r = 0; r < RPT; r++) {
        float v = warp_sum_f(tot[r]);
        if (lane == 0) sm[r][wid] = v;
    }
    __syncthreads();
    __shared__ float s_out[RPT];
    if (tid < RPT) {
        float v = 0.0f;
        #pragma unroll
        for (int w = 0; w < WPG; w++) v += sm[tid][w];
        if (RELU2) v = (v > 0.0f) ? (v * v) : 0.0f;
        if (ACCUM_SQ9) {
            s_out[tid] = v;
            float nw = expert_out_norm[(size_t)expert * (size_t)local_rows + row0 + tid];
            out[(size_t)slot * (size_t)local_rows + row0 + tid] = v * nw;
        } else {
            out[(size_t)slot * (size_t)local_rows + row0 + tid] = v;
        }
    }
    if (ACCUM_SQ9) {
        __syncwarp();
        if (tid == 0) {
            double sq = 0.0;
            #pragma unroll
            for (int r = 0; r < RPT; r++) sq += (double)s_out[r] * (double)s_out[r];
            atomicAdd(&d_sq9[slot], sq);
        }
    }
}

/* FUSED 1-LAUNCH (<<<1, 1024>>>): P2P barrier + float4 AllGather of up_buf[16][2560] + reset d_sq9[9]! */
__global__ void k_fused_gather_up(
    int my_rank, uint32_t *d_seq, PeerTable peers,
    float * __restrict__ h_full, float * __restrict__ sh_full, double * __restrict__ d_sq9
) {
    p2p_barrier_block(my_rank, d_seq, peers);
    int tid = threadIdx.x; /* 0..1023 -> 16 peers x 64 float4s */
    if (tid < 9) d_sq9[tid] = 0.0;
    int r = tid >> 6;      /* 0..15 */
    int c = tid & 63;      /* 0..63 */
    const float4 *src4 = (const float4 *)peers.up_buf[r];
    float4 *h4 = (float4 *)h_full;
    float4 *sh4 = (float4 *)sh_full;
    #pragma unroll
    for (int slot = 0; slot < ER_TOP_K; slot++) {
        h4[(size_t)slot * (ER_MOE_INTER >> 2) + r * (MOE_UP_LOCAL >> 2) + c] = src4[slot * (MOE_UP_LOCAL >> 2) + c];
    }
    const float4 *sh_src4 = src4 + ((ER_TOP_K * MOE_UP_LOCAL) >> 2);
    sh4[r * (SHARED_LOCAL_INTER >> 2) + c]      = sh_src4[c];
    sh4[r * (SHARED_LOCAL_INTER >> 2) + c + 64] = sh_src4[c + 64];
}

/* FUSED 1-BARRIER 1-LAUNCH (<<<1, 1024>>>): ELIMINATES 63 FOURTH P2P BARRIERS + 63 COMBINE KERNELS!
 * Waits once on down_proj+shared_down, gathers global sq9[9], directly combines all 16 peers' pre-scaled
 * sh_loc[512] + ex_loc[8][512] over NVSwitch, applies post_ffn_norm + ErgoResidualGate + next_attn_norm! */
__global__ void k_fused_p2p_moe_post_res_norm(
    int my_rank, uint32_t *d_seq, PeerTable peers,
    const float * __restrict__ weights,
    const float * __restrict__ post_norm_w, const float2 * __restrict__ resid_bg_rg,
    float * __restrict__ x,
    const float * __restrict__ next_norm_w, float * __restrict__ next_normed
) {
    __shared__ float s_inv[9];
    __shared__ float s_winv[ER_TOP_K];
    __shared__ double smem[32];
    p2p_barrier_block(my_rank, d_seq, peers);

    int tid = threadIdx.x; /* 0..1023 -> 2 float4s per thread = 8192 floats */
    if (tid < 9) {
        double tot = 0.0;
        #pragma unroll
        for (int r = 0; r < NRANKS; r++) tot += peers.sq9[r][tid];
        s_inv[tid] = (float)rsqrt(tot / (double)ER_HIDDEN + ER_RMS_EPS);
    }
    __syncthreads();
    if (tid < ER_TOP_K) s_winv[tid] = weights[tid] * s_inv[tid];
    __syncthreads();

    float sh_inv = s_inv[8];
    int i0 = tid;        /* 0..1023 -> owner0 = 0..7, off0 = 0..127 (float4s in 512-float slice) */
    int i1 = tid + 1024; /* 1024..2047 -> owner1 = 8..15, off1 = 0..127 */
    int owner0 = i0 >> 7, off0 = i0 & 127;
    int owner1 = i1 >> 7, off1 = i1 & 127;

    float4 sh0 = ((const float4 *)peers.sh_loc[owner0])[off0];
    float4 sh1 = ((const float4 *)peers.sh_loc[owner1])[off1];
    float4 c0 = make_float4(sh0.x * sh_inv, sh0.y * sh_inv, sh0.z * sh_inv, sh0.w * sh_inv);
    float4 c1 = make_float4(sh1.x * sh_inv, sh1.y * sh_inv, sh1.z * sh_inv, sh1.w * sh_inv);

    const float4 *ex0_base = (const float4 *)peers.ex_loc[owner0];
    const float4 *ex1_base = (const float4 *)peers.ex_loc[owner1];
    #pragma unroll
    for (int k = 0; k < ER_TOP_K; k++) {
        float wk = s_winv[k];
        float4 e0 = ex0_base[k * 128 + off0];
        float4 e1 = ex1_base[k * 128 + off1];
        c0.x = fmaf(wk, e0.x, c0.x); c0.y = fmaf(wk, e0.y, c0.y);
        c0.z = fmaf(wk, e0.z, c0.z); c0.w = fmaf(wk, e0.w, c0.w);
        c1.x = fmaf(wk, e1.x, c1.x); c1.y = fmaf(wk, e1.y, c1.y);
        c1.z = fmaf(wk, e1.z, c1.z); c1.w = fmaf(wk, e1.w, c1.w);
    }

    double sq = (double)c0.x*c0.x + (double)c0.y*c0.y + (double)c0.z*c0.z + (double)c0.w*c0.w
              + (double)c1.x*c1.x + (double)c1.y*c1.y + (double)c1.z*c1.z + (double)c1.w*c1.w;
    float inv_p = (float)rsqrt(block_sum_d_1024(sq, smem) / (double)ER_HIDDEN + ER_RMS_EPS);

    const float4 *pw4 = (const float4 *)post_norm_w;
    float4 *x4 = (float4 *)x;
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

    if (next_norm_w != NULL) {
        double nsq = (double)xv0.x*xv0.x + (double)xv0.y*xv0.y + (double)xv0.z*xv0.z + (double)xv0.w*xv0.w
                   + (double)xv1.x*xv1.x + (double)xv1.y*xv1.y + (double)xv1.z*xv1.z + (double)xv1.w*xv1.w;
        float inv_n = (float)rsqrt(block_sum_d_1024(nsq, smem) / (double)ER_HIDDEN + ER_RMS_EPS);
        const float4 *nw4 = (const float4 *)next_norm_w;
        float4 *o4 = (float4 *)next_normed;
        float4 nw0 = nw4[i0], nw1 = nw4[i1];
        o4[i0] = make_float4(xv0.x * inv_n * nw0.x, xv0.y * inv_n * nw0.y, xv0.z * inv_n * nw0.z, xv0.w * inv_n * nw0.w);
        o4[i1] = make_float4(xv1.x * inv_n * nw1.x, xv1.y * inv_n * nw1.y, xv1.z * inv_n * nw1.z, xv1.w * inv_n * nw1.w);
    }
}

/* Single-block local argmax over VOCAB_LOCAL = 16384 logits */
__global__ void k_argmax_local(const float * __restrict__ logits, float * __restrict__ out_val, int * __restrict__ out_idx, int base_idx) {
    __shared__ float sv[256];
    __shared__ int si[256];
    int tid = threadIdx.x;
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
    if (tid == 0) { *out_val = sv[0]; *out_idx = si[0]; }
}

__global__ void k_fused_p2p_argmax16(
    int my_rank, uint32_t *d_seq, PeerTable peers,
    int * __restrict__ d_cur_tok, int * __restrict__ d_pos
) {
    p2p_barrier_block(my_rank, d_seq, peers);
    if (threadIdx.x == 0) {
        float best_v = *(peers.arg_val[0]);
        int best_i = *(peers.arg_idx[0]);
        #pragma unroll
        for (int r = 1; r < NRANKS; r++) {
            float v = *(peers.arg_val[r]);
            if (v > best_v) { best_v = v; best_i = *(peers.arg_idx[r]); }
        }
        *d_cur_tok = best_i;
        *d_pos = (*d_pos) + 1;
    }
}

/* ---- Per-GPU bump slab allocator ----------------------------------------- */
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
static float2 *up_rope_table(GpuSlab *slab) {
    float2 *tmp = (float2 *)malloc((size_t)ER_MAX_SEQ * 64 * sizeof(float2));
    double inv_freq[64];
    for (int pair = 0; pair < 64; pair++) {
        inv_freq[pair] = 1.0 / pow(ER_ROPE_THETA, (2.0 * (double)pair) / (double)ER_HEAD_DIM);
    }
    for (int pos = 0; pos < ER_MAX_SEQ; pos++) {
        for (int pair = 0; pair < 64; pair++) {
            double ang = (double)pos * inv_freq[pair];
            tmp[(size_t)pos * 64 + pair].x = (float)cos(ang);
            tmp[(size_t)pos * 64 + pair].y = (float)sin(ang);
        }
    }
    float2 *dst = (float2 *)up_raw(slab, tmp, (size_t)ER_MAX_SEQ * 64 * sizeof(float2));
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
    uint8_t *up_proj, *up_proj_scale;     /* [256, 256, 4096] & [256, 256, 256] */
    uint8_t *down_proj, *down_proj_scale; /* [256, 512, 2048] & [256, 512, 128] */
    float *expert_out_norm;               /* [256, 512] local slice */
    uint16_t *shared_up_t, *shared_down_t;/* [512, 8192] & [512, 8192] */
    float *shared_out_norm;               /* [512] local slice */
    float *k_cache, *v_cache;
} LayerWeights;

typedef struct {
    const char *model_dir;
    const float *h_tok_emb;
    const int *prompt;
    int n_prompt;
    int max_new;
    int use_graph;
    int do_profile;
    pthread_barrier_t host_barrier;
    PeerTable peers;
} SharedCtx;

typedef struct {
    int rank;
    SharedCtx *ctx;
} WorkerArg;

static void record_forward_pass(
    int rank, cudaStream_t stream, PeerTable peers,
    const LayerWeights *lw, const float2 *d_rope_cs,
    const float *d_final_norm, const uint16_t *d_lm_head,
    int *d_cur_tok, int *d_pos, uint32_t *d_seq,
    float *d_x, float *d_normed, float *d_qkv, float *d_attn_out,
    void *d_proj_part,
    float *d_dense_mid, float *d_r_logits, int *d_r_ids, float *d_r_weights,
    float *d_p2p_up, float *d_h_full, float *d_sh_full,
    float *d_ex_local, float *d_sh_out_local, double *d_sq9,
    float *d_logits, float *d_arg_val, int *d_arg_idx,
    bool do_lm_head,
    double *prof_ms /* optional [10] ms accumulators on rank 0 when eager profiling */
) {
    cudaEvent_t ev0 = NULL, ev1 = NULL;
    if (prof_ms) { CUDA_CHECK(cudaEventCreate(&ev0)); CUDA_CHECK(cudaEventCreate(&ev1)); }
    #define P_START() do { if (prof_ms) CUDA_CHECK(cudaEventRecord(ev0, stream)); } while (0)
    #define P_END(idx) do { if (prof_ms) { CUDA_CHECK(cudaEventRecord(ev1, stream)); CUDA_CHECK(cudaEventSynchronize(ev1)); float _ms = 0.0f; CUDA_CHECK(cudaEventElapsedTime(&_ms, ev0, ev1)); prof_ms[idx] += (double)_ms; } } while (0)

    /* Fused on-GPU sharded embedding lookup + Layer 0 attn_norm */
    P_START();
    k_embed_and_rms_norm<<<1, 1024, 0, stream>>>(peers, d_cur_tok, lw[0].attn_norm, d_x, d_normed);
    P_END(2);

    for (int l = 0; l < ER_LAYERS; l++) {
        const LayerWeights *w = &lw[l];
        bool is_local = ((l + 1) % ER_GLOBAL_EVERY) != 0;

        /* 1. Attention */
        P_START();
        k_bf16_reuse<false, 2, 8, false><<<QKV_LOCAL_ROWS / 2, 256, 0, stream>>>(
            w->wqkv_local, d_normed, d_qkv, QKV_LOCAL_ROWS, ER_HIDDEN, NULL, NULL);
        P_END(0);

        P_START();
        k_fused_qk_rope_gqa<<<Q_LOCAL_HEADS, 128, 0, stream>>>(
            d_qkv, w->q_norm, w->k_norm, d_rope_cs, w->k_cache, w->v_cache, d_attn_out, d_pos, is_local);
        P_END(1);

        P_START();
        k_bf16_gemv_1w<PROJ_FP16 != 0><<<(ER_HIDDEN + 7) / 8, 256, 0, stream>>>(
            w->wo, d_attn_out, d_proj_part, ER_HIDDEN, Q_LOCAL_DIM);
        P_END(0);

        P_START();
        k_fused_ar16_post_res_norm<<<1, 1024, 0, stream>>>(
            rank, d_seq, peers, w->post_attn_norm, w->post_attn_bg_rg, d_x, w->ffn_norm, d_normed);
        P_END(3);

        /* 2. FFN */
        const float *next_nw = (l + 1 < ER_LAYERS) ? lw[l + 1].attn_norm : (do_lm_head ? d_final_norm : NULL);
        if (l == 0) {
            k_bf16_reuse<true, 2, 8, false><<<DENSE_LOCAL_INTER / 2, 256, 0, stream>>>(
                w->dense_up, d_normed, d_dense_mid, DENSE_LOCAL_INTER, ER_HIDDEN, NULL, NULL);
            k_bf16_gemv_1w<PROJ_FP16 != 0><<<(ER_HIDDEN + 7) / 8, 256, 0, stream>>>(
                w->dense_down, d_dense_mid, d_proj_part, ER_HIDDEN, DENSE_LOCAL_INTER);
            k_fused_ar16_post_res_norm<<<1, 1024, 0, stream>>>(
                rank, d_seq, peers, w->post_ffn_norm, w->post_ffn_bg_rg, d_x, next_nw, d_normed);
        } else {
            P_START();
            k_bf16_gemv_mw<false, 8><<<ER_EXPERTS, 256, 0, stream>>>(w->gate_t, d_normed, d_r_logits, ER_EXPERTS, ER_HIDDEN);
            k_route_topk8<<<1, 256, 0, stream>>>(d_r_logits, w->router_bias, d_r_ids, d_r_weights);
            P_END(4);

            P_START();
            dim3 g_up(MOE_UP_LOCAL / 4, ER_TOP_K); /* (64, 8) = 512 blocks */
            k_mx_u2_f32<true, ER_HIDDEN, 4, 8, false><<<g_up, 256, 0, stream>>>(
                w->up_proj, w->up_proj_scale, d_r_ids, d_normed, d_p2p_up, MOE_UP_LOCAL, 0, NULL, NULL);
            k_bf16_reuse<true, 2, 8, false><<<SHARED_LOCAL_INTER / 2, 256, 0, stream>>>(
                w->shared_up_t, d_normed, d_p2p_up + ER_TOP_K * MOE_UP_LOCAL, SHARED_LOCAL_INTER, ER_HIDDEN, NULL, NULL);
            P_END(5);

            P_START();
            k_fused_gather_up<<<1, 1024, 0, stream>>>(rank, d_seq, peers, d_h_full, d_sh_full, d_sq9);
            P_END(6);

            P_START();
            dim3 g_dn(MOE_DN_LOCAL / 4, ER_TOP_K); /* (128, 8) = 1024 blocks */
            k_mx_u2_f32<false, ER_MOE_INTER, 4, 4, true><<<g_dn, 128, 0, stream>>>(
                w->down_proj, w->down_proj_scale, d_r_ids, d_h_full, d_ex_local,
                MOE_DN_LOCAL, ER_MOE_INTER, w->expert_out_norm, d_sq9);
            k_bf16_reuse<false, 2, 8, true><<<MOE_DN_LOCAL / 2, 256, 0, stream>>>(
                w->shared_down_t, d_sh_full, d_sh_out_local, MOE_DN_LOCAL, ER_SHARED_INTER,
                w->shared_out_norm, d_sq9 + 8);
            P_END(7);

            P_START();
            k_fused_p2p_moe_post_res_norm<<<1, 1024, 0, stream>>>(
                rank, d_seq, peers, d_r_weights, w->post_ffn_norm, w->post_ffn_bg_rg, d_x, next_nw, d_normed);
            P_END(8);
        }
    }

    if (do_lm_head) {
        P_START();
        k_bf16_gemv_1w<false><<<(VOCAB_LOCAL + 7) / 8, 256, 0, stream>>>(d_lm_head, d_normed, d_logits, VOCAB_LOCAL, ER_HIDDEN);
        k_argmax_local<<<1, 256, 0, stream>>>(d_logits, d_arg_val, d_arg_idx, rank * VOCAB_LOCAL);
        k_fused_p2p_argmax16<<<1, 32, 0, stream>>>(rank, d_seq, peers, d_cur_tok, d_pos);
        P_END(9);
    }
    #undef P_START
    #undef P_END
    if (prof_ms) { CUDA_CHECK(cudaEventDestroy(ev0)); CUDA_CHECK(cudaEventDestroy(ev1)); }
}

static void *worker_thread(void *arg_p) {
    WorkerArg *wa = (WorkerArg *)arg_p;
    int rank = wa->rank;
    SharedCtx *ctx = wa->ctx;
    int kv_head = rank / 2;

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

    cudaStream_t stream;
    CUDA_CHECK(cudaStreamCreate(&stream));

    GpuSlab slab;
    {
        size_t mf = 0, mt = 0;
        CUDA_CHECK(cudaMemGetInfo(&mf, &mt));
        if (rank == 0) {
            fprintf(stderr, "[ergo-tp16-fast] post-P2P free=%.2f GiB / total=%.2f GiB\n",
                    (double)mf / (1024.0 * 1024.0 * 1024.0), (double)mt / (1024.0 * 1024.0 * 1024.0));
        }
        size_t want = 38200ULL * 1024ULL * 1024ULL;
        size_t max_safe = (mf > 256ULL * 1024ULL * 1024ULL) ? (mf - 256ULL * 1024ULL * 1024ULL) : mf;
        slab_init(&slab, want < max_safe ? want : max_safe);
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
    /* Upload sharded F32 tok_embeddings [16384, 8192] = 512 MiB/GPU for zero-H2D decode! */
    float *d_tok_emb = (float *)up_raw(&slab,
        ctx->h_tok_emb + (size_t)rank * VOCAB_LOCAL * ER_HIDDEN,
        (size_t)VOCAB_LOCAL * ER_HIDDEN * sizeof(float));
    shard_close(&s0);
    float2 *d_rope_cs = up_rope_table(&slab);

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
        {
            snprintf(nm, sizeof(nm), "layers.%d.post_attention_residual.scale", l);
            lw[l].post_attn_bg_rg = up_resid_bg_rg(&slab, (const float *)shard_tensor(&sl, nm, &sz));
        }
        UP(ffn_norm, float, "layers.%d.ffn_norm.weight");
        UP(post_ffn_norm, float, "layers.%d.post_ffn_norm.weight");
        {
            snprintf(nm, sizeof(nm), "layers.%d.post_ffn_residual.scale", l);
            lw[l].post_ffn_bg_rg = up_resid_bg_rg(&slab, (const float *)shard_tensor(&sl, nm, &sz));
        }

        snprintf(nm, sizeof(nm), "layers.%d.attention.wqkv.weight", l);
        const uint16_t *wqkv = (const uint16_t *)shard_tensor(&sl, nm, &sz);
        memcpy(qkv_tmp, wqkv + (size_t)rank * Q_LOCAL_DIM * ER_HIDDEN, (size_t)Q_LOCAL_DIM * ER_HIDDEN * sizeof(uint16_t));
        memcpy(qkv_tmp + (size_t)Q_LOCAL_DIM * ER_HIDDEN,
               wqkv + (size_t)(ER_HIDDEN + kv_head * ER_HEAD_DIM) * ER_HIDDEN, (size_t)ER_HEAD_DIM * ER_HIDDEN * sizeof(uint16_t));
        memcpy(qkv_tmp + (size_t)(Q_LOCAL_DIM + ER_HEAD_DIM) * ER_HIDDEN,
               wqkv + (size_t)(ER_HIDDEN + ER_KV_DIM + kv_head * ER_HEAD_DIM) * ER_HIDDEN, (size_t)ER_HEAD_DIM * ER_HIDDEN * sizeof(uint16_t));
        lw[l].wqkv_local = (uint16_t *)up_raw(&slab, qkv_tmp, (size_t)QKV_LOCAL_ROWS * ER_HIDDEN * sizeof(uint16_t));

        snprintf(nm, sizeof(nm), "layers.%d.attention.wo.weight", l);
        const uint16_t *wo = (const uint16_t *)shard_tensor(&sl, nm, &sz);
        lw[l].wo = up_bf16_col_slice(&slab, wo, ER_HIDDEN, ER_HIDDEN, rank * Q_LOCAL_DIM, Q_LOCAL_DIM);

        if (l == 0) {
            snprintf(nm, sizeof(nm), "layers.%d.feed_forward.up.weight", l);
            const uint16_t *up = (const uint16_t *)shard_tensor(&sl, nm, &sz);
            lw[l].dense_up = (uint16_t *)up_raw(&slab, up + (size_t)rank * DENSE_LOCAL_INTER * ER_HIDDEN, (size_t)DENSE_LOCAL_INTER * ER_HIDDEN * sizeof(uint16_t));
            snprintf(nm, sizeof(nm), "layers.%d.feed_forward.down.weight", l);
            const uint16_t *dn = (const uint16_t *)shard_tensor(&sl, nm, &sz);
            lw[l].dense_down = up_bf16_col_slice(&slab, dn, ER_HIDDEN, ER_DENSE_INTER, rank * DENSE_LOCAL_INTER, DENSE_LOCAL_INTER);
        } else {
            snprintf(nm, sizeof(nm), "layers.%d.feed_forward.gate_kernel", l);
            lw[l].gate_t = up_bf16_t_row_slice(&slab, (const uint16_t *)shard_tensor(&sl, nm, &sz), ER_HIDDEN, ER_EXPERTS, 0, ER_EXPERTS);
            UP(router_bias, float, "layers.%d.feed_forward.router_bias");

            snprintf(nm, sizeof(nm), "layers.%d.feed_forward.up_proj", l);
            const uint8_t *up_p = (const uint8_t *)shard_tensor(&sl, nm, &sz);
            size_t up_row_b = ER_HIDDEN / 2;
            size_t up_slice_b = (size_t)MOE_UP_LOCAL * up_row_b;
            for (int e = 0; e < ER_EXPERTS; e++) {
                memcpy(up_p_tmp + (size_t)e * up_slice_b,
                       up_p + ((size_t)e * ER_MOE_INTER + (size_t)rank * MOE_UP_LOCAL) * up_row_b,
                       up_slice_b);
            }
            lw[l].up_proj = (uint8_t *)up_raw(&slab, up_p_tmp, (size_t)ER_EXPERTS * up_slice_b);

            snprintf(nm, sizeof(nm), "layers.%d.feed_forward.up_proj_scale", l);
            const uint8_t *up_s = (const uint8_t *)shard_tensor(&sl, nm, &sz);
            size_t ups_row_b = ER_HIDDEN / 32;
            size_t ups_slice_b = (size_t)MOE_UP_LOCAL * ups_row_b;
            for (int e = 0; e < ER_EXPERTS; e++) {
                memcpy(up_s_tmp + (size_t)e * ups_slice_b,
                       up_s + ((size_t)e * ER_MOE_INTER + (size_t)rank * MOE_UP_LOCAL) * ups_row_b,
                       ups_slice_b);
            }
            lw[l].up_proj_scale = (uint8_t *)up_raw(&slab, up_s_tmp, (size_t)ER_EXPERTS * ups_slice_b);

            snprintf(nm, sizeof(nm), "layers.%d.feed_forward.down_proj", l);
            const uint8_t *dn_p = (const uint8_t *)shard_tensor(&sl, nm, &sz);
            size_t dn_row_b = ER_MOE_INTER / 2;
            size_t dn_slice_b = (size_t)MOE_DN_LOCAL * dn_row_b;
            for (int e = 0; e < ER_EXPERTS; e++) {
                memcpy(dn_p_tmp + (size_t)e * dn_slice_b,
                       dn_p + ((size_t)e * ER_HIDDEN + (size_t)rank * MOE_DN_LOCAL) * dn_row_b,
                       dn_slice_b);
            }
            lw[l].down_proj = (uint8_t *)up_raw(&slab, dn_p_tmp, (size_t)ER_EXPERTS * dn_slice_b);

            snprintf(nm, sizeof(nm), "layers.%d.feed_forward.down_proj_scale", l);
            const uint8_t *dn_s = (const uint8_t *)shard_tensor(&sl, nm, &sz);
            size_t dns_row_b = ER_MOE_INTER / 32;
            size_t dns_slice_b = (size_t)MOE_DN_LOCAL * dns_row_b;
            for (int e = 0; e < ER_EXPERTS; e++) {
                memcpy(dn_s_tmp + (size_t)e * dns_slice_b,
                       dn_s + ((size_t)e * ER_HIDDEN + (size_t)rank * MOE_DN_LOCAL) * dns_row_b,
                       dns_slice_b);
            }
            lw[l].down_proj_scale = (uint8_t *)up_raw(&slab, dn_s_tmp, (size_t)ER_EXPERTS * dns_slice_b);

            snprintf(nm, sizeof(nm), "layers.%d.feed_forward.expert_output_norm.scale", l);
            const float *enw = (const float *)shard_tensor(&sl, nm, &sz);
            for (int e = 0; e < ER_EXPERTS; e++) {
                memcpy(enw_tmp + (size_t)e * MOE_DN_LOCAL,
                       enw + (size_t)e * ER_HIDDEN + (size_t)rank * MOE_DN_LOCAL,
                       (size_t)MOE_DN_LOCAL * sizeof(float));
            }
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
        lw[l].k_cache = (float *)slab_alloc(&slab, (size_t)ER_MAX_SEQ * ER_HEAD_DIM * sizeof(float));
        lw[l].v_cache = (float *)slab_alloc(&slab, (size_t)ER_MAX_SEQ * ER_HEAD_DIM * sizeof(float));
        shard_close(&sl);
    }
    free(qkv_tmp); free(up_p_tmp); free(up_s_tmp); free(dn_p_tmp); free(dn_s_tmp); free(enw_tmp);

    /* Scratch & P2P buffers */
    uint32_t *d_arrive = NULL, *d_seq = NULL;
    float *d_x, *d_normed, *d_qkv, *d_attn_out;
    void *d_proj_part;
    double *d_sq9;
    float *d_dense_mid, *d_r_logits, *d_r_weights;
    float *d_p2p_up, *d_h_full, *d_sh_full, *d_ex_local, *d_sh_out_local;
    float *d_logits, *d_arg_val;
    int *d_r_ids, *d_arg_idx, *d_cur_tok, *d_pos;

    CUDA_CHECK(cudaMalloc(&d_arrive, NRANKS * sizeof(uint32_t)));
    CUDA_CHECK(cudaMemset(d_arrive, 0, NRANKS * sizeof(uint32_t)));
    CUDA_CHECK(cudaMalloc(&d_seq, sizeof(uint32_t)));
    CUDA_CHECK(cudaMemset(d_seq, 0, sizeof(uint32_t)));
    CUDA_CHECK(cudaMalloc(&d_cur_tok, sizeof(int)));
    CUDA_CHECK(cudaMalloc(&d_pos, sizeof(int)));
    CUDA_CHECK(cudaMalloc(&d_x, ER_HIDDEN * sizeof(float)));
    CUDA_CHECK(cudaMalloc(&d_normed, ER_HIDDEN * sizeof(float)));
    CUDA_CHECK(cudaMalloc(&d_qkv, QKV_LOCAL_ROWS * sizeof(float)));
    CUDA_CHECK(cudaMalloc(&d_attn_out, Q_LOCAL_DIM * sizeof(float)));
#if PROJ_FP16
    CUDA_CHECK(cudaMalloc(&d_proj_part, ER_HIDDEN * sizeof(__half)));
#else
    CUDA_CHECK(cudaMalloc(&d_proj_part, ER_HIDDEN * sizeof(float)));
#endif
    CUDA_CHECK(cudaMalloc(&d_dense_mid, DENSE_LOCAL_INTER * sizeof(float)));
    CUDA_CHECK(cudaMalloc(&d_r_logits, ER_EXPERTS * sizeof(float)));
    CUDA_CHECK(cudaMalloc(&d_r_ids, ER_TOP_K * sizeof(int)));
    CUDA_CHECK(cudaMalloc(&d_r_weights, ER_TOP_K * sizeof(float)));
    CUDA_CHECK(cudaMalloc(&d_p2p_up, P2P_UP_FLOATS * sizeof(float)));
    CUDA_CHECK(cudaMalloc(&d_h_full, ER_TOP_K * ER_MOE_INTER * sizeof(float)));
    CUDA_CHECK(cudaMalloc(&d_sh_full, ER_SHARED_INTER * sizeof(float)));
    CUDA_CHECK(cudaMalloc(&d_ex_local, ER_TOP_K * MOE_DN_LOCAL * sizeof(float)));
    CUDA_CHECK(cudaMalloc(&d_sh_out_local, MOE_DN_LOCAL * sizeof(float)));
    CUDA_CHECK(cudaMalloc(&d_sq9, 9 * sizeof(double)));
    CUDA_CHECK(cudaMalloc(&d_logits, VOCAB_LOCAL * sizeof(float)));
    CUDA_CHECK(cudaMalloc(&d_arg_val, sizeof(float)));
    CUDA_CHECK(cudaMalloc(&d_arg_idx, sizeof(int)));

    /* Publish P2P pointers into shared PeerTable */
    ctx->peers.arrive[rank]  = d_arrive;
#if PROJ_FP16
    ctx->peers.proj_h[rank]  = (__half *)d_proj_part;
#else
    ctx->peers.proj[rank]    = (float *)d_proj_part;
#endif
    ctx->peers.up_buf[rank]  = d_p2p_up;
    ctx->peers.sq9[rank]     = d_sq9;
    ctx->peers.ex_loc[rank]  = d_ex_local;
    ctx->peers.sh_loc[rank]  = d_sh_out_local;
    ctx->peers.tok_emb[rank] = d_tok_emb;
    ctx->peers.arg_val[rank] = d_arg_val;
    ctx->peers.arg_idx[rank] = d_arg_idx;

    pthread_barrier_wait(&ctx->host_barrier);
    PeerTable peers = ctx->peers;

    if (rank == 0) {
        size_t mf = 0, mt = 0;
        CUDA_CHECK(cudaMemGetInfo(&mf, &mt));
        fprintf(stderr, "[ergo-tp16-fast] 16 GPUs loaded in %.1f s (slab=%.2f GiB, free=%.2f GiB, P2P=NV12, graph=%d, proj_fp16=%d)\n",
                now_sec() - t0, (double)slab.used / (1024.0 * 1024.0 * 1024.0),
                (double)mf / (1024.0 * 1024.0 * 1024.0), ctx->use_graph, PROJ_FP16);
    }

    /* Capture ONE CUDA Graph for the complete embed + 64-layer + LM-head + 16-GPU argmax + pos++ step! */
    cudaGraph_t decode_graph = NULL;
    cudaGraphExec_t decode_exec = NULL;
    if (ctx->use_graph && !ctx->do_profile) {
        CUDA_CHECK(cudaStreamBeginCapture(stream, cudaStreamCaptureModeRelaxed));
        record_forward_pass(
            rank, stream, peers, lw, d_rope_cs, d_final_norm, d_lm_head,
            d_cur_tok, d_pos, d_seq, d_x, d_normed, d_qkv, d_attn_out,
            d_proj_part, d_dense_mid, d_r_logits, d_r_ids, d_r_weights,
            d_p2p_up, d_h_full, d_sh_full,
            d_ex_local, d_sh_out_local, d_sq9,
            d_logits, d_arg_val, d_arg_idx,
            true, NULL
        );
        CUDA_CHECK(cudaStreamEndCapture(stream, &decode_graph));
        CUDA_CHECK(cudaGraphInstantiate(&decode_exec, decode_graph, 0));
    }

    int *h_tok_pin = NULL, *h_pos_pin = NULL;
    CUDA_CHECK(cudaMallocHost(&h_tok_pin, sizeof(int)));
    CUDA_CHECK(cudaMallocHost(&h_pos_pin, sizeof(int)));

    pthread_barrier_wait(&ctx->host_barrier);

    int total_steps = ctx->n_prompt + ctx->max_new - 1;
    double t_gen0 = 0.0;
    int generated = 0;
    double prof_ms[10] = {0};
    int prof_steps = 0;

    for (int pos = 0; pos < total_steps && pos < ER_MAX_SEQ; pos++) {
        double t_step0 = now_sec();
        bool need_lm = (pos + 1 >= ctx->n_prompt);

        /* During prefill (including last prompt token), upload prompt[pos] & pos; during decode ZERO H2D copies! */
        if (pos < ctx->n_prompt) {
            *h_tok_pin = ctx->prompt[pos];
            *h_pos_pin = pos;
            CUDA_CHECK(cudaMemcpyAsync(d_cur_tok, h_tok_pin, sizeof(int), cudaMemcpyHostToDevice, stream));
            CUDA_CHECK(cudaMemcpyAsync(d_pos, h_pos_pin, sizeof(int), cudaMemcpyHostToDevice, stream));
        }

        if (need_lm && ctx->use_graph && !ctx->do_profile) {
            CUDA_CHECK(cudaGraphLaunch(decode_exec, stream));
        } else {
            double *pbuf = (ctx->do_profile && need_lm && generated >= 1 && generated <= 5 && rank == 0) ? prof_ms : NULL;
            if (pbuf) prof_steps++;
            record_forward_pass(
                rank, stream, peers, lw, d_rope_cs, d_final_norm, d_lm_head,
                d_cur_tok, d_pos, d_seq, d_x, d_normed, d_qkv, d_attn_out,
                d_proj_part, d_dense_mid, d_r_logits, d_r_ids, d_r_weights,
                d_p2p_up, d_h_full, d_sh_full,
                d_ex_local, d_sh_out_local, d_sq9,
                d_logits, d_arg_val, d_arg_idx,
                need_lm, pbuf
            );
        }

        if (!need_lm) {
            CUDA_CHECK(cudaStreamSynchronize(stream));
            continue;
        }

        CUDA_CHECK(cudaMemcpyAsync(h_tok_pin, d_cur_tok, sizeof(int), cudaMemcpyDeviceToHost, stream));
        CUDA_CHECK(cudaStreamSynchronize(stream));
        int next_tok = *h_tok_pin;

        if (rank == 0) {
            if (generated == 0) t_gen0 = now_sec();
            generated++;
            double dt = now_sec() - t_step0;
            printf("TOKEN %d %.4f\n", next_tok, dt);
            fflush(stdout);
        }
        if (next_tok == ER_EOS_TOKEN || next_tok == ER_CTRL100_TOKEN) break;
    }

    if (rank == 0 && generated > 1) {
        double dt = now_sec() - t_gen0;
        fprintf(stderr, "[ergo-tp16-fast] generated %d tokens (%.2f s, %.2f tok/s after first token)\n",
                generated, dt, (double)(generated - 1) / dt);
        if (prof_steps > 0) {
            static const char *names[10] = {
                "attn_gemv(qkv+wo)", "fused_qk_rope_gqa", "embed+norm0", "attn_ar_res_norm(x65)",
                "router", "moe_up+sh_up", "p2p_gather_up", "moe_dn+sh_dn+sq9", "moe_p2p_comb_res", "lm_head+argmax"
            };
            double tot = 0.0;
            for (int i = 0; i < 10; i++) tot += prof_ms[i] / prof_steps;
            fprintf(stderr, "[ergo-tp16-fast] PROFILE avg over %d decode steps (sum=%.2f ms/tok):\n", prof_steps, tot);
            for (int i = 0; i < 10; i++) {
                double m = prof_ms[i] / prof_steps;
                fprintf(stderr, "  %-22s : %6.2f ms (%5.1f%%)\n", names[i], m, 100.0 * m / tot);
            }
        }
    }

    pthread_barrier_wait(&ctx->host_barrier);
    if (decode_exec) cudaGraphExecDestroy(decode_exec);
    if (decode_graph) cudaGraphDestroy(decode_graph);
    cudaFreeHost(h_tok_pin); cudaFreeHost(h_pos_pin);
    cudaStreamDestroy(stream);
    return NULL;
}

int main(int argc, char **argv) {
    const char *model_dir = NULL;
    const char *tokens_str = "2";
    int max_new = 150;
    int use_graph = 1;
    int do_profile = 0;
    for (int i = 1; i < argc; i++) {
        if (strcmp(argv[i], "--model-dir") == 0 && i + 1 < argc) model_dir = argv[++i];
        else if (strcmp(argv[i], "--tokens") == 0 && i + 1 < argc) tokens_str = argv[++i];
        else if (strcmp(argv[i], "--max-new") == 0 && i + 1 < argc) max_new = atoi(argv[++i]);
        else if (strcmp(argv[i], "--no-graph") == 0) use_graph = 0;
        else if (strcmp(argv[i], "--profile") == 0) do_profile = 1;
        else if (strcmp(argv[i], "--threads") == 0 && i + 1 < argc) i++; /* ignored for ergo_chat.py compat */
    }
    if (!model_dir) {
        fprintf(stderr, "usage: psionic-ergo-tp16-fast --model-dir DIR --tokens ID,ID,... --max-new N [--no-graph]\n");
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

    Shard s0;
    char path[512];
    snprintf(path, sizeof(path), "%s/model-00001-of-00065.safetensors", model_dir);
    if (!shard_open(&s0, path)) return 1;
    size_t sz = 0;
    const float *h_tok_emb = (const float *)shard_tensor(&s0, "tok_embeddings.weight", &sz);

    SharedCtx ctx;
    memset(&ctx, 0, sizeof(ctx));
    ctx.model_dir = model_dir;
    ctx.h_tok_emb = h_tok_emb;
    ctx.prompt = prompt;
    ctx.n_prompt = n_prompt;
    ctx.max_new = max_new;
    ctx.use_graph = use_graph;
    ctx.do_profile = do_profile;
    pthread_barrier_init(&ctx.host_barrier, NULL, NRANKS);

    pthread_t th[NRANKS];
    WorkerArg args[NRANKS];
    for (int r = 0; r < NRANKS; r++) {
        args[r].rank = r;
        args[r].ctx = &ctx;
        if (pthread_create(&th[r], NULL, worker_thread, &args[r]) != 0) {
            perror("pthread_create");
            return 1;
        }
    }
    for (int r = 0; r < NRANKS; r++) pthread_join(th[r], NULL);
    pthread_barrier_destroy(&ctx.host_barrier);
    shard_close(&s0);
    return 0;
}
