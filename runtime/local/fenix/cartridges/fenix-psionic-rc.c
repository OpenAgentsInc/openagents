/* Firm reason: 5 (zero-dependency C11 wasm32-wasi Tier-1 Fenix PMW1 cartridge: deterministic shell-free Plan 9 rc repo inspector/checksum/diff utility `psionic-rc.wasm` over Fenix cowfs). */
#include <dirent.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>

/* Compact RFC 6234 SHA-256 for deterministic file verification inside WASI. */
typedef struct {
    uint32_t h[8];
    uint64_t bits;
    uint8_t buf[64];
    size_t len;
} Sha256Ctx;

static const uint32_t K256[64] = {
    0x428a2f98u,0x71374491u,0xb5c0fbcfu,0xe9b5dba5u,0x3956c25bu,0x59f111f1u,0x923f82a4u,0xab1c5ed5u,
    0xd807aa98u,0x12835b01u,0x243185beu,0x550c7dc3u,0x72be5d74u,0x80deb1feu,0x9bdc06a7u,0xc19bf174u,
    0xe49b69c1u,0xefbe4786u,0x0fc19dc6u,0x240ca1ccu,0x2de92c6fu,0x4a7484aau,0x5cb0a9dcu,0x76f988dau,
    0x983e5152u,0xa831c66du,0xb00327c8u,0xbf597fc7u,0xc6e00bf3u,0xd5a79147u,0x06ca6351u,0x14292967u,
    0x27b70a85u,0x2e1b2138u,0x4d2c6dfcu,0x53380d13u,0x650a7354u,0x766a0abbu,0x81c2c92eu,0x92722c85u,
    0xa2bfe8a1u,0xa81a664bu,0xc24b8b70u,0xc76c51a3u,0xd192e819u,0xd6990624u,0xf40e3585u,0x106aa070u,
    0x19a4c116u,0x1e376c08u,0x2748774cu,0x34b0bcb5u,0x391c0cb3u,0x4ed8aa4au,0x5b9cca4fu,0x682e6ff3u,
    0x748f82eeu,0x78a5636fu,0x84c87814u,0x8cc70208u,0x90befffau,0xa4506cebu,0xbef9a3f7u,0xc67178f2u
};

static inline uint32_t rotr32(uint32_t x, uint32_t n) { return (x >> n) | (x << (32u - n)); }

static void sha256_block(Sha256Ctx *c, const uint8_t b[64]) {
    uint32_t w[64];
    for (int i = 0; i < 16; i++) {
        w[i] = ((uint32_t)b[i * 4] << 24) | ((uint32_t)b[i * 4 + 1] << 16) |
               ((uint32_t)b[i * 4 + 2] << 8) | (uint32_t)b[i * 4 + 3];
    }
    for (int i = 16; i < 64; i++) {
        uint32_t s0 = rotr32(w[i - 15], 7) ^ rotr32(w[i - 15], 18) ^ (w[i - 15] >> 3);
        uint32_t s1 = rotr32(w[i - 2], 17) ^ rotr32(w[i - 2], 19) ^ (w[i - 2] >> 10);
        w[i] = w[i - 16] + s0 + w[i - 7] + s1;
    }
    uint32_t a=c->h[0],bb=c->h[1],cc=c->h[2],d=c->h[3],e=c->h[4],f=c->h[5],g=c->h[6],hh=c->h[7];
    for (int i = 0; i < 64; i++) {
        uint32_t S1 = rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25);
        uint32_t ch = (e & f) ^ ((~e) & g);
        uint32_t t1 = hh + S1 + ch + K256[i] + w[i];
        uint32_t S0 = rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22);
        uint32_t maj = (a & bb) ^ (a & cc) ^ (bb & cc);
        uint32_t t2 = S0 + maj;
        hh = g; g = f; f = e; e = d + t1; d = cc; cc = bb; bb = a; a = t1 + t2;
    }
    c->h[0]+=a; c->h[1]+=bb; c->h[2]+=cc; c->h[3]+=d;
    c->h[4]+=e; c->h[5]+=f; c->h[6]+=g; c->h[7]+=hh;
}

static void sha256_init(Sha256Ctx *c) {
    c->h[0]=0x6a09e667u; c->h[1]=0xbb67ae85u; c->h[2]=0x3c6ef372u; c->h[3]=0xa54ff53au;
    c->h[4]=0x510e527fu; c->h[5]=0x9b05688cu; c->h[6]=0x1f83d9abu; c->h[7]=0x5be0cd19u;
    c->bits = 0; c->len = 0;
}

static void sha256_update(Sha256Ctx *c, const uint8_t *data, size_t n) {
    c->bits += (uint64_t)n * 8u;
    while (n > 0) {
        size_t take = 64 - c->len;
        if (take > n) take = n;
        memcpy(c->buf + c->len, data, take);
        c->len += take; data += take; n -= take;
        if (c->len == 64) { sha256_block(c, c->buf); c->len = 0; }
    }
}

static void sha256_final(Sha256Ctx *c, uint8_t out[32]) {
    c->buf[c->len++] = 0x80u;
    if (c->len > 56) {
        memset(c->buf + c->len, 0, 64 - c->len);
        sha256_block(c, c->buf);
        c->len = 0;
    }
    memset(c->buf + c->len, 0, 56 - c->len);
    for (int i = 0; i < 8; i++) c->buf[56 + i] = (uint8_t)(c->bits >> (56 - i * 8));
    sha256_block(c, c->buf);
    for (int i = 0; i < 8; i++) {
        out[i*4] = (uint8_t)(c->h[i] >> 24); out[i*4+1] = (uint8_t)(c->h[i] >> 16);
        out[i*4+2] = (uint8_t)(c->h[i] >> 8); out[i*4+3] = (uint8_t)(c->h[i]);
    }
}

static int cmp_str(const void *a, const void *b) {
    return strcmp(*(const char *const *)a, *(const char *const *)b);
}

static int cmd_ls(const char *dir_path) {
    DIR *d = opendir(dir_path);
    if (!d) { fprintf(stderr, "psionic-rc: ls failed: %s\n", dir_path); return 1; }
    char **names = NULL; size_t n = 0, cap = 0;
    struct dirent *ent;
    while ((ent = readdir(d)) != NULL) {
        if (strcmp(ent->d_name, ".") == 0 || strcmp(ent->d_name, "..") == 0) continue;
        if (n == cap) {
            cap = cap ? cap * 2 : 32;
            char **nx = (char **)realloc(names, cap * sizeof(char *));
            if (!nx) break;
            names = nx;
        }
        names[n++] = strdup(ent->d_name);
    }
    closedir(d);
    if (n > 1) qsort(names, n, sizeof(char *), cmp_str);
    for (size_t i = 0; i < n; i++) {
        char full[4096];
        snprintf(full, sizeof(full), "%s/%s", dir_path, names[i]);
        struct stat st;
        int is_dir = (stat(full, &st) == 0 && S_ISDIR(st.st_mode));
        printf("%s%s\n", names[i], is_dir ? "/" : "");
        free(names[i]);
    }
    free(names);
    return 0;
}

static int cmd_sha256(const char *path) {
    FILE *fp = fopen(path, "rb");
    if (!fp) { fprintf(stderr, "psionic-rc: cannot open %s\n", path); return 1; }
    Sha256Ctx ctx; sha256_init(&ctx);
    uint8_t buf[4096]; size_t nr;
    while ((nr = fread(buf, 1, sizeof(buf), fp)) > 0) sha256_update(&ctx, buf, nr);
    fclose(fp);
    uint8_t dig[32]; sha256_final(&ctx, dig);
    for (int i = 0; i < 32; i++) printf("%02x", dig[i]);
    printf("  %s\n", path);
    return 0;
}

static int cmd_wc(const char *path) {
    FILE *fp = fopen(path, "rb");
    if (!fp) { fprintf(stderr, "psionic-rc: cannot open %s\n", path); return 1; }
    long lines = 0, words = 0, bytes = 0;
    int in_w = 0, c;
    while ((c = fgetc(fp)) != EOF) {
        bytes++;
        if (c == '\n') lines++;
        if (c == ' ' || c == '\t' || c == '\n' || c == '\r') in_w = 0;
        else if (!in_w) { in_w = 1; words++; }
    }
    fclose(fp);
    printf("%ld %ld %ld %s\n", lines, words, bytes, path);
    return 0;
}

static int cmd_cat(const char *path, int start_line, int end_line) {
    FILE *fp = fopen(path, "rb");
    if (!fp) { fprintf(stderr, "psionic-rc: cannot open %s\n", path); return 1; }
    char buf[16384];
    int ln = 0;
    while (fgets(buf, sizeof(buf), fp)) {
        ln++;
        if (ln < start_line) continue;
        if (end_line > 0 && ln > end_line) break;
        printf("%d:%s", ln, buf);
        if (buf[0] && buf[strlen(buf) - 1] != '\n') putchar('\n');
    }
    fclose(fp);
    return 0;
}

static int cmd_diff(const char *a_path, const char *b_path) {
    FILE *fa = fopen(a_path, "rb");
    FILE *fb = fopen(b_path, "rb");
    if (!fa || !fb) {
        if (fa) fclose(fa);
        if (fb) fclose(fb);
        fprintf(stderr, "psionic-rc: diff cannot open %s or %s\n", a_path, b_path);
        return 2;
    }
    char la[4096], lb[4096];
    int ln = 0, diffs = 0;
    for (;;) {
        char *ra = fgets(la, sizeof(la), fa);
        char *rb = fgets(lb, sizeof(lb), fb);
        if (!ra && !rb) break;
        ln++;
        if (!ra || !rb || strcmp(la, lb) != 0) {
            if (diffs == 0) printf("--- %s\n+++ %s\n", a_path, b_path);
            diffs++;
            if (ra) printf("-%d:%s%s", ln, la, (la[0] && la[strlen(la)-1]=='\n') ? "" : "\n");
            if (rb) printf("+%d:%s%s", ln, lb, (lb[0] && lb[strlen(lb)-1]=='\n') ? "" : "\n");
        }
    }
    fclose(fa); fclose(fb);
    return diffs > 0 ? 1 : 0;
}

static int cmd_write(const char *path, const char *text) {
    FILE *fp = fopen(path, "wb");
    if (!fp) { fprintf(stderr, "psionic-rc: cannot write %s\n", path); return 4; }
    fwrite(text, 1, strlen(text), fp);
    fclose(fp);
    printf("wrote %zu bytes -> %s\n", strlen(text), path);
    return 0;
}

int main(int argc, char **argv) {
    if (argc < 2) {
        fprintf(stderr, "usage: psionic-rc.wasm <ls|stat|sha256|wc|cat|diff|write> [args...]\n");
        return 2;
    }
    const char *op = argv[1];
    if (strcmp(op, "ls") == 0) {
        return cmd_ls(argc >= 3 ? argv[2] : ".");
    }
    if (strcmp(op, "stat") == 0 && argc >= 3) {
        struct stat st;
        if (stat(argv[2], &st) != 0) { fprintf(stderr, "psionic-rc: stat failed: %s\n", argv[2]); return 1; }
        printf("%s type=%s bytes=%lld\n", argv[2], S_ISDIR(st.st_mode) ? "dir" : "file", (long long)st.st_size);
        return 0;
    }
    if (strcmp(op, "sha256") == 0 && argc >= 3) {
        return cmd_sha256(argv[2]);
    }
    if (strcmp(op, "wc") == 0 && argc >= 3) {
        return cmd_wc(argv[2]);
    }
    if (strcmp(op, "cat") == 0 && argc >= 3) {
        int s = argc >= 4 ? atoi(argv[3]) : 1;
        int e = argc >= 5 ? atoi(argv[4]) : 0;
        return cmd_cat(argv[2], s > 0 ? s : 1, e);
    }
    if (strcmp(op, "diff") == 0 && argc >= 4) {
        return cmd_diff(argv[2], argv[3]);
    }
    if (strcmp(op, "write") == 0 && argc >= 4) {
        return cmd_write(argv[2], argv[3]);
    }
    fprintf(stderr, "psionic-rc: unknown or incomplete subcommand '%s'\n", op);
    return 2;
}
