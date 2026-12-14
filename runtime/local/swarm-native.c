/* Firm reason: 5 (thin non-blocking stdin poll, stdout flush, and streaming file SHA-256 C bridge for openagents-swarm) */
#include "swarm-native.h"
#include "sha256-fast.h"
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#if defined(_WIN32)
#include <io.h>
#include <sys/stat.h>
#include <windows.h>
#else
#include <poll.h>
#include <sys/stat.h>
#include <unistd.h>
#endif
#if defined(__APPLE__)
#include <CommonCrypto/CommonDigest.h>
#endif

static uint8_t g_stdin_buf[16384];
static int64_t g_stdin_used = 0;
static int g_stdin_eof = 0;

static int64_t drain_buffered_line(coax_v_u8 out) {
  for (int64_t i = 0; i < g_stdin_used; i++) {
    if (g_stdin_buf[i] == '\n') {
      int64_t line_len = i;
      if (line_len > 0 && g_stdin_buf[line_len - 1] == '\r') {
        line_len--;
      }
      int64_t copy_len = line_len <= out.count ? line_len : out.count;
      if (copy_len > 0 && out.data != NULL) {
        memcpy(out.data, g_stdin_buf, (size_t)copy_len);
      }
      int64_t rem = g_stdin_used - (i + 1);
      if (rem > 0) {
        memmove(g_stdin_buf, g_stdin_buf + i + 1, (size_t)rem);
      }
      g_stdin_used = rem;
      return copy_len;
    }
  }
  if (g_stdin_eof) {
    if (g_stdin_used > 0) {
      int64_t copy_len = g_stdin_used <= out.count ? g_stdin_used : out.count;
      if (copy_len > 0 && out.data != NULL) {
        memcpy(out.data, g_stdin_buf, (size_t)copy_len);
      }
      g_stdin_used = 0;
      return copy_len;
    }
    return -2;
  }
  return -1;
}

int64_t cxswarm_stdin_line(coax_v_u8 out, int64_t wait_ms) {
  if (out.count < 0) return -1;
  int64_t got = drain_buffered_line(out);
  if (got != -1) return got;

#if defined(_WIN32)
  (void)wait_ms;
  HANDLE h = GetStdHandle(STD_INPUT_HANDLE);
  if (h == INVALID_HANDLE_VALUE || h == NULL) {
    g_stdin_eof = 1;
    return -2;
  }
  DWORD avail = 0;
  if (!PeekNamedPipe(h, NULL, 0, NULL, &avail, NULL)) {
    g_stdin_eof = 1;
    return drain_buffered_line(out);
  }
  if (avail == 0) return -1;
  DWORD space = (DWORD)(sizeof(g_stdin_buf) - (size_t)g_stdin_used);
  if (space == 0) {
    g_stdin_used = 0;
    return -1;
  }
  DWORD to_read = avail < space ? avail : space;
  DWORD nr = 0;
  if (!ReadFile(h, g_stdin_buf + g_stdin_used, to_read, &nr, NULL) || nr == 0) {
    g_stdin_eof = 1;
  } else {
    g_stdin_used += (int64_t)nr;
  }
  return drain_buffered_line(out);
#else
  struct pollfd pfd;
  pfd.fd = STDIN_FILENO;
  pfd.events = POLLIN;
  pfd.revents = 0;
  int tmo = wait_ms < 0 ? 0 : (wait_ms > 5000 ? 5000 : (int)wait_ms);
  int pr = poll(&pfd, 1, tmo);
  if (pr < 0) {
    if (errno == EINTR) return -1;
    g_stdin_eof = 1;
    return -2;
  }
  if (pr == 0) return -1;
  if (pfd.revents & (POLLIN | POLLHUP | POLLERR | POLLNVAL)) {
    size_t space = sizeof(g_stdin_buf) - (size_t)g_stdin_used;
    if (space == 0) {
      g_stdin_used = 0;
      space = sizeof(g_stdin_buf);
    }
    ssize_t nr = read(STDIN_FILENO, g_stdin_buf + g_stdin_used, space);
    if (nr > 0) {
      g_stdin_used += (int64_t)nr;
    } else if (nr == 0 || (nr < 0 && errno != EAGAIN && errno != EWOULDBLOCK && errno != EINTR)) {
      g_stdin_eof = 1;
    }
  }
  return drain_buffered_line(out);
#endif
}

int64_t cxswarm_flush_stdout(void) {
  return fflush(stdout) == 0 ? 0 : -1;
}

/* Portable streaming SHA-256 fallback for non-Apple targets; Apple uses CommonCrypto CC_SHA256. */
#if !defined(__APPLE__)
typedef struct {
  uint32_t state[8];
  uint64_t bitcount;
  uint8_t buffer[64];
} swarm_sha256_ctx;

static const uint32_t k_sha256[64] = {
  0x428a2f98u,0x71374491u,0xb5c0fbcfu,0xe9b5dba5u,0x3956c25bu,0x59f111f1u,0x923f82a4u,0xab1c5ed5u,
  0xd807aa98u,0x12835b01u,0x243185beu,0x550c7dc3u,0x72be5d74u,0x80deb1feu,0x9bdc06a7u,0xc19bf174u,
  0xe49b69c1u,0xefbe4786u,0x0fc19dc6u,0x240ca1ccu,0x2de92c6fu,0x4a7484aau,0x5cb0a9dcu,0x76f988dau,
  0x983e5152u,0xa831c66du,0xb00327c8u,0xbf597fc7u,0xc6e00bf3u,0xd5a79147u,0x06ca6351u,0x14292967u,
  0x27b70a85u,0x2e1b2138u,0x4d2c6dfcu,0x53380d13u,0x650a7354u,0x766a0abbu,0x81c2c92eu,0x92722c85u,
  0xa2bfe8a1u,0xa81a664bu,0xc24b8b70u,0xc76c51a3u,0xd192e819u,0xd6990624u,0xf40e3585u,0x106aa070u,
  0x19a4c116u,0x1e376c08u,0x2748774cu,0x34b0bcb5u,0x391c0cb3u,0x4ed8aa4au,0x5b9cca4fu,0x682e6ff3u,
  0x748f82eeu,0x78a5636fu,0x84c87814u,0x8cc70208u,0x90befffau,0xa4506cebu,0xbef9a3f7u,0xc67178f2u
};

static uint32_t rotr32(uint32_t x, uint32_t n) { return (x >> n) | (x << (32u - n)); }

static void swarm_sha256_transform(uint32_t state[8], const uint8_t block[64]) {
  uint32_t w[64];
  for (int i = 0; i < 16; i++) {
    w[i] = ((uint32_t)block[i * 4] << 24) | ((uint32_t)block[i * 4 + 1] << 16) |
           ((uint32_t)block[i * 4 + 2] << 8) | (uint32_t)block[i * 4 + 3];
  }
  for (int i = 16; i < 64; i++) {
    uint32_t s0 = rotr32(w[i - 15], 7) ^ rotr32(w[i - 15], 18) ^ (w[i - 15] >> 3);
    uint32_t s1 = rotr32(w[i - 2], 17) ^ rotr32(w[i - 2], 19) ^ (w[i - 2] >> 10);
    w[i] = w[i - 16] + s0 + w[i - 7] + s1;
  }
  uint32_t a = state[0], b = state[1], c = state[2], d = state[3];
  uint32_t e = state[4], f = state[5], g = state[6], h = state[7];
  for (int i = 0; i < 64; i++) {
    uint32_t S1 = rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25);
    uint32_t ch = (e & f) ^ ((~e) & g);
    uint32_t temp1 = h + S1 + ch + k_sha256[i] + w[i];
    uint32_t S0 = rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22);
    uint32_t maj = (a & b) ^ (a & c) ^ (b & c);
    uint32_t temp2 = S0 + maj;
    h = g; g = f; f = e; e = d + temp1;
    d = c; c = b; b = a; a = temp1 + temp2;
  }
  state[0] += a; state[1] += b; state[2] += c; state[3] += d;
  state[4] += e; state[5] += f; state[6] += g; state[7] += h;
}

static void swarm_sha256_init(swarm_sha256_ctx *ctx) {
  ctx->state[0] = 0x6a09e667u; ctx->state[1] = 0xbb67ae85u;
  ctx->state[2] = 0x3c6ef372u; ctx->state[3] = 0xa54ff53au;
  ctx->state[4] = 0x510e527fu; ctx->state[5] = 0x9b05688cu;
  ctx->state[6] = 0x1f83d9abu; ctx->state[7] = 0x5be0cd19u;
  ctx->bitcount = 0;
}

static void swarm_sha256_update(swarm_sha256_ctx *ctx, const uint8_t *data, size_t len) {
  size_t idx = (size_t)((ctx->bitcount >> 3) & 63u);
  ctx->bitcount += (uint64_t)len << 3;
  size_t i = 0;
  if (idx > 0) {
    size_t take = 64u - idx;
    if (len < take) {
      memcpy(ctx->buffer + idx, data, len);
      return;
    }
    memcpy(ctx->buffer + idx, data, take);
    swarm_sha256_transform(ctx->state, ctx->buffer);
    i = take;
  }
  for (; i + 64u <= len; i += 64u) {
    swarm_sha256_transform(ctx->state, data + i);
  }
  if (i < len) {
    memcpy(ctx->buffer, data + i, len - i);
  }
}

static void swarm_sha256_final(swarm_sha256_ctx *ctx, uint8_t out32[32]) {
  size_t idx = (size_t)((ctx->bitcount >> 3) & 63u);
  ctx->buffer[idx++] = 0x80u;
  if (idx > 56u) {
    memset(ctx->buffer + idx, 0, 64u - idx);
    swarm_sha256_transform(ctx->state, ctx->buffer);
    idx = 0;
  }
  memset(ctx->buffer + idx, 0, 56u - idx);
  for (int i = 0; i < 8; i++) {
    ctx->buffer[56 + i] = (uint8_t)(ctx->bitcount >> (56 - i * 8));
  }
  swarm_sha256_transform(ctx->state, ctx->buffer);
  for (int i = 0; i < 8; i++) {
    out32[i * 4] = (uint8_t)(ctx->state[i] >> 24);
    out32[i * 4 + 1] = (uint8_t)(ctx->state[i] >> 16);
    out32[i * 4 + 2] = (uint8_t)(ctx->state[i] >> 8);
    out32[i * 4 + 3] = (uint8_t)ctx->state[i];
  }
}
#endif

int64_t cxswarm_lstat_regular_owned(coax_v_u8 path) {
  if (path.data == NULL || path.count <= 0 || path.count >= 4096) return -1;
  char cpath[4096];
  for (int64_t i = 0; i < path.count; i++) {
    if (path.data[i] == 0) return -1;
    cpath[i] = (char)path.data[i];
  }
  cpath[path.count] = '\0';
#if defined(_WIN32)
  DWORD attr = GetFileAttributesA(cpath);
  if (attr == INVALID_FILE_ATTRIBUTES) return 0;
  if ((attr & FILE_ATTRIBUTE_REPARSE_POINT) || (attr & FILE_ATTRIBUTE_DIRECTORY)) return -2;
  return 1;
#else
  struct stat st;
  if (lstat(cpath, &st) != 0) {
    if (errno == ENOENT) return 0;
    return -2;
  }
  if (!S_ISREG(st.st_mode) || st.st_uid != geteuid()) return -2;
  return 1;
#endif
}

int64_t cxswarm_sha256_path(coax_v_u8 path, coax_v_u8 out32) {
  if (path.data == NULL || path.count <= 0 || path.count >= 4096 || out32.data == NULL || out32.count < 32) {
    return -1;
  }
  char cpath[4096];
  for (int64_t i = 0; i < path.count; i++) {
    if (path.data[i] == 0) return -1;
    cpath[i] = (char)path.data[i];
  }
  cpath[path.count] = '\0';

#if defined(_WIN32)
  int fd = _open(cpath, _O_RDONLY | _O_BINARY);
#else
  int flags = O_RDONLY | O_CLOEXEC;
#ifdef O_NOFOLLOW
  flags |= O_NOFOLLOW;
#endif
  int fd = open(cpath, flags);
#endif
  if (fd < 0) return -1;

#if !defined(_WIN32)
  struct stat st;
  if (fstat(fd, &st) != 0 || !S_ISREG(st.st_mode)) {
    close(fd);
    return -1;
  }
#endif

  static uint8_t io_buf[1048576];
  int64_t total = 0;
#if defined(__APPLE__)
  CC_SHA256_CTX ctx;
  CC_SHA256_Init(&ctx);
  for (;;) {
    ssize_t nr = read(fd, io_buf, sizeof(io_buf));
    if (nr < 0) {
      if (errno == EINTR) continue;
      close(fd);
      return -1;
    }
    if (nr == 0) break;
    CC_SHA256_Update(&ctx, io_buf, (CC_LONG)nr);
    total += (int64_t)nr;
  }
  CC_SHA256_Final(out32.data, &ctx);
  close(fd);
  return total;
#else
  swarm_sha256_ctx ctx;
  swarm_sha256_init(&ctx);
  for (;;) {
#if defined(_WIN32)
    int nr = _read(fd, io_buf, (unsigned int)sizeof(io_buf));
#else
    ssize_t nr = read(fd, io_buf, sizeof(io_buf));
#endif
    if (nr < 0) {
#if !defined(_WIN32)
      if (errno == EINTR) continue;
      close(fd);
#else
      _close(fd);
#endif
      return -1;
    }
    if (nr == 0) break;
    swarm_sha256_update(&ctx, io_buf, (size_t)nr);
    total += (int64_t)nr;
  }
  swarm_sha256_final(&ctx, out32.data);
#if defined(_WIN32)
  _close(fd);
#else
  close(fd);
#endif
  return total;
#endif
}

int64_t cxswarm_realpath(coax_v_u8 path, coax_v_u8 out) {
  if (path.count <= 0 || path.count > 4095 || path.data == NULL || out.data == NULL || out.count <= 0) {
    return -1;
  }
  char pbuf[4096];
  memcpy(pbuf, path.data, (size_t)path.count);
  pbuf[path.count] = '\0';
#if defined(_WIN32)
  DWORD n = GetFullPathNameA(pbuf, (DWORD)out.count, (char *)out.data, NULL);
  if (n == 0 || (int64_t)n >= out.count) return -1;
  return (int64_t)n;
#else
  char resolved[PATH_MAX];
  if (!realpath(pbuf, resolved)) return -1;
  size_t len = strlen(resolved);
  if ((int64_t)len > out.count) return -1;
  memcpy(out.data, resolved, len);
  return (int64_t)len;
#endif
}

int64_t cxswarm_symlink(coax_v_u8 target, coax_v_u8 link_path) {
  if (target.count <= 0 || target.count > 4095 || link_path.count <= 0 || link_path.count > 4095) {
    return -1;
  }
  char tbuf[4096], lbuf[4096];
  memcpy(tbuf, target.data, (size_t)target.count);
  tbuf[target.count] = '\0';
  memcpy(lbuf, link_path.data, (size_t)link_path.count);
  lbuf[link_path.count] = '\0';
#if defined(_WIN32)
  (void)tbuf; (void)lbuf;
  return -1;
#else
  unlink(lbuf);
  return symlink(tbuf, lbuf) == 0 ? 0 : -1;
#endif
}

int64_t cxswarm_unix_now_s(void) {
  time_t now = time(NULL);
  return now > 0 ? (int64_t)now : 0;
}
