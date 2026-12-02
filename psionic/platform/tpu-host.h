/* Firm reason: 5 (thin C11 dlopen("libtpu.so") OpenXLA PJRT C API runtime host;
   holds no ML arithmetic, sharding policy, or scheduling decisions — Coax owns
   placement, admission, and StableHLO emission in psionic/lib/tpu/).

   Mirrors psionic/platform/cuda-host.h and psionic/platform/metal-host.h:
   - Includes the vendored official OpenXLA pjrt_c_api.h header
     (psionic/platform/third_party/pjrt_c_api.h, openxla/xla@7569bb963f90,
     Apache-2.0, PJRT C API 0.120) with zero hand-transcribed ABI structs.
   - Opens libtpu.so at run time via dlopen (OA_LIBTPU_PATH -> TPU_LIBRARY_PATH
     -> /lib/libtpu.so -> libtpu.so) and resolves GetPjrtApi.
   - Zero build-time vendor SDK link dependency.
   - No silent CPU fallback: when libtpu.so, GetPjrtApi, or addressable TPU
     devices are absent, every entry point returns PT_ABSENT cleanly. */
#ifndef PSIONIC_TPU_HOST_H
#define PSIONIC_TPU_HOST_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "third_party/pjrt_c_api.h"

#ifdef __cplusplus
extern "C" {
#endif

#define PT_API_MAJOR_EXPECTED 0

enum {
    PT_API_MIN_STRUCT_SIZE = PJRT_STRUCT_SIZE(PJRT_Api, PJRT_Buffer_ToHostBuffer)
};

typedef const PJRT_Api *(*PJRT_GetPjrtApi_Fn)(void);

/* ==========================================================================
   Psionic Thin TPU Runtime Host Surface
   ========================================================================== */

typedef enum {
    PT_OK = 0,
    PT_ABSENT = 1,        /* libtpu.so, GetPjrtApi, or addressable TPU devices absent */
    PT_ABI = 2,           /* PJRT API major version or struct_size mismatch */
    PT_COMPILE = 3,       /* StableHLO compile or deserialize failed; see pt_log */
    PT_DEVICE = 4,        /* PJRT runtime / transfer / execute error; see pt_log */
    PT_ARGUMENT = 5,      /* malformed host call arguments */
    PT_MEMORY = 6,        /* host memory allocation failed */
    PT_UNIMPLEMENTED = 7  /* optional PJRT call unimplemented by loaded plugin */
} PtStatus;

typedef PJRT_Buffer *PtBuffer;
typedef PJRT_LoadedExecutable *PtExecutable;
typedef PJRT_Event *PtEvent;

typedef struct {
    int64_t bytes_in_use;
    int64_t bytes_limit;           /* real user-allocatable HBM if bytes_limit_is_set */
    int64_t peak_bytes_in_use;
    int64_t bytes_reserved;
    int64_t largest_free_block_bytes;
    bool bytes_limit_is_set;
    bool peak_bytes_in_use_is_set;
    bool bytes_reserved_is_set;
    bool largest_free_block_bytes_is_set;
    bool available;                /* false when plugin returns UNIMPLEMENTED */
} PtMemoryStats;

typedef struct {
    int api_major;
    int api_minor;
    int process_index;
    int num_devices;
    int num_addressable_devices;
    int64_t hbm_allocatable_bytes; /* live PJRT_Device_MemoryStats bytes_limit on dev 0, or 0 */
    bool memory_stats_available;
    char platform_name[64];
    char platform_version[256];
    char device_kind[128];
    char library_path[512];
} PtDeviceInfo;

typedef struct {
    int num_replicas;              /* <= 0 defaults to 1 */
    int num_partitions;            /* <= 0 defaults to 1 */
    bool use_spmd_partitioning;    /* false for pmap-style */
    const int64_t *device_ids;     /* optional [num_replicas * num_partitions] device IDs */
    size_t num_device_ids;         /* 0 => XLA default device assignment */
} PtCompileOptions;

/* Open libtpu.so, negotiate PJRT ABI, create PJRT_Client, enumerate addressable
   devices, and probe live allocatable HBM via PJRT_Device_MemoryStats.
   Returns PT_ABSENT cleanly when libtpu.so or devices are missing. */
PtStatus pt_open(PtDeviceInfo *info);
PtStatus pt_close(void);
const char *pt_log(void);
int pt_addressable_device_count(void);
PtStatus pt_device_id(int device_index, int *out_id);
PtStatus pt_device_memory_stats_full(int device_index, PtMemoryStats *out_stats);
PtStatus pt_device_memory_stats(int device_index, int64_t *bytes_in_use, int64_t *bytes_limit);

/* Serialize an xla::CompileOptionsProto (ExecutableBuildOptionsProto + optional
   DeviceAssignmentProto) for PJRT_Client_Compile. */
PtStatus pt_serialize_compile_options(const PtCompileOptions *opts,
                                      uint8_t *out, size_t cap, size_t *out_len);

/* Host <-> TPU HBM transfers (synchronous wait on host-buffer release / D2H event). */
PtStatus pt_upload_buffer(int device_index, const void *host_data, PJRT_Buffer_Type dtype,
                          const int64_t *dims, size_t num_dims, PtBuffer *out_buffer);
PtStatus pt_download_buffer(PtBuffer buffer, void *host_dst, size_t host_bytes);
PtStatus pt_buffer_size_bytes(PtBuffer buffer, size_t *out_bytes);
PtStatus pt_buffer_is_deleted(PtBuffer buffer, bool *out_deleted);
PtStatus pt_buffer_destroy(PtBuffer buffer);

/* Replicated per-device buffer array across N addressable TPU devices (for pmap TP=N). */
typedef struct {
    size_t num_devices;
    PtBuffer *dev;                 /* [num_devices] handles, one per addressable device */
} PtReplicatedBuffer;

typedef struct {
    int64_t arg_index;             /* donated input argument index in @main */
    int64_t out_index;             /* aliased output index returned by @main */
} PtDonationPair;

PtStatus pt_replicated_alloc(size_t num_devices, PtReplicatedBuffer *out);
PtStatus pt_replicated_destroy(PtReplicatedBuffer *buf);
PtStatus pt_upload_replicated(size_t num_devices, const void *host_data,
                              PJRT_Buffer_Type dtype, const int64_t *dims,
                              size_t num_dims, PtReplicatedBuffer *out);
PtStatus pt_upload_sharded(size_t num_devices, const void *const *host_shards,
                           PJRT_Buffer_Type dtype, const int64_t *dims,
                           size_t num_dims, PtReplicatedBuffer *out);

/* Compile textual/bytecode StableHLO MLIR (format = "mlir"), serialize for disk
   cache, and deserialize+load without recompiling.
   If compile_options == NULL and compile_options_len == 0, pt_compile_mlir
   serializes a default pmap CompileOptionsProto (num_replicas=1, num_partitions=1,
   use_spmd_partitioning=false, device_ordinal=-1). */
PtStatus pt_compile_mlir(const char *mlir_code, size_t mlir_len,
                         const uint8_t *compile_options, size_t compile_options_len,
                         PtExecutable *out_exec, double *seconds);
PtStatus pt_compile_mlir_pmap(const char *mlir_code, size_t mlir_len,
                              int num_replicas, PtExecutable *out_exec, double *seconds);
PtStatus pt_executable_serialize(PtExecutable exec, uint8_t **out_bytes, size_t *out_len);
PtStatus pt_executable_deserialize_and_load(const uint8_t *bytes, size_t len,
                                            PtExecutable *out_exec, double *seconds);
PtStatus pt_executable_destroy(PtExecutable exec);

/* Non-blocking execution across num_devices addressable devices.
   If out_events != NULL, writes num_devices completion events (caller awaits/destroys
   each via pt_event_await / pt_event_destroy). If out_events == NULL, executes
   non-blocking without returning event handles. */
PtStatus pt_execute_async(PtExecutable exec, size_t num_devices, size_t num_args,
                          PtBuffer const *const *argument_lists, size_t num_outputs,
                          PtBuffer *const *output_lists,
                          const int64_t *non_donatable_indices, size_t num_non_donatable,
                          int launch_id, PtEvent *out_events);
PtStatus pt_event_is_ready(PtEvent event, bool *out_ready);
PtStatus pt_event_await(PtEvent event);
PtStatus pt_event_destroy(PtEvent event);

/* Synchronous convenience wrapper: calls pt_execute_async and awaits all devices. */
PtStatus pt_execute(PtExecutable exec, size_t num_devices, size_t num_args,
                    PtBuffer const *const *argument_lists, size_t num_outputs,
                    PtBuffer *const *output_lists,
                    const int64_t *non_donatable_indices, size_t num_non_donatable,
                    int launch_id, double *seconds);

/* Multi-device pmap execution over PtReplicatedBuffer arrays with explicit buffer
   donation swap:
   - args[0..num_args-1]: replicated input buffers (each having >= num_devices handles)
   - outputs[0..num_outputs-1]: caller-owned replicated output buffers (populated on success)
   - donations[0..num_donations-1]: for each (arg_index, out_index) pair, destroys the
     consumed input PtBuffer handle after execution and moves outputs[out_index]->dev[d]
     into args[arg_index]->dev[d] (clearing outputs[out_index]->dev[d] = NULL so ownership
     remains unique with zero double-free).
   - non_donatable_indices[0..num_non_donatable-1]: optional runtime donation suppression. */
PtStatus pt_execute_replicated(PtExecutable exec, size_t num_devices,
                               size_t num_args, PtReplicatedBuffer **args,
                               size_t num_outputs, PtReplicatedBuffer **outputs,
                               const PtDonationPair *donations, size_t num_donations,
                               const int64_t *non_donatable_indices,
                               size_t num_non_donatable,
                               int launch_id, double *seconds);

double pt_seconds(void);

#ifdef __cplusplus
}
#endif

#endif /* PSIONIC_TPU_HOST_H */
