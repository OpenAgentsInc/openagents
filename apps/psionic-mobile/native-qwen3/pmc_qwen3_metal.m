#import <Foundation/Foundation.h>
#import <Metal/Metal.h>
#include "pmc_qwen3.h"
#include <stdatomic.h>
#include <string.h>
#include <unistd.h>

// Metal Shading Language kernels for full 28-layer Qwen3 Q4_0 / Q4_1 / Q6_K / Q8_0 inference on Apple Silicon.
static NSString *const kPmcQwen3MetalSource = @R"(
#include <metal_stdlib>
using namespace metal;

struct Q8_0Block {
    half d;
    char qs[32];
};

// 1a. Token embedding lookup from Q8_0 table (rows = vocab_size, cols = d_model)
kernel void q3_embed_q8_0(
    device const uchar *weights [[buffer(0)]],
    device float *out_x         [[buffer(1)]],
    constant uint64_t &byte_off [[buffer(2)]],
    constant uint &token_id     [[buffer(3)]],
    constant uint &d_model      [[buffer(4)]],
    uint tid                    [[thread_position_in_grid]]
) {
    if (tid >= d_model) return;
    uint blocks_per_row = d_model >> 5;
    uint b = tid >> 5;
    uint lane = tid & 31u;
    uint64_t row_bytes = uint64_t(blocks_per_row) * 34ull;
    device const Q8_0Block *blk = (device const Q8_0Block *)(weights + byte_off + uint64_t(token_id) * row_bytes + uint64_t(b) * 34ull);
    out_x[tid] = float(blk->d) * float(blk->qs[lane]);
}

// 1b. Token embedding lookup from Q4_0 table (18 bytes / 32 elems, split-half nibbles)
kernel void q3_embed_q4_0(
    device const uchar *weights [[buffer(0)]],
    device float *out_x         [[buffer(1)]],
    constant uint64_t &byte_off [[buffer(2)]],
    constant uint &token_id     [[buffer(3)]],
    constant uint &d_model      [[buffer(4)]],
    uint tid                    [[thread_position_in_grid]]
) {
    if (tid >= d_model) return;
    uint blocks_per_row = d_model >> 5;
    uint b = tid >> 5;
    uint lane = tid & 31u;
    uint64_t row_bytes = uint64_t(blocks_per_row) * 18ull;
    device const uchar *blk = weights + byte_off + uint64_t(token_id) * row_bytes + uint64_t(b) * 18ull;
    float d = float(*(device const half *)blk);
    uchar qb = blk[2u + (lane & 15u)];
    int q = (lane < 16u) ? (int(qb & 0x0Fu) - 8) : (int(qb >> 4) - 8);
    out_x[tid] = d * float(q);
}

// 1c. Token embedding lookup from Q6_K table (210 bytes / 256 elems: ql[128], qh[64], scales[16], half d)
kernel void q3_embed_q6_k(
    device const uchar *weights [[buffer(0)]],
    device float *out_x         [[buffer(1)]],
    constant uint64_t &byte_off [[buffer(2)]],
    constant uint &token_id     [[buffer(3)]],
    constant uint &d_model      [[buffer(4)]],
    uint tid                    [[thread_position_in_grid]]
) {
    if (tid >= d_model) return;
    uint blocks_per_row = d_model >> 8;
    uint b = tid >> 8;
    uint rem = tid & 255u;
    uint half_idx = rem >> 7;
    uint in_half = rem & 127u;
    uint quad = in_half >> 5;
    uint l = in_half & 31u;
    uint is = l >> 4;
    uint64_t row_bytes = uint64_t(blocks_per_row) * 210ull;
    device const uchar *blk = weights + byte_off + uint64_t(token_id) * row_bytes + uint64_t(b) * 210ull;
    device const uchar *ql = blk;
    device const uchar *qh = blk + 128u;
    device const char *sc = (device const char *)(blk + 192u);
    float d = float(*(device const half *)(blk + 208u));
    uchar ql_byte = ql[half_idx * 64u + l + ((quad & 1u) != 0u ? 32u : 0u)];
    uint ql4 = (quad >= 2u) ? uint(ql_byte >> 4) : uint(ql_byte & 0x0Fu);
    uint qh2 = uint((qh[half_idx * 32u + l] >> (quad * 2u)) & 3u);
    int q = int(ql4 | (qh2 << 4)) - 32;
    float s = float(sc[half_idx * 8u + is + quad * 2u]);
    out_x[tid] = d * s * float(q);
}

// 2. RMSNorm (single threadgroup of 256 threads)
kernel void q3_rmsnorm(
    device const float *x       [[buffer(0)]],
    device const uchar *weights [[buffer(1)]],
    device float *y             [[buffer(2)]],
    constant uint64_t &w_off    [[buffer(3)]],
    constant uint &dim          [[buffer(4)]],
    constant float &eps         [[buffer(5)]],
    uint tid                    [[thread_index_in_threadgroup]],
    uint tg_size                [[threads_per_threadgroup]]
) {
    device const float *w = (device const float *)(weights + w_off);
    threadgroup float partial[256];
    float ss = 0.0f;
    for (uint i = tid; i < dim; i += tg_size) {
        float v = x[i];
        ss += v * v;
    }
    partial[tid] = ss;
    threadgroup_barrier(mem_flags::mem_threadgroup);
    for (uint s = tg_size >> 1; s > 0; s >>= 1) {
        if (tid < s) partial[tid] += partial[tid + s];
        threadgroup_barrier(mem_flags::mem_threadgroup);
    }
    float inv = rsqrt(partial[0] / float(dim) + eps);
    for (uint i = tid; i < dim; i += tg_size) {
        y[i] = x[i] * inv * w[i];
    }
}

// 3. High-throughput Q8_0 GEMV: y[r] = dot(W[r], x), or y[r] += dot(W[r], x) when add_res != 0
// Dispatch: 1 simdgroup (32 threads) per output row, 4 simdgroups (128 threads) per threadgroup.
kernel void q3_matvec_q8_0(
    device const uchar *weights [[buffer(0)]],
    device const float *x       [[buffer(1)]],
    device float *y             [[buffer(2)]],
    constant uint64_t &w_off    [[buffer(3)]],
    constant uint &in_dim       [[buffer(4)]],
    constant uint &out_dim      [[buffer(5)]],
    constant uint &add_res      [[buffer(6)]],
    uint tgid                   [[threadgroup_position_in_grid]],
    uint sgitg                  [[simdgroup_index_in_threadgroup]],
    uint lane                   [[thread_index_in_simdgroup]]
) {
    uint row = tgid * 4u + sgitg;
    if (row >= out_dim) return;
    uint blocks_per_row = in_dim >> 5;
    uint64_t row_bytes = uint64_t(blocks_per_row) * 34ull;
    device const uchar *row_ptr = weights + w_off + uint64_t(row) * row_bytes;

    float sum = 0.0f;
    for (uint b = 0; b < blocks_per_row; ++b) {
        device const Q8_0Block *blk = (device const Q8_0Block *)(row_ptr + uint64_t(b) * 34ull);
        float d = float(blk->d);
        float xv = x[(b << 5) + lane];
        sum += d * (float(blk->qs[lane]) * xv);
    }
    sum = simd_sum(sum);
    if (lane == 0) {
        y[row] = (add_res != 0u) ? (y[row] + sum) : sum;
    }
}

// 3b. High-throughput Q4_0 GEMV (18 bytes / 32 elems, GGML split-half nibble layout)
kernel void q3_matvec_q4_0(
    device const uchar *weights [[buffer(0)]],
    device const float *x       [[buffer(1)]],
    device float *y             [[buffer(2)]],
    constant uint64_t &w_off    [[buffer(3)]],
    constant uint &in_dim       [[buffer(4)]],
    constant uint &out_dim      [[buffer(5)]],
    constant uint &add_res      [[buffer(6)]],
    uint tgid                   [[threadgroup_position_in_grid]],
    uint sgitg                  [[simdgroup_index_in_threadgroup]],
    uint lane                   [[thread_index_in_simdgroup]]
) {
    uint row = tgid * 4u + sgitg;
    if (row >= out_dim) return;
    uint blocks_per_row = in_dim >> 5;
    uint64_t row_bytes = uint64_t(blocks_per_row) * 18ull;
    device const uchar *row_ptr = weights + w_off + uint64_t(row) * row_bytes;
    uint half_lane = lane & 15u;
    bool hi = (lane >= 16u);

    float sum = 0.0f;
    for (uint b = 0; b < blocks_per_row; ++b) {
        device const uchar *blk = row_ptr + uint64_t(b) * 18ull;
        float d = float(*(device const half *)blk);
        uchar qb = blk[2u + half_lane];
        int q = hi ? (int(qb >> 4) - 8) : (int(qb & 0x0Fu) - 8);
        sum += d * (float(q) * x[(b << 5) + lane]);
    }
    sum = simd_sum(sum);
    if (lane == 0) {
        y[row] = (add_res != 0u) ? (y[row] + sum) : sum;
    }
}

// 3c. High-throughput Q4_1 GEMV (20 bytes / 32 elems: half d, half m, uchar qs[16])
kernel void q3_matvec_q4_1(
    device const uchar *weights [[buffer(0)]],
    device const float *x       [[buffer(1)]],
    device float *y             [[buffer(2)]],
    constant uint64_t &w_off    [[buffer(3)]],
    constant uint &in_dim       [[buffer(4)]],
    constant uint &out_dim      [[buffer(5)]],
    constant uint &add_res      [[buffer(6)]],
    uint tgid                   [[threadgroup_position_in_grid]],
    uint sgitg                  [[simdgroup_index_in_threadgroup]],
    uint lane                   [[thread_index_in_simdgroup]]
) {
    uint row = tgid * 4u + sgitg;
    if (row >= out_dim) return;
    uint blocks_per_row = in_dim >> 5;
    uint64_t row_bytes = uint64_t(blocks_per_row) * 20ull;
    device const uchar *row_ptr = weights + w_off + uint64_t(row) * row_bytes;
    uint half_lane = lane & 15u;
    bool hi = (lane >= 16u);

    float sum = 0.0f;
    for (uint b = 0; b < blocks_per_row; ++b) {
        device const uchar *blk = row_ptr + uint64_t(b) * 20ull;
        float d = float(*(device const half *)blk);
        float m = float(*(device const half *)(blk + 2u));
        uchar qb = blk[4u + half_lane];
        uint q = hi ? uint(qb >> 4) : uint(qb & 0x0Fu);
        sum += (d * float(q) + m) * x[(b << 5) + lane];
    }
    sum = simd_sum(sum);
    if (lane == 0) {
        y[row] = (add_res != 0u) ? (y[row] + sum) : sum;
    }
}

// 3d. High-throughput Q6_K GEMV (210 bytes / 256 elems, exact GGML block_q6_K layout)
kernel void q3_matvec_q6_k(
    device const uchar *weights [[buffer(0)]],
    device const float *x       [[buffer(1)]],
    device float *y             [[buffer(2)]],
    constant uint64_t &w_off    [[buffer(3)]],
    constant uint &in_dim       [[buffer(4)]],
    constant uint &out_dim      [[buffer(5)]],
    constant uint &add_res      [[buffer(6)]],
    uint tgid                   [[threadgroup_position_in_grid]],
    uint sgitg                  [[simdgroup_index_in_threadgroup]],
    uint lane                   [[thread_index_in_simdgroup]]
) {
    uint row = tgid * 4u + sgitg;
    if (row >= out_dim) return;
    uint blocks_per_row = in_dim >> 8;
    uint64_t row_bytes = uint64_t(blocks_per_row) * 210ull;
    device const uchar *row_ptr = weights + w_off + uint64_t(row) * row_bytes;
    uint is = lane >> 4;

    float sum = 0.0f;
    for (uint b = 0; b < blocks_per_row; ++b) {
        device const uchar *blk = row_ptr + uint64_t(b) * 210ull;
        device const uchar *ql = blk;
        device const uchar *qh = blk + 128u;
        device const char *sc = (device const char *)(blk + 192u);
        float d = float(*(device const half *)(blk + 208u));
        uint x_base = b << 8;

        for (uint half_idx = 0u; half_idx < 2u; ++half_idx) {
            uint n = half_idx << 7;
            device const uchar *ql_p = ql + half_idx * 64u;
            device const uchar *qh_p = qh + half_idx * 32u;
            device const char  *sc_p = sc + half_idx * 8u;
            uchar ql0 = ql_p[lane];
            uchar ql1 = ql_p[lane + 32u];
            uchar qh0 = qh_p[lane];

            int q1 = int((uint(ql0 & 0x0Fu)) | (uint((qh0 >> 0u) & 3u) << 4u)) - 32;
            int q2 = int((uint(ql1 & 0x0Fu)) | (uint((qh0 >> 2u) & 3u) << 4u)) - 32;
            int q3 = int((uint(ql0 >> 4u))   | (uint((qh0 >> 4u) & 3u) << 4u)) - 32;
            int q4 = int((uint(ql1 >> 4u))   | (uint((qh0 >> 6u) & 3u) << 4u)) - 32;

            float p = float(sc_p[is + 0u]) * float(q1) * x[x_base + n + lane + 0u]
                    + float(sc_p[is + 2u]) * float(q2) * x[x_base + n + lane + 32u]
                    + float(sc_p[is + 4u]) * float(q3) * x[x_base + n + lane + 64u]
                    + float(sc_p[is + 6u]) * float(q4) * x[x_base + n + lane + 96u];
            sum += d * p;
        }
    }
    sum = simd_sum(sum);
    if (lane == 0) {
        y[row] = (add_res != 0u) ? (y[row] + sum) : sum;
    }
}

// 4. Fused Qwen3 per-head Q/K RMSNorm + NeoX split-half RoPE + FP16 KV Cache Store
// Dispatch: (n_heads + n_kv_heads) threadgroups, 128 threads each (head_dim == 128)
kernel void q3_qk_norm_rope_store(
    device float *q_buf         [[buffer(0)]],
    device float *k_buf         [[buffer(1)]],
    device const float *v_buf   [[buffer(2)]],
    device const uchar *weights [[buffer(3)]],
    device half *kv_k           [[buffer(4)]],
    device half *kv_v           [[buffer(5)]],
    constant uint64_t &qn_off   [[buffer(6)]],
    constant uint64_t &kn_off   [[buffer(7)]],
    constant uint &n_heads      [[buffer(8)]],
    constant uint &n_kv_heads   [[buffer(9)]],
    constant uint &head_dim     [[buffer(10)]],
    constant uint &pos          [[buffer(11)]],
    constant uint &layer_idx    [[buffer(12)]],
    constant uint &max_ctx      [[buffer(13)]],
    constant float &eps         [[buffer(14)]],
    constant float &rope_theta  [[buffer(15)]],
    uint tgid                   [[threadgroup_position_in_grid]],
    uint tid                    [[thread_index_in_threadgroup]]
) {
    bool is_q = (tgid < n_heads);
    uint h = is_q ? tgid : (tgid - n_heads);
    if (!is_q && h >= n_kv_heads) return;
    if (tid >= head_dim) return;

    device float *vec = is_q ? (q_buf + h * head_dim) : (k_buf + h * head_dim);
    device const float *nw = (device const float *)(weights + (is_q ? qn_off : kn_off));

    threadgroup float buf[128];
    threadgroup float sq[128];
    float v = vec[tid];
    buf[tid] = v;
    sq[tid] = v * v;
    threadgroup_barrier(mem_flags::mem_threadgroup);

    for (uint s = 64u; s > 0u; s >>= 1u) {
        if (tid < s) sq[tid] += sq[tid + s];
        threadgroup_barrier(mem_flags::mem_threadgroup);
    }
    float inv = rsqrt(sq[0] / float(head_dim) + eps);
    buf[tid] = buf[tid] * inv * nw[tid];
    threadgroup_barrier(mem_flags::mem_threadgroup);

    // NeoX split-half RoPE: pair (i, i + half_d)
    uint half_d = head_dim >> 1;
    uint pair_i = (tid < half_d) ? tid : (tid - half_d);
    float freq = pow(rope_theta, -float(2u * pair_i) / float(head_dim));
    float angle = float(pos) * freq;
    float c = cos(angle);
    float s = sin(angle);
    float x0 = buf[pair_i];
    float x1 = buf[pair_i + half_d];
    float rotated = (tid < half_d) ? (x0 * c - x1 * s) : (x1 * c + x0 * s);
    vec[tid] = rotated;

    if (!is_q) {
        uint kv_dim = n_kv_heads * head_dim;
        uint64_t kv_base = (uint64_t(layer_idx) * uint64_t(max_ctx) + uint64_t(pos)) * uint64_t(kv_dim) + uint64_t(h * head_dim);
        kv_k[kv_base + tid] = half(rotated);
        kv_v[kv_base + tid] = half(v_buf[h * head_dim + tid]);
    }
}

// 5. GQA Flash-style Single-Query Causal Attention over FP16 KV Cache (online softmax)
// Dispatch: n_heads threadgroups, 128 threads each (head_dim == 128)
kernel void q3_gqa_attention(
    device const float *q_buf   [[buffer(0)]],
    device const half *kv_k     [[buffer(1)]],
    device const half *kv_v     [[buffer(2)]],
    device float *attn_out      [[buffer(3)]],
    constant uint &n_heads      [[buffer(4)]],
    constant uint &n_kv_heads   [[buffer(5)]],
    constant uint &head_dim     [[buffer(6)]],
    constant uint &seq_len      [[buffer(7)]],
    constant uint &layer_idx    [[buffer(8)]],
    constant uint &max_ctx      [[buffer(9)]],
    uint h                      [[threadgroup_position_in_grid]],
    uint tid                    [[thread_index_in_threadgroup]]
) {
    if (h >= n_heads || tid >= head_dim) return;
    uint kv_mul = n_heads / n_kv_heads;
    uint kvh = h / kv_mul;
    uint kv_dim = n_kv_heads * head_dim;
    float scale = rsqrt(float(head_dim));
    float q_val = q_buf[h * head_dim + tid] * scale;

    uint64_t layer_base = uint64_t(layer_idx) * uint64_t(max_ctx) * uint64_t(kv_dim) + uint64_t(kvh * head_dim);

    threadgroup float reduce_buf[128];
    float m_max = -1e30f;
    float l_sum = 0.0f;
    float acc = 0.0f;

    for (uint t = 0u; t < seq_len; ++t) {
        uint64_t off = layer_base + uint64_t(t) * uint64_t(kv_dim) + uint64_t(tid);
        float k_val = float(kv_k[off]);
        reduce_buf[tid] = q_val * k_val;
        threadgroup_barrier(mem_flags::mem_threadgroup);
        for (uint s = 64u; s > 0u; s >>= 1u) {
            if (tid < s) reduce_buf[tid] += reduce_buf[tid + s];
            threadgroup_barrier(mem_flags::mem_threadgroup);
        }
        float score = reduce_buf[0];
        float new_max = max(m_max, score);
        float corr = exp(m_max - new_max);
        float w = exp(score - new_max);
        l_sum = l_sum * corr + w;
        acc = acc * corr + w * float(kv_v[off]);
        m_max = new_max;
    }
    attn_out[h * head_dim + tid] = (l_sum > 0.0f) ? (acc / l_sum) : 0.0f;
}

// 6. Elementwise SwiGLU: gate[i] = silu(gate[i]) * up[i]
kernel void q3_swiglu(
    device float *gate      [[buffer(0)]],
    device const float *up  [[buffer(1)]],
    constant uint &dim      [[buffer(2)]],
    uint tid                [[thread_position_in_grid]]
) {
    if (tid >= dim) return;
    float g = gate[tid];
    float silu = g / (1.0f + exp(-g));
    gate[tid] = silu * up[tid];
}
)";

struct pmc_q3_metal_state {
    id<MTLDevice>               device;
    id<MTLCommandQueue>         queue;
    id<MTLComputePipelineState> pso_embed_q8_0;
    id<MTLComputePipelineState> pso_embed_q4_0;
    id<MTLComputePipelineState> pso_embed_q6_k;
    id<MTLComputePipelineState> pso_rmsnorm;
    id<MTLComputePipelineState> pso_matvec_q8_0;
    id<MTLComputePipelineState> pso_matvec_q4_0;
    id<MTLComputePipelineState> pso_matvec_q4_1;
    id<MTLComputePipelineState> pso_matvec_q6_k;
    id<MTLComputePipelineState> pso_qk_rope;
    id<MTLComputePipelineState> pso_attn;
    id<MTLComputePipelineState> pso_swiglu;

    id<MTLBuffer> buf_weights;
    id<MTLBuffer> buf_x;
    id<MTLBuffer> buf_xb;
    id<MTLBuffer> buf_q;
    id<MTLBuffer> buf_k;
    id<MTLBuffer> buf_v;
    id<MTLBuffer> buf_attn;
    id<MTLBuffer> buf_gate;
    id<MTLBuffer> buf_up;
    id<MTLBuffer> buf_kv_k;
    id<MTLBuffer> buf_kv_v;
    id<MTLBuffer> buf_logits;

    uint64_t tensor_data_offset;
    pmc_q3_metal_cfg_t cfg;
    atomic_bool gate_open;
    atomic_int in_flight;
};

static id<MTLComputePipelineState> make_pso(id<MTLDevice> dev, id<MTLLibrary> lib, NSString *name, char *err_buf, size_t err_cap) {
    id<MTLFunction> fn = [lib newFunctionWithName:name];
    if (!fn) {
        if (err_buf && err_cap > 0) snprintf(err_buf, err_cap, "Missing Metal kernel %s", name.UTF8String);
        return nil;
    }
    NSError *err = nil;
    id<MTLComputePipelineState> pso = [dev newComputePipelineStateWithFunction:fn error:&err];
    if (!pso && err_buf && err_cap > 0) {
        snprintf(err_buf, err_cap, "Metal PSO %s: %s", name.UTF8String, err.localizedDescription.UTF8String);
    }
    return pso;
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
    @autoreleasepool {
        id<MTLDevice> dev = MTLCreateSystemDefaultDevice();
        if (!dev) {
            if (err_buf && err_cap > 0) snprintf(err_buf, err_cap, "No Metal GPU device available");
            return NULL;
        }
        if (device_name_out && device_name_cap > 0) {
            snprintf(device_name_out, device_name_cap, "%s", dev.name.UTF8String ?: "Apple Metal GPU");
        }
        id<MTLCommandQueue> queue = [dev newCommandQueue];
        if (!queue) {
            if (err_buf && err_cap > 0) snprintf(err_buf, err_cap, "Failed to create Metal command queue");
            return NULL;
        }
        MTLCompileOptions *opts = [[MTLCompileOptions alloc] init];
        NSError *libErr = nil;
        id<MTLLibrary> lib = [dev newLibraryWithSource:kPmcQwen3MetalSource options:opts error:&libErr];
        if (!lib) {
            if (err_buf && err_cap > 0) {
                snprintf(err_buf, err_cap, "Metal shader compile failed: %s", libErr.localizedDescription.UTF8String);
            }
            return NULL;
        }

        // Zero-copy wrap of read-only mmap'd GGUF weights (page-aligned length for Apple Silicon Metal).
        size_t page_sz = (size_t)sysconf(_SC_PAGESIZE);
        if (page_sz == 0) page_sz = 16384;
        size_t aligned_len = (mmap_len + page_sz - 1) & ~(page_sz - 1);
        id<MTLBuffer> buf_w = [dev newBufferWithBytesNoCopy:(void *)mmap_base
                                                     length:aligned_len
                                                    options:MTLResourceStorageModeShared
                                                deallocator:nil];
        if (!buf_w) {
            // Fallback to file-sized copy if device declines no-copy (rare on Simulator/virtual GPUs).
            buf_w = [dev newBufferWithBytes:mmap_base length:mmap_len options:MTLResourceStorageModeShared];
        }
        if (!buf_w) {
            if (err_buf && err_cap > 0) snprintf(err_buf, err_cap, "Metal failed to map weight buffer (%zu bytes)", mmap_len);
            return NULL;
        }

        pmc_q3_metal_state_t *st = (pmc_q3_metal_state_t *)calloc(1, sizeof(pmc_q3_metal_state_t));
        if (!st) return NULL;
        st->device = dev;
        st->queue = queue;
        st->tensor_data_offset = tensor_data_offset;
        st->cfg = *cfg;
        atomic_init(&st->gate_open, true);
        atomic_init(&st->in_flight, 0);

        st->pso_embed_q8_0  = make_pso(dev, lib, @"q3_embed_q8_0", err_buf, err_cap);
        st->pso_embed_q4_0  = make_pso(dev, lib, @"q3_embed_q4_0", err_buf, err_cap);
        st->pso_embed_q6_k  = make_pso(dev, lib, @"q3_embed_q6_k", err_buf, err_cap);
        st->pso_rmsnorm     = make_pso(dev, lib, @"q3_rmsnorm", err_buf, err_cap);
        st->pso_matvec_q8_0 = make_pso(dev, lib, @"q3_matvec_q8_0", err_buf, err_cap);
        st->pso_matvec_q4_0 = make_pso(dev, lib, @"q3_matvec_q4_0", err_buf, err_cap);
        st->pso_matvec_q4_1 = make_pso(dev, lib, @"q3_matvec_q4_1", err_buf, err_cap);
        st->pso_matvec_q6_k = make_pso(dev, lib, @"q3_matvec_q6_k", err_buf, err_cap);
        st->pso_qk_rope     = make_pso(dev, lib, @"q3_qk_norm_rope_store", err_buf, err_cap);
        st->pso_attn        = make_pso(dev, lib, @"q3_gqa_attention", err_buf, err_cap);
        st->pso_swiglu      = make_pso(dev, lib, @"q3_swiglu", err_buf, err_cap);
        if (!st->pso_embed_q8_0 || !st->pso_embed_q4_0 || !st->pso_embed_q6_k ||
            !st->pso_rmsnorm || !st->pso_matvec_q8_0 || !st->pso_matvec_q4_0 ||
            !st->pso_matvec_q4_1 || !st->pso_matvec_q6_k || !st->pso_qk_rope ||
            !st->pso_attn || !st->pso_swiglu) {
            pmc_q3_metal_free(st);
            return NULL;
        }

        uint32_t q_dim  = (uint32_t)(cfg->n_heads * cfg->head_dim);
        uint32_t kv_dim = (uint32_t)(cfg->n_kv_heads * cfg->head_dim);
        size_t kv_bytes = (size_t)cfg->n_layers * (size_t)cfg->max_ctx * (size_t)kv_dim * sizeof(uint16_t);

        st->buf_weights = buf_w;
        st->buf_x      = [dev newBufferWithLength:(size_t)cfg->d_model * sizeof(float) options:MTLResourceStorageModeShared];
        st->buf_xb     = [dev newBufferWithLength:(size_t)cfg->d_model * sizeof(float) options:MTLResourceStorageModeShared];
        st->buf_q      = [dev newBufferWithLength:(size_t)q_dim * sizeof(float) options:MTLResourceStorageModeShared];
        st->buf_k      = [dev newBufferWithLength:(size_t)kv_dim * sizeof(float) options:MTLResourceStorageModeShared];
        st->buf_v      = [dev newBufferWithLength:(size_t)kv_dim * sizeof(float) options:MTLResourceStorageModeShared];
        st->buf_attn   = [dev newBufferWithLength:(size_t)q_dim * sizeof(float) options:MTLResourceStorageModeShared];
        st->buf_gate   = [dev newBufferWithLength:(size_t)cfg->d_ff * sizeof(float) options:MTLResourceStorageModeShared];
        st->buf_up     = [dev newBufferWithLength:(size_t)cfg->d_ff * sizeof(float) options:MTLResourceStorageModeShared];
        st->buf_kv_k   = [dev newBufferWithLength:kv_bytes options:MTLResourceStorageModePrivate];
        st->buf_kv_v   = [dev newBufferWithLength:kv_bytes options:MTLResourceStorageModePrivate];
        st->buf_logits = [dev newBufferWithLength:(size_t)cfg->vocab_size * sizeof(float) options:MTLResourceStorageModeShared];

        if (!st->buf_x || !st->buf_xb || !st->buf_q || !st->buf_k || !st->buf_v ||
            !st->buf_attn || !st->buf_gate || !st->buf_up || !st->buf_kv_k || !st->buf_kv_v || !st->buf_logits) {
            if (err_buf && err_cap > 0) snprintf(err_buf, err_cap, "Failed to allocate Metal KV/scratch buffers");
            pmc_q3_metal_free(st);
            return NULL;
        }
        return st;
    }
}

void pmc_q3_metal_free(pmc_q3_metal_state_t *st) {
    if (!st) return;
    pmc_q3_metal_suspend(st);
    @autoreleasepool {
        st->buf_weights = nil;
        st->buf_x = nil;
        st->buf_xb = nil;
        st->buf_q = nil;
        st->buf_k = nil;
        st->buf_v = nil;
        st->buf_attn = nil;
        st->buf_gate = nil;
        st->buf_up = nil;
        st->buf_kv_k = nil;
        st->buf_kv_v = nil;
        st->buf_logits = nil;
        st->pso_embed_q8_0 = nil;
        st->pso_embed_q4_0 = nil;
        st->pso_embed_q6_k = nil;
        st->pso_rmsnorm = nil;
        st->pso_matvec_q8_0 = nil;
        st->pso_matvec_q4_0 = nil;
        st->pso_matvec_q4_1 = nil;
        st->pso_matvec_q6_k = nil;
        st->pso_qk_rope = nil;
        st->pso_attn = nil;
        st->pso_swiglu = nil;
        st->queue = nil;
        st->device = nil;
    }
    free(st);
}

void pmc_q3_metal_reset_kv(pmc_q3_metal_state_t *st) {
    // Causal attention only reads indices [0 .. pos], so resetting pos=0 logically resets KV cache.
    (void)st;
}

void pmc_q3_metal_suspend(pmc_q3_metal_state_t *st) {
    if (!st) return;
    atomic_store(&st->gate_open, false);
    int spins = 0;
    while (atomic_load(&st->in_flight) > 0 && spins < 200) {
        usleep(500);
        spins++;
    }
}

void pmc_q3_metal_resume(pmc_q3_metal_state_t *st) {
    if (!st) return;
    atomic_store(&st->gate_open, true);
}

static void encode_matvec(
    id<MTLComputeCommandEncoder> enc,
    id<MTLComputePipelineState> pso,
    id<MTLBuffer> weights,
    id<MTLBuffer> x,
    id<MTLBuffer> y,
    uint64_t w_off,
    uint32_t in_dim,
    uint32_t out_dim,
    uint32_t add_res
) {
    [enc setComputePipelineState:pso];
    [enc setBuffer:weights offset:0 atIndex:0];
    [enc setBuffer:x offset:0 atIndex:1];
    [enc setBuffer:y offset:0 atIndex:2];
    [enc setBytes:&w_off length:sizeof(w_off) atIndex:3];
    [enc setBytes:&in_dim length:sizeof(in_dim) atIndex:4];
    [enc setBytes:&out_dim length:sizeof(out_dim) atIndex:5];
    [enc setBytes:&add_res length:sizeof(add_res) atIndex:6];
    uint32_t n_tg = (out_dim + 3u) / 4u;
    [enc dispatchThreadgroups:MTLSizeMake(n_tg, 1, 1) threadsPerThreadgroup:MTLSizeMake(128, 1, 1)];
}

static void encode_rmsnorm(
    id<MTLComputeCommandEncoder> enc,
    id<MTLComputePipelineState> pso,
    id<MTLBuffer> x,
    id<MTLBuffer> weights,
    id<MTLBuffer> y,
    uint64_t w_off,
    uint32_t dim,
    float eps
) {
    [enc setComputePipelineState:pso];
    [enc setBuffer:x offset:0 atIndex:0];
    [enc setBuffer:weights offset:0 atIndex:1];
    [enc setBuffer:y offset:0 atIndex:2];
    [enc setBytes:&w_off length:sizeof(w_off) atIndex:3];
    [enc setBytes:&dim length:sizeof(dim) atIndex:4];
    [enc setBytes:&eps length:sizeof(eps) atIndex:5];
    [enc dispatchThreadgroups:MTLSizeMake(1, 1, 1) threadsPerThreadgroup:MTLSizeMake(256, 1, 1)];
}

static id<MTLComputePipelineState> pso_for_matvec_type(const pmc_q3_metal_state_t *st, uint32_t ggml_type) {
    switch (ggml_type) {
        case PMC_GGML_TYPE_Q4_0: return st->pso_matvec_q4_0;
        case PMC_GGML_TYPE_Q4_1: return st->pso_matvec_q4_1;
        case PMC_GGML_TYPE_Q6_K: return st->pso_matvec_q6_k;
        case PMC_GGML_TYPE_Q8_0:
        default:                 return st->pso_matvec_q8_0;
    }
}

static id<MTLComputePipelineState> pso_for_embed_type(const pmc_q3_metal_state_t *st, uint32_t ggml_type) {
    switch (ggml_type) {
        case PMC_GGML_TYPE_Q4_0: return st->pso_embed_q4_0;
        case PMC_GGML_TYPE_Q6_K: return st->pso_embed_q6_k;
        case PMC_GGML_TYPE_Q8_0:
        default:                 return st->pso_embed_q8_0;
    }
}

static void encode_token_step(
    pmc_q3_metal_state_t *st,
    id<MTLComputeCommandEncoder> enc,
    int32_t token_id,
    int32_t pos,
    bool compute_logits
) {
    const pmc_q3_metal_cfg_t *c = &st->cfg;
    const uint64_t base = st->tensor_data_offset;
    uint32_t d_model = (uint32_t)c->d_model;
    uint32_t d_ff = (uint32_t)c->d_ff;
    uint32_t n_heads = (uint32_t)c->n_heads;
    uint32_t n_kv_heads = (uint32_t)c->n_kv_heads;
    uint32_t head_dim = (uint32_t)c->head_dim;
    uint32_t q_dim = n_heads * head_dim;
    uint32_t kv_dim = n_kv_heads * head_dim;
    uint32_t max_ctx = (uint32_t)c->max_ctx;
    uint32_t u_tok = (uint32_t)token_id;
    uint32_t u_pos = (uint32_t)pos;
    uint32_t seq_len = u_pos + 1u;
    float eps = c->rms_eps;
    float rope_theta = c->rope_theta;

    // 1. Token embedding
    uint64_t emb_off = base + c->tok_embd_off;
    [enc setComputePipelineState:pso_for_embed_type(st, c->tok_embd_type)];
    [enc setBuffer:st->buf_weights offset:0 atIndex:0];
    [enc setBuffer:st->buf_x offset:0 atIndex:1];
    [enc setBytes:&emb_off length:sizeof(emb_off) atIndex:2];
    [enc setBytes:&u_tok length:sizeof(u_tok) atIndex:3];
    [enc setBytes:&d_model length:sizeof(d_model) atIndex:4];
    [enc dispatchThreads:MTLSizeMake(d_model, 1, 1) threadsPerThreadgroup:MTLSizeMake(256, 1, 1)];

    // 2. Transformer layers
    for (int32_t l = 0; l < c->n_layers; l++) {
        const pmc_q3_layer_offs_t *lo = &c->layers[l];
        uint32_t u_layer = (uint32_t)l;

        // Pre-attention RMSNorm
        encode_rmsnorm(enc, st->pso_rmsnorm, st->buf_x, st->buf_weights, st->buf_xb, base + lo->attn_norm_off, d_model, eps);

        // Q, K, V projections
        encode_matvec(enc, pso_for_matvec_type(st, lo->attn_q_type), st->buf_weights, st->buf_xb, st->buf_q, base + lo->attn_q_off, d_model, q_dim, 0);
        encode_matvec(enc, pso_for_matvec_type(st, lo->attn_k_type), st->buf_weights, st->buf_xb, st->buf_k, base + lo->attn_k_off, d_model, kv_dim, 0);
        encode_matvec(enc, pso_for_matvec_type(st, lo->attn_v_type), st->buf_weights, st->buf_xb, st->buf_v, base + lo->attn_v_off, d_model, kv_dim, 0);

        // Fused Q/K per-head RMSNorm + NeoX RoPE + FP16 KV Cache Store
        uint64_t qn_off = base + lo->attn_q_norm_off;
        uint64_t kn_off = base + lo->attn_k_norm_off;
        [enc setComputePipelineState:st->pso_qk_rope];
        [enc setBuffer:st->buf_q offset:0 atIndex:0];
        [enc setBuffer:st->buf_k offset:0 atIndex:1];
        [enc setBuffer:st->buf_v offset:0 atIndex:2];
        [enc setBuffer:st->buf_weights offset:0 atIndex:3];
        [enc setBuffer:st->buf_kv_k offset:0 atIndex:4];
        [enc setBuffer:st->buf_kv_v offset:0 atIndex:5];
        [enc setBytes:&qn_off length:sizeof(qn_off) atIndex:6];
        [enc setBytes:&kn_off length:sizeof(kn_off) atIndex:7];
        [enc setBytes:&n_heads length:sizeof(n_heads) atIndex:8];
        [enc setBytes:&n_kv_heads length:sizeof(n_kv_heads) atIndex:9];
        [enc setBytes:&head_dim length:sizeof(head_dim) atIndex:10];
        [enc setBytes:&u_pos length:sizeof(u_pos) atIndex:11];
        [enc setBytes:&u_layer length:sizeof(u_layer) atIndex:12];
        [enc setBytes:&max_ctx length:sizeof(max_ctx) atIndex:13];
        [enc setBytes:&eps length:sizeof(eps) atIndex:14];
        [enc setBytes:&rope_theta length:sizeof(rope_theta) atIndex:15];
        [enc dispatchThreadgroups:MTLSizeMake(n_heads + n_kv_heads, 1, 1) threadsPerThreadgroup:MTLSizeMake(head_dim, 1, 1)];

        // GQA Causal Attention
        [enc setComputePipelineState:st->pso_attn];
        [enc setBuffer:st->buf_q offset:0 atIndex:0];
        [enc setBuffer:st->buf_kv_k offset:0 atIndex:1];
        [enc setBuffer:st->buf_kv_v offset:0 atIndex:2];
        [enc setBuffer:st->buf_attn offset:0 atIndex:3];
        [enc setBytes:&n_heads length:sizeof(n_heads) atIndex:4];
        [enc setBytes:&n_kv_heads length:sizeof(n_kv_heads) atIndex:5];
        [enc setBytes:&head_dim length:sizeof(head_dim) atIndex:6];
        [enc setBytes:&seq_len length:sizeof(seq_len) atIndex:7];
        [enc setBytes:&u_layer length:sizeof(u_layer) atIndex:8];
        [enc setBytes:&max_ctx length:sizeof(max_ctx) atIndex:9];
        [enc dispatchThreadgroups:MTLSizeMake(n_heads, 1, 1) threadsPerThreadgroup:MTLSizeMake(head_dim, 1, 1)];

        // Output projection + residual add into buf_x
        encode_matvec(enc, pso_for_matvec_type(st, lo->attn_out_type), st->buf_weights, st->buf_attn, st->buf_x, base + lo->attn_out_off, q_dim, d_model, 1);

        // Pre-FFN RMSNorm
        encode_rmsnorm(enc, st->pso_rmsnorm, st->buf_x, st->buf_weights, st->buf_xb, base + lo->ffn_norm_off, d_model, eps);

        // SwiGLU FFN: gate, up, silu(gate)*up, down + residual add
        encode_matvec(enc, pso_for_matvec_type(st, lo->ffn_gate_type), st->buf_weights, st->buf_xb, st->buf_gate, base + lo->ffn_gate_off, d_model, d_ff, 0);
        encode_matvec(enc, pso_for_matvec_type(st, lo->ffn_up_type), st->buf_weights, st->buf_xb, st->buf_up, base + lo->ffn_up_off, d_model, d_ff, 0);
        [enc setComputePipelineState:st->pso_swiglu];
        [enc setBuffer:st->buf_gate offset:0 atIndex:0];
        [enc setBuffer:st->buf_up offset:0 atIndex:1];
        [enc setBytes:&d_ff length:sizeof(d_ff) atIndex:2];
        [enc dispatchThreads:MTLSizeMake(d_ff, 1, 1) threadsPerThreadgroup:MTLSizeMake(256, 1, 1)];
        encode_matvec(enc, pso_for_matvec_type(st, lo->ffn_down_type), st->buf_weights, st->buf_gate, st->buf_x, base + lo->ffn_down_off, d_ff, d_model, 1);
    }

    // 3. Final RMSNorm + LM Head logits (only when requested)
    if (compute_logits) {
        encode_rmsnorm(enc, st->pso_rmsnorm, st->buf_x, st->buf_weights, st->buf_xb, base + c->out_norm_off, d_model, eps);
        encode_matvec(enc, pso_for_matvec_type(st, c->lm_head_type), st->buf_weights, st->buf_xb, st->buf_logits, base + c->lm_head_off, d_model, (uint32_t)c->vocab_size, 0);
    }
}

const float *pmc_q3_metal_forward_token(
    pmc_q3_metal_state_t *st,
    int32_t token_id,
    int32_t pos,
    bool compute_logits
) {
    if (!st || !atomic_load(&st->gate_open)) return NULL;
    if (pos < 0 || pos >= st->cfg.max_ctx) return NULL;
    atomic_fetch_add(&st->in_flight, 1);
    if (!atomic_load(&st->gate_open)) {
        atomic_fetch_sub(&st->in_flight, 1);
        return NULL;
    }
    @autoreleasepool {
        id<MTLCommandBuffer> cb = [st->queue commandBuffer];
        id<MTLComputeCommandEncoder> enc = [cb computeCommandEncoder];
        encode_token_step(st, enc, token_id, pos, compute_logits);
        [enc endEncoding];
        [cb commit];
        [cb waitUntilCompleted];
    }
    atomic_fetch_sub(&st->in_flight, 1);
    return compute_logits ? (const float *)st->buf_logits.contents : NULL;
}

const float *pmc_q3_metal_prefill_chunk(
    pmc_q3_metal_state_t *st,
    const int32_t *token_ids,
    int32_t n_tokens,
    int32_t start_pos,
    bool compute_last_logits
) {
    if (!st || !token_ids || n_tokens <= 0 || !atomic_load(&st->gate_open)) return NULL;
    if (start_pos < 0 || start_pos + n_tokens > st->cfg.max_ctx) return NULL;
    atomic_fetch_add(&st->in_flight, 1);
    if (!atomic_load(&st->gate_open)) {
        atomic_fetch_sub(&st->in_flight, 1);
        return NULL;
    }
    @autoreleasepool {
        id<MTLCommandBuffer> cb = [st->queue commandBuffer];
        id<MTLComputeCommandEncoder> enc = [cb computeCommandEncoder];
        for (int32_t i = 0; i < n_tokens; i++) {
            bool last = (i + 1 == n_tokens) && compute_last_logits;
            encode_token_step(st, enc, token_ids[i], start_pos + i, last);
        }
        [enc endEncoding];
        [cb commit];
        [cb waitUntilCompleted];
    }
    atomic_fetch_sub(&st->in_flight, 1);
    return compute_last_logits ? (const float *)st->buf_logits.contents : NULL;
}
