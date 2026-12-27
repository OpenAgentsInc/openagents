/* Firm reason: 5 (minimal C11 wasm32-wasi CLI wrapper for real upstream SQLite3 amalgamation `sqlite3.wasm` Tier-1 Fenix PMW1 cartridge). */
#include "sqlite3.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef struct {
    FILE *out;
    int header_printed;
    int show_header;
    int json_mode;
    int row_count;
} SqlEmit;

static void emit_json_str(FILE *out, const char *s) {
    fputc('"', out);
    for (const unsigned char *p = (const unsigned char *)s; *p; p++) {
        if (*p == '"') fputs("\\\"", out);
        else if (*p == '\\') fputs("\\\\", out);
        else if (*p == '\n') fputs("\\n", out);
        else if (*p == '\r') fputs("\\r", out);
        else if (*p == '\t') fputs("\\t", out);
        else if (*p < 0x20) fprintf(out, "\\u%04x", *p);
        else fputc(*p, out);
    }
    fputc('"', out);
}

static int exec_cb(void *ud, int argc, char **argv, char **cols) {
    SqlEmit *em = (SqlEmit *)ud;
    if (em->json_mode) {
        if (em->row_count > 0) fputc(',', em->out);
        fputc('{', em->out);
        for (int i = 0; i < argc; i++) {
            if (i > 0) fputc(',', em->out);
            emit_json_str(em->out, cols[i] ? cols[i] : "");
            fputc(':', em->out);
            if (!argv[i]) fputs("null", em->out);
            else emit_json_str(em->out, argv[i]);
        }
        fputc('}', em->out);
        em->row_count++;
        return 0;
    }
    if (em->show_header && !em->header_printed) {
        for (int i = 0; i < argc; i++) {
            if (i > 0) fputc('|', em->out);
            fputs(cols[i] ? cols[i] : "", em->out);
        }
        fputc('\n', em->out);
        em->header_printed = 1;
    }
    for (int i = 0; i < argc; i++) {
        if (i > 0) fputc('|', em->out);
        fputs(argv[i] ? argv[i] : "", em->out);
    }
    fputc('\n', em->out);
    em->row_count++;
    return 0;
}

int main(int argc, char **argv) {
    const char *db_path = NULL;
    const char *sql = NULL;
    const char *out_path = NULL;
    int readonly = 0;
    SqlEmit em;
    memset(&em, 0, sizeof(em));
    em.out = stdout;

    for (int i = 1; i < argc; i++) {
        if (strcmp(argv[i], "-readonly") == 0) readonly = 1;
        else if (strcmp(argv[i], "-header") == 0) em.show_header = 1;
        else if (strcmp(argv[i], "-json") == 0) em.json_mode = 1;
        else if (strcmp(argv[i], "-o") == 0 && i + 1 < argc) out_path = argv[++i];
        else if (!db_path) db_path = argv[i];
        else if (!sql) sql = argv[i];
    }

    if (!db_path || !sql) {
        fprintf(stderr, "usage: sqlite3.wasm [-readonly] [-header] [-json] [-o out.txt] <db|:memory:> <sql>\n");
        return 2;
    }

    sqlite3 *db = NULL;
    int flags = readonly ? SQLITE_OPEN_READONLY : (SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE);
    int rc = sqlite3_open_v2(db_path, &db, flags, "unix-none");
    if (rc != SQLITE_OK) {
        fprintf(stderr, "sqlite3.wasm: open failed (%d): %s\n", rc, db ? sqlite3_errmsg(db) : "oom");
        if (db) sqlite3_close(db);
        return 1;
    }

    if (out_path) {
        em.out = fopen(out_path, "wb");
        if (!em.out) {
            fprintf(stderr, "sqlite3.wasm: cannot open output %s\n", out_path);
            sqlite3_close(db);
            return 4;
        }
    }

    if (em.json_mode) fputc('[', em.out);
    char *errmsg = NULL;
    rc = sqlite3_exec(db, sql, exec_cb, &em, &errmsg);
    if (em.json_mode) {
        fputs("]\n", em.out);
    }
    if (rc != SQLITE_OK) {
        fprintf(stderr, "sqlite3.wasm: SQL error (%d): %s\n", rc, errmsg ? errmsg : "unknown");
        if (errmsg) sqlite3_free(errmsg);
        if (out_path) fclose(em.out);
        sqlite3_close(db);
        return 3;
    }

    if (out_path) fclose(em.out);
    sqlite3_close(db);
    return 0;
}
