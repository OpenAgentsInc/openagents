/* Device effects for Coax-generated CUDA kernels (see cuda-host.h).
   The driver API and NVRTC are reached through dlopen (LoadLibraryA on
   Windows); their few types are declared here, so no CUDA header or toolkit
   is needed to build, and one source serves Linux and Windows. */
#define _GNU_SOURCE
#include "cuda-host.h"
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
/* The driver API is __stdcall on Windows; on x86_64 that is the one ABI. */
/* For a full path, LOAD_WITH_ALTERED_SEARCH_PATH looks for the DLL's own
   dependencies (nvrtc-builtins64_*.dll) in its folder; a bare name loads as usual. */
static void *pc_lib_open(const char *path) {
    int full = strchr(path, '\\') || strchr(path, '/');
    return (void *)LoadLibraryExA(path, NULL, full ? LOAD_WITH_ALTERED_SEARCH_PATH : 0);
}
static void *pc_lib_symbol(void *lib, const char *name) { return (void *)(uintptr_t)GetProcAddress((HMODULE)lib, name); }
static double pc_now(void) {
    LARGE_INTEGER f, c;
    QueryPerformanceFrequency(&f);
    QueryPerformanceCounter(&c);
    return (double)c.QuadPart / (double)f.QuadPart;
}
#else
#include <dlfcn.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>
static void *pc_lib_open(const char *path) { return dlopen(path, RTLD_NOW | RTLD_LOCAL); }
static void *pc_lib_symbol(void *lib, const char *name) { return dlsym(lib, name); }
static double pc_now(void) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return (double)t.tv_sec + 1e-9 * (double)t.tv_nsec;
}
#endif

typedef int CUresult;
typedef int CUdevice;
typedef void *CUcontext;
/* Legacy driver entry points below use CUDA_KERNEL_NODE_PARAMS_v1. */
typedef struct {
    PcKernel func;
    unsigned gridDimX,gridDimY,gridDimZ,blockDimX,blockDimY,blockDimZ,sharedMemBytes;
    void **kernelParams, **extra;
} PcNodeParams;
typedef struct {void *graph,*exec;void **nodes;size_t count,capacity;} PcProgramData;
typedef struct {int64_t i;uint32_t u;float f;double d;struct {PcBuffer data;int64_t count;} v;} PcSlot;

static struct {
    void *cuda, *nvrtc;
    CUcontext context;
    CUdevice device;
    int major, minor, driver_version, ready;
    char log[16384];
    CUresult (*cuInit)(unsigned);
    CUresult (*cuDriverGetVersion)(int *);
    CUresult (*cuDeviceGetCount)(int *);
    CUresult (*cuDeviceGet)(CUdevice *, int);
    CUresult (*cuDeviceGetName)(char *, int, CUdevice);
    CUresult (*cuDeviceGetAttribute)(int *, int, CUdevice);
    CUresult (*cuDevicePrimaryCtxRetain)(CUcontext *, CUdevice);
    CUresult (*cuCtxSetCurrent)(CUcontext);
    CUresult (*cuCtxSynchronize)(void);
    CUresult (*cuMemGetInfo)(size_t *, size_t *);
    CUresult (*cuModuleLoadDataEx)(PcModule *, const void *, unsigned, void *, void **);
    CUresult (*cuModuleUnload)(PcModule);
    CUresult (*cuModuleGetFunction)(PcKernel *, PcModule, const char *);
    CUresult (*cuMemAlloc)(PcBuffer *, size_t);
    CUresult (*cuMemFree)(PcBuffer);
    CUresult (*cuMemAllocHost)(void **, size_t);
    CUresult (*cuMemFreeHost)(void *);
    CUresult (*cuMemcpyHtoDAsync)(PcBuffer, const void *, size_t, PcStream);
    CUresult (*cuMemcpyDtoHAsync)(void *, PcBuffer, size_t, PcStream);
    CUresult (*cuMemsetD32Async)(PcBuffer, unsigned, size_t, PcStream);
    CUresult (*cuStreamCreate)(PcStream *, unsigned);
    CUresult (*cuStreamSynchronize)(PcStream);
    CUresult (*cuStreamDestroy)(PcStream);
    CUresult (*cuStreamBeginCapture)(PcStream, int);
    CUresult (*cuStreamEndCapture)(PcStream, void **);
    CUresult (*cuGraphInstantiate)(void **, void *, unsigned long long);
    CUresult (*cuGraphCreate)(void **, unsigned);
    CUresult (*cuGraphAddKernelNode)(void **,void *,const void *const *,size_t,const PcNodeParams *);
    CUresult (*cuGraphExecKernelNodeSetParams)(void *,void *,const PcNodeParams *);
    CUresult (*cuGraphLaunch)(void *, PcStream);
    CUresult (*cuGraphDestroy)(void *);
    CUresult (*cuGraphExecDestroy)(void *);
    CUresult (*cuStreamWaitEvent)(PcStream, PcEvent, unsigned);
    CUresult (*cuEventCreate)(PcEvent *, unsigned);
    CUresult (*cuEventDestroy)(PcEvent);
    CUresult (*cuEventRecord)(PcEvent, PcStream);
    CUresult (*cuEventElapsedTime)(float *, PcEvent, PcEvent);
    CUresult (*cuLaunchKernel)(PcKernel, unsigned, unsigned, unsigned, unsigned, unsigned, unsigned, unsigned, PcStream, void **, void **);
    CUresult (*cuGetErrorString)(CUresult, const char **);
    int (*nvrtcCreateProgram)(void **, const char *, const char *, int, const char *const *, const char *const *);
    int (*nvrtcCompileProgram)(void *, int, const char *const *);
    int (*nvrtcGetPTXSize)(void *, size_t *);
    int (*nvrtcGetPTX)(void *, char *);
    int (*nvrtcGetProgramLogSize)(void *, size_t *);
    int (*nvrtcGetProgramLog)(void *, char *);
    int (*nvrtcDestroyProgram)(void **);
} g;

static void note(const char *fmt, ...) {
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(g.log, sizeof g.log, fmt, ap);
    va_end(ap);
}
const char *pc_log(void) { return g.log; }

static PcStatus check(CUresult r, const char *what) {
    if (r == 0) return PC_OK;
    const char *text = "unknown";
    if (g.cuGetErrorString) g.cuGetErrorString(r, &text);
    note("%s failed: CUDA error %d (%s)", what, r, text ? text : "unknown");
    return PC_DRIVER;
}

#define LOAD(lib, sym, name)                                         \
    do {                                                             \
        *(void **)&g.sym = pc_lib_symbol(lib, name);                        \
        if (!g.sym) { note("missing symbol %s", name); return 0; }   \
    } while (0)

static int load_cuda(void) {
#ifdef _WIN32
    const char *wanted = "nvcuda.dll";
    const char *paths[] = {"nvcuda.dll"};
#else
    const char *wanted = "libcuda.so.1";
    const char *paths[] = {"libcuda.so.1", "/run/opengl-driver/lib/libcuda.so.1", "/usr/lib/x86_64-linux-gnu/libcuda.so.1"};
#endif
    const char *override = getenv("PSIONIC_LIBCUDA");
    if (override && *override) {
        g.cuda = pc_lib_open(override);
        if (!g.cuda) { note("no CUDA driver library (%s)", override); return 0; }
    } else {
        for (size_t i = 0; i < sizeof paths / sizeof *paths && !g.cuda; i++)
            if (paths[i] && *paths[i]) g.cuda = pc_lib_open(paths[i]);
        if (!g.cuda) { note("no CUDA driver library (%s)", wanted); return 0; }
    }
    LOAD(g.cuda, cuInit, "cuInit");
    LOAD(g.cuda, cuDriverGetVersion, "cuDriverGetVersion");
    LOAD(g.cuda, cuDeviceGetCount, "cuDeviceGetCount");
    LOAD(g.cuda, cuDeviceGet, "cuDeviceGet");
    LOAD(g.cuda, cuDeviceGetName, "cuDeviceGetName");
    LOAD(g.cuda, cuDeviceGetAttribute, "cuDeviceGetAttribute");
    LOAD(g.cuda, cuDevicePrimaryCtxRetain, "cuDevicePrimaryCtxRetain");
    LOAD(g.cuda, cuCtxSetCurrent, "cuCtxSetCurrent");
    LOAD(g.cuda, cuCtxSynchronize, "cuCtxSynchronize");
    LOAD(g.cuda, cuMemGetInfo, "cuMemGetInfo_v2");
    LOAD(g.cuda, cuModuleLoadDataEx, "cuModuleLoadDataEx");
    LOAD(g.cuda, cuModuleUnload, "cuModuleUnload");
    LOAD(g.cuda, cuModuleGetFunction, "cuModuleGetFunction");
    LOAD(g.cuda, cuMemAlloc, "cuMemAlloc_v2");
    LOAD(g.cuda, cuMemFree, "cuMemFree_v2");
    LOAD(g.cuda, cuMemAllocHost, "cuMemAllocHost_v2");
    LOAD(g.cuda, cuMemFreeHost, "cuMemFreeHost");
    LOAD(g.cuda, cuMemcpyHtoDAsync, "cuMemcpyHtoDAsync_v2");
    LOAD(g.cuda, cuMemcpyDtoHAsync, "cuMemcpyDtoHAsync_v2");
    LOAD(g.cuda, cuMemsetD32Async, "cuMemsetD32Async");
    LOAD(g.cuda, cuStreamCreate, "cuStreamCreate");
    LOAD(g.cuda, cuStreamSynchronize, "cuStreamSynchronize");
    LOAD(g.cuda, cuStreamDestroy, "cuStreamDestroy_v2");
    LOAD(g.cuda, cuStreamBeginCapture, "cuStreamBeginCapture_v2");
    LOAD(g.cuda, cuStreamEndCapture, "cuStreamEndCapture");
    LOAD(g.cuda, cuGraphInstantiate, "cuGraphInstantiateWithFlags");
    LOAD(g.cuda, cuGraphCreate, "cuGraphCreate");
    LOAD(g.cuda, cuGraphAddKernelNode, "cuGraphAddKernelNode");
    LOAD(g.cuda, cuGraphExecKernelNodeSetParams, "cuGraphExecKernelNodeSetParams");
    LOAD(g.cuda, cuGraphLaunch, "cuGraphLaunch");
    LOAD(g.cuda, cuGraphDestroy, "cuGraphDestroy");
    LOAD(g.cuda, cuGraphExecDestroy, "cuGraphExecDestroy");
    LOAD(g.cuda, cuEventDestroy, "cuEventDestroy_v2");
    LOAD(g.cuda, cuStreamWaitEvent, "cuStreamWaitEvent");
    LOAD(g.cuda, cuEventCreate, "cuEventCreate");
    LOAD(g.cuda, cuEventRecord, "cuEventRecord");
    LOAD(g.cuda, cuEventElapsedTime, "cuEventElapsedTime_v2");
    LOAD(g.cuda, cuLaunchKernel, "cuLaunchKernel");
    LOAD(g.cuda, cuGetErrorString, "cuGetErrorString");
    return 1;
}

static int load_nvrtc(void) {
    if (g.nvrtc) return 1;
    const char *override = getenv("PSIONIC_NVRTC");
    if (override && *override) {
        g.nvrtc = pc_lib_open(override);
        if (!g.nvrtc) { note("no NVRTC library (%s)", override); return 0; }
    } else {
        char home[4096] = "", cuda_home[4096] = "", cuda_path[4096] = "", cuda_path12[4096] = "";
#ifdef _WIN32
        /* CUDA 13 and 12 name the NVRTC DLL by major version; CUDA_PATH is the
           toolkit's install directory when one is installed. Both bin\x64 and
           bin are tried, for toolkits that keep the DLLs in either place. */
        char cuda_path_x64[4096] = "", cuda_path12_x64[4096] = "";
        const char *c = getenv("CUDA_PATH");
        if (c) {
            snprintf(cuda_path_x64, sizeof cuda_path_x64, "%s\\bin\\x64\\nvrtc64_130_0.dll", c);
            snprintf(cuda_path, sizeof cuda_path, "%s\\bin\\nvrtc64_130_0.dll", c);
            snprintf(cuda_path12_x64, sizeof cuda_path12_x64, "%s\\bin\\x64\\nvrtc64_120_0.dll", c);
            snprintf(cuda_path12, sizeof cuda_path12, "%s\\bin\\nvrtc64_120_0.dll", c);
        }
        const char *paths[] = {cuda_path_x64, cuda_path, cuda_path12_x64, cuda_path12, cuda_home, home, "nvrtc64_130_0.dll", "nvrtc64_120_0.dll"};
#else
        const char *h = getenv("HOME"), *c = getenv("CUDA_HOME");
        if (h) snprintf(home, sizeof home, "%s/cuda-13.2/lib/libnvrtc.so.13", h);
        if (c) snprintf(cuda_home, sizeof cuda_home, "%s/lib/libnvrtc.so.13", c);
        const char *paths[] = {cuda_home, home, cuda_path, cuda_path12, "libnvrtc.so.13", "libnvrtc.so.12", "libnvrtc.so"};
#endif
        for (size_t i = 0; i < sizeof paths / sizeof *paths && !g.nvrtc; i++)
            if (paths[i] && *paths[i]) g.nvrtc = pc_lib_open(paths[i]);
#ifdef _WIN32
        if (!g.nvrtc) { note("no NVRTC library: set PSIONIC_NVRTC or CUDA_PATH"); return 0; }
#else
        if (!g.nvrtc) { note("no NVRTC library: set PSIONIC_NVRTC or CUDA_HOME"); return 0; }
#endif
    }
    LOAD(g.nvrtc, nvrtcCreateProgram, "nvrtcCreateProgram");
    LOAD(g.nvrtc, nvrtcCompileProgram, "nvrtcCompileProgram");
    LOAD(g.nvrtc, nvrtcGetPTXSize, "nvrtcGetPTXSize");
    LOAD(g.nvrtc, nvrtcGetPTX, "nvrtcGetPTX");
    LOAD(g.nvrtc, nvrtcGetProgramLogSize, "nvrtcGetProgramLogSize");
    LOAD(g.nvrtc, nvrtcGetProgramLog, "nvrtcGetProgramLog");
    LOAD(g.nvrtc, nvrtcDestroyProgram, "nvrtcDestroyProgram");
    return 1;
}

PcStatus pc_open(PcDeviceInfo *info) {
    if (!g.ready) {
        if (!load_cuda()) return PC_ABSENT;
        if (check(g.cuInit(0), "cuInit")) return PC_ABSENT;
        int count = 0;
        if (check(g.cuDeviceGetCount(&count), "cuDeviceGetCount") || count < 1) { note("no CUDA device"); return PC_ABSENT; }
        if (check(g.cuDeviceGet(&g.device, 0), "cuDeviceGet")) return PC_DRIVER;
        if (check(g.cuDevicePrimaryCtxRetain(&g.context, g.device), "cuDevicePrimaryCtxRetain")) return PC_DRIVER;
        if (check(g.cuCtxSetCurrent(g.context), "cuCtxSetCurrent")) return PC_DRIVER;
        /* 75 and 76: compute capability major and minor. */
        if (check(g.cuDeviceGetAttribute(&g.major, 75, g.device), "cuDeviceGetAttribute")) return PC_DRIVER;
        if (check(g.cuDeviceGetAttribute(&g.minor, 76, g.device), "cuDeviceGetAttribute")) return PC_DRIVER;
        g.driver_version = 0;
        g.cuDriverGetVersion(&g.driver_version);
        g.ready = 1;
    } else if (check(g.cuCtxSetCurrent(g.context), "cuCtxSetCurrent")) return PC_DRIVER;
    if (info) {
        memset(info, 0, sizeof *info);
        info->major = g.major;
        info->minor = g.minor;
        g.cuDeviceGetAttribute(&info->sms, 16, g.device); /* multiprocessor count */
        g.cuDeviceGetAttribute(&info->max_threads, 1, g.device); /* threads per block */
        g.cuDeviceGetAttribute(&info->max_shared, 8, g.device); /* shared bytes per block */
        g.cuDeviceGetName(info->name, (int)sizeof info->name, g.device);
        g.cuDriverGetVersion(&info->driver_version);
        if (check(g.cuMemGetInfo(&info->free_bytes, &info->total_bytes), "cuMemGetInfo")) return PC_DRIVER;
    }
    return PC_OK;
}

PcStatus pc_memory(size_t *free_bytes, size_t *total_bytes) {
    if (!g.ready) return PC_ABSENT;
    return check(g.cuMemGetInfo(free_bytes, total_bytes), "cuMemGetInfo");
}

int pc_has_nvrtc(void) {
    return load_nvrtc();
}

static void pc_hash128(const char *data, size_t len, uint64_t *h1, uint64_t *h2) {
    uint64_t a = 14695981039346656037ULL, b = 0x9e3779b97f4a7c15ULL;
    for (size_t i = 0; i < len; i++) {
        uint8_t c = (uint8_t)data[i];
        a ^= c; a *= 1099511628211ULL;
        b ^= (uint64_t)c + (i * 0x517cc1b727220a95ULL);
        b = (b << 27) | (b >> 37);
        b *= 0x2545f4914f6cdd1dULL;
    }
    *h1 = a ^ (len * 0x94d049bb133111ebULL);
    *h2 = b ^ (len * 0xbf58476d1ce4e5b9ULL);
}

static int pc_mkdir_one(const char *dir) {
#ifdef _WIN32
    return CreateDirectoryA(dir, NULL) || GetLastError() == ERROR_ALREADY_EXISTS;
#else
    return mkdir(dir, 0755) == 0 || (access(dir, F_OK) == 0);
#endif
}

static int pc_cache_path(const char *source, size_t length, char *out, size_t cap) {
    const char *off = getenv("PSIONIC_NO_PTX_CACHE");
    if (off && *off && strcmp(off, "0") != 0) return 0;
    const char *override = getenv("PSIONIC_PTX_CACHE");
    char dir[3800];
    if (override && *override) {
        snprintf(dir, sizeof dir, "%s", override);
        pc_mkdir_one(dir);
    } else {
#ifdef _WIN32
        const char *home = getenv("USERPROFILE");
        const char sep = '\\';
        if (!home || !*home) home = getenv("LOCALAPPDATA");
        if (!home || !*home) return 0;
#else
        const char *home = getenv("HOME");
        const char sep = '/';
        if (!home || !*home) return 0;
#endif
        snprintf(dir, sizeof dir, "%s%c.openagents", home, sep); pc_mkdir_one(dir);
        snprintf(dir, sizeof dir, "%s%c.openagents%ccache", home, sep, sep); pc_mkdir_one(dir);
        snprintf(dir, sizeof dir, "%s%c.openagents%ccache%cpsionic", home, sep, sep, sep); pc_mkdir_one(dir);
    }
    uint64_t h1 = 0, h2 = 0;
    pc_hash128(source, length, &h1, &h2);
#ifdef _WIN32
    const char sep = '\\';
#else
    const char sep = '/';
#endif
    int n = snprintf(out, cap, "%s%cptx-v1-%016llx%016llx-%zu-sm%d%d-d%d.ptx",
                     dir, sep, (unsigned long long)h1, (unsigned long long)h2,
                     length, g.major, g.minor, g.driver_version);
    return n > 0 && (size_t)n < cap;
}

static char *pc_cache_read(const char *path, size_t *out_len) {
    FILE *f = fopen(path, "rb");
    if (!f) return NULL;
    if (fseek(f, 0, SEEK_END) != 0) { fclose(f); return NULL; }
    long n = ftell(f);
    if (n <= 0 || n > (64L << 20) || fseek(f, 0, SEEK_SET) != 0) { fclose(f); return NULL; }
    char *buf = malloc((size_t)n + 1);
    if (!buf) { fclose(f); return NULL; }
    if (fread(buf, 1, (size_t)n, f) != (size_t)n) { free(buf); fclose(f); return NULL; }
    fclose(f);
    buf[n] = 0;
    if (out_len) *out_len = (size_t)n;
    return buf;
}

static void pc_cache_write(const char *path, const char *ptx, size_t ptx_size) {
    char tmp[4200];
#ifdef _WIN32
    unsigned long pid = (unsigned long)GetCurrentProcessId();
#else
    unsigned long pid = (unsigned long)getpid();
#endif
    int n = snprintf(tmp, sizeof tmp, "%s.tmp.%lu", path, pid);
    if (n <= 0 || (size_t)n >= sizeof tmp) return;
    FILE *f = fopen(tmp, "wb");
    if (!f) return;
    size_t wrote = fwrite(ptx, 1, ptx_size, f);
    int ok = (wrote == ptx_size) && (fclose(f) == 0);
    if (!ok) { remove(tmp); return; }
#ifdef _WIN32
    if (!MoveFileExA(tmp, path, MOVEFILE_REPLACE_EXISTING)) remove(tmp);
#else
    if (rename(tmp, path) != 0) remove(tmp);
#endif
}

PcStatus pc_compile(const char *source, size_t length, const char *name, PcModule *module, double *seconds) {
    if (!g.ready) return PC_ABSENT;
    if (!source || !name || !module) return PC_ARGUMENT;
    double began = pc_now();
    char cache_file[4096];
    int has_cache = pc_cache_path(source, length, cache_file, sizeof cache_file);
    if (has_cache) {
        size_t clen = 0;
        char *cached = pc_cache_read(cache_file, &clen);
        if (cached) {
            if (g.cuModuleLoadDataEx(module, cached, 0, NULL, NULL) == 0) {
                free(cached);
                if (seconds) *seconds = pc_now() - began;
                return PC_OK;
            }
            free(cached);
            remove(cache_file);
        }
    }
    if (!load_nvrtc()) return PC_NO_NVRTC;
    char *text = malloc(length + 1);
    if (!text) return PC_MEMORY;
    memcpy(text, source, length);
    text[length] = 0;
    void *program = NULL;
    int r = g.nvrtcCreateProgram(&program, text, name, 0, NULL, NULL);
    free(text);
    if (r) { note("nvrtcCreateProgram failed: %d", r); return PC_COMPILE; }
    char arch[64];
    snprintf(arch, sizeof arch, "--gpu-architecture=compute_%d%d", g.major, g.minor);
    /* One rounding per operation, IEEE division and square root, no flushing. */
    const char *options[] = {arch, "--fmad=false", "--prec-div=true", "--prec-sqrt=true", "--ftz=false", "--std=c++17"};
    r = g.nvrtcCompileProgram(program, (int)(sizeof options / sizeof *options), options);
    size_t log_size = 0;
    g.nvrtcGetProgramLogSize(program, &log_size);
    g.log[0] = 0;
    if (log_size > 1) {
        char *log = malloc(log_size + 1);
        if (log) { g.nvrtcGetProgramLog(program, log); log[log_size] = 0; snprintf(g.log, sizeof g.log, "%s", log); free(log); }
    }
    if (r) { g.nvrtcDestroyProgram(&program); return PC_COMPILE; }
    size_t ptx_size = 0;
    g.nvrtcGetPTXSize(program, &ptx_size);
    char *ptx = malloc(ptx_size + 1);
    if (!ptx) { g.nvrtcDestroyProgram(&program); return PC_MEMORY; }
    g.nvrtcGetPTX(program, ptx);
    g.nvrtcDestroyProgram(&program);
    PcStatus s = check(g.cuModuleLoadDataEx(module, ptx, 0, NULL, NULL), "cuModuleLoadDataEx");
    if (s == PC_OK && has_cache && ptx_size > 0) pc_cache_write(cache_file, ptx, ptx_size);
    free(ptx);
    if (seconds) *seconds = pc_now() - began;
    return s;
}

PcStatus pc_kernel(PcModule module, const char *name, PcKernel *kernel) {
    if (!g.ready) return PC_ABSENT;
    return check(g.cuModuleGetFunction(kernel, module, name), name);
}
PcStatus pc_unload(PcModule module) { return g.ready ? check(g.cuModuleUnload(module), "cuModuleUnload") : PC_ABSENT; }

PcStatus pc_alloc(size_t bytes, PcBuffer *buffer) {
    if (!g.ready) return PC_ABSENT;
    if (!bytes || !buffer) return PC_ARGUMENT;
    return check(g.cuMemAlloc(buffer, bytes), "cuMemAlloc") ? PC_MEMORY : PC_OK;
}
PcStatus pc_free(PcBuffer buffer) { return g.ready ? check(g.cuMemFree(buffer), "cuMemFree") : PC_ABSENT; }
PcStatus pc_host_alloc(size_t bytes, void **pinned) {
    if (!g.ready) return PC_ABSENT;
    return check(g.cuMemAllocHost(pinned, bytes), "cuMemAllocHost") ? PC_MEMORY : PC_OK;
}
PcStatus pc_host_free(void *pinned) { return g.ready ? check(g.cuMemFreeHost(pinned), "cuMemFreeHost") : PC_ABSENT; }
PcStatus pc_upload(PcBuffer dst, const void *src, size_t bytes, PcStream stream) {
    return g.ready ? check(g.cuMemcpyHtoDAsync(dst, src, bytes, stream), "cuMemcpyHtoDAsync") : PC_ABSENT;
}
PcStatus pc_download(void *dst, PcBuffer src, size_t bytes, PcStream stream) {
    return g.ready ? check(g.cuMemcpyDtoHAsync(dst, src, bytes, stream), "cuMemcpyDtoHAsync") : PC_ABSENT;
}
PcStatus pc_fill(PcBuffer dst, uint32_t value, size_t words, PcStream stream) {
    return g.ready ? check(g.cuMemsetD32Async(dst, value, words, stream), "cuMemsetD32Async") : PC_ABSENT;
}
PcStatus pc_stream(PcStream *stream) { return g.ready ? check(g.cuStreamCreate(stream, 1), "cuStreamCreate") : PC_ABSENT; }
PcStatus pc_event(PcEvent *event) { return g.ready ? check(g.cuEventCreate(event, 0), "cuEventCreate") : PC_ABSENT; }
PcStatus pc_record(PcEvent event, PcStream stream) { return g.ready ? check(g.cuEventRecord(event, stream), "cuEventRecord") : PC_ABSENT; }
PcStatus pc_wait(PcStream stream, PcEvent event) { return g.ready ? check(g.cuStreamWaitEvent(stream, event, 0), "cuStreamWaitEvent") : PC_ABSENT; }
PcStatus pc_event_seconds(PcEvent start, PcEvent end, double *seconds) {
    if (!g.ready) return PC_ABSENT;
    float ms = 0;
    PcStatus s = check(g.cuEventElapsedTime(&ms, start, end), "cuEventElapsedTime");
    if (seconds) *seconds = ms / 1000.0;
    return s;
}
/* Chapter 99 counts every host wait on the device: these two calls are the
   only ones in this file that block the host until device work completes. */
static uint64_t host_waits;
uint64_t pc_waits(void) { return host_waits; }
PcStatus pc_sync_stream(PcStream stream) { host_waits++; return g.ready ? check(g.cuStreamSynchronize(stream), "cuStreamSynchronize") : PC_ABSENT; }
PcStatus pc_sync(void) { host_waits++; return g.ready ? check(g.cuCtxSynchronize(), "cuCtxSynchronize") : PC_ABSENT; }

static PcStatus pack(int64_t items,const PcArg *args,int count,PcSlot *slot,void **pointers){
    slot[0].i = items;
    pointers[0] = &slot[0].i;
    for (int k = 0; k < count; k++) {
        const PcArg *a = &args[k];
        switch (a->kind) {
            case PC_ARG_INT: slot[k + 1].i = a->i; pointers[k + 1] = &slot[k + 1].i; break;
            case PC_ARG_U32: if (a->i < 0 || a->i > 4294967295LL) return PC_ARGUMENT; slot[k + 1].u = (uint32_t)a->i; pointers[k + 1] = &slot[k + 1].u; break;
            case PC_ARG_F32: slot[k + 1].f = (float)a->f; pointers[k + 1] = &slot[k + 1].f; break;
            case PC_ARG_F64: slot[k + 1].d = a->f; pointers[k + 1] = &slot[k + 1].d; break;
            case PC_ARG_VIEW: if (a->count < 0) return PC_ARGUMENT; slot[k + 1].v.data = a->data; slot[k + 1].v.count = a->count; pointers[k + 1] = &slot[k + 1].v; break;
            default: return PC_ARGUMENT;
        }
    }
    return PC_OK;
}

static PcStatus launch(PcKernel kernel, int64_t items, int64_t threads, int block, const PcArg *args, int count, PcStream stream) {
    if (!g.ready) return PC_ABSENT;
    if (!kernel || items < 0 || block < 1 || block > 1024 || count < 0 || count > 30 || (count && !args)) return PC_ARGUMENT;
    if (items == 0) return PC_OK;
    int64_t blocks = (threads + block - 1) / block;
    if (blocks > 2147483647) return PC_ARGUMENT;
    PcSlot slot[31];void *pointers[31];
    PcStatus packed=pack(items,args,count,slot,pointers);if(packed)return packed;
    return check(g.cuLaunchKernel(kernel, (unsigned)blocks, 1, 1, (unsigned)block, 1, 1, 0, stream, pointers, NULL), "cuLaunchKernel");
}
PcStatus pc_launch(PcKernel kernel, int64_t items, int block, const PcArg *args, int count, PcStream stream) {
    return launch(kernel, items, items, block, args, count, stream);
}
PcStatus pc_launch_warps(PcKernel kernel, int64_t warps, int block, const PcArg *args, int count, PcStream stream) {
    if (block % 32 != 0 || warps > INT64_MAX / 32) return PC_ARGUMENT;
    return launch(kernel, warps, warps * 32, block, args, count, stream);
}
PcStatus pc_launch_groups(PcKernel kernel, int64_t groups, int threads, const PcArg *args, int count, PcStream stream) {
    if (threads < 32 || threads > 1024 || threads % 32 != 0 || groups > INT64_MAX / threads) return PC_ARGUMENT;
    return launch(kernel, groups, groups * threads, threads, args, count, stream);
}
double pc_seconds(void) { return pc_now(); }

#ifdef _MSC_VER
static __declspec(thread) CUcontext pc_tls_ctx;
#else
static __thread CUcontext pc_tls_ctx;
#endif
static void pc_ensure_ctx(void) {
    if (g.ready && g.context && pc_tls_ctx != g.context) {
        if (g.cuCtxSetCurrent(g.context) == 0) pc_tls_ctx = g.context;
    }
}

/* Parameter values are copied by the driver before these calls return. */
PcStatus pc_program_create(size_t capacity,PcProgram *out){
    if(!g.ready)return PC_ABSENT;
    pc_ensure_ctx();
    if(!out || !capacity || capacity>SIZE_MAX/sizeof(void*))return PC_ARGUMENT;
    *out=NULL;
    PcProgramData *p=calloc(1,sizeof *p);if(!p)return PC_MEMORY;
    p->nodes=calloc(capacity,sizeof *p->nodes);if(!p->nodes){free(p);return PC_MEMORY;}p->capacity=capacity;
    PcStatus code=check(g.cuGraphCreate(&p->graph,0),"cuGraphCreate");if(code){free(p->nodes);free(p);return code;}*out=p;return PC_OK;
}
static PcStatus program_node(PcProgram graph,size_t node,PcKernel kernel,int64_t items,int block,const PcArg *args,int count,int add){
    if(!g.ready)return PC_ABSENT;
    pc_ensure_ctx();
    PcProgramData *p=graph;
    if(!p || !kernel || items<1 || block<1 || block>1024 || count<0 || count>30 || (count && !args) || items>INT64_MAX-block)return PC_ARGUMENT;
    int64_t blocks=(items+block-1)/block;if(blocks>2147483647)return PC_ARGUMENT;
    if(add ? (p->exec || p->count>=p->capacity) : (!p->exec || node>=p->count))return PC_ARGUMENT;
    PcSlot slot[31];void *pointers[31];PcStatus code=pack(items,args,count,slot,pointers);if(code)return code;
    PcNodeParams params={kernel,(unsigned)blocks,1,1,(unsigned)block,1,1,0,pointers,NULL};
    if(!add)return check(g.cuGraphExecKernelNodeSetParams(p->exec,p->nodes[node],&params),"cuGraphExecKernelNodeSetParams");
    code=check(g.cuGraphAddKernelNode(&p->nodes[p->count],p->graph,p->count?(const void *const *)&p->nodes[p->count-1]:NULL,p->count?1:0,&params),"cuGraphAddKernelNode");
    if(!code)p->count++;
    return code;
}
PcStatus pc_program_add(PcProgram p,PcKernel k,int64_t items,int block,const PcArg *args,int count){return program_node(p,0,k,items,block,args,count,1);}
PcStatus pc_program_set(PcProgram p,size_t node,PcKernel k,int64_t items,int block,const PcArg *args,int count){return program_node(p,node,k,items,block,args,count,0);}
PcStatus pc_program_ready(PcProgram graph){
    if(!g.ready)return PC_ABSENT;
    pc_ensure_ctx();
    PcProgramData *p=graph;if(!p || p->exec || !p->count)return PC_ARGUMENT;
    return check(g.cuGraphInstantiate(&p->exec,p->graph,0),"cuGraphInstantiate");
}
PcStatus pc_program_replay(PcProgram graph,PcStream stream){
    if(!g.ready)return PC_ABSENT;
    pc_ensure_ctx();
    PcProgramData *p=graph;if(!p || !p->exec)return PC_ARGUMENT;
    return check(g.cuGraphLaunch(p->exec,stream),"cuGraphLaunch");
}
PcStatus pc_program_free(PcProgram graph){
    if(!g.ready)return PC_ABSENT;
    pc_ensure_ctx();
    PcProgramData *p=graph;if(!p)return PC_OK;PcStatus code=PC_OK;
    if(p->exec)code=check(g.cuGraphExecDestroy(p->exec),"cuGraphExecDestroy");
    PcStatus last=check(g.cuGraphDestroy(p->graph),"cuGraphDestroy");free(p->nodes);free(p);return code?code:last;
}


PcStatus pc_destroy_stream(PcStream stream) { return g.ready ? check(g.cuStreamDestroy(stream), "cuStreamDestroy") : PC_ABSENT; }
PcStatus pc_destroy_event(PcEvent event) { return g.ready ? check(g.cuEventDestroy(event), "cuEventDestroy") : PC_ABSENT; }

/* Record the work issued to `stream` (and to streams that join it through
   events) without running it, then replay the recording as one launch. */
PcStatus pc_capture_begin(PcStream stream) {
    if (!g.ready) return PC_ABSENT;
    pc_ensure_ctx();
    /* 2: CU_STREAM_CAPTURE_MODE_RELAXED */
    return check(g.cuStreamBeginCapture(stream, 2), "cuStreamBeginCapture");
}
PcStatus pc_capture_end(PcStream stream, PcGraph *graph) {
    if (!g.ready) return PC_ABSENT;
    pc_ensure_ctx();
    void *recorded = NULL;
    PcStatus s = check(g.cuStreamEndCapture(stream, &recorded), "cuStreamEndCapture");
    if (s) return s;
    s = check(g.cuGraphInstantiate(graph, recorded, 0), "cuGraphInstantiate");
    g.cuGraphDestroy(recorded);
    return s;
}
PcStatus pc_replay(PcGraph graph, PcStream stream) {
    if (!g.ready) return PC_ABSENT;
    pc_ensure_ctx();
    return check(g.cuGraphLaunch(graph, stream), "cuGraphLaunch");
}
PcStatus pc_graph_free(PcGraph graph) {
    if (!g.ready) return PC_ABSENT;
    pc_ensure_ctx();
    return check(g.cuGraphExecDestroy(graph), "cuGraphExecDestroy");
}
