/* Device effects for Coax-generated CUDA kernels: load the driver, load
   precompiled PTX / .ptxb multi-arch bundles directly or compile generated
   CUDA C with NVRTC, move bytes, launch, wait. No arithmetic or scheduling
   decisions live here; Coax makes them. Both libraries are opened at run time
   (dlopen on Linux, LoadLibraryA on Windows), so a build needs no CUDA headers
   and a machine without an NVIDIA driver reports PC_ABSENT. */
#ifndef PSIONIC_CUDA_HOST_H
#define PSIONIC_CUDA_HOST_H
#include <stddef.h>
#include <stdint.h>

/* Multi-architecture precompiled PTX bundle (.ptxb) little-endian format:
   Header (16 bytes):
     [0..5]   magic[6]   = "PSPTX1" (0x50 0x53 0x50 0x54 0x58 0x31)
     [6..7]   version    = uint16_t (1)
     [8..11]  count      = uint32_t (number of architecture entries, 1..1024)
     [12..15] reserved   = uint32_t (0)
   Entry headers (count * 56 bytes, immediately following header):
     [0..3]   sm_arch    = uint32_t (virtual compute arch, e.g. 75, 80, 89, 90, 100, 120)
     [4..7]   flags      = uint32_t (0)
     [8..15]  offset     = uint64_t (byte offset from bundle start to PTX payload)
     [16..23] byte_len   = uint64_t (PTX payload byte length, excluding trailing NUL)
     [24..55] sha256[32] = SHA-256 digest of data[offset .. offset + byte_len)
   Payloads:
     Each entry payload at data[offset .. offset + byte_len) is followed by a
     NUL terminator byte at data[offset + byte_len] == 0x00 so the selected
     PTX slice can be passed directly to cuModuleLoadDataEx() with zero copy. */
#define PC_PTXB_MAGIC      "PSPTX1"
#define PC_PTXB_MAGIC_LEN  6u
#define PC_PTXB_VERSION    1u
#define PC_PTXB_HEADER_LEN 16u
#define PC_PTXB_ENTRY_LEN  56u
#define PC_PTXB_MAX_COUNT  1024u

typedef enum {
    PC_OK = 0,
    PC_ABSENT = 1,    /* no driver library or no device */
    PC_NO_NVRTC = 2,  /* the driver is present but NVRTC is not */
    PC_COMPILE = 3,   /* NVRTC refused the source; see pc_log */
    PC_DRIVER = 4,    /* a driver call failed; see pc_log */
    PC_ARGUMENT = 5,  /* the host was asked for something malformed */
    PC_MEMORY = 6     /* an allocation failed */
} PcStatus;

typedef uint64_t PcBuffer; /* a device address */
typedef void *PcModule;
typedef void *PcKernel;
typedef void *PcStream;
typedef void *PcEvent;

typedef struct {
    int major, minor, sms;
    char name[128];
    size_t free_bytes, total_bytes;
    int driver_version;
    int max_threads;  /* attribute 1: threads per block */
    int max_shared;   /* attribute 8: shared bytes per block */
} PcDeviceInfo;

/* Kernel arguments, in parameter order after the work-item count. */
typedef enum { PC_ARG_INT = 0, PC_ARG_U32 = 1, PC_ARG_F32 = 2, PC_ARG_F64 = 3, PC_ARG_VIEW = 4 } PcArgKind;
typedef struct {
    PcArgKind kind;
    int64_t i;      /* INT, U32 */
    double f;       /* F32, F64 */
    PcBuffer data;  /* VIEW: device address of element 0 */
    int64_t count;  /* VIEW: elements */
} PcArg;

PcStatus pc_open(PcDeviceInfo *info);
const char *pc_log(void); /* the last error or compiler log */
PcStatus pc_memory(size_t *free_bytes, size_t *total_bytes);
int pc_has_nvrtc(void); /* 1 if NVRTC runtime library is loadable, 0 otherwise */

/* Load a precompiled .ptxb multi-arch PTX bundle, raw .ptx text (zero NVRTC),
   or compile generated CUDA C (coax cuda output) via PTX cache + NVRTC.
   Use pc_compile_bytes() for binary buffers (such as .ptxb containing NULs);
   pc_compile() delegates directly to pc_compile_bytes(). */
PcStatus pc_compile_bytes(const void *data, size_t length, const char *name, PcModule *module, double *seconds);
PcStatus pc_compile(const char *source, size_t length, const char *name, PcModule *module, double *seconds);
PcStatus pc_kernel(PcModule module, const char *name, PcKernel *kernel);
PcStatus pc_unload(PcModule module);

PcStatus pc_alloc(size_t bytes, PcBuffer *buffer);
PcStatus pc_free(PcBuffer buffer);
PcStatus pc_host_alloc(size_t bytes, void **pinned);
PcStatus pc_host_free(void *pinned);
PcStatus pc_upload(PcBuffer dst, const void *src, size_t bytes, PcStream stream);
PcStatus pc_download(void *dst, PcBuffer src, size_t bytes, PcStream stream);
PcStatus pc_fill(PcBuffer dst, uint32_t value, size_t words, PcStream stream);

PcStatus pc_stream(PcStream *stream);
PcStatus pc_event(PcEvent *event);
PcStatus pc_destroy_stream(PcStream stream);
PcStatus pc_destroy_event(PcEvent event);
/* Explicit linear graph: node indices are insertion order. Calls require
   exclusive host access; caller waits before replacing or freeing a program. */
typedef void *PcProgram;
PcStatus pc_program_create(size_t capacity,PcProgram *program);
PcStatus pc_program_add(PcProgram p,PcKernel kernel,int64_t items,int block,const PcArg *args,int count);
PcStatus pc_program_ready(PcProgram p);
PcStatus pc_program_set(PcProgram p,size_t node,PcKernel kernel,int64_t items,int block,const PcArg *args,int count);
PcStatus pc_program_replay(PcProgram p,PcStream stream);
PcStatus pc_program_free(PcProgram p);
typedef void *PcGraph;
/* Recorded launch replay: everything issued to `stream` between begin and end
   (and to streams joined to it by events) becomes one replayable graph. */
PcStatus pc_capture_begin(PcStream stream);
PcStatus pc_capture_end(PcStream stream, PcGraph *graph);
PcStatus pc_replay(PcGraph graph, PcStream stream);
PcStatus pc_graph_free(PcGraph graph);
PcStatus pc_record(PcEvent event, PcStream stream);
PcStatus pc_wait(PcStream stream, PcEvent event);
PcStatus pc_event_seconds(PcEvent start, PcEvent end, double *seconds);
PcStatus pc_sync_stream(PcStream stream);
PcStatus pc_sync(void);
/* Chapter 99: how many times pc_sync_stream and pc_sync have blocked the host. */
uint64_t pc_waits(void);

/* items work items in blocks of block threads (1..1024). */
PcStatus pc_launch(PcKernel kernel, int64_t items, int block, const PcArg *args, int count, PcStream stream);
/* A warp kernel: `warps` work items of 32 lanes each; block is a multiple of 32. */
PcStatus pc_launch_warps(PcKernel kernel, int64_t warps, int block, const PcArg *args, int count, PcStream stream);
/* A group kernel (`for thread: 0..<T` loops): `groups` work items, each one
   block of `threads` = T threads (a multiple of 32 from 32 to 1024). */
PcStatus pc_launch_groups(PcKernel kernel, int64_t groups, int threads, const PcArg *args, int count, PcStream stream);
/* A monotonic clock in seconds, for timing host waits on either system. */
double pc_seconds(void);

#endif
