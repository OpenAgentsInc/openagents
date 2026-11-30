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

static void pc_ensure_ctx(void);

static uint16_t pc_rd_u16_le(const uint8_t *p) {
    return (uint16_t)p[0] | ((uint16_t)p[1] << 8);
}
static uint32_t pc_rd_u32_le(const uint8_t *p) {
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}
static uint64_t pc_rd_u64_le(const uint8_t *p) {
    return (uint64_t)pc_rd_u32_le(p) | ((uint64_t)pc_rd_u32_le(p + 4) << 32);
}

static uint32_t pc_rotr32(uint32_t x, unsigned n) { return (x >> n) | (x << (32u - n)); }

static void pc_sha256_block(uint32_t st[8], const uint8_t blk[64]) {
    static const uint32_t k[64] = {
        0x428a2f98u, 0x71374491u, 0xb5c0fbcfu, 0xe9b5dba5u, 0x3956c25bu, 0x59f111f1u, 0x923f82a4u, 0xab1c5ed5u,
        0xd807aa98u, 0x12835b01u, 0x243185beu, 0x550c7dc3u, 0x72be5d74u, 0x80deb1feu, 0x9bdc06a7u, 0xc19bf174u,
        0xe49b69c1u, 0xefbe4786u, 0x0fc19dc6u, 0x240ca1ccu, 0x2de92c6fu, 0x4a7484aau, 0x5cb0a9dcu, 0x76f988dau,
        0x983e5152u, 0xa831c66du, 0xb00327c8u, 0xbf597fc7u, 0xc6e00bf3u, 0xd5a79147u, 0x06ca6351u, 0x14292967u,
        0x27b70a85u, 0x2e1b2138u, 0x4d2c6dfcu, 0x53380d13u, 0x650a7354u, 0x766a0abbu, 0x81c2c92eu, 0x92722c85u,
        0xa2bfe8a1u, 0xa81a664bu, 0xc24b8b70u, 0xc76c51a3u, 0xd192e819u, 0xd6990624u, 0xf40e3585u, 0x106aa070u,
        0x19a4c116u, 0x1e376c08u, 0x2748774cu, 0x34b0bcb5u, 0x391c0cb3u, 0x4ed8aa4au, 0x5b9cca4fu, 0x682e6ff3u,
        0x748f82eeu, 0x78a5636fu, 0x84c87814u, 0x8cc70208u, 0x90befffau, 0xa4506cebu, 0xbef9a3f7u, 0xc67178f2u
    };
    uint32_t w[64];
    for (int i = 0; i < 16; i++) {
        w[i] = ((uint32_t)blk[i * 4] << 24) | ((uint32_t)blk[i * 4 + 1] << 16) |
               ((uint32_t)blk[i * 4 + 2] << 8) | (uint32_t)blk[i * 4 + 3];
    }
    for (int i = 16; i < 64; i++) {
        uint32_t s0 = pc_rotr32(w[i - 15], 7) ^ pc_rotr32(w[i - 15], 18) ^ (w[i - 15] >> 3);
        uint32_t s1 = pc_rotr32(w[i - 2], 17) ^ pc_rotr32(w[i - 2], 19) ^ (w[i - 2] >> 10);
        w[i] = w[i - 16] + s0 + w[i - 7] + s1;
    }
    uint32_t a = st[0], b = st[1], c = st[2], d = st[3], e = st[4], f = st[5], gv = st[6], hv = st[7];
    for (int i = 0; i < 64; i++) {
        uint32_t S1 = pc_rotr32(e, 6) ^ pc_rotr32(e, 11) ^ pc_rotr32(e, 25);
        uint32_t ch = (e & f) ^ ((~e) & gv);
        uint32_t t1 = hv + S1 + ch + k[i] + w[i];
        uint32_t S0 = pc_rotr32(a, 2) ^ pc_rotr32(a, 13) ^ pc_rotr32(a, 22);
        uint32_t maj = (a & b) ^ (a & c) ^ (b & c);
        uint32_t t2 = S0 + maj;
        hv = gv; gv = f; f = e; e = d + t1;
        d = c; c = b; b = a; a = t1 + t2;
    }
    st[0] += a; st[1] += b; st[2] += c; st[3] += d;
    st[4] += e; st[5] += f; st[6] += gv; st[7] += hv;
}

static void pc_sha256(const uint8_t *data, size_t len, uint8_t out[32]) {
    uint32_t st[8] = {
        0x6a09e667u, 0xbb67ae85u, 0x3c6ef372u, 0xa54ff53au,
        0x510e527fu, 0x9b05688cu, 0x1f83d9abu, 0x5be0cd19u
    };
    size_t off = 0;
    while (len - off >= 64) {
        pc_sha256_block(st, data + off);
        off += 64;
    }
    uint8_t tail[128];
    memset(tail, 0, sizeof tail);
    size_t rem = len - off;
    if (rem) memcpy(tail, data + off, rem);
    tail[rem] = 0x80u;
    size_t blocks = (rem + 1 + 8 <= 64) ? 1u : 2u;
    uint64_t bits = (uint64_t)len * 8ULL;
    size_t len_pos = blocks * 64u - 8u;
    for (int i = 0; i < 8; i++) tail[len_pos + (size_t)i] = (uint8_t)(bits >> (56 - i * 8));
    pc_sha256_block(st, tail);
    if (blocks == 2u) pc_sha256_block(st, tail + 64);
    for (int i = 0; i < 8; i++) {
        out[i * 4 + 0] = (uint8_t)(st[i] >> 24);
        out[i * 4 + 1] = (uint8_t)(st[i] >> 16);
        out[i * 4 + 2] = (uint8_t)(st[i] >> 8);
        out[i * 4 + 3] = (uint8_t)st[i];
    }
}

static int pc_is_raw_ptx(const uint8_t *bytes, size_t len) {
    size_t i = 0;
    while (i < len) {
        uint8_t c = bytes[i];
        if (c == ' ' || c == '\t' || c == '\r' || c == '\n' || c == '\f' || c == '\v') {
            i++;
        } else if (c == '/' && i + 1 < len && bytes[i + 1] == '/') {
            i += 2;
            while (i < len && bytes[i] != '\n') i++;
        } else if (c == '/' && i + 1 < len && bytes[i + 1] == '*') {
            i += 2;
            while (i + 1 < len && !(bytes[i] == '*' && bytes[i + 1] == '/')) i++;
            if (i + 1 >= len) return 0;
            i += 2;
        } else {
            break;
        }
    }
    return (len - i >= 9u && memcmp(bytes + i, ".version", 8) == 0 &&
            (bytes[i + 8] == ' ' || bytes[i + 8] == '\t'));
}

static PcStatus pc_load_ptxb(const uint8_t *bytes, size_t length, PcModule *module, double began, double *seconds) {
    if (length < PC_PTXB_HEADER_LEN) {
        note("invalid .ptxb bundle: truncated header (%zu bytes)", length);
        return PC_ARGUMENT;
    }
    uint16_t version = pc_rd_u16_le(bytes + 6);
    uint32_t count = pc_rd_u32_le(bytes + 8);
    uint32_t reserved = pc_rd_u32_le(bytes + 12);
    if (version != PC_PTXB_VERSION) {
        note("unsupported .ptxb bundle version %u (expected %u)", (unsigned)version, PC_PTXB_VERSION);
        return PC_ARGUMENT;
    }
    if (reserved != 0) {
        note("invalid .ptxb bundle: non-zero reserved field %u", (unsigned)reserved);
        return PC_ARGUMENT;
    }
    if (count == 0 || count > PC_PTXB_MAX_COUNT) {
        note("invalid .ptxb bundle: bad entry count %u", (unsigned)count);
        return PC_ARGUMENT;
    }
    size_t table_end = (size_t)PC_PTXB_HEADER_LEN + (size_t)count * (size_t)PC_PTXB_ENTRY_LEN;
    if (table_end > length) {
        note("invalid .ptxb bundle: truncated entry table (%u entries, %zu bytes)", (unsigned)count, length);
        return PC_ARGUMENT;
    }

    int sm_signed = g.major * 10 + g.minor;
    uint32_t device_sm = sm_signed > 0 ? (uint32_t)sm_signed : 0u;
    int found = 0;
    uint32_t best_sm = 0;
    uint64_t best_off = 0, best_len = 0;
    const uint8_t *best_sha = NULL;
    char avail[512] = "";
    size_t avail_pos = 0;

    for (uint32_t i = 0; i < count; i++) {
        const uint8_t *e = bytes + PC_PTXB_HEADER_LEN + (size_t)i * PC_PTXB_ENTRY_LEN;
        uint32_t sm_arch = pc_rd_u32_le(e + 0);
        uint32_t flags = pc_rd_u32_le(e + 4);
        uint64_t offset = pc_rd_u64_le(e + 8);
        uint64_t byte_len = pc_rd_u64_le(e + 16);
        const uint8_t *sha = e + 24;
        if (sm_arch == 0) {
            note("invalid .ptxb entry %u: sm_arch=0", (unsigned)i);
            return PC_ARGUMENT;
        }
        if (flags != 0) {
            note("invalid .ptxb entry %u (sm_%u): unsupported flags 0x%x", (unsigned)i, (unsigned)sm_arch, (unsigned)flags);
            return PC_ARGUMENT;
        }
        if (offset < (uint64_t)table_end || offset >= (uint64_t)length) {
            note("invalid .ptxb entry %u (sm_%u): offset %llu out of bounds (%zu)",
                 (unsigned)i, (unsigned)sm_arch, (unsigned long long)offset, length);
            return PC_ARGUMENT;
        }
        if (byte_len == 0 || byte_len >= (uint64_t)length - offset) {
            note("invalid .ptxb entry %u (sm_%u): length %llu out of bounds at offset %llu (%zu)",
                 (unsigned)i, (unsigned)sm_arch, (unsigned long long)byte_len, (unsigned long long)offset, length);
            return PC_ARGUMENT;
        }
        if (bytes[offset + byte_len] != 0) {
            note("invalid .ptxb entry %u (sm_%u): PTX payload is not NUL-terminated", (unsigned)i, (unsigned)sm_arch);
            return PC_ARGUMENT;
        }
        if (avail_pos < sizeof avail - 1) {
            int n = snprintf(avail + avail_pos, sizeof avail - avail_pos, "%ssm_%u",
                             avail_pos ? ", " : "", (unsigned)sm_arch);
            if (n > 0) avail_pos += (size_t)n < sizeof avail - avail_pos ? (size_t)n : sizeof avail - avail_pos - 1;
        }
        if (sm_arch <= device_sm && (!found || sm_arch > best_sm)) {
            found = 1;
            best_sm = sm_arch;
            best_off = offset;
            best_len = byte_len;
            best_sha = sha;
        }
    }

    if (!found) {
        note("no compatible PTX in .ptxb bundle for device sm_%u (available: %s)",
             (unsigned)device_sm, avail[0] ? avail : "none");
        return PC_COMPILE;
    }

    int has_sha = 0;
    for (int i = 0; i < 32; i++) if (best_sha[i] != 0) { has_sha = 1; break; }
    if (has_sha) {
        uint8_t digest[32];
        pc_sha256(bytes + best_off, (size_t)best_len, digest);
        if (memcmp(digest, best_sha, 32) != 0) {
            note(".ptxb bundle SHA-256 mismatch for sm_%u entry", (unsigned)best_sm);
            return PC_COMPILE;
        }
    }

    PcStatus s = check(g.cuModuleLoadDataEx(module, (const void *)(bytes + best_off), 0, NULL, NULL),
                       "cuModuleLoadDataEx (.ptxb)");
    if (seconds) *seconds = pc_now() - began;
    return s;
}

static PcStatus pc_load_raw_ptx(const uint8_t *bytes, size_t length, PcModule *module, double began, double *seconds) {
    PcStatus s;
    if (bytes[length - 1] == 0) {
        s = check(g.cuModuleLoadDataEx(module, (const void *)bytes, 0, NULL, NULL), "cuModuleLoadDataEx (.ptx)");
    } else {
        char *copy = malloc(length + 1);
        if (!copy) return PC_MEMORY;
        memcpy(copy, bytes, length);
        copy[length] = '\0';
        s = check(g.cuModuleLoadDataEx(module, copy, 0, NULL, NULL), "cuModuleLoadDataEx (.ptx)");
        free(copy);
    }
    if (seconds) *seconds = pc_now() - began;
    return s;
}

PcStatus pc_compile_bytes(const void *data, size_t length, const char *name, PcModule *module, double *seconds) {
    if (!g.ready) return PC_ABSENT;
    if (!data || length == 0 || !module) return PC_ARGUMENT;
    pc_ensure_ctx();
    double began = pc_now();
    const uint8_t *bytes = (const uint8_t *)data;

    /* 1. Multi-architecture precompiled PTX bundle (.ptxb) — zero NVRTC. */
    if (length >= PC_PTXB_MAGIC_LEN && memcmp(bytes, PC_PTXB_MAGIC, PC_PTXB_MAGIC_LEN) == 0) {
        return pc_load_ptxb(bytes, length, module, began, seconds);
    }

    /* 2. Raw PTX assembly text — zero NVRTC. */
    if (pc_is_raw_ptx(bytes, length)) {
        return pc_load_raw_ptx(bytes, length, module, began, seconds);
    }

    /* 3. Raw CUDA C source (.cu) — PTX disk cache + NVRTC fallback. */
    const char *source = (const char *)data;
    const char *prog_name = (name && *name) ? name : "module.cu";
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
    int r = g.nvrtcCreateProgram(&program, text, prog_name, 0, NULL, NULL);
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

PcStatus pc_compile(const char *source, size_t length, const char *name, PcModule *module, double *seconds) {
    return pc_compile_bytes(source, length, name, module, seconds);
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
