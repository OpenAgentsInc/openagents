/* Firm reason: 5 (thin POSIX socket/process wrapper with no protocol or model logic; all framing, validation, checksums, and Ergo layer math are Coax) */
/* psionic-ergo-stage: live multi-instance pipeline-stage transport host.
 *
 * Supports Unix domain sockets ("unix:/path/to.sock") for local multi-GPU
 * workers and TCP ("tcp:127.0.0.1:PORT") for multi-host / multi-Mac splits.
 *
 * Usage:
 *   psionic-ergo-stage --stage-rank R --stage-count N --layers L0..L1 \
 *     --listen unix:/tmp/s0.sock [--next-peer unix:/tmp/s1.sock] [--timeout-ms 5000]
 */
#define _POSIX_C_SOURCE 200809L
#include "stage-run.h"

#include <arpa/inet.h>
#include <errno.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <signal.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/time.h>
#include <sys/un.h>
#include <unistd.h>

#define ER_HEAD_BYTES 48
#define ER_TAIL_BYTES 4
#define ER_MAX_FRAME_BYTES (ER_HEAD_BYTES + (64 * 8192 * 4) + ER_TAIL_BYTES)
#define ER_SYNTH_HIDDEN 16
#define ER_SYNTH_KV_PER_LAYER (64 * 8)

static volatile sig_atomic_t g_stop = 0;

static void on_signal(int sig) {
    (void)sig;
    g_stop = 1;
}

static void set_timeouts(int fd, int timeout_ms) {
    struct timeval tv;
    tv.tv_sec = timeout_ms / 1000;
    tv.tv_usec = (timeout_ms % 1000) * 1000;
    setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv));
    setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &tv, sizeof(tv));
}

static int read_exact(int fd, uint8_t *buf, size_t n) {
    size_t got = 0;
    while (got < n) {
        ssize_t r = recv(fd, buf + got, n - got, 0);
        if (r == 0) return -1;
        if (r < 0) {
            if (errno == EINTR) {
                if (g_stop) return -1;
                continue;
            }
            return -1;
        }
        got += (size_t)r;
    }
    return 0;
}

static int write_exact(int fd, const uint8_t *buf, size_t n) {
    size_t sent = 0;
    while (sent < n) {
        ssize_t w = send(fd, buf + sent, n - sent, 0);
        if (w <= 0) {
            if (w < 0 && errno == EINTR) {
                if (g_stop) return -1;
                continue;
            }
            return -1;
        }
        sent += (size_t)w;
    }
    return 0;
}

static int parse_tcp(const char *spec, char *host, size_t host_cap, int *port) {
    const char *colon = strrchr(spec, ':');
    if (!colon || colon == spec) return -1;
    size_t hlen = (size_t)(colon - spec);
    if (hlen >= host_cap) return -1;
    memcpy(host, spec, hlen);
    host[hlen] = '\0';
    *port = atoi(colon + 1);
    return (*port > 0 && *port <= 65535) ? 0 : -1;
}

static int open_listener(const char *addr) {
    if (strncmp(addr, "unix:", 5) == 0) {
        const char *path = addr + 5;
        int fd = socket(AF_UNIX, SOCK_STREAM, 0);
        if (fd < 0) return -1;
        struct sockaddr_un un;
        memset(&un, 0, sizeof(un));
        un.sun_family = AF_UNIX;
        if (strlen(path) >= sizeof(un.sun_path)) { close(fd); return -1; }
        strncpy(un.sun_path, path, sizeof(un.sun_path) - 1);
        unlink(path);
        if (bind(fd, (struct sockaddr *)&un, sizeof(un)) < 0 || listen(fd, 16) < 0) {
            close(fd);
            return -1;
        }
        return fd;
    }
    if (strncmp(addr, "tcp:", 4) == 0) {
        char host[128];
        int port = 0;
        if (parse_tcp(addr + 4, host, sizeof(host), &port) < 0) return -1;
        int fd = socket(AF_INET, SOCK_STREAM, 0);
        if (fd < 0) return -1;
        int one = 1;
        setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &one, sizeof(one));
        struct sockaddr_in in;
        memset(&in, 0, sizeof(in));
        in.sin_family = AF_INET;
        in.sin_port = htons((uint16_t)port);
        if (inet_pton(AF_INET, host, &in.sin_addr) != 1) { close(fd); return -1; }
        if (bind(fd, (struct sockaddr *)&in, sizeof(in)) < 0 || listen(fd, 16) < 0) {
            close(fd);
            return -1;
        }
        return fd;
    }
    return -1;
}

static int connect_peer(const char *addr, int timeout_ms) {
    if (strncmp(addr, "unix:", 5) == 0) {
        const char *path = addr + 5;
        int fd = socket(AF_UNIX, SOCK_STREAM, 0);
        if (fd < 0) return -1;
        set_timeouts(fd, timeout_ms);
        struct sockaddr_un un;
        memset(&un, 0, sizeof(un));
        un.sun_family = AF_UNIX;
        if (strlen(path) >= sizeof(un.sun_path)) { close(fd); return -1; }
        strncpy(un.sun_path, path, sizeof(un.sun_path) - 1);
        if (connect(fd, (struct sockaddr *)&un, sizeof(un)) < 0) { close(fd); return -1; }
        return fd;
    }
    if (strncmp(addr, "tcp:", 4) == 0) {
        char host[128];
        int port = 0;
        if (parse_tcp(addr + 4, host, sizeof(host), &port) < 0) return -1;
        int fd = socket(AF_INET, SOCK_STREAM, 0);
        if (fd < 0) return -1;
        set_timeouts(fd, timeout_ms);
        int one = 1;
        setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &one, sizeof(one));
        struct sockaddr_in in;
        memset(&in, 0, sizeof(in));
        in.sin_family = AF_INET;
        in.sin_port = htons((uint16_t)port);
        if (inet_pton(AF_INET, host, &in.sin_addr) != 1) { close(fd); return -1; }
        if (connect(fd, (struct sockaddr *)&in, sizeof(in)) < 0) { close(fd); return -1; }
        return fd;
    }
    return -1;
}

static int read_frame(int fd, uint8_t *buf, size_t cap, coax_t_ErWireHeader *out_hdr, size_t *out_len) {
    if (read_exact(fd, buf, ER_HEAD_BYTES) < 0) return -1;
    coax_v_u8 head_view = { buf, ER_HEAD_BYTES };
    coax_t_ErWireHeader h = er_wire_peek_header(head_view);
    if (h.status != COAX_ErWireStatus_ok) {
        *out_hdr = h;
        return -2;
    }
    size_t total = (size_t)ER_HEAD_BYTES + (size_t)h.payload_bytes + (size_t)ER_TAIL_BYTES;
    if (total > cap) return -2;
    if (read_exact(fd, buf + ER_HEAD_BYTES, total - ER_HEAD_BYTES) < 0) return -1;
    *out_hdr = h;
    *out_len = total;
    return 0;
}

int main(int argc, char **argv) {
    int stage_rank = 0;
    int stage_count = 1;
    int layer_start = 0;
    int layer_end = 4;
    int width = ER_SYNTH_HIDDEN;
    int timeout_ms = 5000;
    bool echo_only = false;
    const char *listen_addr = NULL;
    const char *next_peer = NULL;

    for (int i = 1; i < argc; i++) {
        if (strcmp(argv[i], "--stage-rank") == 0 && i + 1 < argc) stage_rank = atoi(argv[++i]);
        else if (strcmp(argv[i], "--stage-count") == 0 && i + 1 < argc) stage_count = atoi(argv[++i]);
        else if (strcmp(argv[i], "--layers") == 0 && i + 1 < argc) {
            const char *s = argv[++i];
            const char *dots = strstr(s, "..");
            if (!dots) { fprintf(stderr, "invalid --layers %s\n", s); return 2; }
            layer_start = atoi(s);
            layer_end = atoi(dots + 2);
        }
        else if (strcmp(argv[i], "--width") == 0 && i + 1 < argc) width = atoi(argv[++i]);
        else if (strcmp(argv[i], "--listen") == 0 && i + 1 < argc) listen_addr = argv[++i];
        else if (strcmp(argv[i], "--next-peer") == 0 && i + 1 < argc) next_peer = argv[++i];
        else if (strcmp(argv[i], "--timeout-ms") == 0 && i + 1 < argc) timeout_ms = atoi(argv[++i]);
        else if (strcmp(argv[i], "--echo-only") == 0) echo_only = true;
    }

    if (!listen_addr || layer_end <= layer_start) {
        fprintf(stderr, "usage: psionic-ergo-stage --stage-rank R --stage-count N --layers L0..L1 --listen ADDR [--next-peer ADDR]\n");
        return 2;
    }

    signal(SIGPIPE, SIG_IGN);
    struct sigaction sa;
    memset(&sa, 0, sizeof(sa));
    sa.sa_handler = on_signal;
    sigemptyset(&sa.sa_mask);
    sa.sa_flags = 0; /* no SA_RESTART so accept() wakes immediately on SIGTERM/SIGINT */
    sigaction(SIGTERM, &sa, NULL);
    sigaction(SIGINT, &sa, NULL);

    int lfd = open_listener(listen_addr);
    if (lfd < 0) {
        perror("open_listener");
        return 1;
    }

    int span = layer_end - layer_start;
    size_t kv_elems = (size_t)span * ER_SYNTH_KV_PER_LAYER;
    float *k_cache = calloc(kv_elems, sizeof(float));
    float *v_cache = calloc(kv_elems, sizeof(float));
    uint8_t *rx_buf = malloc(ER_MAX_FRAME_BYTES);
    uint8_t *tx_buf = malloc(ER_MAX_FRAME_BYTES);
    float *act_buf = malloc(64 * 8192 * sizeof(float));
    if (!k_cache || !v_cache || !rx_buf || !tx_buf || !act_buf) {
        fprintf(stderr, "oom\n");
        return 1;
    }

    fprintf(stdout, "READY stage=%d/%d layers=%d..%d listen=%s\n",
            stage_rank, stage_count, layer_start, layer_end, listen_addr);
    fflush(stdout);

    int peer_fd = -1;

    while (!g_stop) {
        int cfd = accept(lfd, NULL, NULL);
        if (cfd < 0) {
            if (errno == EINTR) continue;
            break;
        }
        set_timeouts(cfd, timeout_ms);
        int one = 1;
        setsockopt(cfd, IPPROTO_TCP, TCP_NODELAY, &one, sizeof(one));

        while (!g_stop) {
            coax_t_ErWireHeader peek;
            size_t frame_len = 0;
            int rr = read_frame(cfd, rx_buf, ER_MAX_FRAME_BYTES, &peek, &frame_len);
            if (rr != 0) break;

            if (peek.kind == COAX_ErWireKind_cancel) {
                memset(k_cache, 0, kv_elems * sizeof(float));
                memset(v_cache, 0, kv_elems * sizeof(float));
                if (next_peer && peer_fd >= 0) {
                    if (write_exact(peer_fd, rx_buf, frame_len) == 0) {
                        coax_t_ErWireHeader cpeek;
                        size_t clen = 0;
                        if (read_frame(peer_fd, rx_buf, ER_MAX_FRAME_BYTES, &cpeek, &clen) != 0) {
                            close(peer_fd);
                            peer_fd = -1;
                        }
                    } else {
                        close(peer_fd);
                        peer_fd = -1;
                    }
                }
                coax_v_u8 out_v = { tx_buf, ER_MAX_FRAME_BYTES };
                int64_t cn = er_wire_encode_cancel(peek.request_id, stage_rank, peek.stage_from, out_v);
                if (cn > 0) write_exact(cfd, tx_buf, (size_t)cn);
                continue;
            }

            coax_v_u8 rx_v = { rx_buf, (int64_t)frame_len };
            coax_v_f32 act_v = { act_buf, 64 * 8192 };
            coax_t_ErWireHeader hdr = (peek.dtype == COAX_ErWireDtype_bf16)
                ? er_wire_decode_bf16(rx_v, act_v)
                : er_wire_decode_f32(rx_v, act_v);

            if (er_stage_accept(hdr, stage_rank, layer_start, width) != COAX_ErWireStatus_ok) {
                coax_v_u8 out_v = { tx_buf, ER_MAX_FRAME_BYTES };
                int64_t cn = er_wire_encode_cancel(hdr.request_id, stage_rank, hdr.stage_from, out_v);
                if (cn > 0) write_exact(cfd, tx_buf, (size_t)cn);
                continue;
            }

            if (!echo_only) {
                bool ok = true;
                coax_v_f32 kv_k = { k_cache, (int64_t)kv_elems };
                coax_v_f32 kv_v = { v_cache, (int64_t)kv_elems };
                for (int64_t r = 0; r < hdr.rows; r++) {
                    coax_v_f32 row_v = { act_buf + r * hdr.width, hdr.width };
                    if (!er_stage_run_synthetic(layer_start, layer_end, hdr.seq_pos + r, row_v, kv_k, kv_v)) {
                        ok = false;
                        break;
                    }
                }
                if (!ok) {
                    coax_v_u8 out_v = { tx_buf, ER_MAX_FRAME_BYTES };
                    int64_t cn = er_wire_encode_cancel(hdr.request_id, stage_rank, hdr.stage_from, out_v);
                    if (cn > 0) write_exact(cfd, tx_buf, (size_t)cn);
                    continue;
                }
            }

            if (next_peer) {
                if (peer_fd < 0) peer_fd = connect_peer(next_peer, timeout_ms);
                if (peer_fd < 0) break;
                coax_t_ErWireHeader fwd = hdr;
                fwd.kind = COAX_ErWireKind_activation;
                fwd.stage_from = stage_rank;
                fwd.stage_to = stage_rank + 1;
                fwd.layer_next = layer_end;
                coax_v_u8 out_v = { tx_buf, ER_MAX_FRAME_BYTES };
                coax_v_f32 val_v = { act_buf, hdr.rows * hdr.width };
                int64_t fn = (hdr.dtype == COAX_ErWireDtype_bf16)
                    ? er_wire_encode_bf16(fwd, val_v, out_v)
                    : er_wire_encode_f32(fwd, val_v, out_v);
                if (fn <= 0 || write_exact(peer_fd, tx_buf, (size_t)fn) < 0) {
                    close(peer_fd);
                    peer_fd = -1;
                    break;
                }
                coax_t_ErWireHeader rpeek;
                size_t rlen = 0;
                if (read_frame(peer_fd, rx_buf, ER_MAX_FRAME_BYTES, &rpeek, &rlen) != 0) {
                    close(peer_fd);
                    peer_fd = -1;
                    break;
                }
                if (write_exact(cfd, rx_buf, rlen) < 0) break;
            } else {
                coax_t_ErWireHeader rep = hdr;
                rep.kind = COAX_ErWireKind_reply;
                rep.stage_from = stage_rank;
                rep.stage_to = 0;
                rep.layer_next = layer_end;
                coax_v_u8 out_v = { tx_buf, ER_MAX_FRAME_BYTES };
                coax_v_f32 val_v = { act_buf, hdr.rows * hdr.width };
                int64_t rn = (hdr.dtype == COAX_ErWireDtype_bf16)
                    ? er_wire_encode_bf16(rep, val_v, out_v)
                    : er_wire_encode_f32(rep, val_v, out_v);
                if (rn <= 0 || write_exact(cfd, tx_buf, (size_t)rn) < 0) break;
            }
        }
        close(cfd);
    }

    if (peer_fd >= 0) close(peer_fd);
    close(lfd);
    if (strncmp(listen_addr, "unix:", 5) == 0) unlink(listen_addr + 5);
    free(k_cache);
    free(v_cache);
    free(rx_buf);
    free(tx_buf);
    free(act_buf);
    return 0;
}
