/* Firm reason: 5 (standalone zero-skew C11 JSONL /bind oracle CLI linking #authority fenix-ns-policy.coax, fenix-tassadar-bridge.c, and psionic-exec-call.c for Dragoon-Tassadar-300M v5-Fenix & Fireworks GRPO RL — #15100) */
#ifndef _WIN32
#ifndef _DARWIN_C_SOURCE
#define _DARWIN_C_SOURCE 1
#endif
#ifndef _POSIX_C_SOURCE
#define _POSIX_C_SOURCE 200809L
#endif
#endif

#include "fenix-tassadar-bridge.h"

#include <ctype.h>
#include <errno.h>
#include <inttypes.h>
#include <limits.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/* ---- Minimal self-contained JSON field extractors (zero external dependencies) ---- */

static const char *find_json_key(const char *json, const char *key) {
    char pat[128];
    snprintf(pat, sizeof(pat), "\"%s\"", key);
    const char *p = json;
    while ((p = strstr(p, pat)) != NULL) {
        const char *q = p + strlen(pat);
        while (*q && isspace((unsigned char)*q)) q++;
        if (*q == ':') {
            q++;
            while (*q && isspace((unsigned char)*q)) q++;
            return q;
        }
        p += 1;
    }
    return NULL;
}

static bool json_get_string(const char *json, const char *key, char *out, size_t cap) {
    const char *p = find_json_key(json, key);
    if (!p || *p != '"') return false;
    p++;
    size_t k = 0;
    while (*p && *p != '"' && k + 1u < cap) {
        if (*p == '\\' && p[1]) {
            p++;
            if (*p == 'n') out[k++] = '\n';
            else if (*p == 'r') out[k++] = '\r';
            else if (*p == 't') out[k++] = '\t';
            else if (*p == '\\' || *p == '"' || *p == '/') out[k++] = *p;
            else out[k++] = *p;
            p++;
        } else {
            out[k++] = *p++;
        }
    }
    out[k] = '\0';
    return (*p == '"');
}

static bool json_get_int(const char *json, const char *key, int64_t *out) {
    const char *p = find_json_key(json, key);
    if (!p) return false;
    if (*p != '-' && *p != '+' && !isdigit((unsigned char)*p)) return false;
    char *ep = NULL;
    long long v = strtoll(p, &ep, 10);
    if (!ep || ep == p) return false;
    *out = (int64_t)v;
    return true;
}

static bool json_get_bool(const char *json, const char *key, bool *out) {
    const char *p = find_json_key(json, key);
    if (!p) return false;
    if (strncmp(p, "true", 4) == 0) { *out = true; return true; }
    if (strncmp(p, "false", 5) == 0) { *out = false; return true; }
    return false;
}

static int json_get_i64_array(const char *json, const char *key, int64_t *out, int max_n) {
    const char *p = find_json_key(json, key);
    if (!p || *p != '[') return 0;
    p++;
    int n = 0;
    while (*p && *p != ']' && n < max_n) {
        while (*p && (isspace((unsigned char)*p) || *p == ',')) p++;
        if (*p == ']' || !*p) break;
        char *ep = NULL;
        errno = 0;
        long long v = strtoll(p, &ep, 10);
        if (!ep || ep == p) break;
        if (errno == ERANGE) {
            out[n++] = (*p == '-') ? INT64_MIN : INT64_MAX;
        } else {
            out[n++] = (int64_t)v;
        }
        p = ep;
    }
    return n;
}

static int json_get_wasm_i32_params(const char *json, const char *key, int32_t *out, int max_n) {
    int64_t raw[300];
    int cap = max_n < 300 ? max_n : 300;
    int n = json_get_i64_array(json, key, raw, cap);
    for (int i = 0; i < n; i++) {
        out[i] = (int32_t)(uint32_t)(uint64_t)raw[i];
    }
    return n;
}

static int json_get_struct_fields(const char *json, int32_t *sizes, int32_t *aligns, int max_n) {
    const char *p = find_json_key(json, "structFields");
    if (!p || *p != '[') return 0;
    p++;
    int n = 0;
    while (*p && *p != ']' && n < max_n) {
        const char *ob = strchr(p, '{');
        const char *arr_end = strchr(p, ']');
        if (!ob || (arr_end && ob > arr_end)) break;
        const char *cb = strchr(ob, '}');
        if (!cb) break;
        size_t len = (size_t)(cb - ob + 1);
        char obj[256];
        if (len >= sizeof(obj)) len = sizeof(obj) - 1u;
        memcpy(obj, ob, len);
        obj[len] = '\0';
        int64_t sz = 0, al = 0;
        if (json_get_int(obj, "size", &sz) && json_get_int(obj, "align", &al)) {
            sizes[n] = (int32_t)sz;
            aligns[n] = (int32_t)al;
            n++;
        }
        p = cb + 1;
    }
    return n;
}

static int hex_nib(char c) {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    if (c >= 'A' && c <= 'F') return c - 'A' + 10;
    return -1;
}

static size_t decode_hex(const char *hex, uint8_t *out, size_t cap) {
    size_t n = 0;
    while (hex[0] && hex[1] && n < cap) {
        int hi = hex_nib(hex[0]), lo = hex_nib(hex[1]);
        if (hi < 0 || lo < 0) break;
        out[n++] = (uint8_t)((hi << 4) | lo);
        hex += 2;
    }
    return n;
}

static size_t encode_bind_canonical(int32_t target_core, int32_t bind_kind,
                                    const int32_t *cells, size_t cell_count,
                                    uint8_t *out, size_t cap) {
    size_t need = 8u + cell_count * 4u;
    if (need > cap) return 0;
    uint32_t tc = (uint32_t)target_core;
    uint32_t bk = (uint32_t)bind_kind;
    out[0] = (uint8_t)(tc & 0xffu); out[1] = (uint8_t)((tc >> 8) & 0xffu);
    out[2] = (uint8_t)((tc >> 16) & 0xffu); out[3] = (uint8_t)((tc >> 24) & 0xffu);
    out[4] = (uint8_t)(bk & 0xffu); out[5] = (uint8_t)((bk >> 8) & 0xffu);
    out[6] = (uint8_t)((bk >> 16) & 0xffu); out[7] = (uint8_t)((bk >> 24) & 0xffu);
    for (size_t i = 0; i < cell_count; i++) {
        uint32_t u = (uint32_t)cells[i];
        out[8u + i * 4u + 0] = (uint8_t)(u & 0xffu);
        out[8u + i * 4u + 1] = (uint8_t)((u >> 8) & 0xffu);
        out[8u + i * 4u + 2] = (uint8_t)((u >> 16) & 0xffu);
        out[8u + i * 4u + 3] = (uint8_t)((u >> 24) & 0xffu);
    }
    return need;
}

/* Split text by '\n' matching JS/Swift `before.length === 0 ? [] : before.split("\n")`. */
static int split_lines(const char *s, const char **ptrs, size_t *lens, int max_lines) {
    if (!s || !s[0]) return 0;
    int n = 0;
    const char *p = s;
    while (n < max_lines) {
        const char *nl = strchr(p, '\n');
        if (!nl) {
            ptrs[n] = p;
            lens[n] = strlen(p);
            n++;
            break;
        }
        ptrs[n] = p;
        lens[n] = (size_t)(nl - p);
        n++;
        p = nl + 1;
    }
    return n;
}

static bool line_eq(const char *a, size_t la, const char *b, size_t lb) {
    return la == lb && (la == 0 || memcmp(a, b, la) == 0);
}

static int extract_diff_hunks(const char *before, const char *after, int32_t *out_quads, int max_hunks) {
    if (strcmp(before, after) == 0) return 0;
    const char *old_p[256], *new_p[256];
    size_t old_l[256], new_l[256];
    int no = split_lines(before, old_p, old_l, 256);
    int nn = split_lines(after, new_p, new_l, 256);
    int i = 0, j = 0, nh = 0;
    while ((i < no || j < nn) && nh < max_hunks) {
        if (i < no && j < nn && line_eq(old_p[i], old_l[i], new_p[j], new_l[j])) {
            i++; j++; continue;
        }
        int32_t old_start = i + 1, new_start = j + 1, old_cnt = 0, new_cnt = 0;
        while (i < no || j < nn) {
            if (i < no && j < nn && line_eq(old_p[i], old_l[i], new_p[j], new_l[j])) break;
            if (i < no && j < nn) {
                bool synced = false;
                for (int look = 1; look <= 4; look++) {
                    if (i + look < no && line_eq(old_p[i + look], old_l[i + look], new_p[j], new_l[j])) {
                        old_cnt += look; i += look; synced = true; break;
                    }
                    if (j + look < nn && line_eq(old_p[i], old_l[i], new_p[j + look], new_l[j + look])) {
                        new_cnt += look; j += look; synced = true; break;
                    }
                }
                if (!synced) { old_cnt++; new_cnt++; i++; j++; }
            } else if (i < no) { old_cnt++; i++; }
            else { new_cnt++; j++; }
        }
        out_quads[nh * 4 + 0] = old_start;
        out_quads[nh * 4 + 1] = old_cnt;
        out_quads[nh * 4 + 2] = new_start;
        out_quads[nh * 4 + 3] = new_cnt;
        nh++;
    }
    return nh;
}

static void json_print_escaped(const char *s) {
    putchar('"');
    for (; s && *s; s++) {
        if (*s == '"' || *s == '\\') { putchar('\\'); putchar(*s); }
        else if (*s == '\n') fputs("\\n", stdout);
        else if (*s == '\r') fputs("\\r", stdout);
        else if (*s == '\t') fputs("\\t", stdout);
        else putchar(*s);
    }
    putchar('"');
}

static void process_line(const char *line) {
    char id[128] = {0}, kind[32] = "exec_vm", core_id[96] = {0}, bind_kind_s[64] = "none";
    char program[4096] = {0}, bytes_hex[2048] = {0}, before_s[4096] = {0}, after_s[4096] = {0}, src_s[4096] = {0};
    (void)json_get_string(line, "id", id, sizeof(id));
    (void)json_get_string(line, "kind", kind, sizeof(kind));
    (void)json_get_string(line, "coreId", core_id, sizeof(core_id));
    (void)json_get_string(line, "bindKind", bind_kind_s, sizeof(bind_kind_s));
    if (!json_get_string(line, "program", program, sizeof(program))) {
        (void)json_get_string(line, "asm", program, sizeof(program));
    }

    int64_t target_core = 0, fuel_max = 4096, off = 0, slice_len = 0;
    bool dump_on_trap = false;
    (void)json_get_int(line, "targetCore", &target_core);
    (void)json_get_int(line, "fuelMax", &fuel_max);
    (void)json_get_int(line, "off", &off);
    (void)json_get_int(line, "len", &slice_len);
    (void)json_get_bool(line, "dumpOnTrap", &dump_on_trap);

    int32_t cells[300];
    size_t cell_count = 0;
    uint8_t canonical[1280];
    size_t canonical_len = 0;
    int32_t bind_code = -1;
    int32_t policy_st = 0;

    if (strcmp(bind_kind_s, "bind_bytes") == 0 || strcmp(bind_kind_s, "bind_bytes_packed3") == 0) {
        bool packed3 = (strcmp(bind_kind_s, "bind_bytes_packed3") == 0);
        bind_code = packed3 ? 1 : 0;
        (void)json_get_string(line, "bytesHex", bytes_hex, sizeof(bytes_hex));
        uint8_t raw[1024];
        size_t raw_len = decode_hex(bytes_hex, raw, sizeof(raw));
        policy_st = fenix_tassadar_validate_bind_slice((int32_t)target_core, bind_code, off, slice_len, (int64_t)raw_len);
        if (policy_st == 0) {
            cells[cell_count++] = (int32_t)slice_len;
            if (!packed3) {
                for (int64_t i = 0; i < slice_len; i++) cells[cell_count++] = (int32_t)raw[off + i];
            } else {
                for (int64_t i = 0; i < slice_len; i += 3) {
                    int32_t b0 = raw[off + i];
                    int32_t b1 = (i + 1 < slice_len) ? raw[off + i + 1] : 0;
                    int32_t b2 = (i + 2 < slice_len) ? raw[off + i + 2] : 0;
                    cells[cell_count++] = b0 | (b1 << 8) | (b2 << 16);
                }
            }
            canonical_len = encode_bind_canonical((int32_t)target_core, bind_code, cells, cell_count, canonical, sizeof(canonical));
        }
    } else if (strcmp(bind_kind_s, "bind_diff_hunks") == 0) {
        bind_code = 2;
        int64_t raw_quads[256];
        int32_t quads[256];
        int nq = json_get_i64_array(line, "hunkQuads", raw_quads, 256);
        int nh = 0;
        if (nq > 0 && (nq % 4) == 0) {
            nh = nq / 4;
            for (int i = 0; i < nq; i++) {
                int32_t qv = fenix_tassadar_validate_bind_int((int32_t)target_core, raw_quads[i]);
                if (qv != 0) { policy_st = qv; break; }
                quads[i] = (int32_t)raw_quads[i];
            }
        } else {
            (void)json_get_string(line, "beforeText", before_s, sizeof(before_s));
            (void)json_get_string(line, "afterText", after_s, sizeof(after_s));
            nh = extract_diff_hunks(before_s, after_s, quads, 64);
        }
        if (policy_st == 0) {
            policy_st = fenix_tassadar_validate_bind_slice((int32_t)target_core, bind_code, 0, nh, nh);
        }
        if (policy_st == 0) {
            cells[cell_count++] = nh;
            for (int i = 0; i < nh * 4; i++) cells[cell_count++] = quads[i];
            canonical_len = encode_bind_canonical((int32_t)target_core, bind_code, cells, cell_count, canonical, sizeof(canonical));
        }
    } else if (strcmp(bind_kind_s, "bind_ints") == 0) {
        bind_code = 3;
        int64_t vals[256];
        int nv = json_get_i64_array(line, "ints", vals, 256);
        policy_st = fenix_tassadar_validate_bind_slice((int32_t)target_core, bind_code, 0, nv, nv);
        if (policy_st == 0) {
            cells[cell_count++] = nv;
            for (int i = 0; i < nv; i++) {
                int32_t iv = fenix_tassadar_validate_bind_int((int32_t)target_core, vals[i]);
                if (iv != 0) {
                    policy_st = iv; break;
                }
                cells[cell_count++] = (int32_t)vals[i];
            }
            if (policy_st == 0) {
                canonical_len = encode_bind_canonical((int32_t)target_core, bind_code, cells, cell_count, canonical, sizeof(canonical));
            }
        }
    } else if (strcmp(bind_kind_s, "bind_ast_tokens") == 0) {
        bind_code = 4;
        (void)json_get_string(line, "sourceText", src_s, sizeof(src_s));
        int32_t toks[256];
        int nt = 0;
        for (const char *p = src_s; *p && nt < 256; p++) {
            if (*p == '(') toks[nt++] = 1;
            else if (*p == ')') toks[nt++] = -1;
            else if (*p == '[') toks[nt++] = 2;
            else if (*p == ']') toks[nt++] = -2;
            else if (*p == '{') toks[nt++] = 3;
            else if (*p == '}') toks[nt++] = -3;
            else if (*p == '"') toks[nt++] = 4;
            else if (*p == '\'') toks[nt++] = 5;
        }
        policy_st = fenix_tassadar_validate_bind_slice((int32_t)target_core, bind_code, 0, nt, nt);
        if (policy_st == 0) {
            cells[cell_count++] = nt;
            for (int i = 0; i < nt; i++) cells[cell_count++] = toks[i];
            canonical_len = encode_bind_canonical((int32_t)target_core, bind_code, cells, cell_count, canonical, sizeof(canonical));
        }
    } else if (strcmp(bind_kind_s, "bind_struct_layout") == 0) {
        bind_code = 5;
        int32_t sizes[128], aligns[128];
        int nf = json_get_struct_fields(line, sizes, aligns, 128);
        policy_st = fenix_tassadar_validate_bind_slice((int32_t)target_core, bind_code, 0, nf, nf);
        if (policy_st == 0) {
            cells[cell_count++] = nf;
            for (int i = 0; i < nf; i++) {
                cells[cell_count++] = sizes[i];
                cells[cell_count++] = aligns[i];
            }
            canonical_len = encode_bind_canonical((int32_t)target_core, bind_code, cells, cell_count, canonical, sizeof(canonical));
        }
    }

    if (policy_st != 0) {
        printf("{\"id\":"); json_print_escaped(id);
        printf(",\"ok\":false,\"status\":\"bind_rejected\",\"policyStatus\":%d,\"out\":\"\",\"trapKind\":\"malformed\",\"fuelUsed\":0,\"lossMask\":0}\n", policy_st);
        return;
    }

    FenixTassadarResult r;
    if (strcmp(kind, "wasm_core") == 0) {
        int32_t params[300];
        int np = json_get_wasm_i32_params(line, "params", params, 300);
        fenix_tassadar_eval_wasm_core(core_id, cells, cell_count, canonical, canonical_len, params, (size_t)np, &r);
    } else {
        fenix_tassadar_eval_exec_vm(program, strlen(program),
                                    cell_count > 0 ? cells : NULL, cell_count,
                                    canonical_len > 0 ? canonical : NULL, canonical_len,
                                    (int32_t)fuel_max, dump_on_trap, &r);
    }

    printf("{\"id\":"); json_print_escaped(id);
    printf(",\"ok\":%s,\"status\":", r.ok ? "true" : "false"); json_print_escaped(r.trap_kind);
    printf(",\"exitCode\":%d,\"out\":", r.exit_code); json_print_escaped(r.stdout_buf);
    printf(",\"trapKind\":"); json_print_escaped(r.trap_kind);
    printf(",\"fuelUsed\":%d,\"bindSpecSha256\":", r.fuel_used); json_print_escaped(r.bind_spec_sha256);
    printf(",\"vmCommitSha256\":"); json_print_escaped(r.vm_commit_sha256);
    printf(",\"lossMask\":%d", r.loss_mask);
    if (r.trap_snapshot_enabled) {
        printf(",\"trapDump\":{\"pc\":%d,\"lastOp\":%d,\"stackTop\":[", r.trap_pc, r.trap_last_op);
        for (int i = 0; i < r.trap_stack_top_count; i++) {
            printf("%s%" PRId64, i > 0 ? "," : "", r.trap_stack_top[i]);
        }
        printf("]}");
    }
    printf("}\n");
}

int main(void) {
    char *line = NULL;
    size_t cap = 0;
    ssize_t nread;
    while ((nread = getline(&line, &cap, stdin)) != -1) {
        char *p = line;
        while (*p && isspace((unsigned char)*p)) p++;
        if (!*p) continue;
        process_line(p);
    }
    free(line);
    return 0;
}
