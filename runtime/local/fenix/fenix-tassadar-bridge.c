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

/* ---- Shared C11 /bind Projections, Artifact Formatting, CSHM & Tar Helpers (#15149) ---- */

void fenix_tassadar_sha256_hex(const uint8_t *data, size_t len, char out_hex[65]) {
    if (!out_hex) return;
    uint8_t d[32];
    ft_sha_bytes_hex(data, len, d, out_hex);
}

static int32_t ft_finish_projection(int32_t target_core, int32_t bind_kind,
                                    const int32_t *cells, size_t cell_count,
                                    uint8_t *out_canonical, size_t max_canonical, size_t *out_canonical_len,
                                    char out_sha256[65]) {
    size_t need = 8u + cell_count * 4u;
    if (!out_canonical || need > max_canonical) return 400;
    uint32_t tc = (uint32_t)target_core;
    uint32_t bk = (uint32_t)bind_kind;
    out_canonical[0] = (uint8_t)(tc & 0xffu); out_canonical[1] = (uint8_t)((tc >> 8) & 0xffu);
    out_canonical[2] = (uint8_t)((tc >> 16) & 0xffu); out_canonical[3] = (uint8_t)((tc >> 24) & 0xffu);
    out_canonical[4] = (uint8_t)(bk & 0xffu); out_canonical[5] = (uint8_t)((bk >> 8) & 0xffu);
    out_canonical[6] = (uint8_t)((bk >> 16) & 0xffu); out_canonical[7] = (uint8_t)((bk >> 24) & 0xffu);
    for (size_t i = 0; i < cell_count; i++) {
        uint32_t u = (uint32_t)cells[i];
        out_canonical[8u + i * 4u + 0] = (uint8_t)(u & 0xffu);
        out_canonical[8u + i * 4u + 1] = (uint8_t)((u >> 8) & 0xffu);
        out_canonical[8u + i * 4u + 2] = (uint8_t)((u >> 16) & 0xffu);
        out_canonical[8u + i * 4u + 3] = (uint8_t)((u >> 24) & 0xffu);
    }
    if (out_canonical_len) *out_canonical_len = need;
    if (out_sha256) {
        uint8_t d[32];
        ft_sha_bytes_hex(out_canonical, need, d, out_sha256);
    }
    return 0;
}

int32_t fenix_tassadar_bind_bytes(int32_t target_core, bool packed3,
                                  const uint8_t *data, size_t data_len,
                                  int64_t off, int64_t slice_len,
                                  int32_t *out_cells, size_t max_cells, size_t *out_cell_count,
                                  uint8_t *out_canonical, size_t max_canonical, size_t *out_canonical_len,
                                  char out_sha256[65]) {
    int32_t kind = packed3 ? 1 : 0;
    int32_t st = fenix_tassadar_validate_bind_slice(target_core, kind, off, slice_len, (int64_t)data_len);
    if (st != 0) return st;
    size_t body_cells = packed3 ? (size_t)((slice_len + 2) / 3) : (size_t)slice_len;
    if (!out_cells || 1u + body_cells > max_cells) return 400;
    size_t n = 0;
    out_cells[n++] = (int32_t)slice_len;
    if (!packed3) {
        for (int64_t i = 0; i < slice_len; i++) out_cells[n++] = (int32_t)data[off + i];
    } else {
        for (int64_t i = 0; i < slice_len; i += 3) {
            int32_t b0 = data[off + i];
            int32_t b1 = (i + 1 < slice_len) ? data[off + i + 1] : 0;
            int32_t b2 = (i + 2 < slice_len) ? data[off + i + 2] : 0;
            out_cells[n++] = b0 | (b1 << 8) | (b2 << 16);
        }
    }
    if (out_cell_count) *out_cell_count = n;
    return ft_finish_projection(target_core, kind, out_cells, n,
                                out_canonical, max_canonical, out_canonical_len, out_sha256);
}

static size_t ft_count_lines(const char *s, size_t len) {
    if (!s || len == 0) return 0;
    size_t n = 1;
    for (size_t i = 0; i < len; i++) {
        if (s[i] == '\n') n++;
    }
    return n;
}

static size_t ft_split_lines(const char *s, size_t len, const char **ptrs, size_t *lens) {
    if (!s || len == 0) return 0;
    size_t n = 0, start = 0;
    for (size_t i = 0; i < len; i++) {
        if (s[i] == '\n') {
            ptrs[n] = s + start;
            lens[n] = i - start;
            n++;
            start = i + 1u;
        }
    }
    ptrs[n] = s + start;
    lens[n] = len - start;
    return n + 1u;
}

static bool ft_line_eq(const char *a, size_t la, const char *b, size_t lb) {
    return la == lb && (la == 0 || memcmp(a, b, la) == 0);
}

int32_t fenix_tassadar_bind_diff_hunks_text(int32_t target_core,
                                            const char *before, size_t before_len,
                                            const char *after, size_t after_len,
                                            int32_t *out_cells, size_t max_cells, size_t *out_cell_count,
                                            uint8_t *out_canonical, size_t max_canonical, size_t *out_canonical_len,
                                            char out_sha256[65]) {
    if (before_len == after_len && (before_len == 0 || memcmp(before, after, before_len) == 0)) {
        return fenix_tassadar_bind_diff_hunk_quads(target_core, NULL, 0,
                                                   out_cells, max_cells, out_cell_count,
                                                   out_canonical, max_canonical, out_canonical_len, out_sha256);
    }
    size_t no_cap = ft_count_lines(before, before_len);
    size_t nn_cap = ft_count_lines(after, after_len);
    size_t max_hunks = no_cap + nn_cap + 1u;
    const char **old_p = no_cap ? (const char **)calloc(no_cap, sizeof(char *)) : NULL;
    size_t *old_l = no_cap ? (size_t *)calloc(no_cap, sizeof(size_t)) : NULL;
    const char **new_p = nn_cap ? (const char **)calloc(nn_cap, sizeof(char *)) : NULL;
    size_t *new_l = nn_cap ? (size_t *)calloc(nn_cap, sizeof(size_t)) : NULL;
    int32_t *quads = (int32_t *)calloc(max_hunks * 4u, sizeof(int32_t));
    if ((no_cap && (!old_p || !old_l)) || (nn_cap && (!new_p || !new_l)) || !quads) {
        free(old_p); free(old_l); free(new_p); free(new_l); free(quads);
        return 500;
    }
    size_t no = ft_split_lines(before, before_len, old_p, old_l);
    size_t nn = ft_split_lines(after, after_len, new_p, new_l);
    size_t i = 0, j = 0, nh = 0;
    while ((i < no || j < nn) && nh < max_hunks) {
        if (i < no && j < nn && ft_line_eq(old_p[i], old_l[i], new_p[j], new_l[j])) {
            i++; j++; continue;
        }
        int32_t old_start = (int32_t)(i + 1u), new_start = (int32_t)(j + 1u), old_cnt = 0, new_cnt = 0;
        while (i < no || j < nn) {
            if (i < no && j < nn && ft_line_eq(old_p[i], old_l[i], new_p[j], new_l[j])) break;
            if (i < no && j < nn) {
                bool synced = false;
                for (size_t look = 1; look <= 4; look++) {
                    if (i + look < no && ft_line_eq(old_p[i + look], old_l[i + look], new_p[j], new_l[j])) {
                        old_cnt += (int32_t)look; i += look; synced = true; break;
                    }
                    if (j + look < nn && ft_line_eq(old_p[i], old_l[i], new_p[j + look], new_l[j + look])) {
                        new_cnt += (int32_t)look; j += look; synced = true; break;
                    }
                }
                if (!synced) { old_cnt++; new_cnt++; i++; j++; }
            } else if (i < no) { old_cnt++; i++; }
            else { new_cnt++; j++; }
        }
        quads[nh * 4u + 0] = old_start;
        quads[nh * 4u + 1] = old_cnt;
        quads[nh * 4u + 2] = new_start;
        quads[nh * 4u + 3] = new_cnt;
        nh++;
    }
    int32_t st = fenix_tassadar_bind_diff_hunk_quads(target_core, quads, nh * 4u,
                                                     out_cells, max_cells, out_cell_count,
                                                     out_canonical, max_canonical, out_canonical_len, out_sha256);
    free(old_p); free(old_l); free(new_p); free(new_l); free(quads);
    return st;
}

int32_t fenix_tassadar_bind_diff_hunk_quads(int32_t target_core,
                                            const int32_t *quads, size_t quad_count,
                                            int32_t *out_cells, size_t max_cells, size_t *out_cell_count,
                                            uint8_t *out_canonical, size_t max_canonical, size_t *out_canonical_len,
                                            char out_sha256[65]) {
    if ((quad_count % 4u) != 0u) return 400;
    size_t nh = quad_count / 4u;
    int32_t st = fenix_tassadar_validate_bind_slice(target_core, 2, 0, (int64_t)nh, (int64_t)nh);
    if (st != 0) return st;
    if (!out_cells || 1u + quad_count > max_cells) return 400;
    out_cells[0] = (int32_t)nh;
    for (size_t i = 0; i < quad_count; i++) out_cells[1u + i] = quads[i];
    if (out_cell_count) *out_cell_count = 1u + quad_count;
    return ft_finish_projection(target_core, 2, out_cells, 1u + quad_count,
                                out_canonical, max_canonical, out_canonical_len, out_sha256);
}

int32_t fenix_tassadar_bind_ints(int32_t target_core,
                                 const int32_t *vals, size_t val_count,
                                 int32_t *out_cells, size_t max_cells, size_t *out_cell_count,
                                 uint8_t *out_canonical, size_t max_canonical, size_t *out_canonical_len,
                                 char out_sha256[65]) {
    int32_t st = fenix_tassadar_validate_bind_slice(target_core, 3, 0, (int64_t)val_count, (int64_t)val_count);
    if (st != 0) return st;
    if (!out_cells || 1u + val_count > max_cells) return 400;
    out_cells[0] = (int32_t)val_count;
    for (size_t i = 0; i < val_count; i++) {
        int32_t iv = fenix_tassadar_validate_bind_int(target_core, (int64_t)vals[i]);
        if (iv != 0) return iv;
        out_cells[1u + i] = vals[i];
    }
    if (out_cell_count) *out_cell_count = 1u + val_count;
    return ft_finish_projection(target_core, 3, out_cells, 1u + val_count,
                                out_canonical, max_canonical, out_canonical_len, out_sha256);
}

int32_t fenix_tassadar_bind_ast_tokens(int32_t target_core,
                                       const char *src, size_t src_len,
                                       int32_t *out_cells, size_t max_cells, size_t *out_cell_count,
                                       uint8_t *out_canonical, size_t max_canonical, size_t *out_canonical_len,
                                       char out_sha256[65]) {
    int32_t *toks = src_len > 0 ? (int32_t *)malloc(src_len * sizeof(int32_t)) : NULL;
    if (src_len > 0 && !toks) return 500;
    size_t nt = 0;
    for (size_t i = 0; i < src_len; i++) {
        switch (src[i]) {
            case '(': toks[nt++] = 1; break;
            case ')': toks[nt++] = -1; break;
            case '[': toks[nt++] = 2; break;
            case ']': toks[nt++] = -2; break;
            case '{': toks[nt++] = 3; break;
            case '}': toks[nt++] = -3; break;
            case '"': toks[nt++] = 4; break;
            case '\'': toks[nt++] = 5; break;
            default: break;
        }
    }
    int32_t st = fenix_tassadar_validate_bind_slice(target_core, 4, 0, (int64_t)nt, (int64_t)nt);
    if (st != 0) { free(toks); return st; }
    if (!out_cells || 1u + nt > max_cells) { free(toks); return 400; }
    out_cells[0] = (int32_t)nt;
    for (size_t i = 0; i < nt; i++) out_cells[1u + i] = toks[i];
    free(toks);
    if (out_cell_count) *out_cell_count = 1u + nt;
    return ft_finish_projection(target_core, 4, out_cells, 1u + nt,
                                out_canonical, max_canonical, out_canonical_len, out_sha256);
}

int32_t fenix_tassadar_bind_struct_layout(int32_t target_core,
                                          const int32_t *sizes, const int32_t *aligns, size_t field_count,
                                          int32_t *out_cells, size_t max_cells, size_t *out_cell_count,
                                          uint8_t *out_canonical, size_t max_canonical, size_t *out_canonical_len,
                                          char out_sha256[65]) {
    int32_t st = fenix_tassadar_validate_bind_slice(target_core, 5, 0, (int64_t)field_count, (int64_t)field_count);
    if (st != 0) return st;
    if (!out_cells || 1u + field_count * 2u > max_cells) return 400;
    out_cells[0] = (int32_t)field_count;
    for (size_t i = 0; i < field_count; i++) {
        int32_t sz = sizes ? sizes[i] : 0;
        int32_t al = aligns ? aligns[i] : 0;
        if (sz <= 0 || al <= 0 ||
            fenix_tassadar_validate_bind_int(target_core, (int64_t)sz) != 0 ||
            fenix_tassadar_validate_bind_int(target_core, (int64_t)al) != 0) {
            return 400;
        }
        out_cells[1u + i * 2u + 0] = sz;
        out_cells[1u + i * 2u + 1] = al;
    }
    size_t n = 1u + field_count * 2u;
    if (out_cell_count) *out_cell_count = n;
    return ft_finish_projection(target_core, 5, out_cells, n,
                                out_canonical, max_canonical, out_canonical_len, out_sha256);
}

static size_t ft_json_append_raw(char *dst, size_t pos, size_t cap, const char *src, size_t len) {
    if (!dst || pos + 1u >= cap) return pos;
    size_t avail = cap - 1u - pos;
    if (len > avail) len = avail;
    if (len > 0) memcpy(dst + pos, src, len);
    dst[pos + len] = '\0';
    return pos + len;
}

static size_t ft_json_append_quoted(char *dst, size_t pos, size_t cap, const char *s, size_t len) {
    pos = ft_json_append_raw(dst, pos, cap, "\"", 1u);
    for (size_t i = 0; i < len; i++) {
        unsigned char c = (unsigned char)s[i];
        if (c == '"') pos = ft_json_append_raw(dst, pos, cap, "\\\"", 2u);
        else if (c == '\\') pos = ft_json_append_raw(dst, pos, cap, "\\\\", 2u);
        else if (c == '\n') pos = ft_json_append_raw(dst, pos, cap, "\\n", 2u);
        else if (c == '\r') pos = ft_json_append_raw(dst, pos, cap, "\\r", 2u);
        else if (c == '\t') pos = ft_json_append_raw(dst, pos, cap, "\\t", 2u);
        else if (c < 0x20u) {
            char esc[7];
            snprintf(esc, sizeof(esc), "\\u%04x", (unsigned)c);
            pos = ft_json_append_raw(dst, pos, cap, esc, 6u);
        } else {
            char ch = (char)c;
            pos = ft_json_append_raw(dst, pos, cap, &ch, 1u);
        }
    }
    return ft_json_append_raw(dst, pos, cap, "\"", 1u);
}

size_t fenix_tassadar_format_artifact_json(const FenixTassadarResult *res, const char *tier,
                                           char *out_json, size_t cap) {
    if (!res || !out_json || cap == 0) return 0;
    out_json[0] = '\0';
    const char *schema = fenix_tassadar_artifact_schema_id();
    const char *tier_s = tier ? tier : "tier0a_exec_vm_v1";
    size_t pos = 0;
    pos = ft_json_append_raw(out_json, pos, cap, "{\"schema\":", 10u);
    pos = ft_json_append_quoted(out_json, pos, cap, schema, strlen(schema));
    pos = ft_json_append_raw(out_json, pos, cap, ",\"tier\":", 8u);
    pos = ft_json_append_quoted(out_json, pos, cap, tier_s, strlen(tier_s));
    pos = ft_json_append_raw(out_json, pos, cap, ",\"outputs\":[", 12u);

    const char *p = res->stdout_buf;
    const char *end = p + res->stdout_len;
    bool first_out = true;
    while (p < end) {
        while (p < end && (*p == ',' || *p == '\n' || isspace((unsigned char)*p))) p++;
        if (p >= end) break;
        const char *tok0 = p;
        while (p < end && *p != ',' && *p != '\n') p++;
        const char *tok1 = p;
        while (tok1 > tok0 && isspace((unsigned char)tok1[-1])) tok1--;
        size_t tlen = (size_t)(tok1 - tok0);
        if (tlen > 0 && tlen < 32u) {
            char nbuf[32];
            memcpy(nbuf, tok0, tlen);
            nbuf[tlen] = '\0';
            char *ep = NULL;
            errno = 0;
            long long v = strtoll(nbuf, &ep, 10);
            if (ep && *ep == '\0' && errno == 0) {
                char vbuf[32];
                int vn = snprintf(vbuf, sizeof(vbuf), "%s%" PRId64, first_out ? "" : ",", (int64_t)v);
                if (vn > 0) pos = ft_json_append_raw(out_json, pos, cap, vbuf, (size_t)vn);
                first_out = false;
            }
        }
    }
    pos = ft_json_append_raw(out_json, pos, cap, "],\"stdout\":", 11u);
    pos = ft_json_append_quoted(out_json, pos, cap, res->stdout_buf, res->stdout_len);
    pos = ft_json_append_raw(out_json, pos, cap, ",\"vm_commit_sha256\":", 20u);
    pos = ft_json_append_quoted(out_json, pos, cap, res->vm_commit_sha256, strlen(res->vm_commit_sha256));
    pos = ft_json_append_raw(out_json, pos, cap, "}", 1u);
    return pos;
}

static const char *ft_find_ci(const char *hay, size_t hay_len, const char *needle) {
    size_t nlen = strlen(needle);
    if (nlen == 0 || hay_len < nlen) return NULL;
    for (size_t i = 0; i + nlen <= hay_len; i++) {
        if (strncasecmp(hay + i, needle, nlen) == 0) return hay + i;
    }
    return NULL;
}

size_t fenix_tassadar_extract_exec_call_body(const char *raw, size_t len, char *out_buf, size_t cap) {
    if (!out_buf || cap == 0) return 0;
    out_buf[0] = '\0';
    if (!raw || len == 0) return 0;
    const char *p = raw;
    const char *end = raw + len;
    while (p < end && isspace((unsigned char)*p)) p++;
    while (end > p && isspace((unsigned char)end[-1])) end--;
    const char *open_tag = ft_find_ci(p, (size_t)(end - p), "<exec_call");
    if (open_tag) {
        const char *gt = (const char *)memchr(open_tag, '>', (size_t)(end - open_tag));
        if (gt && gt + 1 <= end) {
            const char *close_tag = ft_find_ci(gt + 1, (size_t)(end - (gt + 1)), "</exec_call>");
            if (close_tag) {
                p = gt + 1;
                end = close_tag;
                while (p < end && isspace((unsigned char)*p)) p++;
                while (end > p && isspace((unsigned char)end[-1])) end--;
            }
        }
    }
    size_t n = (size_t)(end - p);
    if (n >= cap) n = cap - 1u;
    if (n > 0) memcpy(out_buf, p, n);
    out_buf[n] = '\0';
    return n;
}

bool fenix_tassadar_is_valid_ch226_program(const char *asm_src, size_t len) {
    if (!asm_src || len == 0) return false;
    const char *p = asm_src;
    const char *end = asm_src + len;
    while (p < end && isspace((unsigned char)*p)) p++;
    while (end > p && isspace((unsigned char)end[-1])) end--;
    if (p >= end) return false;
    if ((size_t)(end - p) >= 4u && strncasecmp(p, "hex:", 4) == 0) return true;
    bool seen_any = false;
    while (p < end) {
        while (p < end && (*p == ';' || *p == '\n' || *p == ',' || isspace((unsigned char)*p))) p++;
        if (p >= end) break;
        const char *inst_end = p;
        while (inst_end < end && *inst_end != ';' && *inst_end != '\n' && *inst_end != ',') inst_end++;
        const char *tok = p;
        while (tok < inst_end && (*tok == ' ' || *tok == '\t')) tok++;
        const char *tok_end = tok;
        while (tok_end < inst_end && *tok_end != ' ' && *tok_end != '\t') tok_end++;
        if (tok_end > tok) {
            if (ft_parse_opcode(tok, (size_t)(tok_end - tok)) < 0) return false;
            seen_any = true;
        }
        p = inst_end;
    }
    return seen_any;
}

const char *fenix_tassadar_fallback_program_for_task(const char *task, size_t len) {
    if (task && len > 0 && (ft_find_ci(task, len, "count") || ft_find_ci(task, len, "length"))) {
        return "push 0; load; out; ret";
    }
    return "push 0; load; set 0; push 0; set 1; push 1; set 2; get 0; brif 12; get 1; out; ret; get 1; get 2; load; add; set 1; get 2; push 1; add; set 2; get 0; push 1; sub; set 0; get 0; brif 12; get 1; out; ret";
}

size_t fenix_tassadar_parse_ints_from_text(const char *text, size_t len, bool digits_per_char,
                                           int32_t *out_vals, size_t max_vals) {
    if (!text || len == 0 || !out_vals || max_vals == 0) return 0;
    const char *p = text;
    const char *end = text + len;
    if (digits_per_char) {
        while (p < end && isspace((unsigned char)*p)) p++;
        while (end > p && isspace((unsigned char)end[-1])) end--;
        bool has_sep = false;
        for (const char *q = p; q < end; q++) {
            if (*q == ',' || *q == ' ' || *q == '\n') { has_sep = true; break; }
        }
        if (has_sep) {
            size_t n = 0;
            bool all_digits = true;
            const char *q = p;
            while (q < end && n < max_vals) {
                while (q < end && (*q == ',' || isspace((unsigned char)*q))) q++;
                if (q >= end) break;
                const char *t0 = q;
                while (q < end && *q != ',' && !isspace((unsigned char)*q)) q++;
                size_t tl = (size_t)(q - t0);
                if (tl == 0 || tl >= 16u) { all_digits = false; break; }
                char buf[16];
                memcpy(buf, t0, tl); buf[tl] = '\0';
                char *ep = NULL;
                long v = strtol(buf, &ep, 10);
                if (!ep || *ep != '\0' || v < 0 || v > 9) { all_digits = false; break; }
                out_vals[n++] = (int32_t)v;
            }
            if (all_digits && n > 0) return n;
        }
        size_t n = 0;
        for (const char *q = p; q < end && n < max_vals; q++) {
            if (*q >= '0' && *q <= '9') out_vals[n++] = (int32_t)(*q - '0');
        }
        return n;
    }
    size_t n = 0;
    char buf[32];
    size_t bl = 0;
    for (const char *q = p; q <= end && n < max_vals; q++) {
        char c = (q < end) ? *q : ' ';
        if ((c >= '0' && c <= '9') || (c == '-' && bl == 0)) {
            if (bl + 1u < sizeof(buf)) buf[bl++] = c;
        } else if (bl > 0) {
            buf[bl] = '\0';
            char *ep = NULL;
            errno = 0;
            long long v = strtoll(buf, &ep, 10);
            if (ep && *ep == '\0' && errno == 0 && v >= INT32_MIN && v <= INT32_MAX) {
                out_vals[n++] = (int32_t)v;
            }
            bl = 0;
        }
    }
    return n;
}

int32_t fenix_normalize_relative_path(const char *raw, size_t len, bool allow_root,
                                      char *out_buf, size_t cap) {
    if (!raw || !out_buf || cap == 0) return -1;
    out_buf[0] = '\0';
    for (size_t i = 0; i < len; i++) {
        uint8_t b = (uint8_t)raw[i];
        if (b < 0x20u || b == 0x7Fu || b == 0x5Cu) return -1;
    }
    size_t s = 0, e = len;
    while (s < e && raw[s] == ' ') s++;
    while (e > s && raw[e - 1u] == ' ') e--;
    if (e - s > 512u) return -1;
    while (s < e && raw[s] == '/') s++;
    while (e - s >= 2u && raw[s] == '.' && raw[s + 1u] == '/') s += 2u;
    while (e > s && raw[e - 1u] == '/') e--;
    if (s == e || (e - s == 1u && raw[s] == '.')) {
        return allow_root ? 0 : -1;
    }
    size_t out_len = 0;
    size_t cur = s;
    while (cur < e) {
        while (cur < e && raw[cur] == '/') cur++;
        if (cur >= e) break;
        size_t seg_end = cur;
        while (seg_end < e && raw[seg_end] != '/') seg_end++;
        size_t seg_len = seg_end - cur;
        if (seg_len == 1u && raw[cur] == '.') {
            cur = seg_end;
            continue;
        }
        if (seg_len == 2u && raw[cur] == '.' && raw[cur + 1u] == '.') return -1;
        size_t need = out_len + (out_len > 0 ? 1u : 0u) + seg_len;
        if (need + 1u > cap) return -1;
        if (out_len > 0) out_buf[out_len++] = '/';
        memcpy(out_buf + out_len, raw + cur, seg_len);
        out_len += seg_len;
        cur = seg_end;
    }
    out_buf[out_len] = '\0';
    if (out_len == 0) return allow_root ? 0 : -1;
    return (int32_t)out_len;
}

static uint32_t ft_fnv1a32_step(uint32_t seed, const uint8_t *bytes, size_t len) {
    uint32_t h = seed;
    for (size_t i = 0; i < len; i++) {
        h ^= (uint32_t)bytes[i];
        h *= 0x01000193u;
    }
    return h;
}

static void ft_put_u32_le(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xffu); p[1] = (uint8_t)((v >> 8) & 0xffu);
    p[2] = (uint8_t)((v >> 16) & 0xffu); p[3] = (uint8_t)((v >> 24) & 0xffu);
}

static uint32_t ft_get_u32_le(const uint8_t *p) {
    return ((uint32_t)p[0]) | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}

int32_t fenix_cshm_pack_header(uint64_t generation, uint8_t dtype, uint8_t flags,
                               const uint8_t *payload, size_t payload_len,
                               uint32_t dim0, uint32_t dim1, uint8_t out_hdr32[32]) {
    if (!out_hdr32) return 400;
    if (generation < 1u) return 400;
    if (payload_len > 67108864u) return 413;
    out_hdr32[0] = 0x43u; out_hdr32[1] = 0x53u; out_hdr32[2] = 0x48u; out_hdr32[3] = 0x4Du;
    out_hdr32[4] = 1u; out_hdr32[5] = 0u;
    out_hdr32[6] = dtype;
    out_hdr32[7] = (uint8_t)(flags & 0x07u);
    for (int i = 0; i < 8; i++) out_hdr32[8 + i] = (uint8_t)((generation >> (i * 8)) & 0xffu);
    ft_put_u32_le(out_hdr32 + 16, (uint32_t)payload_len);
    uint32_t crc = ft_fnv1a32_step(0x811c9dc5u, out_hdr32, 20u);
    if ((flags & 4u) != 0u && payload && payload_len > 0) {
        crc = ft_fnv1a32_step(crc, payload, payload_len);
    }
    ft_put_u32_le(out_hdr32 + 20, crc);
    ft_put_u32_le(out_hdr32 + 24, dim0);
    ft_put_u32_le(out_hdr32 + 28, dim1);
    return 0;
}

int32_t fenix_cshm_unpack_header(const uint8_t *frame, size_t frame_len,
                                 uint16_t *out_ver, uint8_t *out_dtype, uint8_t *out_flags,
                                 uint64_t *out_gen, uint32_t *out_byte_len, uint32_t *out_crc,
                                 uint32_t *out_dim0, uint32_t *out_dim1) {
    if (!frame || frame_len < 32u) return 400;
    if (frame[0] != 0x43u || frame[1] != 0x53u || frame[2] != 0x48u || frame[3] != 0x4Du) return 400;
    uint16_t ver = (uint16_t)frame[4] | ((uint16_t)frame[5] << 8);
    if (ver != 1u) return 400;
    uint8_t dtype = frame[6], flags = frame[7];
    if (dtype > 5u || flags > 7u) return 400;
    uint64_t gen = 0;
    for (int i = 7; i >= 0; i--) gen = (gen << 8) | (uint64_t)frame[8 + i];
    if (gen < 1u) return 400;
    uint32_t byte_len = ft_get_u32_le(frame + 16);
    if (byte_len > 67108864u || frame_len != 32u + (size_t)byte_len) return 400;
    uint32_t want_crc = ft_get_u32_le(frame + 20);
    uint32_t got_crc = ft_fnv1a32_step(0x811c9dc5u, frame, 20u);
    if ((flags & 4u) != 0u && byte_len > 0) {
        got_crc = ft_fnv1a32_step(got_crc, frame + 32u, (size_t)byte_len);
    }
    if (got_crc != want_crc) return 400;
    if (out_ver) *out_ver = ver;
    if (out_dtype) *out_dtype = dtype;
    if (out_flags) *out_flags = flags;
    if (out_gen) *out_gen = gen;
    if (out_byte_len) *out_byte_len = byte_len;
    if (out_crc) *out_crc = want_crc;
    if (out_dim0) *out_dim0 = ft_get_u32_le(frame + 24);
    if (out_dim1) *out_dim1 = ft_get_u32_le(frame + 28);
    return 0;
}

static void ft_tar_octal(size_t val, size_t width, uint8_t *buf, size_t offset) {
    char tmp[32];
    int n = snprintf(tmp, sizeof(tmp), "%zo", val);
    if (n < 0) n = 0;
    size_t digits = width > 0 ? width - 1u : 0u;
    size_t pad = ((size_t)n < digits) ? (digits - (size_t)n) : 0u;
    for (size_t i = 0; i < pad; i++) buf[offset + i] = '0';
    size_t src_off = ((size_t)n > digits) ? ((size_t)n - digits) : 0u;
    for (size_t i = pad; i < digits; i++) buf[offset + i] = (uint8_t)tmp[src_off + (i - pad)];
    if (width > 0) buf[offset + width - 1u] = 0u;
}

void fenix_tar_write_header(const char *name, size_t size, uint8_t typeflag, uint8_t out_hdr512[512]) {
    if (!out_hdr512) return;
    memset(out_hdr512, 0, 512u);
    if (name) {
        size_t nl = strlen(name);
        if (nl > 100u) nl = 100u;
        memcpy(out_hdr512, name, nl);
    }
    ft_tar_octal(0644u, 8u, out_hdr512, 100u);
    ft_tar_octal(0u, 8u, out_hdr512, 108u);
    ft_tar_octal(0u, 8u, out_hdr512, 116u);
    ft_tar_octal(size, 12u, out_hdr512, 124u);
    ft_tar_octal(0u, 12u, out_hdr512, 136u);
    memset(out_hdr512 + 148, 0x20, 8u);
    out_hdr512[156] = typeflag;
    memcpy(out_hdr512 + 257, "ustar\0", 6u);
    out_hdr512[263] = '0';
    out_hdr512[264] = '0';
    size_t sum = 0;
    for (size_t i = 0; i < 512u; i++) sum += out_hdr512[i];
    ft_tar_octal(sum, 7u, out_hdr512, 148u);
    out_hdr512[154] = 0u;
    out_hdr512[155] = 0x20u;
}

size_t fenix_tar_encode_pax_record(const char *key, const char *value, char *out_buf, size_t cap) {
    if (!key || !value || !out_buf || cap == 0) return 0;
    size_t body_len = 1u + strlen(key) + 1u + strlen(value) + 1u;
    size_t total = body_len + 1u;
    for (int iter = 0; iter < 8; iter++) {
        char pfx[32];
        int pn = snprintf(pfx, sizeof(pfx), "%zu", total);
        size_t cand_len = (size_t)(pn > 0 ? pn : 0) + body_len;
        if (cand_len == total) {
            if (cand_len + 1u > cap) return 0;
            int wn = snprintf(out_buf, cap, "%zu %s=%s\n", total, key, value);
            return (wn > 0) ? (size_t)wn : 0u;
        }
        total = cand_len;
    }
    return 0;
}

const char *fenix_tassadar_zeratul_tool_schemas_json(void) {
    return "["
        "{\"type\":\"function\",\"function\":{\"name\":\"repo_map\",\"strict\":true,\"description\":\"Return a compact directory and pre-indexed symbol map of the mounted repository (or subdirectory / symbol query). Call this first to orient quickly.\",\"parameters\":{\"type\":\"object\",\"properties\":{\"path\":{\"type\":\"string\",\"description\":\"Optional relative subdirectory prefix (e.g. 'apps/psionic-mobile')\"},\"query\":{\"type\":\"string\",\"description\":\"Optional case-insensitive path or symbol filter\"}},\"additionalProperties\":false}}},"
        "{\"type\":\"function\",\"function\":{\"name\":\"repo_log\",\"strict\":true,\"description\":\"Inspect recent git commits bundled in the mounted repository pack (SHA, date, author, subject, touched files).\",\"parameters\":{\"type\":\"object\",\"properties\":{\"limit\":{\"type\":\"integer\",\"description\":\"Maximum commits to return (default 15, max 60)\"},\"path\":{\"type\":\"string\",\"description\":\"Optional path or subject substring filter\"}},\"additionalProperties\":false}}},"
        "{\"type\":\"function\",\"function\":{\"name\":\"list_dir\",\"strict\":true,\"description\":\"List files and subdirectories inside the mounted repository (merged base pack + CoW overlay).\",\"parameters\":{\"type\":\"object\",\"properties\":{\"path\":{\"type\":\"string\",\"description\":\"Relative directory path (default '.')\"}},\"additionalProperties\":false}}},"
        "{\"type\":\"function\",\"function\":{\"name\":\"glob\",\"strict\":true,\"description\":\"Find files across the entire mounted repository by glob pattern (`**/*.swift`) or fuzzy path query.\",\"parameters\":{\"type\":\"object\",\"properties\":{\"pattern\":{\"type\":\"string\",\"description\":\"Glob pattern or fuzzy path substring\"}},\"required\":[\"pattern\"],\"additionalProperties\":false}}},"
        "{\"type\":\"function\",\"function\":{\"name\":\"read\",\"strict\":true,\"description\":\"Read a UTF-8 file from the mounted repository with optional 1-based line range.\",\"parameters\":{\"type\":\"object\",\"properties\":{\"path\":{\"type\":\"string\",\"description\":\"Relative file path\"},\"start_line\":{\"type\":\"integer\",\"description\":\"Optional 1-based start line\"},\"end_line\":{\"type\":\"integer\",\"description\":\"Optional 1-based end line\"}},\"required\":[\"path\"],\"additionalProperties\":false}}},"
        "{\"type\":\"function\",\"function\":{\"name\":\"grep\",\"strict\":true,\"description\":\"Search literal text or regex across ALL files in the mounted repository (base + CoW overlay).\",\"parameters\":{\"type\":\"object\",\"properties\":{\"pattern\":{\"type\":\"string\",\"description\":\"Case-insensitive literal or regex pattern\"},\"path\":{\"type\":\"string\",\"description\":\"Optional relative subdirectory or file filter\"}},\"required\":[\"pattern\"],\"additionalProperties\":false}}},"
        "{\"type\":\"function\",\"function\":{\"name\":\"write\",\"strict\":true,\"description\":\"Create or overwrite a file in the CoW overlay workspace and return a unified diff.\",\"parameters\":{\"type\":\"object\",\"properties\":{\"path\":{\"type\":\"string\",\"description\":\"Relative file path\"},\"content\":{\"type\":\"string\",\"description\":\"Full file contents\"}},\"required\":[\"path\",\"content\"],\"additionalProperties\":false}}},"
        "{\"type\":\"function\",\"function\":{\"name\":\"edit\",\"strict\":true,\"description\":\"Replace exact text inside an existing file (copy-on-write into overlay) and return a unified diff.\",\"parameters\":{\"type\":\"object\",\"properties\":{\"path\":{\"type\":\"string\",\"description\":\"Relative file path\"},\"old_text\":{\"type\":\"string\",\"description\":\"Exact target text to replace\"},\"new_text\":{\"type\":\"string\",\"description\":\"Replacement text\"}},\"required\":[\"path\",\"old_text\",\"new_text\"],\"additionalProperties\":false}}},"
        "{\"type\":\"function\",\"function\":{\"name\":\"delete\",\"strict\":true,\"description\":\"Delete a file in the CoW overlay (records a whiteout without mutating the immutable base pack).\",\"parameters\":{\"type\":\"object\",\"properties\":{\"path\":{\"type\":\"string\",\"description\":\"Relative file path to delete\"}},\"required\":[\"path\"],\"additionalProperties\":false}}},"
        "{\"type\":\"function\",\"function\":{\"name\":\"repo_diff\",\"strict\":true,\"description\":\"Show all local Copy-on-Write edits (modified, added, deleted files) as unified git diffs against base HEAD.\",\"parameters\":{\"type\":\"object\",\"properties\":{\"path\":{\"type\":\"string\",\"description\":\"Optional relative file or directory filter\"}},\"additionalProperties\":false}}},"
        "{\"type\":\"function\",\"function\":{\"name\":\"repo_reset\",\"strict\":true,\"description\":\"Reset a single file (or the entire CoW overlay if path is omitted) back to clean base HEAD.\",\"parameters\":{\"type\":\"object\",\"properties\":{\"path\":{\"type\":\"string\",\"description\":\"Optional relative file path; omit to reset entire overlay\"}},\"additionalProperties\":false}}},"
        "{\"type\":\"function\",\"function\":{\"name\":\"github_sync\",\"strict\":true,\"description\":\"Sync any public GitHub repository into an on-device OARP1 pack in 1 HTTP request (or incremental compare delta if already mounted).\",\"parameters\":{\"type\":\"object\",\"properties\":{\"repo\":{\"type\":\"string\",\"description\":\"GitHub repository in 'owner/repo' format (e.g. 'OpenAgentsInc/openagents')\"},\"ref\":{\"type\":\"string\",\"description\":\"Optional branch, tag, or commit SHA (default 'HEAD')\"}},\"required\":[\"repo\"],\"additionalProperties\":false}}},"
        "{\"type\":\"function\",\"function\":{\"name\":\"exec_vm\",\"strict\":true,\"description\":\"Execute deterministic Tier-0A /dev/tassadar Ch. 226 exec-vm-v1 assembly or Class-E F64 safetensors verifier (`oa.wasm.ast-delim-balance.v1`, `oa.wasm.secret-entropy-luhn.v1`, `oa.wasm.conservation-check.v1`, `oa.wasm.diff-hunk-offsets.v1`) with typed `/bind` workspace projections and Ch. 234 `fenix_exec_receipt.v1` (`loss_mask: 0`).\",\"parameters\":{\"type\":\"object\",\"properties\":{\"program\":{\"type\":\"string\",\"description\":\"Ch. 226 exec-vm-v1 program or `<exec_call>` XML\"},\"task\":{\"type\":\"string\",\"description\":\"Optional natural-language check delegated to S1.5 Dragoon-Tassadar-300M (`DQ8V0001`) when `program` is omitted\"},\"core_id\":{\"type\":\"string\",\"description\":\"Optional Class-E core ID\"},\"bind_path\":{\"type\":\"string\",\"description\":\"Optional workspace file path to `/bind`\"},\"bind_kind\":{\"type\":\"string\",\"description\":\"Optional `/bind` kind (`bytes`, `packed3`, `diff_hunks`, `ints`, `ast_tokens`, `struct_layout`)\"},\"branch\":{\"type\":\"string\",\"description\":\"Optional cowfs branch ID (default 'main')\"},\"dump_on_trap\":{\"type\":\"boolean\",\"description\":\"Emit secret-scrubbed TrapSnapshot on trap\"}},\"additionalProperties\":false}}},"
        "{\"type\":\"function\",\"function\":{\"name\":\"js_eval\",\"strict\":true,\"description\":\"Evaluate sandboxed Code-Mode JavaScript in iOS JavaScriptCore. Exposes read-only `repo` API (`repo.info()`, `repo.list(path)`, `repo.glob(pat)`, `repo.read(path)`, `repo.grep(pat, path)`, `repo.commits(n)`, `repo.diff()`) for multi-file analysis in a single tool call.\",\"parameters\":{\"type\":\"object\",\"properties\":{\"code\":{\"type\":\"string\",\"description\":\"JavaScript expression or program\"}},\"required\":[\"code\"],\"additionalProperties\":false}}},"
        "{\"type\":\"function\",\"function\":{\"name\":\"device_status\",\"strict\":true,\"description\":\"Inspect live iPhone/iPad Jetsam memory headroom, thermal state, S1 Zealot, active mounted repo, and paired Mac status.\",\"parameters\":{\"type\":\"object\",\"properties\":{},\"additionalProperties\":false}}},"
        "{\"type\":\"function\",\"function\":{\"name\":\"web_fetch\",\"strict\":true,\"description\":\"Fetch a read-only public HTTPS URL and return plain text (max 6 KB).\",\"parameters\":{\"type\":\"object\",\"properties\":{\"url\":{\"type\":\"string\",\"description\":\"HTTPS URL to fetch\"}},\"required\":[\"url\"],\"additionalProperties\":false}}}"
        "]";
}

static const char FT_WASI_SANDBOX_RUNNER_HTML[] =
    "<!doctype html>\n"
    "<html>\n"
    "<head>\n"
    "  <meta charset=\"utf-8\">\n"
    "  <meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval' psionic-sandbox: blob:; worker-src blob:; child-src blob:; connect-src 'none'; img-src 'none'; media-src 'none'; frame-src 'none';\">\n"
    "</head>\n"
    "<body>\n"
    "<script>\n"
    "(function () {\n"
    "  const dec = new TextDecoder(\"utf-8\");\n"
    "  const pendingSlots = new Map();\n"
    "  const moduleCache = new Map();\n"
    "  const MAX_MODULE_CACHE = 16;\n"
    "  const activeWorkers = new Map();\n"
    "  window.__fenixModuleCache = moduleCache;\n"
    "  window.__fenixActiveWorkers = activeWorkers;\n"
    "\n"
    "  function fnv1a32Step(seed, u8) {\n"
    "    let h = seed >>> 0;\n"
    "    for (let i = 0; i < u8.byteLength; i++) {\n"
    "      h = Math.imul((h ^ u8[i]) >>> 0, 0x01000193) >>> 0;\n"
    "    }\n"
    "    return h >>> 0;\n"
    "  }\n"
    "\n"
    "  window.__fenixReceiveCshm = function(slotId, b64) {\n"
    "    const bin = atob(b64);\n"
    "    const frame = new Uint8Array(bin.length);\n"
    "    for (let i = 0; i < bin.length; i++) frame[i] = bin.charCodeAt(i);\n"
    "    if (frame.length < 32 || frame[0] !== 0x43 || frame[1] !== 0x53 || frame[2] !== 0x48 || frame[3] !== 0x4d) {\n"
    "      throw new Error(\"invalid_cshm_magic\");\n"
    "    }\n"
    "    const dv = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);\n"
    "    const ver = dv.getUint16(4, true);\n"
    "    if (ver !== 1) throw new Error(\"invalid_cshm_version\");\n"
    "    const flags = dv.getUint8(7);\n"
    "    const payloadLen = dv.getUint32(16, true);\n"
    "    if (frame.byteLength !== 32 + payloadLen) throw new Error(\"invalid_cshm_length\");\n"
    "    const wantCrc = dv.getUint32(20, true);\n"
    "    const payload = frame.subarray(32, 32 + payloadLen);\n"
    "    let gotCrc = fnv1a32Step(0x811c9dc5, frame.subarray(0, 20));\n"
    "    if ((flags & 4) !== 0) gotCrc = fnv1a32Step(gotCrc, payload);\n"
    "    if ((gotCrc >>> 0) !== (wantCrc >>> 0)) throw new Error(\"invalid_cshm_crc\");\n"
    "    const waiter = pendingSlots.get(slotId);\n"
    "    if (waiter) {\n"
    "      pendingSlots.delete(slotId);\n"
    "      waiter.resolve(payload);\n"
    "    }\n"
    "  };\n"
    "\n"
    "  function loadCshmSlot(slotId, url) {\n"
    "    return new Promise((resolve, reject) => {\n"
    "      pendingSlots.set(slotId, { resolve, reject });\n"
    "      const s = document.createElement(\"script\");\n"
    "      s.src = url;\n"
    "      s.onerror = () => {\n"
    "        pendingSlots.delete(slotId);\n"
    "        reject(new Error(\"cshm_load_failed:\" + slotId));\n"
    "      };\n"
    "      document.head.appendChild(s);\n"
    "      s.onload = () => { s.remove(); };\n"
    "    });\n"
    "  }\n"
    "\n"
    "  const workerSource = [\n"
    "    \"const dec = new TextDecoder('utf-8');\",\n"
    "    \"const enc = new TextEncoder();\",\n"
    "    \"self.onmessage = async function(ev) {\",\n"
    "    \"  const msg = ev.data || {};\",\n"
    "    \"  try {\",\n"
    "    \"    const snap = msg.snap || {};\",\n"
    "    \"    const initialFiles = snap.files || {};\",\n"
    "    \"    const files = new Map();\",\n"
    "    \"    for (const [k, v] of Object.entries(initialFiles)) { files.set(k, enc.encode(String(v))); }\",\n"
    "    \"    const writtenSet = new Set();\",\n"
    "    \"    const deletedSet = new Set();\",\n"
    "    \"    const args = Array.isArray(snap.args) ? snap.args.map(String) : ['cartridge.wasm'];\",\n"
    "    \"    let stdoutChunks = [];\",\n"
    "    \"    let stderrChunks = [];\",\n"
    "    \"    let nextFd = 4;\",\n"
    "    \"    const openFds = new Map();\",\n"
    "    \"    let memory = null;\",\n"
    "    \"    let exitCode = 0;\",\n"
    "    \"    function memView() { return new DataView(memory.buffer); }\",\n"
    "    \"    function memBytes() { return new Uint8Array(memory.buffer); }\",\n"
    "    \"    const wasi = {\",\n"
    "    \"      args_sizes_get(argcPtr, argvBufSizePtr) {\",\n"
    "    \"        const dv = memView();\",\n"
    "    \"        let total = 0;\",\n"
    "    \"        for (const a of args) total += enc.encode(a).length + 1;\",\n"
    "    \"        dv.setUint32(argcPtr, args.length, true);\",\n"
    "    \"        dv.setUint32(argvBufSizePtr, total, true);\",\n"
    "    \"        return 0;\",\n"
    "    \"      },\",\n"
    "    \"      args_get(argvPtr, argvBufPtr) {\",\n"
    "    \"        const dv = memView(); const u8 = memBytes(); let bufOff = argvBufPtr;\",\n"
    "    \"        for (let i = 0; i < args.length; i++) {\",\n"
    "    \"          dv.setUint32(argvPtr + i * 4, bufOff, true);\",\n"
    "    \"          const ab = enc.encode(args[i]); u8.set(ab, bufOff); u8[bufOff + ab.length] = 0; bufOff += ab.length + 1;\",\n"
    "    \"        }\",\n"
    "    \"        return 0;\",\n"
    "    \"      },\",\n"
    "    \"      environ_sizes_get(cntPtr, bufPtr) { const dv = memView(); dv.setUint32(cntPtr, 0, true); dv.setUint32(bufPtr, 0, true); return 0; },\",\n"
    "    \"      environ_get() { return 0; },\",\n"
    "    \"      fd_prestat_get(fd, bufPtr) { if (fd !== 3) return 8; const dv = memView(); dv.setUint8(bufPtr, 0); dv.setUint32(bufPtr + 4, 1, true); return 0; },\",\n"
    "    \"      fd_prestat_dir_name(fd, pathPtr, pathLen) { if (fd !== 3) return 8; if (pathLen >= 1) memBytes()[pathPtr] = 0x2e; return 0; },\",\n"
    "    \"      fd_fdstat_get(fd, statPtr) { const dv = memView(); dv.setUint8(statPtr, fd === 3 ? 3 : 4); dv.setUint16(statPtr + 2, 0, true); dv.setBigUint64(statPtr + 8, 0x1fffffffn, true); dv.setBigUint64(statPtr + 16, 0x1fffffffn, true); return 0; },\",\n"
    "    \"      path_open(dirfd, dirflags, pathPtr, pathLen, oflags, rightsBase, rightsInh, fdflags, openedFdPtr) {\",\n"
    "    \"        if (dirfd !== 3) return 8;\",\n"
    "    \"        const rel = dec.decode(memBytes().subarray(pathPtr, pathPtr + pathLen)).replace(/^\\\\.?\\\\/+/, '');\",\n"
    "    \"        if (!rel || rel.includes('..')) return 28;\",\n"
    "    \"        const creat = (oflags & 1) !== 0; const trunc = (oflags & 8) !== 0;\",\n"
    "    \"        if (!files.has(rel)) { if (!creat) return 44; files.set(rel, new Uint8Array(0)); writtenSet.add(rel); deletedSet.delete(rel); }\",\n"
    "    \"        else if (trunc) { files.set(rel, new Uint8Array(0)); writtenSet.add(rel); }\",\n"
    "    \"        const fd = nextFd++; openFds.set(fd, { path: rel, offset: 0 }); memView().setUint32(openedFdPtr, fd, true); return 0;\",\n"
    "    \"      },\",\n"
    "    \"      fd_read(fd, iovsPtr, iovsLen, nreadPtr) {\",\n"
    "    \"        const h = openFds.get(fd); if (!h) return 8; const src = files.get(h.path) || new Uint8Array(0);\",\n"
    "    \"        const dv = memView(); const u8 = memBytes(); let total = 0;\",\n"
    "    \"        for (let i = 0; i < iovsLen; i++) {\",\n"
    "    \"          const ptr = dv.getUint32(iovsPtr + i * 8, true); const len = dv.getUint32(iovsPtr + i * 8 + 4, true);\",\n"
    "    \"          const take = Math.min(len, Math.max(0, src.length - h.offset));\",\n"
    "    \"          if (take > 0) { u8.set(src.subarray(h.offset, h.offset + take), ptr); h.offset += take; total += take; }\",\n"
    "    \"        }\",\n"
    "    \"        dv.setUint32(nreadPtr, total, true); return 0;\",\n"
    "    \"      },\",\n"
    "    \"      fd_write(fd, iovsPtr, iovsLen, nwrittenPtr) {\",\n"
    "    \"        const dv = memView(); const u8 = memBytes(); let total = 0; const parts = [];\",\n"
    "    \"        for (let i = 0; i < iovsLen; i++) {\",\n"
    "    \"          const ptr = dv.getUint32(iovsPtr + i * 8, true); const len = dv.getUint32(iovsPtr + i * 8 + 4, true);\",\n"
    "    \"          parts.push(u8.slice(ptr, ptr + len)); total += len;\",\n"
    "    \"        }\",\n"
    "    \"        const merged = new Uint8Array(total); let pos = 0;\",\n"
    "    \"        for (const p of parts) { merged.set(p, pos); pos += p.length; }\",\n"
    "    \"        if (fd === 1) stdoutChunks.push(merged);\",\n"
    "    \"        else if (fd === 2) stderrChunks.push(merged);\",\n"
    "    \"        else {\",\n"
    "    \"          const h = openFds.get(fd); if (!h) return 8;\",\n"
    "    \"          const cur = files.get(h.path) || new Uint8Array(0); const end = h.offset + merged.length;\",\n"
    "    \"          const next = new Uint8Array(Math.max(cur.length, end)); next.set(cur, 0); next.set(merged, h.offset);\",\n"
    "    \"          h.offset = end; files.set(h.path, next); writtenSet.add(h.path); deletedSet.delete(h.path);\",\n"
    "    \"        }\",\n"
    "    \"        dv.setUint32(nwrittenPtr, total, true); return 0;\",\n"
    "    \"      },\",\n"
    "    \"      fd_close(fd) { openFds.delete(fd); return 0; },\",\n"
    "    \"      path_unlink_file(dirfd, pathPtr, pathLen) {\",\n"
    "    \"        if (dirfd !== 3) return 8;\",\n"
    "    \"        const rel = dec.decode(memBytes().subarray(pathPtr, pathPtr + pathLen)).replace(/^\\\\.?\\\\/+/, '');\",\n"
    "    \"        if (!files.has(rel)) return 44; files.delete(rel); writtenSet.delete(rel); deletedSet.add(rel); return 0;\",\n"
    "    \"      },\",\n"
    "    \"      clock_time_get(id, prec, outPtr) { memView().setBigUint64(outPtr, BigInt(Date.now()) * 1000000n, true); return 0; },\",\n"
    "    \"      random_get(bufPtr, bufLen) { crypto.getRandomValues(memBytes().subarray(bufPtr, bufPtr + bufLen)); return 0; },\",\n"
    "    \"      proc_exit(code) { exitCode = code >>> 0; throw { __wasiExit: true, code: exitCode }; }\",\n"
    "    \"    };\",\n"
    "    \"    const mod = msg.mod ? msg.mod : await WebAssembly.compile(msg.wasmBytes);\",\n"
    "    \"    const inst = await WebAssembly.instantiate(mod, { wasi_snapshot_preview1: wasi });\",\n"
    "    \"    memory = inst.exports.memory;\",\n"
    "    \"    self.postMessage({ phase: 'init_done' });\",\n"
    "    \"    try { inst.exports._start(); } catch (e) { if (!e || !e.__wasiExit) throw e; }\",\n"
    "    \"    const joinChunks = (arr) => {\",\n"
    "    \"      const len = arr.reduce((a, b) => a + b.length, 0); const out = new Uint8Array(len); let p = 0;\",\n"
    "    \"      for (const c of arr) { out.set(c, p); p += c.length; } return dec.decode(out);\",\n"
    "    \"    };\",\n"
    "    \"    const writes = {};\",\n"
    "    \"    for (const p of writtenSet) { writes[p] = dec.decode(files.get(p) || new Uint8Array(0)); }\",\n"
    "    \"    self.postMessage({ phase: 'done', result: { ok: exitCode === 0, exitCode, stdout: joinChunks(stdoutChunks), stderr: joinChunks(stderrChunks), writes, deletes: Array.from(deletedSet) } });\",\n"
    "    \"  } catch (err) {\",\n"
    "    \"    self.postMessage({ phase: 'done', result: { ok: false, exitCode: 1, stdout: '', stderr: String(err && err.message ? err.message : err), trapKind: 'wasm_trap', writes: {}, deletes: [] } });\",\n"
    "    \"  }\",\n"
    "    \"};\"\n"
    "  ].join(\"\\n\");\n"
    "  const workerBlobUrl = URL.createObjectURL(new Blob([workerSource], { type: \"application/javascript\" }));\n"
    "\n"
    "  window.__fenixCancelWorker = function(runId) {\n"
    "    const entry = activeWorkers.get(runId);\n"
    "    if (!entry) return false;\n"
    "    entry.finish({ ok: false, exitCode: 130, stdout: \"\", stderr: \"branch_cancelled\", trapKind: \"branch_cancelled\", writes: {}, deletes: [] });\n"
    "    return true;\n"
    "  };\n"
    "\n"
    "  async function getOrCompileCachedModule(cacheKey, wasmSlot, wasmUrl, initBudgetMs) {\n"
    "    const hit = moduleCache.get(cacheKey);\n"
    "    if (hit) {\n"
    "      moduleCache.delete(cacheKey);\n"
    "      moduleCache.set(cacheKey, hit);\n"
    "      return { mod: hit.mod, wasmBytes: hit.wasmBytes, cacheHit: true };\n"
    "    }\n"
    "    const wasmBytes = await loadCshmSlot(wasmSlot, wasmUrl);\n"
    "    let timer = null;\n"
    "    const mod = await Promise.race([\n"
    "      WebAssembly.compile(wasmBytes),\n"
    "      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(\"init_budget_exceeded\")), Math.max(1, initBudgetMs)); })\n"
    "    ]).finally(() => { if (timer) clearTimeout(timer); });\n"
    "    const copy = new Uint8Array(wasmBytes);\n"
    "    if (moduleCache.size >= MAX_MODULE_CACHE) {\n"
    "      const oldest = moduleCache.keys().next().value;\n"
    "      if (oldest !== undefined) moduleCache.delete(oldest);\n"
    "    }\n"
    "    moduleCache.set(cacheKey, { mod, wasmBytes: copy });\n"
    "    return { mod, wasmBytes: copy, cacheHit: false };\n"
    "  }\n"
    "\n"
    "  window.__fenixRunWasiFromCshm = async function(runId, releaseDigest, engineAbi, wasmSlot, wasmUrl, cowfsSlot, cowfsUrl, initSliceMs, callSliceMs) {\n"
    "    const initMs = Math.max(1, Number(initSliceMs) || 2000);\n"
    "    const callMs = Math.max(1, Number(callSliceMs) || 5000);\n"
    "    const initDeadline = performance.now() + initMs;\n"
    "    try {\n"
    "      const cacheKey = String(releaseDigest || wasmSlot) + \":\" + String(engineAbi || \"fenix-wasi-webkit-v1\");\n"
    "      const [{ mod, wasmBytes, cacheHit }, cowfsBytes] = await Promise.all([\n"
    "        getOrCompileCachedModule(cacheKey, wasmSlot, wasmUrl, initMs),\n"
    "        loadCshmSlot(cowfsSlot, cowfsUrl)\n"
    "      ]);\n"
    "      const snap = JSON.parse(dec.decode(cowfsBytes));\n"
    "      const remInitMs = Math.max(1, Math.ceil(initDeadline - performance.now()));\n"
    "      return await new Promise((resolve) => {\n"
    "        let settled = false;\n"
    "        let initTimer = null;\n"
    "        let callTimer = null;\n"
    "        const worker = new Worker(workerBlobUrl);\n"
    "        function finish(res) {\n"
    "          if (settled) return;\n"
    "          settled = true;\n"
    "          if (initTimer) clearTimeout(initTimer);\n"
    "          if (callTimer) clearTimeout(callTimer);\n"
    "          activeWorkers.delete(runId);\n"
    "          try { worker.terminate(); } catch (_) {}\n"
    "          resolve(Object.assign({}, res, { cacheHit }));\n"
    "        }\n"
    "        activeWorkers.set(runId, { worker, finish });\n"
    "        initTimer = setTimeout(() => {\n"
    "          finish({ ok: false, exitCode: 124, stdout: \"\", stderr: \"init_budget_exceeded\", trapKind: \"init_budget_exceeded\", writes: {}, deletes: [] });\n"
    "        }, remInitMs);\n"
    "        worker.onmessage = function(ev) {\n"
    "          const data = ev.data || {};\n"
    "          if (data.phase === \"init_done\") {\n"
    "            if (initTimer) { clearTimeout(initTimer); initTimer = null; }\n"
    "            callTimer = setTimeout(() => {\n"
    "              finish({ ok: false, exitCode: 124, stdout: \"\", stderr: \"call_budget_exceeded\", trapKind: \"call_budget_exceeded\", writes: {}, deletes: [] });\n"
    "            }, callMs);\n"
    "            return;\n"
    "          }\n"
    "          if (data.phase === \"done\" && data.result) finish(data.result);\n"
    "        };\n"
    "        worker.onerror = function(err) {\n"
    "          finish({ ok: false, exitCode: 1, stdout: \"\", stderr: String(err && err.message ? err.message : \"worker_error\"), trapKind: \"wasm_trap\", writes: {}, deletes: [] });\n"
    "        };\n"
    "        try { worker.postMessage({ mod, snap }); } catch (_) { worker.postMessage({ wasmBytes, snap }); }\n"
    "      });\n"
    "    } catch (err) {\n"
    "      const msg = String(err && err.message ? err.message : err);\n"
    "      const isInitTimeout = msg.includes(\"init_budget_exceeded\");\n"
    "      return { ok: false, exitCode: isInitTimeout ? 124 : 1, stdout: \"\", stderr: msg, trapKind: isInitTimeout ? \"init_budget_exceeded\" : \"wasm_trap\", writes: {}, deletes: [] };\n"
    "    }\n"
    "  };\n"
    "})();\n"
    "</script>\n"
    "</body>\n"
    "</html>\n";

const char *fenix_wasi_sandbox_runner_html(size_t *out_len) {
    if (out_len) *out_len = sizeof(FT_WASI_SANDBOX_RUNNER_HTML) - 1u;
    return FT_WASI_SANDBOX_RUNNER_HTML;
}
