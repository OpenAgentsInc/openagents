/* Firm reason: 5 (zero-dependency C11 wasm32-wasi Tier-1 Fenix PMW1 cartridge: multi-language AST outline & symbol extractor `tree-sitter.wasm` for TS/JS/C/Swift/Coax/Python over Fenix cowfs). */
#include <ctype.h>
#include <dirent.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>

typedef enum {
    LANG_UNKNOWN = 0,
    LANG_TS_JS,
    LANG_C,
    LANG_SWIFT,
    LANG_COAX,
    LANG_PYTHON
} LangKind;

typedef struct {
    char file[512];
    char kind[24];
    char name[128];
    int start_line;
    int end_line;
} SymbolRec;

typedef struct {
    SymbolRec *items;
    size_t count;
    size_t cap;
    const char *kind_filter;
    int json_mode;
    FILE *out;
} SymList;

static void push_sym(SymList *list, const char *file, const char *kind, const char *name, int s, int e) {
    if (list->kind_filter && strcmp(list->kind_filter, kind) != 0) return;
    if (list->count == list->cap) {
        size_t ncap = list->cap ? list->cap * 2 : 64;
        SymbolRec *next = (SymbolRec *)realloc(list->items, ncap * sizeof(SymbolRec));
        if (!next) return;
        list->items = next;
        list->cap = ncap;
    }
    SymbolRec *r = &list->items[list->count++];
    snprintf(r->file, sizeof(r->file), "%s", file);
    snprintf(r->kind, sizeof(r->kind), "%s", kind);
    snprintf(r->name, sizeof(r->name), "%s", name);
    r->start_line = s;
    r->end_line = e >= s ? e : s;
}

static LangKind detect_lang(const char *path) {
    const char *dot = strrchr(path, '.');
    if (!dot) return LANG_UNKNOWN;
    if (strcmp(dot, ".ts") == 0 || strcmp(dot, ".tsx") == 0 ||
        strcmp(dot, ".js") == 0 || strcmp(dot, ".jsx") == 0 ||
        strcmp(dot, ".mjs") == 0 || strcmp(dot, ".cjs") == 0) return LANG_TS_JS;
    if (strcmp(dot, ".c") == 0 || strcmp(dot, ".h") == 0 ||
        strcmp(dot, ".cc") == 0 || strcmp(dot, ".cpp") == 0 ||
        strcmp(dot, ".hpp") == 0 || strcmp(dot, ".m") == 0) return LANG_C;
    if (strcmp(dot, ".swift") == 0) return LANG_SWIFT;
    if (strcmp(dot, ".coax") == 0) return LANG_COAX;
    if (strcmp(dot, ".py") == 0) return LANG_PYTHON;
    return LANG_UNKNOWN;
}

static int is_ident_start(char c) {
    return isalpha((unsigned char)c) || c == '_' || c == '$';
}

static int is_ident_char(char c) {
    return isalnum((unsigned char)c) || c == '_' || c == '$';
}

static int read_ident(const char *p, char *out, size_t out_cap) {
    while (*p == ' ' || *p == '\t') p++;
    if (!is_ident_start(*p)) return 0;
    size_t i = 0;
    while (is_ident_char(p[i]) && i + 1 < out_cap) {
        out[i] = p[i];
        i++;
    }
    out[i] = '\0';
    return (int)i;
}

static int has_kw_prefix(const char *p, const char *kw, const char **after) {
    size_t len = strlen(kw);
    if (strncmp(p, kw, len) != 0) return 0;
    if (p[len] && is_ident_char(p[len])) return 0;
    *after = p + len;
    return 1;
}

static int count_brace_delta(const char *line) {
    int delta = 0;
    int in_sq = 0, in_dq = 0;
    for (size_t i = 0; line[i]; i++) {
        char c = line[i];
        if (c == '\\' && (in_sq || in_dq)) { if (line[i + 1]) i++; continue; }
        if (!in_dq && c == '\'') { in_sq = !in_sq; continue; }
        if (!in_sq && c == '"') { in_dq = !in_dq; continue; }
        if (in_sq || in_dq) continue;
        if (c == '/' && line[i + 1] == '/') break;
        if (c == '{') delta++;
        else if (c == '}') delta--;
    }
    return delta;
}

static int count_leading_spaces(const char *line) {
    int n = 0;
    for (; *line; line++) {
        if (*line == ' ') n++;
        else if (*line == '\t') n += 4;
        else break;
    }
    return n;
}

static void parse_file(SymList *list, const char *path) {
    LangKind lang = detect_lang(path);
    if (lang == LANG_UNKNOWN) return;

    FILE *fp = fopen(path, "rb");
    if (!fp) return;

    char **lines = NULL;
    size_t nlines = 0, lcap = 0;
    char buf[16384];
    while (fgets(buf, sizeof(buf), fp)) {
        size_t len = strlen(buf);
        while (len > 0 && (buf[len - 1] == '\n' || buf[len - 1] == '\r')) buf[--len] = '\0';
        if (nlines == lcap) {
            lcap = lcap ? lcap * 2 : 128;
            char **nl = (char **)realloc(lines, lcap * sizeof(char *));
            if (!nl) break;
            lines = nl;
        }
        lines[nlines++] = strdup(buf);
    }
    fclose(fp);

    int *brace_end = (int *)calloc(nlines + 1, sizeof(int));
    if (!brace_end) goto cleanup;

    /* Precompute matching closing-brace line for every line opening a '{' block. */
    for (size_t i = 0; i < nlines; i++) {
        if (lang == LANG_PYTHON) {
            int base_ind = count_leading_spaces(lines[i]);
            size_t end_i = i;
            for (size_t j = i + 1; j < nlines; j++) {
                const char *t = lines[j];
                while (*t == ' ' || *t == '\t') t++;
                if (*t == '\0' || *t == '#') continue;
                if (count_leading_spaces(lines[j]) <= base_ind) break;
                end_i = j;
            }
            brace_end[i] = (int)(end_i + 1);
        } else {
            int depth = 0;
            int opened = 0;
            size_t end_i = i;
            for (size_t j = i; j < nlines; j++) {
                int d = count_brace_delta(lines[j]);
                if (!opened && strchr(lines[j], '{') != NULL) opened = 1;
                depth += d;
                end_i = j;
                if (opened && depth <= 0) break;
                if (!opened && j > i + 6) { end_i = i; break; }
            }
            brace_end[i] = (int)(end_i + 1);
        }
    }

    for (size_t i = 0; i < nlines; i++) {
        const char *p = lines[i];
        while (*p == ' ' || *p == '\t') p++;
        if (*p == '\0' || strncmp(p, "//", 2) == 0 || strncmp(p, "/*", 2) == 0 || *p == '*') continue;

        const char *after = NULL;
        char name[128];
        int sline = (int)(i + 1);
        int eline = brace_end[i];

        if (lang == LANG_TS_JS) {
            if (has_kw_prefix(p, "export", &after)) { p = after; while (*p == ' ' || *p == '\t') p++; }
            if (has_kw_prefix(p, "default", &after)) { p = after; while (*p == ' ' || *p == '\t') p++; }
            if (has_kw_prefix(p, "declare", &after)) { p = after; while (*p == ' ' || *p == '\t') p++; }
            if (has_kw_prefix(p, "abstract", &after)) { p = after; while (*p == ' ' || *p == '\t') p++; }
            if (has_kw_prefix(p, "async", &after)) { p = after; while (*p == ' ' || *p == '\t') p++; }

            if (has_kw_prefix(p, "function", &after) && read_ident(after, name, sizeof(name))) {
                push_sym(list, path, "function", name, sline, eline);
            } else if (has_kw_prefix(p, "class", &after) && read_ident(after, name, sizeof(name))) {
                push_sym(list, path, "class", name, sline, eline);
            } else if (has_kw_prefix(p, "interface", &after) && read_ident(after, name, sizeof(name))) {
                push_sym(list, path, "interface", name, sline, eline);
            } else if (has_kw_prefix(p, "type", &after) && read_ident(after, name, sizeof(name))) {
                push_sym(list, path, "type", name, sline, sline);
            } else if (has_kw_prefix(p, "enum", &after) && read_ident(after, name, sizeof(name))) {
                push_sym(list, path, "enum", name, sline, eline);
            } else if (has_kw_prefix(p, "const", &after) && strncmp(lines[i], "export ", 7) == 0 &&
                       read_ident(after, name, sizeof(name))) {
                push_sym(list, path, "const", name, sline, strchr(lines[i], '{') ? eline : sline);
            }
        } else if (lang == LANG_COAX) {
            if (has_kw_prefix(p, "pub", &after)) { p = after; while (*p == ' ' || *p == '\t') p++; }
            if (has_kw_prefix(p, "fn", &after) && read_ident(after, name, sizeof(name))) {
                push_sym(list, path, "function", name, sline, eline);
            } else if (has_kw_prefix(p, "struct", &after) && read_ident(after, name, sizeof(name))) {
                push_sym(list, path, "struct", name, sline, eline);
            } else if (has_kw_prefix(p, "enum", &after) && read_ident(after, name, sizeof(name))) {
                push_sym(list, path, "enum", name, sline, eline);
            } else if (has_kw_prefix(p, "const", &after) && read_ident(after, name, sizeof(name))) {
                push_sym(list, path, "const", name, sline, sline);
            }
        } else if (lang == LANG_SWIFT) {
            while (has_kw_prefix(p, "public", &after) || has_kw_prefix(p, "private", &after) ||
                   has_kw_prefix(p, "internal", &after) || has_kw_prefix(p, "fileprivate", &after) ||
                   has_kw_prefix(p, "final", &after) || has_kw_prefix(p, "static", &after) ||
                   has_kw_prefix(p, "nonisolated", &after) || has_kw_prefix(p, "mutating", &after)) {
                p = after;
                while (*p == ' ' || *p == '\t') p++;
            }
            if (has_kw_prefix(p, "func", &after) && read_ident(after, name, sizeof(name))) {
                push_sym(list, path, "function", name, sline, eline);
            } else if (has_kw_prefix(p, "struct", &after) && read_ident(after, name, sizeof(name))) {
                push_sym(list, path, "struct", name, sline, eline);
            } else if (has_kw_prefix(p, "class", &after) && read_ident(after, name, sizeof(name))) {
                push_sym(list, path, "class", name, sline, eline);
            } else if (has_kw_prefix(p, "actor", &after) && read_ident(after, name, sizeof(name))) {
                push_sym(list, path, "actor", name, sline, eline);
            } else if (has_kw_prefix(p, "enum", &after) && read_ident(after, name, sizeof(name))) {
                push_sym(list, path, "enum", name, sline, eline);
            } else if (has_kw_prefix(p, "protocol", &after) && read_ident(after, name, sizeof(name))) {
                push_sym(list, path, "protocol", name, sline, eline);
            }
        } else if (lang == LANG_PYTHON) {
            if (has_kw_prefix(p, "async", &after)) { p = after; while (*p == ' ' || *p == '\t') p++; }
            if (has_kw_prefix(p, "def", &after) && read_ident(after, name, sizeof(name))) {
                push_sym(list, path, "function", name, sline, eline);
            } else if (has_kw_prefix(p, "class", &after) && read_ident(after, name, sizeof(name))) {
                push_sym(list, path, "class", name, sline, eline);
            }
        } else if (lang == LANG_C) {
            if (count_leading_spaces(lines[i]) == 0 && lines[i][0] != '#') {
                if (has_kw_prefix(p, "typedef", &after) && strstr(p, "struct")) {
                    const char *brace = strchr(p, '{');
                    if (brace && eline > sline && eline <= (int)nlines) {
                        const char *cl = lines[eline - 1];
                        const char *rb = strchr(cl, '}');
                        if (rb && read_ident(rb + 1, name, sizeof(name))) {
                            push_sym(list, path, "struct", name, sline, eline);
                        }
                    }
                } else {
                    const char *lp = strchr(p, '(');
                    const char *lb = strchr(p, '{');
                    if (lp && (lb || (i + 1 < nlines && strchr(lines[i + 1], '{'))) && !strchr(p, ';')) {
                        const char *q = lp;
                        while (q > p && (q[-1] == ' ' || q[-1] == '\t')) q--;
                        const char *end_id = q;
                        while (q > p && is_ident_char(q[-1])) q--;
                        size_t idlen = (size_t)(end_id - q);
                        if (idlen > 0 && idlen < sizeof(name) &&
                            !(idlen == 2 && strncmp(q, "if", 2) == 0) &&
                            !(idlen == 3 && strncmp(q, "for", 3) == 0) &&
                            !(idlen == 5 && strncmp(q, "while", 5) == 0) &&
                            !(idlen == 6 && strncmp(q, "switch", 6) == 0)) {
                            memcpy(name, q, idlen);
                            name[idlen] = '\0';
                            push_sym(list, path, "function", name, sline, eline);
                        }
                    }
                }
            }
        }
    }

cleanup:
    free(brace_end);
    for (size_t i = 0; i < nlines; i++) free(lines[i]);
    free(lines);
}

static int cmp_str(const void *a, const void *b) {
    return strcmp(*(const char *const *)a, *(const char *const *)b);
}

static void walk_dir(SymList *list, const char *path, int depth) {
    if (depth > 32) return;
    struct stat st;
    if (stat(path, &st) != 0) return;
    if (S_ISREG(st.st_mode)) { parse_file(list, path); return; }
    if (!S_ISDIR(st.st_mode)) return;

    DIR *d = opendir(path);
    if (!d) return;
    char **names = NULL;
    size_t count = 0, cap = 0;
    struct dirent *ent;
    while ((ent = readdir(d)) != NULL) {
        if (strcmp(ent->d_name, ".") == 0 || strcmp(ent->d_name, "..") == 0 ||
            strcmp(ent->d_name, ".git") == 0 || strcmp(ent->d_name, "node_modules") == 0) continue;
        if (count == cap) {
            cap = cap ? cap * 2 : 32;
            char **nx = (char **)realloc(names, cap * sizeof(char *));
            if (!nx) break;
            names = nx;
        }
        names[count++] = strdup(ent->d_name);
    }
    closedir(d);
    if (count > 1) qsort(names, count, sizeof(char *), cmp_str);
    for (size_t i = 0; i < count; i++) {
        char child[4096];
        if (strcmp(path, ".") == 0) snprintf(child, sizeof(child), "%s", names[i]);
        else snprintf(child, sizeof(child), "%s/%s", path, names[i]);
        walk_dir(list, child, depth + 1);
        free(names[i]);
    }
    free(names);
}

static void emit_json_str(FILE *out, const char *s) {
    fputc('"', out);
    for (const unsigned char *p = (const unsigned char *)s; *p; p++) {
        if (*p == '"') fputs("\\\"", out);
        else if (*p == '\\') fputs("\\\\", out);
        else fputc(*p, out);
    }
    fputc('"', out);
}

int main(int argc, char **argv) {
    SymList list;
    memset(&list, 0, sizeof(list));
    list.out = stdout;

    const char *out_path = NULL;
    const char *targets[64];
    int ntargets = 0;

    for (int i = 1; i < argc; i++) {
        if (strcmp(argv[i], "-json") == 0) list.json_mode = 1;
        else if (strcmp(argv[i], "-kind") == 0 && i + 1 < argc) list.kind_filter = argv[++i];
        else if (strcmp(argv[i], "-o") == 0 && i + 1 < argc) out_path = argv[++i];
        else if (ntargets < 64) targets[ntargets++] = argv[i];
    }
    if (ntargets == 0) targets[ntargets++] = ".";

    for (int i = 0; i < ntargets; i++) walk_dir(&list, targets[i], 0);

    if (out_path) {
        list.out = fopen(out_path, "wb");
        if (!list.out) {
            fprintf(stderr, "tree-sitter.wasm: cannot open output %s\n", out_path);
            free(list.items);
            return 4;
        }
    }

    if (list.json_mode) {
        fputc('[', list.out);
        for (size_t i = 0; i < list.count; i++) {
            const SymbolRec *r = &list.items[i];
            if (i > 0) fputc(',', list.out);
            fputs("{\"file\":", list.out); emit_json_str(list.out, r->file);
            fputs(",\"kind\":", list.out); emit_json_str(list.out, r->kind);
            fputs(",\"name\":", list.out); emit_json_str(list.out, r->name);
            fprintf(list.out, ",\"startLine\":%d,\"endLine\":%d}", r->start_line, r->end_line);
        }
        fputs("]\n", list.out);
    } else {
        for (size_t i = 0; i < list.count; i++) {
            const SymbolRec *r = &list.items[i];
            fprintf(list.out, "%s:%d-%d %s %s\n", r->file, r->start_line, r->end_line, r->kind, r->name);
        }
    }

    if (out_path) fclose(list.out);
    free(list.items);
    return 0;
}
