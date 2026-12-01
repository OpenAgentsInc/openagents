/* Native Psionic HTTP inference server for Inkling 2 Mini.
   Serves /health, /v1/models, /v1/chat/completions (OpenAI SSE & JSON with
   reasoning_content), and /v1/responses (Open Responses SSE & JSON) directly
   on Psionic's Coax-compiled kernels. It is written against the engine
   contract (inkling-engine.h) only, so the same source is the server on
   Metal (macOS) and on CUDA (Linux and Windows); the sockets, the clock and
   the stop signal below are the only code that differs by system. */

#ifndef _WIN32
#define _POSIX_C_SOURCE 200809L
#ifdef __APPLE__
#define _DARWIN_C_SOURCE
#endif
#endif

#include "inkling-engine.h"
#include "json-schema.h"

#include <ctype.h>
#include <errno.h>
#include <limits.h>
#include <math.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#ifdef __APPLE__
#include <mach-o/dyld.h>
#endif

static volatile sig_atomic_t g_stop = 0;

#ifdef _WIN32
#ifndef _WIN32_WINNT
#define _WIN32_WINNT 0x0600
#endif
#define WIN32_LEAN_AND_MEAN
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#ifdef _MSC_VER
#include <BaseTsd.h>
typedef SSIZE_T ssize_t;
#define strncasecmp _strnicmp
#else
#include <strings.h>
#endif
typedef CRITICAL_SECTION InkMutex;
static void ink_mutex_init(InkMutex *m) { InitializeCriticalSection(m); }
static void ink_mutex_destroy(InkMutex *m) { DeleteCriticalSection(m); }
static void ink_mutex_lock(InkMutex *m) { EnterCriticalSection(m); }
static void ink_mutex_unlock(InkMutex *m) { LeaveCriticalSection(m); }
typedef CONDITION_VARIABLE InkCond;
static void ink_cond_init(InkCond *c) { InitializeConditionVariable(c); }
static void ink_cond_destroy(InkCond *c) { (void)c; }
static void ink_cond_broadcast(InkCond *c) { WakeAllConditionVariable(c); }
static void ink_cond_timedwait_ms(InkCond *c, InkMutex *m, int ms) { SleepConditionVariableCS(c, m, (DWORD)ms); }
typedef volatile LONG InkAtomicInt;
static inline int ink_atomic_load(const InkAtomicInt *p) { return (int)InterlockedCompareExchange((volatile LONG *)p, 0, 0); }
static inline void ink_atomic_store(InkAtomicInt *p, int v) { InterlockedExchange(p, (LONG)v); }
#if defined(__GNUC__) || defined(__clang__)
#define INK_LIKELY(x)   __builtin_expect(!!(x), 1)
#define INK_UNLIKELY(x) __builtin_expect(!!(x), 0)
#else
#define INK_LIKELY(x)   (x)
#define INK_UNLIKELY(x) (x)
#endif
typedef void (*InkThreadFn)(void *);
typedef struct { InkThreadFn fn; void *arg; } InkWinThread;
static DWORD WINAPI ink_win_thread(LPVOID p) {
    InkWinThread *t = (InkWinThread *)p;
    InkThreadFn fn = t->fn; void *arg = t->arg;
    free(t);
    fn(arg);
    return 0;
}
static int ink_spawn_detached(InkThreadFn fn, void *arg) {
    InkWinThread *t = (InkWinThread *)malloc(sizeof *t);
    if (!t) return 1;
    t->fn = fn; t->arg = arg;
    HANDLE h = CreateThread(NULL, 2 * 1024 * 1024, ink_win_thread, t, 0, NULL);
    if (!h) { free(t); return 1; }
    CloseHandle(h);
    return 0;
}
/* A SOCKET is kept in an int: Windows hands out handles that fit in 32 bits.
   g_listen is taken with InterlockedExchange so the console handler and main
   close the listener exactly once between them. */
static volatile LONG g_listen = -1;
static void close_listen_once(void) {
    LONG fd = InterlockedExchange(&g_listen, -1);
    if (fd >= 0) closesocket((SOCKET)fd);
}
static int sock_start(void) { WSADATA w; return WSAStartup(MAKEWORD(2, 2), &w) == 0 ? 0 : 1; }
static void sock_close(int fd) { closesocket((SOCKET)fd); }
static int sock_interrupted(void) { return WSAGetLastError() == WSAEINTR; }
static ssize_t sock_send(int fd, const char *buf, size_t len) { return send((SOCKET)fd, buf, (int)(len > 1 << 30 ? 1 << 30 : len), 0); }
static ssize_t sock_recv(int fd, char *buf, size_t len) { return recv((SOCKET)fd, buf, (int)len, 0); }
static void sock_error(const char *what) { fprintf(stderr, "%s: Windows socket error %d\n", what, WSAGetLastError()); }
static int sock_poll_read(int fd, int timeout_ms) {
    fd_set rfds;
    FD_ZERO(&rfds);
    FD_SET((SOCKET)fd, &rfds);
    struct timeval tv;
    tv.tv_sec = timeout_ms / 1000;
    tv.tv_usec = (timeout_ms % 1000) * 1000;
    return select(0, &rfds, NULL, NULL, &tv);
}
static int sock_disconnected(int fd) {
    fd_set rfds, efds;
    FD_ZERO(&rfds);
    FD_ZERO(&efds);
    FD_SET((SOCKET)fd, &rfds);
    FD_SET((SOCKET)fd, &efds);
    struct timeval tv = {0, 0};
    int r = select(0, &rfds, NULL, &efds, &tv);
    if (r < 0) return 1;
    if (r == 0) return 0;
    if (FD_ISSET((SOCKET)fd, &efds)) return 1;
    if (FD_ISSET((SOCKET)fd, &rfds)) {
        char b = 0;
        int n = recv((SOCKET)fd, &b, 1, MSG_PEEK);
        if (n == 0) return 1;
        if (n < 0 && WSAGetLastError() != WSAEWOULDBLOCK) return 1;
    }
    return 0;
}
/* Ctrl+C, Ctrl+Break, a closed console, logoff and shutdown all stop the
   server: closing the listening socket ends the select/accept it is waiting in. */
static BOOL WINAPI on_console(DWORD event) {
    (void)event;
    g_stop = 1;
    close_listen_once();
    return TRUE;
}
static void stop_signals(int listen_fd) { InterlockedExchange(&g_listen, (LONG)listen_fd); SetConsoleCtrlHandler(on_console, TRUE); }
static void sock_close_listener(int fd) { (void)fd; close_listen_once(); } /* a no-op if the handler already closed it */
/* Winsock's SO_REUSEADDR lets a second process listen on a port that is in
   use; SO_EXCLUSIVEADDRUSE makes that bind fail, as it does on POSIX. */
static void sock_reuse_port(int fd) { BOOL on = TRUE; setsockopt((SOCKET)fd, SOL_SOCKET, SO_EXCLUSIVEADDRUSE, (const char *)&on, sizeof on); }
static void sock_nodelay(int fd) { BOOL on = TRUE; setsockopt((SOCKET)fd, IPPROTO_TCP, TCP_NODELAY, (const char *)&on, sizeof on); }
static double now_sec(void) {
    LARGE_INTEGER f, c;
    QueryPerformanceFrequency(&f);
    QueryPerformanceCounter(&c);
    return (double)c.QuadPart / (double)f.QuadPart;
}
static int64_t now_epoch_ms(void) {
    FILETIME ft;
    GetSystemTimeAsFileTime(&ft);
    uint64_t t = ((uint64_t)ft.dwHighDateTime << 32) | (uint64_t)ft.dwLowDateTime;
    return (int64_t)((t / 10000ULL) - 11644473600000ULL);
}
static void sock_set_nonblocking(int fd, int nb) {
    u_long mode = nb ? 1UL : 0UL;
    ioctlsocket((SOCKET)fd, FIONBIO, &mode);
}
static int sock_would_block(void) { return WSAGetLastError() == WSAEWOULDBLOCK; }
static int sock_poll_rw(int fd, int want_write, int timeout_ms, int *can_write, int *peer_gone) {
    if (can_write) *can_write = 0;
    if (peer_gone) *peer_gone = 0;
    fd_set rfds, wfds, efds;
    FD_ZERO(&rfds); FD_ZERO(&wfds); FD_ZERO(&efds);
    FD_SET((SOCKET)fd, &rfds);
    FD_SET((SOCKET)fd, &efds);
    if (want_write) FD_SET((SOCKET)fd, &wfds);
    struct timeval tv;
    tv.tv_sec = timeout_ms / 1000;
    tv.tv_usec = (timeout_ms % 1000) * 1000;
    int r = select(0, &rfds, want_write ? &wfds : NULL, &efds, &tv);
    if (r < 0) { if (peer_gone) *peer_gone = 1; return -1; }
    if (r == 0) return 0;
    if (FD_ISSET((SOCKET)fd, &efds)) { if (peer_gone) *peer_gone = 1; return 1; }
    if (FD_ISSET((SOCKET)fd, &rfds)) {
        char b = 0;
        int n = recv((SOCKET)fd, &b, 1, MSG_PEEK);
        if (n == 0 || (n < 0 && WSAGetLastError() != WSAEWOULDBLOCK)) {
            if (peer_gone) *peer_gone = 1;
            return 1;
        }
    }
    if (want_write && FD_ISSET((SOCKET)fd, &wfds)) { if (can_write) *can_write = 1; }
    return 1;
}
static int sock_peer_is_loopback(int fd) {
    struct sockaddr_storage ss;
    int slen = (int)sizeof ss;
    if (getpeername((SOCKET)fd, (struct sockaddr *)&ss, &slen) != 0) return 0;
    if (ss.ss_family == AF_INET) {
        uint32_t ip = ntohl(((const struct sockaddr_in *)&ss)->sin_addr.s_addr);
        return (ip >> 24) == 127u;
    }
    if (ss.ss_family == AF_INET6) {
        return IN6_IS_ADDR_LOOPBACK(&((const struct sockaddr_in6 *)&ss)->sin6_addr) ? 1 : 0;
    }
    return 0;
}
#else
#include <arpa/inet.h>
#include <fcntl.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <poll.h>
#include <pthread.h>
#include <stdatomic.h>
#include <strings.h>
#include <sys/socket.h>
#include <unistd.h>
typedef pthread_mutex_t InkMutex;
static void ink_mutex_init(InkMutex *m) { pthread_mutex_init(m, NULL); }
static void ink_mutex_destroy(InkMutex *m) { pthread_mutex_destroy(m); }
static void ink_mutex_lock(InkMutex *m) { pthread_mutex_lock(m); }
static void ink_mutex_unlock(InkMutex *m) { pthread_mutex_unlock(m); }
typedef pthread_cond_t InkCond;
static void ink_cond_init(InkCond *c) { pthread_cond_init(c, NULL); }
static void ink_cond_destroy(InkCond *c) { pthread_cond_destroy(c); }
static void ink_cond_broadcast(InkCond *c) { pthread_cond_broadcast(c); }
static void ink_cond_timedwait_ms(InkCond *c, InkMutex *m, int ms) {
    struct timespec ts;
    clock_gettime(CLOCK_REALTIME, &ts);
    ts.tv_sec += ms / 1000;
    ts.tv_nsec += (long)(ms % 1000) * 1000000L;
    if (ts.tv_nsec >= 1000000000L) { ts.tv_sec++; ts.tv_nsec -= 1000000000L; }
    (void)pthread_cond_timedwait(c, m, &ts);
}
typedef _Atomic int InkAtomicInt;
static inline int ink_atomic_load(const InkAtomicInt *p) { return atomic_load_explicit(p, memory_order_relaxed); }
static inline void ink_atomic_store(InkAtomicInt *p, int v) { atomic_store_explicit(p, v, memory_order_release); }
#define INK_LIKELY(x)   __builtin_expect(!!(x), 1)
#define INK_UNLIKELY(x) __builtin_expect(!!(x), 0)
typedef void (*InkThreadFn)(void *);
typedef struct { InkThreadFn fn; void *arg; } InkPosixThread;
static void *ink_posix_thread(void *p) {
    InkPosixThread *t = (InkPosixThread *)p;
    InkThreadFn fn = t->fn; void *arg = t->arg;
    free(t);
    fn(arg);
    return NULL;
}
static int ink_spawn_detached(InkThreadFn fn, void *arg) {
    InkPosixThread *t = (InkPosixThread *)malloc(sizeof *t);
    if (!t) return 1;
    t->fn = fn; t->arg = arg;
    pthread_t tid;
    pthread_attr_t attr;
    pthread_attr_init(&attr);
    pthread_attr_setdetachstate(&attr, PTHREAD_CREATE_DETACHED);
    pthread_attr_setstacksize(&attr, 2 * 1024 * 1024);
    int rc = pthread_create(&tid, &attr, ink_posix_thread, t);
    pthread_attr_destroy(&attr);
    if (rc != 0) { free(t); return 1; }
    return 0;
}
static void on_sig(int sig) { (void)sig; g_stop = 1; }
static int sock_start(void) { signal(SIGPIPE, SIG_IGN); return 0; }
static void sock_close(int fd) { close(fd); }
static int sock_interrupted(void) { return errno == EINTR; }
static ssize_t sock_send(int fd, const char *buf, size_t len) { return send(fd, buf, len, 0); }
static ssize_t sock_recv(int fd, char *buf, size_t len) { return recv(fd, buf, len, 0); }
static void sock_error(const char *what) { perror(what); }
static int sock_poll_read(int fd, int timeout_ms) {
    struct pollfd pfd;
    pfd.fd = fd;
    pfd.events = POLLIN;
    pfd.revents = 0;
    int pr = poll(&pfd, 1, timeout_ms);
    if (pr > 0 && !(pfd.revents & POLLIN)) return 0;
    return pr;
}
static int sock_disconnected(int fd) {
    struct pollfd pfd;
    pfd.fd = fd;
    pfd.events = POLLIN;
    pfd.revents = 0;
    int pr = poll(&pfd, 1, 0);
    if (pr < 0) return errno != EINTR;
    if (pr == 0) return 0;
    if (pfd.revents & (POLLHUP | POLLERR | POLLNVAL)) return 1;
    if (pfd.revents & POLLIN) {
        char b = 0;
#ifdef MSG_DONTWAIT
        ssize_t n = recv(fd, &b, 1, MSG_PEEK | MSG_DONTWAIT);
#else
        ssize_t n = recv(fd, &b, 1, MSG_PEEK);
#endif
        if (n == 0) return 1;
        if (n < 0 && errno != EAGAIN && errno != EWOULDBLOCK && errno != EINTR) return 1;
    }
    return 0;
}
static void stop_signals(int listen_fd) {
    (void)listen_fd;
    struct sigaction sa;
    memset(&sa, 0, sizeof sa);
    sa.sa_handler = on_sig;
    sigemptyset(&sa.sa_mask);
    sa.sa_flags = 0; /* No SA_RESTART: poll()/accept() wake immediately on SIGTERM/SIGINT */
    sigaction(SIGINT, &sa, NULL);
    sigaction(SIGTERM, &sa, NULL);
}
static void sock_close_listener(int fd) { close(fd); }
static void sock_reuse_port(int fd) { int one = 1; setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &one, sizeof one); }
static void sock_nodelay(int fd) { int one = 1; setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &one, sizeof one); }
static double now_sec(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (double)ts.tv_sec + (double)ts.tv_nsec * 1e-9;
}
static int64_t now_epoch_ms(void) {
    struct timespec ts;
    clock_gettime(CLOCK_REALTIME, &ts);
    return (int64_t)ts.tv_sec * 1000LL + (int64_t)(ts.tv_nsec / 1000000L);
}
static void sock_set_nonblocking(int fd, int nb) {
    int flags = fcntl(fd, F_GETFL, 0);
    if (flags < 0) return;
    if (nb) fcntl(fd, F_SETFL, flags | O_NONBLOCK);
    else fcntl(fd, F_SETFL, flags & ~O_NONBLOCK);
}
static int sock_would_block(void) { return errno == EAGAIN || errno == EWOULDBLOCK; }
static int sock_poll_rw(int fd, int want_write, int timeout_ms, int *can_write, int *peer_gone) {
    if (can_write) *can_write = 0;
    if (peer_gone) *peer_gone = 0;
    struct pollfd pfd;
    pfd.fd = fd;
    pfd.events = POLLIN | (want_write ? POLLOUT : 0);
    pfd.revents = 0;
    int pr = poll(&pfd, 1, timeout_ms);
    if (pr < 0) {
        if (errno == EINTR) return 0;
        if (peer_gone) *peer_gone = 1;
        return -1;
    }
    if (pr == 0) return 0;
    if (pfd.revents & (POLLHUP | POLLERR | POLLNVAL)) {
        if (peer_gone) *peer_gone = 1;
        return 1;
    }
    if (pfd.revents & POLLIN) {
        char b = 0;
#ifdef MSG_DONTWAIT
        ssize_t n = recv(fd, &b, 1, MSG_PEEK | MSG_DONTWAIT);
#else
        ssize_t n = recv(fd, &b, 1, MSG_PEEK);
#endif
        if (n == 0 || (n < 0 && errno != EAGAIN && errno != EWOULDBLOCK && errno != EINTR)) {
            if (peer_gone) *peer_gone = 1;
            return 1;
        }
    }
    if (want_write && (pfd.revents & POLLOUT)) {
        if (can_write) *can_write = 1;
    }
    return 1;
}
static int sock_peer_is_loopback(int fd) {
    struct sockaddr_storage ss;
    socklen_t slen = sizeof ss;
    if (getpeername(fd, (struct sockaddr *)&ss, &slen) != 0) return 0;
    if (ss.ss_family == AF_INET) {
        uint32_t ip = ntohl(((const struct sockaddr_in *)&ss)->sin_addr.s_addr);
        return (ip >> 24) == 127u;
    }
    if (ss.ss_family == AF_INET6) {
        return IN6_IS_ADDR_LOOPBACK(&((const struct sockaddr_in6 *)&ss)->sin6_addr) ? 1 : 0;
    }
    return 0;
}
#endif

/* ---------------- Dynamic byte buffer ---------------- */

typedef struct {
    char  *data;
    size_t len;
    size_t cap;
} Buf;

static void buf_free(Buf *b) { free(b->data); b->data = NULL; b->len = b->cap = 0; }

static int buf_reserve(Buf *b, size_t extra) {
    if (b->len + extra + 1 <= b->cap) return 0;
    size_t nc = b->cap ? b->cap * 2 : 1024;
    while (nc < b->len + extra + 1) nc *= 2;
    char *p = (char *)realloc(b->data, nc);
    if (!p) return 1;
    b->data = p;
    b->cap = nc;
    return 0;
}

static int buf_append(Buf *b, const char *s, size_t n) {
    if (buf_reserve(b, n)) return 1;
    if (n > 0) memcpy(b->data + b->len, s, n);
    b->len += n;
    b->data[b->len] = '\0';
    return 0;
}

static int buf_adds(Buf *b, const char *s) { return buf_append(b, s, strlen(s)); }

static int buf_addc(Buf *b, char c) { return buf_append(b, &c, 1); }

static int buf_add_json_escaped(Buf *b, const char *s, size_t n) {
    for (size_t i = 0; i < n; i++) {
        unsigned char c = (unsigned char)s[i];
        if (c == '"') { if (buf_adds(b, "\\\"")) return 1; }
        else if (c == '\\') { if (buf_adds(b, "\\\\")) return 1; }
        else if (c == '\n') { if (buf_adds(b, "\\n")) return 1; }
        else if (c == '\r') { if (buf_adds(b, "\\r")) return 1; }
        else if (c == '\t') { if (buf_adds(b, "\\t")) return 1; }
        else if (c < 0x20) {
            char esc[8];
            snprintf(esc, sizeof esc, "\\u%04x", (unsigned)c);
            if (buf_adds(b, esc)) return 1;
        } else {
            if (buf_addc(b, (char)c)) return 1;
        }
    }
    return 0;
}

static int buf_add_json_escaped_utf8_safe(Buf *b, const char *s, size_t n) {
    size_t i = 0;
    while (i < n) {
        unsigned char c = (unsigned char)s[i];
        if (c < 0x80) {
            if (c == '"') { if (buf_adds(b, "\\\"")) return 1; }
            else if (c == '\\') { if (buf_adds(b, "\\\\")) return 1; }
            else if (c == '\n') { if (buf_adds(b, "\\n")) return 1; }
            else if (c == '\r') { if (buf_adds(b, "\\r")) return 1; }
            else if (c == '\t') { if (buf_adds(b, "\\t")) return 1; }
            else if (c < 0x20 || c == 0x7f) {
                char esc[8];
                snprintf(esc, sizeof esc, "\\u%04x", (unsigned)c);
                if (buf_adds(b, esc)) return 1;
            } else {
                if (buf_addc(b, (char)c)) return 1;
            }
            i++;
        } else {
            size_t seq = 0;
            if ((c & 0xE0) == 0xC0 && c >= 0xC2 && i + 1 < n && ((unsigned char)s[i + 1] & 0xC0) == 0x80) {
                seq = 2;
            } else if ((c & 0xF0) == 0xE0 && i + 2 < n &&
                       ((unsigned char)s[i + 1] & 0xC0) == 0x80 && ((unsigned char)s[i + 2] & 0xC0) == 0x80) {
                unsigned char c1 = (unsigned char)s[i + 1];
                if (!((c == 0xE0 && c1 < 0xA0) || (c == 0xED && c1 >= 0xA0))) seq = 3;
            } else if ((c & 0xF8) == 0xF0 && c <= 0xF4 && i + 3 < n &&
                       ((unsigned char)s[i + 1] & 0xC0) == 0x80 && ((unsigned char)s[i + 2] & 0xC0) == 0x80 &&
                       ((unsigned char)s[i + 3] & 0xC0) == 0x80) {
                unsigned char c1 = (unsigned char)s[i + 1];
                if (!((c == 0xF0 && c1 < 0x90) || (c == 0xF4 && c1 >= 0x90))) seq = 4;
            }
            if (seq > 0) {
                if (buf_append(b, s + i, seq)) return 1;
                i += seq;
            } else {
                if (buf_adds(b, "\\ufffd")) return 1;
                i++;
            }
        }
    }
    return 0;
}

/* ---------------- Socket I/O helpers ---------------- */

static int send_all(int fd, const char *buf, size_t len) {
    size_t sent = 0;
    while (sent < len) {
        ssize_t w = sock_send(fd, buf + sent, len - sent);
        if (w < 0) {
            if (sock_interrupted()) continue;
            return 1;
        }
        if (w == 0) return 1;
        sent += (size_t)w;
    }
    return 0;
}

/* Strict loopback Host & Origin validation (DNS rebinding + browser CSRF defense). */
static int http_port_valid(const char *p) {
    if (!*p) return 0;
    for (const char *q = p; *q; q++) {
        if (*q < '0' || *q > '9') return 0;
    }
    return 1;
}

static int http_loopback_host(const char *h) {
    if (!h || !h[0]) return 1;
    if (h[0] == '[') {
        if (strncmp(h, "[::1]", 5) != 0) return 0;
        return h[5] == '\0' || (h[5] == ':' && http_port_valid(h + 6));
    }
    const char *colon = strchr(h, ':');
    size_t hlen = colon ? (size_t)(colon - h) : strlen(h);
    if (colon && !http_port_valid(colon + 1)) return 0;
    if (hlen == 9 && strncasecmp(h, "localhost", 9) == 0) return 1;
    if (hlen == 9 && strncmp(h, "127.0.0.1", 9) == 0) return 1;
    return 0;
}

static int http_origin_ok(const char *origin) {
    if (!origin || !origin[0]) return 1;
    for (const char *q = origin; *q; q++) {
        if ((unsigned char)*q < 0x20 || *q == 0x7f) return 0;
    }
    const char *rest = NULL;
    if (strncasecmp(origin, "http://", 7) == 0) rest = origin + 7;
    else if (strncasecmp(origin, "https://", 8) == 0) rest = origin + 8;
    else if (strncasecmp(origin, "openagents://", 13) == 0) return 1;
    else if (strncasecmp(origin, "app://", 6) == 0) return 1;
    else if (strncasecmp(origin, "tauri://", 8) == 0) return 1;
    else return 0;
    if (!rest[0]) return 0;
    char host[128];
    size_t n = 0;
    while (rest[n] && rest[n] != '/' && n + 1 < sizeof host) {
        host[n] = rest[n];
        n++;
    }
    if (rest[n] && rest[n] != '/') return 0;
    host[n] = '\0';
    return http_loopback_host(host);
}

static int http_host_matches_ip(const char *h, const char *ip) {
    if (!h || !h[0] || !ip || !ip[0]) return 0;
    const char *colon = strchr(h, ':');
    size_t hlen = colon ? (size_t)(colon - h) : strlen(h);
    if (colon && !http_port_valid(colon + 1)) return 0;
    return hlen == strlen(ip) && strncasecmp(h, ip, hlen) == 0;
}

static int http_docker_host(const char *h, const char *bind_host) {
    if (!h || !h[0]) return 0;
    const char *colon = strchr(h, ':');
    size_t hlen = colon ? (size_t)(colon - h) : strlen(h);
    if (colon && !http_port_valid(colon + 1)) return 0;
    if (hlen == 20 && strncasecmp(h, "host.docker.internal", 20) == 0) return 1;
    if (hlen == 23 && strncasecmp(h, "gateway.docker.internal", 23) == 0) return 1;
    if (bind_host && bind_host[0] && strcmp(bind_host, "0.0.0.0") != 0 &&
        http_host_matches_ip(h, bind_host)) return 1;
    return 0;
}

static int send_http_text_ex(int fd, int status, const char *reason, const char *content_type, const char *origin, const char *body, size_t body_len, int keep_alive) {
    char hdr[1024];
    int n;
    const char *conn_hdr = keep_alive ? "Connection: keep-alive\r\nKeep-Alive: timeout=15, max=64\r\n" : "Connection: close\r\n";
    if (origin && origin[0]) {
        n = snprintf(hdr, sizeof hdr,
                     "HTTP/1.1 %d %s\r\n"
                     "Content-Type: %s\r\n"
                     "Content-Length: %zu\r\n"
                     "%s"
                     "Access-Control-Allow-Origin: %s\r\n"
                     "Vary: Origin\r\n"
                     "\r\n",
                     status, reason, content_type, body_len, conn_hdr, origin);
    } else {
        n = snprintf(hdr, sizeof hdr,
                     "HTTP/1.1 %d %s\r\n"
                     "Content-Type: %s\r\n"
                     "Content-Length: %zu\r\n"
                     "%s"
                     "\r\n",
                     status, reason, content_type, body_len, conn_hdr);
    }
    if (n <= 0 || (size_t)n >= sizeof hdr) return 1;
    if (send_all(fd, hdr, (size_t)n)) return 1;
    return body_len ? send_all(fd, body, body_len) : 0;
}

static int send_http_json_ex(int fd, int status, const char *reason, const char *origin, const char *body, size_t body_len, int keep_alive) {
    return send_http_text_ex(fd, status, reason, "application/json", origin, body, body_len, keep_alive);
}

static int send_http_json(int fd, int status, const char *reason, const char *origin, const char *body, size_t body_len) {
    return send_http_json_ex(fd, status, reason, origin, body, body_len, 0);
}

static int send_sse_raw(int fd, int chunked, const char *buf, size_t len) {
    if (len == 0) return 0;
    if (!chunked) return send_all(fd, buf, len);
    if (len <= 4000) {
        char frame[4096];
        int h = snprintf(frame, sizeof frame, "%zx\r\n", len);
        if (h > 0 && (size_t)h + len + 2 <= sizeof frame) {
            memcpy(frame + h, buf, len);
            frame[h + len] = '\r';
            frame[h + len + 1] = '\n';
            return send_all(fd, frame, (size_t)h + len + 2);
        }
    }
    char hdr[32];
    int h = snprintf(hdr, sizeof hdr, "%zx\r\n", len);
    if (h <= 0 || send_all(fd, hdr, (size_t)h) != 0) return 1;
    if (send_all(fd, buf, len) != 0) return 1;
    return send_all(fd, "\r\n", 2);
}

static int send_sse_headers_ex(int fd, const char *origin, int chunked) {
    char hdr[1024];
    int n;
    const char *mode_hdr = chunked
        ? "Transfer-Encoding: chunked\r\nConnection: keep-alive\r\nKeep-Alive: timeout=15, max=64\r\n"
        : "Connection: close\r\n";
    if (origin && origin[0]) {
        n = snprintf(hdr, sizeof hdr,
                     "HTTP/1.1 200 OK\r\n"
                     "Content-Type: text/event-stream\r\n"
                     "Cache-Control: no-cache\r\n"
                     "%s"
                     "Access-Control-Allow-Origin: %s\r\n"
                     "Vary: Origin\r\n"
                     "\r\n",
                     mode_hdr, origin);
    } else {
        n = snprintf(hdr, sizeof hdr,
                     "HTTP/1.1 200 OK\r\n"
                     "Content-Type: text/event-stream\r\n"
                     "Cache-Control: no-cache\r\n"
                     "%s"
                     "\r\n",
                     mode_hdr);
    }
    if (n <= 0 || (size_t)n >= sizeof hdr) return 1;
    return send_all(fd, hdr, (size_t)n);
}

static int send_sse_event_ex(int fd, int chunked, const char *event_name, const char *data, size_t data_len) {
    size_t elen = (event_name && event_name[0]) ? strlen(event_name) : 0;
    size_t need = (elen ? 7 + elen + 1 : 0) + 6 + data_len + 2;
    if (need <= 4000) {
        char stack[4096];
        size_t pos = 0;
        if (elen) {
            memcpy(stack + pos, "event: ", 7); pos += 7;
            memcpy(stack + pos, event_name, elen); pos += elen;
            stack[pos++] = '\n';
        }
        memcpy(stack + pos, "data: ", 6); pos += 6;
        if (data_len) { memcpy(stack + pos, data, data_len); pos += data_len; }
        stack[pos++] = '\n';
        stack[pos++] = '\n';
        return send_sse_raw(fd, chunked, stack, pos);
    }
    Buf out = {0};
    if (elen) {
        buf_adds(&out, "event: ");
        buf_append(&out, event_name, elen);
        buf_adds(&out, "\n");
    }
    buf_adds(&out, "data: ");
    buf_append(&out, data, data_len);
    buf_adds(&out, "\n\n");
    int rc = send_sse_raw(fd, chunked, out.data, out.len);
    buf_free(&out);
    return rc;
}

/* ---------------- Minimal JSON parser ---------------- */

typedef struct {
    const char *s;
    size_t      len;
    size_t      pos;
} JScan;

static void j_ws(JScan *j) {
    while (j->pos < j->len && (j->s[j->pos] == ' ' || j->s[j->pos] == '\t' ||
                               j->s[j->pos] == '\r' || j->s[j->pos] == '\n')) {
        j->pos++;
    }
}

static int hex_val(char c) {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    if (c >= 'A' && c <= 'F') return c - 'A' + 10;
    return -1;
}

static void buf_add_utf8(Buf *b, uint32_t cp) {
    if (cp < 0x80) {
        buf_addc(b, (char)cp);
    } else if (cp < 0x800) {
        buf_addc(b, (char)(0xC0 | (cp >> 6)));
        buf_addc(b, (char)(0x80 | (cp & 0x3F)));
    } else if (cp < 0x10000) {
        buf_addc(b, (char)(0xE0 | (cp >> 12)));
        buf_addc(b, (char)(0x80 | ((cp >> 6) & 0x3F)));
        buf_addc(b, (char)(0x80 | (cp & 0x3F)));
    } else {
        buf_addc(b, (char)(0xF0 | (cp >> 18)));
        buf_addc(b, (char)(0x80 | ((cp >> 12) & 0x3F)));
        buf_addc(b, (char)(0x80 | ((cp >> 6) & 0x3F)));
        buf_addc(b, (char)(0x80 | (cp & 0x3F)));
    }
}

static int j_string(JScan *j, Buf *out) {
    j_ws(j);
    if (j->pos >= j->len || j->s[j->pos] != '"') return 1;
    j->pos++;
    while (j->pos < j->len) {
        char c = j->s[j->pos++];
        if (c == '"') return 0;
        if (c == '\\') {
            if (j->pos >= j->len) return 1;
            char e = j->s[j->pos++];
            if (e == '"' || e == '\\' || e == '/') { if (out) buf_addc(out, e); }
            else if (e == 'b') { if (out) buf_addc(out, '\b'); }
            else if (e == 'f') { if (out) buf_addc(out, '\f'); }
            else if (e == 'n') { if (out) buf_addc(out, '\n'); }
            else if (e == 'r') { if (out) buf_addc(out, '\r'); }
            else if (e == 't') { if (out) buf_addc(out, '\t'); }
            else if (e == 'u' && j->pos + 4 <= j->len) {
                int h0 = hex_val(j->s[j->pos]), h1 = hex_val(j->s[j->pos + 1]);
                int h2 = hex_val(j->s[j->pos + 2]), h3 = hex_val(j->s[j->pos + 3]);
                if (h0 < 0 || h1 < 0 || h2 < 0 || h3 < 0) return 1;
                uint32_t cp = (uint32_t)((h0 << 12) | (h1 << 8) | (h2 << 4) | h3);
                j->pos += 4;
                if (cp >= 0xD800 && cp <= 0xDBFF && j->pos + 6 <= j->len &&
                    j->s[j->pos] == '\\' && j->s[j->pos + 1] == 'u') {
                    int l0 = hex_val(j->s[j->pos + 2]), l1 = hex_val(j->s[j->pos + 3]);
                    int l2 = hex_val(j->s[j->pos + 4]), l3 = hex_val(j->s[j->pos + 5]);
                    if (l0 >= 0 && l1 >= 0 && l2 >= 0 && l3 >= 0) {
                        uint32_t lo = (uint32_t)((l0 << 12) | (l1 << 8) | (l2 << 4) | l3);
                        if (lo >= 0xDC00 && lo <= 0xDFFF) {
                            cp = 0x10000 + (((cp - 0xD800) << 10) | (lo - 0xDC00));
                            j->pos += 6;
                        }
                    }
                }
                if (out) buf_add_utf8(out, cp);
            } else {
                if (out) buf_addc(out, e);
            }
        } else {
            if (out) buf_addc(out, c);
        }
    }
    return 1;
}

static int j_skip(JScan *j) {
    j_ws(j);
    if (j->pos >= j->len) return 1;
    char c = j->s[j->pos];
    if (c == '"') return j_string(j, NULL);
    if (c == '{') {
        j->pos++;
        j_ws(j);
        if (j->pos < j->len && j->s[j->pos] == '}') { j->pos++; return 0; }
        while (j->pos < j->len) {
            if (j_string(j, NULL)) return 1;
            j_ws(j);
            if (j->pos >= j->len || j->s[j->pos] != ':') return 1;
            j->pos++;
            if (j_skip(j)) return 1;
            j_ws(j);
            if (j->pos < j->len && j->s[j->pos] == ',') { j->pos++; continue; }
            if (j->pos < j->len && j->s[j->pos] == '}') { j->pos++; return 0; }
            return 1;
        }
        return 1;
    }
    if (c == '[') {
        j->pos++;
        j_ws(j);
        if (j->pos < j->len && j->s[j->pos] == ']') { j->pos++; return 0; }
        while (j->pos < j->len) {
            if (j_skip(j)) return 1;
            j_ws(j);
            if (j->pos < j->len && j->s[j->pos] == ',') { j->pos++; continue; }
            if (j->pos < j->len && j->s[j->pos] == ']') { j->pos++; return 0; }
            return 1;
        }
        return 1;
    }
    while (j->pos < j->len) {
        char d = j->s[j->pos];
        if (d == ',' || d == '}' || d == ']' || d == ' ' || d == '\t' || d == '\r' || d == '\n') break;
        j->pos++;
    }
    return 0;
}

static int j_bool(JScan *j, int *out) {
    j_ws(j);
    if (j->pos + 4 <= j->len && memcmp(j->s + j->pos, "true", 4) == 0) {
        j->pos += 4; *out = 1; return 0;
    }
    if (j->pos + 5 <= j->len && memcmp(j->s + j->pos, "false", 5) == 0) {
        j->pos += 5; *out = 0; return 0;
    }
    return j_skip(j);
}

static int j_number(JScan *j, double *out) {
    j_ws(j);
    if (j->pos >= j->len) return 1;
    const char *start = j->s + j->pos;
    char *end = NULL;
    double v = strtod(start, &end);
    if (end == start) return j_skip(j);
    j->pos = (size_t)(end - j->s);
    *out = v;
    return 0;
}

/* ---------------- Request parsing & Inkling chat template ---------------- */

static int j_raw_value(JScan *j, Buf *out) {
    j_ws(j);
    size_t start = j->pos;
    if (j_skip(j)) return 1;
    if (out && j->pos > start) buf_append(out, j->s + start, j->pos - start);
    return 0;
}

typedef struct {
    Buf id;
    Buf name;
    Buf args_json; /* JSON object string, e.g. {"path":"calc.py"} */
} ToolCall;

typedef struct {
    Buf       role;
    Buf       name;
    Buf       tool_call_id;
    Buf       content;
    Buf       reasoning;
    int       is_error;
    ToolCall *tcs;
    int       n_tcs;
    int       cap_tcs;
} ChatMsg;

typedef struct {
    ChatMsg *msgs;
    int      n_msgs;
    int      cap_msgs;
    Buf      tools_json;
    Buf      model;
    Buf      effort;
    int      json_mode; /* 0=off, 1=json_object, 2=json_schema */
    Buf      json_schema_name;
    Buf      json_schema_raw;
    int      stream;
    int      max_tokens;
    int      max_thinking_tokens; /* 0 = unlimited; sampler-level thinking cap (preserves KV cache!) */
    float    temperature;
    float    top_p;
    int      top_k;
    float    presence_penalty;
    float    frequency_penalty;
    int      has_seed;
    uint64_t seed;
    int      cache_prompt;
    int      resp_fmt;          /* 0=none, 1=json_object, 2=json_schema */
    Buf      resp_schema_json;  /* raw JSON schema object when resp_fmt==2 */
    Buf      prediction;        /* optional OpenAI Predicted Outputs content string */
    int      tool_choice_mode;  /* 0=auto, 1=none, 2=required, 3=function */
    Buf      tool_choice_name;  /* function name when tool_choice_mode==3 */
    Buf      stops[4];          /* up to 4 OpenAI stop sequences */
    int      n_stops;
    size_t   max_stop_len;
    int      has_unsupported_media; /* 1 when image_url/input_audio/video content part seen */
    int      has_explicit_effort;   /* 1 when reasoning_effort or reasoning.effort was sent */
    int      has_enable_thinking;   /* 1 when chat_template_kwargs.enable_thinking was sent */
    int      enable_thinking;       /* 0 or 1 */
    int      return_token_ids;      /* 1 when return_token_ids=true requested */
    int      continue_final_message;/* 1 when continue_final_message=true requested */
    int      add_generation_prompt; /* default 1 */
    int      add_special_tokens;    /* default 1 (used by /tokenize) */
    Buf      raw_prompt;            /* optional "prompt" string (used by /tokenize) */
    int      has_raw_prompt;
} Req;

static void tc_free(ToolCall *tc) {
    buf_free(&tc->id);
    buf_free(&tc->name);
    buf_free(&tc->args_json);
}

static ToolCall *msg_add_tc(ChatMsg *m) {
    if (m->n_tcs >= m->cap_tcs) {
        int nc = m->cap_tcs ? m->cap_tcs * 2 : 4;
        ToolCall *p = (ToolCall *)realloc(m->tcs, (size_t)nc * sizeof *p);
        if (!p) return NULL;
        m->tcs = p;
        m->cap_tcs = nc;
    }
    ToolCall *tc = &m->tcs[m->n_tcs++];
    memset(tc, 0, sizeof *tc);
    return tc;
}

static void req_free(Req *r) {
    for (int i = 0; i < r->n_msgs; i++) {
        buf_free(&r->msgs[i].role);
        buf_free(&r->msgs[i].name);
        buf_free(&r->msgs[i].tool_call_id);
        buf_free(&r->msgs[i].content);
        buf_free(&r->msgs[i].reasoning);
        for (int t = 0; t < r->msgs[i].n_tcs; t++) tc_free(&r->msgs[i].tcs[t]);
        free(r->msgs[i].tcs);
    }
    free(r->msgs);
    buf_free(&r->tools_json);
    buf_free(&r->model);
    buf_free(&r->effort);
    buf_free(&r->json_schema_name);
    buf_free(&r->json_schema_raw);
    buf_free(&r->resp_schema_json);
    buf_free(&r->prediction);
    buf_free(&r->tool_choice_name);
    for (int i = 0; i < 4; i++) buf_free(&r->stops[i]);
    buf_free(&r->raw_prompt);
}

static ChatMsg *req_add_msg(Req *r) {
    if (r->n_msgs >= r->cap_msgs) {
        int nc = r->cap_msgs ? r->cap_msgs * 2 : 8;
        ChatMsg *p = (ChatMsg *)realloc(r->msgs, (size_t)nc * sizeof *p);
        if (!p) return NULL;
        r->msgs = p;
        r->cap_msgs = nc;
    }
    ChatMsg *m = &r->msgs[r->n_msgs++];
    memset(m, 0, sizeof *m);
    return m;
}

static int parse_content_value(JScan *j, Buf *out, int *unsupported_media) {
    j_ws(j);
    if (j->pos >= j->len) return 1;
    if (j->s[j->pos] == '"') return j_string(j, out);
    if (j->s[j->pos] == '[') {
        j->pos++;
        j_ws(j);
        if (j->pos < j->len && j->s[j->pos] == ']') { j->pos++; return 0; }
        while (j->pos < j->len) {
            j_ws(j);
            if (j->s[j->pos] == '"') {
                if (j_string(j, out)) return 1;
            } else if (j->s[j->pos] == '{') {
                j->pos++;
                j_ws(j);
                while (j->pos < j->len && j->s[j->pos] != '}') {
                    Buf k = {0};
                    if (j_string(j, &k)) { buf_free(&k); return 1; }
                    j_ws(j);
                    if (j->pos >= j->len || j->s[j->pos] != ':') { buf_free(&k); return 1; }
                    j->pos++;
                    const char *ks = k.data ? k.data : "";
                    if (!strcmp(ks, "text") || !strcmp(ks, "input_text")) {
                        j_ws(j);
                        if (j->pos < j->len && j->s[j->pos] == '"') {
                            if (j_string(j, out)) { buf_free(&k); return 1; }
                        } else if (j_skip(j)) { buf_free(&k); return 1; }
                    } else if (!strcmp(ks, "type")) {
                        Buf tv = {0};
                        j_ws(j);
                        if (j->pos < j->len && j->s[j->pos] == '"') {
                            if (j_string(j, &tv)) { buf_free(&tv); buf_free(&k); return 1; }
                            if (tv.data && strcmp(tv.data, "text") != 0 &&
                                strcmp(tv.data, "input_text") != 0 &&
                                strcmp(tv.data, "output_text") != 0) {
                                if (!strcmp(tv.data, "image_url") || !strcmp(tv.data, "input_image") ||
                                    !strcmp(tv.data, "image") || !strcmp(tv.data, "input_audio") ||
                                    !strcmp(tv.data, "audio_url") || !strcmp(tv.data, "audio") ||
                                    !strcmp(tv.data, "video_url") || !strcmp(tv.data, "input_video") ||
                                    !strcmp(tv.data, "video")) {
                                    if (unsupported_media) *unsupported_media = 1;
                                }
                            }
                        } else if (j_skip(j)) { buf_free(&tv); buf_free(&k); return 1; }
                        buf_free(&tv);
                    } else if (!strcmp(ks, "image_url") || !strcmp(ks, "input_audio") ||
                               !strcmp(ks, "audio_url") || !strcmp(ks, "video_url") ||
                               !strcmp(ks, "image") || !strcmp(ks, "audio") || !strcmp(ks, "video")) {
                        if (unsupported_media) *unsupported_media = 1;
                        if (j_skip(j)) { buf_free(&k); return 1; }
                    } else {
                        if (j_skip(j)) { buf_free(&k); return 1; }
                    }
                    buf_free(&k);
                    j_ws(j);
                    if (j->pos < j->len && j->s[j->pos] == ',') j->pos++;
                }
                if (j->pos < j->len && j->s[j->pos] == '}') j->pos++;
            } else {
                if (j_skip(j)) return 1;
            }
            j_ws(j);
            if (j->pos < j->len && j->s[j->pos] == ',') { j->pos++; continue; }
            if (j->pos < j->len && j->s[j->pos] == ']') { j->pos++; return 0; }
            return 1;
        }
        return 1;
    }
    return j_skip(j);
}

static int parse_tool_call_obj(JScan *j, ChatMsg *m) {
    j_ws(j);
    if (j->pos >= j->len || j->s[j->pos] != '{') return j_skip(j);
    j->pos++;
    ToolCall *tc = msg_add_tc(m);
    if (!tc) return 1;
    j_ws(j);
    while (j->pos < j->len && j->s[j->pos] != '}') {
        Buf k = {0};
        if (j_string(j, &k)) { buf_free(&k); return 1; }
        j_ws(j);
        if (j->pos >= j->len || j->s[j->pos] != ':') { buf_free(&k); return 1; }
        j->pos++;
        const char *ks = k.data ? k.data : "";
        if (!strcmp(ks, "id")) {
            j_string(j, &tc->id);
        } else if (!strcmp(ks, "name")) {
            j_string(j, &tc->name);
        } else if (!strcmp(ks, "arguments")) {
            j_ws(j);
            if (j->pos < j->len && j->s[j->pos] == '"') j_string(j, &tc->args_json);
            else j_raw_value(j, &tc->args_json);
        } else if (!strcmp(ks, "function")) {
            j_ws(j);
            if (j->pos < j->len && j->s[j->pos] == '{') {
                j->pos++;
                j_ws(j);
                while (j->pos < j->len && j->s[j->pos] != '}') {
                    Buf fk = {0};
                    if (j_string(j, &fk)) { buf_free(&fk); buf_free(&k); return 1; }
                    j_ws(j);
                    if (j->pos >= j->len || j->s[j->pos] != ':') { buf_free(&fk); buf_free(&k); return 1; }
                    j->pos++;
                    const char *fks = fk.data ? fk.data : "";
                    if (!strcmp(fks, "name")) {
                        tc->name.len = 0;
                        j_string(j, &tc->name);
                    } else if (!strcmp(fks, "arguments")) {
                        tc->args_json.len = 0;
                        j_ws(j);
                        if (j->pos < j->len && j->s[j->pos] == '"') j_string(j, &tc->args_json);
                        else j_raw_value(j, &tc->args_json);
                    } else {
                        j_skip(j);
                    }
                    buf_free(&fk);
                    j_ws(j);
                    if (j->pos < j->len && j->s[j->pos] == ',') j->pos++;
                }
                if (j->pos < j->len && j->s[j->pos] == '}') j->pos++;
            } else {
                j_skip(j);
            }
        } else {
            j_skip(j);
        }
        buf_free(&k);
        j_ws(j);
        if (j->pos < j->len && j->s[j->pos] == ',') j->pos++;
    }
    if (j->pos < j->len && j->s[j->pos] == '}') j->pos++;
    if (tc->args_json.len == 0) buf_adds(&tc->args_json, "{}");
    return 0;
}

static int parse_tools_array(JScan *j, Buf *out) {
    j_ws(j);
    if (j->pos >= j->len || j->s[j->pos] != '[') return j_skip(j);
    j->pos++;
    j_ws(j);
    buf_addc(out, '[');
    int n_out = 0;
    while (j->pos < j->len && j->s[j->pos] != ']') {
        j_ws(j);
        if (j->pos >= j->len || j->s[j->pos] != '{') { if (j_skip(j)) return 1; }
        else {
            j->pos++;
            Buf name = {0}, desc = {0}, params = {0}, type = {0};
            j_ws(j);
            while (j->pos < j->len && j->s[j->pos] != '}') {
                Buf k = {0};
                if (j_string(j, &k)) { buf_free(&k); buf_free(&name); buf_free(&desc); buf_free(&params); buf_free(&type); return 1; }
                j_ws(j);
                if (j->pos >= j->len || j->s[j->pos] != ':') { buf_free(&k); buf_free(&name); buf_free(&desc); buf_free(&params); buf_free(&type); return 1; }
                j->pos++;
                const char *ks = k.data ? k.data : "";
                if (!strcmp(ks, "type")) { type.len = 0; j_string(j, &type); }
                else if (!strcmp(ks, "name")) { name.len = 0; j_string(j, &name); }
                else if (!strcmp(ks, "description")) { desc.len = 0; j_string(j, &desc); }
                else if (!strcmp(ks, "parameters")) { params.len = 0; j_raw_value(j, &params); }
                else if (!strcmp(ks, "function")) {
                    j_ws(j);
                    if (j->pos < j->len && j->s[j->pos] == '{') {
                        j->pos++;
                        j_ws(j);
                        while (j->pos < j->len && j->s[j->pos] != '}') {
                            Buf fk = {0};
                            if (j_string(j, &fk)) { buf_free(&fk); buf_free(&k); buf_free(&name); buf_free(&desc); buf_free(&params); buf_free(&type); return 1; }
                            j_ws(j);
                            if (j->pos >= j->len || j->s[j->pos] != ':') { buf_free(&fk); buf_free(&k); buf_free(&name); buf_free(&desc); buf_free(&params); buf_free(&type); return 1; }
                            j->pos++;
                            const char *fks = fk.data ? fk.data : "";
                            if (!strcmp(fks, "name")) { name.len = 0; j_string(j, &name); }
                            else if (!strcmp(fks, "description")) { desc.len = 0; j_string(j, &desc); }
                            else if (!strcmp(fks, "parameters")) { params.len = 0; j_raw_value(j, &params); }
                            else j_skip(j);
                            buf_free(&fk);
                            j_ws(j);
                            if (j->pos < j->len && j->s[j->pos] == ',') j->pos++;
                        }
                        if (j->pos < j->len && j->s[j->pos] == '}') j->pos++;
                    } else j_skip(j);
                } else j_skip(j);
                buf_free(&k);
                j_ws(j);
                if (j->pos < j->len && j->s[j->pos] == ',') j->pos++;
            }
            if (j->pos < j->len && j->s[j->pos] == '}') j->pos++;
            if (name.len > 0) {
                if (n_out++ > 0) buf_addc(out, ',');
                buf_adds(out, "{\"description\":\"");
                if (desc.len) buf_add_json_escaped(out, desc.data, desc.len);
                buf_adds(out, "\",\"name\":\"");
                buf_add_json_escaped(out, name.data, name.len);
                buf_adds(out, "\",\"parameters\":");
                if (params.len) buf_append(out, params.data, params.len);
                else buf_adds(out, "{}");
                buf_adds(out, ",\"type\":\"");
                if (type.len) buf_add_json_escaped(out, type.data, type.len);
                else buf_adds(out, "function");
                buf_adds(out, "\"}");
            }
            buf_free(&name); buf_free(&desc); buf_free(&params); buf_free(&type);
        }
        j_ws(j);
        if (j->pos < j->len && j->s[j->pos] == ',') j->pos++;
    }
    if (j->pos < j->len && j->s[j->pos] == ']') j->pos++;
    buf_addc(out, ']');
    if (n_out == 0) out->len = 0;
    return 0;
}

static int parse_message_obj(JScan *j, Req *r) {
    j_ws(j);
    if (j->pos >= j->len || j->s[j->pos] != '{') return j_skip(j);
    j->pos++;
    ChatMsg *m = req_add_msg(r);
    if (!m) return 1;
    Buf item_type = {0};
    Buf fc_args = {0};
    j_ws(j);
    while (j->pos < j->len && j->s[j->pos] != '}') {
        Buf k = {0};
        if (j_string(j, &k)) { buf_free(&k); buf_free(&item_type); buf_free(&fc_args); return 1; }
        j_ws(j);
        if (j->pos >= j->len || j->s[j->pos] != ':') { buf_free(&k); buf_free(&item_type); buf_free(&fc_args); return 1; }
        j->pos++;
        if (k.data && !strcmp(k.data, "type")) {
            j_ws(j);
            if (j->pos < j->len && j->s[j->pos] == '"') j_string(j, &item_type);
            else j_skip(j);
        } else if (k.data && !strcmp(k.data, "role")) {
            j_string(j, &m->role);
        } else if (k.data && !strcmp(k.data, "name")) {
            j_ws(j);
            if (j->pos < j->len && j->s[j->pos] == '"') j_string(j, &m->name);
            else j_skip(j);
        } else if (k.data && (!strcmp(k.data, "tool_call_id") || !strcmp(k.data, "call_id"))) {
            j_ws(j);
            if (j->pos < j->len && j->s[j->pos] == '"') j_string(j, &m->tool_call_id);
            else j_skip(j);
        } else if (k.data && (!strcmp(k.data, "content") || !strcmp(k.data, "output"))) {
            parse_content_value(j, &m->content, &r->has_unsupported_media);
        } else if (k.data && !strcmp(k.data, "arguments")) {
            j_ws(j);
            if (j->pos < j->len && j->s[j->pos] == '"') j_string(j, &fc_args);
            else j_raw_value(j, &fc_args);
        } else if (k.data && (!strcmp(k.data, "reasoning_content") || !strcmp(k.data, "reasoning"))) {
            j_ws(j);
            if (j->pos < j->len && j->s[j->pos] == '"') j_string(j, &m->reasoning);
            else j_skip(j);
        } else if (k.data && !strcmp(k.data, "is_error")) {
            j_bool(j, &m->is_error);
        } else if (k.data && !strcmp(k.data, "tool_calls")) {
            j_ws(j);
            if (j->pos < j->len && j->s[j->pos] == '[') {
                j->pos++;
                j_ws(j);
                while (j->pos < j->len && j->s[j->pos] != ']') {
                    if (parse_tool_call_obj(j, m)) { buf_free(&k); buf_free(&item_type); buf_free(&fc_args); return 1; }
                    j_ws(j);
                    if (j->pos < j->len && j->s[j->pos] == ',') j->pos++;
                }
                if (j->pos < j->len && j->s[j->pos] == ']') j->pos++;
            } else {
                j_skip(j);
            }
        } else {
            j_skip(j);
        }
        buf_free(&k);
        j_ws(j);
        if (j->pos < j->len && j->s[j->pos] == ',') j->pos++;
    }
    if (j->pos < j->len && j->s[j->pos] == '}') j->pos++;
    if (item_type.data && !strcmp(item_type.data, "function_call")) {
        m->role.len = 0;
        buf_adds(&m->role, "assistant");
        ToolCall *tc = msg_add_tc(m);
        if (tc) {
            if (m->tool_call_id.len) buf_append(&tc->id, m->tool_call_id.data, m->tool_call_id.len);
            if (m->name.len) buf_append(&tc->name, m->name.data, m->name.len);
            if (fc_args.len) buf_append(&tc->args_json, fc_args.data, fc_args.len);
            else buf_adds(&tc->args_json, "{}");
        }
        m->name.len = 0;
        m->tool_call_id.len = 0;
    } else if (item_type.data && !strcmp(item_type.data, "function_call_output")) {
        m->role.len = 0;
        buf_adds(&m->role, "tool");
    }
    buf_free(&item_type);
    buf_free(&fc_args);
    if (!m->role.len) buf_adds(&m->role, "user");
    return 0;
}

static void apply_effort_str(Req *r, const char *s) {
    if (!s || !s[0]) return;
    r->effort.len = 0;
    if (!strcmp(s, "none")) buf_adds(&r->effort, "0");
    else if (!strcmp(s, "minimal")) buf_adds(&r->effort, "0.1");
    else if (!strcmp(s, "low")) buf_adds(&r->effort, "0.2");
    else if (!strcmp(s, "medium")) buf_adds(&r->effort, "0.7");
    else if (!strcmp(s, "high")) buf_adds(&r->effort, "0.9");
    else if (!strcmp(s, "xhigh") || !strcmp(s, "max")) buf_adds(&r->effort, "0.99");
    else {
        /* Support direct numeric Inkling effort strings "0.0" .. "0.99" (for fitted fixed-effort sweeps). */
        char *endp = NULL;
        double v = strtod(s, &endp);
        if (endp && endp != s && *endp == '\0' && v >= 0.0 && v <= 0.999) {
            if (v > 0.99) v = 0.99;
            char nb[32];
            snprintf(nb, sizeof nb, "%.2g", v);
            buf_adds(&r->effort, nb);
        } else {
            buf_adds(&r->effort, "0.7");
        }
    }
}

static void parse_json_schema_body(JScan *j, Req *r) {
    j_ws(j);
    if (j->pos >= j->len || j->s[j->pos] != '{') { j_skip(j); return; }
    j->pos++;
    j_ws(j);
    while (j->pos < j->len && j->s[j->pos] != '}') {
        Buf k = {0};
        if (j_string(j, &k)) { buf_free(&k); return; }
        j_ws(j);
        if (j->pos >= j->len || j->s[j->pos] != ':') { buf_free(&k); return; }
        j->pos++;
        const char *ks = k.data ? k.data : "";
        if (!strcmp(ks, "name")) {
            r->json_schema_name.len = 0;
            j_string(j, &r->json_schema_name);
        } else if (!strcmp(ks, "schema")) {
            r->json_schema_raw.len = 0;
            j_raw_value(j, &r->json_schema_raw);
        } else {
            j_skip(j);
        }
        buf_free(&k);
        j_ws(j);
        if (j->pos < j->len && j->s[j->pos] == ',') j->pos++;
    }
    if (j->pos < j->len && j->s[j->pos] == '}') j->pos++;
}

static void parse_format_obj(JScan *j, Req *r) {
    j_ws(j);
    if (j->pos >= j->len || j->s[j->pos] != '{') { j_skip(j); return; }
    j->pos++;
    j_ws(j);
    while (j->pos < j->len && j->s[j->pos] != '}') {
        Buf k = {0};
        if (j_string(j, &k)) { buf_free(&k); return; }
        j_ws(j);
        if (j->pos >= j->len || j->s[j->pos] != ':') { buf_free(&k); return; }
        j->pos++;
        const char *ks = k.data ? k.data : "";
        if (!strcmp(ks, "type")) {
            Buf tv = {0};
            j_string(j, &tv);
            if (tv.data) {
                if (!strcmp(tv.data, "json_schema")) { r->json_mode = 2; r->resp_fmt = 2; }
                else if (!strcmp(tv.data, "json_object")) { r->json_mode = 1; r->resp_fmt = 1; }
                else if (!strcmp(tv.data, "text")) { r->json_mode = 0; r->resp_fmt = 0; }
            }
            buf_free(&tv);
        } else if (!strcmp(ks, "json_schema")) {
            parse_json_schema_body(j, r);
        } else if (!strcmp(ks, "name")) {
            r->json_schema_name.len = 0;
            j_string(j, &r->json_schema_name);
        } else if (!strcmp(ks, "schema")) {
            r->json_schema_raw.len = 0;
            j_raw_value(j, &r->json_schema_raw);
        } else {
            j_skip(j);
        }
        buf_free(&k);
        j_ws(j);
        if (j->pos < j->len && j->s[j->pos] == ',') j->pos++;
    }
    if (j->pos < j->len && j->s[j->pos] == '}') j->pos++;
    r->resp_schema_json.len = 0;
    if (r->resp_fmt == 2 && r->json_schema_raw.len > 0) {
        buf_append(&r->resp_schema_json, r->json_schema_raw.data, r->json_schema_raw.len);
    }
}

static int parse_request_json(const char *body, size_t body_len, Req *r) {
    memset(r, 0, sizeof *r);
    const char *def_eff = getenv("INK_DEFAULT_EFFORT");
    if (def_eff && def_eff[0]) apply_effort_str(r, def_eff);
    else buf_adds(&r->effort, "0.7");
    r->max_tokens = 2048;
    r->temperature = 0.0f;
    r->top_p = 0.95f;
    r->top_k = 40;
    r->cache_prompt = 1;
    r->add_generation_prompt = 1;
    r->add_special_tokens = 1;

    JScan j = { body, body_len, 0 };
    j_ws(&j);
    if (j.pos >= j.len || j.s[j.pos] != '{') return 1;
    j.pos++;
    j_ws(&j);
    while (j.pos < j.len && j.s[j.pos] != '}') {
        Buf k = {0};
        if (j_string(&j, &k)) { buf_free(&k); return 1; }
        j_ws(&j);
        if (j.pos >= j.len || j.s[j.pos] != ':') { buf_free(&k); return 1; }
        j.pos++;
        const char *ks = k.data ? k.data : "";
        if (!strcmp(ks, "model")) {
            r->model.len = 0;
            j_string(&j, &r->model);
        } else if (!strcmp(ks, "stream")) {
            j_bool(&j, &r->stream);
        } else if (!strcmp(ks, "cache_prompt")) {
            j_bool(&j, &r->cache_prompt);
        } else if (!strcmp(ks, "max_tokens") || !strcmp(ks, "max_completion_tokens") || !strcmp(ks, "max_output_tokens")) {
            double v = 0;
            if (!j_number(&j, &v) && v > 0) r->max_tokens = (int)v;
        } else if (!strcmp(ks, "max_thinking_tokens")) {
            double v = 0;
            if (!j_number(&j, &v) && v >= 0) r->max_thinking_tokens = (int)v;
        } else if (!strcmp(ks, "temperature")) {
            double v = 0;
            if (!j_number(&j, &v) && v >= 0.0) r->temperature = (float)v;
        } else if (!strcmp(ks, "top_p")) {
            double v = 0.95;
            if (!j_number(&j, &v) && v > 0.0) r->top_p = (float)v;
        } else if (!strcmp(ks, "top_k")) {
            double v = 40;
            if (!j_number(&j, &v) && v >= 0) r->top_k = (int)v;
        } else if (!strcmp(ks, "presence_penalty")) {
            double v = 0.0;
            if (!j_number(&j, &v)) {
                if (v < -2.0) v = -2.0;
                if (v > 2.0) v = 2.0;
                r->presence_penalty = (float)v;
            }
        } else if (!strcmp(ks, "frequency_penalty")) {
            double v = 0.0;
            if (!j_number(&j, &v)) {
                if (v < -2.0) v = -2.0;
                if (v > 2.0) v = 2.0;
                r->frequency_penalty = (float)v;
            }
        } else if (!strcmp(ks, "seed")) {
            double v = 0;
            if (!j_number(&j, &v)) { r->has_seed = 1; r->seed = (uint64_t)(int64_t)v; }
        } else if (!strcmp(ks, "prediction")) {
            j_ws(&j);
            r->prediction.len = 0;
            if (j.pos < j.len && j.s[j.pos] == '"') {
                j_string(&j, &r->prediction);
            } else if (j.pos < j.len && j.s[j.pos] == '{') {
                j.pos++; j_ws(&j);
                while (j.pos < j.len && j.s[j.pos] != '}') {
                    Buf pk = {0};
                    if (j_string(&j, &pk)) { buf_free(&pk); break; }
                    j_ws(&j);
                    if (j.pos >= j.len || j.s[j.pos] != ':') { buf_free(&pk); break; }
                    j.pos++;
                    if (pk.data && !strcmp(pk.data, "content")) {
                        j_ws(&j);
                        if (j.pos < j.len && j.s[j.pos] == '"') {
                            j_string(&j, &r->prediction);
                        } else {
                            j_skip(&j);
                        }
                    } else {
                        j_skip(&j);
                    }
                    buf_free(&pk);
                    j_ws(&j);
                    if (j.pos < j.len && j.s[j.pos] == ',') j.pos++;
                }
                if (j.pos < j.len && j.s[j.pos] == '}') j.pos++;
            } else {
                j_skip(&j);
            }
        } else if (!strcmp(ks, "reasoning_effort")) {
            Buf ev = {0};
            j_ws(&j);
            if (j.pos < j.len && j.s[j.pos] == '"') {
                j_string(&j, &ev);
                if (ev.len > 0) {
                    apply_effort_str(r, ev.data);
                    r->has_explicit_effort = 1;
                }
            } else {
                j_skip(&j);
            }
            buf_free(&ev);
        } else if (!strcmp(ks, "reasoning")) {
            j_ws(&j);
            if (j.pos < j.len && j.s[j.pos] == '{') {
                j.pos++; j_ws(&j);
                while (j.pos < j.len && j.s[j.pos] != '}') {
                    Buf rk = {0};
                    if (j_string(&j, &rk)) { buf_free(&rk); break; }
                    j_ws(&j);
                    if (j.pos >= j.len || j.s[j.pos] != ':') { buf_free(&rk); break; }
                    j.pos++;
                    if (rk.data && !strcmp(rk.data, "effort")) {
                        Buf ev = {0};
                        j_string(&j, &ev);
                        if (ev.len > 0) {
                            apply_effort_str(r, ev.data);
                            r->has_explicit_effort = 1;
                        }
                        buf_free(&ev);
                    } else if (rk.data && (!strcmp(rk.data, "max_tokens") || !strcmp(rk.data, "max_thinking_tokens"))) {
                        double v = 0;
                        if (!j_number(&j, &v) && v >= 0) r->max_thinking_tokens = (int)v;
                    } else {
                        j_skip(&j);
                    }
                    buf_free(&rk);
                    j_ws(&j);
                    if (j.pos < j.len && j.s[j.pos] == ',') j.pos++;
                }
                if (j.pos < j.len && j.s[j.pos] == '}') j.pos++;
            } else {
                j_skip(&j);
            }
        } else if (!strcmp(ks, "chat_template_kwargs")) {
            j_ws(&j);
            if (j.pos < j.len && j.s[j.pos] == '{') {
                j.pos++; j_ws(&j);
                while (j.pos < j.len && j.s[j.pos] != '}') {
                    Buf ck = {0};
                    if (j_string(&j, &ck)) { buf_free(&ck); break; }
                    j_ws(&j);
                    if (j.pos >= j.len || j.s[j.pos] != ':') { buf_free(&ck); break; }
                    j.pos++;
                    if (ck.data && (!strcmp(ck.data, "enable_thinking") || !strcmp(ck.data, "thinking"))) {
                        int et = 1;
                        if (!j_bool(&j, &et)) {
                            r->has_enable_thinking = 1;
                            r->enable_thinking = et;
                        }
                    } else {
                        j_skip(&j);
                    }
                    buf_free(&ck);
                    j_ws(&j);
                    if (j.pos < j.len && j.s[j.pos] == ',') j.pos++;
                }
                if (j.pos < j.len && j.s[j.pos] == '}') j.pos++;
            } else {
                j_skip(&j);
            }
        } else if (!strcmp(ks, "enable_thinking")) {
            int et = 1;
            if (!j_bool(&j, &et)) {
                r->has_enable_thinking = 1;
                r->enable_thinking = et;
            }
        } else if (!strcmp(ks, "return_token_ids")) {
            j_bool(&j, &r->return_token_ids);
        } else if (!strcmp(ks, "continue_final_message")) {
            j_bool(&j, &r->continue_final_message);
        } else if (!strcmp(ks, "add_generation_prompt")) {
            j_bool(&j, &r->add_generation_prompt);
        } else if (!strcmp(ks, "add_special_tokens")) {
            j_bool(&j, &r->add_special_tokens);
        } else if (!strcmp(ks, "prompt")) {
            j_ws(&j);
            r->raw_prompt.len = 0;
            if (j.pos < j.len && j.s[j.pos] == '"') {
                if (!j_string(&j, &r->raw_prompt)) r->has_raw_prompt = 1;
            } else {
                j_skip(&j);
            }
        } else if (!strcmp(ks, "response_format")) {
            parse_format_obj(&j, r);
        } else if (!strcmp(ks, "text")) {
            j_ws(&j);
            if (j.pos < j.len && j.s[j.pos] == '{') {
                j.pos++; j_ws(&j);
                while (j.pos < j.len && j.s[j.pos] != '}') {
                    Buf tk = {0};
                    if (j_string(&j, &tk)) { buf_free(&tk); break; }
                    j_ws(&j);
                    if (j.pos >= j.len || j.s[j.pos] != ':') { buf_free(&tk); break; }
                    j.pos++;
                    if (tk.data && !strcmp(tk.data, "format")) {
                        parse_format_obj(&j, r);
                    } else {
                        j_skip(&j);
                    }
                    buf_free(&tk);
                    j_ws(&j);
                    if (j.pos < j.len && j.s[j.pos] == ',') j.pos++;
                }
                if (j.pos < j.len && j.s[j.pos] == '}') j.pos++;
            } else {
                j_skip(&j);
            }
        } else if (!strcmp(ks, "tools")) {
            r->tools_json.len = 0;
            parse_tools_array(&j, &r->tools_json);
        } else if (!strcmp(ks, "tool_choice")) {
            j_ws(&j);
            r->tool_choice_mode = 0;
            r->tool_choice_name.len = 0;
            if (j.pos < j.len && j.s[j.pos] == '"') {
                Buf tc = {0};
                if (!j_string(&j, &tc) && tc.data) {
                    if (!strcmp(tc.data, "none")) r->tool_choice_mode = 1;
                    else if (!strcmp(tc.data, "required")) r->tool_choice_mode = 2;
                    else r->tool_choice_mode = 0;
                }
                buf_free(&tc);
            } else if (j.pos < j.len && j.s[j.pos] == '{') {
                j.pos++; j_ws(&j);
                while (j.pos < j.len && j.s[j.pos] != '}') {
                    Buf tk = {0};
                    if (j_string(&j, &tk)) { buf_free(&tk); break; }
                    j_ws(&j);
                    if (j.pos >= j.len || j.s[j.pos] != ':') { buf_free(&tk); break; }
                    j.pos++;
                    if (tk.data && !strcmp(tk.data, "name")) {
                        r->tool_choice_name.len = 0;
                        if (!j_string(&j, &r->tool_choice_name) && r->tool_choice_name.len > 0) r->tool_choice_mode = 3;
                    } else if (tk.data && !strcmp(tk.data, "function")) {
                        j_ws(&j);
                        if (j.pos < j.len && j.s[j.pos] == '{') {
                            j.pos++; j_ws(&j);
                            while (j.pos < j.len && j.s[j.pos] != '}') {
                                Buf fk = {0};
                                if (j_string(&j, &fk)) { buf_free(&fk); break; }
                                j_ws(&j);
                                if (j.pos >= j.len || j.s[j.pos] != ':') { buf_free(&fk); break; }
                                j.pos++;
                                if (fk.data && !strcmp(fk.data, "name")) {
                                    r->tool_choice_name.len = 0;
                                    if (!j_string(&j, &r->tool_choice_name) && r->tool_choice_name.len > 0) r->tool_choice_mode = 3;
                                } else {
                                    j_skip(&j);
                                }
                                buf_free(&fk);
                                j_ws(&j);
                                if (j.pos < j.len && j.s[j.pos] == ',') j.pos++;
                            }
                            if (j.pos < j.len && j.s[j.pos] == '}') j.pos++;
                        } else {
                            j_skip(&j);
                        }
                    } else {
                        j_skip(&j);
                    }
                    buf_free(&tk);
                    j_ws(&j);
                    if (j.pos < j.len && j.s[j.pos] == ',') j.pos++;
                }
                if (j.pos < j.len && j.s[j.pos] == '}') j.pos++;
            } else {
                j_skip(&j);
            }
        } else if (!strcmp(ks, "stop")) {
            j_ws(&j);
            for (int si = 0; si < 4; si++) r->stops[si].len = 0;
            r->n_stops = 0; r->max_stop_len = 0;
            if (j.pos < j.len && j.s[j.pos] == '"') {
                if (!j_string(&j, &r->stops[0]) && r->stops[0].len > 0) {
                    r->n_stops = 1;
                    r->max_stop_len = r->stops[0].len;
                }
            } else if (j.pos < j.len && j.s[j.pos] == '[') {
                j.pos++; j_ws(&j);
                while (j.pos < j.len && j.s[j.pos] != ']') {
                    j_ws(&j);
                    if (j.pos < j.len && j.s[j.pos] == '"' && r->n_stops < 4) {
                        Buf *sb = &r->stops[r->n_stops];
                        sb->len = 0;
                        if (!j_string(&j, sb) && sb->len > 0) {
                            if (sb->len > r->max_stop_len) r->max_stop_len = sb->len;
                            r->n_stops++;
                        }
                    } else {
                        j_skip(&j);
                    }
                    j_ws(&j);
                    if (j.pos < j.len && j.s[j.pos] == ',') j.pos++;
                }
                if (j.pos < j.len && j.s[j.pos] == ']') j.pos++;
            } else {
                j_skip(&j);
            }
        } else if (!strcmp(ks, "instructions")) {
            ChatMsg *m = req_add_msg(r);
            if (m) {
                buf_adds(&m->role, "system");
                parse_content_value(&j, &m->content, &r->has_unsupported_media);
            } else {
                j_skip(&j);
            }
        } else if (!strcmp(ks, "messages") || !strcmp(ks, "input")) {
            j_ws(&j);
            if (j.pos < j.len && j.s[j.pos] == '"') {
                ChatMsg *m = req_add_msg(r);
                if (m) {
                    buf_adds(&m->role, "user");
                    j_string(&j, &m->content);
                } else {
                    j_skip(&j);
                }
            } else if (j.pos < j.len && j.s[j.pos] == '[') {
                j.pos++;
                j_ws(&j);
                while (j.pos < j.len && j.s[j.pos] != ']') {
                    if (parse_message_obj(&j, r)) { buf_free(&k); return 1; }
                    j_ws(&j);
                    if (j.pos < j.len && j.s[j.pos] == ',') j.pos++;
                }
                if (j.pos < j.len && j.s[j.pos] == ']') j.pos++;
            } else {
                j_skip(&j);
            }
        } else {
            j_skip(&j);
        }
        buf_free(&k);
        j_ws(&j);
        if (j.pos < j.len && j.s[j.pos] == ',') j.pos++;
    }
    if (r->has_enable_thinking && !r->has_explicit_effort && !r->enable_thinking) {
        r->effort.len = 0;
        buf_adds(&r->effort, "0");
    }
    return 0;
}

static void format_inkling_prompt(const Req *r, Buf *out) {
    int effort_emitted = 0;
    const char *eff = (r->effort.data && r->effort.len) ? r->effort.data : "0.7";

    if (r->tools_json.len > 0) {
        buf_adds(out, "<|message_system|>tool_declare<|content_xml|>");
        buf_append(out, r->tools_json.data, r->tools_json.len);
        buf_adds(out, "<|end_message|>");
    }
    if (r->json_mode > 0) {
        buf_adds(out, "<|message_system|><|content_text|>Output ONLY one valid JSON object in your final answer (no markdown fences, no prose outside the JSON object)");
        if (r->json_schema_raw.len > 0) {
            buf_adds(out, " conforming strictly to this JSON Schema: ");
            buf_append(out, r->json_schema_raw.data, r->json_schema_raw.len);
        }
        buf_adds(out, "<|end_message|>");
    }

    for (int i = 0; i < r->n_msgs; i++) {
        const ChatMsg *m = &r->msgs[i];
        const char *role = m->role.data ? m->role.data : "user";
        int is_sys = (!strcmp(role, "system") || !strcmp(role, "developer"));
        if (!effort_emitted && !is_sys) {
            buf_adds(out, "<|message_system|><|content_text|>Thinking effort level: ");
            buf_adds(out, eff);
            buf_adds(out, "<|end_message|>");
            effort_emitted = 1;
        }
        Buf rtok = {0};
        if (is_sys) buf_adds(&rtok, "<|message_system|>");
        else if (!strcmp(role, "assistant")) {
            buf_adds(&rtok, "<|message_model|>");
            if (m->name.len > 0) buf_append(&rtok, m->name.data, m->name.len);
        } else if (!strcmp(role, "tool")) {
            buf_adds(&rtok, "<|message_tool|>");
            if (m->name.len > 0) {
                buf_append(&rtok, m->name.data, m->name.len);
            } else if (m->tool_call_id.len > 0) {
                for (int pi = 0; pi < i; pi++) {
                    const ChatMsg *pm = &r->msgs[pi];
                    for (int t = 0; t < pm->n_tcs; t++) {
                        if (pm->tcs[t].id.len == m->tool_call_id.len &&
                            memcmp(pm->tcs[t].id.data, m->tool_call_id.data, m->tool_call_id.len) == 0 &&
                            pm->tcs[t].name.len > 0) {
                            buf_append(&rtok, pm->tcs[t].name.data, pm->tcs[t].name.len);
                            goto found_tname;
                        }
                    }
                }
found_tname:;
            }
        } else {
            buf_adds(&rtok, "<|message_user|>");
        }

        if (!strcmp(role, "assistant") && m->reasoning.len > 0) {
            buf_append(out, rtok.data, rtok.len);
            buf_adds(out, "<|content_thinking|>");
            buf_append(out, m->reasoning.data, m->reasoning.len);
            buf_adds(out, "<|end_message|>");
        }
        int is_cont_final = (r->continue_final_message && i == r->n_msgs - 1 && !strcmp(role, "assistant"));
        if (m->content.len > 0 || strcmp(role, "assistant") != 0 || (m->reasoning.len == 0 && m->n_tcs == 0)) {
            buf_append(out, rtok.data, rtok.len);
            if (!strcmp(role, "tool") && m->is_error) {
                buf_adds(out, "<|content_tool_error|>");
            } else {
                buf_adds(out, "<|content_text|>");
            }
            if (m->content.len > 0) buf_append(out, m->content.data, m->content.len);
            if (!is_cont_final) buf_adds(out, "<|end_message|>");
        }
        if (!strcmp(role, "assistant") && m->n_tcs > 0) {
            for (int t = 0; t < m->n_tcs; t++) {
                const ToolCall *tc = &m->tcs[t];
                buf_adds(out, "<|message_model|>");
                if (tc->name.len) buf_append(out, tc->name.data, tc->name.len);
                buf_adds(out, "<|content_invoke_tool_json|>{\"name\":\"");
                if (tc->name.len) buf_add_json_escaped(out, tc->name.data, tc->name.len);
                buf_adds(out, "\",\"args\":");
                if (tc->args_json.len) buf_append(out, tc->args_json.data, tc->args_json.len);
                else buf_adds(out, "{}");
                buf_adds(out, "}<|end_message|>");
            }
        }
        if (!strcmp(role, "assistant") && !is_cont_final) {
            buf_adds(out, "<|content_model_end_sampling|>");
        }
        buf_free(&rtok);
    }
    if (!effort_emitted) {
        buf_adds(out, "<|message_system|><|content_text|>Thinking effort level: ");
        buf_adds(out, eff);
        buf_adds(out, "<|end_message|>");
    }
}

/* ---------------- UTF-8 safe incremental emitter ---------------- */

/* Returns how many leading bytes of (buf, len) form complete UTF-8 characters. */
static size_t utf8_complete_prefix(const unsigned char *s, size_t n) {
    if (n == 0) return 0;
    size_t i = n;
    /* Walk back up to 3 continuation bytes (10xxxxxx). */
    while (i > 0 && (n - i) < 4 && (s[i - 1] & 0xC0) == 0x80) i--;
    if (i == 0) return n; /* stray continuation bytes: flush them */
    unsigned char lead = s[i - 1];
    size_t need = 1;
    if (lead < 0x80) need = 1;
    else if ((lead & 0xE0) == 0xC0) need = 2;
    else if ((lead & 0xF0) == 0xE0) need = 3;
    else if ((lead & 0xF8) == 0xF0) need = 4;
    else return n; /* invalid lead: flush */
    size_t have = n - (i - 1);
    return (have >= need) ? n : (i - 1);
}

/* ---------------- Generation & HTTP handlers ---------------- */

/* Prometheus ITL histogram upper bounds (seconds), matching vLLM defaults. */
static const double k_itl_le[15] = {
    0.005, 0.01, 0.025, 0.05, 0.075, 0.1, 0.15, 0.25, 0.5, 0.75, 1.0, 2.5, 5.0, 7.5, 10.0
};

#define TELEM_MAX_CLIENTS 2
#define TELEM_RING_CAP    64
#define TELEM_FRAME_MAX   6144

typedef struct {
    int      fd;
    int      stride;
    int      max_hz;
    int      sse_format;
    double   min_interval_s;
    double   last_push_s;
    uint64_t dropped;
    int      head;
    int      tail;
    int      count;
    size_t   lens[TELEM_RING_CAP];
    char     frames[TELEM_RING_CAP][TELEM_FRAME_MAX];
} TelemetrySub;

typedef struct {
    InkSession     *sess;
    InkMutex        sess_mu;
    InkMutex        state_mu;
    /* Opt-in tensor probe telemetry sideband (GET /v1/telemetry/stream). */
    InkAtomicInt    telemetry_clients;
    InkAtomicInt    telemetry_stride;
    InkMutex        telem_mu;
    InkCond         telem_cv;
    TelemetrySub   *telem_subs[TELEM_MAX_CLIENTS];
    uint64_t        telem_seq;
    int             sess_telem_enabled; /* protected by sess_mu */
    int             sess_telem_stride;  /* protected by sess_mu */
    const char     *engine;
    int             in_flight;
    int             running;
    double          last_active;
    int             idle_exit_s;
    int             max_ctx;
    int             has_lora;
    const char     *model_id;
    const char     *model_name;
    const char     *lora_name;
    const char     *bind_host;
    int             allow_docker_host;
    size_t          max_body_bytes;
    /* Prometheus /metrics counters (protected by state_mu) */
    uint64_t        m_prompt_tokens;
    uint64_t        m_generation_tokens;
    uint64_t        m_prefix_cache_hits;
    uint64_t        m_prefix_cache_queries;
    uint64_t        m_request_success;
    uint64_t        m_spec_draft_tokens;
    uint64_t        m_itl_buckets[16]; /* 15 finite upper bounds + +Inf */
    uint64_t        m_itl_count;
    double          m_itl_sum;
    int32_t         tok_user;
    int32_t         tok_model;
    int32_t         tok_thinking;
    int32_t         tok_text;
    int32_t         tok_invoke_tool;
    int32_t         tok_invoke_tool_text;
    int32_t         tok_tool_error;
    int32_t         tok_end_msg;
    int32_t         tok_eog;
    uint64_t        rng;
    int             req_seq;
    /* Pre-decoded vocabulary table for zero-alloc JSON Schema constrained decoding */
    int             n_vocab;
    char           *vocab_pool;
    uint32_t       *vocab_off;
    uint16_t       *vocab_len;
    uint8_t        *vocab_special;
} Server;

static void sv_record_itl(Server *sv, double dt_s) {
    if (dt_s < 0.0) dt_s = 0.0;
    ink_mutex_lock(&sv->state_mu);
    for (int b = 0; b < 15; b++) {
        if (dt_s <= k_itl_le[b]) sv->m_itl_buckets[b]++;
    }
    sv->m_itl_buckets[15]++;
    sv->m_itl_count++;
    sv->m_itl_sum += dt_s;
    ink_mutex_unlock(&sv->state_mu);
}

/* ---------------- Tensor probe telemetry sideband (/v1/telemetry/stream) ---------------- */

static inline int sv_telemetry_active(const Server *sv) {
    return INK_UNLIKELY(ink_atomic_load(&sv->telemetry_clients) > 0);
}

static void sv_sync_telemetry_state(Server *sv) {
    int clients = ink_atomic_load(&sv->telemetry_clients);
    if (INK_LIKELY(clients == 0)) {
        if (INK_UNLIKELY(sv->sess_telem_enabled)) {
            ink_set_telemetry_enabled(sv->sess, 0, 4);
            sv->sess_telem_enabled = 0;
            sv->sess_telem_stride = 4;
        }
        return;
    }
    int want_stride = ink_atomic_load(&sv->telemetry_stride);
    if (want_stride < 1) want_stride = 4;
    if (want_stride > 64) want_stride = 64;
    if (!sv->sess_telem_enabled || sv->sess_telem_stride != want_stride) {
        ink_set_telemetry_enabled(sv->sess, 1, want_stride);
        sv->sess_telem_enabled = 1;
        sv->sess_telem_stride = want_stride;
    }
}

static const char *telem_channel_name(int ch) {
    switch (ch) {
        case 1: return "thinking";
        case 2: return "text";
        case 3: return "tool_json";
        case 4: return "tool_text";
        default: return "none";
    }
}

static size_t telem_decode_piece(const InkSession *sess, int32_t id, char *out, size_t cap) {
    if (!sess || !out || cap == 0) return 0;
    int len = ink_decode_piece(sess, id, out, (int)(cap - 1));
    if (len > 0) {
        if ((size_t)len >= cap) len = (int)(cap - 1);
        out[len] = '\0';
        return (size_t)len;
    }
    const char *s = ink_token_str(sess, id);
    if (s && s[0]) {
        size_t sl = strlen(s);
        if (sl >= cap) sl = cap - 1;
        memcpy(out, s, sl);
        out[sl] = '\0';
        return sl;
    }
    out[0] = '\0';
    return 0;
}

static int telem_any_ready(Server *sv, double now_s) {
    if (INK_LIKELY(ink_atomic_load(&sv->telemetry_clients) == 0)) return 0;
    int ready = 0;
    ink_mutex_lock(&sv->telem_mu);
    for (int i = 0; i < TELEM_MAX_CLIENTS; i++) {
        TelemetrySub *sub = sv->telem_subs[i];
        if (!sub) continue;
        if (sub->last_push_s <= 0.0 || (now_s - sub->last_push_s) >= sub->min_interval_s) {
            ready = 1;
            break;
        }
    }
    ink_mutex_unlock(&sv->telem_mu);
    return ready;
}

static void telem_broadcast_frame(Server *sv, const char *json, size_t len, int force_push, double now_s) {
    if (!json || len == 0) return;
    if (len > TELEM_FRAME_MAX) len = TELEM_FRAME_MAX;
    if (INK_LIKELY(ink_atomic_load(&sv->telemetry_clients) == 0)) return;
    int pushed = 0;
    ink_mutex_lock(&sv->telem_mu);
    for (int i = 0; i < TELEM_MAX_CLIENTS; i++) {
        TelemetrySub *sub = sv->telem_subs[i];
        if (!sub) continue;
        if (!force_push && sub->last_push_s > 0.0 && (now_s - sub->last_push_s) < sub->min_interval_s) {
            continue;
        }
        if (sub->count >= TELEM_RING_CAP) {
            sub->head = (sub->head + 1) % TELEM_RING_CAP;
            sub->count--;
            sub->dropped++;
        }
        memcpy(sub->frames[sub->tail], json, len);
        sub->lens[sub->tail] = len;
        sub->tail = (sub->tail + 1) % TELEM_RING_CAP;
        sub->count++;
        if (!force_push) sub->last_push_s = now_s;
        pushed = 1;
    }
    if (pushed) ink_cond_broadcast(&sv->telem_cv);
    ink_mutex_unlock(&sv->telem_mu);
}

static uint64_t telem_next_seq(Server *sv) {
    ink_mutex_lock(&sv->telem_mu);
    uint64_t seq = ++sv->telem_seq;
    ink_mutex_unlock(&sv->telem_mu);
    return seq;
}

static void sv_emit_prefill_telemetry(Server *sv, const InkTelemetryPrefillEvent *ev) {
    if (!sv || !ev || !sv_telemetry_active(sv)) return;
    char buf[512];
    uint64_t seq = telem_next_seq(sv);
    int n = snprintf(buf, sizeof buf,
                     "{\"schema_version\":1,\"kind\":\"prefill\",\"seq\":%llu,\"ts_ms\":%lld,\"req_seq\":%d,"
                     "\"chunk_start\":%d,\"chunk_len\":%d,\"prefill_b\":%d,\"cached_tokens\":%d,\"elapsed_us\":%.2f}",
                     (unsigned long long)seq, (long long)now_epoch_ms(), sv->req_seq,
                     ev->chunk_start, ev->chunk_len, ev->prefill_b, ev->cached_tokens, ev->elapsed_us);
    if (n > 0 && (size_t)n < sizeof buf) {
        telem_broadcast_frame(sv, buf, (size_t)n, 1, now_sec());
    }
}

typedef struct {
    int32_t id;
    float   logit;
    float   prob;
} TelemLogitCand;

static int compute_logits_top8(const float *logits, int n_vocab, TelemLogitCand out[8], double *out_entropy_bits) {
    if (!logits || n_vocab <= 0) return 0;
    enum { K = 8 };
    int32_t ids[K];
    float vals[K];
    int nt = 0;
    float min_v = -1e30f;
    int min_idx = 0;
    for (int i = 0; i < n_vocab; i++) {
        float v = logits[i];
        if (!isfinite(v)) continue;
        if (nt < K) {
            ids[nt] = (int32_t)i;
            vals[nt] = v;
            if (nt == 0 || v < min_v) { min_v = v; min_idx = nt; }
            nt++;
        } else if (v > min_v) {
            ids[min_idx] = (int32_t)i;
            vals[min_idx] = v;
            min_v = vals[0]; min_idx = 0;
            for (int j = 1; j < K; j++) {
                if (vals[j] < min_v) { min_v = vals[j]; min_idx = j; }
            }
        }
    }
    if (nt == 0) return 0;
    /* Sort top-8 descending by logit. */
    for (int i = 0; i < nt; i++) {
        for (int j = i + 1; j < nt; j++) {
            if (vals[j] > vals[i]) {
                float tv = vals[i]; vals[i] = vals[j]; vals[j] = tv;
                int32_t ti = ids[i]; ids[i] = ids[j]; ids[j] = ti;
            }
        }
    }
    float max_l = vals[0];
    float cut = max_l - 25.0f;
    double z = 0.0;
    double ex = 0.0;
    for (int i = 0; i < n_vocab; i++) {
        float v = logits[i];
        if (v >= cut && isfinite(v)) {
            double d = (double)(v - max_l);
            double e = exp(d);
            z += e;
            ex += e * d;
        }
    }
    if (z <= 0.0) z = 1.0;
    double h_nats = log(z) - (ex / z);
    if (h_nats < 0.0) h_nats = 0.0;
    if (out_entropy_bits) *out_entropy_bits = h_nats * 1.4426950408889634; /* 1 / ln(2) */
    for (int i = 0; i < nt; i++) {
        double p = exp((double)(vals[i] - max_l)) / z;
        if (p < 0.0) p = 0.0;
        if (p > 1.0) p = 1.0;
        out[i].id = ids[i];
        out[i].logit = vals[i];
        out[i].prob = (float)p;
    }
    return nt;
}

static void sv_maybe_emit_step_telemetry(Server *sv, int32_t sampled_tok, int active_channel,
                                         int *last_pos, int *last_has_ds, int *last_ds_acc) {
    if (INK_LIKELY(ink_atomic_load(&sv->telemetry_clients) == 0)) {
        if (INK_UNLIKELY(sv->sess_telem_enabled)) {
            ink_set_telemetry_enabled(sv->sess, 0, 4);
            sv->sess_telem_enabled = 0;
            sv->sess_telem_stride = 4;
        }
        return;
    }
    sv_sync_telemetry_state(sv);
    InkTelemetrySample ts;
    if (!ink_get_last_telemetry(sv->sess, &ts)) return;
    int is_new = (ts.step_pos != *last_pos) ||
                 (ts.dspark_has_sample && (!(*last_has_ds) || ts.dspark_accepted_count != *last_ds_acc));
    if (!is_new) return;
    double now_s = now_sec();
    if (!telem_any_ready(sv, now_s)) return;

    ts.active_channel = active_channel;
    char tok_piece[128];
    size_t tok_piece_len = telem_decode_piece(sv->sess, sampled_tok, tok_piece, sizeof tok_piece);

    TelemLogitCand top8[8];
    double entropy_bits = 0.0;
    const float *logits = ink_logits(sv->sess);
    int n_vocab = ink_vocab_unpadded(sv->sess);
    int n_top = (logits && n_vocab > 0) ? compute_logits_top8(logits, n_vocab, top8, &entropy_bits) : 0;

    Buf b = {0};
    if (buf_reserve(&b, 2048)) return;
    uint64_t seq = telem_next_seq(sv);
    char hdr[320];
    snprintf(hdr, sizeof hdr,
             "{\"schema_version\":1,\"kind\":\"step\",\"seq\":%llu,\"ts_ms\":%lld,\"req_seq\":%d,"
             "\"step_pos\":%d,\"token_id\":%d,\"token_piece\":\"",
             (unsigned long long)seq, (long long)now_epoch_ms(), sv->req_seq,
             ts.step_pos, (int)sampled_tok);
    buf_adds(&b, hdr);
    buf_add_json_escaped_utf8_safe(&b, tok_piece, tok_piece_len);
    char mid[192];
    snprintf(mid, sizeof mid,
             "\",\"active_channel\":\"%s\",\"slot_count\":%d,\"loop_count\":%d,\"slot_delta_norms\":[",
             telem_channel_name(ts.active_channel), ts.slot_count, ts.loop_count);
    buf_adds(&b, mid);
    int sc = ts.slot_count;
    if (sc < 0) sc = 0;
    if (sc > 64) sc = 64;
    for (int i = 0; i < sc; i++) {
        char num[32];
        float v = isfinite(ts.slot_delta_norms[i]) ? ts.slot_delta_norms[i] : 0.0f;
        snprintf(num, sizeof num, "%s%.4f", i ? "," : "", (double)v);
        buf_adds(&b, num);
    }
    buf_adds(&b, "],\"moe_sample\":");
    if (ts.moe_has_sample && ts.moe_k > 0) {
        int mk = ts.moe_k > 16 ? 16 : ts.moe_k;
        char mh[96];
        snprintf(mh, sizeof mh, "{\"slot\":%d,\"pass\":%d,\"expert_ids\":[", ts.moe_slot, ts.moe_pass);
        buf_adds(&b, mh);
        for (int k = 0; k < mk; k++) {
            char num[24];
            snprintf(num, sizeof num, "%s%d", k ? "," : "", (int)ts.moe_expert_ids[k]);
            buf_adds(&b, num);
        }
        buf_adds(&b, "],\"expert_weights\":[");
        for (int k = 0; k < mk; k++) {
            char num[32];
            float w = isfinite(ts.moe_expert_weights[k]) ? ts.moe_expert_weights[k] : 0.0f;
            snprintf(num, sizeof num, "%s%.5f", k ? "," : "", (double)w);
            buf_adds(&b, num);
        }
        buf_adds(&b, "]}");
    } else {
        buf_adds(&b, "null");
    }

    buf_adds(&b, ",\"dspark_step\":");
    if (ts.dspark_has_sample) {
        int dc = ts.dspark_drafted_count;
        if (dc < 0) dc = 0;
        if (dc > 8) dc = 8;
        buf_adds(&b, "{\"drafted_ids\":[");
        for (int k = 0; k < dc; k++) {
            char num[24];
            snprintf(num, sizeof num, "%s%d", k ? "," : "", (int)ts.dspark_drafted_ids[k]);
            buf_adds(&b, num);
        }
        char dtail[160];
        snprintf(dtail, sizeof dtail,
                 "],\"accepted_count\":%d,\"draft_ms\":%.3f,\"verify_ms\":%.3f}",
                 ts.dspark_accepted_count, ts.dspark_draft_ms, ts.dspark_verify_ms);
        buf_adds(&b, dtail);
    } else {
        buf_adds(&b, "null");
    }

    buf_adds(&b, ",\"logits_top_k\":");
    if (n_top > 0) {
        char lh[96];
        snprintf(lh, sizeof lh, "{\"entropy_bits\":%.5f,\"candidates\":[", entropy_bits);
        buf_adds(&b, lh);
        for (int k = 0; k < n_top; k++) {
            char cp[96];
            size_t cplen = telem_decode_piece(sv->sess, top8[k].id, cp, sizeof cp);
            char c0[64];
            snprintf(c0, sizeof c0, "%s{\"token_id\":%d,\"piece\":\"", k ? "," : "", (int)top8[k].id);
            buf_adds(&b, c0);
            buf_add_json_escaped_utf8_safe(&b, cp, cplen);
            char c1[128];
            snprintf(c1, sizeof c1, "\",\"logit\":%.4f,\"prob\":%.6f,\"chosen\":%s}",
                     (double)top8[k].logit, (double)top8[k].prob,
                     top8[k].id == sampled_tok ? "true" : "false");
            buf_adds(&b, c1);
        }
        buf_adds(&b, "]}");
    } else {
        buf_adds(&b, "null");
    }

    char ku[256];
    snprintf(ku, sizeof ku,
             ",\"kernel_us\":{\"embed_us\":%.2f,\"attn_us\":%.2f,\"moe_router_us\":%.2f,"
             "\"moe_ffn_us\":%.2f,\"lm_head_us\":%.2f,\"dspark_us\":%.2f,\"total_us\":%.2f}}",
             ts.kernel_embed_us, ts.kernel_attn_us, ts.kernel_moe_router_us,
             ts.kernel_moe_ffn_us, ts.kernel_lm_head_us, ts.kernel_dspark_us, ts.kernel_total_us);
    buf_adds(&b, ku);

    if (b.data && b.len > 0) {
        telem_broadcast_frame(sv, b.data, b.len, 0, now_s);
        *last_pos = ts.step_pos;
        *last_has_ds = ts.dspark_has_sample;
        *last_ds_acc = ts.dspark_accepted_count;
    }
    buf_free(&b);
}

static void parse_telemetry_query(const char *q, int *stride_out, int *max_hz_out, int *sse_out) {
    int stride = 4;
    int max_hz = 20;
    int sse = 0;
    if (q && q[0]) {
        const char *p = q;
        while (*p) {
            const char *amp = strchr(p, '&');
            size_t len = amp ? (size_t)(amp - p) : strlen(p);
            if (len > 7 && strncmp(p, "stride=", 7) == 0) {
                stride = atoi(p + 7);
            } else if (len > 7 && strncmp(p, "max_hz=", 7) == 0) {
                max_hz = atoi(p + 7);
            } else if (len >= 10 && strncmp(p, "format=sse", 10) == 0) {
                sse = 1;
            }
            if (!amp) break;
            p = amp + 1;
        }
    }
    if (stride < 1) stride = 1;
    if (stride > 64) stride = 64;
    if (max_hz < 1) max_hz = 1;
    if (max_hz > 60) max_hz = 60;
    *stride_out = stride;
    *max_hz_out = max_hz;
    *sse_out = sse;
}

static void telem_recompute_locked(Server *sv) {
    int active = 0;
    int min_stride = 64;
    for (int i = 0; i < TELEM_MAX_CLIENTS; i++) {
        if (sv->telem_subs[i]) {
            active++;
            if (sv->telem_subs[i]->stride < min_stride) min_stride = sv->telem_subs[i]->stride;
        }
    }
    if (active == 0) min_stride = 4;
    ink_atomic_store(&sv->telemetry_stride, min_stride);
    ink_atomic_store(&sv->telemetry_clients, active);
}

static int handle_telemetry_stream(Server *sv, int cfd, const char *query, const char *origin) {
    if (!sock_peer_is_loopback(cfd)) {
        const char *fb = "{\"error\":{\"message\":\"telemetry stream is loopback-only\",\"type\":\"permission_error\"}}";
        send_http_json(cfd, 403, "Forbidden", NULL, fb, strlen(fb));
        return 0;
    }
    int stride = 4, max_hz = 20, sse_fmt = 0;
    parse_telemetry_query(query, &stride, &max_hz, &sse_fmt);

    TelemetrySub *sub = (TelemetrySub *)calloc(1, sizeof *sub);
    if (!sub) {
        const char *om = "{\"error\":{\"message\":\"out of memory\"}}";
        send_http_json(cfd, 500, "Internal Server Error", origin, om, strlen(om));
        return 0;
    }
    sub->fd = cfd;
    sub->stride = stride;
    sub->max_hz = max_hz;
    sub->sse_format = sse_fmt;
    sub->min_interval_s = 1.0 / (double)max_hz;

    int slot = -1;
    ink_mutex_lock(&sv->telem_mu);
    for (int i = 0; i < TELEM_MAX_CLIENTS; i++) {
        if (!sv->telem_subs[i]) {
            sv->telem_subs[i] = sub;
            slot = i;
            break;
        }
    }
    if (slot >= 0) telem_recompute_locked(sv);
    ink_mutex_unlock(&sv->telem_mu);

    if (slot < 0) {
        free(sub);
        const char *rl = "{\"error\":{\"message\":\"too many telemetry subscribers (max 2)\",\"type\":\"rate_limit_error\"}}";
        send_http_json(cfd, 429, "Too Many Requests", origin, rl, strlen(rl));
        return 0;
    }

    /* Send HTTP streaming headers. */
    char hdr[1024];
    const char *ctype = sse_fmt ? "text/event-stream; charset=utf-8" : "application/x-ndjson; charset=utf-8";
    int hn;
    if (origin && origin[0]) {
        hn = snprintf(hdr, sizeof hdr,
                      "HTTP/1.1 200 OK\r\n"
                      "Content-Type: %s\r\n"
                      "Cache-Control: no-cache\r\n"
                      "X-Content-Type-Options: nosniff\r\n"
                      "Connection: close\r\n"
                      "Access-Control-Allow-Origin: %s\r\n"
                      "Vary: Origin\r\n"
                      "\r\n",
                      ctype, origin);
    } else {
        hn = snprintf(hdr, sizeof hdr,
                      "HTTP/1.1 200 OK\r\n"
                      "Content-Type: %s\r\n"
                      "Cache-Control: no-cache\r\n"
                      "X-Content-Type-Options: nosniff\r\n"
                      "Connection: close\r\n"
                      "\r\n",
                      ctype);
    }
    int ok = (hn > 0 && (size_t)hn < sizeof hdr && send_all(cfd, hdr, (size_t)hn) == 0);

    /* Immediately emit the initial "kind": "header" frame with real InkMemoryBudget & InkHParams topology. */
    if (ok) {
        const InkMemoryBudget *mb = sv->sess ? ink_memory_budget(sv->sess) : NULL;
        const InkHParams *hp = sv->sess ? ink_hparams(sv->sess) : NULL;
        const char *mid = (sv->model_id && sv->model_id[0]) ? sv->model_id : "inkling-2-mini";
        Buf hb = {0};
        if (sse_fmt) buf_adds(&hb, "data: ");
        char h0[256];
        snprintf(h0, sizeof h0,
                 "{\"schema_version\":1,\"kind\":\"header\",\"seq\":0,\"ts_ms\":%lld,\"engine\":\"%s\",\"model_id\":\"",
                 (long long)now_epoch_ms(), sv->engine ? sv->engine : "psionic");
        buf_adds(&hb, h0);
        buf_add_json_escaped(&hb, mid, strlen(mid));
        char h1[512];
        snprintf(h1, sizeof h1,
                 "\",\"stride\":%d,\"max_hz\":%d,\"memory_budget\":{"
                 "\"device_ram_mb\":%lld,\"os_reserve_mb\":%lld,\"weights_mb\":%lld,"
                 "\"kv_cache_mb\":%lld,\"scratchpad_mb\":%lld,\"total_mb\":%lld,"
                 "\"headroom_mb\":%lld,\"max_context_len\":%lld,\"full_slots\":%d,\"swa_slots\":%d},\"topology\":{",
                 stride, max_hz,
                 (long long)(mb ? mb->device_ram_mb : 0),
                 (long long)(mb ? mb->os_reserve_mb : 0),
                 (long long)(mb ? mb->weights_mb : 0),
                 (long long)(mb ? mb->kv_cache_mb : 0),
                 (long long)(mb ? mb->scratchpad_mb : 0),
                 (long long)(mb ? mb->total_mb : 0),
                 (long long)(mb ? mb->headroom_mb : 0),
                 (long long)(mb ? mb->max_context_len : sv->max_ctx),
                 mb ? mb->full_slots : 0,
                 mb ? mb->swa_slots : 0);
        buf_adds(&hb, h1);
        char h2[320];
        snprintf(h2, sizeof h2,
                 "\"n_phys\":%lld,\"n_slot\":%lld,\"loop_start\":%lld,\"loop_end\":%lld,"
                 "\"loop_count\":%lld,\"n_expert\":%lld,\"n_expert_used\":%lld,\"swa\":%lld,\"is_swa\":[",
                 (long long)(hp ? hp->n_phys : 0),
                 (long long)(hp ? hp->n_slot : 0),
                 (long long)(hp ? hp->loop_start : 0),
                 (long long)(hp ? hp->loop_end : 0),
                 (long long)(hp ? hp->loop_count : 0),
                 (long long)(hp ? hp->n_expert : 0),
                 (long long)(hp ? hp->n_expert_used : 0),
                 (long long)(hp ? hp->swa : 0));
        buf_adds(&hb, h2);
        int np = hp ? (int)hp->n_phys : 0;
        if (np > 64) np = 64;
        for (int i = 0; i < np; i++) {
            buf_adds(&hb, i ? (hp->is_swa[i] ? ",1" : ",0") : (hp->is_swa[i] ? "1" : "0"));
        }
        buf_adds(&hb, sse_fmt ? "]}}\n\n" : "]}}\n");
        if (!hb.data || send_all(cfd, hb.data, hb.len) != 0) ok = 0;
        buf_free(&hb);
    }

    if (ok) {
        sock_set_nonblocking(cfd, 1);
        char pending[TELEM_FRAME_MAX + 16];
        size_t pend_len = 0, pend_off = 0;
        while (!g_stop) {
            if (pend_off < pend_len) {
                ssize_t w = sock_send(cfd, pending + pend_off, pend_len - pend_off);
                if (w > 0) {
                    pend_off += (size_t)w;
                    if (pend_off == pend_len) { pend_off = pend_len = 0; }
                    continue;
                }
                if (w == 0) break;
                if (sock_interrupted()) continue;
                if (!sock_would_block()) break;
                int can_w = 0, gone = 0;
                (void)sock_poll_rw(cfd, 1, 50, &can_w, &gone);
                if (gone) break;
                continue;
            }
            ink_mutex_lock(&sv->telem_mu);
            if (sub->count == 0 && !g_stop) {
                ink_cond_timedwait_ms(&sv->telem_cv, &sv->telem_mu, 50);
            }
            if (sub->count > 0) {
                size_t flen = sub->lens[sub->head];
                if (flen > TELEM_FRAME_MAX) flen = TELEM_FRAME_MAX;
                if (sub->sse_format) {
                    memcpy(pending, "data: ", 6);
                    memcpy(pending + 6, sub->frames[sub->head], flen);
                    pending[6 + flen] = '\n';
                    pending[7 + flen] = '\n';
                    pend_len = 8 + flen;
                } else {
                    memcpy(pending, sub->frames[sub->head], flen);
                    pending[flen] = '\n';
                    pend_len = flen + 1;
                }
                pend_off = 0;
                sub->head = (sub->head + 1) % TELEM_RING_CAP;
                sub->count--;
            }
            ink_mutex_unlock(&sv->telem_mu);
            if (pend_len == 0) {
                int gone = 0;
                (void)sock_poll_rw(cfd, 0, 0, NULL, &gone);
                if (gone) break;
            }
        }
    }

    ink_mutex_lock(&sv->telem_mu);
    if (sv->telem_subs[slot] == sub) sv->telem_subs[slot] = NULL;
    telem_recompute_locked(sv);
    ink_mutex_unlock(&sv->telem_mu);
    free(sub);
    return 0;
}

static int vocab_table_build(Server *sv) {
    int n = ink_vocab_unpadded(sv->sess);
    if (n <= 0) return 1;
    sv->n_vocab = n;
    sv->vocab_off = (uint32_t *)calloc((size_t)n, sizeof(uint32_t));
    sv->vocab_len = (uint16_t *)calloc((size_t)n, sizeof(uint16_t));
    sv->vocab_special = (uint8_t *)calloc((size_t)n, sizeof(uint8_t));
    if (!sv->vocab_off || !sv->vocab_len || !sv->vocab_special) return 1;
    Buf pool = {0};
    char tmp[512];
    for (int i = 0; i < n; i++) {
        if (i >= 200000 || ink_is_eog(sv->sess, i)) {
            sv->vocab_special[i] = 1;
            continue;
        }
        int len = ink_decode_piece(sv->sess, i, tmp, (int)sizeof tmp);
        if (len > 0) {
            if (len > 65535) len = 65535;
            sv->vocab_off[i] = (uint32_t)pool.len;
            sv->vocab_len[i] = (uint16_t)len;
            if (buf_append(&pool, tmp, (size_t)len)) { buf_free(&pool); return 1; }
        }
    }
    sv->vocab_pool = pool.data;
    return 0;
}

static void vocab_table_free(Server *sv) {
    free(sv->vocab_pool); sv->vocab_pool = NULL;
    free(sv->vocab_off); sv->vocab_off = NULL;
    free(sv->vocab_len); sv->vocab_len = NULL;
    free(sv->vocab_special); sv->vocab_special = NULL;
    sv->n_vocab = 0;
}

typedef struct { int32_t id; float val; } Cand;

static int cmp_cand_desc(const void *a, const void *b) {
    float va = ((const Cand *)a)->val;
    float vb = ((const Cand *)b)->val;
    return (vb > va) - (vb < va);
}

static uint64_t sv_xorshift64(uint64_t *st) {
    uint64_t x = *st ? *st : 0x9E3779B97F4A7C15ULL;
    x ^= x << 13;
    x ^= x >> 7;
    x ^= x << 17;
    *st = x;
    return x;
}

static int js_tok_allowed(const Server *sv, const coax_t_JsSchema *sc, const coax_t_JsState *st,
                          int32_t tok, int can_fin, coax_t_JsState *next_out) {
    if (tok == sv->tok_end_msg || tok == sv->tok_eog || ink_is_eog(sv->sess, tok)) {
        if (!can_fin) return 0;
        if (next_out) *next_out = *st;
        return 1;
    }
    if (tok < 0 || tok >= sv->n_vocab || sv->vocab_special[tok]) return 0;
    uint16_t len = sv->vocab_len[tok];
    if (len == 0) return 0;
    coax_t_JsState trial = *st;
    coax_v_t_JsSchema scv = { (coax_t_JsSchema *)sc, 1 };
    coax_v_t_JsState stv = { &trial, 1 };
    coax_string piece = { sv->vocab_pool + sv->vocab_off[tok], (int64_t)len };
    if (ink_js_step(scv, stv, piece) == 1) {
        if (next_out) *next_out = trial;
        return 1;
    }
    return 0;
}

static int32_t js_sample_constrained(Server *sv, const coax_t_JsSchema *sc, coax_t_JsState *st,
                                     const InkSampleParams *sp) {
    coax_v_t_JsSchema scv = { (coax_t_JsSchema *)sc, 1 };
    coax_v_t_JsState stv = { st, 1 };
    if (ink_js_is_done(stv) == 1) {
        return (sv->tok_end_msg >= 0) ? sv->tok_end_msg : sv->tok_eog;
    }
    int can_fin = (ink_js_can_finish(scv, stv) == 1);
    const float *logits = ink_logits(sv->sess);
    int n = sv->n_vocab;
    if (!logits || n <= 0) return -1;

    float temp = sp ? sp->temperature : 0.0f;
    if (temp <= 1e-6f) {
        /* Fast path 1: check unconstrained argmax first (zero heap/sort). */
        int32_t argmax = 0;
        float best_v = logits[0];
        for (int i = 1; i < n; i++) {
            if (logits[i] > best_v) { best_v = logits[i]; argmax = i; }
        }
        coax_t_JsState next_st;
        if (js_tok_allowed(sv, sc, st, argmax, can_fin, &next_st)) {
            *st = next_st;
            return argmax;
        }
        /* Fast path 2: top-64 logits pass. */
        enum { KFAST = 64 };
        Cand top[KFAST];
        int nt = 0;
        float min_v = -1e30f;
        int min_idx = 0;
        for (int i = 0; i < n; i++) {
            float v = logits[i];
            if (nt < KFAST) {
                top[nt] = (Cand){ i, v };
                if (nt == 0 || v < min_v) { min_v = v; min_idx = nt; }
                nt++;
            } else if (v > min_v) {
                top[min_idx] = (Cand){ i, v };
                min_v = top[0].val; min_idx = 0;
                for (int j = 1; j < KFAST; j++) {
                    if (top[j].val < min_v) { min_v = top[j].val; min_idx = j; }
                }
            }
        }
        qsort(top, (size_t)nt, sizeof(Cand), cmp_cand_desc);
        for (int j = 0; j < nt; j++) {
            if (js_tok_allowed(sv, sc, st, top[j].id, can_fin, &next_st)) {
                *st = next_st;
                return top[j].id;
            }
        }
        /* Exact full-vocab fallback: guaranteed to find the highest-logit schema-valid token. */
        int32_t win = -1;
        float win_v = -1e30f;
        coax_t_JsState win_st;
        for (int i = 0; i < n; i++) {
            float v = logits[i];
            if (win >= 0 && v <= win_v) continue;
            if (js_tok_allowed(sv, sc, st, i, can_fin, &next_st)) {
                win = i; win_v = v; win_st = next_st;
            }
        }
        if (win >= 0) { *st = win_st; return win; }
        return sv->tok_eog;
    }

    /* Stochastic sampling: top-K filtered by schema, then temperature + top_p. */
    int K = (sp && sp->top_k > 64) ? sp->top_k : 128;
    if (K > 256) K = 256;
    Cand top[256];
    int nt = 0;
    float min_v = -1e30f;
    int min_idx = 0;
    for (int i = 0; i < n; i++) {
        float v = logits[i];
        if (nt < K) {
            top[nt] = (Cand){ i, v };
            if (nt == 0 || v < min_v) { min_v = v; min_idx = nt; }
            nt++;
        } else if (v > min_v) {
            top[min_idx] = (Cand){ i, v };
            min_v = top[0].val; min_idx = 0;
            for (int j = 1; j < K; j++) {
                if (top[j].val < min_v) { min_v = top[j].val; min_idx = j; }
            }
        }
    }
    qsort(top, (size_t)nt, sizeof(Cand), cmp_cand_desc);
    Cand valid[256];
    int nv = 0;
    for (int j = 0; j < nt; j++) {
        if (js_tok_allowed(sv, sc, st, top[j].id, can_fin, NULL)) {
            valid[nv++] = top[j];
        }
    }
    coax_t_JsState next_st;
    if (nv == 0) {
        int32_t win = -1;
        float win_v = -1e30f;
        coax_t_JsState win_st;
        for (int i = 0; i < n; i++) {
            float v = logits[i];
            if (win >= 0 && v <= win_v) continue;
            if (js_tok_allowed(sv, sc, st, i, can_fin, &next_st)) {
                win = i; win_v = v; win_st = next_st;
            }
        }
        if (win >= 0) { *st = win_st; return win; }
        return sv->tok_eog;
    }
    float max_l = valid[0].val;
    float probs[256];
    float sum = 0.0f;
    for (int j = 0; j < nv; j++) {
        probs[j] = expf((valid[j].val - max_l) / temp);
        sum += probs[j];
    }
    float top_p = (sp && sp->top_p > 0.0f && sp->top_p < 1.0f) ? sp->top_p : 1.0f;
    float cum = 0.0f;
    int cut = nv;
    for (int j = 0; j < nv; j++) {
        probs[j] /= sum;
        cum += probs[j];
        if (cum >= top_p) { cut = j + 1; break; }
    }
    float csum = 0.0f;
    for (int j = 0; j < cut; j++) csum += probs[j];
    float u = (float)((sv_xorshift64(&sv->rng) >> 11) * (1.0 / 9007199254740992.0)) * csum;
    float acc = 0.0f;
    int chosen = cut - 1;
    for (int j = 0; j < cut; j++) {
        acc += probs[j];
        if (acc >= u) { chosen = j; break; }
    }
    int32_t tok = valid[chosen].id;
    if (js_tok_allowed(sv, sc, st, tok, can_fin, &next_st)) *st = next_st;
    return tok;
}

static int32_t js_sample_no_eog(Server *sv, const InkSampleParams *sp, int prefer_text) {
    int32_t tok = ink_sample(sv->sess, sp, &sv->rng);
    if (tok >= 0 && tok != sv->tok_eog && !ink_is_eog(sv->sess, tok)) return tok;
    if (prefer_text && sv->tok_text >= 0) return sv->tok_text;
    const float *logits = ink_logits(sv->sess);
    int n = sv->n_vocab;
    if (!logits || n <= 0) return tok;
    int32_t best = -1;
    float best_v = -1e30f;
    for (int i = 0; i < n; i++) {
        if (i == sv->tok_eog || ink_is_eog(sv->sess, i)) continue;
        if (best < 0 || logits[i] > best_v) { best = i; best_v = logits[i]; }
    }
    return best >= 0 ? best : tok;
}

static void parse_invoked_tool_json(const char *s, size_t n, const Buf *hdr_name, Buf *out_name, Buf *out_args) {
    JScan j = { s, n, 0 };
    j_ws(&j);
    if (j.pos < j.len && j.s[j.pos] == '{') {
        j.pos++;
        j_ws(&j);
        while (j.pos < j.len && j.s[j.pos] != '}') {
            Buf k = {0};
            if (j_string(&j, &k)) { buf_free(&k); break; }
            j_ws(&j);
            if (j.pos >= j.len || j.s[j.pos] != ':') { buf_free(&k); break; }
            j.pos++;
            const char *ks = k.data ? k.data : "";
            if (!strcmp(ks, "name")) {
                out_name->len = 0;
                j_string(&j, out_name);
            } else if (!strcmp(ks, "args") || !strcmp(ks, "arguments")) {
                out_args->len = 0;
                j_ws(&j);
                if (j.pos < j.len && j.s[j.pos] == '"') j_string(&j, out_args);
                else j_raw_value(&j, out_args);
            } else {
                j_skip(&j);
            }
            buf_free(&k);
            j_ws(&j);
            if (j.pos < j.len && j.s[j.pos] == ',') j.pos++;
        }
    }
    if (out_name->len == 0 && hdr_name && hdr_name->len > 0) {
        buf_append(out_name, hdr_name->data, hdr_name->len);
    }
    if (out_args->len == 0) buf_adds(out_args, "{}");
}

static void parse_invoked_tool_text(const char *s, size_t n, const Buf *hdr_name, Buf *out_name, Buf *out_args) {
    size_t i = 0;
    while (i < n && (s[i] == ' ' || s[i] == '\t' || s[i] == '\r' || s[i] == '\n')) i++;
    if (i < n && s[i] == '{') {
        parse_invoked_tool_json(s, n, hdr_name, out_name, out_args);
        return;
    }
    if (hdr_name && hdr_name->len > 0) buf_append(out_name, hdr_name->data, hdr_name->len);
    buf_adds(out_args, "{\"text\":\"");
    if (n > 0) buf_add_json_escaped(out_args, s, n);
    buf_adds(out_args, "\"}");
}

/* Detect degenerate periodic repetition inside <|content_thinking|>: returns period p in [8..64]
   when the trailing tokens repeat identically (3x for p>=24, 4x for p<24, at least 32 tokens). */
static int detect_thinking_loop(const int32_t *toks, int start, int end) {
    int len = end - start;
    if (len < 64) return 0;
    for (int p = 8; p <= 64; p++) {
        int reps = (p >= 24) ? 3 : 4;
        if (reps * p < 32 || len < reps * p) continue;
        const int32_t *tail = toks + (end - p);
        int ok = 1;
        for (int k = 1; k < reps; k++) {
            if (memcmp(tail, toks + (end - (k + 1) * p), (size_t)p * sizeof(int32_t)) != 0) {
                ok = 0;
                break;
            }
        }
        if (ok) return p;
    }
    return 0;
}

/* Secondary higher-threshold loop detector for text (channel 2) and tool JSON/text (channel 3/4).
   Requires a 1,024-token grace window inside the channel so structured code/tables never false-trigger. */
static int detect_output_loop(const int32_t *toks, int start, int end) {
    int len = end - start;
    if (len < 1024) return 0;
    for (int p = 4; p <= 128; p++) {
        int reps = (p >= 24) ? 12 : 16;
        if (reps * p < 96 || len < reps * p) continue;
        const int32_t *tail = toks + (end - p);
        int ok = 1;
        for (int k = 1; k < reps; k++) {
            if (memcmp(tail, toks + (end - (k + 1) * p), (size_t)p * sizeof(int32_t)) != 0) {
                ok = 0;
                break;
            }
        }
        if (ok) return p;
    }
    return 0;
}

static int emit_chat_tool_call(int fd, int chunked, int64_t created, const char *model, int idx,
                               const char *id, const char *name, size_t name_len,
                               const char *args, size_t args_len) {
    Buf ev = {0};
    char head[256];
    snprintf(head, sizeof head,
             "{\"id\":\"chatcmpl-psionic\",\"object\":\"chat.completion.chunk\",\"created\":%lld,\"model\":\"",
             (long long)created);
    buf_adds(&ev, head);
    buf_add_json_escaped(&ev, model, strlen(model));
    char mid[160];
    snprintf(mid, sizeof mid,
             "\",\"choices\":[{\"index\":0,\"delta\":{\"tool_calls\":[{\"index\":%d,\"id\":\"%s\",\"type\":\"function\",\"function\":{\"name\":\"",
             idx, id);
    buf_adds(&ev, mid);
    buf_add_json_escaped(&ev, name, name_len);
    buf_adds(&ev, "\",\"arguments\":\"");
    buf_add_json_escaped(&ev, args, args_len);
    buf_adds(&ev, "\"}}]},\"finish_reason\":null}]}");
    int rc = send_sse_event_ex(fd, chunked, NULL, ev.data, ev.len);
    buf_free(&ev);
    return rc;
}

static size_t json_escape_stack(char *dst, size_t cap, const char *s, size_t n) {
    size_t p = 0;
    for (size_t i = 0; i < n; i++) {
        unsigned char c = (unsigned char)s[i];
        if (c == '"' || c == '\\' || c == '\n' || c == '\r' || c == '\t') {
            if (p + 2 > cap) return (size_t)-1;
            dst[p++] = '\\';
            dst[p++] = (c == '\n') ? 'n' : (c == '\r') ? 'r' : (c == '\t') ? 't' : (char)c;
        } else if (c < 0x20) {
            if (p + 6 > cap) return (size_t)-1;
            static const char hex[] = "0123456789abcdef";
            dst[p++] = '\\'; dst[p++] = 'u'; dst[p++] = '0'; dst[p++] = '0';
            dst[p++] = hex[(c >> 4) & 0xf]; dst[p++] = hex[c & 0xf];
        } else {
            if (p + 1 > cap) return (size_t)-1;
            dst[p++] = (char)c;
        }
    }
    return p;
}

/* Incremental OpenAI delta.tool_calls arguments chunk (zero-malloc stack fast path). */
static int emit_chat_tool_call_args_delta(int fd, int chunked, int64_t created, const char *model,
                                          int idx, const char *args_delta, size_t delta_len) {
    if (delta_len == 0) return 0;
    size_t mlen = strlen(model);
    if (delta_len <= 256 && mlen <= 128) {
        char stack[2048];
        int h = snprintf(stack, sizeof stack,
                         "data: {\"id\":\"chatcmpl-psionic\",\"object\":\"chat.completion.chunk\",\"created\":%lld,\"model\":\"",
                         (long long)created);
        if (h > 0 && (size_t)h < sizeof stack) {
            size_t pos = (size_t)h;
            size_t em = json_escape_stack(stack + pos, sizeof stack - pos, model, mlen);
            if (em != (size_t)-1) {
                pos += em;
                int m = snprintf(stack + pos, sizeof stack - pos,
                                 "\",\"choices\":[{\"index\":0,\"delta\":{\"tool_calls\":[{\"index\":%d,\"function\":{\"arguments\":\"",
                                 idx);
                if (m > 0 && pos + (size_t)m + 64 < sizeof stack) {
                    pos += (size_t)m;
                    size_t es = json_escape_stack(stack + pos, sizeof stack - pos - 40, args_delta, delta_len);
                    if (es != (size_t)-1) {
                        pos += es;
                        static const char tail[] = "\"}}]},\"finish_reason\":null}]}\n\n";
                        memcpy(stack + pos, tail, sizeof tail - 1);
                        pos += sizeof tail - 1;
                        return send_sse_raw(fd, chunked, stack, pos);
                    }
                }
            }
        }
    }
    Buf ev = {0};
    char head[256];
    snprintf(head, sizeof head,
             "{\"id\":\"chatcmpl-psionic\",\"object\":\"chat.completion.chunk\",\"created\":%lld,\"model\":\"",
             (long long)created);
    buf_adds(&ev, head);
    buf_add_json_escaped(&ev, model, mlen);
    char mid[128];
    snprintf(mid, sizeof mid,
             "\",\"choices\":[{\"index\":0,\"delta\":{\"tool_calls\":[{\"index\":%d,\"function\":{\"arguments\":\"",
             idx);
    buf_adds(&ev, mid);
    buf_add_json_escaped(&ev, args_delta, delta_len);
    buf_adds(&ev, "\"}}]},\"finish_reason\":null}]}");
    int rc = send_sse_event_ex(fd, chunked, NULL, ev.data, ev.len);
    buf_free(&ev);
    return rc;
}

/* Incremental streaming parser for Inkling channel-3 {"name":"<fn>","args":{...}} tool JSON.
   Emits the tool call header immediately once name is known and streams UTF-8-complete argument
   deltas live as tokens generate, instead of buffering the entire call until <|end_message|>. */
typedef struct {
    int    active;
    int    header_sent;
    int    in_args;
    int    args_done;
    int    args_is_obj;
    int    depth;
    int    in_str;
    int    esc;
    size_t scan_pos;
    size_t args_sent_pos;
    char   id[64];
    Buf    name;
} StreamTc;

static void stream_tc_reset(StreamTc *st) {
    buf_free(&st->name);
    memset(st, 0, sizeof *st);
}

static int stream_tc_pump(StreamTc *st, const Buf *tj, const Buf *hdr_name,
                          int fd, int chunked, int64_t created, const char *model,
                          int idx, int req_seq, int flush_all) {
    if (!st->active || !tj->data || tj->len == 0) return 0;
    const char *s = tj->data;
    size_t n = tj->len;

    /* Walk top-level keys of the outer JSON object so nested string literals never false-match. */
    if (!st->header_sent || (!st->in_args && !st->args_done)) {
        JScan j = { s, n, 0 };
        j_ws(&j);
        if (j.pos >= j.len || j.s[j.pos] != '{') return 0;
        j.pos++;
        Buf parsed_name = {0};
        size_t args_pos = (size_t)-1;
        int saw_name_key = 0;
        while (j.pos < j.len) {
            j_ws(&j);
            if (j.pos >= j.len || j.s[j.pos] == '}') break;
            Buf k = {0};
            if (j_string(&j, &k) != 0) { buf_free(&k); break; }
            j_ws(&j);
            if (j.pos >= j.len || j.s[j.pos] != ':') { buf_free(&k); break; }
            j.pos++;
            j_ws(&j);
            const char *ks = k.data ? k.data : "";
            if (!strcmp(ks, "name")) {
                saw_name_key = 1;
                parsed_name.len = 0;
                if (j_string(&j, &parsed_name) != 0) { parsed_name.len = 0; buf_free(&k); break; }
            } else if (!strcmp(ks, "args") || !strcmp(ks, "arguments")) {
                if (j.pos < j.len) args_pos = j.pos;
                buf_free(&k);
                /* Once args starts, stop top-level walk if we either have name or want to stream args. */
                if (parsed_name.len > 0 || (hdr_name && hdr_name->len > 0 && !saw_name_key)) break;
                if (j_skip(&j) != 0) break;
                j_ws(&j);
                if (j.pos < j.len && j.s[j.pos] == ',') j.pos++;
                continue;
            } else {
                if (j_skip(&j) != 0) { buf_free(&k); break; }
            }
            buf_free(&k);
            j_ws(&j);
            if (j.pos < j.len && j.s[j.pos] == ',') j.pos++;
        }

        if (!st->header_sent) {
            const char *np = NULL;
            size_t nl = 0;
            if (parsed_name.len > 0) {
                np = parsed_name.data;
                nl = parsed_name.len;
            } else if (!saw_name_key && hdr_name && hdr_name->len > 0 && (args_pos != (size_t)-1 || flush_all)) {
                np = hdr_name->data;
                nl = hdr_name->len;
            }
            if (np && nl > 0) {
                snprintf(st->id, sizeof st->id, "call_psionic_%d_%d", req_seq, idx);
                st->name.len = 0;
                buf_append(&st->name, np, nl);
                if (emit_chat_tool_call(fd, chunked, created, model, idx, st->id, st->name.data, st->name.len, "", 0) != 0) {
                    buf_free(&parsed_name);
                    return 1;
                }
                st->header_sent = 1;
            }
        }
        buf_free(&parsed_name);

        if (st->header_sent && !st->in_args && !st->args_done && args_pos != (size_t)-1 && args_pos < n) {
            if (s[args_pos] == '{') {
                st->in_args = 1;
                st->args_is_obj = 1;
                st->depth = 1;
                st->in_str = 0;
                st->esc = 0;
                st->args_sent_pos = args_pos;
                st->scan_pos = args_pos + 1;
            } else {
                return 0; /* non-object args: end-of-channel fallback sends parsed string */
            }
        }
    }

    if (!st->header_sent) return 0;

    if (st->in_args && st->args_is_obj && !st->args_done) {
        while (st->scan_pos < n) {
            char c = s[st->scan_pos++];
            if (st->in_str) {
                if (st->esc) { st->esc = 0; continue; }
                if (c == '\\') { st->esc = 1; continue; }
                if (c == '"') { st->in_str = 0; continue; }
            } else {
                if (c == '"') { st->in_str = 1; continue; }
                if (c == '{') { st->depth++; continue; }
                if (c == '}') {
                    st->depth--;
                    if (st->depth == 0) {
                        st->args_done = 1;
                        break;
                    }
                }
            }
        }
        size_t avail = st->scan_pos - st->args_sent_pos;
        if (avail > 0 && (flush_all || st->args_done || avail >= 48)) {
            size_t send_n = st->args_done ? avail : utf8_complete_prefix((const unsigned char *)(s + st->args_sent_pos), avail);
            if (send_n > 0) {
                if (emit_chat_tool_call_args_delta(fd, chunked, created, model, idx, s + st->args_sent_pos, send_n) != 0) {
                    return 1;
                }
                st->args_sent_pos += send_n;
            }
        }
    }
    return 0;
}

static size_t find_stop_match(const char *s, size_t n, const Req *r, int *found) {
    *found = 0;
    size_t best = n;
    for (int i = 0; i < r->n_stops; i++) {
        size_t sl = r->stops[i].len;
        if (sl == 0 || sl > n) continue;
        const char *st = r->stops[i].data;
        for (size_t p = 0; p + sl <= n && p < best; p++) {
            if (s[p] == st[0] && memcmp(s + p, st, sl) == 0) {
                best = p;
                *found = 1;
                break;
            }
        }
    }
    return best;
}

static int emit_chat_delta(int fd, int chunked, int64_t created, const char *model, int is_thinking, const char *s, size_t n) {
    if (n == 0) return 0;
    size_t mlen = strlen(model);
    // Zero-malloc stack fast path for normal streamed token deltas (1 send_all, 0 heap allocs).
    if (n <= 256 && mlen <= 128) {
        char stack[2048];
        int h = snprintf(stack, sizeof stack,
                         "data: {\"id\":\"chatcmpl-psionic\",\"object\":\"chat.completion.chunk\",\"created\":%lld,\"model\":\"",
                         (long long)created);
        if (h > 0 && (size_t)h < sizeof stack) {
            size_t pos = (size_t)h;
            size_t em = json_escape_stack(stack + pos, sizeof stack - pos, model, mlen);
            if (em != (size_t)-1) {
                pos += em;
                const char *mid = is_thinking
                    ? "\",\"choices\":[{\"index\":0,\"delta\":{\"reasoning_content\":\""
                    : "\",\"choices\":[{\"index\":0,\"delta\":{\"content\":\"";
                size_t midlen = strlen(mid);
                if (pos + midlen + 64 < sizeof stack) {
                    memcpy(stack + pos, mid, midlen); pos += midlen;
                    size_t es = json_escape_stack(stack + pos, sizeof stack - pos - 32, s, n);
                    if (es != (size_t)-1) {
                        pos += es;
                        static const char tail[] = "\"},\"finish_reason\":null}]}\n\n";
                        memcpy(stack + pos, tail, sizeof tail - 1);
                        pos += sizeof tail - 1;
                        return send_sse_raw(fd, chunked, stack, pos);
                    }
                }
            }
        }
    }
    Buf ev = {0};
    char head[256];
    snprintf(head, sizeof head,
             "{\"id\":\"chatcmpl-psionic\",\"object\":\"chat.completion.chunk\",\"created\":%lld,\"model\":\"",
             (long long)created);
    buf_adds(&ev, head);
    buf_add_json_escaped(&ev, model, mlen);
    buf_adds(&ev, "\",\"choices\":[{\"index\":0,\"delta\":{\"");
    buf_adds(&ev, is_thinking ? "reasoning_content" : "content");
    buf_adds(&ev, "\":\"");
    buf_add_json_escaped(&ev, s, n);
    buf_adds(&ev, "\"},\"finish_reason\":null}]}");
    int rc = send_sse_event_ex(fd, chunked, NULL, ev.data, ev.len);
    buf_free(&ev);
    return rc;
}

static int emit_responses_delta(int fd, int chunked, int is_thinking, const char *s, size_t n) {
    if (n == 0) return 0;
    Buf ev = {0};
    const char *etype = is_thinking ? "response.reasoning_summary_text.delta" : "response.output_text.delta";
    buf_adds(&ev, "{\"type\":\"");
    buf_adds(&ev, etype);
    buf_adds(&ev, "\",\"delta\":\"");
    buf_add_json_escaped(&ev, s, n);
    buf_adds(&ev, "\"}");
    int rc = send_sse_event_ex(fd, chunked, etype, ev.data, ev.len);
    buf_free(&ev);
    return rc;
}

static int emit_responses_tool_call(int fd, int chunked, int idx, const char *id,
                                    const char *name, size_t name_len,
                                    const char *args, size_t args_len) {
    Buf ev = {0};
    char head[160];
    snprintf(head, sizeof head, "{\"type\":\"response.output_item.added\",\"output_index\":%d,\"item\":{\"type\":\"function_call\",\"id\":\"fc_%s\",\"call_id\":\"%s\",\"name\":\"", idx, id, id);
    buf_adds(&ev, head);
    buf_add_json_escaped(&ev, name, name_len);
    buf_adds(&ev, "\",\"arguments\":\"\",\"status\":\"in_progress\"}}");
    if (send_sse_event_ex(fd, chunked, "response.output_item.added", ev.data, ev.len) != 0) { buf_free(&ev); return 1; }
    ev.len = 0;

    snprintf(head, sizeof head, "{\"type\":\"response.function_call_arguments.delta\",\"item_id\":\"fc_%s\",\"output_index\":%d,\"delta\":\"", id, idx);
    buf_adds(&ev, head);
    buf_add_json_escaped(&ev, args, args_len);
    buf_adds(&ev, "\"}");
    if (send_sse_event_ex(fd, chunked, "response.function_call_arguments.delta", ev.data, ev.len) != 0) { buf_free(&ev); return 1; }
    ev.len = 0;

    snprintf(head, sizeof head, "{\"type\":\"response.output_item.done\",\"output_index\":%d,\"item\":{\"type\":\"function_call\",\"id\":\"fc_%s\",\"call_id\":\"%s\",\"name\":\"", idx, id, id);
    buf_adds(&ev, head);
    buf_add_json_escaped(&ev, name, name_len);
    buf_adds(&ev, "\",\"arguments\":\"");
    buf_add_json_escaped(&ev, args, args_len);
    buf_adds(&ev, "\",\"status\":\"completed\"}}");
    int rc = send_sse_event_ex(fd, chunked, "response.output_item.done", ev.data, ev.len);
    buf_free(&ev);
    return rc;
}

/* Zero-weight prompt+generation n-gram lookup drafter for lossless speculative decoding.
   Matches trailing L-gram [all_toks[n_all-(L-1)..n_all-1], cur_tok] in recent history
   and extracts up to max_draft non-special continuation tokens. */
static int spec_lookup_draft(const int32_t *all_toks, int n_all, int32_t cur_tok,
                             int32_t *out_drafts, int max_draft, int min_ngram, int min_draft) {
    if (max_draft < min_draft || n_all < min_ngram) return 0;
    if (cur_tok < 0 || cur_tok >= 200000) return 0;
    for (int L = 4; L >= min_ngram; L--) {
        if (n_all < L) continue;
        int lo = n_all - 16384;
        if (lo < L - 1) lo = L - 1;
        for (int pos = n_all - 2; pos >= lo; pos--) {
            if (all_toks[pos] != cur_tok) continue;
            int match = 1;
            for (int k = 1; k < L; k++) {
                if (all_toks[pos - k] != all_toks[n_all - k]) { match = 0; break; }
            }
            if (!match) continue;
            int nd = 0;
            while (nd < max_draft && pos + 1 + nd < n_all) {
                int32_t dt = all_toks[pos + 1 + nd];
                if (dt < 0 || dt >= 200000) break;
                out_drafts[nd++] = dt;
            }
            if (nd >= min_draft) return nd;
        }
    }
    return 0;
}

static int handle_inference(Server *sv, int fd, int is_responses, const char *origin, const char *body, size_t body_len, int keep_alive, int want_chunked_sse) {
    Req r;
    if (parse_request_json(body, body_len, &r) != 0) {
        const char *e = "{\"error\":{\"message\":\"invalid JSON request\",\"type\":\"invalid_request_error\"}}";
        send_http_json_ex(fd, 400, "Bad Request", origin, e, strlen(e), keep_alive);
        req_free(&r);
        return keep_alive;
    }
    if (r.has_unsupported_media) {
        const char *e = "{\"error\":{\"message\":\"Multimodal content (image/audio/video) is not supported by this text-only model\",\"type\":\"invalid_request_error\",\"code\":\"unsupported_media_type\"}}";
        send_http_json_ex(fd, 400, "Bad Request", origin, e, strlen(e), keep_alive);
        req_free(&r);
        return keep_alive;
    }

    int use_js = 0;
    coax_t_JsSchema *js_sc = NULL;
    coax_t_JsState js_st;
    memset(&js_st, 0, sizeof js_st);
    if (r.resp_fmt == 1 || r.resp_fmt == 2) {
        js_sc = (coax_t_JsSchema *)calloc(1, sizeof *js_sc);
        if (!js_sc) {
            const char *e = "{\"error\":{\"message\":\"out of memory\"}}";
            send_http_json(fd, 500, "Internal Server Error", origin, e, strlen(e));
            req_free(&r);
            return 0;
        }
        coax_v_t_JsSchema scv = { js_sc, 1 };
        int64_t ok = 0;
        if (r.resp_fmt == 1) {
            ok = ink_js_init_object(scv);
        } else if (r.resp_schema_json.data && r.resp_schema_json.len > 0) {
            coax_string sjs = { r.resp_schema_json.data, (int64_t)r.resp_schema_json.len };
            ok = ink_js_compile_schema(scv, sjs);
        }
        if (ok != 1 || ink_js_reset(scv, (coax_v_t_JsState){ &js_st, 1 }) != 1) {
            const char *e = "{\"error\":{\"message\":\"invalid or unsupported response_format json_schema\",\"type\":\"invalid_request_error\"}}";
            send_http_json_ex(fd, 400, "Bad Request", origin, e, strlen(e), keep_alive);
            free(js_sc);
            req_free(&r);
            return keep_alive;
        }
        use_js = 1;
    }

    int no_think = (r.has_enable_thinking && !r.enable_thinking) ||
                   (r.effort.data && !strcmp(r.effort.data, "0"));
    int prefill_text_hdr = no_think && r.tools_json.len == 0 && !r.continue_final_message && !use_js;
    Buf prompt = {0};
    format_inkling_prompt(&r, &prompt);
    if (prefill_text_hdr) {
        /* Pre-seed the deterministic 2-token assistant text header in the prompt when thinking
         * and tools are both disabled: avoids wasting 2 decode steps on framing tokens, fixes
         * max_tokens=1 benchmarks (e.g. MMLU-Redux / HELM), and cuts ~2 decode steps from TTFT. */
        buf_adds(&prompt, "<|message_model|><|content_text|>");
    }

    ink_mutex_lock(&sv->state_mu);
    sv->in_flight++;
    sv->last_active = now_sec();
    ink_mutex_unlock(&sv->state_mu);

    ink_mutex_lock(&sv->sess_mu);
    ink_mutex_lock(&sv->state_mu);
    sv->running++;
    ink_mutex_unlock(&sv->state_mu);

    if (sock_disconnected(fd)) {
        ink_mutex_unlock(&sv->sess_mu);
        ink_mutex_lock(&sv->state_mu); sv->running--; sv->in_flight--; sv->last_active = now_sec(); ink_mutex_unlock(&sv->state_mu);
        buf_free(&prompt); free(js_sc); req_free(&r);
        return 0;
    }

    int max_ctx = ink_max_ctx(sv->sess);
    int32_t *toks = (int32_t *)malloc((size_t)(max_ctx + 1) * sizeof(int32_t));
    if (!toks) {
        const char *e = "{\"error\":{\"message\":\"out of memory\"}}";
        send_http_json(fd, 500, "Internal Server Error", origin, e, strlen(e));
        ink_mutex_unlock(&sv->sess_mu);
        ink_mutex_lock(&sv->state_mu); sv->running--; sv->in_flight--; sv->last_active = now_sec(); ink_mutex_unlock(&sv->state_mu);
        buf_free(&prompt); free(js_sc); req_free(&r);
        return 0;
    }
    int n_prompt = ink_encode(sv->sess, prompt.data ? prompt.data : "", prompt.len, toks, max_ctx, 1);
    if (n_prompt <= 0) {
        const char *e = "{\"error\":{\"message\":\"empty prompt\",\"type\":\"invalid_request_error\"}}";
        send_http_json_ex(fd, 400, "Bad Request", origin, e, strlen(e), keep_alive);
        ink_mutex_unlock(&sv->sess_mu);
        ink_mutex_lock(&sv->state_mu); sv->running--; sv->in_flight--; sv->last_active = now_sec(); ink_mutex_unlock(&sv->state_mu);
        free(toks); buf_free(&prompt); free(js_sc); req_free(&r);
        return keep_alive;
    }
    if (n_prompt >= max_ctx - 1) {
        char ebuf[320];
        snprintf(ebuf, sizeof ebuf,
                 "{\"error\":{\"message\":\"This model's maximum context length is %d tokens. However, your messages exceeded the context length.\",\"type\":\"invalid_request_error\",\"code\":\"context_length_exceeded\"}}",
                 max_ctx);
        send_http_json_ex(fd, 400, "Bad Request", origin, ebuf, strlen(ebuf), keep_alive);
        ink_mutex_unlock(&sv->sess_mu);
        ink_mutex_lock(&sv->state_mu); sv->running--; sv->in_flight--; sv->last_active = now_sec(); ink_mutex_unlock(&sv->state_mu);
        free(toks); buf_free(&prompt); free(js_sc); req_free(&r);
        return keep_alive;
    }

    int64_t created = (int64_t)time(NULL);
    const char *def_model = (sv->model_id && sv->model_id[0]) ? sv->model_id : "inkling-2-mini";
    const char *model = (r.model.data && r.model.len) ? r.model.data : def_model;
    sv->req_seq++;
    fprintf(stderr, "[psionic-inkling-serve] req#%d %s stream=%d fmt=%d prompt=%d starting\n",
            sv->req_seq, is_responses ? "/v1/responses" : "/v1/chat/completions", r.stream, r.resp_fmt, n_prompt);
    fflush(stderr);

    int sse_chunked = 0;
    if (r.stream) {
        if (keep_alive && want_chunked_sse) {
            sse_chunked = 1;
        } else {
            keep_alive = 0; /* Legacy SSE closes cleanly at EOF */
        }
        if (send_sse_headers_ex(fd, origin, sse_chunked) != 0) {
            ink_mutex_unlock(&sv->sess_mu);
            ink_mutex_lock(&sv->state_mu); sv->running--; sv->in_flight--; sv->last_active = now_sec(); ink_mutex_unlock(&sv->state_mu);
            free(toks); buf_free(&prompt); free(js_sc); req_free(&r);
            return 0;
        }
    }

    double t0 = now_sec();
    sv_sync_telemetry_state(sv);
    int cached = 0;
    int client_gone = 0;
    if (r.cache_prompt) {
        cached = ink_prefix_restore(sv->sess, toks, n_prompt);
    } else {
        ink_reset(sv->sess);
    }
    /* Pin SWA-backed checkpoints at (1) tool_declare end (shared across all tasks even with
     * different repo AGENTS.md/cwd) and (2) first <|message_user|> (shared across compaction
     * and identical-system tasks). Also checkpoint right before final <|end_message|> so
     * follow-up prompts appending text to the last user message get ~99%+ prefix cache hits! */
    int tool_end = 0;
    int sys_end = 0;
    if (r.cache_prompt && sv->tok_user >= 0) {
        if (r.tools_json.len > 0 && sv->tok_end_msg >= 0 && cached == 0) {
            for (int k = 0; k < n_prompt; k++) {
                if (toks[k] == sv->tok_end_msg) { tool_end = k + 1; break; }
            }
            if (tool_end < 64 || tool_end >= n_prompt) tool_end = 0;
        }
        for (int k = cached; k < n_prompt; k++) {
            if (toks[k] == sv->tok_user) { sys_end = k; break; }
        }
        if (sys_end < 64 || sys_end >= n_prompt || sys_end <= cached) sys_end = 0;
        if (tool_end >= sys_end) tool_end = 0;
    }
    int pre_end = n_prompt;
    if (r.cache_prompt && n_prompt >= 16 && sv->tok_end_msg >= 0 &&
        toks[n_prompt - 1] == sv->tok_end_msg && cached < n_prompt) {
        pre_end = n_prompt - 1;
    }
    int last_ckpt = cached;
    int telem_prefill_emitted = 0;
    for (int i = cached; i < pre_end && !g_stop; ) {
        if (sock_disconnected(fd)) {
            client_gone = 1;
            break;
        }
        int chunk = pre_end - i;
        if (tool_end > 0 && i < tool_end && i + chunk > tool_end) {
            chunk = tool_end - i;
        } else if (sys_end > 0 && i < sys_end && i + chunk > sys_end) {
            chunk = sys_end - i;
        }
        if (chunk > 3072) chunk = 3072;
        int need_logits = (i + chunk == n_prompt);
        int t_on = sv_telemetry_active(sv);
        double t_pre_c0 = t_on ? now_sec() : 0.0;
        if (ink_prefill(sv->sess, toks + i, chunk, need_logits) != 0) {
            if (!r.stream) {
                char ebuf[512];
                snprintf(ebuf, sizeof ebuf, "{\"error\":{\"message\":\"prefill failed: %s\"}}", ink_error(sv->sess));
                send_http_json(fd, 500, "Internal Server Error", origin, ebuf, strlen(ebuf));
            }
            ink_mutex_unlock(&sv->sess_mu);
            ink_mutex_lock(&sv->state_mu); sv->running--; sv->in_flight--; sv->last_active = now_sec(); ink_mutex_unlock(&sv->state_mu);
            free(toks); buf_free(&prompt); free(js_sc); req_free(&r);
            return 0;
        }
        if (t_on || sv_telemetry_active(sv)) {
            InkTelemetryPrefillEvent pev;
            pev.chunk_start = i;
            pev.chunk_len = chunk;
            pev.prefill_b = 3072;
            pev.cached_tokens = cached;
            pev.elapsed_us = t_on ? ((now_sec() - t_pre_c0) * 1e6) : 0.0;
            sv_emit_prefill_telemetry(sv, &pev);
            telem_prefill_emitted = 1;
        }
        i += chunk;
        if (r.cache_prompt && !g_stop && i < n_prompt) {
            if ((tool_end > 0 && i == tool_end) || (sys_end > 0 && i == sys_end)) {
                ink_prefix_save(sv->sess, toks, i, 2);
                last_ckpt = i;
            } else if (i == pre_end) {
                ink_prefix_save(sv->sess, toks, i, 3);
                last_ckpt = i;
            } else if (i - last_ckpt >= 1024) {
                ink_prefix_save(sv->sess, toks, i, 0);
                last_ckpt = i;
            }
        }
        if (r.stream && i < n_prompt) {
            if (send_sse_raw(fd, sse_chunked, ": prefilling\n\n", 14) != 0) {
                client_gone = 1;
                break;
            }
        }
    }
    if (!client_gone && !g_stop && pre_end < n_prompt) {
        sv_sync_telemetry_state(sv);
        int t_on = sv_telemetry_active(sv);
        double t_pre_s0 = t_on ? now_sec() : 0.0;
        if (ink_step(sv->sess, toks[n_prompt - 1], 1) != 0) {
            if (!r.stream) {
                char ebuf[512];
                snprintf(ebuf, sizeof ebuf, "{\"error\":{\"message\":\"prefill step failed: %s\"}}", ink_error(sv->sess));
                send_http_json(fd, 500, "Internal Server Error", origin, ebuf, strlen(ebuf));
            }
            ink_mutex_unlock(&sv->sess_mu);
            ink_mutex_lock(&sv->state_mu); sv->running--; sv->in_flight--; sv->last_active = now_sec(); ink_mutex_unlock(&sv->state_mu);
            free(toks); buf_free(&prompt); free(js_sc); req_free(&r);
            return 0;
        }
        if ((t_on || sv_telemetry_active(sv)) && !telem_prefill_emitted) {
            InkTelemetryPrefillEvent pev;
            pev.chunk_start = pre_end;
            pev.chunk_len = 1;
            pev.prefill_b = 3072;
            pev.cached_tokens = cached;
            pev.elapsed_us = t_on ? ((now_sec() - t_pre_s0) * 1e6) : 0.0;
            sv_emit_prefill_telemetry(sv, &pev);
            telem_prefill_emitted = 1;
        }
    } else if (!client_gone && !g_stop && !telem_prefill_emitted && sv_telemetry_active(sv)) {
        InkTelemetryPrefillEvent pev;
        pev.chunk_start = cached;
        pev.chunk_len = 0;
        pev.prefill_b = 3072;
        pev.cached_tokens = cached;
        pev.elapsed_us = 0.0;
        sv_emit_prefill_telemetry(sv, &pev);
    }
    if (client_gone) {
        fprintf(stderr, "[psionic-inkling-serve] req#%d aborted during prefill (client disconnected)\n", sv->req_seq);
        fflush(stderr);
        ink_mutex_unlock(&sv->sess_mu);
        ink_mutex_lock(&sv->state_mu); sv->running--; sv->in_flight--; sv->last_active = now_sec(); ink_mutex_unlock(&sv->state_mu);
        free(toks); buf_free(&prompt); free(js_sc); req_free(&r);
        return 0;
    }
    if (r.cache_prompt && !g_stop && cached < n_prompt) {
        ink_prefix_save(sv->sess, toks, n_prompt, 1);
    }
    double t_prefill = now_sec() - t0;
    fprintf(stderr, "[psionic-inkling-serve] req#%d prefill=%d cached=%d new=%d in %.3fs\n",
            sv->req_seq, n_prompt, cached, n_prompt - cached, t_prefill);
    fflush(stderr);
    int32_t *all_toks = toks;
    int n_all = n_prompt;
    buf_free(&prompt);

    if (r.stream) {
        if (!is_responses) {
            Buf init = {0};
            char head[256];
            snprintf(head, sizeof head,
                     "{\"id\":\"chatcmpl-psionic\",\"object\":\"chat.completion.chunk\",\"created\":%lld,\"model\":\"",
                     (long long)created);
            buf_adds(&init, head);
            buf_add_json_escaped(&init, model, strlen(model));
            buf_adds(&init, "\",\"choices\":[{\"index\":0,\"delta\":{\"role\":\"assistant\"},\"finish_reason\":null}]}");
            if (send_sse_event_ex(fd, sse_chunked, NULL, init.data, init.len) != 0) client_gone = 1;
            buf_free(&init);
        }
    }

    /* Channel state machine: 0=none, 1=thinking, 2=text, 3=invoke_tool_json, 4=invoke_tool_text */
    int channel = (prefill_text_hdr || r.continue_final_message) ? 2 : 0;
    int in_header = 0;
    int js_started = 0;
    int think_start = -1;
    int chan_start = (channel == 2) ? n_prompt : -1;
    int think_broken = no_think ? 1 : 0;
    int saw_think = 0;
    int out_loop_broken = 0;
    int stop_hit = 0;
    int n_reason = 0;
    int32_t *gen_toks = NULL;
    int n_gen_toks = 0, cap_gen_toks = 0;
    if (r.return_token_ids) {
        cap_gen_toks = 256;
        gen_toks = (int32_t *)malloc((size_t)cap_gen_toks * sizeof(int32_t));
    }
    Buf header_buf = {0};
    Buf tool_json = {0};
    Buf pending = {0};
    Buf full_text = {0};
    Buf full_think = {0};
    StreamTc stc;
    memset(&stc, 0, sizeof stc);
    ToolCall *emitted_tcs = NULL;
    int n_emitted_tcs = 0, cap_emitted_tcs = 0;
    int32_t pen_toks[2048];
    int n_pen_toks = 0;
    int pen_active = (fabsf(r.presence_penalty) > 1e-6f || fabsf(r.frequency_penalty) > 1e-6f);
    if (pen_active && n_prompt > 0) {
        /* Seed penalty window with up to 1536 recent non-special prompt tokens (from the last
           2048 prompt tokens) so cross-turn presence/frequency penalty covers full multi-turn
           reasoning+tool blocks and breaks verbatim induction-head copying from token 0 (#14226). */
        int start = n_prompt > 2048 ? (n_prompt - 2048) : 0;
        for (int pi = start; pi < n_prompt; pi++) {
            int32_t pt = all_toks[pi];
            if (pt >= 0 && pt < sv->n_vocab && !sv->vocab_special[pt]) {
                if (n_pen_toks < 1536) {
                    pen_toks[n_pen_toks++] = pt;
                } else {
                    memmove(pen_toks, pen_toks + 1, 1535 * sizeof(int32_t));
                    pen_toks[1535] = pt;
                }
            }
        }
    }
    InkSampleParams sp = {
        .temperature = r.temperature,
        .top_p = r.top_p,
        .top_k = r.top_k,
        .presence_penalty = r.presence_penalty,
        .frequency_penalty = r.frequency_penalty,
        .recent_tokens = pen_active ? pen_toks : NULL,
        .n_recent_tokens = pen_active ? n_pen_toks : 0
    };
    uint64_t saved_rng = sv->rng;
    if (r.has_seed) sv->rng = r.seed ? r.seed : 0x9E3779B97F4A7C15ULL;

    int max_gen = r.max_tokens;
    int avail = max_ctx - n_prompt - 1;
    if (avail < 1) avail = 1;
    if (max_gen > avail) max_gen = avail;

    int n_gen = 0;
    const char *finish_reason = "length";
    double td0 = now_sec();
    double t_prev_tok = td0;

    /* Optional lossless prompt-lookup speculative decoding (opt-in via INK_SPEC_LOOKUP=1;
     * off by default on sparse 128-expert MoE where batched expert fan-out outweighs reuse). */
    const char *spec_env = getenv("INK_SPEC_LOOKUP");
    int spec_enabled = (!use_js) && (!pen_active) && (spec_env != NULL && spec_env[0] != '0' && spec_env[0] != '\0');
    int spec_max_draft = 5;
    {
        const char *sd = getenv("INK_SPEC_DRAFT");
        if (sd && sd[0]) {
            int v = atoi(sd);
            if (v >= 3 && v <= 7) spec_max_draft = v;
        }
    }
    int spec_min_ngram = 3;
    {
        const char *sn = getenv("INK_SPEC_MIN_NGRAM");
        if (sn && sn[0]) {
            int v = atoi(sn);
            if (v >= 2 && v <= 4) spec_min_ngram = v;
        }
    }
    int eff_max_think = r.max_thinking_tokens;
    if (eff_max_think <= 0) {
        const char *mte = getenv("INK_MAX_THINKING_TOKENS");
        if (mte && mte[0]) {
            int v = atoi(mte);
            if (v > 0) eff_max_think = v;
        }
    }
    int think_budget_hits = 0;
    int post_budget_think_toks = 0;
    if (r.prediction.len > 0) {
        int32_t *ptoks = (int32_t *)malloc(16384 * sizeof(int32_t));
        if (ptoks) {
            int pn = ink_encode(sv->sess, r.prediction.data, r.prediction.len, ptoks, 16384, 0);
            if (pn > 0) ink_set_prediction(sv->sess, ptoks, pn);
            free(ptoks);
        }
    } else {
        ink_set_prediction(sv->sess, NULL, 0);
    }
    int32_t verified_buf[8];
    int v_head = 0, v_tail = 0;
    int32_t prefetched_tok = -1;
    int has_prefetched = 0;
    int spec_calls = 0, spec_drafted = 0, spec_accepted = 0;
    int last_telem_pos = -1, last_telem_has_ds = 0, last_telem_ds_acc = -1;

    for (int i = 0; i < max_gen && !g_stop && !client_gone; i++) {
        if ((i & 15) == 15 && sock_disconnected(fd)) {
            client_gone = 1;
            break;
        }
        int32_t tok;
        int tok_already_stepped = 0;
        if (v_head < v_tail) {
            tok = verified_buf[v_head++];
            tok_already_stepped = 1;
        } else if (has_prefetched) {
            tok = prefetched_tok;
            has_prefetched = 0;
        } else if (use_js && channel == 2) {
            js_started = 1;
            tok = js_sample_constrained(sv, js_sc, &js_st, &sp);
        } else if (use_js && !js_started) {
            tok = js_sample_no_eog(sv, &sp, (channel == 0 && !in_header));
            /* If the model emits a non-special token directly from channel 0 (implicit channel 2),
             * enforce the JSON Schema grammar on it too. */
            if (channel == 0 && !in_header && tok >= 0 && tok < 200000 &&
                tok != sv->tok_model && tok != sv->tok_thinking && tok != sv->tok_text &&
                tok != sv->tok_end_msg && tok != sv->tok_eog && !ink_is_eog(sv->sess, tok)) {
                channel = 2;
                chan_start = n_all;
                js_started = 1;
                coax_t_JsState next_st;
                if (js_tok_allowed(sv, js_sc, &js_st, tok, 0, &next_st)) {
                    js_st = next_st;
                } else {
                    tok = js_sample_constrained(sv, js_sc, &js_st, &sp);
                }
            }
        } else {
            tok = ink_sample(sv->sess, &sp, &sv->rng);
        }
        /* Once thinking budget, thinking-loop breaker, or enable_thinking=false has fired, forbid opening a thinking block. */
        if (think_broken && !tok_already_stepped && sv->tok_thinking >= 0 && tok == sv->tok_thinking) {
            if (no_think && sv->tok_text >= 0) {
                tok = sv->tok_text;
                v_head = v_tail = 0;
                has_prefetched = 0;
            } else {
                const float *lg = ink_logits(sv->sess);
                int nv_l = ink_vocab_unpadded(sv->sess);
                if (lg && nv_l > 0) {
                    int best_alt = -1;
                    float best_v = -1e30f;
                    for (int vi = 0; vi < nv_l; vi++) {
                        if (vi == sv->tok_thinking) continue;
                        if (lg[vi] > best_v) { best_v = lg[vi]; best_alt = vi; }
                    }
                    if (best_alt >= 0) tok = (int32_t)best_alt;
                }
            }
        }
        if (tok < 0) break;
        /* Sampler-level tool_choice enforcement (zero prompt mutation -> 100% KV cache preserved):
           - tool_choice="none" (or empty tools): forbid tool-name headers right after <|message_model|>
             (in_header == 1) as well as invoke_tool tokens. In Inkling's native framing, only tool
             calls emit header tokens between <|message_model|> and <|content_invoke_tool_json|>;
             allowing a tool name like `run_command` to be stepped into the KV cache before rewriting
             invoke_tool -> tok_text leaves `<|message_model|>run_command<|content_text|>` in context,
             causing the model to emit raw tool-call JSON into user-visible text.
           - tool_choice="required" / named function: before 1st tool call, redirect premature
             tok_text / tok_eog into tok_invoke_tool cleanly. */
        int tools_forbidden = (r.tools_json.len == 0 || r.tool_choice_mode == 1);
        if (tools_forbidden && sv->tok_text >= 0) {
            int bad_invoke = (sv->tok_invoke_tool >= 0 && tok == sv->tok_invoke_tool) ||
                             (sv->tok_invoke_tool_text >= 0 && tok == sv->tok_invoke_tool_text);
            if (full_text.len > 0 && channel == 0 &&
                (in_header || tok == sv->tok_model || bad_invoke)) {
                /* Plain-text assistant message already completed while tools are forbidden:
                   do not allow a follow-up <|message_model|> tool attempt or repeated text loop. */
                tok = (sv->tok_eog >= 0) ? sv->tok_eog : sv->tok_end_msg;
                tok_already_stepped = 0;
                v_head = v_tail = 0;
                has_prefetched = 0;
            } else {
                int bad_header = in_header &&
                                 tok != sv->tok_text &&
                                 !(sv->tok_thinking >= 0 && tok == sv->tok_thinking && !think_broken && !saw_think && full_text.len == 0);
                if (bad_header || bad_invoke) {
                    tok = (channel == 2 && full_text.len > 0 && sv->tok_end_msg >= 0) ? sv->tok_end_msg : sv->tok_text;
                    tok_already_stepped = 0;
                    v_head = v_tail = 0;
                    has_prefetched = 0;
                }
            }
        } else if ((r.tool_choice_mode == 2 || r.tool_choice_mode == 3) &&
                   r.tools_json.len > 0 && n_emitted_tcs == 0 && channel == 0 &&
                   sv->tok_invoke_tool >= 0 &&
                   (tok == sv->tok_text || tok == sv->tok_eog || ink_is_eog(sv->sess, tok))) {
            tok = sv->tok_invoke_tool;
            tok_already_stepped = 0;
            v_head = v_tail = 0;
            has_prefetched = 0;
        }
        n_gen++;
        {
            double t_now_tok = now_sec();
            if (n_gen > 1) sv_record_itl(sv, t_now_tok - t_prev_tok);
            t_prev_tok = t_now_tok;
        }
        if (r.return_token_ids && gen_toks) {
            if (n_gen_toks >= cap_gen_toks) {
                int nc = cap_gen_toks * 2;
                int32_t *np = (int32_t *)realloc(gen_toks, (size_t)nc * sizeof(int32_t));
                if (np) { gen_toks = np; cap_gen_toks = nc; }
            }
            if (n_gen_toks < cap_gen_toks) gen_toks[n_gen_toks++] = tok;
        }
        if (sv_telemetry_active(sv) || INK_UNLIKELY(sv->sess_telem_enabled)) {
            int tch = channel;
            if (tok == sv->tok_thinking) tch = 1;
            else if (tok == sv->tok_text) tch = 2;
            else if (sv->tok_invoke_tool >= 0 && tok == sv->tok_invoke_tool) tch = 3;
            else if (sv->tok_invoke_tool_text >= 0 && tok == sv->tok_invoke_tool_text) tch = 4;
            else if (tok == sv->tok_model || tok == sv->tok_end_msg) tch = 0;
            else if (tch == 0 && !in_header && tok < 200000) tch = 2;
            sv_maybe_emit_step_telemetry(sv, tok, tch, &last_telem_pos, &last_telem_has_ds, &last_telem_ds_acc);
        }

        if (tok == sv->tok_eog || ink_is_eog(sv->sess, tok)) {
            if (r.cache_prompt && !g_stop && !client_gone && n_all < max_ctx) {
                if (ink_step(sv->sess, tok, 0) == 0) all_toks[n_all++] = tok;
            }
            finish_reason = "stop";
            break;
        }

        if (tok == sv->tok_model || tok == sv->tok_end_msg) {
            int was_js_text = (use_js && channel == 2);
            if ((channel == 3 || channel == 4) && tool_json.len > 0) {
                if (r.stream && !is_responses && channel == 3 && stc.active) {
                    if (stream_tc_pump(&stc, &tool_json, &header_buf, fd, sse_chunked, created, model, n_emitted_tcs, sv->req_seq, 1) != 0) {
                        client_gone = 1; break;
                    }
                }
                if (n_emitted_tcs >= cap_emitted_tcs) {
                    int nc = cap_emitted_tcs ? cap_emitted_tcs * 2 : 4;
                    ToolCall *np = (ToolCall *)realloc(emitted_tcs, (size_t)nc * sizeof *np);
                    if (np) { emitted_tcs = np; cap_emitted_tcs = nc; }
                }
                if (n_emitted_tcs < cap_emitted_tcs) {
                    ToolCall *tc = &emitted_tcs[n_emitted_tcs];
                    memset(tc, 0, sizeof *tc);
                    char idbuf[64];
                    snprintf(idbuf, sizeof idbuf, "call_psionic_%d_%d", sv->req_seq, n_emitted_tcs);
                    buf_adds(&tc->id, idbuf);
                    if (channel == 4) parse_invoked_tool_text(tool_json.data, tool_json.len, &header_buf, &tc->name, &tc->args_json);
                    else parse_invoked_tool_json(tool_json.data, tool_json.len, &header_buf, &tc->name, &tc->args_json);
                    if (r.stream) {
                        int erc = 0;
                        if (is_responses) {
                            erc = emit_responses_tool_call(fd, sse_chunked, n_emitted_tcs, tc->id.data,
                                                           tc->name.data ? tc->name.data : "", tc->name.len,
                                                           tc->args_json.data ? tc->args_json.data : "{}", tc->args_json.len);
                        } else if (!stc.header_sent) {
                            erc = emit_chat_tool_call(fd, sse_chunked, created, model, n_emitted_tcs, tc->id.data,
                                                      tc->name.data ? tc->name.data : "", tc->name.len,
                                                      tc->args_json.data ? tc->args_json.data : "{}", tc->args_json.len);
                        } else if (!stc.args_is_obj) {
                            /* Header was streamed, args was non-object fallback: send parsed args delta now. */
                            erc = emit_chat_tool_call_args_delta(fd, sse_chunked, created, model, n_emitted_tcs,
                                                                 tc->args_json.data ? tc->args_json.data : "{}", tc->args_json.len);
                        }
                        if (erc != 0) { client_gone = 1; break; }
                    }
                    n_emitted_tcs++;
                }
                stream_tc_reset(&stc);
                tool_json.len = 0;
            } else if (pending.len > 0 && (channel == 1 || channel == 2)) {
                if (channel == 1) buf_append(&full_think, pending.data, pending.len);
                else buf_append(&full_text, pending.data, pending.len);
                if (r.stream) {
                    int erc = is_responses
                        ? emit_responses_delta(fd, sse_chunked, channel == 1, pending.data, pending.len)
                        : emit_chat_delta(fd, sse_chunked, created, model, channel == 1, pending.data, pending.len);
                    if (erc != 0) { client_gone = 1; break; }
                }
                pending.len = 0;
            }
            channel = 0;
            think_start = -1;
            chan_start = -1;
            if (was_js_text) {
                finish_reason = "stop";
                break;
            }
            if (tok == sv->tok_model) {
                in_header = 1;
                header_buf.len = 0;
            } else {
                in_header = 0;
            }
        } else if (tok == sv->tok_thinking) {
            channel = 1;
            saw_think = 1;
            in_header = 0;
            pending.len = 0;
            think_start = n_all + 1;
            chan_start = -1;
        } else if (tok == sv->tok_text) {
            channel = 2;
            in_header = 0;
            pending.len = 0;
            think_start = -1;
            chan_start = n_all + 1;
        } else if (sv->tok_invoke_tool >= 0 && tok == sv->tok_invoke_tool) {
            channel = 3;
            in_header = 0;
            pending.len = 0;
            tool_json.len = 0;
            stream_tc_reset(&stc);
            stc.active = (r.stream && !is_responses);
            if (r.tool_choice_mode == 3 && n_emitted_tcs == 0 && r.tool_choice_name.len > 0 && header_buf.len == 0) {
                buf_append(&header_buf, r.tool_choice_name.data, r.tool_choice_name.len);
            }
            think_start = -1;
            chan_start = n_all + 1;
        } else if (sv->tok_invoke_tool_text >= 0 && tok == sv->tok_invoke_tool_text) {
            channel = 4;
            in_header = 0;
            pending.len = 0;
            tool_json.len = 0;
            stream_tc_reset(&stc);
            think_start = -1;
            chan_start = n_all + 1;
        } else if (tok >= 200000) {
            /* Other special control token: ignore in user-visible output */
        } else {
            if (channel == 1) {
                n_reason++;
                if (think_budget_hits > 0) post_budget_think_toks++;
            }
            char piece[512];
            int plen = ink_decode_piece(sv->sess, tok, piece, sizeof piece);
            if (plen > 0) {
                if (in_header) {
                    buf_append(&header_buf, piece, (size_t)plen);
                } else if (channel == 3 || channel == 4) {
                    buf_append(&tool_json, piece, (size_t)plen);
                    if (r.stream && !is_responses && channel == 3 && stc.active) {
                        if (stream_tc_pump(&stc, &tool_json, &header_buf, fd, sse_chunked, created, model, n_emitted_tcs, sv->req_seq, 0) != 0) {
                            client_gone = 1; break;
                        }
                    } else if (r.stream && (i & 63) == 63) {
                        if (send_sse_raw(fd, sse_chunked, ": generating\n\n", 14) != 0) { client_gone = 1; break; }
                    }
                } else {
                    if (channel == 0) { channel = 2; chan_start = n_all; }
                    buf_append(&pending, piece, (size_t)plen);
                    if (channel == 2 && r.n_stops > 0) {
                        int hit = 0;
                        size_t hpos = find_stop_match(pending.data, pending.len, &r, &hit);
                        if (hit) {
                            if (hpos > 0) {
                                buf_append(&full_text, pending.data, hpos);
                                if (r.stream) {
                                    int erc = is_responses
                                        ? emit_responses_delta(fd, sse_chunked, 0, pending.data, hpos)
                                        : emit_chat_delta(fd, sse_chunked, created, model, 0, pending.data, hpos);
                                    if (erc != 0) client_gone = 1;
                                }
                            }
                            pending.len = 0;
                            finish_reason = "stop";
                            stop_hit = 1;
                            break;
                        }
                        size_t hold = r.max_stop_len > 1 ? r.max_stop_len - 1 : 0;
                        if (pending.len > hold) {
                            size_t safe_len = pending.len - hold;
                            size_t ready = utf8_complete_prefix((const unsigned char *)pending.data, safe_len);
                            if (ready > 0) {
                                buf_append(&full_text, pending.data, ready);
                                if (r.stream) {
                                    int erc = is_responses
                                        ? emit_responses_delta(fd, sse_chunked, 0, pending.data, ready)
                                        : emit_chat_delta(fd, sse_chunked, created, model, 0, pending.data, ready);
                                    if (erc != 0) { client_gone = 1; break; }
                                }
                                memmove(pending.data, pending.data + ready, pending.len - ready);
                                pending.len -= ready;
                            }
                        }
                    } else {
                        size_t ready = utf8_complete_prefix((const unsigned char *)pending.data, pending.len);
                        if (ready > 0) {
                            if (channel == 1) buf_append(&full_think, pending.data, ready);
                            else buf_append(&full_text, pending.data, ready);
                            if (r.stream) {
                                int erc = is_responses
                                    ? emit_responses_delta(fd, sse_chunked, channel == 1, pending.data, ready)
                                    : emit_chat_delta(fd, sse_chunked, created, model, channel == 1, pending.data, ready);
                                if (erc != 0) { client_gone = 1; break; }
                            }
                            if (ready < pending.len) {
                                memmove(pending.data, pending.data + ready, pending.len - ready);
                            }
                            pending.len -= ready;
                        }
                    }
                }
            }
            if (use_js && channel == 2 && ink_js_is_done((coax_v_t_JsState){ &js_st, 1 }) == 1) {
                if (pending.len > 0) {
                    buf_append(&full_text, pending.data, pending.len);
                    if (r.stream) {
                        int erc = is_responses
                            ? emit_responses_delta(fd, sse_chunked, 0, pending.data, pending.len)
                            : emit_chat_delta(fd, sse_chunked, created, model, 0, pending.data, pending.len);
                        if (erc != 0) client_gone = 1;
                    }
                    pending.len = 0;
                }
                finish_reason = "stop";
                break;
            }
        }

        if (i + 1 < max_gen && !client_gone) {
            if (!tok_already_stepped) {
                int used_spec = 0;
                if (spec_enabled && !in_header && (channel == 1 || channel == 2 || channel == 3 || channel == 4)) {
                    int max_d = spec_max_draft;
                    int rem_gen = max_gen - (i + 2);
                    int rem_ctx = max_ctx - (n_all + 2);
                    if (max_d > rem_gen) max_d = rem_gen;
                    if (max_d > rem_ctx) max_d = rem_ctx;
                    int32_t drafts[8];
                    int nd = spec_lookup_draft(all_toks, n_all, tok, drafts, max_d, spec_min_ngram, 3);
                    if (nd >= 3) {
                        int32_t vtoks[8];
                        vtoks[0] = tok;
                        memcpy(vtoks + 1, drafts, (size_t)nd * sizeof(int32_t));
                        int32_t next_t = -1;
                        int acc = ink_verify_draft(sv->sess, vtoks, 1 + nd, &sp, &sv->rng, &next_t);
                        if (acc < 0) {
                            fprintf(stderr, "[psionic-inkling-serve] verify error: %s\n", ink_error(sv->sess));
                            break;
                        }
                        spec_calls++;
                        spec_drafted += nd;
                        spec_accepted += acc;
                        v_head = 0;
                        v_tail = acc;
                        for (int k = 0; k < acc; k++) verified_buf[k] = drafts[k];
                        prefetched_tok = next_t;
                        has_prefetched = 1;
                        used_spec = 1;
                    }
                }
                if (!used_spec) {
                    if (sv_telemetry_active(sv) || INK_UNLIKELY(sv->sess_telem_enabled)) sv_sync_telemetry_state(sv);
                    if (ink_step(sv->sess, tok, 1) != 0) {
                        fprintf(stderr, "[psionic-inkling-serve] step error: %s\n", ink_error(sv->sess));
                        break;
                    }
                }
            }
            if (n_all < max_ctx) all_toks[n_all++] = tok;
            if (pen_active && tok >= 0 && tok < sv->n_vocab && !sv->vocab_special[tok]) {
                if (n_pen_toks < 2048) {
                    pen_toks[n_pen_toks++] = tok;
                } else {
                    memmove(pen_toks, pen_toks + 1, 2047 * sizeof(int32_t));
                    pen_toks[2047] = tok;
                }
                sp.n_recent_tokens = n_pen_toks;
            }
            if (v_head == v_tail && channel == 1 && !think_broken && think_start >= 0 && sv->tok_end_msg >= 0 && n_all < max_ctx) {
                int budget_hit = (eff_max_think > 0 && (n_all - think_start) >= eff_max_think);
                int lp = budget_hit ? 0 : detect_thinking_loop(all_toks, think_start, n_all);
                if (budget_hit || lp > 0) {
                    if (pending.len > 0) {
                        buf_append(&full_think, pending.data, pending.len);
                        if (r.stream) {
                            int erc = is_responses
                                ? emit_responses_delta(fd, sse_chunked, 1, pending.data, pending.len)
                                : emit_chat_delta(fd, sse_chunked, created, model, 1, pending.data, pending.len);
                            if (erc != 0) { client_gone = 1; break; }
                        }
                        pending.len = 0;
                    }
                    if (budget_hit) {
                        think_budget_hits++;
                        fprintf(stderr, "[psionic-inkling-serve] req#%d thinking-budget cap triggered (max=%d, think_toks=%d)\n",
                                sv->req_seq, eff_max_think, n_all - think_start);
                    } else {
                        fprintf(stderr, "[psionic-inkling-serve] req#%d thinking-loop breaker triggered (period=%d, think_toks=%d)\n",
                                sv->req_seq, lp, n_all - think_start);
                    }
                    fflush(stderr);
                    think_broken = 1;
                    channel = 0;
                    think_start = -1;
                    has_prefetched = 0;
                    if (ink_step(sv->sess, sv->tok_end_msg, 1) != 0) {
                        fprintf(stderr, "[psionic-inkling-serve] step error on think-close: %s\n", ink_error(sv->sess));
                        break;
                    }
                    all_toks[n_all++] = sv->tok_end_msg;
                    n_gen++;
                    if (r.return_token_ids && gen_toks) {
                        if (n_gen_toks >= cap_gen_toks) {
                            int nc = cap_gen_toks * 2;
                            int32_t *np = (int32_t *)realloc(gen_toks, (size_t)nc * sizeof(int32_t));
                            if (np) { gen_toks = np; cap_gen_toks = nc; }
                        }
                        if (n_gen_toks < cap_gen_toks) gen_toks[n_gen_toks++] = sv->tok_end_msg;
                    }
                }
            } else if ((channel == 2 || channel == 3 || channel == 4) && chan_start >= 0 && ((n_all - chan_start) & 15) == 0) {
                int lp = detect_output_loop(all_toks, chan_start, n_all);
                if (lp > 0) {
                    fprintf(stderr, "[psionic-inkling-serve] req#%d output-loop breaker triggered (channel=%d, period=%d, chan_toks=%d)\n",
                            sv->req_seq, channel, lp, n_all - chan_start);
                    fflush(stderr);
                    out_loop_broken = 1;
                    if (channel == 3 || channel == 4) tool_json.len = 0; /* drop looping truncated tool JSON */
                    finish_reason = "length";
                    break;
                }
            }
        }
    }
    if (r.has_seed) sv->rng = saved_rng;
    ink_set_prediction(sv->sess, NULL, 0);
    if (r.cache_prompt && !g_stop && !client_gone && !out_loop_broken && !stop_hit && n_all > n_prompt && n_all == ink_pos(sv->sess)) {
        ink_prefix_save(sv->sess, all_toks, n_all, 3);
    }
    free(all_toks);

    if (client_gone) {
        fprintf(stderr, "[psionic-inkling-serve] req#%d aborted (client disconnected after %d gen toks)\n",
                sv->req_seq, n_gen);
        fflush(stderr);
    }

    if (!client_gone && (channel == 3 || channel == 4) && tool_json.len > 0) {
        if (r.stream && !is_responses && channel == 3 && stc.active) {
            if (stream_tc_pump(&stc, &tool_json, &header_buf, fd, sse_chunked, created, model, n_emitted_tcs, sv->req_seq, 1) != 0) {
                client_gone = 1;
            }
        }
        if (n_emitted_tcs >= cap_emitted_tcs) {
            int nc = cap_emitted_tcs ? cap_emitted_tcs * 2 : 4;
            ToolCall *np = (ToolCall *)realloc(emitted_tcs, (size_t)nc * sizeof *np);
            if (np) { emitted_tcs = np; cap_emitted_tcs = nc; }
        }
        if (!client_gone && n_emitted_tcs < cap_emitted_tcs) {
            ToolCall *tc = &emitted_tcs[n_emitted_tcs];
            memset(tc, 0, sizeof *tc);
            char idbuf[64];
            snprintf(idbuf, sizeof idbuf, "call_psionic_%d_%d", sv->req_seq, n_emitted_tcs);
            buf_adds(&tc->id, idbuf);
            if (channel == 4) parse_invoked_tool_text(tool_json.data, tool_json.len, &header_buf, &tc->name, &tc->args_json);
            else parse_invoked_tool_json(tool_json.data, tool_json.len, &header_buf, &tc->name, &tc->args_json);
            if (r.stream) {
                if (is_responses) {
                    emit_responses_tool_call(fd, sse_chunked, n_emitted_tcs, tc->id.data,
                                             tc->name.data ? tc->name.data : "", tc->name.len,
                                             tc->args_json.data ? tc->args_json.data : "{}", tc->args_json.len);
                } else if (!stc.header_sent) {
                    emit_chat_tool_call(fd, sse_chunked, created, model, n_emitted_tcs, tc->id.data,
                                        tc->name.data ? tc->name.data : "", tc->name.len,
                                        tc->args_json.data ? tc->args_json.data : "{}", tc->args_json.len);
                } else if (!stc.args_is_obj) {
                    emit_chat_tool_call_args_delta(fd, sse_chunked, created, model, n_emitted_tcs,
                                                   tc->args_json.data ? tc->args_json.data : "{}", tc->args_json.len);
                }
            }
            n_emitted_tcs++;
        }
        stream_tc_reset(&stc);
    } else if (!client_gone && pending.len > 0 && (channel == 1 || channel == 2)) {
        if (channel == 1) buf_append(&full_think, pending.data, pending.len);
        else buf_append(&full_text, pending.data, pending.len);
        if (r.stream) {
            int erc = is_responses
                ? emit_responses_delta(fd, sse_chunked, channel == 1, pending.data, pending.len)
                : emit_chat_delta(fd, sse_chunked, created, model, channel == 1, pending.data, pending.len);
            if (erc != 0) client_gone = 1;
        }
    }
    if (n_emitted_tcs > 0 && !strcmp(finish_reason, "stop")) {
        finish_reason = "tool_calls";
    }
    double t_decode = now_sec() - td0;
    char spec_msg[64] = "";
    if (spec_calls > 0) {
        snprintf(spec_msg, sizeof spec_msg, " spec=%d/%d(%d)", spec_accepted, spec_drafted, spec_calls);
    }
    fprintf(stderr, "[psionic-inkling-serve] req#%d %s stream=%d prompt=%d (cached=%d, %.2fs) gen=%d (reason=%d, %.2fs, %.1f tok/s%s) finish=%s%s\n",
            sv->req_seq, is_responses ? "/v1/responses" : "/v1/chat/completions", r.stream,
            n_prompt, cached, t_prefill, n_gen, n_reason, t_decode, n_gen / (t_decode + 1e-9), spec_msg, finish_reason,
            client_gone ? " [aborted]" : "");

    if (client_gone) {
        /* Client closed connection mid-generation; skip final SSE/JSON write. */
    } else if (r.stream) {
        if (is_responses) {
            Buf done = {0};
            char u[448];
            long long lc = ink_hparams(sv->sess) ? (long long)ink_hparams(sv->sess)->loop_count : 3;
            snprintf(u, sizeof u,
                     "{\"type\":\"response.completed\",\"response\":{\"id\":\"resp-psionic-%d\",\"status\":\"completed\",\"usage\":{\"input_tokens\":%d,\"output_tokens\":%d,\"total_tokens\":%d,\"input_tokens_details\":{\"cached_tokens\":%d},\"output_tokens_details\":{\"reasoning_tokens\":%d,\"thinking_budget_hits\":%d,\"post_budget_thinking_tokens\":%d},\"loop_count\":%lld}}}",
                     sv->req_seq, n_prompt, n_gen, n_prompt + n_gen, cached, n_reason, think_budget_hits, post_budget_think_toks, lc);
            buf_adds(&done, u);
            if (send_sse_event_ex(fd, sse_chunked, "response.completed", done.data, done.len) != 0) client_gone = 1;
            buf_free(&done);
        } else {
            Buf fin = {0};
            char head[256];
            snprintf(head, sizeof head,
                     "{\"id\":\"chatcmpl-psionic\",\"object\":\"chat.completion.chunk\",\"created\":%lld,\"model\":\"",
                     (long long)created);
            buf_adds(&fin, head);
            buf_add_json_escaped(&fin, model, strlen(model));
            buf_adds(&fin, "\",\"choices\":[{\"index\":0,\"delta\":{},\"finish_reason\":\"");
            buf_adds(&fin, finish_reason);
            buf_adds(&fin, "\"}]}");
            if (send_sse_event_ex(fd, sse_chunked, NULL, fin.data, fin.len) != 0) client_gone = 1;
            buf_free(&fin);

            Buf usg = {0};
            snprintf(head, sizeof head,
                     "{\"id\":\"chatcmpl-psionic\",\"object\":\"chat.completion.chunk\",\"created\":%lld,\"model\":\"",
                     (long long)created);
            buf_adds(&usg, head);
            buf_add_json_escaped(&usg, model, strlen(model));
            char utail[384];
            snprintf(utail, sizeof utail,
                     "\",\"choices\":[],\"usage\":{\"prompt_tokens\":%d,\"completion_tokens\":%d,\"total_tokens\":%d,\"prompt_tokens_details\":{\"cached_tokens\":%d},\"completion_tokens_details\":{\"reasoning_tokens\":%d,\"thinking_budget_hits\":%d,\"post_budget_thinking_tokens\":%d}}}",
                     n_prompt, n_gen, n_prompt + n_gen, cached, n_reason, think_budget_hits, post_budget_think_toks);
            buf_adds(&usg, utail);
            if (!client_gone && send_sse_event_ex(fd, sse_chunked, NULL, usg.data, usg.len) != 0) client_gone = 1;
            buf_free(&usg);

            if (!client_gone && send_sse_event_ex(fd, sse_chunked, NULL, "[DONE]", 6) != 0) client_gone = 1;
        }
        if (!client_gone && sse_chunked) {
            if (send_all(fd, "0\r\n\r\n", 5) != 0) client_gone = 1;
        }
    } else if (is_responses) {
        Buf out = {0};
        char head[256];
        snprintf(head, sizeof head,
                 "{\"id\":\"resp-psionic-%d\",\"object\":\"response\",\"status\":\"completed\",\"model\":\"",
                 sv->req_seq);
        buf_adds(&out, head);
        buf_add_json_escaped(&out, model, strlen(model));
        buf_adds(&out, "\",\"output_text\":\"");
        if (full_text.len) buf_add_json_escaped(&out, full_text.data, full_text.len);
        buf_adds(&out, "\",\"output\":[");
        int out_n = 0;
        if (full_think.len) {
            buf_adds(&out, "{\"type\":\"reasoning\",\"summary\":[{\"type\":\"summary_text\",\"text\":\"");
            buf_add_json_escaped(&out, full_think.data, full_think.len);
            buf_adds(&out, "\"}]}");
            out_n++;
        }
        if (full_text.len || n_emitted_tcs == 0) {
            if (out_n++) buf_adds(&out, ",");
            buf_adds(&out, "{\"type\":\"message\",\"role\":\"assistant\",\"content\":[{\"type\":\"output_text\",\"text\":\"");
            if (full_text.len) buf_add_json_escaped(&out, full_text.data, full_text.len);
            buf_adds(&out, "\"}]}");
        }
        for (int t = 0; t < n_emitted_tcs; t++) {
            const ToolCall *tc = &emitted_tcs[t];
            if (out_n++) buf_adds(&out, ",");
            buf_adds(&out, "{\"type\":\"function_call\",\"id\":\"fc_");
            if (tc->id.len) buf_add_json_escaped(&out, tc->id.data, tc->id.len);
            buf_adds(&out, "\",\"call_id\":\"");
            if (tc->id.len) buf_add_json_escaped(&out, tc->id.data, tc->id.len);
            buf_adds(&out, "\",\"name\":\"");
            if (tc->name.len) buf_add_json_escaped(&out, tc->name.data, tc->name.len);
            buf_adds(&out, "\",\"arguments\":\"");
            if (tc->args_json.len) buf_add_json_escaped(&out, tc->args_json.data, tc->args_json.len);
            else buf_adds(&out, "{}");
            buf_adds(&out, "\",\"status\":\"completed\"}");
        }
        char utail[384];
        long long lc = ink_hparams(sv->sess) ? (long long)ink_hparams(sv->sess)->loop_count : 3;
        snprintf(utail, sizeof utail,
                 "],\"usage\":{\"input_tokens\":%d,\"output_tokens\":%d,\"total_tokens\":%d,\"input_tokens_details\":{\"cached_tokens\":%d},\"output_tokens_details\":{\"reasoning_tokens\":%d,\"thinking_budget_hits\":%d,\"post_budget_thinking_tokens\":%d},\"loop_count\":%lld}}",
                 n_prompt, n_gen, n_prompt + n_gen, cached, n_reason, think_budget_hits, post_budget_think_toks, lc);
        buf_adds(&out, utail);
        if (send_http_json_ex(fd, 200, "OK", origin, out.data, out.len, keep_alive) != 0) keep_alive = 0;
        buf_free(&out);
    } else {
        Buf out = {0};
        char head[256];
        snprintf(head, sizeof head,
                 "{\"id\":\"chatcmpl-psionic\",\"object\":\"chat.completion\",\"created\":%lld,\"model\":\"",
                 (long long)created);
        buf_adds(&out, head);
        buf_add_json_escaped(&out, model, strlen(model));
        buf_adds(&out, "\",\"choices\":[{\"index\":0,\"message\":{\"role\":\"assistant\",\"content\":\"");
        if (full_text.len) buf_add_json_escaped(&out, full_text.data, full_text.len);
        buf_adds(&out, "\"");
        if (full_think.len) {
            buf_adds(&out, ",\"reasoning_content\":\"");
            buf_add_json_escaped(&out, full_think.data, full_think.len);
            buf_adds(&out, "\"");
        }
        if (n_emitted_tcs > 0) {
            buf_adds(&out, ",\"tool_calls\":[");
            for (int t = 0; t < n_emitted_tcs; t++) {
                if (t > 0) buf_addc(&out, ',');
                buf_adds(&out, "{\"id\":\"");
                buf_add_json_escaped(&out, emitted_tcs[t].id.data, emitted_tcs[t].id.len);
                buf_adds(&out, "\",\"type\":\"function\",\"function\":{\"name\":\"");
                if (emitted_tcs[t].name.len) buf_add_json_escaped(&out, emitted_tcs[t].name.data, emitted_tcs[t].name.len);
                buf_adds(&out, "\",\"arguments\":\"");
                if (emitted_tcs[t].args_json.len) buf_add_json_escaped(&out, emitted_tcs[t].args_json.data, emitted_tcs[t].args_json.len);
                else buf_adds(&out, "{}");
                buf_adds(&out, "\"}}");
            }
            buf_addc(&out, ']');
        }
        buf_adds(&out, "},\"finish_reason\":\"");
        buf_adds(&out, finish_reason);
        buf_addc(&out, '"');
        if (r.return_token_ids && gen_toks && n_gen_toks > 0) {
            buf_adds(&out, ",\"token_ids\":[");
            char nb[24];
            for (int ti = 0; ti < n_gen_toks; ti++) {
                if (ti > 0) buf_addc(&out, ',');
                snprintf(nb, sizeof nb, "%d", (int)gen_toks[ti]);
                buf_adds(&out, nb);
            }
            buf_addc(&out, ']');
        }
        char utail[384];
        snprintf(utail, sizeof utail,
                 "}],\"usage\":{\"prompt_tokens\":%d,\"completion_tokens\":%d,\"total_tokens\":%d,\"prompt_tokens_details\":{\"cached_tokens\":%d},\"completion_tokens_details\":{\"reasoning_tokens\":%d,\"thinking_budget_hits\":%d,\"post_budget_thinking_tokens\":%d}}}",
                 n_prompt, n_gen, n_prompt + n_gen, cached, n_reason, think_budget_hits, post_budget_think_toks);
        buf_adds(&out, utail);
        if (send_http_json_ex(fd, 200, "OK", origin, out.data, out.len, keep_alive) != 0) keep_alive = 0;
        buf_free(&out);
    }

    free(gen_toks);
    for (int t = 0; t < n_emitted_tcs; t++) tc_free(&emitted_tcs[t]);
    free(emitted_tcs);
    stream_tc_reset(&stc);
    buf_free(&header_buf);
    buf_free(&tool_json);
    buf_free(&pending);
    buf_free(&full_text);
    buf_free(&full_think);
    ink_mutex_unlock(&sv->sess_mu);
    ink_mutex_lock(&sv->state_mu);
    sv->m_prompt_tokens += (uint64_t)n_prompt;
    sv->m_generation_tokens += (uint64_t)n_gen;
    if (r.cache_prompt) {
        sv->m_prefix_cache_queries += (uint64_t)n_prompt;
        sv->m_prefix_cache_hits += (uint64_t)cached;
    }
    if (!client_gone) sv->m_request_success++;
    sv->m_spec_draft_tokens += (uint64_t)spec_drafted;
    sv->running--;
    sv->in_flight--;
    sv->last_active = now_sec();
    ink_mutex_unlock(&sv->state_mu);
    free(js_sc);
    req_free(&r);
    return (client_gone || g_stop) ? 0 : keep_alive;
}

static int handle_tokenize(Server *sv, int fd, const char *origin, const char *body, size_t body_len, int keep_alive) {
    Req r;
    if (parse_request_json(body, body_len, &r) != 0) {
        const char *e = "{\"error\":{\"message\":\"invalid JSON request\",\"type\":\"invalid_request_error\"}}";
        send_http_json_ex(fd, 400, "Bad Request", origin, e, strlen(e), keep_alive);
        req_free(&r);
        return keep_alive;
    }
    Buf prompt = {0};
    const char *text = "";
    size_t text_len = 0;
    int parse_special = 1;
    if (r.has_raw_prompt) {
        text = r.raw_prompt.data ? r.raw_prompt.data : "";
        text_len = r.raw_prompt.len;
        parse_special = r.add_special_tokens ? 1 : 0;
    } else if (r.n_msgs > 0) {
        format_inkling_prompt(&r, &prompt);
        text = prompt.data ? prompt.data : "";
        text_len = prompt.len;
        parse_special = 1;
    } else {
        const char *e = "{\"error\":{\"message\":\"missing prompt or messages\",\"type\":\"invalid_request_error\"}}";
        send_http_json_ex(fd, 400, "Bad Request", origin, e, strlen(e), keep_alive);
        req_free(&r);
        return keep_alive;
    }

    int cap = sv->max_ctx * 2 + 4096;
    if (cap < 65536) cap = 65536;
    if ((size_t)cap < text_len + 16) cap = (int)(text_len + 16);
    int32_t *toks = (int32_t *)malloc((size_t)cap * sizeof(int32_t));
    if (!toks) {
        const char *e = "{\"error\":{\"message\":\"out of memory\"}}";
        send_http_json(fd, 500, "Internal Server Error", origin, e, strlen(e));
        buf_free(&prompt);
        req_free(&r);
        return 0;
    }
    ink_mutex_lock(&sv->sess_mu);
    int n_tok = (text_len == 0) ? 0 : ink_encode(sv->sess, text, text_len, toks, cap, parse_special);
    ink_mutex_unlock(&sv->sess_mu);
    if (n_tok < 0) n_tok = 0;

    Buf out = {0};
    char head[128];
    snprintf(head, sizeof head, "{\"count\":%d,\"max_model_len\":%d,\"tokens\":[", n_tok, sv->max_ctx);
    buf_adds(&out, head);
    char nb[24];
    for (int i = 0; i < n_tok; i++) {
        if (i > 0) buf_addc(&out, ',');
        snprintf(nb, sizeof nb, "%d", (int)toks[i]);
        buf_adds(&out, nb);
    }
    buf_adds(&out, "]}");
    if (!out.data || send_http_json_ex(fd, 200, "OK", origin, out.data, out.len, keep_alive) != 0) keep_alive = 0;
    buf_free(&out);
    free(toks);
    buf_free(&prompt);
    req_free(&r);
    return keep_alive;
}

static int handle_detokenize(Server *sv, int fd, const char *origin, const char *body, size_t body_len, int keep_alive) {
    int32_t *ids = NULL;
    int n_ids = 0, cap_ids = 0;
    int found_tokens = 0;
    JScan j = { body, body_len, 0 };
    j_ws(&j);
    if (j.pos >= j.len || j.s[j.pos] != '{') {
        const char *e = "{\"error\":{\"message\":\"invalid JSON request\",\"type\":\"invalid_request_error\"}}";
        send_http_json_ex(fd, 400, "Bad Request", origin, e, strlen(e), keep_alive);
        return keep_alive;
    }
    j.pos++;
    j_ws(&j);
    while (j.pos < j.len && j.s[j.pos] != '}') {
        Buf k = {0};
        if (j_string(&j, &k)) { buf_free(&k); break; }
        j_ws(&j);
        if (j.pos >= j.len || j.s[j.pos] != ':') { buf_free(&k); break; }
        j.pos++;
        if (k.data && !strcmp(k.data, "tokens")) {
            j_ws(&j);
            if (j.pos < j.len && j.s[j.pos] == '[') {
                found_tokens = 1;
                j.pos++;
                j_ws(&j);
                while (j.pos < j.len && j.s[j.pos] != ']') {
                    double v = 0;
                    if (j_number(&j, &v) == 0) {
                        if (n_ids >= cap_ids) {
                            int nc = cap_ids ? cap_ids * 2 : 64;
                            int32_t *np = (int32_t *)realloc(ids, (size_t)nc * sizeof(int32_t));
                            if (!np) break;
                            ids = np;
                            cap_ids = nc;
                        }
                        ids[n_ids++] = (int32_t)(int64_t)v;
                    }
                    j_ws(&j);
                    if (j.pos < j.len && j.s[j.pos] == ',') j.pos++;
                }
                if (j.pos < j.len && j.s[j.pos] == ']') j.pos++;
            } else {
                j_skip(&j);
            }
        } else {
            j_skip(&j);
        }
        buf_free(&k);
        j_ws(&j);
        if (j.pos < j.len && j.s[j.pos] == ',') j.pos++;
    }
    if (!found_tokens) {
        free(ids);
        const char *e = "{\"error\":{\"message\":\"missing tokens array\",\"type\":\"invalid_request_error\"}}";
        send_http_json_ex(fd, 400, "Bad Request", origin, e, strlen(e), keep_alive);
        return keep_alive;
    }

    Buf decoded = {0};
    ink_mutex_lock(&sv->sess_mu);
    char piece[512];
    for (int i = 0; i < n_ids; i++) {
        int32_t id = ids[i];
        if (id < 0 || id >= sv->n_vocab) continue;
        if (id >= 200000 || sv->vocab_special[id] || ink_is_eog(sv->sess, id)) {
            const char *ts = ink_token_str(sv->sess, id);
            if (ts && ts[0]) buf_adds(&decoded, ts);
        } else {
            int plen = ink_decode_piece(sv->sess, id, piece, (int)sizeof piece);
            if (plen > 0) buf_append(&decoded, piece, (size_t)plen);
        }
    }
    ink_mutex_unlock(&sv->sess_mu);
    free(ids);

    Buf out = {0};
    buf_adds(&out, "{\"prompt\":\"");
    if (decoded.len > 0) buf_add_json_escaped(&out, decoded.data, decoded.len);
    buf_adds(&out, "\"}");
    if (!out.data || send_http_json_ex(fd, 200, "OK", origin, out.data, out.len, keep_alive) != 0) keep_alive = 0;
    buf_free(&out);
    buf_free(&decoded);
    return keep_alive;
}

static int handle_metrics(Server *sv, int fd, const char *origin, int keep_alive) {
    uint64_t prompt_toks, gen_toks, pc_hits, pc_queries, req_ok, spec_draft;
    uint64_t itl_b[16], itl_cnt;
    double itl_sum;
    int running, waiting;
    ink_mutex_lock(&sv->state_mu);
    prompt_toks = sv->m_prompt_tokens;
    gen_toks = sv->m_generation_tokens;
    pc_hits = sv->m_prefix_cache_hits;
    pc_queries = sv->m_prefix_cache_queries;
    req_ok = sv->m_request_success;
    spec_draft = sv->m_spec_draft_tokens;
    memcpy(itl_b, sv->m_itl_buckets, sizeof itl_b);
    itl_cnt = sv->m_itl_count;
    itl_sum = sv->m_itl_sum;
    running = sv->running;
    waiting = sv->in_flight > running ? (sv->in_flight - running) : 0;
    ink_mutex_unlock(&sv->state_mu);

    const char *mid = (sv->model_id && sv->model_id[0]) ? sv->model_id : "inkling-2-mini";
    Buf out = {0};
    char line[2048];
    snprintf(line, sizeof line,
             "# TYPE vllm:prompt_tokens_total counter\n"
             "vllm:prompt_tokens_total{model_name=\"%s\"} %llu\n"
             "# TYPE vllm:generation_tokens_total counter\n"
             "vllm:generation_tokens_total{model_name=\"%s\"} %llu\n"
             "# TYPE vllm:prefix_cache_hits_total counter\n"
             "vllm:prefix_cache_hits_total{model_name=\"%s\"} %llu\n"
             "# TYPE vllm:prefix_cache_queries_total counter\n"
             "vllm:prefix_cache_queries_total{model_name=\"%s\"} %llu\n"
             "# TYPE vllm:request_success_total counter\n"
             "vllm:request_success_total{model_name=\"%s\"} %llu\n"
             "# TYPE vllm:spec_decode_num_draft_tokens_total counter\n"
             "vllm:spec_decode_num_draft_tokens_total{model_name=\"%s\"} %llu\n"
             "# TYPE vllm:num_requests_running gauge\n"
             "vllm:num_requests_running{model_name=\"%s\"} %d\n"
             "# TYPE vllm:num_requests_waiting gauge\n"
             "vllm:num_requests_waiting{model_name=\"%s\"} %d\n"
             "# TYPE vllm:cache_config_info gauge\n"
             "vllm:cache_config_info{enable_prefix_caching=\"True\",engine=\"%s\",max_model_len=\"%d\"} 1\n",
             mid, (unsigned long long)prompt_toks,
             mid, (unsigned long long)gen_toks,
             mid, (unsigned long long)pc_hits,
             mid, (unsigned long long)pc_queries,
             mid, (unsigned long long)req_ok,
             mid, (unsigned long long)spec_draft,
             mid, running,
             mid, waiting,
             sv->engine ? sv->engine : "psionic", sv->max_ctx);
    buf_adds(&out, line);
    buf_adds(&out, "# TYPE vllm:inter_token_latency_seconds histogram\n");
    for (int b = 0; b < 15; b++) {
        snprintf(line, sizeof line,
                 "vllm:inter_token_latency_seconds_bucket{model_name=\"%s\",le=\"%g\"} %llu\n",
                 mid, k_itl_le[b], (unsigned long long)itl_b[b]);
        buf_adds(&out, line);
    }
    snprintf(line, sizeof line,
             "vllm:inter_token_latency_seconds_bucket{model_name=\"%s\",le=\"+Inf\"} %llu\n"
             "vllm:inter_token_latency_seconds_count{model_name=\"%s\"} %llu\n"
             "vllm:inter_token_latency_seconds_sum{model_name=\"%s\"} %.6f\n"
             "# TYPE psionic_telemetry_subscribers gauge\n"
             "psionic_telemetry_subscribers{model_name=\"%s\"} %d\n",
             mid, (unsigned long long)itl_b[15],
             mid, (unsigned long long)itl_cnt,
             mid, itl_sum,
             mid, ink_atomic_load(&sv->telemetry_clients));
    buf_adds(&out, line);
    if (!out.data || send_http_text_ex(fd, 200, "OK", "text/plain; version=0.0.4; charset=utf-8", origin, out.data, out.len, keep_alive) != 0) keep_alive = 0;
    buf_free(&out);
    return keep_alive;
}

static void copy_trimmed_hdr(const char *val, const char *eol, char *dst, size_t cap) {
    while (val < eol && (*val == ' ' || *val == '\t')) val++;
    while (eol > val && (eol[-1] == ' ' || eol[-1] == '\t')) eol--;
    size_t n = (size_t)(eol - val);
    if (n >= cap) n = cap - 1;
    memcpy(dst, val, n);
    dst[n] = '\0';
}

static int read_http_request(int fd, size_t max_body_bytes, char *method, size_t mcap, char *path, size_t pcap,
                             char *query, size_t qcap, char *host, size_t hcap, char *origin, size_t ocap,
                             Buf *body, int *want_keepalive, int *want_chunked_sse) {
    Buf raw = {0};
    char tmp[8192];
    size_t hdr_end = 0;
    size_t content_len = 0;
    int have_hdr = 0;
    int ka = 1;
    int csse = 0;
    size_t max_total = max_body_bytes > 0 ? max_body_bytes : (4 * 1024 * 1024);
    if (query && qcap) query[0] = '\0';
    if (host && hcap) host[0] = '\0';
    if (origin && ocap) origin[0] = '\0';
    if (want_keepalive) *want_keepalive = 0;
    if (want_chunked_sse) *want_chunked_sse = 0;

    while (raw.len < max_total) {
        ssize_t n = sock_recv(fd, tmp, sizeof tmp);
        if (n < 0) { if (sock_interrupted()) continue; buf_free(&raw); return 1; }
        if (n == 0) break;
        if (buf_append(&raw, tmp, (size_t)n)) { buf_free(&raw); return 1; }
        if (!have_hdr) {
            char *p = strstr(raw.data, "\r\n\r\n");
            if (p) {
                have_hdr = 1;
                hdr_end = (size_t)(p - raw.data) + 4;
                /* HTTP/1.0 defaults to close unless Connection: keep-alive; HTTP/1.1 defaults to keep-alive unless close. */
                const char *eol0 = strstr(raw.data, "\r\n");
                if (eol0 && eol0 <= p) {
                    const char *hv = strstr(raw.data, "HTTP/1.0");
                    if (hv && hv < eol0) ka = 0;
                }
                /* Parse Content-Length, Expect, Host, Origin, Connection, and X-Psionic-Chunked-SSE case-insensitively */
                int expect_100 = 0;
                const char *line = raw.data;
                while (line < p) {
                    const char *eol = strstr(line, "\r\n");
                    if (!eol || eol > p) break;
                    if ((size_t)(eol - line) > 15 && strncasecmp(line, "Content-Length:", 15) == 0) {
                        content_len = (size_t)strtoull(line + 15, NULL, 10);
                    } else if ((size_t)(eol - line) >= 5 && strncasecmp(line, "Host:", 5) == 0) {
                        if (host && hcap) copy_trimmed_hdr(line + 5, eol, host, hcap);
                    } else if ((size_t)(eol - line) >= 7 && strncasecmp(line, "Origin:", 7) == 0) {
                        if (origin && ocap) copy_trimmed_hdr(line + 7, eol, origin, ocap);
                    } else if ((size_t)(eol - line) >= 11 && strncasecmp(line, "Connection:", 11) == 0) {
                        char cv[64];
                        copy_trimmed_hdr(line + 11, eol, cv, sizeof cv);
                        if (strncasecmp(cv, "close", 5) == 0) ka = 0;
                        else if (strncasecmp(cv, "keep-alive", 10) == 0) ka = 1;
                    } else if ((size_t)(eol - line) >= 22 && strncasecmp(line, "X-Psionic-Chunked-SSE:", 22) == 0) {
                        char cv[16];
                        copy_trimmed_hdr(line + 22, eol, cv, sizeof cv);
                        if (cv[0] == '1') csse = 1;
                    } else if ((size_t)(eol - line) >= 7 && strncasecmp(line, "Expect:", 7) == 0) {
                        const char *v = line + 7;
                        while (v < eol && (*v == ' ' || *v == '\t')) v++;
                        if ((size_t)(eol - v) >= 12 && strncasecmp(v, "100-continue", 12) == 0) {
                            expect_100 = 1;
                        }
                    }
                    line = eol + 2;
                }
                if (expect_100) {
                    send_all(fd, "HTTP/1.1 100 Continue\r\n\r\n", 25);
                }
            }
        }
        if (have_hdr && raw.len >= hdr_end + content_len) break;
    }
    if (!have_hdr) { buf_free(&raw); return 1; }

    /* Request line: METHOD PATH HTTP/1.x */
    const char *sp1 = strchr(raw.data, ' ');
    if (!sp1 || (size_t)(sp1 - raw.data) >= mcap) { buf_free(&raw); return 1; }
    memcpy(method, raw.data, (size_t)(sp1 - raw.data));
    method[sp1 - raw.data] = '\0';
    const char *pstart = sp1 + 1;
    const char *sp2 = strchr(pstart, ' ');
    if (!sp2) { buf_free(&raw); return 1; }
    size_t plen = (size_t)(sp2 - pstart);
    if (plen >= pcap) plen = pcap - 1;
    memcpy(path, pstart, plen);
    path[plen] = '\0';
    char *q = strchr(path, '?');
    if (q) {
        if (query && qcap) {
            size_t qlen = strlen(q + 1);
            if (qlen >= qcap) qlen = qcap - 1;
            memcpy(query, q + 1, qlen);
            query[qlen] = '\0';
        }
        *q = '\0';
    }

    size_t blen = raw.len > hdr_end ? raw.len - hdr_end : 0;
    if (blen > content_len) { ka = 0; blen = content_len; }
    if (blen > 0) buf_append(body, raw.data + hdr_end, blen);
    if (want_keepalive) *want_keepalive = ka;
    if (want_chunked_sse) *want_chunked_sse = csse;
    buf_free(&raw);
    return 0;
}

typedef struct {
    Server *sv;
    int     cfd;
} ConnArg;

static void conn_thread(void *arg) {
    ConnArg *ca = (ConnArg *)arg;
    Server *sv = ca->sv;
    int cfd = ca->cfd;
    free(ca);

    for (int req_i = 0; req_i < 64 && !g_stop; req_i++) {
        if (req_i > 0) {
            if (sock_poll_read(cfd, 15000) <= 0) break;
        }
        char method[16] = {0}, path[256] = {0}, query[256] = {0}, host[256] = {0}, origin[256] = {0};
        Buf body = {0};
        int ka = 0;
        int csse = 0;
        if (read_http_request(cfd, sv->max_body_bytes, method, sizeof method, path, sizeof path,
                              query, sizeof query, host, sizeof host, origin, sizeof origin, &body, &ka, &csse) != 0) {
            buf_free(&body);
            break;
        }
        int keep = ka;
        int host_ok = http_loopback_host(host) || (sv->allow_docker_host && http_docker_host(host, sv->bind_host));
        if (!host_ok || !http_origin_ok(origin)) {
            const char *fb = "{\"error\":{\"message\":\"forbidden host or origin\",\"type\":\"permission_error\"}}";
            send_http_json(cfd, 403, "Forbidden", NULL, fb, strlen(fb));
            keep = 0;
        } else if (!strcmp(method, "OPTIONS")) {
            char cors[768];
            int n;
            const char *ch = ka ? "Connection: keep-alive\r\n" : "Connection: close\r\n";
            if (origin[0]) {
                n = snprintf(cors, sizeof cors,
                             "HTTP/1.1 204 No Content\r\n"
                             "Access-Control-Allow-Origin: %s\r\n"
                             "Vary: Origin\r\n"
                             "Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n"
                             "Access-Control-Allow-Headers: Content-Type, Authorization\r\n"
                             "%s\r\n",
                             origin, ch);
            } else {
                n = snprintf(cors, sizeof cors,
                             "HTTP/1.1 204 No Content\r\n"
                             "Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n"
                             "Access-Control-Allow-Headers: Content-Type, Authorization\r\n"
                             "%s\r\n",
                             ch);
            }
            if (n <= 0 || (size_t)n >= sizeof cors || send_all(cfd, cors, (size_t)n) != 0) keep = 0;
        } else if (!strcmp(method, "GET") && !strcmp(path, "/health")) {
            ink_mutex_lock(&sv->state_mu);
            int busy = sv->in_flight > 0;
            ink_mutex_unlock(&sv->state_mu);
            Buf ok = {0};
            char head[288];
            snprintf(head, sizeof head,
                     "{\"status\":\"ok\",\"engine\":\"%s\",\"ctx\":%d,\"lora\":%s,\"busy\":%s,\"telemetry_clients\":%d,\"model\":\"",
                     sv->engine, sv->max_ctx, sv->has_lora ? "true" : "false", busy ? "true" : "false",
                     ink_atomic_load(&sv->telemetry_clients));
            buf_adds(&ok, head);
            if (sv->model_name && sv->model_name[0]) buf_add_json_escaped(&ok, sv->model_name, strlen(sv->model_name));
            buf_adds(&ok, "\",\"lora_file\":\"");
            if (sv->lora_name && sv->lora_name[0]) buf_add_json_escaped(&ok, sv->lora_name, strlen(sv->lora_name));
            buf_adds(&ok, "\"}");
            if (!ok.data || send_http_json_ex(cfd, 200, "OK", origin, ok.data, ok.len, ka) != 0) keep = 0;
            buf_free(&ok);
        } else if (!strcmp(method, "GET") && !strcmp(path, "/v1/models")) {
            const char *mid = (sv->model_id && sv->model_id[0]) ? sv->model_id : "inkling-2-mini";
            Buf ms = {0};
            buf_adds(&ms, "{\"object\":\"list\",\"data\":[{\"id\":\"");
            buf_add_json_escaped(&ms, mid, strlen(mid));
            char tail[224];
            snprintf(tail, sizeof tail,
                     "\",\"object\":\"model\",\"owned_by\":\"%s\",\"max_model_len\":%d}]}",
                     sv->engine, sv->max_ctx);
            buf_adds(&ms, tail);
            if (!ms.data || send_http_json_ex(cfd, 200, "OK", origin, ms.data, ms.len, ka) != 0) keep = 0;
            buf_free(&ms);
        } else if (!strcmp(method, "GET") && !strcmp(path, "/v1/telemetry/stream")) {
            keep = handle_telemetry_stream(sv, cfd, query, origin);
        } else if (!strcmp(method, "GET") && !strcmp(path, "/metrics")) {
            keep = handle_metrics(sv, cfd, origin, ka);
        } else if (!strcmp(method, "POST") && !strcmp(path, "/tokenize")) {
            keep = handle_tokenize(sv, cfd, origin, body.data ? body.data : "", body.len, ka);
        } else if (!strcmp(method, "POST") && !strcmp(path, "/detokenize")) {
            keep = handle_detokenize(sv, cfd, origin, body.data ? body.data : "", body.len, ka);
        } else if (!strcmp(method, "POST") && !strcmp(path, "/v1/chat/completions")) {
            keep = handle_inference(sv, cfd, 0, origin, body.data ? body.data : "", body.len, ka, csse);
        } else if (!strcmp(method, "POST") && !strcmp(path, "/v1/responses")) {
            keep = handle_inference(sv, cfd, 1, origin, body.data ? body.data : "", body.len, ka, csse);
        } else {
            const char *nf = "{\"error\":{\"message\":\"not found\"}}";
            if (send_http_json_ex(cfd, 404, "Not Found", origin, nf, strlen(nf), ka) != 0) keep = 0;
        }
        buf_free(&body);
        if (!keep) break;
    }
    sock_close(cfd);
}

/* The kernel source to use when --kernels is not given: the engine's file
   beside this executable, where the desktop bundles put it. */
static const char *default_kernels(const char *argv0, char *out, size_t cap) {
    char exe[4096] = "";
#ifdef _WIN32
    DWORD n = GetModuleFileNameA(NULL, exe, (DWORD)sizeof exe - 1);
    exe[n < sizeof exe ? n : sizeof exe - 1] = '\0';
#elif defined(__APPLE__)
    char raw[4096] = "";
    uint32_t sz = (uint32_t)sizeof raw;
    if (_NSGetExecutablePath(raw, &sz) == 0) {
        char resolved[PATH_MAX];
        if (realpath(raw, resolved)) {
            snprintf(exe, sizeof exe, "%s", resolved);
        } else {
            snprintf(exe, sizeof exe, "%s", raw);
        }
    } else {
        snprintf(exe, sizeof exe, "%s", argv0 ? argv0 : "");
    }
#else
    ssize_t n = readlink("/proc/self/exe", exe, sizeof exe - 1);
    if (n > 0) exe[n] = '\0';
    else snprintf(exe, sizeof exe, "%s", argv0 ? argv0 : "");
#endif
    (void)argv0;
    char *slash = strrchr(exe, '/');
#ifdef _WIN32
    char *back = strrchr(exe, '\\');
    if (back && (!slash || back > slash)) slash = back;
#endif
    if (slash) slash[1] = '\0'; else exe[0] = '\0';
    if (strcmp(ink_backend_name(NULL), "psionic-cuda") == 0) {
        static const char *const cuda_candidates[] = {
            "inkling-kernels-cuda.ptxb",
            "inkling-kernels-cuda.cu"
        };
        for (size_t i = 0; i < sizeof cuda_candidates / sizeof *cuda_candidates; i++) {
            snprintf(out, cap, "%s%s", exe, cuda_candidates[i]);
            FILE *f = fopen(out, "rb");
            if (f) { fclose(f); return out; }
        }
        return NULL;
    }
    snprintf(out, cap, "%s%s", exe, "inkling-kernels.metal");
    FILE *f = fopen(out, "rb");
    if (!f) return NULL;
    fclose(f);
    return out;
}

static int run_probe_hw(void) {
    InkHwProbe p;
    (void)ink_probe_hw(&p);
    Buf b = {0};
    char num[512];
    snprintf(num, sizeof num, "{\"ok\":%s,\"backend\":\"", p.ok ? "true" : "false");
    buf_adds(&b, num);
    buf_add_json_escaped(&b, p.backend, strlen(p.backend));
    buf_adds(&b, "\",\"device_name\":\"");
    buf_add_json_escaped(&b, p.device_name, strlen(p.device_name));
    snprintf(num, sizeof num,
             "\",\"unified_memory\":%s,\"system_ram_mb\":%lld,\"working_set_mb\":%lld,"
             "\"apple_family\":%d,\"gpu_vram_total_mb\":%lld,\"gpu_vram_free_mb\":%lld,"
             "\"sm_major\":%d,\"sm_minor\":%d,\"has_nvrtc\":%s,\"has_ptx\":%s,"
             "\"recommended_ctx\":%d,\"error\":\"",
             p.unified_memory ? "true" : "false",
             (long long)p.system_ram_mb,
             (long long)p.working_set_mb,
             p.apple_family,
             (long long)p.gpu_vram_total_mb,
             (long long)p.gpu_vram_free_mb,
             p.sm_major,
             p.sm_minor,
             p.has_nvrtc ? "true" : "false",
             p.has_ptx ? "true" : "false",
             p.recommended_ctx);
    buf_adds(&b, num);
    buf_add_json_escaped(&b, p.error, strlen(p.error));
    buf_adds(&b, "\"}\n");
    if (b.data && b.len > 0) {
        fwrite(b.data, 1, b.len, stdout);
        fflush(stdout);
    }
    buf_free(&b);
    return 0;
}

static const char *path_basename(const char *p) {
    if (!p) return "";
    const char *s = strrchr(p, '/');
    const char *b = strrchr(p, '\\');
    if (b && (!s || b > s)) s = b;
    return s ? s + 1 : p;
}

int main(int argc, char **argv) {
    const char *gguf = NULL;
    const char *metal = NULL;
    const char *lora = getenv("INK_LORA");
    const char *model_id = getenv("INK_MODEL_ID");
    const char *host = "127.0.0.1";
    int port = 18794;
    int max_ctx = 32768;
    int idle_exit_s = 0;
    int allow_docker_host = 0;
    int max_body_mb = 4;
    int probe_hw = 0;

    for (int i = 1; i < argc; i++) {
        if ((!strcmp(argv[i], "--model") || !strcmp(argv[i], "-m")) && i + 1 < argc) gguf = argv[++i];
        else if ((!strcmp(argv[i], "--kernels") || !strcmp(argv[i], "--metal")) && i + 1 < argc) metal = argv[++i];
        else if (!strcmp(argv[i], "--lora") && i + 1 < argc) lora = argv[++i];
        else if (!strcmp(argv[i], "--model-id") && i + 1 < argc) model_id = argv[++i];
        else if (!strcmp(argv[i], "--host") && i + 1 < argc) host = argv[++i];
        else if (!strcmp(argv[i], "--port") && i + 1 < argc) port = atoi(argv[++i]);
        else if ((!strcmp(argv[i], "--ctx") || !strcmp(argv[i], "--ctx-size")) && i + 1 < argc) max_ctx = atoi(argv[++i]);
        else if (!strcmp(argv[i], "--idle-exit-s") && i + 1 < argc) idle_exit_s = atoi(argv[++i]);
        else if (!strcmp(argv[i], "--allow-docker-host")) allow_docker_host = 1;
        else if (!strcmp(argv[i], "--max-body-mb") && i + 1 < argc) max_body_mb = atoi(argv[++i]);
        else if (!strcmp(argv[i], "--probe-hw")) probe_hw = 1;
    }
    if (probe_hw) {
        return run_probe_hw();
    }
    if (max_body_mb < 1) max_body_mb = 1;
    if (max_body_mb > 64) max_body_mb = 64;
    if (!model_id || !model_id[0]) model_id = "inkling-2-mini";
    char kernels_beside[4200];
    if (!metal) metal = default_kernels(argv[0], kernels_beside, sizeof kernels_beside);
    if (!gguf || !metal) {
        fprintf(stderr, "usage: %s --probe-hw\n"
                        "       %s --model PATH.gguf [--lora PATH.gguf] [--model-id NAME] [--kernels PATH] [--host 127.0.0.1] [--port 18794] [--ctx 32768] [--idle-exit-s 0] [--allow-docker-host] [--max-body-mb 4]\n"
                        "  --probe-hw print hardware capability JSON to stdout and exit 0.\n"
                        "  --kernels  the engine's kernels: inkling-kernels.metal, inkling-kernels-cuda.ptxb, or inkling-kernels-cuda.cu (--metal is the same option).\n"
                        "             Default: that file in this program's directory.\n", argv[0], argv[0]);
        return 2;
    }

    if (sock_start() != 0) { fprintf(stderr, "[psionic-inkling-serve] cannot start sockets\n"); return 1; }

    double t0 = now_sec();
    Server sv;
    memset(&sv, 0, sizeof sv);
    ink_mutex_init(&sv.sess_mu);
    ink_mutex_init(&sv.state_mu);
    ink_mutex_init(&sv.telem_mu);
    ink_cond_init(&sv.telem_cv);
    ink_atomic_store(&sv.telemetry_clients, 0);
    ink_atomic_store(&sv.telemetry_stride, 4);
    sv.sess_telem_stride = 4;
    sv.last_active = t0;
    sv.idle_exit_s = idle_exit_s;
    sv.max_ctx = max_ctx;
    sv.has_lora = (lora && lora[0]) ? 1 : 0;
    sv.model_id = model_id;
    sv.model_name = path_basename(gguf);
    sv.lora_name = sv.has_lora ? path_basename(lora) : "";
    sv.bind_host = host;
    sv.allow_docker_host = allow_docker_host;
    sv.max_body_bytes = (size_t)max_body_mb * 1024 * 1024;
    sv.rng = (uint64_t)time(NULL) ^ 0x9E3779B97F4A7C15ULL;
    char err[512];
    if (ink_open_lora(gguf, metal, sv.has_lora ? lora : NULL, max_ctx, 0, &sv.sess, err, sizeof err) != 0) {
        fprintf(stderr, "[psionic-inkling-serve] ink_open failed: %s\n", err);
        ink_cond_destroy(&sv.telem_cv);
        ink_mutex_destroy(&sv.telem_mu);
        ink_mutex_destroy(&sv.sess_mu);
        ink_mutex_destroy(&sv.state_mu);
        return 1;
    }
    if (vocab_table_build(&sv) != 0) {
        fprintf(stderr, "[psionic-inkling-serve] failed to build vocab table\n");
        ink_close(sv.sess);
        ink_cond_destroy(&sv.telem_cv);
        ink_mutex_destroy(&sv.telem_mu);
        ink_mutex_destroy(&sv.sess_mu);
        ink_mutex_destroy(&sv.state_mu);
        return 1;
    }
    sv.engine          = ink_backend_name(sv.sess);
    sv.max_ctx         = ink_max_ctx(sv.sess);
    sv.tok_user        = ink_find_token(sv.sess, "<|message_user|>");
    sv.tok_model       = ink_find_token(sv.sess, "<|message_model|>");
    sv.tok_thinking    = ink_find_token(sv.sess, "<|content_thinking|>");
    sv.tok_text        = ink_find_token(sv.sess, "<|content_text|>");
    sv.tok_invoke_tool = ink_find_token(sv.sess, "<|content_invoke_tool_json|>");
    sv.tok_invoke_tool_text = ink_find_token(sv.sess, "<|content_invoke_tool_text|>");
    sv.tok_tool_error  = ink_find_token(sv.sess, "<|content_tool_error|>");
    sv.tok_end_msg     = ink_find_token(sv.sess, "<|end_message|>");
    sv.tok_eog         = ink_eos_token(sv.sess);
    double load_s = now_sec() - t0;
    double warm_s = 0.0;
    const char *no_warm = getenv("INK_NO_WARMUP");
    if ((!no_warm || no_warm[0] == '\0' || no_warm[0] == '0') && sv.n_vocab > 0 && sv.max_ctx >= 4) {
        double tw0 = now_sec();
        int warm_n = sv.max_ctx >= 68 ? 64 : (sv.max_ctx - 3);
        if (warm_n < 1) warm_n = 1;
        int32_t warm_toks[64];
        int32_t base_tok = sv.tok_user >= 0 && sv.tok_user < sv.n_vocab ? sv.tok_user : 0;
        warm_toks[0] = base_tok;
        for (int wi = 1; wi < warm_n; wi++) {
            warm_toks[wi] = (int32_t)(((int64_t)wi * 131 + 7) % sv.n_vocab);
        }
        /* Warm prefill + decode pipelines and commit GPU residency sets before
           /health reports ready, so req#1 TTFT excludes cold model/GPU loading. */
        if (ink_prefill(sv.sess, warm_toks, warm_n, 0) == 0) {
            (void)ink_step(sv.sess, warm_toks[0], 1);
            if (warm_n + 2 <= sv.max_ctx) {
                (void)ink_step(sv.sess, warm_toks[warm_n > 1 ? 1 : 0], 1);
            }
        }
        ink_reset(sv.sess);
        warm_s = now_sec() - tw0;
    }
    sv.last_active     = now_sec();
    fprintf(stderr, "[psionic-inkling-serve] loaded %s on %s in %.2fs (load=%.2fs, warm=%.2fs, ctx=%d, vocab=%d, eog=%d, idle_exit=%ds)\n",
            gguf, sv.engine, now_sec() - t0, load_s, warm_s, sv.max_ctx, sv.n_vocab, sv.tok_eog, idle_exit_s);

    int srv = (int)socket(AF_INET, SOCK_STREAM, 0);
    if (srv < 0) { sock_error("socket"); vocab_table_free(&sv); ink_close(sv.sess); ink_cond_destroy(&sv.telem_cv); ink_mutex_destroy(&sv.telem_mu); ink_mutex_destroy(&sv.sess_mu); ink_mutex_destroy(&sv.state_mu); return 1; }
    sock_reuse_port(srv);

    struct sockaddr_in addr;
    memset(&addr, 0, sizeof addr);
    addr.sin_family = AF_INET;
    addr.sin_port = htons((uint16_t)port);
    if (inet_pton(AF_INET, host, &addr.sin_addr) != 1) {
        fprintf(stderr, "[psionic-inkling-serve] invalid host %s\n", host);
        sock_close(srv); vocab_table_free(&sv); ink_close(sv.sess); ink_cond_destroy(&sv.telem_cv); ink_mutex_destroy(&sv.telem_mu); ink_mutex_destroy(&sv.sess_mu); ink_mutex_destroy(&sv.state_mu); return 1;
    }
    if (bind(srv, (struct sockaddr *)&addr, sizeof addr) != 0) {
        sock_error("bind"); sock_close(srv); vocab_table_free(&sv); ink_close(sv.sess); ink_cond_destroy(&sv.telem_cv); ink_mutex_destroy(&sv.telem_mu); ink_mutex_destroy(&sv.sess_mu); ink_mutex_destroy(&sv.state_mu); return 1;
    }
    if (listen(srv, 32) != 0) {
        sock_error("listen"); sock_close(srv); vocab_table_free(&sv); ink_close(sv.sess); ink_cond_destroy(&sv.telem_cv); ink_mutex_destroy(&sv.telem_mu); ink_mutex_destroy(&sv.sess_mu); ink_mutex_destroy(&sv.state_mu); return 1;
    }
    stop_signals(srv);
    fprintf(stderr, "[psionic-inkling-serve] listening on http://%s:%d (%s, ctx=%d)\n", host, port, sv.engine, sv.max_ctx);
    fflush(stderr);

    while (!g_stop) {
        int pr = sock_poll_read(srv, 500);
        if (pr < 0) {
            if (!g_stop && sock_interrupted()) continue;
            break;
        }
        if (pr == 0) {
            if (sv.idle_exit_s > 0) {
                ink_mutex_lock(&sv.state_mu);
                int busy = sv.in_flight > 0;
                double idle = now_sec() - sv.last_active;
                ink_mutex_unlock(&sv.state_mu);
                if (!busy && idle >= (double)sv.idle_exit_s) {
                    fprintf(stderr, "[psionic-inkling-serve] idle %.0fs >= %ds, exiting cleanly\n",
                            idle, sv.idle_exit_s);
                    fflush(stderr);
                    break;
                }
            }
            continue;
        }
        struct sockaddr_in cli;
        socklen_t clen = sizeof cli;
        int cfd = (int)accept(srv, (struct sockaddr *)&cli, &clen);
        if (cfd < 0) {
            if (!g_stop && sock_interrupted()) continue;
            break;
        }
        sock_nodelay(cfd);
        ConnArg *ca = (ConnArg *)malloc(sizeof *ca);
        if (!ca) { sock_close(cfd); continue; }
        ca->sv = &sv;
        ca->cfd = cfd;
        if (ink_spawn_detached(conn_thread, ca) != 0) {
            free(ca);
            sock_close(cfd);
        }
    }

    sock_close_listener(srv);
    /* Wake any active telemetry subscribers and wait briefly for clean detach before destroying mutexes. */
    ink_mutex_lock(&sv.telem_mu);
    ink_cond_broadcast(&sv.telem_cv);
    for (int wait_i = 0; wait_i < 20 && ink_atomic_load(&sv.telemetry_clients) > 0; wait_i++) {
        ink_cond_timedwait_ms(&sv.telem_cv, &sv.telem_mu, 25);
    }
    ink_mutex_unlock(&sv.telem_mu);
    /* Wait for any in-flight inference thread (already winding down because g_stop=1) before freeing the engine. */
    ink_mutex_lock(&sv.sess_mu);
    vocab_table_free(&sv);
    ink_close(sv.sess);
    sv.sess = NULL;
    ink_mutex_unlock(&sv.sess_mu);
    ink_cond_destroy(&sv.telem_cv);
    ink_mutex_destroy(&sv.telem_mu);
    ink_mutex_destroy(&sv.sess_mu);
    ink_mutex_destroy(&sv.state_mu);
    return 0;
}
