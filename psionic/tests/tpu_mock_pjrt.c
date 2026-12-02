/* Firm reason: 5 (minimal mock OpenXLA PJRT C API shared library used solely by
   psionic/tests/tpu_host_test.c to test dlopen -> GetPjrtApi -> Compile ->
   Serialize -> DeserializeAndLoad -> Execute (sync + async) -> MemoryStats
   against the vendored official OpenXLA pjrt_c_api.h without Cloud TPU hardware). */
#include "tpu-host.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef struct MockError {
    PJRT_Error base;
    PJRT_Error_Code code;
    char message[256];
} MockError;

struct PJRT_Event {
    int ready;
};

struct PJRT_DeviceDescription {
    int id;
    char kind[64];
};

struct PJRT_Device {
    struct PJRT_DeviceDescription desc;
    int64_t bytes_in_use;
    int64_t bytes_limit;
};

struct PJRT_Client {
    struct PJRT_Device devices[8];
    PJRT_Device *device_ptrs[8];
    size_t num_devices;
};

struct PJRT_Buffer {
    struct PJRT_Device *device;
    PJRT_Buffer_Type dtype;
    int64_t dims[4];
    size_t num_dims;
    size_t byte_size;
    uint8_t *data;
};

struct PJRT_Executable {
    char *mlir;
    size_t mlir_len;
    int is_add;
};

struct PJRT_LoadedExecutable {
    struct PJRT_Executable inner;
};

struct PJRT_SerializedExecutable {
    uint8_t *bytes;
    size_t len;
};

static PJRT_Error *mock_err(PJRT_Error_Code code, const char *msg) {
    MockError *e = (MockError *)calloc(1, sizeof *e);
    if (!e) return NULL;
    e->code = code;
    snprintf(e->message, sizeof e->message, "%s", msg ? msg : "error");
    return &e->base;
}

static size_t dtype_bytes(PJRT_Buffer_Type t) {
    switch (t) {
        case PJRT_Buffer_Type_S8:
        case PJRT_Buffer_Type_U8:
        case PJRT_Buffer_Type_PRED:
        case PJRT_Buffer_Type_F8E5M2:
        case PJRT_Buffer_Type_F8E4M3FN: return 1;
        case PJRT_Buffer_Type_S16:
        case PJRT_Buffer_Type_U16:
        case PJRT_Buffer_Type_F16:
        case PJRT_Buffer_Type_BF16: return 2;
        case PJRT_Buffer_Type_S32:
        case PJRT_Buffer_Type_U32:
        case PJRT_Buffer_Type_F32: return 4;
        case PJRT_Buffer_Type_S64:
        case PJRT_Buffer_Type_U64:
        case PJRT_Buffer_Type_F64:
        case PJRT_Buffer_Type_C64: return 8;
        case PJRT_Buffer_Type_C128: return 16;
        default: return 0;
    }
}

static void mock_error_destroy(PJRT_Error_Destroy_Args *a) {
    if (!a || a->struct_size < PJRT_Error_Destroy_Args_STRUCT_SIZE) return;
    free(a->error);
}

static void mock_error_message(PJRT_Error_Message_Args *a) {
    if (!a || a->struct_size < PJRT_Error_Message_Args_STRUCT_SIZE || !a->error) return;
    const MockError *e = (const MockError *)a->error;
    a->message = e->message;
    a->message_size = strlen(e->message);
}

static PJRT_Error *mock_error_get_code(PJRT_Error_GetCode_Args *a) {
    if (!a || a->struct_size < PJRT_Error_GetCode_Args_STRUCT_SIZE || !a->error) {
        return mock_err(PJRT_Error_Code_INVALID_ARGUMENT, "bad Error_GetCode args");
    }
    const MockError *e = (const MockError *)a->error;
    a->code = e->code;
    return NULL;
}

static PJRT_Error *mock_plugin_init(PJRT_Plugin_Initialize_Args *a) {
    if (!a || a->struct_size < PJRT_Plugin_Initialize_Args_STRUCT_SIZE) {
        return mock_err(PJRT_Error_Code_INVALID_ARGUMENT, "bad Plugin_Initialize struct_size");
    }
    return NULL;
}

static PJRT_Error *mock_event_destroy(PJRT_Event_Destroy_Args *a) {
    if (!a || a->struct_size < PJRT_Event_Destroy_Args_STRUCT_SIZE) {
        return mock_err(PJRT_Error_Code_INVALID_ARGUMENT, "bad Event_Destroy struct_size");
    }
    free(a->event);
    return NULL;
}

static PJRT_Error *mock_event_is_ready(PJRT_Event_IsReady_Args *a) {
    if (!a || a->struct_size < PJRT_Event_IsReady_Args_STRUCT_SIZE || !a->event) {
        return mock_err(PJRT_Error_Code_INVALID_ARGUMENT, "bad Event_IsReady args");
    }
    a->is_ready = a->event->ready != 0;
    return NULL;
}

static PJRT_Error *mock_event_await(PJRT_Event_Await_Args *a) {
    if (!a || a->struct_size < PJRT_Event_Await_Args_STRUCT_SIZE || !a->event) {
        return mock_err(PJRT_Error_Code_INVALID_ARGUMENT, "bad Event_Await args");
    }
    a->event->ready = 1;
    return NULL;
}

static PJRT_Error *mock_client_create(PJRT_Client_Create_Args *a) {
    if (!a || a->struct_size < PJRT_Client_Create_Args_STRUCT_SIZE) {
        return mock_err(PJRT_Error_Code_INVALID_ARGUMENT, "bad Client_Create struct_size");
    }
    PJRT_Client *c = (PJRT_Client *)calloc(1, sizeof *c);
    if (!c) return mock_err(PJRT_Error_Code_RESOURCE_EXHAUSTED, "oom");
    const char *mode = getenv("OA_MOCK_PJRT_BAD_ABI");
    /* v7x-4 exposes 8 PJRT addressable devices (2 per chip, 96 GiB HBM each). */
    c->num_devices = (mode && strcmp(mode, "no_devices") == 0) ? 0 : 8;
    for (size_t i = 0; i < 8; i++) {
        c->devices[i].desc.id = (int)i;
        snprintf(c->devices[i].desc.kind, sizeof c->devices[i].desc.kind, "TPU v7x (mock)");
        c->devices[i].bytes_in_use = 0;
        /* Realistic allocatable HBM slightly below 96 GiB (94 GiB usable). */
        c->devices[i].bytes_limit = 94LL * 1024LL * 1024LL * 1024LL;
        c->device_ptrs[i] = &c->devices[i];
    }
    a->client = c;
    return NULL;
}

static PJRT_Error *mock_client_destroy(PJRT_Client_Destroy_Args *a) {
    if (!a || a->struct_size < PJRT_Client_Destroy_Args_STRUCT_SIZE) {
        return mock_err(PJRT_Error_Code_INVALID_ARGUMENT, "bad Client_Destroy struct_size");
    }
    free(a->client);
    return NULL;
}

static PJRT_Error *mock_client_platform_name(PJRT_Client_PlatformName_Args *a) {
    if (!a || a->struct_size < PJRT_Client_PlatformName_Args_STRUCT_SIZE || !a->client) {
        return mock_err(PJRT_Error_Code_INVALID_ARGUMENT, "bad PlatformName args");
    }
    a->platform_name = "tpu";
    a->platform_name_size = 3;
    return NULL;
}

static PJRT_Error *mock_client_process_index(PJRT_Client_ProcessIndex_Args *a) {
    if (!a || a->struct_size < PJRT_Client_ProcessIndex_Args_STRUCT_SIZE || !a->client) {
        return mock_err(PJRT_Error_Code_INVALID_ARGUMENT, "bad ProcessIndex args");
    }
    a->process_index = 0;
    return NULL;
}

static PJRT_Error *mock_client_platform_version(PJRT_Client_PlatformVersion_Args *a) {
    if (!a || a->struct_size < PJRT_Client_PlatformVersion_Args_STRUCT_SIZE || !a->client) {
        return mock_err(PJRT_Error_Code_INVALID_ARGUMENT, "bad PlatformVersion args");
    }
    a->platform_version = "mock-libtpu-0.120";
    a->platform_version_size = strlen(a->platform_version);
    return NULL;
}

static PJRT_Error *mock_client_devices(PJRT_Client_Devices_Args *a) {
    if (!a || a->struct_size < PJRT_Client_Devices_Args_STRUCT_SIZE || !a->client) {
        return mock_err(PJRT_Error_Code_INVALID_ARGUMENT, "bad Devices args");
    }
    a->devices = a->client->device_ptrs;
    a->num_devices = a->client->num_devices;
    return NULL;
}

static PJRT_Error *mock_client_addressable_devices(PJRT_Client_AddressableDevices_Args *a) {
    if (!a || a->struct_size < PJRT_Client_AddressableDevices_Args_STRUCT_SIZE || !a->client) {
        return mock_err(PJRT_Error_Code_INVALID_ARGUMENT, "bad AddressableDevices args");
    }
    a->addressable_devices = a->client->device_ptrs;
    a->num_addressable_devices = a->client->num_devices;
    return NULL;
}

static PJRT_Error *mock_device_get_desc(PJRT_Device_GetDescription_Args *a) {
    if (!a || a->struct_size < PJRT_Device_GetDescription_Args_STRUCT_SIZE || !a->device) {
        return mock_err(PJRT_Error_Code_INVALID_ARGUMENT, "bad Device_GetDescription args");
    }
    a->device_description = &a->device->desc;
    return NULL;
}

static PJRT_Error *mock_desc_id(PJRT_DeviceDescription_Id_Args *a) {
    if (!a || a->struct_size < PJRT_DeviceDescription_Id_Args_STRUCT_SIZE || !a->device_description) {
        return mock_err(PJRT_Error_Code_INVALID_ARGUMENT, "bad DeviceDescription_Id args");
    }
    a->id = a->device_description->id;
    return NULL;
}

static PJRT_Error *mock_desc_kind(PJRT_DeviceDescription_Kind_Args *a) {
    if (!a || a->struct_size < PJRT_DeviceDescription_Kind_Args_STRUCT_SIZE || !a->device_description) {
        return mock_err(PJRT_Error_Code_INVALID_ARGUMENT, "bad DeviceDescription_Kind args");
    }
    a->device_kind = a->device_description->kind;
    a->device_kind_size = strlen(a->device_description->kind);
    return NULL;
}

static PJRT_Error *mock_device_memory_stats(PJRT_Device_MemoryStats_Args *a) {
    if (!a || a->struct_size < PJRT_Device_MemoryStats_Args_STRUCT_SIZE || !a->device) {
        return mock_err(PJRT_Error_Code_INVALID_ARGUMENT, "bad Device_MemoryStats args");
    }
    const char *mode = getenv("OA_MOCK_PJRT_BAD_ABI");
    if (mode && strcmp(mode, "memstats_unimpl") == 0) {
        return mock_err(PJRT_Error_Code_UNIMPLEMENTED, "Device_MemoryStats unimplemented");
    }
    a->bytes_in_use = a->device->bytes_in_use;
    a->bytes_limit = a->device->bytes_limit;
    a->bytes_limit_is_set = true;
    a->peak_bytes_in_use = a->device->bytes_in_use;
    a->peak_bytes_in_use_is_set = true;
    return NULL;
}

static PJRT_Error *mock_buffer_from_host(PJRT_Client_BufferFromHostBuffer_Args *a) {
    if (!a || a->struct_size < PJRT_Client_BufferFromHostBuffer_Args_STRUCT_SIZE || !a->client || !a->device || !a->data) {
        return mock_err(PJRT_Error_Code_INVALID_ARGUMENT, "bad BufferFromHostBuffer args");
    }
    if (a->num_dims > 4) return mock_err(PJRT_Error_Code_INVALID_ARGUMENT, "rank > 4");
    size_t elem = dtype_bytes(a->type);
    if (elem == 0) return mock_err(PJRT_Error_Code_INVALID_ARGUMENT, "unsupported dtype");
    size_t count = 1;
    for (size_t i = 0; i < a->num_dims; i++) {
        if (a->dims[i] < 0) return mock_err(PJRT_Error_Code_INVALID_ARGUMENT, "negative dim");
        count *= (size_t)a->dims[i];
    }
    size_t bytes = count * elem;
    PJRT_Buffer *b = (PJRT_Buffer *)calloc(1, sizeof *b);
    if (!b) return mock_err(PJRT_Error_Code_RESOURCE_EXHAUSTED, "oom");
    b->data = (uint8_t *)malloc(bytes ? bytes : 1);
    if (!b->data) { free(b); return mock_err(PJRT_Error_Code_RESOURCE_EXHAUSTED, "oom"); }
    if (bytes) memcpy(b->data, a->data, bytes);
    b->device = a->device;
    b->dtype = a->type;
    b->num_dims = a->num_dims;
    for (size_t i = 0; i < a->num_dims; i++) b->dims[i] = a->dims[i];
    b->byte_size = bytes;
    a->device->bytes_in_use += (int64_t)bytes;

    PJRT_Event *ev = (PJRT_Event *)calloc(1, sizeof *ev);
    if (!ev) {
        a->device->bytes_in_use -= (int64_t)bytes;
        free(b->data);
        free(b);
        return mock_err(PJRT_Error_Code_RESOURCE_EXHAUSTED, "oom");
    }
    ev->ready = 1;
    a->done_with_host_buffer = ev;
    a->buffer = b;
    return NULL;
}

static PJRT_Error *mock_buffer_destroy(PJRT_Buffer_Destroy_Args *a) {
    if (!a || a->struct_size < PJRT_Buffer_Destroy_Args_STRUCT_SIZE) {
        return mock_err(PJRT_Error_Code_INVALID_ARGUMENT, "bad Buffer_Destroy struct_size");
    }
    if (a->buffer) {
        if (a->buffer->device) a->buffer->device->bytes_in_use -= (int64_t)a->buffer->byte_size;
        free(a->buffer->data);
        free(a->buffer);
    }
    return NULL;
}

static PJRT_Error *mock_buffer_element_type(PJRT_Buffer_ElementType_Args *a) {
    if (!a || a->struct_size < PJRT_Buffer_ElementType_Args_STRUCT_SIZE || !a->buffer) {
        return mock_err(PJRT_Error_Code_INVALID_ARGUMENT, "bad Buffer_ElementType args");
    }
    a->type = a->buffer->dtype;
    return NULL;
}

static PJRT_Error *mock_buffer_dims(PJRT_Buffer_Dimensions_Args *a) {
    if (!a || a->struct_size < PJRT_Buffer_Dimensions_Args_STRUCT_SIZE || !a->buffer) {
        return mock_err(PJRT_Error_Code_INVALID_ARGUMENT, "bad Buffer_Dimensions args");
    }
    a->dims = a->buffer->dims;
    a->num_dims = a->buffer->num_dims;
    return NULL;
}

static PJRT_Error *mock_buffer_size(PJRT_Buffer_OnDeviceSizeInBytes_Args *a) {
    if (!a || a->struct_size < PJRT_Buffer_OnDeviceSizeInBytes_Args_STRUCT_SIZE || !a->buffer) {
        return mock_err(PJRT_Error_Code_INVALID_ARGUMENT, "bad Buffer_OnDeviceSizeInBytes args");
    }
    a->on_device_size_in_bytes = a->buffer->byte_size;
    return NULL;
}

static PJRT_Error *mock_buffer_to_host(PJRT_Buffer_ToHostBuffer_Args *a) {
    if (!a || a->struct_size < PJRT_Buffer_ToHostBuffer_Args_STRUCT_SIZE || !a->src) {
        return mock_err(PJRT_Error_Code_INVALID_ARGUMENT, "bad Buffer_ToHostBuffer args");
    }
    if (!a->dst) {
        a->dst_size = a->src->byte_size;
        return NULL;
    }
    if (a->dst_size < a->src->byte_size) {
        return mock_err(PJRT_Error_Code_INVALID_ARGUMENT, "destination host buffer too small");
    }
    if (a->src->byte_size) memcpy(a->dst, a->src->data, a->src->byte_size);
    PJRT_Event *ev = (PJRT_Event *)calloc(1, sizeof *ev);
    if (!ev) return mock_err(PJRT_Error_Code_RESOURCE_EXHAUSTED, "oom");
    ev->ready = 1;
    a->event = ev;
    return NULL;
}

static PJRT_Error *mock_client_compile(PJRT_Client_Compile_Args *a) {
    if (!a || a->struct_size < PJRT_Client_Compile_Args_STRUCT_SIZE || !a->client || !a->program) {
        return mock_err(PJRT_Error_Code_INVALID_ARGUMENT, "bad Client_Compile args");
    }
    if (a->program->struct_size < PJRT_Program_STRUCT_SIZE) {
        return mock_err(PJRT_Error_Code_INVALID_ARGUMENT, "bad PJRT_Program struct_size");
    }
    if (!a->program->format || a->program->format_size != 4 || memcmp(a->program->format, "mlir", 4) != 0) {
        return mock_err(PJRT_Error_Code_INVALID_ARGUMENT, "expected program format \"mlir\"");
    }
    /* Require a non-empty serialized CompileOptionsProto starting with field 3 (0x1a). */
    if (!a->compile_options || a->compile_options_size < 6 ||
        (uint8_t)a->compile_options[0] != 0x1au) {
        return mock_err(PJRT_Error_Code_INVALID_ARGUMENT, "missing or invalid CompileOptionsProto");
    }
    if (!a->program->code || a->program->code_size < 8 || memcmp(a->program->code, "module @", 8) != 0) {
        return mock_err(PJRT_Error_Code_INVALID_ARGUMENT, "invalid StableHLO MLIR: expected module @");
    }
    PJRT_LoadedExecutable *lx = (PJRT_LoadedExecutable *)calloc(1, sizeof *lx);
    if (!lx) return mock_err(PJRT_Error_Code_RESOURCE_EXHAUSTED, "oom");
    lx->inner.mlir = (char *)malloc(a->program->code_size + 1);
    if (!lx->inner.mlir) { free(lx); return mock_err(PJRT_Error_Code_RESOURCE_EXHAUSTED, "oom"); }
    memcpy(lx->inner.mlir, a->program->code, a->program->code_size);
    lx->inner.mlir[a->program->code_size] = '\0';
    lx->inner.mlir_len = a->program->code_size;
    lx->inner.is_add = strstr(lx->inner.mlir, "stablehlo.add") != NULL;
    a->executable = lx;
    return NULL;
}

static PJRT_Error *mock_loaded_exec_destroy(PJRT_LoadedExecutable_Destroy_Args *a) {
    if (!a || a->struct_size < PJRT_LoadedExecutable_Destroy_Args_STRUCT_SIZE) {
        return mock_err(PJRT_Error_Code_INVALID_ARGUMENT, "bad LoadedExecutable_Destroy struct_size");
    }
    if (a->executable) {
        free(a->executable->inner.mlir);
        free(a->executable);
    }
    return NULL;
}

static PJRT_Error *mock_loaded_exec_get(PJRT_LoadedExecutable_GetExecutable_Args *a) {
    if (!a || a->struct_size < PJRT_LoadedExecutable_GetExecutable_Args_STRUCT_SIZE || !a->loaded_executable) {
        return mock_err(PJRT_Error_Code_INVALID_ARGUMENT, "bad LoadedExecutable_GetExecutable args");
    }
    PJRT_Executable *ex = (PJRT_Executable *)calloc(1, sizeof *ex);
    if (!ex) return mock_err(PJRT_Error_Code_RESOURCE_EXHAUSTED, "oom");
    ex->mlir = (char *)malloc(a->loaded_executable->inner.mlir_len + 1);
    if (!ex->mlir) { free(ex); return mock_err(PJRT_Error_Code_RESOURCE_EXHAUSTED, "oom"); }
    memcpy(ex->mlir, a->loaded_executable->inner.mlir, a->loaded_executable->inner.mlir_len + 1);
    ex->mlir_len = a->loaded_executable->inner.mlir_len;
    ex->is_add = a->loaded_executable->inner.is_add;
    a->executable = ex;
    return NULL;
}

static PJRT_Error *mock_exec_destroy(PJRT_Executable_Destroy_Args *a) {
    if (!a || a->struct_size < PJRT_Executable_Destroy_Args_STRUCT_SIZE) {
        return mock_err(PJRT_Error_Code_INVALID_ARGUMENT, "bad Executable_Destroy struct_size");
    }
    if (a->executable) {
        free(a->executable->mlir);
        free(a->executable);
    }
    return NULL;
}

static void mock_serialized_deleter(PJRT_SerializedExecutable *se) {
    if (!se) return;
    free(se->bytes);
    free(se);
}

static PJRT_Error *mock_exec_serialize(PJRT_Executable_Serialize_Args *a) {
    if (!a || a->struct_size < PJRT_Executable_Serialize_Args_STRUCT_SIZE || !a->executable) {
        return mock_err(PJRT_Error_Code_INVALID_ARGUMENT, "bad Executable_Serialize args");
    }
    static const char magic[8] = "PSPJRT1";
    size_t total = 8 + a->executable->mlir_len;
    PJRT_SerializedExecutable *se = (PJRT_SerializedExecutable *)calloc(1, sizeof *se);
    if (!se) return mock_err(PJRT_Error_Code_RESOURCE_EXHAUSTED, "oom");
    se->bytes = (uint8_t *)malloc(total);
    if (!se->bytes) { free(se); return mock_err(PJRT_Error_Code_RESOURCE_EXHAUSTED, "oom"); }
    memcpy(se->bytes, magic, 8);
    memcpy(se->bytes + 8, a->executable->mlir, a->executable->mlir_len);
    se->len = total;
    a->serialized_bytes = (const char *)se->bytes;
    a->serialized_bytes_size = se->len;
    a->serialized_executable = se;
    a->serialized_executable_deleter = mock_serialized_deleter;
    return NULL;
}

static PJRT_Error *mock_exec_deserialize(PJRT_Executable_DeserializeAndLoad_Args *a) {
    if (!a || a->struct_size < PJRT_Executable_DeserializeAndLoad_Args_STRUCT_SIZE || !a->client) {
        return mock_err(PJRT_Error_Code_INVALID_ARGUMENT, "bad DeserializeAndLoad args");
    }
    if (!a->serialized_executable || a->serialized_executable_size < 16 ||
        memcmp(a->serialized_executable, "PSPJRT1", 8) != 0) {
        return mock_err(PJRT_Error_Code_INVALID_ARGUMENT, "corrupt serialized PJRT payload");
    }
    size_t mlir_len = a->serialized_executable_size - 8;
    PJRT_LoadedExecutable *lx = (PJRT_LoadedExecutable *)calloc(1, sizeof *lx);
    if (!lx) return mock_err(PJRT_Error_Code_RESOURCE_EXHAUSTED, "oom");
    lx->inner.mlir = (char *)malloc(mlir_len + 1);
    if (!lx->inner.mlir) { free(lx); return mock_err(PJRT_Error_Code_RESOURCE_EXHAUSTED, "oom"); }
    memcpy(lx->inner.mlir, a->serialized_executable + 8, mlir_len);
    lx->inner.mlir[mlir_len] = '\0';
    lx->inner.mlir_len = mlir_len;
    lx->inner.is_add = strstr(lx->inner.mlir, "stablehlo.add") != NULL;
    a->loaded_executable = lx;
    return NULL;
}

static PJRT_Error *mock_loaded_exec_execute(PJRT_LoadedExecutable_Execute_Args *a) {
    if (!a || a->struct_size < PJRT_LoadedExecutable_Execute_Args_STRUCT_SIZE || !a->executable || !a->options) {
        return mock_err(PJRT_Error_Code_INVALID_ARGUMENT, "bad Execute args");
    }
    if (a->options->struct_size < PJRT_ExecuteOptions_STRUCT_SIZE) {
        return mock_err(PJRT_Error_Code_INVALID_ARGUMENT, "bad ExecuteOptions struct_size");
    }
    if (!a->executable->inner.is_add || a->num_args != 2) {
        return mock_err(PJRT_Error_Code_UNIMPLEMENTED, "mock execute supports 2-arg stablehlo.add");
    }
    for (size_t d = 0; d < a->num_devices; d++) {
        PJRT_Buffer *lhs = a->argument_lists[d][0];
        PJRT_Buffer *rhs = a->argument_lists[d][1];
        if (!lhs || !rhs || lhs->dtype != PJRT_Buffer_Type_F32 || rhs->dtype != PJRT_Buffer_Type_F32 ||
            lhs->byte_size != rhs->byte_size) {
            return mock_err(PJRT_Error_Code_INVALID_ARGUMENT, "mismatched execute input buffers");
        }
        PJRT_Buffer *out = (PJRT_Buffer *)calloc(1, sizeof *out);
        if (!out) return mock_err(PJRT_Error_Code_RESOURCE_EXHAUSTED, "oom");
        out->data = (uint8_t *)malloc(lhs->byte_size ? lhs->byte_size : 1);
        if (!out->data) { free(out); return mock_err(PJRT_Error_Code_RESOURCE_EXHAUSTED, "oom"); }
        out->device = lhs->device;
        out->dtype = lhs->dtype;
        out->num_dims = lhs->num_dims;
        for (size_t k = 0; k < lhs->num_dims; k++) out->dims[k] = lhs->dims[k];
        out->byte_size = lhs->byte_size;
        size_t n = lhs->byte_size / sizeof(float);
        const float *pa = (const float *)lhs->data;
        const float *pb = (const float *)rhs->data;
        float *po = (float *)out->data;
        for (size_t i = 0; i < n; i++) po[i] = pa[i] + pb[i];
        out->device->bytes_in_use += (int64_t)out->byte_size;
        a->output_lists[d][0] = out;

        if (a->device_complete_events) {
            PJRT_Event *ev = (PJRT_Event *)calloc(1, sizeof *ev);
            if (!ev) return mock_err(PJRT_Error_Code_RESOURCE_EXHAUSTED, "oom");
            ev->ready = 0; /* becomes ready on PJRT_Event_Await to test async lifecycle */
            a->device_complete_events[d] = ev;
        }
    }
    return NULL;
}

static PJRT_Api g_mock_api = {
    .struct_size = PJRT_Api_STRUCT_SIZE,
    .extension_start = NULL,
    .pjrt_api_version = {
        .struct_size = PJRT_Api_Version_STRUCT_SIZE,
        .extension_start = NULL,
        .major_version = PJRT_API_MAJOR,
        .minor_version = PJRT_API_MINOR
    },
    .PJRT_Error_Destroy = mock_error_destroy,
    .PJRT_Error_Message = mock_error_message,
    .PJRT_Error_GetCode = mock_error_get_code,
    .PJRT_Plugin_Initialize = mock_plugin_init,
    .PJRT_Event_Destroy = mock_event_destroy,
    .PJRT_Event_IsReady = mock_event_is_ready,
    .PJRT_Event_Await = mock_event_await,
    .PJRT_Client_Create = mock_client_create,
    .PJRT_Client_Destroy = mock_client_destroy,
    .PJRT_Client_PlatformName = mock_client_platform_name,
    .PJRT_Client_ProcessIndex = mock_client_process_index,
    .PJRT_Client_PlatformVersion = mock_client_platform_version,
    .PJRT_Client_Devices = mock_client_devices,
    .PJRT_Client_AddressableDevices = mock_client_addressable_devices,
    .PJRT_Client_Compile = mock_client_compile,
    .PJRT_Client_BufferFromHostBuffer = mock_buffer_from_host,
    .PJRT_DeviceDescription_Id = mock_desc_id,
    .PJRT_DeviceDescription_Kind = mock_desc_kind,
    .PJRT_Device_GetDescription = mock_device_get_desc,
    .PJRT_Device_MemoryStats = mock_device_memory_stats,
    .PJRT_Executable_Destroy = mock_exec_destroy,
    .PJRT_Executable_Serialize = mock_exec_serialize,
    .PJRT_LoadedExecutable_Destroy = mock_loaded_exec_destroy,
    .PJRT_LoadedExecutable_GetExecutable = mock_loaded_exec_get,
    .PJRT_LoadedExecutable_Execute = mock_loaded_exec_execute,
    .PJRT_Executable_DeserializeAndLoad = mock_exec_deserialize,
    .PJRT_Buffer_Destroy = mock_buffer_destroy,
    .PJRT_Buffer_ElementType = mock_buffer_element_type,
    .PJRT_Buffer_Dimensions = mock_buffer_dims,
    .PJRT_Buffer_OnDeviceSizeInBytes = mock_buffer_size,
    .PJRT_Buffer_ToHostBuffer = mock_buffer_to_host
};

static PJRT_Api g_bad_major_api;
static PJRT_Api g_bad_size_api;

const PJRT_Api *GetPjrtApi(void) {
    const char *mode = getenv("OA_MOCK_PJRT_BAD_ABI");
    if (mode && strcmp(mode, "major") == 0) {
        g_bad_major_api = g_mock_api;
        g_bad_major_api.pjrt_api_version.major_version = 99;
        return &g_bad_major_api;
    }
    if (mode && strcmp(mode, "size") == 0) {
        g_bad_size_api = g_mock_api;
        g_bad_size_api.struct_size = 16;
        return &g_bad_size_api;
    }
    return &g_mock_api;
}
