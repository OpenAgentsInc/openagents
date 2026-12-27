/* Firm reason: 5 (zero-dependency C11 wasm32-wasi Tier-1 Fenix PMW1 cartridge: real JSON dot-path/index query utility `jq.wasm` over Fenix cowfs). */
#include <ctype.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef struct {
    const char *s;
    size_t len;
    size_t pos;
} JScan;

static void j_ws(JScan *sc) {
    while (sc->pos < sc->len) {
        char c = sc->s[sc->pos];
        if (c == ' ' || c == '\t' || c == '\r' || c == '\n') sc->pos++;
        else break;
    }
}

static int j_skip_string(JScan *sc) {
    if (sc->pos >= sc->len || sc->s[sc->pos] != '"') return -1;
    sc->pos++;
    while (sc->pos < sc->len) {
        char c = sc->s[sc->pos++];
        if (c == '\\') {
            if (sc->pos >= sc->len) return -1;
            sc->pos++;
        } else if (c == '"') {
            return 0;
        }
    }
    return -1;
}

static int j_skip_value(JScan *sc);

static int j_skip_array(JScan *sc) {
    if (sc->pos >= sc->len || sc->s[sc->pos] != '[') return -1;
    sc->pos++;
    j_ws(sc);
    if (sc->pos < sc->len && sc->s[sc->pos] == ']') { sc->pos++; return 0; }
    for (;;) {
        if (j_skip_value(sc) != 0) return -1;
        j_ws(sc);
        if (sc->pos >= sc->len) return -1;
        if (sc->s[sc->pos] == ']') { sc->pos++; return 0; }
        if (sc->s[sc->pos] != ',') return -1;
        sc->pos++;
    }
}

static int j_skip_object(JScan *sc) {
    if (sc->pos >= sc->len || sc->s[sc->pos] != '{') return -1;
    sc->pos++;
    j_ws(sc);
    if (sc->pos < sc->len && sc->s[sc->pos] == '}') { sc->pos++; return 0; }
    for (;;) {
        j_ws(sc);
        if (j_skip_string(sc) != 0) return -1;
        j_ws(sc);
        if (sc->pos >= sc->len || sc->s[sc->pos] != ':') return -1;
        sc->pos++;
        if (j_skip_value(sc) != 0) return -1;
        j_ws(sc);
        if (sc->pos >= sc->len) return -1;
        if (sc->s[sc->pos] == '}') { sc->pos++; return 0; }
        if (sc->s[sc->pos] != ',') return -1;
        sc->pos++;
    }
}

static int j_skip_value(JScan *sc) {
    j_ws(sc);
    if (sc->pos >= sc->len) return -1;
    char c = sc->s[sc->pos];
    if (c == '"') return j_skip_string(sc);
    if (c == '{') return j_skip_object(sc);
    if (c == '[') return j_skip_array(sc);
    if (c == 't' && sc->pos + 4 <= sc->len && memcmp(sc->s + sc->pos, "true", 4) == 0) { sc->pos += 4; return 0; }
    if (c == 'f' && sc->pos + 5 <= sc->len && memcmp(sc->s + sc->pos, "false", 5) == 0) { sc->pos += 5; return 0; }
    if (c == 'n' && sc->pos + 4 <= sc->len && memcmp(sc->s + sc->pos, "null", 4) == 0) { sc->pos += 4; return 0; }
    if (c == '-' || isdigit((unsigned char)c)) {
        if (c == '-') sc->pos++;
        while (sc->pos < sc->len && (isdigit((unsigned char)sc->s[sc->pos]) ||
               sc->s[sc->pos] == '.' || sc->s[sc->pos] == 'e' || sc->s[sc->pos] == 'E' ||
               sc->s[sc->pos] == '+' || sc->s[sc->pos] == '-')) {
            sc->pos++;
        }
        return 0;
    }
    return -1;
}

static int j_find_key(const char *obj, size_t obj_len, const char *key, size_t key_len,
                      const char **out_val, size_t *out_len) {
    JScan sc = { obj, obj_len, 0 };
    j_ws(&sc);
    if (sc.pos >= sc.len || sc.s[sc.pos] != '{') return -1;
    sc.pos++;
    j_ws(&sc);
    if (sc.pos < sc.len && sc.s[sc.pos] == '}') return -1;
    for (;;) {
        j_ws(&sc);
        size_t ks = sc.pos;
        if (j_skip_string(&sc) != 0) return -1;
        size_t ke = sc.pos;
        int match = (ke >= ks + 2 && (ke - ks - 2) == key_len && memcmp(sc.s + ks + 1, key, key_len) == 0);
        j_ws(&sc);
        if (sc.pos >= sc.len || sc.s[sc.pos] != ':') return -1;
        sc.pos++;
        j_ws(&sc);
        size_t vs = sc.pos;
        if (j_skip_value(&sc) != 0) return -1;
        size_t ve = sc.pos;
        if (match) {
            *out_val = sc.s + vs;
            *out_len = ve - vs;
            return 0;
        }
        j_ws(&sc);
        if (sc.pos >= sc.len || sc.s[sc.pos] != ',') return -1;
        sc.pos++;
    }
}

static int j_find_index(const char *arr, size_t arr_len, int target_idx,
                        const char **out_val, size_t *out_len) {
    if (target_idx < 0) return -1;
    JScan sc = { arr, arr_len, 0 };
    j_ws(&sc);
    if (sc.pos >= sc.len || sc.s[sc.pos] != '[') return -1;
    sc.pos++;
    j_ws(&sc);
    if (sc.pos < sc.len && sc.s[sc.pos] == ']') return -1;
    int idx = 0;
    for (;;) {
        j_ws(&sc);
        size_t vs = sc.pos;
        if (j_skip_value(&sc) != 0) return -1;
        size_t ve = sc.pos;
        if (idx == target_idx) {
            *out_val = sc.s + vs;
            *out_len = ve - vs;
            return 0;
        }
        idx++;
        j_ws(&sc);
        if (sc.pos >= sc.len || sc.s[sc.pos] != ',') return -1;
        sc.pos++;
    }
}

static void emit_unquoted_string(FILE *fp, const char *s, size_t len) {
    if (len < 2 || s[0] != '"' || s[len - 1] != '"') {
        fwrite(s, 1, len, fp);
        return;
    }
    for (size_t i = 1; i + 1 < len; i++) {
        if (s[i] == '\\' && i + 2 < len) {
            i++;
            switch (s[i]) {
                case 'n': fputc('\n', fp); break;
                case 'r': fputc('\r', fp); break;
                case 't': fputc('\t', fp); break;
                case '"': fputc('"', fp); break;
                case '\\': fputc('\\', fp); break;
                default: fputc(s[i], fp); break;
            }
        } else {
            fputc(s[i], fp);
        }
    }
}

int main(int argc, char **argv) {
    int raw_mode = 0;
    const char *out_path = NULL;
    const char *file_path = NULL;
    const char *query = ".";

    for (int i = 1; i < argc; i++) {
        if (strcmp(argv[i], "-r") == 0) {
            raw_mode = 1;
        } else if (strcmp(argv[i], "-o") == 0 && i + 1 < argc) {
            out_path = argv[++i];
        } else if (!file_path) {
            file_path = argv[i];
        } else {
            query = argv[i];
        }
    }
    if (!file_path) {
        fprintf(stderr, "usage: jq.wasm [-r] [-o out.txt] <file.json> [.<path>]\n");
        return 2;
    }

    FILE *fp = fopen(file_path, "rb");
    if (!fp) {
        fprintf(stderr, "jq.wasm: cannot open %s\n", file_path);
        return 1;
    }
    fseek(fp, 0, SEEK_END);
    long fsz = ftell(fp);
    fseek(fp, 0, SEEK_SET);
    if (fsz <= 0 || fsz > 8 * 1024 * 1024) {
        fclose(fp);
        fprintf(stderr, "jq.wasm: invalid file size\n");
        return 1;
    }
    char *buf = (char *)malloc((size_t)fsz + 1);
    if (!buf) { fclose(fp); return 1; }
    size_t nr = fread(buf, 1, (size_t)fsz, fp);
    fclose(fp);
    buf[nr] = '\0';

    const char *cur = buf;
    size_t cur_len = nr;
    const char *q = query;
    if (*q == '.') q++;

    while (*q) {
        if (*q == '[') {
            q++;
            int idx = atoi(q);
            while (*q && *q != ']') q++;
            if (*q == ']') q++;
            if (*q == '.') q++;
            const char *nv = NULL;
            size_t nl = 0;
            if (j_find_index(cur, cur_len, idx, &nv, &nl) != 0) {
                fprintf(stderr, "jq.wasm: index [%d] not found\n", idx);
                free(buf);
                return 3;
            }
            cur = nv;
            cur_len = nl;
        } else {
            const char *seg_s = q;
            while (*q && *q != '.' && *q != '[') q++;
            size_t seg_l = (size_t)(q - seg_s);
            if (*q == '.') q++;
            if (seg_l == 0) continue;
            const char *nv = NULL;
            size_t nl = 0;
            if (j_find_key(cur, cur_len, seg_s, seg_l, &nv, &nl) != 0) {
                fprintf(stderr, "jq.wasm: key '%.*s' not found\n", (int)seg_l, seg_s);
                free(buf);
                return 3;
            }
            cur = nv;
            cur_len = nl;
        }
    }

    FILE *out = stdout;
    if (out_path) {
        out = fopen(out_path, "wb");
        if (!out) {
            fprintf(stderr, "jq.wasm: cannot write %s\n", out_path);
            free(buf);
            return 4;
        }
    }
    if (raw_mode && cur_len >= 2 && cur[0] == '"' && cur[cur_len - 1] == '"') {
        emit_unquoted_string(out, cur, cur_len);
    } else {
        fwrite(cur, 1, cur_len, out);
    }
    fputc('\n', out);
    if (out_path) fclose(out);
    free(buf);
    return 0;
}
