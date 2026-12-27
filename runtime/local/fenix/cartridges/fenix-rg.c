/* Firm reason: 5 (zero-dependency C11 wasm32-wasi Tier-1 Fenix PMW1 cartridge: fast literal + regex recursive repo search `rg.wasm` over Fenix cowfs). */
#include <ctype.h>
#include <dirent.h>
#include <regex.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>

typedef struct {
    const char *pattern;
    int ignore_case;
    int fixed_strings;
    int line_numbers;
    int files_only;
    int count_only;
    int max_matches;
    int total_matches;
    int use_regex;
    regex_t re;
    FILE *out;
} RgOpts;

static int str_contains_ci(const char *hay, const char *needle) {
    size_t nlen = strlen(needle);
    if (nlen == 0) return 1;
    for (const char *p = hay; *p; p++) {
        size_t i = 0;
        while (i < nlen && p[i] &&
               tolower((unsigned char)p[i]) == tolower((unsigned char)needle[i])) {
            i++;
        }
        if (i == nlen) return 1;
    }
    return 0;
}

static int line_matches(const RgOpts *opt, const char *line) {
    if (opt->use_regex) {
        return regexec(&opt->re, line, 0, NULL, 0) == 0;
    }
    if (opt->ignore_case) {
        return str_contains_ci(line, opt->pattern);
    }
    return strstr(line, opt->pattern) != NULL;
}

static void search_file(RgOpts *opt, const char *path) {
    if (opt->max_matches > 0 && opt->total_matches >= opt->max_matches) return;
    FILE *fp = fopen(path, "rb");
    if (!fp) return;

    char buf[16384];
    int line_no = 0;
    int file_matches = 0;
    while (fgets(buf, sizeof(buf), fp)) {
        line_no++;
        size_t len = strlen(buf);
        while (len > 0 && (buf[len - 1] == '\n' || buf[len - 1] == '\r')) {
            buf[--len] = '\0';
        }
        if (line_matches(opt, buf)) {
            file_matches++;
            opt->total_matches++;
            if (opt->files_only) {
                fprintf(opt->out, "%s\n", path);
                break;
            }
            if (!opt->count_only) {
                if (opt->line_numbers) {
                    fprintf(opt->out, "%s:%d:%s\n", path, line_no, buf);
                } else {
                    fprintf(opt->out, "%s:%s\n", path, buf);
                }
            }
            if (opt->max_matches > 0 && opt->total_matches >= opt->max_matches) {
                break;
            }
        }
    }
    if (opt->count_only && file_matches > 0) {
        fprintf(opt->out, "%s:%d\n", path, file_matches);
    }
    fclose(fp);
}

static int cmp_str_ptr(const void *a, const void *b) {
    const char *sa = *(const char *const *)a;
    const char *sb = *(const char *const *)b;
    return strcmp(sa, sb);
}

static void walk_path(RgOpts *opt, const char *path, int depth) {
    if (depth > 32) return;
    if (opt->max_matches > 0 && opt->total_matches >= opt->max_matches) return;
    struct stat st;
    if (stat(path, &st) != 0) return;
    if (S_ISREG(st.st_mode)) {
        search_file(opt, path);
        return;
    }
    if (!S_ISDIR(st.st_mode)) return;

    DIR *d = opendir(path);
    if (!d) return;
    char **names = NULL;
    size_t count = 0, cap = 0;
    struct dirent *ent;
    while ((ent = readdir(d)) != NULL) {
        if (strcmp(ent->d_name, ".") == 0 || strcmp(ent->d_name, "..") == 0) continue;
        if (strcmp(ent->d_name, ".git") == 0 || strcmp(ent->d_name, "node_modules") == 0) continue;
        if (count == cap) {
            cap = cap ? cap * 2 : 32;
            char **next = (char **)realloc(names, cap * sizeof(char *));
            if (!next) break;
            names = next;
        }
        names[count++] = strdup(ent->d_name);
    }
    closedir(d);

    if (count > 1) {
        qsort(names, count, sizeof(char *), cmp_str_ptr);
    }
    for (size_t i = 0; i < count; i++) {
        char child[4096];
        if (strcmp(path, ".") == 0) {
            snprintf(child, sizeof(child), "%s", names[i]);
        } else {
            size_t plen = strlen(path);
            if (plen > 0 && path[plen - 1] == '/') {
                snprintf(child, sizeof(child), "%s%s", path, names[i]);
            } else {
                snprintf(child, sizeof(child), "%s/%s", path, names[i]);
            }
        }
        walk_path(opt, child, depth + 1);
        free(names[i]);
    }
    free(names);
}

int main(int argc, char **argv) {
    RgOpts opt;
    memset(&opt, 0, sizeof(opt));
    opt.line_numbers = 1;
    opt.out = stdout;

    const char *out_path = NULL;
    const char *targets[64];
    int target_count = 0;

    for (int i = 1; i < argc; i++) {
        const char *a = argv[i];
        if (strcmp(a, "-i") == 0) opt.ignore_case = 1;
        else if (strcmp(a, "-F") == 0) opt.fixed_strings = 1;
        else if (strcmp(a, "-n") == 0) opt.line_numbers = 1;
        else if (strcmp(a, "-N") == 0) opt.line_numbers = 0;
        else if (strcmp(a, "-l") == 0) opt.files_only = 1;
        else if (strcmp(a, "-c") == 0) opt.count_only = 1;
        else if (strcmp(a, "-m") == 0 && i + 1 < argc) opt.max_matches = atoi(argv[++i]);
        else if (strcmp(a, "-o") == 0 && i + 1 < argc) out_path = argv[++i];
        else if (!opt.pattern) opt.pattern = a;
        else if (target_count < 64) targets[target_count++] = a;
    }

    if (!opt.pattern) {
        fprintf(stderr, "usage: rg.wasm [-i] [-F] [-n|-N] [-l] [-c] [-m N] [-o out.txt] <pattern> [path...]\n");
        return 2;
    }
    if (target_count == 0) {
        targets[target_count++] = ".";
    }

    if (!opt.fixed_strings) {
        int flags = REG_EXTENDED | REG_NOSUB | (opt.ignore_case ? REG_ICASE : 0);
        if (regcomp(&opt.re, opt.pattern, flags) != 0) {
            fprintf(stderr, "rg.wasm: invalid regex: %s\n", opt.pattern);
            return 2;
        }
        opt.use_regex = 1;
    }

    if (out_path) {
        opt.out = fopen(out_path, "wb");
        if (!opt.out) {
            fprintf(stderr, "rg.wasm: cannot open output %s\n", out_path);
            if (opt.use_regex) regfree(&opt.re);
            return 4;
        }
    }

    for (int i = 0; i < target_count; i++) {
        walk_path(&opt, targets[i], 0);
    }

    if (out_path) fclose(opt.out);
    if (opt.use_regex) regfree(&opt.re);
    return opt.total_matches > 0 ? 0 : 1;
}
