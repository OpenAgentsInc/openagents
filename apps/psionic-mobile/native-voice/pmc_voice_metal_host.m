/* Firm reason: 5 (Compact iOS / iOS Simulator / macOS Metal 3 compute host implementing
   vendor/psionic/psionic/platform/metal-host.h for <0.7 GiB .pq8 Parakeet & Nemotron
   mobile ASR packs, with zero macOS-only crt_externs dependencies and <=150 ms background
   GPU drain safety; linked strictly into PsionicMobile and never into app extensions). */
#import <Foundation/Foundation.h>
#import <Metal/Metal.h>
#include <TargetConditionals.h>
#include "metal-host.h"
#include <pthread.h>
#include <stdatomic.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

typedef struct {
    void      *buf;      /* retained id<MTLBuffer> */
    uint64_t   gpu_addr;
    NSUInteger length;
    void      *contents;
    int        is_ro;
} PmMobileBuf;

typedef struct {
    void      *pso;      /* retained id<MTLComputePipelineState> */
    NSUInteger max_threads;
} PmMobileKernel;

typedef struct {
    void    *commands;   /* retained id<MTLCommandBuffer> */
    void    *encoder;    /* retained id<MTLComputeCommandEncoder> */
    PmKernel last_pipeline;
} PmMobileBatch;

static pthread_mutex_t g_pm_mu = PTHREAD_MUTEX_INITIALIZER;
static id<MTLDevice> g_pm_device = nil;
static id<MTLCommandQueue> g_pm_queue = nil;
static id<MTLFence> g_pm_fence = nil;
static int g_pm_fence_armed = 0;
static id<MTLBuffer> g_pm_errors = nil;
static NSMutableArray<id<MTLBuffer>> *g_pm_live_rw = nil;
static NSMutableArray<id<MTLBuffer>> *g_pm_live_ro = nil;
static __thread char g_pm_log_buf[4096];
static char g_pm_device_name_buf[256] = "";
static _Atomic int64_t g_pm_batch_count = 0;
static _Atomic int64_t g_pm_gpu_error_count = 0;

static void pm_mobile_note(const char *fmt, ...) {
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(g_pm_log_buf, sizeof(g_pm_log_buf), fmt, ap);
    va_end(ap);
}

static double pm_mobile_now_s(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (double)ts.tv_sec + 1e-9 * (double)ts.tv_nsec;
}

const char *pm_log(void) {
    return g_pm_log_buf;
}

PmStatus pm_memory(PmDeviceInfo *info) {
    if (!g_pm_device || !info) return PM_ABSENT;
    info->working_set_bytes = (size_t)g_pm_device.recommendedMaxWorkingSetSize;
    info->max_buffer_bytes = (size_t)g_pm_device.maxBufferLength;
    info->allocated_bytes = (size_t)g_pm_device.currentAllocatedSize;
    return PM_OK;
}

PmStatus pm_open(PmDeviceInfo *info) {
    @autoreleasepool {
        pthread_mutex_lock(&g_pm_mu);
        if (!g_pm_device) {
            id<MTLDevice> dev = MTLCreateSystemDefaultDevice();
            if (!dev) {
                pthread_mutex_unlock(&g_pm_mu);
                pm_mobile_note("no Metal GPU device");
                return PM_ABSENT;
            }
#if TARGET_OS_SIMULATOR
            id<MTLBuffer> probeBuf = [dev newBufferWithLength:16 options:MTLResourceStorageModeShared];
            BOOL has_gpu_addr = ([dev supportsFamily:MTLGPUFamilyApple7]
                || [dev supportsFamily:MTLGPUFamilyMetal3]
                || [dev supportsFamily:MTLGPUFamilyCommon3])
                && (probeBuf != nil && probeBuf.gpuAddress != 0);
#else
            BOOL has_gpu_addr = [dev supportsFamily:MTLGPUFamilyApple7]
                || [dev supportsFamily:MTLGPUFamilyMetal3];
#endif
            if (!has_gpu_addr) {
                pthread_mutex_unlock(&g_pm_mu);
                pm_mobile_note("Metal GPU lacks Apple7/Metal3 buffer gpuAddress support");
                return PM_ABSENT;
            }
            id<MTLCommandQueue> q = [dev newCommandQueue];
            id<MTLBuffer> errs = [dev newBufferWithLength:64
                                                  options:MTLResourceStorageModeShared | MTLResourceHazardTrackingModeUntracked];
            if (!q || !errs) {
                pthread_mutex_unlock(&g_pm_mu);
                pm_mobile_note("cannot create Metal command queue or error buffer");
                return PM_MEMORY;
            }
            memset(errs.contents, 0, 64);
            g_pm_device = dev;
            g_pm_queue = q;
            g_pm_fence = [dev newFence];
            g_pm_fence_armed = 0;
            g_pm_errors = errs;
            g_pm_live_rw = [NSMutableArray array];
            g_pm_live_ro = [NSMutableArray array];
            snprintf(
                g_pm_device_name_buf,
                sizeof(g_pm_device_name_buf),
                "%s",
                dev.name ? dev.name.UTF8String : "Apple Metal GPU"
            );
        }
        pthread_mutex_unlock(&g_pm_mu);

        if (info) {
            memset(info, 0, sizeof(*info));
            snprintf(info->name, sizeof(info->name), "%s", g_pm_device.name.UTF8String);
            info->unified_memory = g_pm_device.hasUnifiedMemory ? 1 : 0;
            for (int n = 10; n >= 1; n--) {
                if ([g_pm_device supportsFamily:(MTLGPUFamily)(MTLGPUFamilyApple1 + n - 1)]) {
                    info->apple_family = n;
                    break;
                }
            }
            return pm_memory(info);
        }
        return PM_OK;
    }
}

static PmStatus pm_compile_impl(
    const char *source,
    size_t length,
    const char *name,
    int fast_math,
    PmModule *module,
    double *seconds
) {
    if (!source || length == 0 || !module) {
        pm_mobile_note("invalid pm_compile arguments");
        return PM_ARGUMENT;
    }
    *module = NULL;
    if (seconds) *seconds = 0.0;
    @autoreleasepool {
        if (!g_pm_device) {
            PmDeviceInfo dummy;
            PmStatus os = pm_open(&dummy);
            if (os != PM_OK) return os;
        }
        double t0 = pm_mobile_now_s();
        NSString *src = [[NSString alloc] initWithBytes:source length:length encoding:NSUTF8StringEncoding];
        if (!src) {
            pm_mobile_note("cannot decode Metal shader UTF-8 (%s)", name ? name : "unnamed");
            return PM_COMPILE;
        }
        MTLCompileOptions *opts = [[MTLCompileOptions alloc] init];
        opts.languageVersion = MTLLanguageVersion3_1;
        if (@available(iOS 18.0, macOS 15.0, *)) {
            opts.mathMode = fast_math ? MTLMathModeFast : MTLMathModeSafe;
        } else {
            #pragma clang diagnostic push
            #pragma clang diagnostic ignored "-Wdeprecated-declarations"
            opts.fastMathEnabled = fast_math ? YES : NO;
            #pragma clang diagnostic pop
        }
        NSError *err = nil;
        id<MTLLibrary> lib = [g_pm_device newLibraryWithSource:src options:opts error:&err];
        if (seconds) *seconds = pm_mobile_now_s() - t0;
        if (!lib) {
            pm_mobile_note("%s", err ? err.localizedDescription.UTF8String : "Metal shader compile failed");
            return PM_COMPILE;
        }
        *module = (__bridge_retained void *)lib;
        return PM_OK;
    }
}

PmStatus pm_compile(const char *source, size_t length, const char *name, PmModule *module, double *seconds) {
    return pm_compile_impl(source, length, name, 0, module, seconds);
}

PmStatus pm_compile_fast(const char *source, size_t length, const char *name, PmModule *module, double *seconds) {
    return pm_compile_impl(source, length, name, 1, module, seconds);
}

PmStatus pm_kernel(PmModule module, const char *name, PmKernel *kernel) {
    if (!module || !name || !kernel) return PM_ARGUMENT;
    *kernel = NULL;
    @autoreleasepool {
        id<MTLLibrary> lib = (__bridge id<MTLLibrary>)module;
        NSString *fnName = [NSString stringWithUTF8String:name];
        id<MTLFunction> fn = [lib newFunctionWithName:fnName];
        if (!fn) {
            pm_mobile_note("missing Metal kernel %s", name);
            return PM_COMPILE;
        }
        NSError *err = nil;
        id<MTLComputePipelineState> pso = [g_pm_device newComputePipelineStateWithFunction:fn error:&err];
        if (!pso) {
            pm_mobile_note("pipeline %s failed: %s", name, err ? err.localizedDescription.UTF8String : "unknown");
            return PM_COMPILE;
        }
        PmMobileKernel *k = (PmMobileKernel *)calloc(1, sizeof(*k));
        if (!k) return PM_MEMORY;
        k->pso = (__bridge_retained void *)pso;
        k->max_threads = pso.maxTotalThreadsPerThreadgroup;
        *kernel = k;
        return PM_OK;
    }
}

PmStatus pm_kernels_batch(PmModule module, const char *const *names, int count, PmKernel *out_kernels) {
    if (!module || !names || count < 0 || !out_kernels) return PM_ARGUMENT;
    memset(out_kernels, 0, (size_t)count * sizeof(PmKernel));
    for (int i = 0; i < count; i++) {
        PmStatus st = pm_kernel(module, names[i], &out_kernels[i]);
        if (st != PM_OK) {
            for (int j = 0; j < i; j++) {
                pm_kernel_free(out_kernels[j]);
                out_kernels[j] = NULL;
            }
            return st;
        }
    }
    return PM_OK;
}

PmStatus pm_kernel_free(PmKernel kernel) {
    if (!kernel) return PM_OK;
    @autoreleasepool {
        PmMobileKernel *k = (PmMobileKernel *)kernel;
        if (k->pso) {
            id<MTLComputePipelineState> pso = (__bridge_transfer id<MTLComputePipelineState>)k->pso;
            (void)pso;
        }
        free(k);
        return PM_OK;
    }
}

PmStatus pm_unload(PmModule module) {
    if (!module) return PM_OK;
    @autoreleasepool {
        id<MTLLibrary> lib = (__bridge_transfer id<MTLLibrary>)module;
        (void)lib;
        return PM_OK;
    }
}

static PmStatus pm_register_buf_locked(id<MTLBuffer> b, int ro, PmBuffer *out_buf) {
    PmMobileBuf *mb = (PmMobileBuf *)calloc(1, sizeof(*mb));
    if (!mb) return PM_MEMORY;
    mb->gpu_addr = b.gpuAddress;
    mb->length = b.length;
    mb->contents = b.contents;
    mb->is_ro = ro ? 1 : 0;
    if (ro) [g_pm_live_ro addObject:b];
    else [g_pm_live_rw addObject:b];
    mb->buf = (__bridge_retained void *)b;
    *out_buf = mb;
    return PM_OK;
}

static PmStatus pm_alloc_impl(size_t bytes, PmBuffer *buffer, int zero) {
    if (!buffer) return PM_ARGUMENT;
    *buffer = NULL;
    @autoreleasepool {
        if (!g_pm_device) {
            PmDeviceInfo dummy;
            PmStatus os = pm_open(&dummy);
            if (os != PM_OK) return os;
        }
        size_t sz = bytes > 0 ? bytes : 16;
        id<MTLBuffer> b = [g_pm_device newBufferWithLength:sz
                                                   options:MTLResourceStorageModeShared | MTLResourceHazardTrackingModeUntracked];
        if (!b) {
            pm_mobile_note("cannot allocate %zu Metal bytes", sz);
            return PM_MEMORY;
        }
        if (zero && b.contents) memset(b.contents, 0, sz);
        pthread_mutex_lock(&g_pm_mu);
        PmStatus st = pm_register_buf_locked(b, 0, buffer);
        pthread_mutex_unlock(&g_pm_mu);
        return st;
    }
}

PmStatus pm_alloc(size_t bytes, PmBuffer *buffer) {
    return pm_alloc_impl(bytes, buffer, 1);
}

PmStatus pm_alloc_unset(size_t bytes, PmBuffer *buffer) {
    return pm_alloc_impl(bytes, buffer, 0);
}

PmStatus pm_wrap(void *bytes, size_t length, PmBuffer *buffer) {
    if (!buffer) return PM_ARGUMENT;
    *buffer = NULL;
    @autoreleasepool {
        if (!g_pm_device) {
            PmDeviceInfo dummy;
            PmStatus os = pm_open(&dummy);
            if (os != PM_OK) return os;
        }
        size_t page = (size_t)getpagesize();
        if (!bytes || length == 0 || ((uintptr_t)bytes % page) != 0 || (length % page) != 0) {
            pm_mobile_note("pm_wrap requires page-aligned pointer and length");
            return PM_ARGUMENT;
        }
        id<MTLBuffer> b = [g_pm_device newBufferWithBytesNoCopy:bytes
                                                         length:length
                                                        options:MTLResourceStorageModeShared | MTLResourceHazardTrackingModeUntracked
                                                    deallocator:nil];
        if (!b) {
            pm_mobile_note("cannot zero-copy wrap %zu bytes", length);
            return PM_MEMORY;
        }
        pthread_mutex_lock(&g_pm_mu);
        PmStatus st = pm_register_buf_locked(b, 1, buffer);
        pthread_mutex_unlock(&g_pm_mu);
        return st;
    }
}

void pm_mark_readonly(PmBuffer buffer) {
    if (!buffer) return;
    pthread_mutex_lock(&g_pm_mu);
    PmMobileBuf *mb = (PmMobileBuf *)buffer;
    id<MTLBuffer> b = (__bridge id<MTLBuffer>)mb->buf;
    mb->is_ro = 1;
    if ([g_pm_live_rw containsObject:b]) {
        [g_pm_live_rw removeObjectIdenticalTo:b];
        [g_pm_live_ro addObject:b];
    }
    pthread_mutex_unlock(&g_pm_mu);
}

PmStatus pm_zero_buffer(PmBuffer buffer, size_t offset, size_t bytes) {
    if (!buffer) return PM_ARGUMENT;
    PmMobileBuf *mb = (PmMobileBuf *)buffer;
    if (offset > (size_t)mb->length) return PM_ARGUMENT;
    size_t max_len = (size_t)mb->length - offset;
    size_t len = (bytes == 0 || bytes > max_len) ? max_len : bytes;
    if (len == 0) return PM_OK;
    if (mb->contents) {
        memset((uint8_t *)mb->contents + offset, 0, len);
        return PM_OK;
    }
    return PM_DEVICE;
}

PmStatus pm_free(PmBuffer buffer) {
    if (!buffer) return PM_OK;
    @autoreleasepool {
        PmMobileBuf *mb = (PmMobileBuf *)buffer;
        id<MTLBuffer> b = (__bridge_transfer id<MTLBuffer>)mb->buf;
        pthread_mutex_lock(&g_pm_mu);
        if (b) {
            [g_pm_live_rw removeObjectIdenticalTo:b];
            [g_pm_live_ro removeObjectIdenticalTo:b];
        }
        pthread_mutex_unlock(&g_pm_mu);
        free(mb);
        return PM_OK;
    }
}

void *pm_contents(PmBuffer buffer) {
    if (!buffer) return NULL;
    return ((PmMobileBuf *)buffer)->contents;
}

static PmStatus pm_begin_impl(PmBatch *batch, MTLDispatchType dtype) {
    if (!batch) return PM_ARGUMENT;
    *batch = NULL;
    @autoreleasepool {
        if (!g_pm_device || !g_pm_queue || !g_pm_errors) return PM_ABSENT;
        id<MTLCommandBuffer> cmds = [g_pm_queue commandBuffer];
        if (!cmds) {
            pm_mobile_note("cannot create Metal command buffer");
            return PM_DEVICE;
        }
        id<MTLComputeCommandEncoder> enc = [cmds computeCommandEncoderWithDispatchType:dtype];
        if (!enc) {
            pm_mobile_note("cannot create Metal compute encoder");
            return PM_DEVICE;
        }
        pthread_mutex_lock(&g_pm_mu);
        uint32_t *err_words = (uint32_t *)g_pm_errors.contents;
        err_words[0] = 0;
        err_words[1] = 0;
        if (g_pm_fence_armed && g_pm_fence) {
            [enc waitForFence:g_pm_fence];
        }
        for (id<MTLBuffer> rw in g_pm_live_rw) {
            [enc useResource:rw usage:MTLResourceUsageRead | MTLResourceUsageWrite];
        }
        for (id<MTLBuffer> ro in g_pm_live_ro) {
            [enc useResource:ro usage:MTLResourceUsageRead];
        }
        [enc setBuffer:g_pm_errors offset:0 atIndex:1];
        pthread_mutex_unlock(&g_pm_mu);

        PmMobileBatch *mb = (PmMobileBatch *)calloc(1, sizeof(*mb));
        if (!mb) {
            [enc endEncoding];
            return PM_MEMORY;
        }
        mb->commands = (__bridge_retained void *)cmds;
        mb->encoder = (__bridge_retained void *)enc;
        mb->last_pipeline = NULL;
        *batch = mb;
        return PM_OK;
    }
}

PmStatus pm_begin(PmBatch *batch) {
    return pm_begin_impl(batch, MTLDispatchTypeSerial);
}

PmStatus pm_begin_concurrent(PmBatch *batch) {
    return pm_begin_impl(batch, MTLDispatchTypeConcurrent);
}

void pm_barrier(PmBatch batch) {
    if (!batch) return;
    PmMobileBatch *mb = (PmMobileBatch *)batch;
    id<MTLComputeCommandEncoder> enc = (__bridge id<MTLComputeCommandEncoder>)mb->encoder;
    [enc memoryBarrierWithScope:MTLBarrierScopeBuffers];
}

PmStatus pm_launch(
    PmBatch batch,
    PmKernel kernel,
    int64_t items,
    int lanes,
    int block,
    const PmArg *args,
    int count
) {
    if (!batch || !kernel) return PM_ARGUMENT;
    if (items < 0 || (lanes != 1 && (lanes % 32 != 0 || lanes > 1024)) || count < 0 || count > 32) {
        pm_mobile_note("malformed pm_launch parameters");
        return PM_ARGUMENT;
    }
    if (items == 0) return PM_OK;

    uint8_t arg_block[8 + 32 * 16];
    size_t at = 8;
    memcpy(arg_block, &items, 8);

    for (int i = 0; i < count; i++) {
        const PmArg *a = &args[i];
        switch (a->kind) {
        case PM_ARG_INT:
            memcpy(arg_block + at, &a->i, 8);
            at += 8;
            break;
        case PM_ARG_U32: {
            uint64_t v = (uint32_t)a->i;
            memcpy(arg_block + at, &v, 8);
            at += 8;
            break;
        }
        case PM_ARG_F32: {
            float v = (float)a->f;
            uint64_t z = 0;
            memcpy(&z, &v, 4);
            memcpy(arg_block + at, &z, 8);
            at += 8;
            break;
        }
        case PM_ARG_F64: {
            float hi = (float)a->f;
            float lo = (float)(a->f - (double)hi);
            memcpy(arg_block + at, &hi, 4);
            memcpy(arg_block + at + 4, &lo, 4);
            at += 8;
            break;
        }
        case PM_ARG_VIEW: {
            PmMobileBuf *bi = (PmMobileBuf *)a->buffer;
            if (!bi || a->offset < 0 || a->count < 0 ||
                (NSUInteger)a->offset > bi->length ||
                (NSUInteger)a->count > bi->length - (NSUInteger)a->offset) {
                pm_mobile_note("pm_launch view argument %d out of bounds", i);
                return PM_ARGUMENT;
            }
            uint64_t addr = bi->gpu_addr + (uint64_t)a->offset;
            memcpy(arg_block + at, &addr, 8);
            memcpy(arg_block + at + 8, &a->count, 8);
            at += 16;
            break;
        }
        default:
            pm_mobile_note("unknown pm_launch argument kind %d", (int)a->kind);
            return PM_ARGUMENT;
        }
    }

    PmMobileBatch *mb = (PmMobileBatch *)batch;
    PmMobileKernel *mk = (PmMobileKernel *)kernel;
    id<MTLComputeCommandEncoder> enc = (__bridge id<MTLComputeCommandEncoder>)mb->encoder;
    if (mb->last_pipeline != kernel) {
        [enc setComputePipelineState:(__bridge id<MTLComputePipelineState>)mk->pso];
        mb->last_pipeline = kernel;
    }
    [enc setBytes:arg_block length:at atIndex:0];

    if (lanes > 32) {
        [enc dispatchThreadgroups:MTLSizeMake((NSUInteger)items, 1, 1)
            threadsPerThreadgroup:MTLSizeMake((NSUInteger)lanes, 1, 1)];
        return PM_OK;
    }

    NSUInteger threads = (NSUInteger)items * (NSUInteger)lanes;
    NSUInteger limit = mk->max_threads;
    NSUInteger group = block > 0 ? (NSUInteger)block : 128;
    if (threads < group) group = ((threads + 31) / 32) * 32;
    if (group > limit) group = limit;
    group = (group / 32) * 32;
    if (group == 0) {
        pm_mobile_note("pipeline allows fewer than 32 threads per group");
        return PM_ARGUMENT;
    }
    [enc dispatchThreads:MTLSizeMake(threads, 1, 1)
   threadsPerThreadgroup:MTLSizeMake(group, 1, 1)];
    return PM_OK;
}

PmStatus pm_wait(PmBatch batch, double *gpu_seconds) {
    if (!batch) return PM_ARGUMENT;
    @autoreleasepool {
        PmMobileBatch *mb = (PmMobileBatch *)batch;
        id<MTLComputeCommandEncoder> enc = mb->encoder
            ? (__bridge_transfer id<MTLComputeCommandEncoder>)mb->encoder
            : nil;
        id<MTLCommandBuffer> cmds = (__bridge_transfer id<MTLCommandBuffer>)mb->commands;
        free(mb);

        pthread_mutex_lock(&g_pm_mu);
        if (enc) {
            if (g_pm_fence) {
                [enc updateFence:g_pm_fence];
                g_pm_fence_armed = 1;
            }
            [enc endEncoding];
        }
        pthread_mutex_unlock(&g_pm_mu);

        [cmds commit];
        [cmds waitUntilCompleted];
        if (gpu_seconds) {
            *gpu_seconds = cmds.GPUEndTime - cmds.GPUStartTime;
        }
        if (cmds.status != MTLCommandBufferStatusCompleted) {
            atomic_fetch_add_explicit(&g_pm_gpu_error_count, 1, memory_order_relaxed);
            pm_mobile_note(
                "Metal command buffer failed: %s",
                cmds.error ? cmds.error.localizedDescription.UTF8String : "unknown"
            );
            return PM_DEVICE;
        }
        const uint32_t *err_words = (const uint32_t *)g_pm_errors.contents;
        if (err_words[0] != 0) {
            atomic_fetch_add_explicit(&g_pm_gpu_error_count, 1, memory_order_relaxed);
            pm_mobile_note(
                "%u Coax kernel checks failed (line %u)",
                err_words[0],
                err_words[1]
            );
            return PM_CHECK;
        }
        atomic_fetch_add_explicit(&g_pm_batch_count, 1, memory_order_relaxed);
        return PM_OK;
    }
}

int64_t pmc_voice_metal_batch_count(void) {
    return atomic_load_explicit(&g_pm_batch_count, memory_order_relaxed);
}

int64_t pmc_voice_metal_gpu_error_count(void) {
    return atomic_load_explicit(&g_pm_gpu_error_count, memory_order_relaxed);
}

int64_t pmc_voice_metal_allocated_bytes(void) {
    @autoreleasepool {
        pthread_mutex_lock(&g_pm_mu);
        id<MTLDevice> dev = g_pm_device;
        pthread_mutex_unlock(&g_pm_mu);
        if (!dev) return 0;
        return (int64_t)dev.currentAllocatedSize;
    }
}

const char *pmc_voice_metal_device_name(void) {
    static __thread char tl_dev_name[256];
    pthread_mutex_lock(&g_pm_mu);
    snprintf(tl_dev_name, sizeof(tl_dev_name), "%s", g_pm_device_name_buf);
    pthread_mutex_unlock(&g_pm_mu);
    return tl_dev_name;
}
