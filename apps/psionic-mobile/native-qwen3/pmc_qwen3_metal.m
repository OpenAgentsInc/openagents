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

// 1d-1f. Batched token embedding lookups (M <= 8 tokens in one dispatch)
kernel void q3_embed_batch_q8_0(
    device const uchar *weights [[buffer(0)]],
    device float *out_x         [[buffer(1)]],
    device const uint *tok_ids  [[buffer(2)]],
    constant uint64_t &byte_off [[buffer(3)]],
    constant uint &d_model      [[buffer(4)]],
    constant uint &batch_m      [[buffer(5)]],
    uint2 gid                   [[thread_position_in_grid]]
) {
    uint tid = gid.x, m = gid.y;
    if (tid >= d_model || m >= batch_m) return;
    uint token_id = tok_ids[m];
    uint blocks_per_row = d_model >> 5;
    uint b = tid >> 5;
    uint lane = tid & 31u;
    uint64_t row_bytes = uint64_t(blocks_per_row) * 34ull;
    device const Q8_0Block *blk = (device const Q8_0Block *)(weights + byte_off + uint64_t(token_id) * row_bytes + uint64_t(b) * 34ull);
    out_x[m * d_model + tid] = float(blk->d) * float(blk->qs[lane]);
}

kernel void q3_embed_batch_q4_0(
    device const uchar *weights [[buffer(0)]],
    device float *out_x         [[buffer(1)]],
    device const uint *tok_ids  [[buffer(2)]],
    constant uint64_t &byte_off [[buffer(3)]],
    constant uint &d_model      [[buffer(4)]],
    constant uint &batch_m      [[buffer(5)]],
    uint2 gid                   [[thread_position_in_grid]]
) {
    uint tid = gid.x, m = gid.y;
    if (tid >= d_model || m >= batch_m) return;
    uint token_id = tok_ids[m];
    uint blocks_per_row = d_model >> 5;
    uint b = tid >> 5;
    uint lane = tid & 31u;
    uint64_t row_bytes = uint64_t(blocks_per_row) * 18ull;
    device const uchar *blk = weights + byte_off + uint64_t(token_id) * row_bytes + uint64_t(b) * 18ull;
    float d = float(*(device const half *)blk);
    uchar qb = blk[2u + (lane & 15u)];
    int q = (lane < 16u) ? (int(qb & 0x0Fu) - 8) : (int(qb >> 4) - 8);
    out_x[m * d_model + tid] = d * float(q);
}

kernel void q3_embed_batch_q6_k(
    device const uchar *weights [[buffer(0)]],
    device float *out_x         [[buffer(1)]],
    device const uint *tok_ids  [[buffer(2)]],
    constant uint64_t &byte_off [[buffer(3)]],
    constant uint &d_model      [[buffer(4)]],
    constant uint &batch_m      [[buffer(5)]],
    uint2 gid                   [[thread_position_in_grid]]
) {
    uint tid = gid.x, m = gid.y;
    if (tid >= d_model || m >= batch_m) return;
    uint token_id = tok_ids[m];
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
    out_x[m * d_model + tid] = d * s * float(q);
}

// 2b. Batched RMSNorm (M threadgroups of 256 threads)
kernel void q3_rmsnorm_batch(
    device const float *x       [[buffer(0)]],
    device const uchar *weights [[buffer(1)]],
    device float *y             [[buffer(2)]],
    constant uint64_t &w_off    [[buffer(3)]],
    constant uint &dim          [[buffer(4)]],
    constant float &eps         [[buffer(5)]],
    uint m                      [[threadgroup_position_in_grid]],
    uint tid                    [[thread_index_in_threadgroup]],
    uint tg_size                [[threads_per_threadgroup]]
) {
    device const float *xm = x + m * dim;
    device float *ym = y + m * dim;
    device const float *w = (device const float *)(weights + w_off);
    threadgroup float partial[256];
    float ss = 0.0f;
    for (uint i = tid; i < dim; i += tg_size) {
        float v = xm[i];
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
        ym[i] = xm[i] * inv * w[i];
    }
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

// 3e-3h. Batched Prefill GEMM kernels (M <= 8 tokens per weight load -> 6x-8x faster prefill on iPhone!)
kernel void q3_matmul_q4_0(
    device const uchar *weights [[buffer(0)]],
    device const float *x       [[buffer(1)]],
    device float *y             [[buffer(2)]],
    constant uint64_t &w_off    [[buffer(3)]],
    constant uint &in_dim       [[buffer(4)]],
    constant uint &out_dim      [[buffer(5)]],
    constant uint &add_res      [[buffer(6)]],
    constant uint &batch_m      [[buffer(7)]],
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

    float a0 = 0.0f, a1 = 0.0f, a2 = 0.0f, a3 = 0.0f;
    float a4 = 0.0f, a5 = 0.0f, a6 = 0.0f, a7 = 0.0f;
    if (batch_m == 8u) {
        for (uint b = 0; b < blocks_per_row; ++b) {
            device const uchar *blk = row_ptr + uint64_t(b) * 18ull;
            float d = float(*(device const half *)blk);
            uchar qb = blk[2u + half_lane];
            float w = d * float(hi ? (int(qb >> 4) - 8) : (int(qb & 0x0Fu) - 8));
            uint col = (b << 5) + lane;
            a0 += w * x[0u * in_dim + col];
            a1 += w * x[1u * in_dim + col];
            a2 += w * x[2u * in_dim + col];
            a3 += w * x[3u * in_dim + col];
            a4 += w * x[4u * in_dim + col];
            a5 += w * x[5u * in_dim + col];
            a6 += w * x[6u * in_dim + col];
            a7 += w * x[7u * in_dim + col];
        }
    } else {
        for (uint b = 0; b < blocks_per_row; ++b) {
            device const uchar *blk = row_ptr + uint64_t(b) * 18ull;
            float d = float(*(device const half *)blk);
            uchar qb = blk[2u + half_lane];
            float w = d * float(hi ? (int(qb >> 4) - 8) : (int(qb & 0x0Fu) - 8));
            uint col = (b << 5) + lane;
            if (batch_m > 0u) a0 += w * x[0u * in_dim + col];
            if (batch_m > 1u) a1 += w * x[1u * in_dim + col];
            if (batch_m > 2u) a2 += w * x[2u * in_dim + col];
            if (batch_m > 3u) a3 += w * x[3u * in_dim + col];
            if (batch_m > 4u) a4 += w * x[4u * in_dim + col];
            if (batch_m > 5u) a5 += w * x[5u * in_dim + col];
            if (batch_m > 6u) a6 += w * x[6u * in_dim + col];
            if (batch_m > 7u) a7 += w * x[7u * in_dim + col];
        }
    }
    a0 = simd_sum(a0); a1 = simd_sum(a1); a2 = simd_sum(a2); a3 = simd_sum(a3);
    a4 = simd_sum(a4); a5 = simd_sum(a5); a6 = simd_sum(a6); a7 = simd_sum(a7);
    if (lane == 0) {
        if (batch_m > 0u) { uint i = 0u * out_dim + row; y[i] = (add_res != 0u) ? (y[i] + a0) : a0; }
        if (batch_m > 1u) { uint i = 1u * out_dim + row; y[i] = (add_res != 0u) ? (y[i] + a1) : a1; }
        if (batch_m > 2u) { uint i = 2u * out_dim + row; y[i] = (add_res != 0u) ? (y[i] + a2) : a2; }
        if (batch_m > 3u) { uint i = 3u * out_dim + row; y[i] = (add_res != 0u) ? (y[i] + a3) : a3; }
        if (batch_m > 4u) { uint i = 4u * out_dim + row; y[i] = (add_res != 0u) ? (y[i] + a4) : a4; }
        if (batch_m > 5u) { uint i = 5u * out_dim + row; y[i] = (add_res != 0u) ? (y[i] + a5) : a5; }
        if (batch_m > 6u) { uint i = 6u * out_dim + row; y[i] = (add_res != 0u) ? (y[i] + a6) : a6; }
        if (batch_m > 7u) { uint i = 7u * out_dim + row; y[i] = (add_res != 0u) ? (y[i] + a7) : a7; }
    }
}

kernel void q3_matmul_q4_1(
    device const uchar *weights [[buffer(0)]],
    device const float *x       [[buffer(1)]],
    device float *y             [[buffer(2)]],
    constant uint64_t &w_off    [[buffer(3)]],
    constant uint &in_dim       [[buffer(4)]],
    constant uint &out_dim      [[buffer(5)]],
    constant uint &add_res      [[buffer(6)]],
    constant uint &batch_m      [[buffer(7)]],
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

    float a0 = 0.0f, a1 = 0.0f, a2 = 0.0f, a3 = 0.0f;
    float a4 = 0.0f, a5 = 0.0f, a6 = 0.0f, a7 = 0.0f;
    for (uint b = 0; b < blocks_per_row; ++b) {
        device const uchar *blk = row_ptr + uint64_t(b) * 20ull;
        float d = float(*(device const half *)blk);
        float mn = float(*(device const half *)(blk + 2u));
        uchar qb = blk[4u + half_lane];
        uint q = hi ? uint(qb >> 4) : uint(qb & 0x0Fu);
        float w = d * float(q) + mn;
        uint col = (b << 5) + lane;
        if (batch_m > 0u) a0 += w * x[0u * in_dim + col];
        if (batch_m > 1u) a1 += w * x[1u * in_dim + col];
        if (batch_m > 2u) a2 += w * x[2u * in_dim + col];
        if (batch_m > 3u) a3 += w * x[3u * in_dim + col];
        if (batch_m > 4u) a4 += w * x[4u * in_dim + col];
        if (batch_m > 5u) a5 += w * x[5u * in_dim + col];
        if (batch_m > 6u) a6 += w * x[6u * in_dim + col];
        if (batch_m > 7u) a7 += w * x[7u * in_dim + col];
    }
    a0 = simd_sum(a0); a1 = simd_sum(a1); a2 = simd_sum(a2); a3 = simd_sum(a3);
    a4 = simd_sum(a4); a5 = simd_sum(a5); a6 = simd_sum(a6); a7 = simd_sum(a7);
    if (lane == 0) {
        if (batch_m > 0u) { uint i = 0u * out_dim + row; y[i] = (add_res != 0u) ? (y[i] + a0) : a0; }
        if (batch_m > 1u) { uint i = 1u * out_dim + row; y[i] = (add_res != 0u) ? (y[i] + a1) : a1; }
        if (batch_m > 2u) { uint i = 2u * out_dim + row; y[i] = (add_res != 0u) ? (y[i] + a2) : a2; }
        if (batch_m > 3u) { uint i = 3u * out_dim + row; y[i] = (add_res != 0u) ? (y[i] + a3) : a3; }
        if (batch_m > 4u) { uint i = 4u * out_dim + row; y[i] = (add_res != 0u) ? (y[i] + a4) : a4; }
        if (batch_m > 5u) { uint i = 5u * out_dim + row; y[i] = (add_res != 0u) ? (y[i] + a5) : a5; }
        if (batch_m > 6u) { uint i = 6u * out_dim + row; y[i] = (add_res != 0u) ? (y[i] + a6) : a6; }
        if (batch_m > 7u) { uint i = 7u * out_dim + row; y[i] = (add_res != 0u) ? (y[i] + a7) : a7; }
    }
}

kernel void q3_matmul_q8_0(
    device const uchar *weights [[buffer(0)]],
    device const float *x       [[buffer(1)]],
    device float *y             [[buffer(2)]],
    constant uint64_t &w_off    [[buffer(3)]],
    constant uint &in_dim       [[buffer(4)]],
    constant uint &out_dim      [[buffer(5)]],
    constant uint &add_res      [[buffer(6)]],
    constant uint &batch_m      [[buffer(7)]],
    uint tgid                   [[threadgroup_position_in_grid]],
    uint sgitg                  [[simdgroup_index_in_threadgroup]],
    uint lane                   [[thread_index_in_simdgroup]]
) {
    uint row = tgid * 4u + sgitg;
    if (row >= out_dim) return;
    uint blocks_per_row = in_dim >> 5;
    uint64_t row_bytes = uint64_t(blocks_per_row) * 34ull;
    device const uchar *row_ptr = weights + w_off + uint64_t(row) * row_bytes;

    float a0 = 0.0f, a1 = 0.0f, a2 = 0.0f, a3 = 0.0f;
    float a4 = 0.0f, a5 = 0.0f, a6 = 0.0f, a7 = 0.0f;
    for (uint b = 0; b < blocks_per_row; ++b) {
        device const Q8_0Block *blk = (device const Q8_0Block *)(row_ptr + uint64_t(b) * 34ull);
        float w = float(blk->d) * float(blk->qs[lane]);
        uint col = (b << 5) + lane;
        if (batch_m > 0u) a0 += w * x[0u * in_dim + col];
        if (batch_m > 1u) a1 += w * x[1u * in_dim + col];
        if (batch_m > 2u) a2 += w * x[2u * in_dim + col];
        if (batch_m > 3u) a3 += w * x[3u * in_dim + col];
        if (batch_m > 4u) a4 += w * x[4u * in_dim + col];
        if (batch_m > 5u) a5 += w * x[5u * in_dim + col];
        if (batch_m > 6u) a6 += w * x[6u * in_dim + col];
        if (batch_m > 7u) a7 += w * x[7u * in_dim + col];
    }
    a0 = simd_sum(a0); a1 = simd_sum(a1); a2 = simd_sum(a2); a3 = simd_sum(a3);
    a4 = simd_sum(a4); a5 = simd_sum(a5); a6 = simd_sum(a6); a7 = simd_sum(a7);
    if (lane == 0) {
        if (batch_m > 0u) { uint i = 0u * out_dim + row; y[i] = (add_res != 0u) ? (y[i] + a0) : a0; }
        if (batch_m > 1u) { uint i = 1u * out_dim + row; y[i] = (add_res != 0u) ? (y[i] + a1) : a1; }
        if (batch_m > 2u) { uint i = 2u * out_dim + row; y[i] = (add_res != 0u) ? (y[i] + a2) : a2; }
        if (batch_m > 3u) { uint i = 3u * out_dim + row; y[i] = (add_res != 0u) ? (y[i] + a3) : a3; }
        if (batch_m > 4u) { uint i = 4u * out_dim + row; y[i] = (add_res != 0u) ? (y[i] + a4) : a4; }
        if (batch_m > 5u) { uint i = 5u * out_dim + row; y[i] = (add_res != 0u) ? (y[i] + a5) : a5; }
        if (batch_m > 6u) { uint i = 6u * out_dim + row; y[i] = (add_res != 0u) ? (y[i] + a6) : a6; }
        if (batch_m > 7u) { uint i = 7u * out_dim + row; y[i] = (add_res != 0u) ? (y[i] + a7) : a7; }
    }
}

kernel void q3_matmul_q6_k(
    device const uchar *weights [[buffer(0)]],
    device const float *x       [[buffer(1)]],
    device float *y             [[buffer(2)]],
    constant uint64_t &w_off    [[buffer(3)]],
    constant uint &in_dim       [[buffer(4)]],
    constant uint &out_dim      [[buffer(5)]],
    constant uint &add_res      [[buffer(6)]],
    constant uint &batch_m      [[buffer(7)]],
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

    float acc[8] = {0.0f, 0.0f, 0.0f, 0.0f, 0.0f, 0.0f, 0.0f, 0.0f};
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

            float w1 = d * float(sc_p[is + 0u]) * float(int((uint(ql0 & 0x0Fu)) | (uint((qh0 >> 0u) & 3u) << 4u)) - 32);
            float w2 = d * float(sc_p[is + 2u]) * float(int((uint(ql1 & 0x0Fu)) | (uint((qh0 >> 2u) & 3u) << 4u)) - 32);
            float w3 = d * float(sc_p[is + 4u]) * float(int((uint(ql0 >> 4u))   | (uint((qh0 >> 4u) & 3u) << 4u)) - 32);
            float w4 = d * float(sc_p[is + 6u]) * float(int((uint(ql1 >> 4u))   | (uint((qh0 >> 6u) & 3u) << 4u)) - 32);

            uint c0 = x_base + n + lane;
            for (uint m = 0; m < batch_m; ++m) {
                uint mb = m * in_dim + c0;
                acc[m] += w1 * x[mb] + w2 * x[mb + 32u] + w3 * x[mb + 64u] + w4 * x[mb + 96u];
            }
        }
    }
    for (uint m = 0; m < batch_m; ++m) {
        float s = simd_sum(acc[m]);
        if (lane == 0) {
            uint idx = m * out_dim + row;
            y[idx] = (add_res != 0u) ? (y[idx] + s) : s;
        }
    }
}

// 4b. Batched Q/K RMSNorm + NeoX RoPE + FP16 KV Cache Store (M tokens)
kernel void q3_qk_norm_rope_store_batch(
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
    constant uint &start_pos    [[buffer(11)]],
    constant uint &layer_idx    [[buffer(12)]],
    constant uint &max_ctx      [[buffer(13)]],
    constant float &eps         [[buffer(14)]],
    constant float &rope_theta  [[buffer(15)]],
    uint2 tgid                  [[threadgroup_position_in_grid]],
    uint tid                    [[thread_index_in_threadgroup]]
) {
    uint slot = tgid.x;
    uint m = tgid.y;
    bool is_q = (slot < n_heads);
    uint h = is_q ? slot : (slot - n_heads);
    if (!is_q && h >= n_kv_heads) return;
    if (tid >= head_dim) return;

    uint q_dim = n_heads * head_dim;
    uint kv_dim = n_kv_heads * head_dim;
    device float *vec = is_q ? (q_buf + m * q_dim + h * head_dim) : (k_buf + m * kv_dim + h * head_dim);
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

    uint pos = start_pos + m;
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
        uint64_t kv_base = (uint64_t(layer_idx) * uint64_t(max_ctx) + uint64_t(pos)) * uint64_t(kv_dim) + uint64_t(h * head_dim);
        kv_k[kv_base + tid] = half(rotated);
        kv_v[kv_base + tid] = half(v_buf[m * kv_dim + h * head_dim + tid]);
    }
}

// 5b. Batched Causal GQA Attention over FP16 KV Cache (M tokens simultaneously)
kernel void q3_gqa_attention_batch(
    device const float *q_buf   [[buffer(0)]],
    device const half *kv_k     [[buffer(1)]],
    device const half *kv_v     [[buffer(2)]],
    device float *attn_out      [[buffer(3)]],
    constant uint &n_heads      [[buffer(4)]],
    constant uint &n_kv_heads   [[buffer(5)]],
    constant uint &head_dim     [[buffer(6)]],
    constant uint &start_pos    [[buffer(7)]],
    constant uint &layer_idx    [[buffer(8)]],
    constant uint &max_ctx      [[buffer(9)]],
    uint2 tgid                  [[threadgroup_position_in_grid]],
    uint tid                    [[thread_index_in_threadgroup]]
) {
    uint h = tgid.x;
    uint m = tgid.y;
    if (h >= n_heads || tid >= head_dim) return;
    uint kv_mul = n_heads / n_kv_heads;
    uint kvh = h / kv_mul;
    uint q_dim = n_heads * head_dim;
    uint kv_dim = n_kv_heads * head_dim;
    uint seq_len = start_pos + m + 1u;
    float scale = rsqrt(float(head_dim));
    float q_val = q_buf[m * q_dim + h * head_dim + tid] * scale;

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
    attn_out[m * q_dim + h * head_dim + tid] = (l_sum > 0.0f) ? (acc / l_sum) : 0.0f;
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

#define PMC_Q3_PREFILL_TILE 8u

struct pmc_q3_metal_state {
    id<MTLDevice>               device;
    id<MTLCommandQueue>         queue;
    id<MTLComputePipelineState> pso_embed_q8_0;
    id<MTLComputePipelineState> pso_embed_q4_0;
    id<MTLComputePipelineState> pso_embed_q6_k;
    id<MTLComputePipelineState> pso_embed_batch_q8_0;
    id<MTLComputePipelineState> pso_embed_batch_q4_0;
    id<MTLComputePipelineState> pso_embed_batch_q6_k;
    id<MTLComputePipelineState> pso_rmsnorm;
    id<MTLComputePipelineState> pso_rmsnorm_batch;
    id<MTLComputePipelineState> pso_matvec_q8_0;
    id<MTLComputePipelineState> pso_matvec_q4_0;
    id<MTLComputePipelineState> pso_matvec_q4_1;
    id<MTLComputePipelineState> pso_matvec_q6_k;
    id<MTLComputePipelineState> pso_matmul_q8_0;
    id<MTLComputePipelineState> pso_matmul_q4_0;
    id<MTLComputePipelineState> pso_matmul_q4_1;
    id<MTLComputePipelineState> pso_matmul_q6_k;
    id<MTLComputePipelineState> pso_qk_rope;
    id<MTLComputePipelineState> pso_qk_rope_batch;
    id<MTLComputePipelineState> pso_attn;
    id<MTLComputePipelineState> pso_attn_batch;
    id<MTLComputePipelineState> pso_swiglu;

    id<MTLBuffer> buf_weights;
    id<MTLBuffer> buf_tok_ids;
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
    atomic_bool abort_flag;
    atomic_bool shutting_down;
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
        atomic_init(&st->abort_flag, false);
        atomic_init(&st->shutting_down, false);
        atomic_init(&st->in_flight, 0);

        st->pso_embed_q8_0       = make_pso(dev, lib, @"q3_embed_q8_0", err_buf, err_cap);
        st->pso_embed_q4_0       = make_pso(dev, lib, @"q3_embed_q4_0", err_buf, err_cap);
        st->pso_embed_q6_k       = make_pso(dev, lib, @"q3_embed_q6_k", err_buf, err_cap);
        st->pso_embed_batch_q8_0 = make_pso(dev, lib, @"q3_embed_batch_q8_0", err_buf, err_cap);
        st->pso_embed_batch_q4_0 = make_pso(dev, lib, @"q3_embed_batch_q4_0", err_buf, err_cap);
        st->pso_embed_batch_q6_k = make_pso(dev, lib, @"q3_embed_batch_q6_k", err_buf, err_cap);
        st->pso_rmsnorm          = make_pso(dev, lib, @"q3_rmsnorm", err_buf, err_cap);
        st->pso_rmsnorm_batch    = make_pso(dev, lib, @"q3_rmsnorm_batch", err_buf, err_cap);
        st->pso_matvec_q8_0      = make_pso(dev, lib, @"q3_matvec_q8_0", err_buf, err_cap);
        st->pso_matvec_q4_0      = make_pso(dev, lib, @"q3_matvec_q4_0", err_buf, err_cap);
        st->pso_matvec_q4_1      = make_pso(dev, lib, @"q3_matvec_q4_1", err_buf, err_cap);
        st->pso_matvec_q6_k      = make_pso(dev, lib, @"q3_matvec_q6_k", err_buf, err_cap);
        st->pso_matmul_q8_0      = make_pso(dev, lib, @"q3_matmul_q8_0", err_buf, err_cap);
        st->pso_matmul_q4_0      = make_pso(dev, lib, @"q3_matmul_q4_0", err_buf, err_cap);
        st->pso_matmul_q4_1      = make_pso(dev, lib, @"q3_matmul_q4_1", err_buf, err_cap);
        st->pso_matmul_q6_k      = make_pso(dev, lib, @"q3_matmul_q6_k", err_buf, err_cap);
        st->pso_qk_rope          = make_pso(dev, lib, @"q3_qk_norm_rope_store", err_buf, err_cap);
        st->pso_qk_rope_batch    = make_pso(dev, lib, @"q3_qk_norm_rope_store_batch", err_buf, err_cap);
        st->pso_attn             = make_pso(dev, lib, @"q3_gqa_attention", err_buf, err_cap);
        st->pso_attn_batch       = make_pso(dev, lib, @"q3_gqa_attention_batch", err_buf, err_cap);
        st->pso_swiglu           = make_pso(dev, lib, @"q3_swiglu", err_buf, err_cap);
        if (!st->pso_embed_q8_0 || !st->pso_embed_q4_0 || !st->pso_embed_q6_k ||
            !st->pso_embed_batch_q8_0 || !st->pso_embed_batch_q4_0 || !st->pso_embed_batch_q6_k ||
            !st->pso_rmsnorm || !st->pso_rmsnorm_batch ||
            !st->pso_matvec_q8_0 || !st->pso_matvec_q4_0 || !st->pso_matvec_q4_1 || !st->pso_matvec_q6_k ||
            !st->pso_matmul_q8_0 || !st->pso_matmul_q4_0 || !st->pso_matmul_q4_1 || !st->pso_matmul_q6_k ||
            !st->pso_qk_rope || !st->pso_qk_rope_batch ||
            !st->pso_attn || !st->pso_attn_batch || !st->pso_swiglu) {
            pmc_q3_metal_free(st);
            return NULL;
        }

        uint32_t q_dim  = (uint32_t)(cfg->n_heads * cfg->head_dim);
        uint32_t kv_dim = (uint32_t)(cfg->n_kv_heads * cfg->head_dim);
        size_t kv_bytes = (size_t)cfg->n_layers * (size_t)cfg->max_ctx * (size_t)kv_dim * sizeof(uint16_t);
        size_t tile = (size_t)PMC_Q3_PREFILL_TILE;

        st->buf_weights = buf_w;
        st->buf_tok_ids = [dev newBufferWithLength:tile * sizeof(uint32_t) options:MTLResourceStorageModeShared];
        st->buf_x       = [dev newBufferWithLength:tile * (size_t)cfg->d_model * sizeof(float) options:MTLResourceStorageModeShared];
        st->buf_xb      = [dev newBufferWithLength:tile * (size_t)cfg->d_model * sizeof(float) options:MTLResourceStorageModeShared];
        st->buf_q       = [dev newBufferWithLength:tile * (size_t)q_dim * sizeof(float) options:MTLResourceStorageModeShared];
        st->buf_k       = [dev newBufferWithLength:tile * (size_t)kv_dim * sizeof(float) options:MTLResourceStorageModeShared];
        st->buf_v       = [dev newBufferWithLength:tile * (size_t)kv_dim * sizeof(float) options:MTLResourceStorageModeShared];
        st->buf_attn    = [dev newBufferWithLength:tile * (size_t)q_dim * sizeof(float) options:MTLResourceStorageModeShared];
        st->buf_gate    = [dev newBufferWithLength:tile * (size_t)cfg->d_ff * sizeof(float) options:MTLResourceStorageModeShared];
        st->buf_up      = [dev newBufferWithLength:tile * (size_t)cfg->d_ff * sizeof(float) options:MTLResourceStorageModeShared];
        st->buf_kv_k    = [dev newBufferWithLength:kv_bytes options:MTLResourceStorageModePrivate];
        st->buf_kv_v    = [dev newBufferWithLength:kv_bytes options:MTLResourceStorageModePrivate];
        st->buf_logits  = [dev newBufferWithLength:(size_t)cfg->vocab_size * sizeof(float) options:MTLResourceStorageModeShared];

        if (!st->buf_tok_ids || !st->buf_x || !st->buf_xb || !st->buf_q || !st->buf_k || !st->buf_v ||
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
    atomic_store(&st->shutting_down, true);
    atomic_store(&st->abort_flag, true);
    pmc_q3_metal_suspend(st);
    @autoreleasepool {
        st->buf_weights = nil;
        st->buf_tok_ids = nil;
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
        st->pso_embed_batch_q8_0 = nil;
        st->pso_embed_batch_q4_0 = nil;
        st->pso_embed_batch_q6_k = nil;
        st->pso_rmsnorm = nil;
        st->pso_rmsnorm_batch = nil;
        st->pso_matvec_q8_0 = nil;
        st->pso_matvec_q4_0 = nil;
        st->pso_matvec_q4_1 = nil;
        st->pso_matvec_q6_k = nil;
        st->pso_matmul_q8_0 = nil;
        st->pso_matmul_q4_0 = nil;
        st->pso_matmul_q4_1 = nil;
        st->pso_matmul_q6_k = nil;
        st->pso_qk_rope = nil;
        st->pso_qk_rope_batch = nil;
        st->pso_attn = nil;
        st->pso_attn_batch = nil;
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

void pmc_q3_metal_set_abort(pmc_q3_metal_state_t *st, bool aborted) {
    if (!st) return;
    atomic_store(&st->abort_flag, aborted);
}

static bool wait_for_gpu_gate(pmc_q3_metal_state_t *st) {
    if (!st) return false;
    while (!atomic_load(&st->gate_open)) {
        if (atomic_load(&st->abort_flag) || atomic_load(&st->shutting_down)) {
            return false;
        }
        usleep(20000);
    }
    return !(atomic_load(&st->abort_flag) || atomic_load(&st->shutting_down));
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

static id<MTLComputePipelineState> pso_for_matmul_type(const pmc_q3_metal_state_t *st, uint32_t ggml_type) {
    switch (ggml_type) {
        case PMC_GGML_TYPE_Q4_0: return st->pso_matmul_q4_0;
        case PMC_GGML_TYPE_Q4_1: return st->pso_matmul_q4_1;
        case PMC_GGML_TYPE_Q6_K: return st->pso_matmul_q6_k;
        case PMC_GGML_TYPE_Q8_0:
        default:                 return st->pso_matmul_q8_0;
    }
}

static id<MTLComputePipelineState> pso_for_embed_batch_type(const pmc_q3_metal_state_t *st, uint32_t ggml_type) {
    switch (ggml_type) {
        case PMC_GGML_TYPE_Q4_0: return st->pso_embed_batch_q4_0;
        case PMC_GGML_TYPE_Q6_K: return st->pso_embed_batch_q6_k;
        case PMC_GGML_TYPE_Q8_0:
        default:                 return st->pso_embed_batch_q8_0;
    }
}

static void encode_matmul(
    id<MTLComputeCommandEncoder> enc,
    id<MTLComputePipelineState> pso,
    id<MTLBuffer> weights,
    id<MTLBuffer> x,
    id<MTLBuffer> y,
    uint64_t w_off,
    uint32_t in_dim,
    uint32_t out_dim,
    uint32_t add_res,
    uint32_t batch_m
) {
    [enc setComputePipelineState:pso];
    [enc setBuffer:weights offset:0 atIndex:0];
    [enc setBuffer:x offset:0 atIndex:1];
    [enc setBuffer:y offset:0 atIndex:2];
    [enc setBytes:&w_off length:sizeof(w_off) atIndex:3];
    [enc setBytes:&in_dim length:sizeof(in_dim) atIndex:4];
    [enc setBytes:&out_dim length:sizeof(out_dim) atIndex:5];
    [enc setBytes:&add_res length:sizeof(add_res) atIndex:6];
    [enc setBytes:&batch_m length:sizeof(batch_m) atIndex:7];
    uint32_t n_tg = (out_dim + 3u) / 4u;
    [enc dispatchThreadgroups:MTLSizeMake(n_tg, 1, 1) threadsPerThreadgroup:MTLSizeMake(128, 1, 1)];
}

static void encode_rmsnorm_batch(
    id<MTLComputeCommandEncoder> enc,
    id<MTLComputePipelineState> pso,
    id<MTLBuffer> x,
    id<MTLBuffer> weights,
    id<MTLBuffer> y,
    uint64_t w_off,
    uint32_t dim,
    float eps,
    uint32_t batch_m
) {
    [enc setComputePipelineState:pso];
    [enc setBuffer:x offset:0 atIndex:0];
    [enc setBuffer:weights offset:0 atIndex:1];
    [enc setBuffer:y offset:0 atIndex:2];
    [enc setBytes:&w_off length:sizeof(w_off) atIndex:3];
    [enc setBytes:&dim length:sizeof(dim) atIndex:4];
    [enc setBytes:&eps length:sizeof(eps) atIndex:5];
    [enc dispatchThreadgroups:MTLSizeMake(batch_m, 1, 1) threadsPerThreadgroup:MTLSizeMake(256, 1, 1)];
}

static void encode_batch_prefill_tile(
    pmc_q3_metal_state_t *st,
    id<MTLComputeCommandEncoder> enc,
    uint32_t batch_m,
    int32_t start_pos,
    bool compute_last_logits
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
    uint32_t u_start = (uint32_t)start_pos;
    float eps = c->rms_eps;
    float rope_theta = c->rope_theta;

    uint64_t emb_off = base + c->tok_embd_off;
    [enc setComputePipelineState:pso_for_embed_batch_type(st, c->tok_embd_type)];
    [enc setBuffer:st->buf_weights offset:0 atIndex:0];
    [enc setBuffer:st->buf_x offset:0 atIndex:1];
    [enc setBuffer:st->buf_tok_ids offset:0 atIndex:2];
    [enc setBytes:&emb_off length:sizeof(emb_off) atIndex:3];
    [enc setBytes:&d_model length:sizeof(d_model) atIndex:4];
    [enc setBytes:&batch_m length:sizeof(batch_m) atIndex:5];
    [enc dispatchThreads:MTLSizeMake(d_model, batch_m, 1) threadsPerThreadgroup:MTLSizeMake(256, 1, 1)];

    uint32_t swiglu_elems = batch_m * d_ff;
    for (int32_t l = 0; l < c->n_layers; l++) {
        const pmc_q3_layer_offs_t *lo = &c->layers[l];
        uint32_t u_layer = (uint32_t)l;

        encode_rmsnorm_batch(enc, st->pso_rmsnorm_batch, st->buf_x, st->buf_weights, st->buf_xb, base + lo->attn_norm_off, d_model, eps, batch_m);

        encode_matmul(enc, pso_for_matmul_type(st, lo->attn_q_type), st->buf_weights, st->buf_xb, st->buf_q, base + lo->attn_q_off, d_model, q_dim, 0, batch_m);
        encode_matmul(enc, pso_for_matmul_type(st, lo->attn_k_type), st->buf_weights, st->buf_xb, st->buf_k, base + lo->attn_k_off, d_model, kv_dim, 0, batch_m);
        encode_matmul(enc, pso_for_matmul_type(st, lo->attn_v_type), st->buf_weights, st->buf_xb, st->buf_v, base + lo->attn_v_off, d_model, kv_dim, 0, batch_m);

        uint64_t qn_off = base + lo->attn_q_norm_off;
        uint64_t kn_off = base + lo->attn_k_norm_off;
        [enc setComputePipelineState:st->pso_qk_rope_batch];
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
        [enc setBytes:&u_start length:sizeof(u_start) atIndex:11];
        [enc setBytes:&u_layer length:sizeof(u_layer) atIndex:12];
        [enc setBytes:&max_ctx length:sizeof(max_ctx) atIndex:13];
        [enc setBytes:&eps length:sizeof(eps) atIndex:14];
        [enc setBytes:&rope_theta length:sizeof(rope_theta) atIndex:15];
        [enc dispatchThreadgroups:MTLSizeMake(n_heads + n_kv_heads, batch_m, 1) threadsPerThreadgroup:MTLSizeMake(head_dim, 1, 1)];

        [enc setComputePipelineState:st->pso_attn_batch];
        [enc setBuffer:st->buf_q offset:0 atIndex:0];
        [enc setBuffer:st->buf_kv_k offset:0 atIndex:1];
        [enc setBuffer:st->buf_kv_v offset:0 atIndex:2];
        [enc setBuffer:st->buf_attn offset:0 atIndex:3];
        [enc setBytes:&n_heads length:sizeof(n_heads) atIndex:4];
        [enc setBytes:&n_kv_heads length:sizeof(n_kv_heads) atIndex:5];
        [enc setBytes:&head_dim length:sizeof(head_dim) atIndex:6];
        [enc setBytes:&u_start length:sizeof(u_start) atIndex:7];
        [enc setBytes:&u_layer length:sizeof(u_layer) atIndex:8];
        [enc setBytes:&max_ctx length:sizeof(max_ctx) atIndex:9];
        [enc dispatchThreadgroups:MTLSizeMake(n_heads, batch_m, 1) threadsPerThreadgroup:MTLSizeMake(head_dim, 1, 1)];

        encode_matmul(enc, pso_for_matmul_type(st, lo->attn_out_type), st->buf_weights, st->buf_attn, st->buf_x, base + lo->attn_out_off, q_dim, d_model, 1, batch_m);

        encode_rmsnorm_batch(enc, st->pso_rmsnorm_batch, st->buf_x, st->buf_weights, st->buf_xb, base + lo->ffn_norm_off, d_model, eps, batch_m);

        encode_matmul(enc, pso_for_matmul_type(st, lo->ffn_gate_type), st->buf_weights, st->buf_xb, st->buf_gate, base + lo->ffn_gate_off, d_model, d_ff, 0, batch_m);
        encode_matmul(enc, pso_for_matmul_type(st, lo->ffn_up_type), st->buf_weights, st->buf_xb, st->buf_up, base + lo->ffn_up_off, d_model, d_ff, 0, batch_m);
        [enc setComputePipelineState:st->pso_swiglu];
        [enc setBuffer:st->buf_gate offset:0 atIndex:0];
        [enc setBuffer:st->buf_up offset:0 atIndex:1];
        [enc setBytes:&swiglu_elems length:sizeof(swiglu_elems) atIndex:2];
        [enc dispatchThreads:MTLSizeMake(swiglu_elems, 1, 1) threadsPerThreadgroup:MTLSizeMake(256, 1, 1)];
        encode_matmul(enc, pso_for_matmul_type(st, lo->ffn_down_type), st->buf_weights, st->buf_gate, st->buf_x, base + lo->ffn_down_off, d_ff, d_model, 1, batch_m);
    }

    if (compute_last_logits) {
        size_t last_x_off = (size_t)(batch_m - 1u) * (size_t)d_model * sizeof(float);
        uint64_t out_w_off = base + c->out_norm_off;
        [enc setComputePipelineState:st->pso_rmsnorm];
        [enc setBuffer:st->buf_x offset:last_x_off atIndex:0];
        [enc setBuffer:st->buf_weights offset:0 atIndex:1];
        [enc setBuffer:st->buf_xb offset:0 atIndex:2];
        [enc setBytes:&out_w_off length:sizeof(out_w_off) atIndex:3];
        [enc setBytes:&d_model length:sizeof(d_model) atIndex:4];
        [enc setBytes:&eps length:sizeof(eps) atIndex:5];
        [enc dispatchThreadgroups:MTLSizeMake(1, 1, 1) threadsPerThreadgroup:MTLSizeMake(256, 1, 1)];

        encode_matvec(enc, pso_for_matvec_type(st, c->lm_head_type), st->buf_weights, st->buf_xb, st->buf_logits, base + c->lm_head_off, d_model, (uint32_t)c->vocab_size, 0);
    }
}

const float *pmc_q3_metal_forward_token(
    pmc_q3_metal_state_t *st,
    int32_t token_id,
    int32_t pos,
    bool compute_logits
) {
    if (!st || pos < 0 || pos >= st->cfg.max_ctx) return NULL;
    if (!wait_for_gpu_gate(st)) return NULL;
    atomic_fetch_add(&st->in_flight, 1);
    if (!atomic_load(&st->gate_open) || atomic_load(&st->abort_flag)) {
        atomic_fetch_sub(&st->in_flight, 1);
        if (!wait_for_gpu_gate(st)) return NULL;
        atomic_fetch_add(&st->in_flight, 1);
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
    if (!st || !token_ids || n_tokens <= 0) return NULL;
    if (start_pos < 0 || start_pos + n_tokens > st->cfg.max_ctx) return NULL;
    if (!wait_for_gpu_gate(st)) return NULL;

    int32_t done = 0;
    while (done < n_tokens) {
        if (!wait_for_gpu_gate(st)) return NULL;
        int32_t tile = n_tokens - done;
        if (tile > (int32_t)PMC_Q3_PREFILL_TILE) tile = (int32_t)PMC_Q3_PREFILL_TILE;
        bool last_tile = (done + tile == n_tokens) && compute_last_logits;

        atomic_fetch_add(&st->in_flight, 1);
        if (!atomic_load(&st->gate_open)) {
            atomic_fetch_sub(&st->in_flight, 1);
            continue;
        }
        @autoreleasepool {
            id<MTLCommandBuffer> cb = [st->queue commandBuffer];
            id<MTLComputeCommandEncoder> enc = [cb computeCommandEncoder];
            if (tile == 1) {
                encode_token_step(st, enc, token_ids[done], start_pos + done, last_tile);
            } else {
                uint32_t *dst_ids = (uint32_t *)st->buf_tok_ids.contents;
                for (int32_t i = 0; i < tile; i++) dst_ids[i] = (uint32_t)token_ids[done + i];
                encode_batch_prefill_tile(st, enc, (uint32_t)tile, start_pos + done, last_tile);
            }
            [enc endEncoding];
            [cb commit];
            [cb waitUntilCompleted];
        }
        atomic_fetch_sub(&st->in_flight, 1);
        done += tile;
    }
    return compute_last_logits ? (const float *)st->buf_logits.contents : NULL;
}
