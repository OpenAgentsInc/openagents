/* Thin C11 platform-effects shim for runtime/local/tui/psi-coax (#15082).
 * Links ONLY system libc (/usr/lib/libSystem.B.dylib on macOS).
 * Loads OS SQLite (/usr/lib/libsqlite3.dylib / libsqlite3.so.0) lazily via dlopen.
 */
#ifndef _GNU_SOURCE
#define _GNU_SOURCE
#endif

#include "tui-render-gen.h"
#include "psi-coax-gen.h"
#include "psi-coax-host.h"

#include <arpa/inet.h>
#include <dirent.h>
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <netinet/in.h>
#include <poll.h>
#include <signal.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/mman.h>
#include <sys/resource.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <termios.h>
#include <time.h>
#include <unistd.h>

#if defined(__APPLE__)
#include <mach/mach.h>
#include <malloc/malloc.h>
typedef void(psi_malloc_logger_fn)(uint32_t type, uintptr_t a1, uintptr_t a2, uintptr_t a3, uintptr_t res, uint32_t skip);
extern psi_malloc_logger_fn *malloc_logger;
#elif defined(__GLIBC__)
#include <malloc.h>
#endif

#define PSI_PATH_CAP 4096
#define PSI_GUARD_BYTES 8

static int g_argc = 0;
static char **g_argv = NULL;
static coax_t_AppWorkspace g_app_ws;
static coax_t_RenderWorkspace g_render_ws;

int64_t psi_host_term_reset(void) {
  coax_v_t_RenderWorkspace rws = {&g_render_ws, 1};
  return psi_term_reset(rws);
}

int64_t psi_host_term_scroll(int64_t act, int64_t vh) {
  coax_v_t_RenderWorkspace rws = {&g_render_ws, 1};
  return psi_term_scroll(rws, act, vh);
}

static inline coax_string cv_to_str(coax_rv_u8 v) {
  coax_string s = {(const char *)v.data, v.count};
  return s;
}

int64_t psi_host_term_begin_frame(
    int64_t cols,
    int64_t rows,
    coax_rv_u8 model,
    coax_rv_u8 provider,
    coax_rv_u8 cwd,
    int64_t turns,
    int64_t total_tokens,
    int64_t added_lines,
    int64_t removed_lines,
    int64_t phase,
    uint64_t epoch,
    int64_t perm_bypass,
    int64_t has_approval,
    coax_rv_u8 approval_tool,
    coax_rv_u8 approval_sum,
    int64_t has_steer,
    coax_rv_u8 steer_text,
    coax_rv_u8 live_tool,
    coax_rv_u8 spinner_text,
    coax_rv_u8 input_text,
    coax_rv_u8 live_reasoning,
    coax_rv_u8 live_reply) {
  coax_v_t_RenderWorkspace rws = {&g_render_ws, 1};
  return psi_term_begin_frame(
      rws, cols, rows, cv_to_str(model), cv_to_str(provider), cv_to_str(cwd), turns, total_tokens,
      added_lines, removed_lines, phase, epoch, perm_bypass, has_approval, cv_to_str(approval_tool),
      cv_to_str(approval_sum), has_steer, cv_to_str(steer_text), cv_to_str(live_tool),
      cv_to_str(spinner_text), cv_to_str(input_text), cv_to_str(live_reasoning),
      cv_to_str(live_reply));
}

int64_t psi_host_term_push_entry(
    int64_t kind,
    int64_t ok_flag,
    int64_t added_lines,
    int64_t removed_lines,
    coax_rv_u8 title,
    coax_rv_u8 meta,
    coax_rv_u8 file_path,
    coax_rv_u8 body) {
  coax_v_t_RenderWorkspace rws = {&g_render_ws, 1};
  return psi_term_push_entry(
      rws, kind, ok_flag, added_lines, removed_lines, cv_to_str(title), cv_to_str(meta),
      cv_to_str(file_path), cv_to_str(body));
}

int64_t psi_host_term_push_ac_item(coax_rv_u8 item_text, int64_t selected_flag) {
  coax_v_t_RenderWorkspace rws = {&g_render_ws, 1};
  return psi_term_push_ac_item(rws, cv_to_str(item_text), selected_flag);
}

int64_t psi_host_term_finish_frame(int64_t plain, int64_t run_audit, coax_v_u8 out_frame, coax_v_s64 out_stats) {
  coax_v_t_RenderWorkspace rws = {&g_render_ws, 1};
  return psi_term_finish_frame(rws, plain, run_audit, out_frame, out_stats);
}

/* Cumulative allocation counter (catches transient malloc+free pairs inside warm frames). */
static atomic_uint_fast64_t g_total_heap_allocs = 0;

#if defined(__APPLE__)
static int g_malloc_hooked = 0;
static void psi_on_malloc_event(uint32_t type, uintptr_t a1, uintptr_t a2, uintptr_t a3, uintptr_t res, uint32_t skip) {
  (void)a1;
  (void)a2;
  (void)a3;
  (void)res;
  (void)skip;
  if ((type & 2u) != 0u) {
    atomic_fetch_add_explicit(&g_total_heap_allocs, 1u, memory_order_relaxed);
  }
}
static void ensure_malloc_hook(void) {
  if (!g_malloc_hooked) {
    g_malloc_hooked = 1;
    malloc_logger = psi_on_malloc_event;
  }
}
#endif

static int copy_cstr_checked(coax_v_u8 src, char *dst, size_t cap) {
  if (src.count <= 0 || (size_t)src.count >= cap || src.data == NULL) {
    return -1;
  }
  for (int64_t i = 0; i < src.count; i++) {
    if (src.data[i] == 0) return -1;
    dst[i] = (char)src.data[i];
  }
  dst[src.count] = '\0';
  return 0;
}

int64_t psi_host_argc(void) {
  return (int64_t)g_argc;
}

int64_t psi_host_arg_copy(int64_t idx, coax_v_u8 dst) {
  if (idx < 0 || idx >= g_argc || g_argv == NULL) return -1;
  const char *s = g_argv[idx];
  if (s == NULL) return -1;
  size_t len = strlen(s);
  if ((int64_t)len > dst.count) return -1;
  if (len > 0 && dst.data != NULL) memcpy(dst.data, s, len);
  return (int64_t)len;
}

int64_t psi_host_getenv_copy(coax_v_u8 name, coax_v_u8 dst) {
  char key[256];
  if (copy_cstr_checked(name, key, sizeof(key)) != 0) return -1;
  const char *val = getenv(key);
  if (val == NULL) return -1;
  size_t len = strlen(val);
  if ((int64_t)len > dst.count) return -1;
  if (len > 0 && dst.data != NULL) memcpy(dst.data, val, len);
  return (int64_t)len;
}

int64_t psi_host_getcwd_copy(coax_v_u8 dst) {
  char buf[PSI_PATH_CAP];
  if (getcwd(buf, sizeof(buf)) == NULL) return -1;
  size_t len = strlen(buf);
  if ((int64_t)len > dst.count) return -1;
  if (len > 0 && dst.data != NULL) memcpy(dst.data, buf, len);
  return (int64_t)len;
}

int64_t psi_host_mono_ns(void) {
  struct timespec ts;
  if (clock_gettime(CLOCK_MONOTONIC, &ts) != 0) return 0;
  return (int64_t)ts.tv_sec * 1000000000LL + (int64_t)ts.tv_nsec;
}

int64_t psi_host_wall_ms(void) {
  struct timespec ts;
  if (clock_gettime(CLOCK_REALTIME, &ts) != 0) return 0;
  return (int64_t)ts.tv_sec * 1000LL + (int64_t)(ts.tv_nsec / 1000000LL);
}

int64_t psi_host_now_iso8601(coax_v_u8 dst) {
  if (dst.data == NULL || dst.count < 24) return -1;
  struct timespec ts;
  if (clock_gettime(CLOCK_REALTIME, &ts) != 0) return -1;
  struct tm utc_tm;
  if (gmtime_r(&ts.tv_sec, &utc_tm) == NULL) return -1;
  int ms = (int)(ts.tv_nsec / 1000000L);
  if (ms < 0) ms = 0;
  if (ms > 999) ms = 999;
  char tmp[32];
  int n = snprintf(
      tmp,
      sizeof(tmp),
      "%04d-%02d-%02dT%02d:%02d:%02d.%03dZ",
      utc_tm.tm_year + 1900,
      utc_tm.tm_mon + 1,
      utc_tm.tm_mday,
      utc_tm.tm_hour,
      utc_tm.tm_min,
      utc_tm.tm_sec,
      ms);
  if (n <= 0 || n > dst.count) return -1;
  memcpy(dst.data, tmp, (size_t)n);
  return (int64_t)n;
}

int64_t psi_host_max_rss_bytes(void) {
#if defined(__APPLE__)
  task_vm_info_data_t vm_info;
  mach_msg_type_number_t count = TASK_VM_INFO_COUNT;
  if (task_info(mach_task_self(), TASK_VM_INFO, (task_info_t)&vm_info, &count) == KERN_SUCCESS) {
    if (vm_info.phys_footprint > 0) return (int64_t)vm_info.phys_footprint;
  }
  struct rusage ru;
  if (getrusage(RUSAGE_SELF, &ru) == 0) return (int64_t)ru.ru_maxrss;
  return 0;
#else
  struct rusage ru;
  if (getrusage(RUSAGE_SELF, &ru) == 0) return (int64_t)ru.ru_maxrss * 1024LL;
  return 0;
#endif
}

int64_t psi_host_heap_blocks_in_use(void) {
#if defined(__APPLE__)
  ensure_malloc_hook();
  return (int64_t)atomic_load_explicit(&g_total_heap_allocs, memory_order_relaxed);
#elif defined(__GLIBC__) && (__GLIBC__ > 2 || (__GLIBC__ == 2 && __GLIBC_MINOR__ >= 33))
  struct mallinfo2 mi = mallinfo2();
  return (int64_t)atomic_load_explicit(&g_total_heap_allocs, memory_order_relaxed) + (int64_t)mi.uordblks;
#else
  return (int64_t)atomic_load_explicit(&g_total_heap_allocs, memory_order_relaxed);
#endif
}

int64_t psi_host_write_fd(int64_t fd, coax_v_u8 data) {
  if ((fd != 1 && fd != 2) || data.count < 0) return -1;
  int64_t written = 0;
  while (written < data.count) {
    ssize_t n = write((int)fd, data.data + written, (size_t)(data.count - written));
    if (n < 0 && errno == EINTR) continue;
    if (n <= 0) return -1;
    written += (int64_t)n;
  }
  return written;
}

int64_t psi_host_path_kind(coax_v_u8 path) {
  char cpath[PSI_PATH_CAP];
  if (copy_cstr_checked(path, cpath, sizeof(cpath)) != 0) return -1;
  struct stat st;
  if (stat(cpath, &st) != 0) return 0;
  if (S_ISREG(st.st_mode)) return 1;
  if (S_ISDIR(st.st_mode)) return 2;
  return 3;
}

int64_t psi_host_file_size(coax_v_u8 path) {
  char cpath[PSI_PATH_CAP];
  if (copy_cstr_checked(path, cpath, sizeof(cpath)) != 0) return -1;
  struct stat st;
  if (stat(cpath, &st) != 0 || !S_ISREG(st.st_mode)) return -1;
  return (int64_t)st.st_size;
}

static int64_t read_fd_guarded(int fd, int64_t sz, coax_v_u8 dst) {
  if (sz < 0 || sz + PSI_GUARD_BYTES > dst.count) {
    return -2;
  }
  int64_t got = 0;
  while (got < sz) {
    ssize_t n = read(fd, dst.data + got, (size_t)(sz - got));
    if (n < 0 && errno == EINTR) continue;
    if (n < 0) return -1;
    if (n == 0) break;
    got += (int64_t)n;
  }
  memset(dst.data + got, 0, PSI_GUARD_BYTES);
  return got;
}

int64_t psi_host_read_guarded(coax_v_u8 path, coax_v_u8 dst) {
  char cpath[PSI_PATH_CAP];
  if (copy_cstr_checked(path, cpath, sizeof(cpath)) != 0 || dst.data == NULL) return -1;
  int fd = open(cpath, O_RDONLY | O_CLOEXEC);
  if (fd < 0) return -1;
  struct stat st;
  if (fstat(fd, &st) != 0 || !S_ISREG(st.st_mode)) {
    close(fd);
    return -1;
  }
  int64_t rc = read_fd_guarded(fd, (int64_t)st.st_size, dst);
  close(fd);
  return rc;
}

/* Fails closed (-3) on symlinks, non-owner UID, or any group/world permission bit (e.g. 0644). */
int64_t psi_host_read_owner_0600(coax_v_u8 path, coax_v_u8 dst) {
  char cpath[PSI_PATH_CAP];
  if (copy_cstr_checked(path, cpath, sizeof(cpath)) != 0 || dst.data == NULL) return -1;
  struct stat lst;
  if (lstat(cpath, &lst) != 0 || S_ISLNK(lst.st_mode) || !S_ISREG(lst.st_mode)) {
    return -3;
  }
  int open_flags = O_RDONLY | O_CLOEXEC;
#if defined(O_NOFOLLOW)
  open_flags |= O_NOFOLLOW;
#endif
  int fd = open(cpath, open_flags);
  if (fd < 0) return -1;
  struct stat st;
  if (fstat(fd, &st) != 0 || !S_ISREG(st.st_mode) || (st.st_mode & 0077) != 0 || st.st_uid != geteuid()) {
    close(fd);
    return -3;
  }
  int64_t rc = read_fd_guarded(fd, (int64_t)st.st_size, dst);
  close(fd);
  return rc;
}

static size_t align_up_page(size_t n, size_t p) {
  return ((n + p - 1u) / p) * p;
}

static int write_all_file_or_stdout(coax_v_u8 out_path, const uint8_t *data, int64_t len) {
  if (out_path.count == 0) {
    coax_v_u8 v = {(uint8_t *)data, len};
    return psi_host_write_fd(1, v) == len ? 0 : -1;
  }
  coax_v_u8 v = {(uint8_t *)data, len};
  return psi_host_write_file(out_path, v, 0, 0644) == len ? 0 : -1;
}

/* Read-only mmap with >= 8 zeroed trailing guard bytes for arbitrary-size .jsonl files. */
int64_t psi_host_mmap_run(coax_v_u8 path, int64_t op_kind) {
  char cpath[PSI_PATH_CAP];
  if (copy_cstr_checked(path, cpath, sizeof(cpath)) != 0) return -1;
  int fd = open(cpath, O_RDONLY | O_CLOEXEC);
  if (fd < 0) return -1;
  struct stat st;
  if (fstat(fd, &st) != 0 || !S_ISREG(st.st_mode) || st.st_size < 0) {
    close(fd);
    return -1;
  }
  int64_t sz = (int64_t)st.st_size;
  long pg_raw = sysconf(_SC_PAGESIZE);
  size_t pg = pg_raw > 0 ? (size_t)pg_raw : 4096u;
  size_t total_map = align_up_page((size_t)sz + PSI_GUARD_BYTES, pg);

  int anon_flag = MAP_PRIVATE;
#if defined(MAP_ANON)
  anon_flag |= MAP_ANON;
#elif defined(MAP_ANONYMOUS)
  anon_flag |= MAP_ANONYMOUS;
#endif

  uint8_t *base = (uint8_t *)mmap(NULL, total_map, PROT_READ, anon_flag, -1, 0);
  if (base == MAP_FAILED) {
    close(fd);
    return -1;
  }
  if (sz > 0) {
    size_t file_map = align_up_page((size_t)sz, pg);
    void *fmap = mmap(base, file_map, PROT_READ, MAP_PRIVATE | MAP_FIXED, fd, 0);
    if (fmap == MAP_FAILED) {
      munmap(base, total_map);
      close(fd);
      return -1;
    }
  }
  close(fd);

  coax_v_t_AppWorkspace ws = {&g_app_ws, 1};
  coax_v_u8 guarded_view = {base, sz + PSI_GUARD_BYTES};
  int64_t rc = psi_coax_on_mmap(ws, op_kind, guarded_view, sz);
  munmap(base, total_map);
  return rc;
}

/* Dynamically allocates an anonymous mmap export buffer for >768 KiB ATIF/Markdown exports. */
int64_t psi_host_export_alloc_run(int64_t cap_bytes, int64_t is_md, coax_v_u8 out_path) {
  if (cap_bytes <= 0 || cap_bytes > (256LL * 1024LL * 1024LL)) return -1;
  long pg_raw = sysconf(_SC_PAGESIZE);
  size_t pg = pg_raw > 0 ? (size_t)pg_raw : 4096u;
  size_t map_sz = align_up_page((size_t)cap_bytes, pg);

  int anon_flag = MAP_PRIVATE;
#if defined(MAP_ANON)
  anon_flag |= MAP_ANON;
#elif defined(MAP_ANONYMOUS)
  anon_flag |= MAP_ANONYMOUS;
#endif

  uint8_t *buf = (uint8_t *)mmap(NULL, map_sz, PROT_READ | PROT_WRITE, anon_flag, -1, 0);
  if (buf == MAP_FAILED) return -1;

  coax_v_t_AppWorkspace ws = {&g_app_ws, 1};
  coax_v_u8 dst_view = {buf, (int64_t)map_sz};
  int64_t written = psi_coax_on_export_buf(ws, dst_view, is_md);
  int64_t rc = -1;
  if (written >= 0) {
    if (write_all_file_or_stdout(out_path, buf, written) == 0) {
      rc = written;
    } else {
      rc = -2;
    }
  }
  munmap(buf, map_sz);
  return rc;
}

int64_t psi_host_mkdir_all(coax_v_u8 path) {
  char cpath[PSI_PATH_CAP];
  if (copy_cstr_checked(path, cpath, sizeof(cpath)) != 0) return -1;
  size_t len = strlen(cpath);
  for (size_t i = 1; i <= len; i++) {
    if (cpath[i] == '/' || cpath[i] == '\0') {
      char saved = cpath[i];
      cpath[i] = '\0';
      if (mkdir(cpath, 0755) != 0 && errno != EEXIST) {
        struct stat st;
        if (stat(cpath, &st) != 0 || !S_ISDIR(st.st_mode)) {
          cpath[i] = saved;
          return -1;
        }
      }
      cpath[i] = saved;
    }
  }
  return 0;
}

int64_t psi_host_write_file(coax_v_u8 path, coax_v_u8 data, int64_t append_flag, int64_t mode_octal) {
  char cpath[PSI_PATH_CAP];
  if (copy_cstr_checked(path, cpath, sizeof(cpath)) != 0) return -1;
  int flags = O_WRONLY | O_CREAT | O_CLOEXEC | (append_flag ? O_APPEND : O_TRUNC);
  mode_t mode = mode_octal > 0 ? (mode_t)mode_octal : (mode_t)0644;
  int fd = open(cpath, flags, mode);
  if (fd < 0) return -1;
  int64_t written = 0;
  while (written < data.count) {
    ssize_t n = write(fd, data.data + written, (size_t)(data.count - written));
    if (n < 0 && errno == EINTR) continue;
    if (n <= 0) {
      close(fd);
      return -1;
    }
    written += (int64_t)n;
  }
  close(fd);
  return written;
}

int64_t psi_host_list_dir(coax_v_u8 dir, coax_v_u8 dst) {
  char cdir[PSI_PATH_CAP];
  if (copy_cstr_checked(dir, cdir, sizeof(cdir)) != 0 || dst.data == NULL) return -1;
  DIR *d = opendir(cdir);
  if (d == NULL) return -1;
  int64_t out = 0;
  struct dirent *ent;
  while ((ent = readdir(d)) != NULL) {
    const char *nm = ent->d_name;
    if (nm[0] == '.' && (nm[1] == '\0' || (nm[1] == '.' && nm[2] == '\0'))) continue;
    size_t len = strlen(nm);
    if (len == 0 || out + (int64_t)len + 1 > dst.count) continue;
    memcpy(dst.data + out, nm, len);
    out += (int64_t)len;
    dst.data[out++] = '\n';
  }
  closedir(d);
  return out;
}

/* ---------------- Strict 127.0.0.1 & [::1] Loopback TCP Client ---------------- */

static int connect_loopback_af(int af, uint16_t port, int timeout_ms) {
  int fd = socket(af, SOCK_STREAM, 0);
  if (fd < 0) return -1;
#if defined(FD_CLOEXEC)
  int fd_flags = fcntl(fd, F_GETFD, 0);
  if (fd_flags >= 0) fcntl(fd, F_SETFD, fd_flags | FD_CLOEXEC);
#endif
#if defined(SO_NOSIGPIPE)
  int one = 1;
  setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &one, sizeof(one));
#endif
  int fl = fcntl(fd, F_GETFL, 0);
  if (fl >= 0) fcntl(fd, F_SETFL, fl | O_NONBLOCK);

  struct sockaddr_storage ss;
  socklen_t addr_len = 0;
  memset(&ss, 0, sizeof(ss));
  if (af == AF_INET6) {
    struct sockaddr_in6 *a6 = (struct sockaddr_in6 *)&ss;
    a6->sin6_family = AF_INET6;
    a6->sin6_port = htons(port);
    a6->sin6_addr = in6addr_loopback;
    addr_len = sizeof(*a6);
  } else {
    struct sockaddr_in *a4 = (struct sockaddr_in *)&ss;
    a4->sin_family = AF_INET;
    a4->sin_port = htons(port);
    a4->sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    addr_len = sizeof(*a4);
  }

  int rc = connect(fd, (struct sockaddr *)&ss, addr_len);
  if (rc != 0) {
    if (errno != EINPROGRESS) {
      close(fd);
      return -1;
    }
    struct pollfd pfd = {fd, POLLOUT, 0};
    int wait_ms = timeout_ms > 0 ? timeout_ms : 5000;
    int pr = poll(&pfd, 1, wait_ms);
    if (pr <= 0) {
      close(fd);
      return -1;
    }
    int so_err = 0;
    socklen_t slen = sizeof(so_err);
    if (getsockopt(fd, SOL_SOCKET, SO_ERROR, &so_err, &slen) != 0 || so_err != 0) {
      close(fd);
      return -1;
    }
  }
  if (fl >= 0) fcntl(fd, F_SETFL, fl);
  return fd;
}

/* host_kind: 0 = 127.0.0.1, 1 = [::1], 2 = localhost (127.0.0.1 then [::1] fallback) */
int64_t psi_host_loopback_connect(int64_t host_kind, int64_t port, int64_t timeout_ms) {
  if (port <= 0 || port > 65535) return -1;
  int tms = timeout_ms > 0 ? (int)timeout_ms : 5000;
  if (host_kind == 1) {
    return (int64_t)connect_loopback_af(AF_INET6, (uint16_t)port, tms);
  }
  int fd = connect_loopback_af(AF_INET, (uint16_t)port, tms);
  if (fd >= 0 || host_kind != 2) {
    return (int64_t)fd;
  }
  return (int64_t)connect_loopback_af(AF_INET6, (uint16_t)port, tms);
}

int64_t psi_host_sock_send(int64_t fd, coax_v_u8 data) {
  if (fd < 0 || data.count < 0) return -1;
  int64_t sent = 0;
  while (sent < data.count) {
    int flags = 0;
#if defined(MSG_NOSIGNAL)
    flags |= MSG_NOSIGNAL;
#endif
    ssize_t n = send((int)fd, data.data + sent, (size_t)(data.count - sent), flags);
    if (n < 0 && errno == EINTR) continue;
    if (n <= 0) return -1;
    sent += (int64_t)n;
  }
  return sent;
}

int64_t psi_host_sock_recv(int64_t fd, coax_v_u8 dst, int64_t timeout_ms) {
  if (fd < 0 || dst.data == NULL || dst.count <= 0) return -1;
  struct pollfd pfd = {(int)fd, POLLIN, 0};
  int wait_ms = timeout_ms < 0 ? -1 : (int)timeout_ms;
  int pr = poll(&pfd, 1, wait_ms);
  if (pr < 0) {
    return errno == EINTR ? -2 : -1;
  }
  if (pr == 0) return -2;
  ssize_t n = recv((int)fd, dst.data, (size_t)dst.count, 0);
  if (n < 0) {
    return (errno == EINTR || errno == EAGAIN || errno == EWOULDBLOCK) ? -2 : -1;
  }
  return (int64_t)n;
}

int64_t psi_host_sock_close(int64_t fd) {
  if (fd < 0) return -1;
  return close((int)fd) == 0 ? 0 : -1;
}

/* ---------------- Runtime dlopen SQLite3 Shim ---------------- */

typedef struct sqlite3 sqlite3;
typedef struct sqlite3_stmt sqlite3_stmt;

#define SQLITE_OK 0
#define SQLITE_ROW 100
#define SQLITE_DONE 101
#define SQLITE_OPEN_READONLY 0x00000001
#define SQLITE_OPEN_READWRITE 0x00000002
#define SQLITE_OPEN_CREATE 0x00000004
#define SQLITE_OPEN_NOMUTEX 0x00008000
#define SQLITE_TRANSIENT ((void (*)(void *)) - 1)

typedef int (*fn_sqlite3_open_v2)(const char *, sqlite3 **, int, const char *);
typedef int (*fn_sqlite3_close_v2)(sqlite3 *);
typedef int (*fn_sqlite3_busy_timeout)(sqlite3 *, int);
typedef int (*fn_sqlite3_exec)(sqlite3 *, const char *, int (*)(void *, int, char **, char **), void *, char **);
typedef int (*fn_sqlite3_prepare_v2)(sqlite3 *, const char *, int, sqlite3_stmt **, const char **);
typedef int (*fn_sqlite3_bind_text)(sqlite3_stmt *, int, const char *, int, void (*)(void *));
typedef int (*fn_sqlite3_bind_int64)(sqlite3_stmt *, int, int64_t);
typedef int (*fn_sqlite3_bind_double)(sqlite3_stmt *, int, double);
typedef int (*fn_sqlite3_step)(sqlite3_stmt *);
typedef int64_t (*fn_sqlite3_column_int64)(sqlite3_stmt *, int);
typedef const unsigned char *(*fn_sqlite3_column_text)(sqlite3_stmt *, int);
typedef int (*fn_sqlite3_column_bytes)(sqlite3_stmt *, int);
typedef int64_t (*fn_sqlite3_last_insert_rowid)(sqlite3 *);
typedef int (*fn_sqlite3_finalize)(sqlite3_stmt *);

static struct {
  int loaded;
  void *lib;
  fn_sqlite3_open_v2 open_v2;
  fn_sqlite3_close_v2 close_v2;
  fn_sqlite3_busy_timeout busy_timeout;
  fn_sqlite3_exec exec;
  fn_sqlite3_prepare_v2 prepare_v2;
  fn_sqlite3_bind_text bind_text;
  fn_sqlite3_bind_int64 bind_int64;
  fn_sqlite3_bind_double bind_double;
  fn_sqlite3_step step;
  fn_sqlite3_column_int64 column_int64;
  fn_sqlite3_column_text column_text;
  fn_sqlite3_column_bytes column_bytes;
  fn_sqlite3_last_insert_rowid last_insert_rowid;
  fn_sqlite3_finalize finalize;
} g_sql;

static int ensure_sqlite_loaded(void) {
  if (g_sql.loaded == 1) return 0;
  if (g_sql.loaded == -1) return -1;
#if defined(__APPLE__)
  void *h = dlopen("/usr/lib/libsqlite3.dylib", RTLD_LAZY | RTLD_LOCAL);
#else
  void *h = dlopen("libsqlite3.so.0", RTLD_LAZY | RTLD_LOCAL);
  if (!h) h = dlopen("libsqlite3.so", RTLD_LAZY | RTLD_LOCAL);
#endif
  if (!h) {
    g_sql.loaded = -1;
    return -1;
  }
  g_sql.lib = h;
  g_sql.open_v2 = (fn_sqlite3_open_v2)dlsym(h, "sqlite3_open_v2");
  g_sql.close_v2 = (fn_sqlite3_close_v2)dlsym(h, "sqlite3_close_v2");
  g_sql.busy_timeout = (fn_sqlite3_busy_timeout)dlsym(h, "sqlite3_busy_timeout");
  g_sql.exec = (fn_sqlite3_exec)dlsym(h, "sqlite3_exec");
  g_sql.prepare_v2 = (fn_sqlite3_prepare_v2)dlsym(h, "sqlite3_prepare_v2");
  g_sql.bind_text = (fn_sqlite3_bind_text)dlsym(h, "sqlite3_bind_text");
  g_sql.bind_int64 = (fn_sqlite3_bind_int64)dlsym(h, "sqlite3_bind_int64");
  g_sql.bind_double = (fn_sqlite3_bind_double)dlsym(h, "sqlite3_bind_double");
  g_sql.step = (fn_sqlite3_step)dlsym(h, "sqlite3_step");
  g_sql.column_int64 = (fn_sqlite3_column_int64)dlsym(h, "sqlite3_column_int64");
  g_sql.column_text = (fn_sqlite3_column_text)dlsym(h, "sqlite3_column_text");
  g_sql.column_bytes = (fn_sqlite3_column_bytes)dlsym(h, "sqlite3_column_bytes");
  g_sql.last_insert_rowid = (fn_sqlite3_last_insert_rowid)dlsym(h, "sqlite3_last_insert_rowid");
  g_sql.finalize = (fn_sqlite3_finalize)dlsym(h, "sqlite3_finalize");

  if (!g_sql.open_v2 || !g_sql.close_v2 || !g_sql.busy_timeout || !g_sql.exec ||
      !g_sql.prepare_v2 || !g_sql.bind_text || !g_sql.bind_int64 || !g_sql.bind_double ||
      !g_sql.step || !g_sql.column_int64 || !g_sql.column_text || !g_sql.column_bytes ||
      !g_sql.last_insert_rowid || !g_sql.finalize) {
    g_sql.loaded = -1;
    return -1;
  }
  g_sql.loaded = 1;
  return 0;
}

#define MAX_SQL_DBS 8
#define MAX_SQL_STMTS 16

static struct {
  sqlite3 *db;
  uint32_t epoch;
} g_dbs[MAX_SQL_DBS];

static struct {
  sqlite3_stmt *stmt;
  uint32_t epoch;
} g_stmts[MAX_SQL_STMTS];

static sqlite3 *resolve_db(int64_t packed) {
  if (packed <= 0) return NULL;
  int slot = (int)(packed & 0xFFFF);
  uint32_t ep = (uint32_t)((uint64_t)packed >> 16);
  if (slot < 0 || slot >= MAX_SQL_DBS || ep == 0) return NULL;
  if (g_dbs[slot].db == NULL || g_dbs[slot].epoch != ep) return NULL;
  return g_dbs[slot].db;
}

static sqlite3_stmt *resolve_stmt(int64_t packed) {
  if (packed <= 0) return NULL;
  int slot = (int)(packed & 0xFFFF);
  uint32_t ep = (uint32_t)((uint64_t)packed >> 16);
  if (slot < 0 || slot >= MAX_SQL_STMTS || ep == 0) return NULL;
  if (g_stmts[slot].stmt == NULL || g_stmts[slot].epoch != ep) return NULL;
  return g_stmts[slot].stmt;
}

int64_t psi_host_sql_open(coax_v_u8 path, int64_t readonly_flag) {
  if (ensure_sqlite_loaded() != 0) return -1;
  char cpath[PSI_PATH_CAP];
  if (copy_cstr_checked(path, cpath, sizeof(cpath)) != 0) return -1;
  int slot = -1;
  for (int i = 0; i < MAX_SQL_DBS; i++) {
    if (g_dbs[i].db == NULL) {
      slot = i;
      break;
    }
  }
  if (slot < 0) return -1;

  sqlite3 *db = NULL;
  int flags = readonly_flag
                  ? (SQLITE_OPEN_READONLY | SQLITE_OPEN_NOMUTEX)
                  : (SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_NOMUTEX);
  if (g_sql.open_v2(cpath, &db, flags, NULL) != SQLITE_OK || db == NULL) {
    if (db) g_sql.close_v2(db);
    return -1;
  }
  g_sql.busy_timeout(db, 5000);
  g_dbs[slot].epoch += 1;
  if (g_dbs[slot].epoch == 0) g_dbs[slot].epoch = 1;
  g_dbs[slot].db = db;
  return ((int64_t)g_dbs[slot].epoch << 16) | (int64_t)slot;
}

int64_t psi_host_sql_close(int64_t packed_db) {
  sqlite3 *db = resolve_db(packed_db);
  if (!db) return -1;
  int slot = (int)(packed_db & 0xFFFF);
  g_dbs[slot].db = NULL;
  g_dbs[slot].epoch += 1;
  return g_sql.close_v2(db) == SQLITE_OK ? 0 : -1;
}

int64_t psi_host_sql_exec(int64_t packed_db, coax_v_u8 sql) {
  sqlite3 *db = resolve_db(packed_db);
  if (!db) return -1;
  char csql[4096];
  if (copy_cstr_checked(sql, csql, sizeof(csql)) != 0) return -1;
  return g_sql.exec(db, csql, NULL, NULL, NULL) == SQLITE_OK ? 0 : -1;
}

int64_t psi_host_sql_prepare(int64_t packed_db, coax_v_u8 sql) {
  sqlite3 *db = resolve_db(packed_db);
  if (!db || sql.data == NULL || sql.count <= 0) return -1;
  int slot = -1;
  for (int i = 0; i < MAX_SQL_STMTS; i++) {
    if (g_stmts[i].stmt == NULL) {
      slot = i;
      break;
    }
  }
  if (slot < 0) return -1;
  sqlite3_stmt *stmt = NULL;
  if (g_sql.prepare_v2(db, (const char *)sql.data, (int)sql.count, &stmt, NULL) != SQLITE_OK || stmt == NULL) {
    if (stmt) g_sql.finalize(stmt);
    return -1;
  }
  g_stmts[slot].epoch += 1;
  if (g_stmts[slot].epoch == 0) g_stmts[slot].epoch = 1;
  g_stmts[slot].stmt = stmt;
  return ((int64_t)g_stmts[slot].epoch << 16) | (int64_t)slot;
}

int64_t psi_host_sql_bind_text(int64_t packed_stmt, int64_t idx1, coax_v_u8 val) {
  sqlite3_stmt *stmt = resolve_stmt(packed_stmt);
  if (!stmt || idx1 < 1 || val.count < 0) return -1;
  const char *ptr = (val.count > 0 && val.data != NULL) ? (const char *)val.data : "";
  return g_sql.bind_text(stmt, (int)idx1, ptr, (int)val.count, SQLITE_TRANSIENT) == SQLITE_OK ? 0 : -1;
}

int64_t psi_host_sql_bind_int64(int64_t packed_stmt, int64_t idx1, int64_t val) {
  sqlite3_stmt *stmt = resolve_stmt(packed_stmt);
  if (!stmt || idx1 < 1) return -1;
  return g_sql.bind_int64(stmt, (int)idx1, val) == SQLITE_OK ? 0 : -1;
}

int64_t psi_host_sql_bind_double(int64_t packed_stmt, int64_t idx1, double val) {
  sqlite3_stmt *stmt = resolve_stmt(packed_stmt);
  if (!stmt || idx1 < 1) return -1;
  return g_sql.bind_double(stmt, (int)idx1, val) == SQLITE_OK ? 0 : -1;
}

int64_t psi_host_sql_step(int64_t packed_stmt) {
  sqlite3_stmt *stmt = resolve_stmt(packed_stmt);
  if (!stmt) return -1;
  int rc = g_sql.step(stmt);
  if (rc == SQLITE_ROW) return 1;
  if (rc == SQLITE_DONE) return 0;
  return -1;
}

int64_t psi_host_sql_col_int64(int64_t packed_stmt, int64_t col0) {
  sqlite3_stmt *stmt = resolve_stmt(packed_stmt);
  if (!stmt || col0 < 0) return 0;
  return g_sql.column_int64(stmt, (int)col0);
}

int64_t psi_host_sql_col_text(int64_t packed_stmt, int64_t col0, coax_v_u8 dst) {
  sqlite3_stmt *stmt = resolve_stmt(packed_stmt);
  if (!stmt || col0 < 0 || dst.data == NULL || dst.count <= 0) return 0;
  const unsigned char *txt = g_sql.column_text(stmt, (int)col0);
  int blen = g_sql.column_bytes(stmt, (int)col0);
  if (!txt || blen <= 0) return 0;
  int64_t copy_n = (int64_t)blen < dst.count ? (int64_t)blen : dst.count;
  memcpy(dst.data, txt, (size_t)copy_n);
  return copy_n;
}

int64_t psi_host_sql_last_rowid(int64_t packed_db) {
  sqlite3 *db = resolve_db(packed_db);
  if (!db) return 0;
  return g_sql.last_insert_rowid(db);
}

int64_t psi_host_sql_finalize(int64_t packed_stmt) {
  sqlite3_stmt *stmt = resolve_stmt(packed_stmt);
  if (!stmt) return -1;
  int slot = (int)(packed_stmt & 0xFFFF);
  g_stmts[slot].stmt = NULL;
  g_stmts[slot].epoch += 1;
  return g_sql.finalize(stmt) == SQLITE_OK ? 0 : -1;
}

/* ---------------- TTY Raw Mode & Host-Provenance Signals ---------------- */

static struct termios g_saved_termios;
static int g_termios_active = 0;
static volatile sig_atomic_t g_winch_flag = 0;
static volatile sig_atomic_t g_stop_sig = 0;
static uint64_t g_signal_cookie = 0;

static void on_host_winch(int sig) {
  (void)sig;
  g_winch_flag = 1;
}

static void on_host_stop(int sig) {
  g_stop_sig = sig;
}

int64_t psi_host_tty_raw(int64_t on) {
  if (on) {
    struct termios t;
    if (tcgetattr(0, &t) != 0) return -1;
    if (!g_termios_active) g_saved_termios = t;
    t.c_lflag &= ~(tcflag_t)(ECHO | ICANON | ISIG | IEXTEN);
    t.c_iflag &= ~(tcflag_t)(IXON | ICRNL | INLCR);
    t.c_cc[VMIN] = 0;
    t.c_cc[VTIME] = 0;
    if (tcsetattr(0, TCSANOW, &t) != 0) return -1;
    g_termios_active = 1;
    return 0;
  }
  if (!g_termios_active) return 0;
  g_termios_active = 0;
  return tcsetattr(0, TCSANOW, &g_saved_termios) == 0 ? 0 : -1;
}

int64_t psi_host_tty_size(void) {
  if (!isatty(0) || !isatty(1)) return -1;
  struct winsize ws;
  memset(&ws, 0, sizeof(ws));
  if (ioctl(0, TIOCGWINSZ, &ws) != 0 && ioctl(1, TIOCGWINSZ, &ws) != 0) return -1;
  uint16_t rows = ws.ws_row > 0 ? ws.ws_row : 36u;
  uint16_t cols = ws.ws_col > 0 ? ws.ws_col : 120u;
  return ((int64_t)rows << 16) | (int64_t)cols;
}

int64_t psi_host_tty_poll_byte(int64_t timeout_ms) {
  struct pollfd pfd = {0, POLLIN, 0};
  int r = poll(&pfd, 1, timeout_ms < 0 ? -1 : (int)timeout_ms);
  if (r <= 0) return -1;
  unsigned char ch = 0;
  ssize_t n = read(0, &ch, 1);
  if (n == 1) return (int64_t)ch;
  if (n < 0 && errno == EINTR) return -1;
  return -2;
}

int64_t psi_host_tty_watch_signals(uint64_t secret_cookie) {
  g_signal_cookie = secret_cookie;
  struct sigaction sa;
  memset(&sa, 0, sizeof(sa));
  sigemptyset(&sa.sa_mask);
  sa.sa_handler = on_host_stop;
  sigaction(SIGINT, &sa, NULL);
  sigaction(SIGTERM, &sa, NULL);
  sigaction(SIGHUP, &sa, NULL);
  sa.sa_handler = on_host_winch;
  sa.sa_flags = SA_RESTART;
  sigaction(SIGWINCH, &sa, NULL);
  return 0;
}

uint64_t psi_host_tty_take_winch_cookie(void) {
  if (!g_winch_flag) return 0;
  g_winch_flag = 0;
  return g_signal_cookie;
}

int64_t psi_host_tty_take_stop_sig(void) {
  int s = (int)g_stop_sig;
  g_stop_sig = 0;
  return (int64_t)s;
}

int main(int argc, char **argv) {
#if defined(__APPLE__)
  ensure_malloc_hook();
#endif
  signal(SIGPIPE, SIG_IGN);
  g_argc = argc;
  g_argv = argv;
  coax_v_t_AppWorkspace ws = {&g_app_ws, 1};
  int64_t rc = psi_coax_entry(ws);
  if (g_termios_active) psi_host_tty_raw(0);
  fflush(stdout);
  fflush(stderr);
  return (rc < 0 || rc > 255) ? 1 : (int)rc;
}
