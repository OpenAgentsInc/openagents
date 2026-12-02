/* Firm reason: 5 (pure C11 + Coax Milestone 1 live Cloud TPU hardware gate:
   loads libtpu.so directly via dlopen with zero Python, queries live
   PJRT_Device_MemoryStats, runs Coax #authority admission, compiles and
   executes Coax-emitted StableHLO MLIR for F32 ops, MXFP4 unpack, Ergo
   Layer 0 dense, and Ergo Layer 1 MoE, and verifies numerical parity against
   a pure C11/Coax CPU F32 reference oracle). */
#define _POSIX_C_SOURCE 200809L
#include "tpu-host.h"
#include "tpu-coax.h"

#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define CHECK(cond)                                                               \
    do {                                                                          \
        if (!(cond)) {                                                            \
            fprintf(stderr, "FAIL %s:%d: %s (pt_log=%s)\n",                       \
                    __FILE__, __LINE__, #cond, pt_log());                         \
            return 1;                                                             \
        }                                                                         \
    } while (0)

static uint64_t g_rng = 0x9e3779b97f4a7c15ULL;

static uint32_t next_u32(void) {
    uint64_t x = g_rng;
    x ^= x >> 12;
    x ^= x << 25;
    x ^= x >> 27;
    g_rng = x;
    return (uint32_t)((x * 0x2545F4914F6CDD1DULL) >> 32);
}

static float next_uniform(float lo, float hi) {
    float u = (float)(next_u32() >> 8) * (1.0f / 16777216.0f);
    return lo + (hi - lo) * u;
}

static uint16_t f32_to_bf16(float v) {
    uint32_t bits = 0;
    memcpy(&bits, &v, sizeof bits);
    /* Round-to-nearest-even to BF16 */
    uint32_t lsb = (bits >> 16) & 1u;
    uint32_t bias = 0x7fffu + lsb;
    bits += bias;
    return (uint16_t)(bits >> 16);
}

static float bf16_to_f32(uint16_t b) {
    uint32_t bits = ((uint32_t)b) << 16;
    float v = 0.0f;
    memcpy(&v, &bits, sizeof v);
    return v;
}

static const float kE2M1[16] = {
     0.0f,  0.5f,  1.0f,  1.5f,  2.0f,  3.0f,  4.0f,  6.0f,
    -0.0f, -0.5f, -1.0f, -1.5f, -2.0f, -3.0f, -4.0f, -6.0f
};

static float ue8m0_to_f32(uint8_t s) {
    uint32_t bits = ((uint32_t)s) << 23;
    float v = 0.0f;
    memcpy(&v, &bits, sizeof v);
    return v;
}

static void cpu_bf16_matvec(int64_t rows, int64_t cols, const uint16_t *w,
                            const float *x, float *out) {
    for (int64_t r = 0; r < rows; r++) {
        double acc = 0.0;
        const uint16_t *row = w + r * cols;
        for (int64_t c = 0; c < cols; c++) {
            acc += (double)bf16_to_f32(row[c]) * (double)x[c];
        }
        out[r] = (float)acc;
    }
}

static void cpu_mxfp4_unpack_bf16(int64_t rows, int64_t cols,
                                  const uint8_t *packed, const uint8_t *scales,
                                  uint16_t *out_bf16) {
    int64_t groups = cols / 32;
    for (int64_t r = 0; r < rows; r++) {
        for (int64_t g = 0; g < groups; g++) {
            float sc = ue8m0_to_f32(scales[r * groups + g]);
            const uint8_t *p = packed + (r * groups + g) * 16;
            uint16_t *dst = out_bf16 + r * cols + g * 32;
            for (int i = 0; i < 16; i++) {
                uint8_t byte = p[i];
                dst[2 * i] = f32_to_bf16(kE2M1[byte & 15u] * sc);
                dst[2 * i + 1] = f32_to_bf16(kE2M1[byte >> 4] * sc);
            }
        }
    }
}

static void cpu_mxfp4_matvec(int64_t rows, int64_t cols,
                             const uint8_t *packed, const uint8_t *scales,
                             const float *x, float *out) {
    int64_t groups = cols / 32;
    for (int64_t r = 0; r < rows; r++) {
        double acc = 0.0;
        for (int64_t g = 0; g < groups; g++) {
            double sc = (double)ue8m0_to_f32(scales[r * groups + g]);
            const uint8_t *p = packed + (r * groups + g) * 16;
            const float *xg = x + g * 32;
            for (int i = 0; i < 16; i++) {
                uint8_t byte = p[i];
                acc += ((double)kE2M1[byte & 15u] * sc) * (double)xg[2 * i];
                acc += ((double)kE2M1[byte >> 4] * sc) * (double)xg[2 * i + 1];
            }
        }
        out[r] = (float)acc;
    }
}

static float max_abs_diff_f32(const float *a, const float *b, size_t n, size_t *out_idx) {
    float md = 0.0f;
    size_t mi = 0;
    for (size_t i = 0; i < n; i++) {
        if (!isfinite(a[i]) || !isfinite(b[i])) {
            if (out_idx) *out_idx = i;
            return INFINITY;
        }
        float d = fabsf(a[i] - b[i]);
        if (d > md) {
            md = d;
            mi = i;
        }
    }
    if (out_idx) *out_idx = mi;
    return md;
}

static int cmp_double(const void *a, const void *b) {
    double da = *(const double *)a;
    double db = *(const double *)b;
    return (da > db) - (da < db);
}

static void fill_bf16_scaled(uint16_t *dst, size_t n, float scale) {
    for (size_t i = 0; i < n; i++) {
        dst[i] = f32_to_bf16(next_uniform(-scale, scale));
    }
}

static void fill_f32_range(float *dst, size_t n, float lo, float hi) {
    for (size_t i = 0; i < n; i++) {
        dst[i] = next_uniform(lo, hi);
    }
}

static void fill_mxfp4(uint8_t *packed, size_t packed_n,
                       uint8_t *scales, size_t scales_n,
                       uint8_t scale_lo, uint8_t scale_span) {
    for (size_t i = 0; i < packed_n; i++) {
        packed[i] = (uint8_t)(next_u32() & 0xffu);
    }
    for (size_t i = 0; i < scales_n; i++) {
        scales[i] = (uint8_t)(scale_lo + (next_u32() % scale_span));
    }
}

int main(int argc, char **argv) {
    int64_t experts = 256;
    int64_t hidden = 8192;
    int64_t q_heads = 64;
    int64_t kv_heads = 8;
    int64_t head_dim = 128;
    int64_t dense_inter = 32768;
    int64_t moe_inter = 4096;
    int64_t shared_inter = 8192;
    int warmup_steps = 5;

    for (int i = 1; i + 1 < argc; i += 2) {
        if (strcmp(argv[i], "--experts") == 0) experts = atoll(argv[i + 1]);
        else if (strcmp(argv[i], "--hidden") == 0) hidden = atoll(argv[i + 1]);
        else if (strcmp(argv[i], "--dense-inter") == 0) dense_inter = atoll(argv[i + 1]);
        else if (strcmp(argv[i], "--moe-inter") == 0) moe_inter = atoll(argv[i + 1]);
        else if (strcmp(argv[i], "--shared-inter") == 0) shared_inter = atoll(argv[i + 1]);
        else if (strcmp(argv[i], "--q-heads") == 0) q_heads = atoll(argv[i + 1]);
        else if (strcmp(argv[i], "--kv-heads") == 0) kv_heads = atoll(argv[i + 1]);
        else if (strcmp(argv[i], "--head-dim") == 0) head_dim = atoll(argv[i + 1]);
    }

    printf("=== Psionic Cloud TPU Milestone 1 Live Hardware Gate (Zero Python) ===\n");
    PtDeviceInfo info;
    CHECK(pt_open(&info) == PT_OK);
    printf("libtpu: %s\n", info.library_path);
    printf("PJRT API: %d.%d | platform=%s | version=%s\n",
           info.api_major, info.api_minor, info.platform_name, info.platform_version);
    printf("devices: total=%d addressable=%d kind=\"%s\"\n",
           info.num_devices, info.num_addressable_devices, info.device_kind);

    PtMemoryStats ms0;
    PtStatus ms_st = pt_device_memory_stats_full(0, &ms0);
    if (ms_st == PT_OK && ms0.available) {
        printf("PJRT_Device_MemoryStats(dev0): in_use=%lld B | limit=%lld B (%.2f GiB) [set=%d] | peak=%lld B\n",
               (long long)ms0.bytes_in_use, (long long)ms0.bytes_limit,
               (double)ms0.bytes_limit / (1024.0 * 1024.0 * 1024.0),
               ms0.bytes_limit_is_set ? 1 : 0, (long long)ms0.peak_bytes_in_use);
    } else if (ms_st == PT_UNIMPLEMENTED) {
        printf("PJRT_Device_MemoryStats(dev0): UNIMPLEMENTED (gracefully handled)\n");
    } else {
        fprintf(stderr, "PJRT_Device_MemoryStats error: %s\n", pt_log());
        return 1;
    }

    /* Run Coax #authority admission with live allocatable HBM (if reported). */
    coax_t_TpuChip chip = COAX_TpuChip_v6e;
    if (strstr(info.device_kind, "v5 lite") || strstr(info.device_kind, "v5e")) chip = COAX_TpuChip_v5e;
    else if (strstr(info.device_kind, "v5p") || strstr(info.device_kind, "v5")) chip = COAX_TpuChip_v5p;
    else if (strstr(info.device_kind, "v7") || strstr(info.device_kind, "Ironwood")) chip = COAX_TpuChip_v7x;

    int64_t l0_bytes = 2 * ((q_heads * head_dim) * hidden * 2 + dense_inter * hidden * 2);
    int64_t l1_bytes = experts * (moe_inter * (hidden / 2 + hidden / 32) + hidden * (moe_inter / 2 + moe_inter / 32))
                     + 2 * (shared_inter * hidden * 2) + experts * hidden * 2;
    coax_t_TpuAdmitRequest areq;
    memset(&areq, 0, sizeof areq);
    areq.topology.chip = chip;
    areq.topology.devices = 1;
    areq.topology.hosts = 1;
    areq.topology.mesh.tp_ways = 1;
    areq.topology.mesh.pp_ways = 1;
    areq.topology.mesh.dp_ways = 1;
    areq.shape = tpu_ergo_shape();
    areq.hbm_per_device_bytes = info.hbm_allocatable_bytes;
    areq.model_weight_bytes = l1_bytes > l0_bytes ? l1_bytes : l0_bytes;
    areq.kv_budget_bytes = 0;
    areq.dspark_bytes = 0;
    areq.dspark_sharded = false;
    areq.xla_scratch_bytes = 1024LL * 1024LL * 1024LL;
    coax_t_TpuAdmitPlan aplan = tpu_admit(areq);
    CHECK(aplan.status == COAX_TpuAdmitStatus_ok);
    printf("Coax tpu_admit(1-layer TP=1): OK | hbm=%.2f GiB | limit(90%%)=%.2f GiB | weights=%.2f GiB | headroom=%.2f GiB\n",
           (double)aplan.budget.per_device_hbm_bytes / (1024.0 * 1024.0 * 1024.0),
           (double)aplan.budget.per_device_limit_bytes / (1024.0 * 1024.0 * 1024.0),
           (double)aplan.budget.per_device_weights_bytes / (1024.0 * 1024.0 * 1024.0),
           (double)aplan.budget.per_device_headroom_bytes / (1024.0 * 1024.0 * 1024.0));

    /* ---- Gate 1: Smoke F32 Add + Async Execute + Serialize/Deserialize ---- */
    {
        const int64_t n = 1024;
        uint8_t mlir[2048];
        coax_t_TpuEmitResult er = tpu_shlo_emit_smoke_add_module((coax_v_u8){mlir, (int64_t)sizeof mlir}, n);
        CHECK(er.status == COAX_TpuEmitStatus_ok);

        PtExecutable exec = NULL;
        double compile_s = 0.0;
        CHECK(pt_compile_mlir_pmap((const char *)mlir, (size_t)er.written, 1, &exec, &compile_s) == PT_OK);

        float *a = (float *)malloc((size_t)n * sizeof(float));
        float *b = (float *)malloc((size_t)n * sizeof(float));
        float *ref = (float *)malloc((size_t)n * sizeof(float));
        float *got = (float *)malloc((size_t)n * sizeof(float));
        CHECK(a && b && ref && got);
        fill_f32_range(a, (size_t)n, -10.0f, 10.0f);
        fill_f32_range(b, (size_t)n, -10.0f, 10.0f);
        for (int64_t i = 0; i < n; i++) ref[i] = a[i] + b[i];

        int64_t dims[1] = {n};
        PtBuffer ba = NULL, bb = NULL;
        CHECK(pt_upload_buffer(0, a, PJRT_Buffer_Type_F32, dims, 1, &ba) == PT_OK);
        CHECK(pt_upload_buffer(0, b, PJRT_Buffer_Type_F32, dims, 1, &bb) == PT_OK);

        PtBuffer in_args[2] = {ba, bb};
        PtBuffer const *arg_lists[1] = {in_args};
        PtBuffer out_args[1] = {NULL};
        PtBuffer *out_lists[1] = {out_args};
        PtEvent evs[1] = {NULL};
        double t0 = pt_seconds();
        CHECK(pt_execute_async(exec, 1, 2, arg_lists, 1, out_lists, NULL, 0, 1, evs) == PT_OK);
        CHECK(pt_event_await(evs[0]) == PT_OK);
        double exec_s = pt_seconds() - t0;
        CHECK(pt_event_destroy(evs[0]) == PT_OK);
        CHECK(pt_download_buffer(out_args[0], got, (size_t)n * sizeof(float)) == PT_OK);
        CHECK(pt_buffer_destroy(out_args[0]) == PT_OK);
        out_args[0] = NULL;

        float md = max_abs_diff_f32(got, ref, (size_t)n, NULL);
        CHECK(md <= 1e-5f);

        /* Test PJRT_Executable_Serialize -> DeserializeAndLoad round-trip. */
        uint8_t *ser = NULL;
        size_t ser_len = 0;
        PtStatus ser_st = pt_executable_serialize(exec, &ser, &ser_len);
        double deser_s = -1.0;
        float md_deser = -1.0f;
        if (ser_st == PT_OK) {
            CHECK(pt_executable_destroy(exec) == PT_OK);
            exec = NULL;
            CHECK(pt_executable_deserialize_and_load(ser, ser_len, &exec, &deser_s) == PT_OK);
            free(ser);
            CHECK(pt_execute(exec, 1, 2, arg_lists, 1, out_lists, NULL, 0, 2, NULL) == PT_OK);
            memset(got, 0, (size_t)n * sizeof(float));
            CHECK(pt_download_buffer(out_args[0], got, (size_t)n * sizeof(float)) == PT_OK);
            CHECK(pt_buffer_destroy(out_args[0]) == PT_OK);
            md_deser = max_abs_diff_f32(got, ref, (size_t)n, NULL);
            CHECK(md_deser <= 1e-5f);
            printf("[PASS] Gate 1 (F32 smoke_add + async + serialize/deserialize): compile=%.3fs exec=%.3fms max_abs_diff=%.2e | ser=%zu B deser=%.3fs deser_diff=%.2e\n",
                   compile_s, exec_s * 1e3, (double)md, ser_len, deser_s, (double)md_deser);
        } else if (ser_st == PT_UNIMPLEMENTED) {
            printf("[PASS] Gate 1 (F32 smoke_add + async): compile=%.3fs exec=%.3fms max_abs_diff=%.2e | serialize=UNIMPLEMENTED\n",
                   compile_s, exec_s * 1e3, (double)md);
        } else {
            fprintf(stderr, "Serialize failed unexpectedly: %s\n", pt_log());
            return 1;
        }
        CHECK(pt_buffer_destroy(ba) == PT_OK);
        CHECK(pt_buffer_destroy(bb) == PT_OK);
        CHECK(pt_executable_destroy(exec) == PT_OK);
        free(a); free(b); free(ref); free(got);
    }

    /* ---- Gate 2: Pure F32 Ergo RMSNorm + ResidualGate (<= 1e-4 parity) ---- */
    {
        uint8_t mlir[8192];
        coax_t_TpuEmitResult er = tpu_shlo_emit_f32_norm_gate_module((coax_v_u8){mlir, (int64_t)sizeof mlir}, 1, hidden);
        CHECK(er.status == COAX_TpuEmitStatus_ok);

        PtExecutable exec = NULL;
        double compile_s = 0.0;
        CHECK(pt_compile_mlir_pmap((const char *)mlir, (size_t)er.written, 1, &exec, &compile_s) == PT_OK);

        float *x = (float *)malloc((size_t)hidden * sizeof(float));
        float *w = (float *)malloc((size_t)hidden * sizeof(float));
        float *res = (float *)malloc((size_t)hidden * sizeof(float));
        float *gw = (float *)malloc((size_t)hidden * sizeof(float));
        float *bg = (float *)malloc((size_t)hidden * sizeof(float));
        float *rg = (float *)malloc((size_t)hidden * sizeof(float));
        float *norm_ref = (float *)malloc((size_t)hidden * sizeof(float));
        float *ref = (float *)malloc((size_t)hidden * sizeof(float));
        float *got = (float *)malloc((size_t)hidden * sizeof(float));
        CHECK(x && w && res && gw && bg && rg && norm_ref && ref && got);

        fill_f32_range(x, (size_t)hidden, -2.0f, 2.0f);
        fill_f32_range(w, (size_t)hidden, 0.5f, 1.5f);
        fill_f32_range(res, (size_t)hidden, -2.0f, 2.0f);
        fill_f32_range(gw, (size_t)hidden, -2.0f, 2.0f);

        CHECK(tpu_precompute_residual_gate((coax_v_f32){gw, hidden}, (coax_v_f32){bg, hidden}, (coax_v_f32){rg, hidden}));
        CHECK(er_rms_norm((coax_v_f32){x, hidden}, (coax_v_f32){w, hidden}, (coax_v_f32){norm_ref, hidden}));
        CHECK(er_residual_gate((coax_v_f32){norm_ref, hidden}, (coax_v_f32){res, hidden}, (coax_v_f32){gw, hidden}, (coax_v_f32){ref, hidden}));

        int64_t d2[2] = {1, hidden};
        int64_t d1[1] = {hidden};
        PtBuffer bx = NULL, bw = NULL, bres = NULL, bbg = NULL, brg = NULL;
        CHECK(pt_upload_buffer(0, x, PJRT_Buffer_Type_F32, d2, 2, &bx) == PT_OK);
        CHECK(pt_upload_buffer(0, w, PJRT_Buffer_Type_F32, d1, 1, &bw) == PT_OK);
        CHECK(pt_upload_buffer(0, res, PJRT_Buffer_Type_F32, d2, 2, &bres) == PT_OK);
        CHECK(pt_upload_buffer(0, bg, PJRT_Buffer_Type_F32, d1, 1, &bbg) == PT_OK);
        CHECK(pt_upload_buffer(0, rg, PJRT_Buffer_Type_F32, d1, 1, &brg) == PT_OK);

        PtBuffer args[5] = {bx, bw, bres, bbg, brg};
        PtBuffer const *al[1] = {args};
        PtBuffer out[1] = {NULL};
        PtBuffer *ol[1] = {out};
        double exec_s = 0.0;
        CHECK(pt_execute(exec, 1, 5, al, 1, ol, NULL, 0, 10, &exec_s) == PT_OK);
        CHECK(pt_download_buffer(out[0], got, (size_t)hidden * sizeof(float)) == PT_OK);

        float md = max_abs_diff_f32(got, ref, (size_t)hidden, NULL);
        printf("[PASS] Gate 2 (F32 RMSNorm+ResidualGate H=%lld): compile=%.3fs exec=%.3fms max_abs_diff=%.2e (threshold <= 1e-4)\n",
               (long long)hidden, compile_s, exec_s * 1e3, (double)md);
        CHECK(md <= 1e-4f);

        CHECK(pt_buffer_destroy(out[0]) == PT_OK);
        CHECK(pt_buffer_destroy(bx) == PT_OK);
        CHECK(pt_buffer_destroy(bw) == PT_OK);
        CHECK(pt_buffer_destroy(bres) == PT_OK);
        CHECK(pt_buffer_destroy(bbg) == PT_OK);
        CHECK(pt_buffer_destroy(brg) == PT_OK);
        CHECK(pt_executable_destroy(exec) == PT_OK);
        free(x); free(w); free(res); free(gw); free(bg); free(rg); free(norm_ref); free(ref); free(got);
    }

    /* ---- Gate 3: MXFP4 Nibble-Unpack + UE8M0 Scale Decode ([512, 8192]) ---- */
    {
        const int64_t rows = 512;
        const int64_t cols = hidden;
        uint8_t mlir[8192];
        coax_t_TpuEmitResult er = tpu_shlo_emit_mxfp4_unpack_module((coax_v_u8){mlir, (int64_t)sizeof mlir}, rows, cols);
        CHECK(er.status == COAX_TpuEmitStatus_ok);

        PtExecutable exec = NULL;
        double compile_s = 0.0;
        CHECK(pt_compile_mlir_pmap((const char *)mlir, (size_t)er.written, 1, &exec, &compile_s) == PT_OK);

        size_t pn = (size_t)rows * (size_t)(cols / 2);
        size_t sn = (size_t)rows * (size_t)(cols / 32);
        size_t on = (size_t)rows * (size_t)cols;
        uint8_t *packed = (uint8_t *)malloc(pn);
        uint8_t *scales = (uint8_t *)malloc(sn);
        uint16_t *ref_bf = (uint16_t *)malloc(on * sizeof(uint16_t));
        uint16_t *got_bf = (uint16_t *)malloc(on * sizeof(uint16_t));
        CHECK(packed && scales && ref_bf && got_bf);

        fill_mxfp4(packed, pn, scales, sn, 118, 16);
        cpu_mxfp4_unpack_bf16(rows, cols, packed, scales, ref_bf);

        int64_t dp[2] = {rows, cols / 2};
        int64_t ds[2] = {rows, cols / 32};
        PtBuffer bp = NULL, bs = NULL;
        CHECK(pt_upload_buffer(0, packed, PJRT_Buffer_Type_U8, dp, 2, &bp) == PT_OK);
        CHECK(pt_upload_buffer(0, scales, PJRT_Buffer_Type_U8, ds, 2, &bs) == PT_OK);

        PtBuffer args[2] = {bp, bs};
        PtBuffer const *al[1] = {args};
        PtBuffer out[1] = {NULL};
        PtBuffer *ol[1] = {out};
        double exec_s = 0.0;
        CHECK(pt_execute(exec, 1, 2, al, 1, ol, NULL, 0, 20, &exec_s) == PT_OK);
        CHECK(pt_download_buffer(out[0], got_bf, on * sizeof(uint16_t)) == PT_OK);

        float md = 0.0f;
        size_t mismatches = 0;
        for (size_t i = 0; i < on; i++) {
            float a = bf16_to_f32(got_bf[i]);
            float b = bf16_to_f32(ref_bf[i]);
            float d = fabsf(a - b);
            if (d > md) md = d;
            if (got_bf[i] != ref_bf[i] && !(a == 0.0f && b == 0.0f)) mismatches++;
        }
        printf("[PASS] Gate 3 (MXFP4 unpack [%lldx%lld] -> bf16): compile=%.3fs exec=%.3fms max_abs_diff=%.2e bit_mismatches=%zu\n",
               (long long)rows, (long long)cols, compile_s, exec_s * 1e3, (double)md, mismatches);
        CHECK(md <= 1e-4f);

        CHECK(pt_buffer_destroy(out[0]) == PT_OK);
        CHECK(pt_buffer_destroy(bp) == PT_OK);
        CHECK(pt_buffer_destroy(bs) == PT_OK);
        CHECK(pt_executable_destroy(exec) == PT_OK);
        free(packed); free(scales); free(ref_bf); free(got_bf);
    }

    /* ---- Gate 4: Ergo Layer 0 Dense Forward Pass (Exact 1.1T dims, TP=1) ---- */
    {
        coax_t_TpuErgoEmitConfig cfg = {
            .batch = 1, .hidden = hidden, .q_heads = q_heads, .kv_heads = kv_heads,
            .head_dim = head_dim, .dense_inter = dense_inter, .moe_inter = moe_inter,
            .shared_inter = shared_inter, .experts = experts, .top_k = 8, .tp_ways = 1
        };
        uint8_t mlir[32768];
        coax_t_TpuEmitResult er = tpu_shlo_emit_ergo_dense_module((coax_v_u8){mlir, (int64_t)sizeof mlir}, cfg);
        CHECK(er.status == COAX_TpuEmitStatus_ok);

        PtExecutable exec = NULL;
        double compile_s = 0.0;
        CHECK(pt_compile_mlir_pmap((const char *)mlir, (size_t)er.written, 1, &exec, &compile_s) == PT_OK);

        int64_t q_dim = q_heads * head_dim;
        float *x = (float *)malloc((size_t)hidden * sizeof(float));
        float *attn_norm = (float *)malloc((size_t)hidden * sizeof(float));
        uint16_t *wq = (uint16_t *)malloc((size_t)q_dim * (size_t)hidden * sizeof(uint16_t));
        uint16_t *wo = (uint16_t *)malloc((size_t)hidden * (size_t)q_dim * sizeof(uint16_t));
        float *post_attn = (float *)malloc((size_t)hidden * sizeof(float));
        float *attn_gw = (float *)malloc((size_t)hidden * sizeof(float));
        float *attn_bg = (float *)malloc((size_t)hidden * sizeof(float));
        float *attn_rg = (float *)malloc((size_t)hidden * sizeof(float));
        float *ffn_norm = (float *)malloc((size_t)hidden * sizeof(float));
        uint16_t *w_up = (uint16_t *)malloc((size_t)dense_inter * (size_t)hidden * sizeof(uint16_t));
        uint16_t *w_dn = (uint16_t *)malloc((size_t)hidden * (size_t)dense_inter * sizeof(uint16_t));
        float *post_ffn = (float *)malloc((size_t)hidden * sizeof(float));
        float *ffn_gw = (float *)malloc((size_t)hidden * sizeof(float));
        float *ffn_bg = (float *)malloc((size_t)hidden * sizeof(float));
        float *ffn_rg = (float *)malloc((size_t)hidden * sizeof(float));
        float *got = (float *)malloc((size_t)hidden * sizeof(float));
        CHECK(x && attn_norm && wq && wo && post_attn && attn_gw && attn_bg && attn_rg &&
              ffn_norm && w_up && w_dn && post_ffn && ffn_gw && ffn_bg && ffn_rg && got);

        fill_f32_range(x, (size_t)hidden, -1.5f, 1.5f);
        fill_f32_range(attn_norm, (size_t)hidden, 0.8f, 1.2f);
        fill_bf16_scaled(wq, (size_t)q_dim * (size_t)hidden, 1.0f / sqrtf((float)hidden));
        fill_bf16_scaled(wo, (size_t)hidden * (size_t)q_dim, 1.0f / sqrtf((float)q_dim));
        fill_f32_range(post_attn, (size_t)hidden, 0.8f, 1.2f);
        fill_f32_range(attn_gw, (size_t)hidden, -1.0f, 1.0f);
        fill_f32_range(ffn_norm, (size_t)hidden, 0.8f, 1.2f);
        fill_bf16_scaled(w_up, (size_t)dense_inter * (size_t)hidden, 1.0f / sqrtf((float)hidden));
        fill_bf16_scaled(w_dn, (size_t)hidden * (size_t)dense_inter, 1.0f / sqrtf((float)dense_inter));
        fill_f32_range(post_ffn, (size_t)hidden, 0.8f, 1.2f);
        fill_f32_range(ffn_gw, (size_t)hidden, -1.0f, 1.0f);

        CHECK(tpu_precompute_residual_gate((coax_v_f32){attn_gw, hidden}, (coax_v_f32){attn_bg, hidden}, (coax_v_f32){attn_rg, hidden}));
        CHECK(tpu_precompute_residual_gate((coax_v_f32){ffn_gw, hidden}, (coax_v_f32){ffn_bg, hidden}, (coax_v_f32){ffn_rg, hidden}));

        /* Pure C/Coax F32 CPU reference oracle */
        float *t_norm = (float *)malloc((size_t)hidden * sizeof(float));
        float *t_q = (float *)malloc((size_t)q_dim * sizeof(float));
        float *t_o = (float *)malloc((size_t)hidden * sizeof(float));
        float *t_h1 = (float *)malloc((size_t)hidden * sizeof(float));
        float *t_up = (float *)malloc((size_t)dense_inter * sizeof(float));
        float *t_dn = (float *)malloc((size_t)hidden * sizeof(float));
        float *ref = (float *)malloc((size_t)hidden * sizeof(float));
        CHECK(t_norm && t_q && t_o && t_h1 && t_up && t_dn && ref);

        CHECK(er_rms_norm((coax_v_f32){x, hidden}, (coax_v_f32){attn_norm, hidden}, (coax_v_f32){t_norm, hidden}));
        cpu_bf16_matvec(q_dim, hidden, wq, t_norm, t_q);
        cpu_bf16_matvec(hidden, q_dim, wo, t_q, t_o);
        CHECK(er_rms_norm((coax_v_f32){t_o, hidden}, (coax_v_f32){post_attn, hidden}, (coax_v_f32){t_norm, hidden}));
        CHECK(er_residual_gate((coax_v_f32){t_norm, hidden}, (coax_v_f32){x, hidden}, (coax_v_f32){attn_gw, hidden}, (coax_v_f32){t_h1, hidden}));

        CHECK(er_rms_norm((coax_v_f32){t_h1, hidden}, (coax_v_f32){ffn_norm, hidden}, (coax_v_f32){t_norm, hidden}));
        cpu_bf16_matvec(dense_inter, hidden, w_up, t_norm, t_up);
        for (int64_t i = 0; i < dense_inter; i++) t_up[i] = t_up[i] > 0.0f ? t_up[i] * t_up[i] : 0.0f;
        cpu_bf16_matvec(hidden, dense_inter, w_dn, t_up, t_dn);
        CHECK(er_rms_norm((coax_v_f32){t_dn, hidden}, (coax_v_f32){post_ffn, hidden}, (coax_v_f32){t_norm, hidden}));
        CHECK(er_residual_gate((coax_v_f32){t_norm, hidden}, (coax_v_f32){t_h1, hidden}, (coax_v_f32){ffn_gw, hidden}, (coax_v_f32){ref, hidden}));

        /* Upload all 13 tensors to TPU HBM */
        int64_t d_bh[2] = {1, hidden};
        int64_t d_h[1] = {hidden};
        int64_t d_qh[2] = {q_dim, hidden};
        int64_t d_hq[2] = {hidden, q_dim};
        int64_t d_dh[2] = {dense_inter, hidden};
        int64_t d_hd[2] = {hidden, dense_inter};

        PtBuffer args[13];
        memset(args, 0, sizeof args);
        CHECK(pt_upload_buffer(0, x, PJRT_Buffer_Type_F32, d_bh, 2, &args[0]) == PT_OK);
        CHECK(pt_upload_buffer(0, attn_norm, PJRT_Buffer_Type_F32, d_h, 1, &args[1]) == PT_OK);
        CHECK(pt_upload_buffer(0, wq, PJRT_Buffer_Type_BF16, d_qh, 2, &args[2]) == PT_OK);
        CHECK(pt_upload_buffer(0, wo, PJRT_Buffer_Type_BF16, d_hq, 2, &args[3]) == PT_OK);
        CHECK(pt_upload_buffer(0, post_attn, PJRT_Buffer_Type_F32, d_h, 1, &args[4]) == PT_OK);
        CHECK(pt_upload_buffer(0, attn_bg, PJRT_Buffer_Type_F32, d_h, 1, &args[5]) == PT_OK);
        CHECK(pt_upload_buffer(0, attn_rg, PJRT_Buffer_Type_F32, d_h, 1, &args[6]) == PT_OK);
        CHECK(pt_upload_buffer(0, ffn_norm, PJRT_Buffer_Type_F32, d_h, 1, &args[7]) == PT_OK);
        CHECK(pt_upload_buffer(0, w_up, PJRT_Buffer_Type_BF16, d_dh, 2, &args[8]) == PT_OK);
        CHECK(pt_upload_buffer(0, w_dn, PJRT_Buffer_Type_BF16, d_hd, 2, &args[9]) == PT_OK);
        CHECK(pt_upload_buffer(0, post_ffn, PJRT_Buffer_Type_F32, d_h, 1, &args[10]) == PT_OK);
        CHECK(pt_upload_buffer(0, ffn_bg, PJRT_Buffer_Type_F32, d_h, 1, &args[11]) == PT_OK);
        CHECK(pt_upload_buffer(0, ffn_rg, PJRT_Buffer_Type_F32, d_h, 1, &args[12]) == PT_OK);

        PtBuffer const *al[1] = {args};
        PtBuffer out[1] = {NULL};
        PtBuffer *ol[1] = {out};
        double times[8];
        double cold_s = 0.0;
        for (int s = 0; s < warmup_steps; s++) {
            double dt = 0.0;
            CHECK(pt_execute(exec, 1, 13, al, 1, ol, NULL, 0, 30 + s, &dt) == PT_OK);
            if (s == 0) {
                cold_s = dt;
                CHECK(pt_download_buffer(out[0], got, (size_t)hidden * sizeof(float)) == PT_OK);
            }
            CHECK(pt_buffer_destroy(out[0]) == PT_OK);
            out[0] = NULL;
            times[s] = dt;
        }
        qsort(times, (size_t)warmup_steps, sizeof(double), cmp_double);
        double med_s = times[warmup_steps / 2];

        size_t worst_i = 0;
        float md = max_abs_diff_f32(got, ref, (size_t)hidden, &worst_i);
        printf("[PASS] Gate 4 (Ergo Layer 0 Dense H=%lld D=%lld, %.2f GiB): compile=%.3fs cold=%.3fms median=%.3fms max_abs_diff=%.2e (at %zu: got=%.5f ref=%.5f, threshold <= 1e-2)\n",
               (long long)hidden, (long long)dense_inter,
               (double)l0_bytes / (1024.0 * 1024.0 * 1024.0),
               compile_s, cold_s * 1e3, med_s * 1e3, (double)md, worst_i, (double)got[worst_i], (double)ref[worst_i]);
        CHECK(md <= 1e-2f);

        for (int i = 0; i < 13; i++) CHECK(pt_buffer_destroy(args[i]) == PT_OK);
        CHECK(pt_executable_destroy(exec) == PT_OK);
        free(x); free(attn_norm); free(wq); free(wo); free(post_attn); free(attn_gw); free(attn_bg); free(attn_rg);
        free(ffn_norm); free(w_up); free(w_dn); free(post_ffn); free(ffn_gw); free(ffn_bg); free(ffn_rg); free(got);
        free(t_norm); free(t_q); free(t_o); free(t_h1); free(t_up); free(t_dn); free(ref);
    }

    /* ---- Gate 5: Ergo Layer 1 MoE Forward Pass (256 MXFP4 Experts + BF16 Shared, Exact 1.1T dims) ---- */
    {
        coax_t_TpuErgoEmitConfig cfg = {
            .batch = 1, .hidden = hidden, .q_heads = q_heads, .kv_heads = kv_heads,
            .head_dim = head_dim, .dense_inter = dense_inter, .moe_inter = moe_inter,
            .shared_inter = shared_inter, .experts = experts, .top_k = 8, .tp_ways = 1
        };
        uint8_t mlir[32768];
        coax_t_TpuEmitResult er = tpu_shlo_emit_ergo_moe_module((coax_v_u8){mlir, (int64_t)sizeof mlir}, cfg);
        CHECK(er.status == COAX_TpuEmitStatus_ok);

        PtExecutable exec = NULL;
        double compile_s = 0.0;
        CHECK(pt_compile_mlir_pmap((const char *)mlir, (size_t)er.written, 1, &exec, &compile_s) == PT_OK);

        int32_t active_e = (int32_t)(experts > 7 ? 7 : 0);
        size_t up_p_e = (size_t)moe_inter * (size_t)(hidden / 2);
        size_t up_s_e = (size_t)moe_inter * (size_t)(hidden / 32);
        size_t dn_p_e = (size_t)hidden * (size_t)(moe_inter / 2);
        size_t dn_s_e = (size_t)hidden * (size_t)(moe_inter / 32);

        float *x = (float *)malloc((size_t)hidden * sizeof(float));
        float *ffn_norm = (float *)malloc((size_t)hidden * sizeof(float));
        uint16_t *router_w = (uint16_t *)malloc((size_t)experts * (size_t)hidden * sizeof(uint16_t));
        float *router_b = (float *)malloc((size_t)experts * sizeof(float));
        uint8_t *up_p = (uint8_t *)calloc((size_t)experts, up_p_e);
        uint8_t *up_s = (uint8_t *)calloc((size_t)experts, up_s_e);
        uint8_t *dn_p = (uint8_t *)calloc((size_t)experts, dn_p_e);
        uint8_t *dn_s = (uint8_t *)calloc((size_t)experts, dn_s_e);
        float *exp_norm = (float *)malloc((size_t)hidden * sizeof(float));
        uint16_t *sh_up = (uint16_t *)malloc((size_t)shared_inter * (size_t)hidden * sizeof(uint16_t));
        uint16_t *sh_dn = (uint16_t *)malloc((size_t)hidden * (size_t)shared_inter * sizeof(uint16_t));
        float *sh_norm = (float *)malloc((size_t)hidden * sizeof(float));
        float *post_ffn = (float *)malloc((size_t)hidden * sizeof(float));
        float *ffn_gw = (float *)malloc((size_t)hidden * sizeof(float));
        float *ffn_bg = (float *)malloc((size_t)hidden * sizeof(float));
        float *ffn_rg = (float *)malloc((size_t)hidden * sizeof(float));
        float *got = (float *)malloc((size_t)hidden * sizeof(float));
        CHECK(x && ffn_norm && router_w && router_b && up_p && up_s && dn_p && dn_s &&
              exp_norm && sh_up && sh_dn && sh_norm && post_ffn && ffn_gw && ffn_bg && ffn_rg && got);

        fill_f32_range(x, (size_t)hidden, -1.5f, 1.5f);
        fill_f32_range(ffn_norm, (size_t)hidden, 0.8f, 1.2f);
        fill_bf16_scaled(router_w, (size_t)experts * (size_t)hidden, 1.0f / sqrtf((float)hidden));
        fill_f32_range(router_b, (size_t)experts, -0.2f, 0.2f);
        /* Populate active expert + neighbor experts with realistic MXFP4 patterns (scales 2^-9..2^-6). */
        fill_mxfp4(up_p + (size_t)active_e * up_p_e, up_p_e,
                   up_s + (size_t)active_e * up_s_e, up_s_e, 118, 4);
        fill_mxfp4(dn_p + (size_t)active_e * dn_p_e, dn_p_e,
                   dn_s + (size_t)active_e * dn_s_e, dn_s_e, 118, 4);
        fill_f32_range(exp_norm, (size_t)hidden, 0.8f, 1.2f);
        fill_bf16_scaled(sh_up, (size_t)shared_inter * (size_t)hidden, 1.0f / sqrtf((float)hidden));
        fill_bf16_scaled(sh_dn, (size_t)hidden * (size_t)shared_inter, 1.0f / sqrtf((float)shared_inter));
        fill_f32_range(sh_norm, (size_t)hidden, 0.8f, 1.2f);
        fill_f32_range(post_ffn, (size_t)hidden, 0.8f, 1.2f);
        fill_f32_range(ffn_gw, (size_t)hidden, -1.0f, 1.0f);
        CHECK(tpu_precompute_residual_gate((coax_v_f32){ffn_gw, hidden}, (coax_v_f32){ffn_bg, hidden}, (coax_v_f32){ffn_rg, hidden}));

        /* Pure C/Coax CPU F32 reference oracle for Layer 1 MoE */
        float *n_ffn = (float *)malloc((size_t)hidden * sizeof(float));
        float *r_log = (float *)malloc((size_t)experts * sizeof(float));
        float *e_mid = (float *)malloc((size_t)moe_inter * sizeof(float));
        float *e_dn = (float *)malloc((size_t)hidden * sizeof(float));
        float *e_out = (float *)malloc((size_t)hidden * sizeof(float));
        float *sh_mid = (float *)malloc((size_t)shared_inter * sizeof(float));
        float *sh_dn_v = (float *)malloc((size_t)hidden * sizeof(float));
        float *sh_out = (float *)malloc((size_t)hidden * sizeof(float));
        float *comb = (float *)malloc((size_t)hidden * sizeof(float));
        float *post = (float *)malloc((size_t)hidden * sizeof(float));
        float *ref = (float *)malloc((size_t)hidden * sizeof(float));
        CHECK(n_ffn && r_log && e_mid && e_dn && e_out && sh_mid && sh_dn_v && sh_out && comb && post && ref);

        CHECK(er_rms_norm((coax_v_f32){x, hidden}, (coax_v_f32){ffn_norm, hidden}, (coax_v_f32){n_ffn, hidden}));
        cpu_bf16_matvec(experts, hidden, router_w, n_ffn, r_log);
        double sig_e = 1.0 / (1.0 + exp(-(double)r_log[active_e]));

        cpu_mxfp4_matvec(moe_inter, hidden,
                         up_p + (size_t)active_e * up_p_e,
                         up_s + (size_t)active_e * up_s_e, n_ffn, e_mid);
        for (int64_t i = 0; i < moe_inter; i++) e_mid[i] = e_mid[i] > 0.0f ? e_mid[i] * e_mid[i] : 0.0f;
        cpu_mxfp4_matvec(hidden, moe_inter,
                         dn_p + (size_t)active_e * dn_p_e,
                         dn_s + (size_t)active_e * dn_s_e, e_mid, e_dn);
        CHECK(er_rms_norm((coax_v_f32){e_dn, hidden}, (coax_v_f32){exp_norm, hidden}, (coax_v_f32){e_out, hidden}));
        for (int64_t i = 0; i < hidden; i++) e_out[i] = (float)((double)e_out[i] * sig_e);

        cpu_bf16_matvec(shared_inter, hidden, sh_up, n_ffn, sh_mid);
        for (int64_t i = 0; i < shared_inter; i++) sh_mid[i] = sh_mid[i] > 0.0f ? sh_mid[i] * sh_mid[i] : 0.0f;
        cpu_bf16_matvec(hidden, shared_inter, sh_dn, sh_mid, sh_dn_v);
        CHECK(er_rms_norm((coax_v_f32){sh_dn_v, hidden}, (coax_v_f32){sh_norm, hidden}, (coax_v_f32){sh_out, hidden}));

        for (int64_t i = 0; i < hidden; i++) comb[i] = e_out[i] + sh_out[i];
        CHECK(er_rms_norm((coax_v_f32){comb, hidden}, (coax_v_f32){post_ffn, hidden}, (coax_v_f32){post, hidden}));
        CHECK(er_residual_gate((coax_v_f32){post, hidden}, (coax_v_f32){x, hidden}, (coax_v_f32){ffn_gw, hidden}, (coax_v_f32){ref, hidden}));

        /* Upload all 16 tensors to TPU HBM (full 256-expert MXFP4 buffers!) */
        int64_t d_bh[2] = {1, hidden};
        int64_t d_h[1] = {hidden};
        int64_t d_eh[2] = {experts, hidden};
        int64_t d_e[1] = {experts};
        int64_t d_up_p[3] = {experts, moe_inter, hidden / 2};
        int64_t d_up_s[3] = {experts, moe_inter, hidden / 32};
        int64_t d_dn_p[3] = {experts, hidden, moe_inter / 2};
        int64_t d_dn_s[3] = {experts, hidden, moe_inter / 32};
        int64_t d_su[2] = {shared_inter, hidden};
        int64_t d_sd[2] = {hidden, shared_inter};

        PtBuffer args[16];
        memset(args, 0, sizeof args);
        double up_t0 = pt_seconds();
        CHECK(pt_upload_buffer(0, x, PJRT_Buffer_Type_F32, d_bh, 2, &args[0]) == PT_OK);
        CHECK(pt_upload_buffer(0, ffn_norm, PJRT_Buffer_Type_F32, d_h, 1, &args[1]) == PT_OK);
        CHECK(pt_upload_buffer(0, router_w, PJRT_Buffer_Type_BF16, d_eh, 2, &args[2]) == PT_OK);
        CHECK(pt_upload_buffer(0, router_b, PJRT_Buffer_Type_F32, d_e, 1, &args[3]) == PT_OK);
        CHECK(pt_upload_buffer(0, &active_e, PJRT_Buffer_Type_S32, NULL, 0, &args[4]) == PT_OK);
        CHECK(pt_upload_buffer(0, up_p, PJRT_Buffer_Type_U8, d_up_p, 3, &args[5]) == PT_OK);
        CHECK(pt_upload_buffer(0, up_s, PJRT_Buffer_Type_U8, d_up_s, 3, &args[6]) == PT_OK);
        CHECK(pt_upload_buffer(0, dn_p, PJRT_Buffer_Type_U8, d_dn_p, 3, &args[7]) == PT_OK);
        CHECK(pt_upload_buffer(0, dn_s, PJRT_Buffer_Type_U8, d_dn_s, 3, &args[8]) == PT_OK);
        CHECK(pt_upload_buffer(0, exp_norm, PJRT_Buffer_Type_F32, d_h, 1, &args[9]) == PT_OK);
        CHECK(pt_upload_buffer(0, sh_up, PJRT_Buffer_Type_BF16, d_su, 2, &args[10]) == PT_OK);
        CHECK(pt_upload_buffer(0, sh_dn, PJRT_Buffer_Type_BF16, d_sd, 2, &args[11]) == PT_OK);
        CHECK(pt_upload_buffer(0, sh_norm, PJRT_Buffer_Type_F32, d_h, 1, &args[12]) == PT_OK);
        CHECK(pt_upload_buffer(0, post_ffn, PJRT_Buffer_Type_F32, d_h, 1, &args[13]) == PT_OK);
        CHECK(pt_upload_buffer(0, ffn_bg, PJRT_Buffer_Type_F32, d_h, 1, &args[14]) == PT_OK);
        CHECK(pt_upload_buffer(0, ffn_rg, PJRT_Buffer_Type_F32, d_h, 1, &args[15]) == PT_OK);
        double upload_s = pt_seconds() - up_t0;

        PtMemoryStats ms_peak;
        if (pt_device_memory_stats_full(0, &ms_peak) == PT_OK && ms_peak.available) {
            printf("HBM after Layer 1 MoE upload: in_use=%.2f GiB / limit=%.2f GiB (upload=%.2fs, %.2f GB/s)\n",
                   (double)ms_peak.bytes_in_use / (1024.0 * 1024.0 * 1024.0),
                   (double)ms_peak.bytes_limit / (1024.0 * 1024.0 * 1024.0),
                   upload_s, ((double)l1_bytes / 1e9) / (upload_s > 1e-6 ? upload_s : 1e-6));
        }

        PtBuffer const *al[1] = {args};
        PtBuffer out[1] = {NULL};
        PtBuffer *ol[1] = {out};
        double times[8];
        double cold_s = 0.0;
        for (int s = 0; s < warmup_steps; s++) {
            double dt = 0.0;
            CHECK(pt_execute(exec, 1, 16, al, 1, ol, NULL, 0, 50 + s, &dt) == PT_OK);
            if (s == 0) {
                cold_s = dt;
                CHECK(pt_download_buffer(out[0], got, (size_t)hidden * sizeof(float)) == PT_OK);
            }
            CHECK(pt_buffer_destroy(out[0]) == PT_OK);
            out[0] = NULL;
            times[s] = dt;
        }
        qsort(times, (size_t)warmup_steps, sizeof(double), cmp_double);
        double med_s = times[warmup_steps / 2];

        size_t worst_i = 0;
        float md = max_abs_diff_f32(got, ref, (size_t)hidden, &worst_i);
        printf("[PASS] Gate 5 (Ergo Layer 1 MoE E=%lld H=%lld M=%lld S=%lld, %.2f GiB): compile=%.3fs cold=%.3fms median=%.3fms max_abs_diff=%.2e (at %zu: got=%.5f ref=%.5f, threshold <= 1e-2)\n",
               (long long)experts, (long long)hidden, (long long)moe_inter, (long long)shared_inter,
               (double)l1_bytes / (1024.0 * 1024.0 * 1024.0),
               compile_s, cold_s * 1e3, med_s * 1e3, (double)md, worst_i, (double)got[worst_i], (double)ref[worst_i]);
        CHECK(md <= 1e-2f);

        /* Negative control: switching active_e to an unpopulated expert must diverge cleanly. */
        if (experts > 1) {
            int32_t alt_e = (active_e == 0) ? 1 : 0;
            PtBuffer b_alt = NULL;
            CHECK(pt_upload_buffer(0, &alt_e, PJRT_Buffer_Type_S32, NULL, 0, &b_alt) == PT_OK);
            PtBuffer saved_e = args[4];
            args[4] = b_alt;
            CHECK(pt_execute(exec, 1, 16, al, 1, ol, NULL, 0, 99, NULL) == PT_OK);
            float *got_alt = (float *)malloc((size_t)hidden * sizeof(float));
            CHECK(got_alt != NULL);
            CHECK(pt_download_buffer(out[0], got_alt, (size_t)hidden * sizeof(float)) == PT_OK);
            float neg_md = max_abs_diff_f32(got_alt, ref, (size_t)hidden, NULL);
            printf("[PASS] Gate 5 negative control (active_e=%d vs %d): max_abs_diff=%.4f (must be > 0.1)\n",
                   alt_e, active_e, (double)neg_md);
            CHECK(neg_md > 0.1f);
            free(got_alt);
            CHECK(pt_buffer_destroy(out[0]) == PT_OK);
            out[0] = NULL;
            CHECK(pt_buffer_destroy(b_alt) == PT_OK);
            args[4] = saved_e;
        }

        for (int i = 0; i < 16; i++) CHECK(pt_buffer_destroy(args[i]) == PT_OK);
        CHECK(pt_executable_destroy(exec) == PT_OK);
        free(x); free(ffn_norm); free(router_w); free(router_b); free(up_p); free(up_s); free(dn_p); free(dn_s);
        free(exp_norm); free(sh_up); free(sh_dn); free(sh_norm); free(post_ffn); free(ffn_gw); free(ffn_bg); free(ffn_rg); free(got);
        free(n_ffn); free(r_log); free(e_mid); free(e_dn); free(e_out); free(sh_mid); free(sh_dn_v); free(sh_out); free(comb); free(post); free(ref);
    }

    CHECK(pt_close() == PT_OK);
    printf("=== ALL 5 MILESTONE 1 LIVE CLOUD TPU GATES PASSED ===\n");
    return 0;
}
