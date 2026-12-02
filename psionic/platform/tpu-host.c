/* Firm reason: 5 (thin C11 dlopen("libtpu.so") OpenXLA PJRT C API runtime host;
   holds no ML arithmetic, sharding policy, or scheduling decisions — Coax owns
   placement, admission, and StableHLO emission in psionic/lib/tpu/). */
#define _POSIX_C_SOURCE 200809L
#include "tpu-host.h"

#include <dlfcn.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#define PT_API_HAS(api, field) \
    ((api) != NULL && \
     (api)->struct_size >= offsetof(PJRT_Api, field) + sizeof((api)->field) && \
     (api)->field != NULL)

static struct {
    void *lib;
    const PJRT_Api *api;
    PJRT_Client *client;
    PJRT_Device *const *devices;
    size_t num_devices;
    PJRT_Device *const *addressable_devices;
    size_t num_addressable_devices;
    int ready;
    char library_path[512];
    char log[16384];
} g_tpu;

static void pt_note(const char *fmt, ...) {
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(g_tpu.log, sizeof g_tpu.log, fmt, ap);
    va_end(ap);
}

const char *pt_log(void) { return g_tpu.log; }

double pt_seconds(void) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return (double)t.tv_sec + 1e-9 * (double)t.tv_nsec;
}

static void pt_copy_str(char *dst, size_t cap, const char *src, size_t len) {
    if (!dst || cap == 0) return;
    if (!src || len == 0) {
        dst[0] = '\0';
        return;
    }
    size_t n = len < cap - 1 ? len : cap - 1;
    memcpy(dst, src, n);
    dst[n] = '\0';
}

static PtStatus pt_consume_error(PJRT_Error *err, const char *what, PtStatus fail_status) {
    if (!err) return PT_OK;
    char msg[1024] = "unknown PJRT error";
    int code = -1;
    if (PT_API_HAS(g_tpu.api, PJRT_Error_Message)) {
        PJRT_Error_Message_Args ma;
        memset(&ma, 0, sizeof ma);
        ma.struct_size = PJRT_Error_Message_Args_STRUCT_SIZE;
        ma.error = err;
        g_tpu.api->PJRT_Error_Message(&ma);
        if (ma.message && ma.message_size > 0) {
            pt_copy_str(msg, sizeof msg, ma.message, ma.message_size);
        }
    }
    if (PT_API_HAS(g_tpu.api, PJRT_Error_GetCode)) {
        PJRT_Error_GetCode_Args ca;
        memset(&ca, 0, sizeof ca);
        ca.struct_size = PJRT_Error_GetCode_Args_STRUCT_SIZE;
        ca.error = err;
        PJRT_Error *ce = g_tpu.api->PJRT_Error_GetCode(&ca);
        if (!ce) {
            code = (int)ca.code;
        } else if (PT_API_HAS(g_tpu.api, PJRT_Error_Destroy)) {
            PJRT_Error_Destroy_Args da;
            memset(&da, 0, sizeof da);
            da.struct_size = PJRT_Error_Destroy_Args_STRUCT_SIZE;
            da.error = ce;
            g_tpu.api->PJRT_Error_Destroy(&da);
        }
    }
    if (PT_API_HAS(g_tpu.api, PJRT_Error_Destroy)) {
        PJRT_Error_Destroy_Args da;
        memset(&da, 0, sizeof da);
        da.struct_size = PJRT_Error_Destroy_Args_STRUCT_SIZE;
        da.error = err;
        g_tpu.api->PJRT_Error_Destroy(&da);
    }
    pt_note("%s failed (pjrt code %d): %s", what, code, msg);
    return fail_status;
}

static PtStatus pt_await_and_destroy_event(PJRT_Event *ev, const char *what) {
    if (!ev) return PT_OK;
    PtStatus st = PT_OK;
    if (PT_API_HAS(g_tpu.api, PJRT_Event_Await)) {
        PJRT_Event_Await_Args aa;
        memset(&aa, 0, sizeof aa);
        aa.struct_size = PJRT_Event_Await_Args_STRUCT_SIZE;
        aa.event = ev;
        st = pt_consume_error(g_tpu.api->PJRT_Event_Await(&aa), what, PT_DEVICE);
    }
    if (PT_API_HAS(g_tpu.api, PJRT_Event_Destroy)) {
        PJRT_Event_Destroy_Args da;
        memset(&da, 0, sizeof da);
        da.struct_size = PJRT_Event_Destroy_Args_STRUCT_SIZE;
        da.event = ev;
        PJRT_Error *de = g_tpu.api->PJRT_Event_Destroy(&da);
        if (de) {
            PtStatus dst = pt_consume_error(de, "PJRT_Event_Destroy", PT_DEVICE);
            if (st == PT_OK) st = dst;
        }
    }
    return st;
}

static void pt_reset_unlocked(void) {
    if (g_tpu.client && PT_API_HAS(g_tpu.api, PJRT_Client_Destroy)) {
        PJRT_Client_Destroy_Args da;
        memset(&da, 0, sizeof da);
        da.struct_size = PJRT_Client_Destroy_Args_STRUCT_SIZE;
        da.client = g_tpu.client;
        PJRT_Error *err = g_tpu.api->PJRT_Client_Destroy(&da);
        if (err) (void)pt_consume_error(err, "PJRT_Client_Destroy", PT_DEVICE);
    }
    if (g_tpu.lib) {
        dlclose(g_tpu.lib);
    }
    g_tpu.lib = NULL;
    g_tpu.api = NULL;
    g_tpu.client = NULL;
    g_tpu.devices = NULL;
    g_tpu.num_devices = 0;
    g_tpu.addressable_devices = NULL;
    g_tpu.num_addressable_devices = 0;
    g_tpu.ready = 0;
    g_tpu.library_path[0] = '\0';
}

static int pt_load_libtpu(void) {
    const char *oa_override = getenv("OA_LIBTPU_PATH");
    if (oa_override && *oa_override) {
        g_tpu.lib = dlopen(oa_override, RTLD_NOW | RTLD_LOCAL);
        if (!g_tpu.lib) {
            const char *dl = dlerror();
            pt_note("no TPU PJRT library at OA_LIBTPU_PATH=%s (%s)", oa_override, dl ? dl : "dlopen failed");
            return 0;
        }
        snprintf(g_tpu.library_path, sizeof g_tpu.library_path, "%s", oa_override);
        return 1;
    }

    const char *tpu_env = getenv("TPU_LIBRARY_PATH");
    const char *candidates[3] = {
        (tpu_env && *tpu_env) ? tpu_env : NULL,
        "/lib/libtpu.so",
        "libtpu.so"
    };
    for (size_t i = 0; i < 3; i++) {
        if (!candidates[i]) continue;
        g_tpu.lib = dlopen(candidates[i], RTLD_NOW | RTLD_LOCAL);
        if (g_tpu.lib) {
            snprintf(g_tpu.library_path, sizeof g_tpu.library_path, "%s", candidates[i]);
            return 1;
        }
    }
    pt_note("no TPU PJRT library found (tried TPU_LIBRARY_PATH, /lib/libtpu.so, libtpu.so)");
    return 0;
}

static void pt_fill_info(PtDeviceInfo *info) {
    if (!info) return;
    memset(info, 0, sizeof *info);
    info->api_major = g_tpu.api->pjrt_api_version.major_version;
    info->api_minor = g_tpu.api->pjrt_api_version.minor_version;
    info->num_devices = (int)g_tpu.num_devices;
    info->num_addressable_devices = (int)g_tpu.num_addressable_devices;
    snprintf(info->library_path, sizeof info->library_path, "%s", g_tpu.library_path);

    if (PT_API_HAS(g_tpu.api, PJRT_Client_ProcessIndex)) {
        PJRT_Client_ProcessIndex_Args pa;
        memset(&pa, 0, sizeof pa);
        pa.struct_size = PJRT_Client_ProcessIndex_Args_STRUCT_SIZE;
        pa.client = g_tpu.client;
        PJRT_Error *e = g_tpu.api->PJRT_Client_ProcessIndex(&pa);
        if (!e) info->process_index = pa.process_index;
        else (void)pt_consume_error(e, "PJRT_Client_ProcessIndex", PT_DEVICE);
    }
    if (PT_API_HAS(g_tpu.api, PJRT_Client_PlatformName)) {
        PJRT_Client_PlatformName_Args na;
        memset(&na, 0, sizeof na);
        na.struct_size = PJRT_Client_PlatformName_Args_STRUCT_SIZE;
        na.client = g_tpu.client;
        PJRT_Error *e = g_tpu.api->PJRT_Client_PlatformName(&na);
        if (!e) pt_copy_str(info->platform_name, sizeof info->platform_name, na.platform_name, na.platform_name_size);
        else (void)pt_consume_error(e, "PJRT_Client_PlatformName", PT_DEVICE);
    }
    if (PT_API_HAS(g_tpu.api, PJRT_Client_PlatformVersion)) {
        PJRT_Client_PlatformVersion_Args va;
        memset(&va, 0, sizeof va);
        va.struct_size = PJRT_Client_PlatformVersion_Args_STRUCT_SIZE;
        va.client = g_tpu.client;
        PJRT_Error *e = g_tpu.api->PJRT_Client_PlatformVersion(&va);
        if (!e) pt_copy_str(info->platform_version, sizeof info->platform_version, va.platform_version, va.platform_version_size);
        else (void)pt_consume_error(e, "PJRT_Client_PlatformVersion", PT_DEVICE);
    }
    if (g_tpu.num_addressable_devices > 0 &&
        PT_API_HAS(g_tpu.api, PJRT_Device_GetDescription) &&
        PT_API_HAS(g_tpu.api, PJRT_DeviceDescription_Kind)) {
        PJRT_Device_GetDescription_Args da;
        memset(&da, 0, sizeof da);
        da.struct_size = PJRT_Device_GetDescription_Args_STRUCT_SIZE;
        da.device = g_tpu.addressable_devices[0];
        PJRT_Error *e = g_tpu.api->PJRT_Device_GetDescription(&da);
        if (!e && da.device_description) {
            PJRT_DeviceDescription_Kind_Args ka;
            memset(&ka, 0, sizeof ka);
            ka.struct_size = PJRT_DeviceDescription_Kind_Args_STRUCT_SIZE;
            ka.device_description = da.device_description;
            PJRT_Error *ke = g_tpu.api->PJRT_DeviceDescription_Kind(&ka);
            if (!ke) pt_copy_str(info->device_kind, sizeof info->device_kind, ka.device_kind, ka.device_kind_size);
            else (void)pt_consume_error(ke, "PJRT_DeviceDescription_Kind", PT_DEVICE);
        } else if (e) {
            (void)pt_consume_error(e, "PJRT_Device_GetDescription", PT_DEVICE);
        }
    }
}

PtStatus pt_open(PtDeviceInfo *info) {
    if (g_tpu.ready) {
        pt_fill_info(info);
        return PT_OK;
    }
    g_tpu.log[0] = '\0';
    if (!pt_load_libtpu()) {
        return PT_ABSENT;
    }

    PJRT_GetPjrtApi_Fn get_api = NULL;
    *(void **)&get_api = dlsym(g_tpu.lib, "GetPjrtApi");
    if (!get_api) {
        pt_note("missing symbol GetPjrtApi in %s", g_tpu.library_path);
        pt_reset_unlocked();
        return PT_ABSENT;
    }

    const PJRT_Api *api = get_api();
    if (!api) {
        pt_note("GetPjrtApi() returned NULL");
        pt_reset_unlocked();
        return PT_ABI;
    }
    if (api->struct_size < PJRT_Api_MIN_STRUCT_SIZE) {
        pt_note("PJRT_Api struct_size too small (%zu < %zu)", api->struct_size, (size_t)PJRT_Api_MIN_STRUCT_SIZE);
        pt_reset_unlocked();
        return PT_ABI;
    }
    if (api->pjrt_api_version.major_version != PJRT_API_MAJOR_EXPECTED) {
        pt_note("unsupported PJRT API major version %d (expected %d)",
                api->pjrt_api_version.major_version, PJRT_API_MAJOR_EXPECTED);
        pt_reset_unlocked();
        return PT_ABI;
    }
    if (!PT_API_HAS(api, PJRT_Client_Create) ||
        !PT_API_HAS(api, PJRT_Client_Destroy) ||
        !PT_API_HAS(api, PJRT_Client_AddressableDevices) ||
        !PT_API_HAS(api, PJRT_Client_BufferFromHostBuffer) ||
        !PT_API_HAS(api, PJRT_Client_Compile) ||
        !PT_API_HAS(api, PJRT_LoadedExecutable_Execute) ||
        !PT_API_HAS(api, PJRT_LoadedExecutable_Destroy) ||
        !PT_API_HAS(api, PJRT_Buffer_ToHostBuffer) ||
        !PT_API_HAS(api, PJRT_Buffer_Destroy)) {
        pt_note("PJRT_Api missing required function pointers");
        pt_reset_unlocked();
        return PT_ABI;
    }
    g_tpu.api = api;

    if (PT_API_HAS(api, PJRT_Plugin_Initialize)) {
        PJRT_Plugin_Initialize_Args init_args;
        memset(&init_args, 0, sizeof init_args);
        init_args.struct_size = PJRT_Plugin_Initialize_Args_STRUCT_SIZE;
        PtStatus st = pt_consume_error(api->PJRT_Plugin_Initialize(&init_args), "PJRT_Plugin_Initialize", PT_DEVICE);
        if (st != PT_OK) {
            pt_reset_unlocked();
            return st;
        }
    }

    PJRT_Client_Create_Args ca;
    memset(&ca, 0, sizeof ca);
    ca.struct_size = PJRT_Client_Create_Args_STRUCT_SIZE;
    PtStatus st = pt_consume_error(api->PJRT_Client_Create(&ca), "PJRT_Client_Create", PT_DEVICE);
    if (st != PT_OK || !ca.client) {
        if (st == PT_OK) pt_note("PJRT_Client_Create returned NULL client");
        pt_reset_unlocked();
        return st != PT_OK ? st : PT_DEVICE;
    }
    g_tpu.client = ca.client;

    if (PT_API_HAS(api, PJRT_Client_Devices)) {
        PJRT_Client_Devices_Args da;
        memset(&da, 0, sizeof da);
        da.struct_size = PJRT_Client_Devices_Args_STRUCT_SIZE;
        da.client = g_tpu.client;
        if (pt_consume_error(api->PJRT_Client_Devices(&da), "PJRT_Client_Devices", PT_DEVICE) == PT_OK) {
            g_tpu.devices = da.devices;
            g_tpu.num_devices = da.num_devices;
        }
    }

    PJRT_Client_AddressableDevices_Args aa;
    memset(&aa, 0, sizeof aa);
    aa.struct_size = PJRT_Client_AddressableDevices_Args_STRUCT_SIZE;
    aa.client = g_tpu.client;
    st = pt_consume_error(api->PJRT_Client_AddressableDevices(&aa), "PJRT_Client_AddressableDevices", PT_DEVICE);
    if (st != PT_OK) {
        pt_reset_unlocked();
        return st;
    }
    if (aa.num_addressable_devices == 0 || !aa.addressable_devices) {
        pt_note("no addressable TPU devices reported by PJRT client");
        pt_reset_unlocked();
        return PT_ABSENT;
    }
    g_tpu.addressable_devices = aa.addressable_devices;
    g_tpu.num_addressable_devices = aa.num_addressable_devices;
    if (g_tpu.num_devices == 0) g_tpu.num_devices = aa.num_addressable_devices;
    g_tpu.ready = 1;

    pt_fill_info(info);
    return PT_OK;
}

PtStatus pt_close(void) {
    if (!g_tpu.ready && !g_tpu.lib) return PT_OK;
    pt_reset_unlocked();
    return PT_OK;
}

int pt_addressable_device_count(void) {
    return g_tpu.ready ? (int)g_tpu.num_addressable_devices : 0;
}

PtStatus pt_device_memory_stats(int device_index, int64_t *bytes_in_use, int64_t *bytes_limit) {
    if (!g_tpu.ready) return PT_ABSENT;
    if (device_index < 0 || (size_t)device_index >= g_tpu.num_addressable_devices) return PT_ARGUMENT;
    if (!PT_API_HAS(g_tpu.api, PJRT_Device_MemoryStats)) {
        pt_note("PJRT_Device_MemoryStats not supported by plugin");
        return PT_ABI;
    }
    PJRT_Device_MemoryStats_Args sa;
    memset(&sa, 0, sizeof sa);
    sa.struct_size = PJRT_Device_MemoryStats_Args_STRUCT_SIZE;
    sa.device = g_tpu.addressable_devices[device_index];
    PtStatus st = pt_consume_error(g_tpu.api->PJRT_Device_MemoryStats(&sa), "PJRT_Device_MemoryStats", PT_DEVICE);
    if (st != PT_OK) return st;
    if (bytes_in_use) *bytes_in_use = sa.bytes_in_use;
    if (bytes_limit) *bytes_limit = sa.bytes_limit_is_set ? sa.bytes_limit : 0;
    return PT_OK;
}

PtStatus pt_upload_buffer(int device_index, const void *host_data, PJRT_Buffer_Type dtype,
                          const int64_t *dims, size_t num_dims, PtBuffer *out_buffer) {
    if (!g_tpu.ready) return PT_ABSENT;
    if (!out_buffer || !host_data || (num_dims > 0 && !dims) ||
        device_index < 0 || (size_t)device_index >= g_tpu.num_addressable_devices ||
        dtype == PJRT_Buffer_Type_INVALID) {
        return PT_ARGUMENT;
    }
    *out_buffer = NULL;

    PJRT_Client_BufferFromHostBuffer_Args ba;
    memset(&ba, 0, sizeof ba);
    ba.struct_size = PJRT_Client_BufferFromHostBuffer_Args_STRUCT_SIZE;
    ba.client = g_tpu.client;
    ba.data = host_data;
    ba.type = dtype;
    ba.dims = dims;
    ba.num_dims = num_dims;
    ba.host_buffer_semantics = PJRT_HostBufferSemantics_kImmutableOnlyDuringCall;
    ba.device = g_tpu.addressable_devices[device_index];

    PtStatus st = pt_consume_error(g_tpu.api->PJRT_Client_BufferFromHostBuffer(&ba),
                                   "PJRT_Client_BufferFromHostBuffer", PT_DEVICE);
    if (st != PT_OK) return st;

    PtStatus ev_st = pt_await_and_destroy_event(ba.done_with_host_buffer, "BufferFromHostBuffer event");
    if (ev_st != PT_OK) {
        if (ba.buffer) (void)pt_buffer_destroy(ba.buffer);
        return ev_st;
    }
    if (!ba.buffer) {
        pt_note("PJRT_Client_BufferFromHostBuffer returned NULL buffer");
        return PT_DEVICE;
    }
    *out_buffer = ba.buffer;
    return PT_OK;
}

PtStatus pt_download_buffer(PtBuffer buffer, void *host_dst, size_t host_bytes) {
    if (!g_tpu.ready) return PT_ABSENT;
    if (!buffer || !host_dst || host_bytes == 0) return PT_ARGUMENT;

    PJRT_Buffer_ToHostBuffer_Args ha;
    memset(&ha, 0, sizeof ha);
    ha.struct_size = PJRT_Buffer_ToHostBuffer_Args_STRUCT_SIZE;
    ha.src = buffer;
    ha.dst = host_dst;
    ha.dst_size = host_bytes;

    PtStatus st = pt_consume_error(g_tpu.api->PJRT_Buffer_ToHostBuffer(&ha),
                                   "PJRT_Buffer_ToHostBuffer", PT_DEVICE);
    if (st != PT_OK) return st;
    return pt_await_and_destroy_event(ha.event, "ToHostBuffer event");
}

PtStatus pt_buffer_size_bytes(PtBuffer buffer, size_t *out_bytes) {
    if (!g_tpu.ready) return PT_ABSENT;
    if (!buffer || !out_bytes) return PT_ARGUMENT;
    if (!PT_API_HAS(g_tpu.api, PJRT_Buffer_OnDeviceSizeInBytes)) return PT_ABI;
    PJRT_Buffer_OnDeviceSizeInBytes_Args sa;
    memset(&sa, 0, sizeof sa);
    sa.struct_size = PJRT_Buffer_OnDeviceSizeInBytes_Args_STRUCT_SIZE;
    sa.buffer = buffer;
    PtStatus st = pt_consume_error(g_tpu.api->PJRT_Buffer_OnDeviceSizeInBytes(&sa),
                                   "PJRT_Buffer_OnDeviceSizeInBytes", PT_DEVICE);
    if (st != PT_OK) return st;
    *out_bytes = sa.on_device_size_in_bytes;
    return PT_OK;
}

PtStatus pt_buffer_destroy(PtBuffer buffer) {
    if (!g_tpu.ready) return PT_ABSENT;
    if (!buffer) return PT_OK;
    PJRT_Buffer_Destroy_Args da;
    memset(&da, 0, sizeof da);
    da.struct_size = PJRT_Buffer_Destroy_Args_STRUCT_SIZE;
    da.buffer = buffer;
    return pt_consume_error(g_tpu.api->PJRT_Buffer_Destroy(&da), "PJRT_Buffer_Destroy", PT_DEVICE);
}

PtStatus pt_compile_mlir(const char *mlir_code, size_t mlir_len,
                         const uint8_t *compile_options, size_t compile_options_len,
                         PtExecutable *out_exec, double *seconds) {
    if (!g_tpu.ready) return PT_ABSENT;
    if (!mlir_code || mlir_len == 0 || !out_exec || (compile_options_len > 0 && !compile_options)) {
        return PT_ARGUMENT;
    }
    *out_exec = NULL;
    double began = pt_seconds();

    /* PJRT_Program.code is non-const char* in the C API struct; copy safely so
       read-only caller memory is never written to. */
    char *code_copy = (char *)malloc(mlir_len + 1);
    if (!code_copy) return PT_MEMORY;
    memcpy(code_copy, mlir_code, mlir_len);
    code_copy[mlir_len] = '\0';

    PJRT_Program prog;
    memset(&prog, 0, sizeof prog);
    prog.struct_size = PJRT_Program_STRUCT_SIZE;
    prog.code = code_copy;
    prog.code_size = mlir_len;
    prog.format = "mlir";
    prog.format_size = 4;

    PJRT_Client_Compile_Args ca;
    memset(&ca, 0, sizeof ca);
    ca.struct_size = PJRT_Client_Compile_Args_STRUCT_SIZE;
    ca.client = g_tpu.client;
    ca.program = &prog;
    ca.compile_options = (const char *)compile_options;
    ca.compile_options_size = compile_options_len;

    PtStatus st = pt_consume_error(g_tpu.api->PJRT_Client_Compile(&ca), "PJRT_Client_Compile", PT_COMPILE);
    free(code_copy);
    if (seconds) *seconds = pt_seconds() - began;
    if (st != PT_OK) return st;
    if (!ca.executable) {
        pt_note("PJRT_Client_Compile returned NULL executable");
        return PT_COMPILE;
    }
    *out_exec = ca.executable;
    return PT_OK;
}

PtStatus pt_executable_serialize(PtExecutable exec, uint8_t **out_bytes, size_t *out_len) {
    if (!g_tpu.ready) return PT_ABSENT;
    if (!exec || !out_bytes || !out_len) return PT_ARGUMENT;
    *out_bytes = NULL;
    *out_len = 0;

    if (!PT_API_HAS(g_tpu.api, PJRT_LoadedExecutable_GetExecutable) ||
        !PT_API_HAS(g_tpu.api, PJRT_Executable_Serialize) ||
        !PT_API_HAS(g_tpu.api, PJRT_Executable_Destroy)) {
        pt_note("PJRT executable serialization not supported by plugin");
        return PT_ABI;
    }

    PJRT_LoadedExecutable_GetExecutable_Args ga;
    memset(&ga, 0, sizeof ga);
    ga.struct_size = PJRT_LoadedExecutable_GetExecutable_Args_STRUCT_SIZE;
    ga.loaded_executable = exec;
    PtStatus st = pt_consume_error(g_tpu.api->PJRT_LoadedExecutable_GetExecutable(&ga),
                                   "PJRT_LoadedExecutable_GetExecutable", PT_DEVICE);
    if (st != PT_OK || !ga.executable) {
        return st != PT_OK ? st : PT_DEVICE;
    }

    PJRT_Executable_Serialize_Args sa;
    memset(&sa, 0, sizeof sa);
    sa.struct_size = PJRT_Executable_Serialize_Args_STRUCT_SIZE;
    sa.executable = ga.executable;
    st = pt_consume_error(g_tpu.api->PJRT_Executable_Serialize(&sa), "PJRT_Executable_Serialize", PT_DEVICE);

    if (st == PT_OK) {
        if (sa.serialized_bytes_size > 0 && sa.serialized_bytes) {
            uint8_t *copy = (uint8_t *)malloc(sa.serialized_bytes_size);
            if (!copy) {
                st = PT_MEMORY;
            } else {
                memcpy(copy, sa.serialized_bytes, sa.serialized_bytes_size);
                *out_bytes = copy;
                *out_len = sa.serialized_bytes_size;
            }
        } else {
            pt_note("PJRT_Executable_Serialize returned empty payload");
            st = PT_DEVICE;
        }
        if (sa.serialized_executable_deleter && sa.serialized_executable) {
            sa.serialized_executable_deleter(sa.serialized_executable);
        }
    }

    PJRT_Executable_Destroy_Args da;
    memset(&da, 0, sizeof da);
    da.struct_size = PJRT_Executable_Destroy_Args_STRUCT_SIZE;
    da.executable = ga.executable;
    PJRT_Error *de = g_tpu.api->PJRT_Executable_Destroy(&da);
    if (de) {
        PtStatus dst = pt_consume_error(de, "PJRT_Executable_Destroy", PT_DEVICE);
        if (st == PT_OK) st = dst;
    }
    return st;
}

PtStatus pt_executable_deserialize_and_load(const uint8_t *bytes, size_t len,
                                            PtExecutable *out_exec, double *seconds) {
    if (!g_tpu.ready) return PT_ABSENT;
    if (!bytes || len == 0 || !out_exec) return PT_ARGUMENT;
    *out_exec = NULL;

    if (!PT_API_HAS(g_tpu.api, PJRT_Executable_DeserializeAndLoad)) {
        pt_note("PJRT_Executable_DeserializeAndLoad not supported by plugin");
        return PT_ABI;
    }

    double began = pt_seconds();
    PJRT_Executable_DeserializeAndLoad_Args da;
    memset(&da, 0, sizeof da);
    da.struct_size = PJRT_Executable_DeserializeAndLoad_Args_STRUCT_SIZE;
    da.client = g_tpu.client;
    da.serialized_executable = (const char *)bytes;
    da.serialized_executable_size = len;

    PtStatus st = pt_consume_error(g_tpu.api->PJRT_Executable_DeserializeAndLoad(&da),
                                   "PJRT_Executable_DeserializeAndLoad", PT_COMPILE);
    if (seconds) *seconds = pt_seconds() - began;
    if (st != PT_OK) return st;
    if (!da.loaded_executable) {
        pt_note("PJRT_Executable_DeserializeAndLoad returned NULL executable");
        return PT_COMPILE;
    }
    *out_exec = da.loaded_executable;
    return PT_OK;
}

PtStatus pt_executable_destroy(PtExecutable exec) {
    if (!g_tpu.ready) return PT_ABSENT;
    if (!exec) return PT_OK;
    PJRT_LoadedExecutable_Destroy_Args da;
    memset(&da, 0, sizeof da);
    da.struct_size = PJRT_LoadedExecutable_Destroy_Args_STRUCT_SIZE;
    da.executable = exec;
    return pt_consume_error(g_tpu.api->PJRT_LoadedExecutable_Destroy(&da),
                            "PJRT_LoadedExecutable_Destroy", PT_DEVICE);
}

PtStatus pt_execute(PtExecutable exec, size_t num_devices, size_t num_args,
                    PtBuffer const *const *argument_lists, size_t num_outputs,
                    PtBuffer *const *output_lists,
                    const int64_t *non_donatable_indices, size_t num_non_donatable,
                    int launch_id, double *seconds) {
    if (!g_tpu.ready) return PT_ABSENT;
    if (!exec || num_devices == 0 || num_devices > g_tpu.num_addressable_devices) return PT_ARGUMENT;
    if ((num_args > 0 && !argument_lists) || (num_outputs > 0 && !output_lists)) return PT_ARGUMENT;
    if (num_non_donatable > 0 && !non_donatable_indices) return PT_ARGUMENT;

    PJRT_Event **events = (PJRT_Event **)calloc(num_devices, sizeof *events);
    if (!events) return PT_MEMORY;

    PJRT_ExecuteOptions opts;
    memset(&opts, 0, sizeof opts);
    opts.struct_size = PJRT_ExecuteOptions_STRUCT_SIZE;
    opts.launch_id = launch_id;
    opts.non_donatable_input_indices = non_donatable_indices;
    opts.num_non_donatable_input_indices = num_non_donatable;

    PJRT_LoadedExecutable_Execute_Args ea;
    memset(&ea, 0, sizeof ea);
    ea.struct_size = PJRT_LoadedExecutable_Execute_Args_STRUCT_SIZE;
    ea.executable = exec;
    ea.options = &opts;
    ea.argument_lists = argument_lists;
    ea.num_devices = num_devices;
    ea.num_args = num_args;
    ea.output_lists = output_lists;
    ea.device_complete_events = events;

    double began = pt_seconds();
    PtStatus st = pt_consume_error(g_tpu.api->PJRT_LoadedExecutable_Execute(&ea),
                                   "PJRT_LoadedExecutable_Execute", PT_DEVICE);
    if (st == PT_OK) {
        for (size_t d = 0; d < num_devices; d++) {
            PtStatus ev_st = pt_await_and_destroy_event(events[d], "Execute complete event");
            if (st == PT_OK && ev_st != PT_OK) st = ev_st;
        }
    }
    if (seconds) *seconds = pt_seconds() - began;
    free(events);
    return st;
}
