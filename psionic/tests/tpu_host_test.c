/* Firm reason: 5 (C11 unit/smoke test for psionic/platform/tpu-host.{h,c} and
   Coax-emitted StableHLO MLIR from psionic/lib/tpu/stablehlo.coax: verifies
   PT_ABSENT refusal when libtpu.so is missing, ABI mismatch refusals, and full
   dlopen -> GetPjrtApi -> Compile(StableHLO) -> Serialize -> DeserializeAndLoad
   -> Execute -> ToHostBuffer against a mock PJRT shared library). */
#define _POSIX_C_SOURCE 200809L
#include "tpu-host.h"
#include "tpu-coax.h"

#include <math.h>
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

int main(int argc, char **argv) {
    if (argc != 2 || !argv[1][0]) {
        fprintf(stderr, "usage: %s <path-to-mock-pjrt-library>\n", argv[0]);
        return 2;
    }
    const char *mock_lib = argv[1];

    /* 1. Missing libtpu.so -> PT_ABSENT, zero silent CPU fallback. */
    unsetenv("OA_MOCK_PJRT_BAD_ABI");
    CHECK(setenv("OA_LIBTPU_PATH", "/nonexistent/psionic_missing_libtpu.so", 1) == 0);
    PtDeviceInfo info;
    CHECK(pt_open(&info) == PT_ABSENT);
    CHECK(pt_addressable_device_count() == 0);
    CHECK(strstr(pt_log(), "OA_LIBTPU_PATH") != NULL);

    PtExecutable dummy_exec = NULL;
    PtBuffer dummy_buf = NULL;
    float dummy_vals[4] = {1.0f, 2.0f, 3.0f, 4.0f};
    int64_t dims4[1] = {4};
    uint8_t *ser_bytes = NULL;
    size_t ser_len = 0;
    CHECK(pt_compile_mlir("module @x {}", 12, NULL, 0, &dummy_exec, NULL) == PT_ABSENT);
    CHECK(pt_upload_buffer(0, dummy_vals, PJRT_Buffer_Type_F32, dims4, 1, &dummy_buf) == PT_ABSENT);
    CHECK(pt_execute((PtExecutable)(uintptr_t)1, 1, 0, NULL, 0, NULL, NULL, 0, 0, NULL) == PT_ABSENT);
    CHECK(pt_executable_serialize((PtExecutable)(uintptr_t)1, &ser_bytes, &ser_len) == PT_ABSENT);
    CHECK(pt_executable_deserialize_and_load((const uint8_t *)"x", 1, &dummy_exec, NULL) == PT_ABSENT);

    /* Default search path on hosts without /lib/libtpu.so also returns PT_ABSENT. */
    unsetenv("OA_LIBTPU_PATH");
    unsetenv("TPU_LIBRARY_PATH");
    if (pt_open(&info) == PT_OK) {
        /* If running on an actual Cloud TPU VM with /lib/libtpu.so installed, close cleanly. */
        CHECK(pt_close() == PT_OK);
    } else {
        CHECK(pt_addressable_device_count() == 0);
    }

    /* 2. ABI mismatch and zero-device refusals against mock PJRT library. */
    CHECK(setenv("OA_LIBTPU_PATH", mock_lib, 1) == 0);
    CHECK(setenv("OA_MOCK_PJRT_BAD_ABI", "major", 1) == 0);
    CHECK(pt_open(&info) == PT_ABI);
    CHECK(strstr(pt_log(), "major version") != NULL);

    CHECK(setenv("OA_MOCK_PJRT_BAD_ABI", "size", 1) == 0);
    CHECK(pt_open(&info) == PT_ABI);
    CHECK(strstr(pt_log(), "struct_size") != NULL);

    CHECK(setenv("OA_MOCK_PJRT_BAD_ABI", "no_devices", 1) == 0);
    CHECK(pt_open(&info) == PT_ABSENT);
    CHECK(strstr(pt_log(), "no addressable") != NULL);

    /* 3. Full PJRT lifecycle with Coax-emitted StableHLO MLIR. */
    unsetenv("OA_MOCK_PJRT_BAD_ABI");
    CHECK(pt_open(&info) == PT_OK);
    CHECK(info.api_major == 0 && info.api_minor == 120);
    CHECK(info.num_devices == 4 && info.num_addressable_devices == 4);
    CHECK(pt_addressable_device_count() == 4);
    CHECK(strcmp(info.platform_name, "tpu") == 0);
    CHECK(strcmp(info.device_kind, "TPU v7x (mock)") == 0);

    /* Coax #authority admission check via C ABI: Ergo 1.1T on v7x-4 fits under 90% HBM. */
    coax_t_TpuAdmitRequest req;
    memset(&req, 0, sizeof req);
    req.topology.chip = COAX_TpuChip_v7x;
    req.topology.chips = 4;
    req.topology.hosts = 1;
    req.topology.mesh.tp_ways = 4;
    req.topology.mesh.pp_ways = 1;
    req.topology.mesh.dp_ways = 1;
    req.shape = tpu_ergo_shape();
    req.model_weight_bytes = 625993710592LL;
    req.kv_budget_bytes = 40000000000LL;
    req.dspark_bytes = 6480000000LL;
    req.dspark_sharded = false;
    req.xla_scratch_bytes = 8000000000LL;
    coax_t_TpuAdmitPlan plan = tpu_admit(req);
    CHECK(plan.status == COAX_TpuAdmitStatus_ok);
    CHECK(plan.q_heads_per_chip == 16 && plan.kv_heads_per_chip == 2);

    /* Emit full 1-layer Ergo dense + MoE StableHLO MLIR from Coax and compile + round-trip serialize. */
    uint8_t ergo_mlir[32768];
    coax_t_TpuErgoEmitConfig ecfg = {
        .batch = 1, .hidden = 8192, .q_heads = 64, .kv_heads = 8, .head_dim = 128,
        .dense_inter = 32768, .moe_inter = 4096, .shared_inter = 8192,
        .experts = 256, .top_k = 8, .tp_ways = 4
    };
    coax_t_TpuEmitResult er = tpu_shlo_emit_ergo_module((coax_v_u8){ergo_mlir, (int64_t)sizeof ergo_mlir}, ecfg);
    CHECK(er.status == COAX_TpuEmitStatus_ok && er.written > 2000);

    PtExecutable ergo_exec = NULL;
    double compile_s = -1.0;
    CHECK(pt_compile_mlir((const char *)ergo_mlir, (size_t)er.written, NULL, 0, &ergo_exec, &compile_s) == PT_OK);
    CHECK(ergo_exec != NULL && compile_s >= 0.0);

    uint8_t *ergo_ser = NULL;
    size_t ergo_ser_len = 0;
    CHECK(pt_executable_serialize(ergo_exec, &ergo_ser, &ergo_ser_len) == PT_OK);
    CHECK(ergo_ser != NULL && ergo_ser_len > (size_t)er.written);
    CHECK(pt_executable_destroy(ergo_exec) == PT_OK);
    ergo_exec = NULL;

    double load_s = -1.0;
    CHECK(pt_executable_deserialize_and_load(ergo_ser, ergo_ser_len, &ergo_exec, &load_s) == PT_OK);
    CHECK(ergo_exec != NULL && load_s >= 0.0);
    free(ergo_ser);
    CHECK(pt_executable_destroy(ergo_exec) == PT_OK);

    /* Emit smoke add StableHLO MLIR from Coax, compile, upload, execute, download, verify exact values. */
    uint8_t smoke_mlir[1024];
    coax_t_TpuEmitResult sr = tpu_shlo_emit_smoke_add_module((coax_v_u8){smoke_mlir, (int64_t)sizeof smoke_mlir}, 4);
    CHECK(sr.status == COAX_TpuEmitStatus_ok && sr.written > 0);

    PtExecutable smoke_exec = NULL;
    CHECK(pt_compile_mlir((const char *)smoke_mlir, (size_t)sr.written, NULL, 0, &smoke_exec, NULL) == PT_OK);

    float host_a[4] = {1.5f, -2.0f, 3.25f, 4.0f};
    float host_b[4] = {0.5f, 5.0f, -0.25f, 6.0f};
    float expect[4] = {2.0f, 3.0f, 3.0f, 10.0f};
    PtBuffer buf_a = NULL, buf_b = NULL, buf_out = NULL;
    CHECK(pt_upload_buffer(0, host_a, PJRT_Buffer_Type_F32, dims4, 1, &buf_a) == PT_OK);
    CHECK(pt_upload_buffer(0, host_b, PJRT_Buffer_Type_F32, dims4, 1, &buf_b) == PT_OK);

    size_t sz_a = 0;
    CHECK(pt_buffer_size_bytes(buf_a, &sz_a) == PT_OK && sz_a == 16);
    int64_t used = 0, limit = 0;
    CHECK(pt_device_memory_stats(0, &used, &limit) == PT_OK && used == 32 && limit == 206158430208LL);

    PtBuffer args_dev0[2] = {buf_a, buf_b};
    PtBuffer const *arg_lists[1] = {args_dev0};
    PtBuffer out_dev0[1] = {NULL};
    PtBuffer *out_lists[1] = {out_dev0};
    double exec_s = -1.0;
    CHECK(pt_execute(smoke_exec, 1, 2, arg_lists, 1, out_lists, NULL, 0, 1, &exec_s) == PT_OK);
    CHECK(exec_s >= 0.0 && out_dev0[0] != NULL);
    buf_out = out_dev0[0];

    float got[4] = {0};
    CHECK(pt_download_buffer(buf_out, got, sizeof got) == PT_OK);
    for (int i = 0; i < 4; i++) {
        CHECK(fabsf(got[i] - expect[i]) < 1e-6f);
    }
    CHECK(pt_buffer_destroy(buf_out) == PT_OK);
    buf_out = NULL;

    /* Serialize -> destroy -> DeserializeAndLoad -> re-execute with non_donatable_indices. */
    uint8_t *smoke_ser = NULL;
    size_t smoke_ser_len = 0;
    CHECK(pt_executable_serialize(smoke_exec, &smoke_ser, &smoke_ser_len) == PT_OK);
    CHECK(pt_executable_destroy(smoke_exec) == PT_OK);
    smoke_exec = NULL;

    CHECK(pt_executable_deserialize_and_load(smoke_ser, smoke_ser_len, &smoke_exec, NULL) == PT_OK);
    free(smoke_ser);

    int64_t non_donatable[1] = {0};
    out_dev0[0] = NULL;
    CHECK(pt_execute(smoke_exec, 1, 2, arg_lists, 1, out_lists, non_donatable, 1, 2, NULL) == PT_OK);
    memset(got, 0, sizeof got);
    CHECK(pt_download_buffer(out_dev0[0], got, sizeof got) == PT_OK);
    for (int i = 0; i < 4; i++) {
        CHECK(fabsf(got[i] - expect[i]) < 1e-6f);
    }

    CHECK(pt_buffer_destroy(out_dev0[0]) == PT_OK);
    CHECK(pt_buffer_destroy(buf_a) == PT_OK);
    CHECK(pt_buffer_destroy(buf_b) == PT_OK);
    CHECK(pt_device_memory_stats(0, &used, &limit) == PT_OK && used == 0);
    CHECK(pt_executable_destroy(smoke_exec) == PT_OK);

    /* Compile refusal error propagation. */
    PtExecutable bad_exec = NULL;
    CHECK(pt_compile_mlir("not valid mlir", 14, NULL, 0, &bad_exec, NULL) == PT_COMPILE);
    CHECK(bad_exec == NULL && strstr(pt_log(), "invalid StableHLO") != NULL);

    /* Close resets state cleanly; subsequent calls return PT_ABSENT. */
    CHECK(pt_close() == PT_OK);
    CHECK(pt_addressable_device_count() == 0);
    CHECK(pt_compile_mlir((const char *)smoke_mlir, (size_t)sr.written, NULL, 0, &bad_exec, NULL) == PT_ABSENT);

    printf("tpu-host PJRT C ABI test PASS: PT_ABSENT, PT_ABI, Coax admission + StableHLO compile/serialize/deserialize/execute verified\n");
    return 0;
}
