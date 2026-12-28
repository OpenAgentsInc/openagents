/* Firm reason: 5 (thin C11 bridge linking #authority fenix-ns-policy.coax and psionic-exec-call.c into Swift on macOS Desktop and iOS Mobile — FTE-v1.1 #15097) */
#ifndef _WIN32
#ifndef _DARWIN_C_SOURCE
#define _DARWIN_C_SOURCE 1
#endif
#ifndef _POSIX_C_SOURCE
#define _POSIX_C_SOURCE 200809L
#endif
#endif

#include "fenix-tassadar-bridge.h"
#include "fenix_ns_policy.h"
#ifdef FENIX_WITH_WASM_CARTRIDGE_COAX
#include "fenix_wasm_cartridge.h"
#endif
#include "psionic-exec-call.h"

#include <ctype.h>
#include <errno.h>
#include <inttypes.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <time.h>

#define FT_EV_VALUE_MAX   67108864LL
#define FT_TM_PROGRAM_MAX 256
#define FT_TM_STACK_MAX   32
#define FT_TM_LOCALS      8
#define FT_TM_CELLS       64
#define FT_TM_OUTPUTS     64

/* ---- Minimal FIPS 180-4 SHA-256 (prefix-isolated) ---- */
typedef struct {
    uint32_t h[8];
    uint64_t total_bits;
    uint8_t  buf[64];
    size_t   buf_len;
} FtSha256;

static const uint32_t ft_sha_k[64] = {
    0x428a2f98u,0x71374491u,0xb5c0fbcfu,0xe9b5dba5u,0x3956c25bu,0x59f111f1u,0x923f82a4u,0xab1c5ed5u,
    0xd807aa98u,0x12835b01u,0x243185beu,0x550c7dc3u,0x72be5d74u,0x80deb1feu,0x9bdc06a7u,0xc19bf174u,
    0xe49b69c1u,0xefbe4786u,0x0fc19dc6u,0x240ca1ccu,0x2de92c6fu,0x4a7484aau,0x5cb0a9dcu,0x76f988dau,
    0x983e5152u,0xa831c66du,0xb00327c8u,0xbf597fc7u,0xc6e00bf3u,0xd5a79147u,0x06ca6351u,0x14292967u,
    0x27b70a85u,0x2e1b2138u,0x4d2c6dfcu,0x53380d13u,0x650a7354u,0x766a0abbu,0x81c2c92eu,0x92722c85u,
    0xa2bfe8a1u,0xa81a664bu,0xc24b8b70u,0xc76c51a3u,0xd192e819u,0xd6990624u,0xf40e3585u,0x106aa070u,
    0x19a4c116u,0x1e376c08u,0x2748774cu,0x34b0bcb5u,0x391c0cb3u,0x4ed8aa4au,0x5b9cca4fu,0x682e6ff3u,
    0x748f82eeu,0x78a5636fu,0x84c87814u,0x8cc70208u,0x90befffau,0xa4506cebu,0xbef9a3f7u,0xc67178f2u,
};

static inline uint32_t ft_rotr32(uint32_t x, unsigned n) { return (x >> n) | (x << (32u - n)); }

static void ft_sha_block(FtSha256 *s, const uint8_t blk[64]) {
    uint32_t w[64];
    for (int i = 0; i < 16; i++) {
        w[i] = ((uint32_t)blk[i * 4] << 24) | ((uint32_t)blk[i * 4 + 1] << 16) |
               ((uint32_t)blk[i * 4 + 2] << 8) | (uint32_t)blk[i * 4 + 3];
    }
    for (int i = 16; i < 64; i++) {
        uint32_t s0 = ft_rotr32(w[i - 15], 7) ^ ft_rotr32(w[i - 15], 18) ^ (w[i - 15] >> 3);
        uint32_t s1 = ft_rotr32(w[i - 2], 17) ^ ft_rotr32(w[i - 2], 19) ^ (w[i - 2] >> 10);
        w[i] = w[i - 16] + s0 + w[i - 7] + s1;
    }
    uint32_t a = s->h[0], b = s->h[1], c = s->h[2], d = s->h[3];
    uint32_t e = s->h[4], f = s->h[5], g = s->h[6], h = s->h[7];
    for (int i = 0; i < 64; i++) {
        uint32_t S1 = ft_rotr32(e, 6) ^ ft_rotr32(e, 11) ^ ft_rotr32(e, 25);
        uint32_t ch = (e & f) ^ ((~e) & g);
        uint32_t t1 = h + S1 + ch + ft_sha_k[i] + w[i];
        uint32_t S0 = ft_rotr32(a, 2) ^ ft_rotr32(a, 13) ^ ft_rotr32(a, 22);
        uint32_t maj = (a & b) ^ (a & c) ^ (b & c);
        uint32_t t2 = S0 + maj;
        h = g; g = f; f = e; e = d + t1; d = c; c = b; b = a; a = t1 + t2;
    }
    s->h[0] += a; s->h[1] += b; s->h[2] += c; s->h[3] += d;
    s->h[4] += e; s->h[5] += f; s->h[6] += g; s->h[7] += h;
}

static void ft_sha_init(FtSha256 *s) {
    memset(s, 0, sizeof(*s));
    s->h[0] = 0x6a09e667u; s->h[1] = 0xbb67ae85u; s->h[2] = 0x3c6ef372u; s->h[3] = 0xa54ff53au;
    s->h[4] = 0x510e527fu; s->h[5] = 0x9b05688cu; s->h[6] = 0x1f83d9abu; s->h[7] = 0x5be0cd19u;
}

static void ft_sha_update(FtSha256 *s, const void *data, size_t len) {
    const uint8_t *p = (const uint8_t *)data;
    s->total_bits += (uint64_t)len * 8ULL;
    while (len > 0) {
        size_t take = 64u - s->buf_len;
        if (take > len) take = len;
        memcpy(s->buf + s->buf_len, p, take);
        s->buf_len += take;
        p += take;
        len -= take;
        if (s->buf_len == 64u) {
            ft_sha_block(s, s->buf);
            s->buf_len = 0;
        }
    }
}

static void ft_sha_final(FtSha256 *s, uint8_t out32[32]) {
    s->buf[s->buf_len++] = 0x80u;
    if (s->buf_len > 56u) {
        memset(s->buf + s->buf_len, 0, 64u - s->buf_len);
        ft_sha_block(s, s->buf);
        s->buf_len = 0;
    }
    memset(s->buf + s->buf_len, 0, 56u - s->buf_len);
    for (int i = 0; i < 8; i++) s->buf[56 + i] = (uint8_t)(s->total_bits >> (56 - i * 8));
    ft_sha_block(s, s->buf);
    for (int i = 0; i < 8; i++) {
        out32[i * 4 + 0] = (uint8_t)((s->h[i] >> 24) & 0xffu);
        out32[i * 4 + 1] = (uint8_t)((s->h[i] >> 16) & 0xffu);
        out32[i * 4 + 2] = (uint8_t)((s->h[i] >> 8) & 0xffu);
        out32[i * 4 + 3] = (uint8_t)(s->h[i] & 0xffu);
    }
}

static void ft_sha_bytes_hex(const void *data, size_t len, uint8_t out32[32], char out_hex[65]) {
    FtSha256 s;
    ft_sha_init(&s);
    if (data && len > 0) ft_sha_update(&s, data, len);
    ft_sha_final(&s, out32);
    ps_exec_hex32(out32, out_hex);
}

static double ft_now_ms(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (double)ts.tv_sec * 1000.0 + (double)ts.tv_nsec * 1e-6;
}

static void ft_compute_vm_commit_hex(const uint8_t *bc, size_t bc_len,
                                     const uint8_t *si1, size_t si1_len,
                                     const uint8_t *si2, size_t si2_len,
                                     const uint8_t *so, size_t so_len,
                                     int32_t exit_code, int32_t fuel_used,
                                     char out_hex[65]) {
    FtSha256 s;
    ft_sha_init(&s);
    if (bc && bc_len > 0) ft_sha_update(&s, bc, bc_len);
    if (si1 && si1_len > 0) ft_sha_update(&s, si1, si1_len);
    if (si2 && si2_len > 0) ft_sha_update(&s, si2, si2_len);
    if (so && so_len > 0) ft_sha_update(&s, so, so_len);
    uint8_t tail[12];
    uint32_t ec = (uint32_t)exit_code;
    uint64_t fu = (uint64_t)(fuel_used < 0 ? 0 : fuel_used);
    tail[0] = (uint8_t)(ec & 0xffu);
    tail[1] = (uint8_t)((ec >> 8) & 0xffu);
    tail[2] = (uint8_t)((ec >> 16) & 0xffu);
    tail[3] = (uint8_t)((ec >> 24) & 0xffu);
    for (int i = 0; i < 8; i++) tail[4 + i] = (uint8_t)((fu >> (i * 8)) & 0xffu);
    ft_sha_update(&s, tail, 12u);
    uint8_t d[32];
    ft_sha_final(&s, d);
    ps_exec_hex32(d, out_hex);
}

/* ---- #authority FenixNS Policy C-ABI Wrappers ---- */

const char *fenix_tassadar_receipt_schema_id(void) {
    static char buf[64];
    coax_string s = fenix_ns_receipt_schema_id();
    size_t n = (s.count > 0 && (size_t)s.count < sizeof(buf)) ? (size_t)s.count : 0u;
    if (n > 0 && s.data) memcpy(buf, s.data, n);
    buf[n] = '\0';
    return buf;
}

const char *fenix_tassadar_artifact_schema_id(void) {
    static char buf[64];
    coax_string s = fenix_ns_artifact_schema_id();
    size_t n = (s.count > 0 && (size_t)s.count < sizeof(buf)) ? (size_t)s.count : 0u;
    if (n > 0 && s.data) memcpy(buf, s.data, n);
    buf[n] = '\0';
    return buf;
}

int32_t fenix_tassadar_path_safe(const char *path, size_t len) {
    coax_string s = { path ? path : "", (int64_t)len };
    return (int32_t)fenix_ns_path_safe(s);
}

int32_t fenix_tassadar_parse_mount_mode(const char *spec, size_t len) {
    coax_string s = { spec ? spec : "", (int64_t)len };
    return (int32_t)fenix_ns_parse_mount_mode(s);
}

int32_t fenix_tassadar_check_mount_access(int32_t mode, bool want_write, const char *path, size_t len) {
    coax_string s = { path ? path : "", (int64_t)len };
    return (int32_t)fenix_ns_check_mount_access((int64_t)mode, want_write, s);
}

int32_t fenix_tassadar_check_rename_hops(int32_t hops) {
    return (int32_t)fenix_ns_check_rename_hops((int64_t)hops);
}

int32_t fenix_tassadar_validate_bind_slice(int32_t target_core, int32_t bind_kind,
                                           int64_t off, int64_t slice_len, int64_t file_len) {
    return (int32_t)fenix_ns_validate_bind_slice((int64_t)target_core, (int64_t)bind_kind, off, slice_len, file_len);
}

int32_t fenix_tassadar_validate_bind_int(int32_t target_core, int64_t v) {
    return (int32_t)fenix_ns_validate_bind_int((int64_t)target_core, v);
}

int32_t fenix_tassadar_validate_budgets(int32_t init_ms, int32_t call_ms,
                                        int32_t init_fuel, int32_t call_fuel) {
    return (int32_t)fenix_ns_validate_budgets((int64_t)init_ms, (int64_t)call_ms,
                                              (int64_t)init_fuel, (int64_t)call_fuel);
}

int32_t fenix_tassadar_validate_diff_hunk_step(int64_t old_start, int64_t old_count,
                                               int64_t new_start, int64_t new_count,
                                               int64_t min_next_old_start, int64_t running_delta) {
    return (int32_t)fenix_ns_validate_diff_hunk_step(old_start, old_count, new_start, new_count,
                                                     min_next_old_start, running_delta);
}

/* ---- Ch. 226 exec-vm-v1 Parser & Pre-Bound Memory Evaluator ---- */

typedef struct {
    uint8_t code;
    int64_t arg;
} FtOp;

static int ft_parse_opcode(const char *s, size_t n) {
    if (n == 4 && strncasecmp(s, "push", 4) == 0)  return 0;
    if (n == 3 && strncasecmp(s, "get", 3) == 0)   return 1;
    if (n == 3 && strncasecmp(s, "set", 3) == 0)   return 2;
    if (n == 3 && strncasecmp(s, "add", 3) == 0)   return 3;
    if (n == 3 && strncasecmp(s, "sub", 3) == 0)   return 4;
    if (n == 3 && strncasecmp(s, "mul", 3) == 0)   return 5;
    if (n == 4 && strncasecmp(s, "load", 4) == 0)  return 6;
    if (n == 5 && strncasecmp(s, "store", 5) == 0) return 7;
    if (n == 4 && strncasecmp(s, "brif", 4) == 0)  return 8;
    if (n == 3 && strncasecmp(s, "out", 3) == 0)   return 9;
    if (n == 3 && strncasecmp(s, "ret", 3) == 0)   return 10;
    return -1;
}

static int ft_hex_nib(char c) {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    if (c >= 'A' && c <= 'F') return c - 'A' + 10;
    return -1;
}

static int ft_parse_program(const char *body, size_t body_len,
                            FtOp *out_ops, int max_ops,
                            uint8_t *out_bc, size_t bc_cap, size_t *out_bc_len) {
    if (!body || body_len == 0 || !out_ops || max_ops < 1) return -1;
    const char *p = body;
    const char *end = body + body_len;
    while (p < end && isspace((unsigned char)*p)) p++;
    while (end > p && isspace((unsigned char)end[-1])) end--;
    if (p >= end) return -1;

    int count = 0;
    if ((size_t)(end - p) >= 4u && strncasecmp(p, "hex:", 4) == 0) {
        p += 4;
        uint8_t raw[FT_TM_PROGRAM_MAX * 5];
        size_t rn = 0;
        while (p < end) {
            while (p < end && isspace((unsigned char)*p)) p++;
            if (p >= end) break;
            if (p + 1 >= end) return -1;
            int hi = ft_hex_nib(p[0]);
            int lo = ft_hex_nib(p[1]);
            if (hi < 0 || lo < 0 || rn >= sizeof(raw)) return -1;
            raw[rn++] = (uint8_t)((hi << 4) | lo);
            p += 2;
        }
        if (rn == 0 || (rn % 5u) != 0u) return -1;
        count = (int)(rn / 5u);
        if (count > max_ops) return -1;
        for (int i = 0; i < count; i++) {
            out_ops[i].code = raw[i * 5];
            uint32_t u = ((uint32_t)raw[i * 5 + 1]) | ((uint32_t)raw[i * 5 + 2] << 8) |
                         ((uint32_t)raw[i * 5 + 3] << 16) | ((uint32_t)raw[i * 5 + 4] << 24);
            out_ops[i].arg = (int64_t)(int32_t)u;
        }
    } else {
        while (p < end) {
            while (p < end && (isspace((unsigned char)*p) || *p == ';' || *p == ',')) p++;
            if (p >= end) break;
            if (count >= max_ops) return -1;
            const char *tok0 = p;
            while (p < end && isalpha((unsigned char)*p)) p++;
            int code = ft_parse_opcode(tok0, (size_t)(p - tok0));
            if (code < 0) return -1;
            int64_t arg = 0;
            if (code == 0 || code == 1 || code == 2 || code == 8) {
                while (p < end && (*p == ' ' || *p == '\t')) p++;
                if (p >= end) return -1;
                char numbuf[32];
                size_t nl = 0;
                if (*p == '-' || *p == '+') numbuf[nl++] = *p++;
                while (p < end && isdigit((unsigned char)*p) && nl + 1u < sizeof(numbuf)) numbuf[nl++] = *p++;
                if (nl == 0 || (nl == 1 && (numbuf[0] == '-' || numbuf[0] == '+'))) return -1;
                numbuf[nl] = '\0';
                errno = 0;
                char *ep = NULL;
                long long v = strtoll(numbuf, &ep, 10);
                if (errno == ERANGE || !ep || *ep != '\0') return -1;
                arg = (int64_t)v;
            }
            out_ops[count].code = (uint8_t)code;
            out_ops[count].arg = arg;
            count++;
        }
    }
    if (count < 1) return -1;

    size_t need = (size_t)count * 5u;
    if (out_bc && bc_cap >= need) {
        for (int i = 0; i < count; i++) {
            out_bc[i * 5 + 0] = out_ops[i].code;
            uint32_t u = (uint32_t)(int32_t)out_ops[i].arg;
            out_bc[i * 5 + 1] = (uint8_t)(u & 0xffu);
            out_bc[i * 5 + 2] = (uint8_t)((u >> 8) & 0xffu);
            out_bc[i * 5 + 3] = (uint8_t)((u >> 16) & 0xffu);
            out_bc[i * 5 + 4] = (uint8_t)((u >> 24) & 0xffu);
        }
        if (out_bc_len) *out_bc_len = need;
    } else if (out_bc_len) {
        *out_bc_len = 0;
    }
    return count;
}

void fenix_tassadar_eval_exec_vm(const char *program, size_t program_len,
                                 const int32_t *bind_cells, size_t bind_count,
                                 const uint8_t *bind_canonical, size_t bind_canonical_len,
                                 int32_t fuel_max, bool dump_on_trap,
                                 FenixTassadarResult *out) {
    if (!out) return;
    memset(out, 0, sizeof(*out));
    double t0 = ft_now_ms();

    uint8_t call_sha32[32], core_sha32[32], bind_sha32[32];
    ft_sha_bytes_hex(program ? program : "", program_len, call_sha32, out->call_payload_sha256);
    ft_sha_bytes_hex(bind_canonical, bind_canonical_len, bind_sha32, out->bind_spec_sha256);
    memcpy(core_sha32, call_sha32, 32u);
    memcpy(out->core_module_sha256, out->call_payload_sha256, 65u);

    PsExecTrapKind trap = PS_EXEC_TRAP_OK;
    int32_t fuel_used = 0;
    int32_t last_pc = 0;
    int32_t last_op = 0;
    uint8_t bc_buf[FT_TM_PROGRAM_MAX * 5];
    size_t bc_len = 0;

    if (fenix_ns_validate_budgets(0, 250, 0, (int64_t)fuel_max) != 0) {
        trap = PS_EXEC_TRAP_OUT_OF_FUEL;
    } else {
        FtOp ops[FT_TM_PROGRAM_MAX];
        int n_ops = ft_parse_program(program, program_len, ops, FT_TM_PROGRAM_MAX, bc_buf, sizeof(bc_buf), &bc_len);
        if (n_ops < 1) {
            trap = PS_EXEC_TRAP_MALFORMED;
        } else {
            ft_sha_bytes_hex(bc_buf, bc_len, core_sha32, out->core_module_sha256);
            for (int i = 0; i < n_ops; i++) {
                if (ops[i].code > 10u) { trap = PS_EXEC_TRAP_BAD_OPCODE; break; }
                if (ops[i].code == 0u && (ops[i].arg < -FT_EV_VALUE_MAX || ops[i].arg > FT_EV_VALUE_MAX)) {
                    trap = PS_EXEC_TRAP_MALFORMED; break;
                }
                if ((ops[i].code == 1u || ops[i].code == 2u) && (ops[i].arg < 0 || ops[i].arg >= FT_TM_LOCALS)) {
                    trap = PS_EXEC_TRAP_MALFORMED; break;
                }
                if (ops[i].code == 8u && (ops[i].arg < 0 || ops[i].arg >= n_ops)) {
                    trap = PS_EXEC_TRAP_BRANCH; break;
                }
            }

            int64_t cells[FT_TM_CELLS];
            memset(cells, 0, sizeof(cells));
            if (trap == PS_EXEC_TRAP_OK && bind_count > 0) {
                if (bind_count > FT_TM_CELLS || !bind_cells) {
                    trap = PS_EXEC_TRAP_MEM_LIMIT;
                } else {
                    for (size_t i = 0; i < bind_count; i++) {
                        int64_t v = (int64_t)bind_cells[i];
                        if (fenix_ns_validate_bind_int(0, v) != 0) {
                            trap = PS_EXEC_TRAP_MALFORMED;
                            break;
                        }
                        cells[i] = v;
                    }
                }
            }

            if (trap == PS_EXEC_TRAP_OK) {
                int64_t stack[FT_TM_STACK_MAX];
                int64_t locals[FT_TM_LOCALS];
                int64_t stage_out[FT_TM_OUTPUTS];
                memset(stack, 0, sizeof(stack));
                memset(locals, 0, sizeof(locals));
                int depth = 0, outs = 0, ip = 0, steps = 0;

                while (1) {
                    if (ip == n_ops) { trap = PS_EXEC_TRAP_FELL; last_pc = ip; break; }
                    if (steps >= fuel_max) { trap = PS_EXEC_TRAP_OUT_OF_FUEL; last_pc = ip; break; }
                    FtOp op = ops[ip];
                    last_pc = ip;
                    last_op = (int32_t)op.code;
                    int need = (op.code == 3u || op.code == 4u || op.code == 5u || op.code == 7u) ? 2 :
                               (op.code == 2u || op.code == 6u || op.code == 8u || op.code == 9u) ? 1 : 0;
                    if (depth < need) { trap = PS_EXEC_TRAP_STACK_UNDERFLOW; break; }
                    bool pushes = (op.code == 0u || op.code == 1u);
                    if (pushes && depth >= FT_TM_STACK_MAX) { trap = PS_EXEC_TRAP_STACK_OVERFLOW; break; }
                    int next_ip = ip + 1;
                    if (op.code == 0u) { stack[depth++] = op.arg; }
                    else if (op.code == 1u) { stack[depth++] = locals[op.arg]; }
                    else if (op.code == 2u) { locals[op.arg] = stack[--depth]; }
                    else if (op.code == 3u || op.code == 4u || op.code == 5u) {
                        int64_t a = stack[depth - 2], b = stack[depth - 1];
                        int64_t v = (op.code == 3u) ? (a + b) : (op.code == 4u) ? (a - b) : (a * b);
                        if (v < -FT_EV_VALUE_MAX || v > FT_EV_VALUE_MAX) { trap = PS_EXEC_TRAP_ARITHMETIC; break; }
                        stack[depth - 2] = v;
                        depth -= 1;
                    } else if (op.code == 6u) {
                        int64_t addr = stack[depth - 1];
                        if (addr < 0 || addr >= FT_TM_CELLS) { trap = PS_EXEC_TRAP_ADDRESS; break; }
                        stack[depth - 1] = cells[addr];
                    } else if (op.code == 7u) {
                        int64_t addr = stack[depth - 2], val = stack[depth - 1];
                        if (addr < 0 || addr >= FT_TM_CELLS) { trap = PS_EXEC_TRAP_ADDRESS; break; }
                        cells[addr] = val;
                        depth -= 2;
                    } else if (op.code == 8u) {
                        int64_t cond = stack[--depth];
                        if (cond != 0) next_ip = (int)op.arg;
                    } else if (op.code == 9u) {
                        if (outs >= FT_TM_OUTPUTS) { trap = PS_EXEC_TRAP_OUTPUT_LIMIT; break; }
                        stage_out[outs++] = stack[--depth];
                    } else {
                        steps++;
                        break;
                    }
                    steps++;
                    ip = next_ip;
                }
                fuel_used = steps;
                if (trap == PS_EXEC_TRAP_OK) {
                    size_t pos = 0;
                    for (int i = 0; i < outs; i++) {
                        int w = snprintf(out->stdout_buf + pos, sizeof(out->stdout_buf) - pos,
                                         "%s%" PRId64, (i > 0) ? "," : "", stage_out[i]);
                        if (w < 0 || pos + (size_t)w >= sizeof(out->stdout_buf)) {
                            trap = PS_EXEC_TRAP_OUTPUT_LIMIT;
                            out->stdout_buf[0] = '\0';
                            pos = 0;
                            break;
                        }
                        pos += (size_t)w;
                    }
                    out->stdout_len = pos;
                } else if (dump_on_trap) {
                    out->trap_snapshot_enabled = true;
                    out->trap_pc = last_pc;
                    out->trap_last_op = last_op;
                    int top_n = depth < FENIX_TASSADAR_MAX_STACK_TOP ? depth : FENIX_TASSADAR_MAX_STACK_TOP;
                    out->trap_stack_top_count = top_n;
                    for (int k = 0; k < top_n; k++) {
                        out->trap_stack_top[k] = stack[depth - 1 - k];
                    }
                }
            }
        }
    }

    const char *lbl = ps_exec_trap_label(trap);
    if (lbl && strncmp(lbl, "trap:", 5) == 0) lbl += 5;
    snprintf(out->trap_kind, sizeof(out->trap_kind), "%s", lbl ? lbl : "malformed");
    out->ok = (trap == PS_EXEC_TRAP_OK);
    out->exit_code = (int32_t)trap;
    out->fuel_used = fuel_used;
    out->loss_mask = 0;

    int xml_w = snprintf(out->result_xml, sizeof(out->result_xml),
                         "<exec_result status=\"%s\" fuel=\"%d\" exit_code=\"%d\">%.*s</exec_result>",
                         out->trap_kind, out->fuel_used, out->exit_code,
                         (int)out->stdout_len, out->stdout_buf);
    out->result_xml_len = (xml_w > 0 && (size_t)xml_w < sizeof(out->result_xml)) ? (size_t)xml_w : 0u;

    ft_compute_vm_commit_hex(bc_len > 0 ? bc_buf : core_sha32, bc_len > 0 ? bc_len : 32u,
                             (const uint8_t *)(program ? program : ""), program_len,
                             bind_canonical, bind_canonical_len,
                             (const uint8_t *)out->stdout_buf, out->stdout_len,
                             out->exit_code, out->fuel_used,
                             out->vm_commit_sha256);
    out->exec_ms = ft_now_ms() - t0;
}

static void ft_sha_update_wasm_call(FtSha256 *s, const char *cid, size_t cid_len,
                                    const int32_t *params, size_t param_count) {
    if (cid && cid_len > 0) ft_sha_update(s, cid, cid_len);
    ft_sha_update(s, ":", 1u);
    for (size_t i = 0; i < param_count; i++) {
        uint32_t u = (uint32_t)(params ? params[i] : 0);
        uint8_t le[4] = {
            (uint8_t)(u & 0xffu),
            (uint8_t)((u >> 8) & 0xffu),
            (uint8_t)((u >> 16) & 0xffu),
            (uint8_t)((u >> 24) & 0xffu)
        };
        ft_sha_update(s, le, 4u);
    }
}

#ifdef FENIX_WITH_WASM_CARTRIDGE_COAX
static pthread_once_t ft_wc_diff_once = PTHREAD_ONCE_INIT;
static int ft_wc_diff_admitted = 0;

static void *ft_wc_verify_diff_worker(void *unused) {
    (void)unused;
    ft_wc_diff_admitted = (fenix_wc_verify_diff_hunk_core() == COAX_WcStatus_ok) ? 1 : 0;
    return NULL;
}

static void ft_wc_verify_diff_init(void) {
    pthread_attr_t attr;
    if (pthread_attr_init(&attr) == 0) {
        (void)pthread_attr_setstacksize(&attr, 4u * 1024u * 1024u);
        pthread_t th;
        if (pthread_create(&th, &attr, ft_wc_verify_diff_worker, NULL) == 0) {
            (void)pthread_join(th, NULL);
            (void)pthread_attr_destroy(&attr);
            return;
        }
        (void)pthread_attr_destroy(&attr);
    }
    ft_wc_diff_admitted = (fenix_wc_verify_diff_hunk_core() == COAX_WcStatus_ok) ? 1 : 0;
}

static int ft_resolve_wasm_core_idx(const char *cid, size_t cid_len) {
    int64_t count = fenix_wc_core_count();
    for (int64_t idx = 0; idx < count; idx++) {
        coax_string s = fenix_wc_core_id(idx);
        if (s.count >= 0 && (size_t)s.count == cid_len && s.data && memcmp(s.data, cid, cid_len) == 0) {
            if (idx == 3) {
                (void)pthread_once(&ft_wc_diff_once, ft_wc_verify_diff_init);
                if (!ft_wc_diff_admitted) return -1;
            }
            return (int)idx;
        }
    }
    return -1;
}
#else
static int ft_resolve_wasm_core_idx(const char *cid, size_t cid_len) {
    (void)cid_len;
    if (strcmp(cid, "oa.wasm.ast-delim-balance.v1") == 0) return 0;
    if (strcmp(cid, "oa.wasm.secret-entropy-luhn.v1") == 0) return 1;
    if (strcmp(cid, "oa.wasm.conservation-check.v1") == 0) return 2;
    if (strcmp(cid, "oa.wasm.diff-hunk-offsets.v1") == 0) return 3;
    return -1;
}
#endif

void fenix_tassadar_eval_wasm_core(const char *core_id,
                                   const int32_t *bind_cells, size_t bind_count,
                                   const uint8_t *bind_canonical, size_t bind_canonical_len,
                                   const int32_t *params, size_t param_count,
                                   FenixTassadarResult *out) {
    if (!out) return;
    memset(out, 0, sizeof(*out));
    double t0 = ft_now_ms();

    const char *cid = core_id ? core_id : "";
    size_t cid_len = strlen(cid);
    uint8_t core_sha32[32], call_sha32[32], bind_sha32[32];
    ft_sha_bytes_hex(cid, cid_len, core_sha32, out->core_module_sha256);
    ft_sha_bytes_hex(bind_canonical, bind_canonical_len, bind_sha32, out->bind_spec_sha256);

    uint8_t call_buf[1152];
    size_t call_len = 0;
    bool used_call_buf = false;
    if (param_count <= 256u && cid_len <= 64u && cid_len + 1u + param_count * 4u <= sizeof(call_buf)) {
        memcpy(call_buf, cid, cid_len);
        call_buf[cid_len] = ':';
        call_len = cid_len + 1u;
        for (size_t i = 0; i < param_count; i++) {
            uint32_t u = (uint32_t)(params ? params[i] : 0);
            call_buf[call_len + 0] = (uint8_t)(u & 0xffu);
            call_buf[call_len + 1] = (uint8_t)((u >> 8) & 0xffu);
            call_buf[call_len + 2] = (uint8_t)((u >> 16) & 0xffu);
            call_buf[call_len + 3] = (uint8_t)((u >> 24) & 0xffu);
            call_len += 4u;
        }
        used_call_buf = true;
        ft_sha_bytes_hex(call_buf, call_len, call_sha32, out->call_payload_sha256);
    } else {
        FtSha256 cs;
        ft_sha_init(&cs);
        ft_sha_update_wasm_call(&cs, cid, cid_len, params, param_count);
        ft_sha_final(&cs, call_sha32);
        ps_exec_hex32(call_sha32, out->call_payload_sha256);
    }

    PsExecTrapKind trap = PS_EXEC_TRAP_OK;
    int32_t result_val = 0;
    int32_t fuel_used = 1;
    int core_idx = ft_resolve_wasm_core_idx(cid, cid_len);

    if (core_idx == 0) {
        int32_t len = (bind_cells && bind_count > 0) ? bind_cells[0] : 0;
        int32_t flags = (params && param_count > 0) ? params[0] : 0;
        if (len < 0 || len > 48 || flags < 0 || (flags & 1) != 0 || bind_count < (size_t)(len + 1)) {
            result_val = 0;
            fuel_used = 8;
        } else {
            int32_t stack[64];
            int sp = 0, quote = 0, bad = 0;
            for (int32_t i = 0; i < len; i++) {
                int32_t tok = bind_cells[1 + i];
                fuel_used += 6;
                if (quote != 0) {
                    if (tok == quote) quote = 0;
                } else if (tok == 4 || tok == 5) {
                    quote = tok;
                } else if (tok >= 1 && tok <= 3) {
                    if (sp < 64) stack[sp++] = tok;
                } else if (tok >= -3 && tok <= -1) {
                    if (sp == 0) {
                        bad = 1;
                    } else {
                        int32_t top = stack[--sp];
                        if (top + tok != 0) bad = 1;
                    }
                }
            }
            result_val = (bad == 0 && sp == 0 && quote == 0) ? 1 : 0;
        }
    } else if (core_idx == 1) {
        int32_t len = (bind_cells && bind_count > 0) ? bind_cells[0] : 0;
        int32_t min_trans = (params && param_count > 0) ? params[0] : 1;
        if (len < 8 || len > 32 || min_trans < 1 || bind_count < (size_t)(len + 1)) {
            result_val = 0;
            fuel_used = 8;
        } else {
            int32_t sum = 0, transitions = 0, bad = 0, prev = 0;
            for (int32_t i = 0; i < len; i++) {
                int32_t d = bind_cells[1 + i];
                fuel_used += 8;
                if (d < 0 || d > 9) {
                    bad = 1;
                } else {
                    if (i > 0 && d != prev) transitions++;
                    prev = d;
                    if (((len - 1 - i) & 1) != 0) {
                        d = d * 2;
                        if (d > 9) d -= 9;
                    }
                    sum += d;
                }
            }
            result_val = (bad == 0 && (sum % 10) == 0 && transitions >= min_trans) ? 1 : 0;
        }
    } else if (core_idx == 2) {
        int32_t v[5] = {0, 0, 0, 0, 0};
        bool have5 = false;
        if (bind_cells && bind_count >= 6) {
            for (int i = 0; i < 5; i++) v[i] = bind_cells[1 + i];
            have5 = true;
        } else if (params && param_count >= 5) {
            for (int i = 0; i < 5; i++) v[i] = params[i];
            have5 = true;
        }
        if (!have5) {
            trap = PS_EXEC_TRAP_ARITY_MISMATCH;
            fuel_used = 4;
        } else {
            int64_t a0 = v[0], a1 = v[1], a2 = v[2], a3 = v[3], a4 = v[4];
            fuel_used = 24;
            if (a0 <= 0 || a1 < 0 || a2 < 0 || a3 < 0 || a4 < 0 || a4 > 10000) {
                result_val = 0;
            } else if (a1 > a0) {
                result_val = 0;
            } else {
                int64_t rem = a0 - a1;
                if (rem < a2 || rem - a2 != a3) {
                    result_val = 0;
                } else {
                    int64_t max_fee = (a0 / 10000) * a4 + ((a0 % 10000) * a4) / 10000;
                    result_val = (a3 <= max_fee) ? 1 : 0;
                }
            }
        }
    } else if (core_idx == 3) {
        int32_t n_hunks = (bind_cells && bind_count > 0) ? bind_cells[0] : -1;
        int32_t query_line = (params && param_count > 0) ? params[0] : 0;
        if (n_hunks < 0 || n_hunks > 63 || query_line < 0 || bind_count < (size_t)(1 + n_hunks * 4)) {
            result_val = 0;
            fuel_used = 8;
        } else {
            fuel_used = 1 + n_hunks * 8;
            int64_t min_next_old_start = 1;
            int64_t running_delta = 0;
            int64_t query_delta = 0;
            int bad = 0;
            for (int32_t h = 0; h < n_hunks; h++) {
                int64_t os = bind_cells[1 + h * 4 + 0];
                int64_t oc = bind_cells[1 + h * 4 + 1];
                int64_t ns = bind_cells[1 + h * 4 + 2];
                int64_t nc = bind_cells[1 + h * 4 + 3];
                if (fenix_ns_validate_diff_hunk_step(os, oc, ns, nc, min_next_old_start, running_delta) != 0) {
                    bad = 1;
                } else {
                    if (query_line > 0 && query_line >= os) {
                        if (query_line >= os + oc) {
                            query_delta += (nc - oc);
                        } else if (nc == 0) {
                            bad = 1;
                        } else {
                            query_delta = (os + running_delta) - query_line;
                        }
                    }
                    running_delta += (nc - oc);
                    min_next_old_start = os + (oc > 0 ? oc : 1);
                }
            }
            result_val = (bad != 0)
                ? 0
                : (query_line == 0
                    ? 1
                    : (int32_t)((uint32_t)(int32_t)query_line + (uint32_t)(int32_t)query_delta));
        }
    } else {
        trap = PS_EXEC_TRAP_UNKNOWN_MODULE;
    }

    const char *lbl = ps_exec_trap_label(trap);
    if (lbl && strncmp(lbl, "trap:", 5) == 0) lbl += 5;
    snprintf(out->trap_kind, sizeof(out->trap_kind), "%s", lbl ? lbl : "unknown_module");
    out->ok = (trap == PS_EXEC_TRAP_OK);
    out->exit_code = (int32_t)trap;
    out->fuel_used = fuel_used;
    out->loss_mask = 0;
    if (trap == PS_EXEC_TRAP_OK) {
        int w = snprintf(out->stdout_buf, sizeof(out->stdout_buf), "%d", result_val);
        out->stdout_len = (w > 0) ? (size_t)w : 0u;
    }
    int xml_w = snprintf(out->result_xml, sizeof(out->result_xml),
                         "<exec_result status=\"%s\" fuel=\"%d\" exit_code=\"%d\">%.*s</exec_result>",
                         out->trap_kind, out->fuel_used, out->exit_code,
                         (int)out->stdout_len, out->stdout_buf);
    out->result_xml_len = (xml_w > 0 && (size_t)xml_w < sizeof(out->result_xml)) ? (size_t)xml_w : 0u;

    if (used_call_buf) {
        ft_compute_vm_commit_hex((const uint8_t *)cid, cid_len,
                                 call_buf, call_len,
                                 bind_canonical, bind_canonical_len,
                                 (const uint8_t *)out->stdout_buf, out->stdout_len,
                                 out->exit_code, out->fuel_used,
                                 out->vm_commit_sha256);
    } else {
        FtSha256 vs;
        ft_sha_init(&vs);
        if (cid_len > 0) ft_sha_update(&vs, cid, cid_len);
        ft_sha_update_wasm_call(&vs, cid, cid_len, params, param_count);
        if (bind_canonical && bind_canonical_len > 0) ft_sha_update(&vs, bind_canonical, bind_canonical_len);
        if (out->stdout_len > 0) ft_sha_update(&vs, out->stdout_buf, out->stdout_len);
        uint8_t tail[12];
        uint32_t ec = (uint32_t)out->exit_code;
        uint64_t fu = (uint64_t)(out->fuel_used < 0 ? 0 : out->fuel_used);
        tail[0] = (uint8_t)(ec & 0xffu);
        tail[1] = (uint8_t)((ec >> 8) & 0xffu);
        tail[2] = (uint8_t)((ec >> 16) & 0xffu);
        tail[3] = (uint8_t)((ec >> 24) & 0xffu);
        for (int i = 0; i < 8; i++) tail[4 + i] = (uint8_t)((fu >> (i * 8)) & 0xffu);
        ft_sha_update(&vs, tail, 12u);
        uint8_t vd[32];
        ft_sha_final(&vs, vd);
        ps_exec_hex32(vd, out->vm_commit_sha256);
    }
    out->exec_ms = ft_now_ms() - t0;
}

void fenix_tassadar_eval_xml(const char *xml_payload, size_t xml_len,
                             int32_t fuel_max, FenixTassadarResult *out) {
    if (!out) return;
    memset(out, 0, sizeof(*out));
    PsExecPolicy pol = ps_exec_default_policy(true, NULL);
    if (fuel_max >= 1 && fuel_max <= PS_EXEC_HARD_FUEL_MAX) {
        pol.fuel_max = fuel_max;
    }
    PsExecEvalResult r;
    ps_exec_eval_call_sync(&pol, xml_payload, xml_len, PS_EXEC_TRAP_OK, &r);

    const char *lbl = ps_exec_trap_label(r.trap);
    if (lbl && strncmp(lbl, "trap:", 5) == 0) lbl += 5;
    snprintf(out->trap_kind, sizeof(out->trap_kind), "%s", lbl ? lbl : "malformed");
    out->ok = (r.trap == PS_EXEC_TRAP_OK);
    out->exit_code = r.exit_code;
    out->fuel_used = r.fuel_used;
    out->exec_ms = r.exec_ms;
    out->loss_mask = 0;

    size_t copy_xml = r.result_xml_len < sizeof(out->result_xml) - 1u ? r.result_xml_len : sizeof(out->result_xml) - 1u;
    memcpy(out->result_xml, r.result_xml, copy_xml);
    out->result_xml[copy_xml] = '\0';
    out->result_xml_len = copy_xml;

    /* Extract inner stdout between '>' and "</exec_result>" */
    const char *gt = strchr(out->result_xml, '>');
    const char *end = gt ? strstr(gt + 1, "</exec_result>") : NULL;
    if (gt && end && end >= gt + 1) {
        size_t n = (size_t)(end - (gt + 1));
        if (n >= sizeof(out->stdout_buf)) n = sizeof(out->stdout_buf) - 1u;
        memcpy(out->stdout_buf, gt + 1, n);
        out->stdout_buf[n] = '\0';
        out->stdout_len = n;
    }

    uint8_t call_sha32[32], empty_sha32[32];
    ft_sha_bytes_hex(xml_payload ? xml_payload : "", xml_len, call_sha32, out->call_payload_sha256);
    ft_sha_bytes_hex("", 0u, empty_sha32, out->bind_spec_sha256);
    ps_exec_hex32(r.core_module_sha32, out->core_module_sha256);
    ps_exec_hex32(r.vm_commit_sha256, out->vm_commit_sha256);
}
