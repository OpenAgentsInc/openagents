// Firm reason: 6 (Static aarch64-linux-musl AF_VSOCK bridge daemon for Cowork Linux micro-VM #14270)
#define _GNU_SOURCE
#include <arpa/inet.h>
#include <errno.h>
#include <linux/vm_sockets.h>
#include <netinet/in.h>
#include <pthread.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <unistd.h>

typedef struct {
  int src_fd;
  int dst_fd;
} PumpPair;

typedef struct {
  int client_fd;
  int vsock_fd;
} BridgePair;

static unsigned int g_egress_vsock_port = 10421;

static int write_all(int fd, const uint8_t *buf, size_t len) {
  size_t off = 0;
  while (off < len) {
    ssize_t n = write(fd, buf + off, len - off);
    if (n < 0) {
      if (errno == EINTR) continue;
      if (errno == EAGAIN || errno == EWOULDBLOCK) {
        usleep(1000);
        continue;
      }
      return -1;
    }
    if (n == 0) return -1;
    off += (size_t)n;
  }
  return 0;
}

static void *pump_one_way(void *arg) {
  PumpPair *p = (PumpPair *)arg;
  uint8_t buf[32768];
  for (;;) {
    ssize_t n = read(p->src_fd, buf, sizeof(buf));
    if (n < 0) {
      if (errno == EINTR) continue;
      if (errno == EAGAIN || errno == EWOULDBLOCK) {
        usleep(1000);
        continue;
      }
      break;
    }
    if (n == 0) break;
    if (write_all(p->dst_fd, buf, (size_t)n) != 0) break;
  }
  shutdown(p->dst_fd, SHUT_WR);
  return NULL;
}

static int connect_host_vsock(unsigned int port) {
  int fd = socket(AF_VSOCK, SOCK_STREAM, 0);
  if (fd < 0) return -1;
  struct sockaddr_vm addr;
  memset(&addr, 0, sizeof(addr));
  addr.svm_family = AF_VSOCK;
  addr.svm_cid = VMADDR_CID_HOST;
  addr.svm_port = port;
  if (connect(fd, (struct sockaddr *)&addr, sizeof(addr)) != 0) {
    close(fd);
    return -1;
  }
  return fd;
}

static void *handle_egress_client(void *arg) {
  BridgePair *bp = (BridgePair *)arg;
  PumpPair a = {bp->client_fd, bp->vsock_fd};
  PumpPair b = {bp->vsock_fd, bp->client_fd};
  pthread_t t1, t2;
  if (pthread_create(&t1, NULL, pump_one_way, &a) == 0) {
    if (pthread_create(&t2, NULL, pump_one_way, &b) == 0) {
      pthread_join(t2, NULL);
    }
    pthread_join(t1, NULL);
  }
  close(bp->client_fd);
  close(bp->vsock_fd);
  free(bp);
  return NULL;
}

static void *egress_proxy_listener(void *unused) {
  (void)unused;
  int lfd = socket(AF_INET, SOCK_STREAM, 0);
  if (lfd < 0) return NULL;
  int yes = 1;
  setsockopt(lfd, SOL_SOCKET, SO_REUSEADDR, &yes, sizeof(yes));

  struct sockaddr_in addr;
  memset(&addr, 0, sizeof(addr));
  addr.sin_family = AF_INET;
  addr.sin_port = htons(8118);
  addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);

  if (bind(lfd, (struct sockaddr *)&addr, sizeof(addr)) != 0 || listen(lfd, 32) != 0) {
    close(lfd);
    return NULL;
  }

  for (;;) {
    int cfd = accept(lfd, NULL, NULL);
    if (cfd < 0) {
      if (errno == EINTR) continue;
      usleep(10000);
      continue;
    }
    int vfd = connect_host_vsock(g_egress_vsock_port);
    if (vfd < 0) {
      const char *err_http =
          "HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\nvsock host egress unavailable\n";
      (void)write_all(cfd, (const uint8_t *)err_http, strlen(err_http));
      close(cfd);
      continue;
    }
    BridgePair *bp = (BridgePair *)malloc(sizeof(BridgePair));
    if (!bp) {
      close(cfd);
      close(vfd);
      continue;
    }
    bp->client_fd = cfd;
    bp->vsock_fd = vfd;
    pthread_t tid;
    if (pthread_create(&tid, NULL, handle_egress_client, bp) == 0) {
      pthread_detach(tid);
    } else {
      close(cfd);
      close(vfd);
      free(bp);
    }
  }
}

int main(int argc, char **argv) {
  signal(SIGPIPE, SIG_IGN);
  unsigned int tool_port = 10420;
  if (argc > 1) tool_port = (unsigned int)strtoul(argv[1], NULL, 10);
  if (argc > 2) g_egress_vsock_port = (unsigned int)strtoul(argv[2], NULL, 10);

  setenv("HTTP_PROXY", "http://127.0.0.1:8118", 1);
  setenv("HTTPS_PROXY", "http://127.0.0.1:8118", 1);
  setenv("http_proxy", "http://127.0.0.1:8118", 1);
  setenv("https_proxy", "http://127.0.0.1:8118", 1);
  setenv("PATH", "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin", 1);

  pthread_t egress_tid;
  if (pthread_create(&egress_tid, NULL, egress_proxy_listener, NULL) == 0) {
    pthread_detach(egress_tid);
  }

  int tool_fd = -1;
  for (int attempt = 0; attempt < 200; attempt++) {
    tool_fd = connect_host_vsock(tool_port);
    if (tool_fd >= 0) break;
    usleep(50000);
  }
  if (tool_fd < 0) {
    fprintf(stderr, "oa-cowork-vsockd: failed to connect AF_VSOCK port %u\n", tool_port);
    return 1;
  }

  pid_t pid = fork();
  if (pid < 0) {
    perror("fork");
    close(tool_fd);
    return 1;
  }
  if (pid == 0) {
    if (dup2(tool_fd, STDIN_FILENO) < 0 || dup2(tool_fd, STDOUT_FILENO) < 0) {
      _exit(127);
    }
    if (tool_fd > STDERR_FILENO) {
      close(tool_fd);
    }
    execl("/usr/bin/qjs", "qjs", "-m", "/usr/local/bin/oa-cowork-agent.js", (char *)NULL);
    perror("execl qjs");
    _exit(127);
  }

  close(tool_fd);
  int status = 0;
  while (waitpid(pid, &status, 0) < 0 && errno == EINTR) {
  }
  return WIFEXITED(status) ? WEXITSTATUS(status) : 1;
}
