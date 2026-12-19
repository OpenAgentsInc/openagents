/* Firm reason: 5 (thin Linux pre-C23 glibc 2.34 symbol compatibility shim for portable openagents-swarm binaries; holds no product logic) */
/*
 * SPDX-License-Identifier: Apache-2.0
 *
 * Pre-C23 glibc 2.34+ dynamic-symbol compatibility shim for Linux binaries.
 *
 * Builds compiled against glibc >= 2.38 headers (Nixpkgs, Ubuntu 24.04+, Arch,
 * Fedora 40+) emit dynamic references that fail to resolve on RHEL/Rocky/Alma 9
 * (glibc 2.34), Ubuntu 22.04 LTS (glibc 2.35), and Debian 12 (glibc 2.36):
 *   1. _GNU_SOURCE / C23 redirects strtol*, strtoimax*, and *scanf to __isoc23_*
 *      symbols added in glibc 2.38.
 *   2. Static libstdc++ (std::random_device) and modern C helpers reference
 *      arc4random@GLIBC_2.36.
 *   3. glibc 2.35+ / 2.38+ bumped default .symver tags for hypot/hypotf and
 *      fmod/fmodf even though the original GLIBC_2.2.5 (x86_64) and GLIBC_2.17
 *      (aarch64) definitions remain exported by every glibc libm.so.6.
 *
 * Compile this translation unit with: -std=gnu17 -U_GNU_SOURCE
 * Link with: -Wl,--wrap=fmod -Wl,--wrap=fmodf -Wl,--wrap=hypot -Wl,--wrap=hypotf
 * (and -static-libstdc++ -static-libgcc when linking C++ objects).
 */

#ifdef __linux__

#undef _GNU_SOURCE
#undef _ISOC2X_SOURCE
#undef _ISOC23_SOURCE
#ifndef _DEFAULT_SOURCE
#define _DEFAULT_SOURCE 1
#endif
#ifndef _POSIX_C_SOURCE
#define _POSIX_C_SOURCE 200809L
#endif

#include <errno.h>

#ifdef __GLIBC__

#include <elf.h>
#include <fcntl.h>
#include <inttypes.h>
#include <stdarg.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/random.h>
#include <unistd.h>

#if defined(__GLIBC_USE_C2X_STRTOL) && __GLIBC_USE_C2X_STRTOL
#error "linux-glibc-compat.c must be compiled with -std=gnu17 -U_GNU_SOURCE (without C23 strtol redirects)"
#endif
#if defined(__GLIBC_USE_ISOC23) && __GLIBC_USE_ISOC23
#error "linux-glibc-compat.c must be compiled with -std=gnu17 -U_GNU_SOURCE (without C23 redirects)"
#endif

__attribute__((format(scanf, 2, 3))) int __isoc23_sscanf(const char *s, const char *fmt, ...);
__attribute__((format(scanf, 2, 0))) int __isoc23_vsscanf(const char *s, const char *fmt, va_list ap);
__attribute__((format(scanf, 2, 3))) int __isoc23_fscanf(FILE *stream, const char *fmt, ...);
__attribute__((format(scanf, 2, 0))) int __isoc23_vfscanf(FILE *stream, const char *fmt, va_list ap);
__attribute__((format(scanf, 1, 2))) int __isoc23_scanf(const char *fmt, ...);
__attribute__((format(scanf, 1, 0))) int __isoc23_vscanf(const char *fmt, va_list ap);
long __isoc23_strtol(const char *nptr, char **endptr, int base);
long long __isoc23_strtoll(const char *nptr, char **endptr, int base);
unsigned long __isoc23_strtoul(const char *nptr, char **endptr, int base);
unsigned long long __isoc23_strtoull(const char *nptr, char **endptr, int base);
intmax_t __isoc23_strtoimax(const char *nptr, char **endptr, int base);
uintmax_t __isoc23_strtoumax(const char *nptr, char **endptr, int base);
uint32_t arc4random(void);
void arc4random_buf(void *buf, size_t nbytes);

__attribute__((weak, format(scanf, 2, 3))) int __isoc23_sscanf(const char *s, const char *fmt, ...) {
  va_list ap;
  va_start(ap, fmt);
  int rc = vsscanf(s, fmt, ap);
  va_end(ap);
  return rc;
}

__attribute__((weak, format(scanf, 2, 0))) int __isoc23_vsscanf(const char *s, const char *fmt, va_list ap) {
  return vsscanf(s, fmt, ap);
}

__attribute__((weak, format(scanf, 2, 3))) int __isoc23_fscanf(FILE *stream, const char *fmt, ...) {
  va_list ap;
  va_start(ap, fmt);
  int rc = vfscanf(stream, fmt, ap);
  va_end(ap);
  return rc;
}

__attribute__((weak, format(scanf, 2, 0))) int __isoc23_vfscanf(FILE *stream, const char *fmt, va_list ap) {
  return vfscanf(stream, fmt, ap);
}

__attribute__((weak, format(scanf, 1, 2))) int __isoc23_scanf(const char *fmt, ...) {
  va_list ap;
  va_start(ap, fmt);
  int rc = vscanf(fmt, ap);
  va_end(ap);
  return rc;
}

__attribute__((weak, format(scanf, 1, 0))) int __isoc23_vscanf(const char *fmt, va_list ap) {
  return vscanf(fmt, ap);
}

__attribute__((weak)) long __isoc23_strtol(const char *nptr, char **endptr, int base) {
  return strtol(nptr, endptr, base);
}

__attribute__((weak)) long long __isoc23_strtoll(const char *nptr, char **endptr, int base) {
  return strtoll(nptr, endptr, base);
}

__attribute__((weak)) unsigned long __isoc23_strtoul(const char *nptr, char **endptr, int base) {
  return strtoul(nptr, endptr, base);
}

__attribute__((weak)) unsigned long long __isoc23_strtoull(const char *nptr, char **endptr, int base) {
  return strtoull(nptr, endptr, base);
}

__attribute__((weak)) intmax_t __isoc23_strtoimax(const char *nptr, char **endptr, int base) {
  return strtoimax(nptr, endptr, base);
}

__attribute__((weak)) uintmax_t __isoc23_strtoumax(const char *nptr, char **endptr, int base) {
  return strtoumax(nptr, endptr, base);
}

static int oa_glibc_compat_entropy(unsigned char *dst, size_t len) {
  size_t filled = 0;
  while (filled < len) {
    ssize_t n = getrandom(dst + filled, len - filled, 0);
    if (n > 0) {
      filled += (size_t)n;
    } else if (n < 0 && errno == EINTR) {
      continue;
    } else {
      break;
    }
  }
  if (filled == len) {
    return 0;
  }

  int fd = open("/dev/urandom", O_RDONLY | O_CLOEXEC);
  if (fd < 0) {
    return -1;
  }
  while (filled < len) {
    ssize_t n = read(fd, dst + filled, len - filled);
    if (n > 0) {
      filled += (size_t)n;
    } else if (n < 0 && errno == EINTR) {
      continue;
    } else {
      break;
    }
  }
  close(fd);
  return filled == len ? 0 : -1;
}

__attribute__((weak)) void arc4random_buf(void *buf, size_t nbytes) {
  if (nbytes == 0) {
    return;
  }
  if (oa_glibc_compat_entropy((unsigned char *)buf, nbytes) != 0) {
    abort();
  }
}

__attribute__((weak)) uint32_t arc4random(void) {
  uint32_t out = 0;
  arc4random_buf(&out, sizeof(out));
  return out;
}

#if defined(__x86_64__) || defined(__aarch64__)
/*
 * GCC 12+ libgcc_eh.a (-static-libgcc) references _dl_find_object@GLIBC_2.35
 * in _Unwind_Find_FDE. Provide a weak dl_iterate_phdr(3) implementation
 * (GLIBC_2.2.5 on x86_64, GLIBC_2.17 on aarch64) so C++ binaries linked with
 * -static-libstdc++ -static-libgcc unwind exceptions cleanly on RHEL/Rocky 9
 * (glibc 2.34) with zero GLIBC_2.35 VERNEED entries.
 */
struct oa_dl_find_object {
  unsigned long long dlfo_flags;
  void *dlfo_map_start;
  void *dlfo_map_end;
  void *dlfo_link_map;
  void *dlfo_eh_frame;
  unsigned long long dlfo_reserved[7];
};

struct oa_dl_phdr_info_prefix {
  Elf64_Addr dlpi_addr;
  const char *dlpi_name;
  const Elf64_Phdr *dlpi_phdr;
  Elf64_Half dlpi_phnum;
};

struct oa_dlfo_query {
  uintptr_t pc;
  struct oa_dl_find_object *out;
};

extern int dl_iterate_phdr(int (*callback)(void *info, size_t size, void *data), void *data);
int _dl_find_object(void *address, struct oa_dl_find_object *result);

static int oa_dlfo_phdr_cb(void *raw_info, size_t size, void *raw_data) {
  (void)size;
  const struct oa_dl_phdr_info_prefix *info = (const struct oa_dl_phdr_info_prefix *)raw_info;
  struct oa_dlfo_query *q = (struct oa_dlfo_query *)raw_data;
  if (info == NULL || info->dlpi_phdr == NULL) {
    return 0;
  }

  const uintptr_t base = (uintptr_t)info->dlpi_addr;
  uintptr_t map_start = UINTPTR_MAX;
  uintptr_t map_end = 0;
  void *eh_frame = NULL;
  int contains = 0;

  for (Elf64_Half i = 0; i < info->dlpi_phnum; i++) {
    const Elf64_Phdr *ph = &info->dlpi_phdr[i];
    if (ph->p_type == PT_LOAD) {
      const uintptr_t seg_start = base + (uintptr_t)ph->p_vaddr;
      const uintptr_t seg_end = seg_start + (uintptr_t)ph->p_memsz;
      if (seg_start < map_start) map_start = seg_start;
      if (seg_end > map_end) map_end = seg_end;
      if (q->pc >= seg_start && q->pc < seg_end) {
        contains = 1;
      }
    } else if (ph->p_type == PT_GNU_EH_FRAME) {
      eh_frame = (void *)(base + (uintptr_t)ph->p_vaddr);
    }
  }

  if (!contains) {
    return 0;
  }

  memset(q->out, 0, sizeof(*q->out));
  q->out->dlfo_map_start = (void *)map_start;
  q->out->dlfo_map_end = (void *)map_end;
  q->out->dlfo_eh_frame = eh_frame;
  return 1;
}

__attribute__((weak)) int _dl_find_object(void *address, struct oa_dl_find_object *result) {
  if (result == NULL) {
    return -1;
  }
  struct oa_dlfo_query q;
  q.pc = (uintptr_t)address;
  q.out = result;
  return dl_iterate_phdr(oa_dlfo_phdr_cb, &q) ? 0 : -1;
}
#endif

#if defined(__x86_64__)
#define OA_GLIBC_LIBM_BASE_VER "GLIBC_2.2.5"
#elif defined(__aarch64__)
#define OA_GLIBC_LIBM_BASE_VER "GLIBC_2.17"
#endif

#ifdef OA_GLIBC_LIBM_BASE_VER
extern double oa_glibc_base_fmod(double x, double y);
extern float oa_glibc_base_fmodf(float x, float y);
extern double oa_glibc_base_hypot(double x, double y);
extern float oa_glibc_base_hypotf(float x, float y);

__asm__(".symver oa_glibc_base_fmod, fmod@" OA_GLIBC_LIBM_BASE_VER);
__asm__(".symver oa_glibc_base_fmodf, fmodf@" OA_GLIBC_LIBM_BASE_VER);
__asm__(".symver oa_glibc_base_hypot, hypot@" OA_GLIBC_LIBM_BASE_VER);
__asm__(".symver oa_glibc_base_hypotf, hypotf@" OA_GLIBC_LIBM_BASE_VER);

double __wrap_fmod(double x, double y);
float __wrap_fmodf(float x, float y);
double __wrap_hypot(double x, double y);
float __wrap_hypotf(float x, float y);

double __wrap_fmod(double x, double y) {
  return oa_glibc_base_fmod(x, y);
}

float __wrap_fmodf(float x, float y) {
  return oa_glibc_base_fmodf(x, y);
}

double __wrap_hypot(double x, double y) {
  return oa_glibc_base_hypot(x, y);
}

float __wrap_hypotf(float x, float y) {
  return oa_glibc_base_hypotf(x, y);
}
#endif

#else
typedef int oa_linux_glibc_compat_non_glibc_t;
#endif /* __GLIBC__ */

#else
typedef int oa_linux_glibc_compat_non_linux_t;
#endif /* __linux__ */
