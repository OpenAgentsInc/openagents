// Firm reason: 6 (Windows Win32 + Edge WebView2 + oa-worker process host for the bare Coax + @effect/ui desktop app).
//
// The Windows twin of apps/desktop/linux/main.c: one window, one WebView2 showing the bare
// @effect/ui bundle (resources/WebUI, served on https://openagents.example/), and one
// oa-worker.exe child on pipes. The page talks to this host with window.chrome.webview.postMessage
// ({method: drag|getAuth|authMagicStart|authMagicVerify|authOAuth|authSyncToken|authLogout|
// interrupt|getCwd|pickCwd|setCwd|setConversation|submit}); the host answers with window.__oaBareEvent /
// __oaBareAck / __oaBareRpc / __oaBareFocus, exactly as the Linux and macOS hosts do.
//
// WorkOS sign-in is required before oa-worker starts (OA_AGENT_REQUIRE_AUTH=1): Magic Auth email
// codes and Google/Apple OAuth (PKCE through an RFC 8252 127.0.0.1 loopback listener), with the
// session kept in %APPDATA%\openagents\desktop-auth.json (per-user profile ACL) and HTTPS via WinHTTP.
//
// WebView2Loader.dll ships beside OpenAgents.exe; the WebView2 Runtime (Evergreen) comes with
// Windows 11 and current Windows 10. Prompts are validated by the shared Coax core (Bridge.h).
#define COBJMACROS
#define WIN32_LEAN_AND_MEAN
#ifndef UNICODE
#define UNICODE
#endif
#ifndef _UNICODE
#define _UNICODE
#endif
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <bcrypt.h>
#include <winhttp.h>
#include <dwmapi.h>
#include <shellapi.h>
#include <shlobj.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <wchar.h>

#include "WebView2.h"
#include "Bridge.h"
#include "portal.h"

#define OA_PATH_MAX 4096
#define OA_MAX_RECENT_CWDS 8
#define OA_STDERR_TAIL_MAX 4096
#define OA_APP_HOST L"openagents.example"
#define OA_APP_URL L"https://openagents.example/index.html"
#define OA_MODEL "google/gemini-4-neon"

#define WM_OA_WORKER_LINE (WM_APP + 1)   // wParam = generation, lParam = malloc'd NUL-terminated line
#define WM_OA_WORKER_EXIT (WM_APP + 2)   // wParam = generation, lParam = exit code
#define WM_OA_CALL (WM_APP + 3)          // wParam = void (*)(void *), lParam = its argument (UI thread)
#define WM_OA_OAUTH_SOCK (WM_APP + 4)    // WSAAsyncSelect on the OAuth loopback listener
#define WM_OA_EXIT_TIMER 1
#define WM_OA_OAUTH_TIMER 2
#define WM_OA_UPDATE_INITIAL_TIMER 3
#define WM_OA_UPDATE_POLL_TIMER 4

#define OA_DEFAULT_API_ORIGIN "https://openagents.com"
#define OA_DEFAULT_CONVEX_URL "https://convex.openagents.com"
#define OA_WORKOS_ORIGIN "https://api.workos.com"
#define OA_NETWORK_ERROR "Could not reach openagents.com. Check your connection and try again."

typedef struct {
  char **items;
  int count;
} StrList;

typedef struct {
  char origin[256];
  char account_id[256];
  char email[320];
  char label[320];
  char workos_user_id[256];
  char access_token[4096];
  char refresh_token[4096];
  long long expires_at_ms;
} BareAuthSession;

typedef struct {
  char token[4096];
  long long expires_at_ms;
  char account_id[256];
  char convex_url[512];
} BareSyncGrant;

typedef struct {
  HINSTANCE inst;
  HWND hwnd;
  ICoreWebView2Environment *env;
  ICoreWebView2Controller *controller;
  ICoreWebView2 *view;
  Portal *portal;

  wchar_t exe_dir[OA_PATH_MAX];
  wchar_t web_root[OA_PATH_MAX];
  wchar_t worker_path[OA_PATH_MAX];
  char cwd[OA_PATH_MAX];
  char session_id[64];
  StrList recent;
  char api_origin[256];

  // WorkOS auth (oa-worker only ever starts once auth_verified is TRUE)
  BareAuthSession auth;
  BareSyncGrant sync_grant;
  BOOL auth_verified;
  BOOL auth_check_in_flight;
  char pending_magic_token[1024];
  char pending_magic_email[320];

  // OAuth PKCE loopback listener (RFC 8252: 127.0.0.1:<ephemeral port>)
  SOCKET oauth_sock;
  BOOL wsa_started;
  char oauth_redirect_uri[384];
  char oauth_rpc_id[128];
  char oauth_verifier[128];
  char oauth_state[160];
  char oauth_email_hint[320];

  HANDLE job;
  HANDLE proc;
  HANDLE stdin_w;
  DWORD worker_pid;
  volatile LONG worker_gen;
  BOOL worker_ready;
  BOOL turn_active;
  BOOL shutting_down;
  StrList pending;  // lines queued until the worker says "ready"

  CRITICAL_SECTION tail_lock;
  char stderr_tail[OA_STDERR_TAIL_MAX + 1];
  size_t stderr_len;

  // Unified auto-updater state (#14189)
  char update_origin[256];
  char build_channel[16];
  char build_version[64];
  long long build_number;
  char build_commit[64];
  char build_short_commit[16];
  char build_arch[16];
  char update_status[24];
  char update_latest_version[64];
  long long update_latest_build;
  char update_latest_commit[16];
  char update_summary[256];
  char update_artifact_url[512];
  char update_artifact_sha256[80];
  char update_artifact_format[24];
  char update_apply_mode[24];
  char update_detail[256];
  BOOL update_can_auto_apply;
  BOOL update_check_in_flight;
  BOOL update_apply_in_flight;
  BOOL update_deferred_until_turn_end;
  UINT update_poll_sec;
  long long update_last_check_ms;

  const char *cli_cwd;
  int exit_after_ms;
  FILE *log;
} BareWinHost;

static BareWinHost g;

static void push_update_state_to_web(void);
static void updater_check_async(BOOL force);
static void updater_check_if_stale(void);
static void updater_apply(void);
static void updater_on_turn_ended(void);
static void updater_start(void);

// ---------------------------------------------------------------- Logging & strings

static void oa_log(const char *fmt, ...) {
  if (!g.log) return;
  SYSTEMTIME st;
  GetLocalTime(&st);
  fprintf(g.log, "%02u:%02u:%02u.%03u ", st.wHour, st.wMinute, st.wSecond, st.wMilliseconds);
  va_list ap;
  va_start(ap, fmt);
  vfprintf(g.log, fmt, ap);
  va_end(ap);
  fputc('\n', g.log);
  fflush(g.log);
}

static wchar_t *utf8_to_wide(const char *s) {
  if (!s) s = "";
  int n = MultiByteToWideChar(CP_UTF8, 0, s, -1, NULL, 0);
  wchar_t *w = (wchar_t *)calloc((size_t)(n > 0 ? n : 1), sizeof(wchar_t));
  if (w && n > 0) MultiByteToWideChar(CP_UTF8, 0, s, -1, w, n);
  return w;
}

static char *wide_to_utf8(const wchar_t *w) {
  if (!w) w = L"";
  int n = WideCharToMultiByte(CP_UTF8, 0, w, -1, NULL, 0, NULL, NULL);
  char *s = (char *)calloc((size_t)(n > 0 ? n : 1), 1);
  if (s && n > 0) WideCharToMultiByte(CP_UTF8, 0, w, -1, s, n, NULL, NULL);
  return s;
}

static char *str_dup(const char *s) {
  size_t n = strlen(s ? s : "");
  char *d = (char *)malloc(n + 1);
  if (d) memcpy(d, s ? s : "", n + 1);
  return d;
}

typedef struct {
  char *data;
  size_t len, cap;
} Buf;

static void buf_put(Buf *b, const char *s, size_t n) {
  if (b->len + n + 1 > b->cap) {
    size_t cap = b->cap ? b->cap : 256;
    while (cap < b->len + n + 1) cap *= 2;
    char *d = (char *)realloc(b->data, cap);
    if (!d) return;
    b->data = d;
    b->cap = cap;
  }
  memcpy(b->data + b->len, s, n);
  b->len += n;
  b->data[b->len] = '\0';
}
static void buf_str(Buf *b, const char *s) { buf_put(b, s, strlen(s)); }

// Appends s as a JSON string literal (quotes included).
static void buf_json_str(Buf *b, const char *s) {
  buf_put(b, "\"", 1);
  for (const unsigned char *p = (const unsigned char *)(s ? s : ""); *p; p++) {
    char esc[8];
    switch (*p) {
      case '"': buf_put(b, "\\\"", 2); break;
      case '\\': buf_put(b, "\\\\", 2); break;
      case '\n': buf_put(b, "\\n", 2); break;
      case '\r': buf_put(b, "\\r", 2); break;
      case '\t': buf_put(b, "\\t", 2); break;
      default:
        if (*p < 0x20) {
          snprintf(esc, sizeof(esc), "\\u%04x", *p);
          buf_put(b, esc, 6);
        } else {
          buf_put(b, (const char *)p, 1);
        }
    }
  }
  buf_put(b, "\"", 1);
}

static void list_clear(StrList *l) {
  for (int i = 0; i < l->count; i++) free(l->items[i]);
  free(l->items);
  l->items = NULL;
  l->count = 0;
}
static int list_has(const StrList *l, const char *s) {
  for (int i = 0; i < l->count; i++)
    if (_stricmp(l->items[i], s) == 0) return 1;  // Windows paths compare case-insensitively
  return 0;
}
static void list_push(StrList *l, char *owned) {
  char **items = (char **)realloc(l->items, sizeof(char *) * (size_t)(l->count + 1));
  if (!items) { free(owned); return; }
  l->items = items;
  l->items[l->count++] = owned;
}

// ---------------------------------------------------------------- Minimal JSON reader
// Just enough JSON for the bridge: top-level object members that are strings, integers or
// arrays of strings. Nested values are skipped correctly so keys inside them never match.

typedef struct { const char *p, *end; } Js;

static void js_ws(Js *j) { while (j->p < j->end && (*j->p == ' ' || *j->p == '\t' || *j->p == '\n' || *j->p == '\r')) j->p++; }

static int hex4(const char *p, unsigned *out) {
  unsigned v = 0;
  for (int i = 0; i < 4; i++) {
    char c = p[i];
    v <<= 4;
    if (c >= '0' && c <= '9') v |= (unsigned)(c - '0');
    else if (c >= 'a' && c <= 'f') v |= (unsigned)(c - 'a' + 10);
    else if (c >= 'A' && c <= 'F') v |= (unsigned)(c - 'A' + 10);
    else return 0;
  }
  *out = v;
  return 1;
}

static void utf8_put(Buf *b, unsigned cp) {
  char o[4];
  if (cp < 0x80) { o[0] = (char)cp; buf_put(b, o, 1); }
  else if (cp < 0x800) { o[0] = (char)(0xC0 | (cp >> 6)); o[1] = (char)(0x80 | (cp & 0x3F)); buf_put(b, o, 2); }
  else if (cp < 0x10000) { o[0] = (char)(0xE0 | (cp >> 12)); o[1] = (char)(0x80 | ((cp >> 6) & 0x3F)); o[2] = (char)(0x80 | (cp & 0x3F)); buf_put(b, o, 3); }
  else { o[0] = (char)(0xF0 | (cp >> 18)); o[1] = (char)(0x80 | ((cp >> 12) & 0x3F)); o[2] = (char)(0x80 | ((cp >> 6) & 0x3F)); o[3] = (char)(0x80 | (cp & 0x3F)); buf_put(b, o, 4); }
}

// Parses a string at j->p (which is '"'); returns malloc'd UTF-8 when out is non-NULL.
static int js_string(Js *j, char **out) {
  if (j->p >= j->end || *j->p != '"') return 0;
  j->p++;
  Buf b = {0};
  buf_put(&b, "", 0);
  while (j->p < j->end && *j->p != '"') {
    char c = *j->p++;
    if (c != '\\') { if (out) buf_put(&b, &c, 1); continue; }
    if (j->p >= j->end) break;
    char e = *j->p++;
    switch (e) {
      case 'n': if (out) buf_put(&b, "\n", 1); break;
      case 'r': if (out) buf_put(&b, "\r", 1); break;
      case 't': if (out) buf_put(&b, "\t", 1); break;
      case 'b': if (out) buf_put(&b, "\b", 1); break;
      case 'f': if (out) buf_put(&b, "\f", 1); break;
      case 'u': {
        unsigned cp = 0;
        if (j->end - j->p < 4 || !hex4(j->p, &cp)) { free(b.data); return 0; }
        j->p += 4;
        if (cp >= 0xD800 && cp <= 0xDBFF && j->end - j->p >= 6 && j->p[0] == '\\' && j->p[1] == 'u') {
          unsigned lo = 0;
          if (hex4(j->p + 2, &lo) && lo >= 0xDC00 && lo <= 0xDFFF) {
            cp = 0x10000 + ((cp - 0xD800) << 10) + (lo - 0xDC00);
            j->p += 6;
          }
        }
        if (out) utf8_put(&b, cp);
        break;
      }
      default: if (out) buf_put(&b, &e, 1);
    }
  }
  if (j->p >= j->end) { free(b.data); return 0; }
  j->p++;  // closing quote
  if (out) *out = b.data; else free(b.data);
  return 1;
}

static int js_skip(Js *j) {
  js_ws(j);
  if (j->p >= j->end) return 0;
  char c = *j->p;
  if (c == '"') return js_string(j, NULL);
  if (c == '{' || c == '[') {
    char close = c == '{' ? '}' : ']';
    j->p++;
    js_ws(j);
    if (j->p < j->end && *j->p == close) { j->p++; return 1; }
    for (;;) {
      if (c == '{') {
        js_ws(j);
        if (!js_string(j, NULL)) return 0;
        js_ws(j);
        if (j->p >= j->end || *j->p != ':') return 0;
        j->p++;
      }
      if (!js_skip(j)) return 0;
      js_ws(j);
      if (j->p >= j->end) return 0;
      if (*j->p == ',') { j->p++; continue; }
      if (*j->p == close) { j->p++; return 1; }
      return 0;
    }
  }
  while (j->p < j->end && *j->p != ',' && *j->p != '}' && *j->p != ']' && *j->p != ' ' && *j->p != '\n' && *j->p != '\r' && *j->p != '\t') j->p++;
  return 1;
}

// Positions j at the value of top-level member `key`; 0 when absent or malformed.
static int js_find(const char *json, size_t len, const char *key, Js *j) {
  j->p = json;
  j->end = json + len;
  js_ws(j);
  if (j->p >= j->end || *j->p != '{') return 0;
  j->p++;
  for (;;) {
    js_ws(j);
    if (j->p < j->end && *j->p == '}') return 0;
    char *name = NULL;
    if (!js_string(j, &name)) return 0;
    js_ws(j);
    if (j->p >= j->end || *j->p != ':') { free(name); return 0; }
    j->p++;
    js_ws(j);
    int hit = strcmp(name, key) == 0;
    free(name);
    if (hit) return 1;
    if (!js_skip(j)) return 0;
    js_ws(j);
    if (j->p < j->end && *j->p == ',') { j->p++; continue; }
    return 0;
  }
}

static char *json_get_str(const char *json, size_t len, const char *key) {
  Js j;
  char *out = NULL;
  if (!js_find(json, len, key, &j) || j.p >= j.end || *j.p != '"') return NULL;
  return js_string(&j, &out) ? out : NULL;
}

static int json_get_int(const char *json, size_t len, const char *key, long long *out) {
  Js j;
  if (!js_find(json, len, key, &j) || j.p >= j.end) return 0;
  char *endp = NULL;
  double v = strtod(j.p, &endp);
  if (endp == j.p) return 0;
  *out = (long long)v;
  return 1;
}

static BOOL json_get_bool(const char *json, size_t len, const char *key, BOOL fallback) {
  Js j;
  if (!js_find(json, len, key, &j) || j.p >= j.end) return fallback;
  if (j.end - j.p >= 4 && strncmp(j.p, "true", 4) == 0) return TRUE;
  if (j.end - j.p >= 5 && strncmp(j.p, "false", 5) == 0) return FALSE;
  return fallback;
}

// A top-level member that is an object, as a malloc'd JSON text (NULL when absent).
static char *json_get_obj(const char *json, size_t len, const char *key) {
  Js j;
  if (!js_find(json, len, key, &j) || j.p >= j.end || *j.p != '{') return NULL;
  const char *start = j.p;
  if (!js_skip(&j)) return NULL;
  size_t n = (size_t)(j.p - start);
  char *out = (char *)malloc(n + 1);
  if (out) { memcpy(out, start, n); out[n] = '\0'; }
  return out;
}

// A top-level member that is an array, as a malloc'd JSON text (NULL when absent).
static char *json_get_array(const char *json, size_t len, const char *key) {
  Js j;
  if (!js_find(json, len, key, &j) || j.p >= j.end || *j.p != '[') return NULL;
  const char *start = j.p;
  if (!js_skip(&j)) return NULL;
  size_t n = (size_t)(j.p - start);
  char *out = (char *)malloc(n + 1);
  if (out) { memcpy(out, start, n); out[n] = '\0'; }
  return out;
}

// json_get_str into a fixed buffer: fallback when absent; returns 1 when the member was present.
static int json_copy_str(const char *json, size_t len, const char *key, char *dst, size_t cap, const char *fallback) {
  char *v = json ? json_get_str(json, len, key) : NULL;
  snprintf(dst, cap, "%s", v ? v : (fallback ? fallback : ""));
  int had = v != NULL;
  free(v);
  return had;
}

static void json_get_str_array(const char *json, size_t len, const char *key, StrList *out) {
  Js j;
  if (!js_find(json, len, key, &j) || j.p >= j.end || *j.p != '[') return;
  j.p++;
  for (;;) {
    js_ws(&j);
    if (j.p >= j.end || *j.p == ']') return;
    if (*j.p == '"') {
      char *s = NULL;
      if (!js_string(&j, &s)) return;
      list_push(out, s);
    } else if (!js_skip(&j)) {
      return;
    }
    js_ws(&j);
    if (j.p < j.end && *j.p == ',') { j.p++; continue; }
    return;
  }
}

// ---------------------------------------------------------------- Paths & persisted state

static char *home_dir(void) {
  wchar_t buf[OA_PATH_MAX];
  DWORD n = GetEnvironmentVariableW(L"USERPROFILE", buf, OA_PATH_MAX);
  if (n == 0 || n >= OA_PATH_MAX) return str_dup("C:\\");
  return wide_to_utf8(buf);
}

// An existing directory as a full Windows path (backslashes, no trailing separator except a
// drive root), or NULL. "~" and "~/..." expand to %USERPROFILE%.
static char *canonical_existing_dir(const char *raw) {
  if (!raw) return NULL;
  while (*raw == ' ' || *raw == '\t' || *raw == '\r' || *raw == '\n') raw++;
  size_t n = strlen(raw);
  while (n > 0 && (raw[n - 1] == ' ' || raw[n - 1] == '\t' || raw[n - 1] == '\r' || raw[n - 1] == '\n')) n--;
  if (n == 0) return NULL;
  Buf b = {0};
  if (raw[0] == '~' && (n == 1 || raw[1] == '/' || raw[1] == '\\')) {
    char *home = home_dir();
    buf_str(&b, home);
    free(home);
    buf_put(&b, raw + 1, n - 1);
  } else {
    buf_put(&b, raw, n);
  }
  for (char *p = b.data; p && *p; p++) if (*p == '/') *p = '\\';
  wchar_t *w = utf8_to_wide(b.data);
  free(b.data);
  if (!w) return NULL;
  wchar_t full[OA_PATH_MAX];
  DWORD fn = GetFullPathNameW(w, OA_PATH_MAX, full, NULL);
  free(w);
  if (fn == 0 || fn >= OA_PATH_MAX) return NULL;
  DWORD attrs = GetFileAttributesW(full);
  if (attrs == INVALID_FILE_ATTRIBUTES || !(attrs & FILE_ATTRIBUTE_DIRECTORY)) return NULL;
  size_t len = wcslen(full);
  while (len > 3 && (full[len - 1] == L'\\' || full[len - 1] == L'/')) full[--len] = 0;
  if (len >= 2 && full[1] == L':' && full[0] >= L'a' && full[0] <= L'z') full[0] = (wchar_t)(full[0] - 32);
  return wide_to_utf8(full);
}

// %XDG_CONFIG_HOME%\openagents\desktop-state.json when set, else %APPDATA%\openagents\desktop-state.json.
static wchar_t *state_file_path(void) {
  wchar_t base[OA_PATH_MAX];
  DWORD n = GetEnvironmentVariableW(L"XDG_CONFIG_HOME", base, OA_PATH_MAX);
  if (n == 0 || n >= OA_PATH_MAX) n = GetEnvironmentVariableW(L"APPDATA", base, OA_PATH_MAX);
  if (n == 0 || n >= OA_PATH_MAX) return NULL;
  wchar_t *out = (wchar_t *)calloc(OA_PATH_MAX + 64, sizeof(wchar_t));
  if (out) _snwprintf(out, OA_PATH_MAX + 63, L"%ls\\openagents\\desktop-state.json", base);
  return out;
}

static char *read_file_utf8(const wchar_t *path, size_t *out_len) {
  HANDLE f = CreateFileW(path, GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, NULL, OPEN_EXISTING, 0, NULL);
  if (f == INVALID_HANDLE_VALUE) return NULL;
  LARGE_INTEGER sz;
  if (!GetFileSizeEx(f, &sz) || sz.QuadPart > (16 << 20)) { CloseHandle(f); return NULL; }
  char *data = (char *)malloc((size_t)sz.QuadPart + 1);
  DWORD got = 0;
  if (!data || !ReadFile(f, data, (DWORD)sz.QuadPart, &got, NULL)) { free(data); CloseHandle(f); return NULL; }
  CloseHandle(f);
  data[got] = '\0';
  if (out_len) *out_len = got;
  return data;
}

static void load_persisted_state(char **out_cwd, StrList *out_recent) {
  if (out_cwd) *out_cwd = NULL;
  wchar_t *path = state_file_path();
  if (!path) return;
  size_t len = 0;
  char *raw = read_file_utf8(path, &len);
  free(path);
  if (!raw) return;
  if (out_cwd) {
    char *c = json_get_str(raw, len, "cwd");
    if (c) { *out_cwd = canonical_existing_dir(c); free(c); }
  }
  if (out_recent) {
    StrList entries = {0};
    json_get_str_array(raw, len, "recentCwds", &entries);
    for (int i = 0; i < entries.count; i++) {
      char *canon = canonical_existing_dir(entries.items[i]);
      if (canon && !list_has(out_recent, canon)) list_push(out_recent, canon);
      else free(canon);
    }
    list_clear(&entries);
  }
  free(raw);
}

static void save_desktop_state(void) {
  // Merge on-disk recent directories so concurrent windows do not clobber each other.
  StrList disk = {0};
  load_persisted_state(NULL, &disk);
  StrList merged = {0};
  if (g.cwd[0]) list_push(&merged, str_dup(g.cwd));
  for (int i = 0; i < g.recent.count && merged.count < OA_MAX_RECENT_CWDS; i++)
    if (!list_has(&merged, g.recent.items[i])) list_push(&merged, str_dup(g.recent.items[i]));
  for (int i = 0; i < disk.count && merged.count < OA_MAX_RECENT_CWDS; i++)
    if (!list_has(&merged, disk.items[i])) list_push(&merged, str_dup(disk.items[i]));
  list_clear(&disk);
  list_clear(&g.recent);
  g.recent = merged;

  Buf b = {0};
  buf_str(&b, "{\n  \"cwd\": ");
  buf_json_str(&b, g.cwd);
  buf_str(&b, ",\n  \"recentCwds\": [");
  for (int i = 0; i < g.recent.count; i++) {
    buf_str(&b, i ? ",\n    " : "\n    ");
    buf_json_str(&b, g.recent.items[i]);
  }
  buf_str(&b, g.recent.count ? "\n  ]\n}\n" : "]\n}\n");

  wchar_t *path = state_file_path();
  if (path) {
    wchar_t dir[OA_PATH_MAX + 64];
    wcscpy(dir, path);
    wchar_t *slash = wcsrchr(dir, L'\\');
    if (slash) { *slash = 0; SHCreateDirectoryExW(NULL, dir, NULL); }
    wchar_t tmp[OA_PATH_MAX + 80];
    _snwprintf(tmp, OA_PATH_MAX + 79, L"%ls.%lu.tmp", path, GetCurrentProcessId());
    HANDLE f = CreateFileW(tmp, GENERIC_WRITE, 0, NULL, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
    if (f != INVALID_HANDLE_VALUE) {
      DWORD wrote = 0;
      BOOL ok = WriteFile(f, b.data, (DWORD)b.len, &wrote, NULL) && wrote == b.len;
      CloseHandle(f);
      if (!ok || !MoveFileExW(tmp, path, MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH)) DeleteFileW(tmp);
    }
    free(path);
  }
  free(b.data);
}

static void load_initial_directories(void) {
  char *home_raw = home_dir();
  char *home = canonical_existing_dir(home_raw);
  free(home_raw);
  if (!home) home = str_dup("C:\\");

  char *saved_cwd = NULL;
  StrList saved_recent = {0};
  load_persisted_state(&saved_cwd, &saved_recent);

  char env_buf[OA_PATH_MAX];
  DWORD en = GetEnvironmentVariableA("OA_DESKTOP_CWD", env_buf, sizeof(env_buf));
  char *env_dir = (en > 0 && en < sizeof(env_buf)) ? canonical_existing_dir(env_buf) : NULL;
  char *cli_dir = g.cli_cwd ? canonical_existing_dir(g.cli_cwd) : NULL;
  const char *recent_fallback = saved_recent.count > 0 ? saved_recent.items[0] : NULL;
  const char *active = cli_dir ? cli_dir : env_dir ? env_dir : saved_cwd ? saved_cwd : recent_fallback ? recent_fallback : home;
  snprintf(g.cwd, sizeof(g.cwd), "%s", active);

  list_push(&g.recent, str_dup(g.cwd));
  for (int i = 0; i < saved_recent.count && g.recent.count < OA_MAX_RECENT_CWDS; i++)
    if (!list_has(&g.recent, saved_recent.items[i])) list_push(&g.recent, str_dup(saved_recent.items[i]));

  list_clear(&saved_recent);
  free(cli_dir);
  free(env_dir);
  free(saved_cwd);
  free(home);
  save_desktop_state();
}

static void generate_session_id(void) {
  LARGE_INTEGER qpc;
  QueryPerformanceCounter(&qpc);
  unsigned long long r = (unsigned long long)qpc.QuadPart ^ ((unsigned long long)GetCurrentProcessId() << 32) ^ GetTickCount64();
  r ^= r >> 33; r *= 0xff51afd7ed558ccdULL; r ^= r >> 33;
  snprintf(g.session_id, sizeof(g.session_id), "bare-%08x%04x", (unsigned)(r & 0xFFFFFFFFu), (unsigned)((r >> 32) & 0xFFFFu));
}

// ---------------------------------------------------------------- WebView JS bridge

static void run_js(const char *js) {
  if (!g.view || !js) return;
  wchar_t *w = utf8_to_wide(js);
  if (w) ICoreWebView2_ExecuteScript(g.view, w, NULL);
  free(w);
}

static void focus_web_input(void) {
  if (g.controller) ICoreWebView2Controller_MoveFocus(g.controller, COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);
  run_js("window.__oaBareFocus && window.__oaBareFocus();");
}

static void push_raw_json_event_to_web(const char *json) {
  if (!json) return;
  Buf b = {0};
  buf_str(&b, "window.__oaBareEvent && window.__oaBareEvent(");
  buf_str(&b, json);
  buf_str(&b, ");");
  run_js(b.data);
  free(b.data);
}

static void push_ended_error(const char *text) {
  Buf b = {0};
  buf_str(&b, "{\"kind\":\"ended\",\"ending\":\"error\",\"text\":");
  buf_json_str(&b, text);
  buf_str(&b, "}");
  push_raw_json_event_to_web(b.data);
  free(b.data);
}

static char *build_cwd_state_json(void) {
  Buf b = {0};
  buf_str(&b, "{\"kind\":\"cwd\",\"cwd\":");
  buf_json_str(&b, g.cwd);
  buf_str(&b, ",\"recentCwds\":[");
  for (int i = 0; i < g.recent.count; i++) {
    if (i) buf_str(&b, ",");
    buf_json_str(&b, g.recent.items[i]);
  }
  buf_str(&b, "]}");
  return b.data;
}

static void push_cwd_state_to_web(void) {
  char *json = build_cwd_state_json();
  push_raw_json_event_to_web(json);
  free(json);
}

static void push_ack_to_web(const char *id, BOOL accepted) {
  Buf b = {0};
  buf_str(&b, "window.__oaBareAck && window.__oaBareAck(");
  buf_json_str(&b, id ? id : "");
  buf_str(&b, accepted ? ", true);" : ", false);");
  run_js(b.data);
  free(b.data);
}

// window.__oaBareRpc(id, payload) — payload is a JSON object text.
static void push_rpc_reply_to_web(const char *id, const char *payload_json) {
  if (!id || !id[0] || !payload_json) return;
  Buf b = {0};
  buf_str(&b, "window.__oaBareRpc && window.__oaBareRpc(");
  buf_json_str(&b, id);
  buf_str(&b, ", ");
  buf_str(&b, payload_json);
  buf_str(&b, ");");
  run_js(b.data);
  free(b.data);
}

static void push_rpc_fail(const char *id, const char *message) {
  Buf b = {0};
  buf_str(&b, "{\"ok\":false,\"message\":");
  buf_json_str(&b, message ? message : "");
  buf_str(&b, "}");
  push_rpc_reply_to_web(id, b.data);
  free(b.data);
}

// ---------------------------------------------------------------- WorkOS auth: helpers

static BOOL worker_ensure_started(void);
static void worker_stop_process(void);

static long long now_ms(void) {
  FILETIME ft;
  GetSystemTimeAsFileTime(&ft);
  ULARGE_INTEGER u;
  u.LowPart = ft.dwLowDateTime;
  u.HighPart = ft.dwHighDateTime;
  return (long long)((u.QuadPart - 116444736000000000ULL) / 10000ULL);
}

static void resolve_api_origin(void) {
  char env[256];
  DWORD n = GetEnvironmentVariableA("OPENAGENTS_API_ORIGIN", env, sizeof(env));
  if (n > 0 && n < sizeof(env) &&
      (strcmp(env, "https://staging.openagents.com") == 0 || strncmp(env, "http://127.0.0.1:", 17) == 0 ||
       strncmp(env, "http://localhost:", 17) == 0)) {
    snprintf(g.api_origin, sizeof(g.api_origin), "%s", env);
    size_t len = strlen(g.api_origin);
    while (len > 0 && g.api_origin[len - 1] == '/') g.api_origin[--len] = '\0';
  } else {
    snprintf(g.api_origin, sizeof(g.api_origin), "%s", OA_DEFAULT_API_ORIGIN);
  }
}

static wchar_t *auth_file_path(void) {
  wchar_t *state = state_file_path();
  if (!state) return NULL;
  wchar_t *slash = wcsrchr(state, L'\\');
  if (slash) wcscpy(slash + 1, L"desktop-auth.json");
  return state;
}

static BOOL write_file_atomic(const wchar_t *path, const char *data, size_t len) {
  wchar_t dir[OA_PATH_MAX + 64];
  wcsncpy(dir, path, OA_PATH_MAX + 63);
  dir[OA_PATH_MAX + 63] = 0;
  wchar_t *slash = wcsrchr(dir, L'\\');
  if (slash) { *slash = 0; SHCreateDirectoryExW(NULL, dir, NULL); }
  wchar_t tmp[OA_PATH_MAX + 80];
  _snwprintf(tmp, OA_PATH_MAX + 79, L"%ls.%lu.tmp", path, GetCurrentProcessId());
  HANDLE f = CreateFileW(tmp, GENERIC_WRITE, 0, NULL, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
  if (f == INVALID_HANDLE_VALUE) return FALSE;
  DWORD wrote = 0;
  BOOL ok = WriteFile(f, data, (DWORD)len, &wrote, NULL) && wrote == len;
  CloseHandle(f);
  if (!ok || !MoveFileExW(tmp, path, MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH)) {
    DeleteFileW(tmp);
    return FALSE;
  }
  return TRUE;
}

static BOOL constant_time_equal(const char *a, const char *b) {
  if (!a || !b) return FALSE;
  size_t la = strlen(a), lb = strlen(b);
  if (la == 0 || la != lb) return FALSE;
  unsigned char diff = 0;
  for (size_t i = 0; i < la; i++) diff |= (unsigned char)(a[i] ^ b[i]);
  return diff == 0;
}

static char *base64url_encode(const uint8_t *bytes, size_t len) {
  static const char T[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  char *out = (char *)malloc(len * 4 / 3 + 4);
  if (!out) return NULL;
  size_t o = 0;
  for (size_t i = 0; i < len; i += 3) {
    uint32_t v = (uint32_t)bytes[i] << 16;
    if (i + 1 < len) v |= (uint32_t)bytes[i + 1] << 8;
    if (i + 2 < len) v |= bytes[i + 2];
    out[o++] = T[(v >> 18) & 63];
    out[o++] = T[(v >> 12) & 63];
    if (i + 1 < len) out[o++] = T[(v >> 6) & 63];
    if (i + 2 < len) out[o++] = T[v & 63];
  }
  out[o] = '\0';
  return out;
}

static BOOL fill_random_bytes(uint8_t *buf, size_t len) {
  return BCRYPT_SUCCESS(BCryptGenRandom(NULL, buf, (ULONG)len, BCRYPT_USE_SYSTEM_PREFERRED_RNG));
}

static BOOL sha256(const void *data, size_t len, uint8_t out[32]) {
  BCRYPT_ALG_HANDLE alg = NULL;
  if (!BCRYPT_SUCCESS(BCryptOpenAlgorithmProvider(&alg, BCRYPT_SHA256_ALGORITHM, NULL, 0))) return FALSE;
  BOOL ok = BCRYPT_SUCCESS(BCryptHash(alg, NULL, 0, (PUCHAR)data, (ULONG)len, out, 32));
  BCryptCloseAlgorithmProvider(alg, 0);
  return ok;
}

// RFC 3986 percent-encoding of everything but unreserved characters.
static void buf_url_escape(Buf *b, const char *s) {
  static const char H[] = "0123456789ABCDEF";
  for (const unsigned char *p = (const unsigned char *)(s ? s : ""); *p; p++) {
    if ((*p >= 'A' && *p <= 'Z') || (*p >= 'a' && *p <= 'z') || (*p >= '0' && *p <= '9') || *p == '-' || *p == '.' ||
        *p == '_' || *p == '~') {
      buf_put(b, (const char *)p, 1);
    } else {
      char e[3] = {'%', H[*p >> 4], H[*p & 15]};
      buf_put(b, e, 3);
    }
  }
}

static int hexval(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  return -1;
}

// The decoded value of `name` in an application/x-www-form-urlencoded query, or NULL.
static char *extract_query_param(const char *query, const char *name) {
  if (!query || !name) return NULL;
  size_t nlen = strlen(name);
  for (const char *p = query; *p;) {
    const char *amp = strchr(p, '&');
    size_t seg = amp ? (size_t)(amp - p) : strlen(p);
    if (seg > nlen && strncmp(p, name, nlen) == 0 && p[nlen] == '=') {
      Buf b = {0};
      buf_put(&b, "", 0);
      for (const char *q = p + nlen + 1; q < p + seg; q++) {
        if (*q == '+') {
          buf_put(&b, " ", 1);
        } else if (*q == '%' && q + 2 < p + seg + 1 && hexval(q[1]) >= 0 && hexval(q[2]) >= 0) {
          char c = (char)(hexval(q[1]) * 16 + hexval(q[2]));
          buf_put(&b, &c, 1);
          q += 2;
        } else {
          buf_put(&b, q, 1);
        }
      }
      return b.data;
    }
    if (!amp) break;
    p = amp + 1;
  }
  return NULL;
}

static void normalize_email(const char *in, char *out, size_t cap) {
  while (in && (*in == ' ' || *in == '\t' || *in == '\r' || *in == '\n')) in++;
  snprintf(out, cap, "%s", in ? in : "");
  size_t n = strlen(out);
  while (n > 0 && (out[n - 1] == ' ' || out[n - 1] == '\t' || out[n - 1] == '\r' || out[n - 1] == '\n')) out[--n] = '\0';
  for (char *p = out; *p; p++) if (*p >= 'A' && *p <= 'Z') *p = (char)(*p - 'A' + 'a');
}

static void post_to_ui(void (*fn)(void *), void *arg) {
  if (!PostMessageW(g.hwnd, WM_OA_CALL, (WPARAM)fn, (LPARAM)arg)) free(arg);
}

static void run_background(LPTHREAD_START_ROUTINE fn, void *arg) {
  HANDLE t = CreateThread(NULL, 0, fn, arg, 0, NULL);
  if (t) CloseHandle(t);
  else free(arg);
}

// ---------------------------------------------------------------- WorkOS auth: session file

static void save_auth_session(const BareAuthSession *s) {
  Buf b = {0};
  char exp[32];
  snprintf(exp, sizeof(exp), "%lld", s->expires_at_ms);
  buf_str(&b, "{\n  \"origin\": "); buf_json_str(&b, s->origin);
  buf_str(&b, ",\n  \"accountId\": "); buf_json_str(&b, s->account_id);
  buf_str(&b, ",\n  \"email\": "); buf_json_str(&b, s->email);
  buf_str(&b, ",\n  \"label\": "); buf_json_str(&b, s->label);
  if (s->workos_user_id[0]) { buf_str(&b, ",\n  \"workosUserId\": "); buf_json_str(&b, s->workos_user_id); }
  buf_str(&b, ",\n  \"accessToken\": "); buf_json_str(&b, s->access_token);
  buf_str(&b, ",\n  \"refreshToken\": "); buf_json_str(&b, s->refresh_token);
  buf_str(&b, ",\n  \"expiresAtMs\": "); buf_str(&b, exp);
  buf_str(&b, "\n}\n");
  wchar_t *path = auth_file_path();
  if (path) {
    if (!write_file_atomic(path, b.data, b.len)) oa_log("could not save desktop-auth.json");
    free(path);
  }
  SecureZeroMemory(b.data, b.len);
  free(b.data);
}

static BOOL load_auth_session(BareAuthSession *out) {
  memset(out, 0, sizeof(*out));
  wchar_t *path = auth_file_path();
  if (!path) return FALSE;
  size_t len = 0;
  char *raw = read_file_utf8(path, &len);
  free(path);
  if (!raw) return FALSE;
  char orig[256], acct[256];
  json_copy_str(raw, len, "origin", orig, sizeof(orig), "");
  json_copy_str(raw, len, "accountId", acct, sizeof(acct), "");
  json_copy_str(raw, len, "accessToken", out->access_token, sizeof(out->access_token), "");
  BOOL ok = strcmp(orig, g.api_origin) == 0 && acct[0] && out->access_token[0];
  if (ok) {
    snprintf(out->origin, sizeof(out->origin), "%s", orig);
    snprintf(out->account_id, sizeof(out->account_id), "%s", acct);
    json_copy_str(raw, len, "email", out->email, sizeof(out->email), "");
    json_copy_str(raw, len, "label", out->label, sizeof(out->label), "");
    json_copy_str(raw, len, "workosUserId", out->workos_user_id, sizeof(out->workos_user_id), "");
    json_copy_str(raw, len, "refreshToken", out->refresh_token, sizeof(out->refresh_token), "");
    long long exp = 0;
    if (json_get_int(raw, len, "expiresAtMs", &exp)) out->expires_at_ms = exp;
  } else {
    memset(out, 0, sizeof(*out));
  }
  SecureZeroMemory(raw, len);
  free(raw);
  return ok;
}

static void clear_auth_session(void) {
  SecureZeroMemory(&g.auth, sizeof(g.auth));
  SecureZeroMemory(&g.sync_grant, sizeof(g.sync_grant));
  g.auth_verified = FALSE;
  g.pending_magic_token[0] = '\0';
  g.pending_magic_email[0] = '\0';
  wchar_t *path = auth_file_path();
  if (path) { DeleteFileW(path); free(path); }
}

static void push_auth_state_to_web(void) {
  Buf b = {0};
  BOOL in = g.auth_verified && g.auth.account_id[0];
  buf_str(&b, "{\"kind\":\"auth\",\"state\":");
  buf_str(&b, in ? "\"signed_in\"" : "\"signed_out\"");
  buf_str(&b, ",\"accountId\":"); buf_json_str(&b, in ? g.auth.account_id : "");
  buf_str(&b, ",\"email\":"); buf_json_str(&b, in ? g.auth.email : "");
  buf_str(&b, ",\"label\":"); buf_json_str(&b, in ? (g.auth.label[0] ? g.auth.label : g.auth.email) : "");
  buf_str(&b, "}");
  push_raw_json_event_to_web(b.data);
  free(b.data);
}

// ---------------------------------------------------------------- WorkOS auth: HTTPS (WinHTTP, background threads)

typedef struct {
  int status;  // 0 when the request did not complete (network error)
  char *body;
  size_t len;
} HttpResp;

static void http_resp_free(HttpResp *r) {
  if (r->body) { SecureZeroMemory(r->body, r->len); free(r->body); }
  memset(r, 0, sizeof(*r));
}

static HttpResp http_request(const char *origin, const char *method, const char *path, const char *json_body, const char *bearer) {
  HttpResp resp = {0};
  Buf url = {0};
  buf_str(&url, origin);
  buf_str(&url, path);
  wchar_t *wurl = utf8_to_wide(url.data);
  free(url.data);
  URL_COMPONENTS uc;
  memset(&uc, 0, sizeof(uc));
  uc.dwStructSize = sizeof(uc);
  wchar_t host[256], upath[2048];
  uc.lpszHostName = host;
  uc.dwHostNameLength = 256;
  uc.lpszUrlPath = upath;
  uc.dwUrlPathLength = 2048;
  wchar_t extra[2048];
  uc.lpszExtraInfo = extra;
  uc.dwExtraInfoLength = 2048;
  if (!wurl || !WinHttpCrackUrl(wurl, 0, 0, &uc)) { free(wurl); return resp; }
  free(wurl);
  wchar_t target[4096];
  _snwprintf(target, 4095, L"%ls%ls", upath, extra);

  HINTERNET ses = WinHttpOpen(L"OpenAgents-Desktop/1.0 (Windows)", WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY,
                              WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, 0);
  if (!ses) ses = WinHttpOpen(L"OpenAgents-Desktop/1.0 (Windows)", WINHTTP_ACCESS_TYPE_DEFAULT_PROXY,
                              WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, 0);
  if (!ses) return resp;
  WinHttpSetTimeouts(ses, 25000, 25000, 25000, 25000);
  HINTERNET con = WinHttpConnect(ses, host, uc.nPort, 0);
  wchar_t *wmethod = utf8_to_wide(method);
  HINTERNET req = con ? WinHttpOpenRequest(con, wmethod, target, NULL, WINHTTP_NO_REFERER, WINHTTP_DEFAULT_ACCEPT_TYPES,
                                           uc.nScheme == INTERNET_SCHEME_HTTPS ? WINHTTP_FLAG_SECURE : 0)
                      : NULL;
  free(wmethod);
  if (req) {
    Buf hdr = {0};
    buf_str(&hdr, "Accept: application/json\r\n");
    if (json_body) buf_str(&hdr, "Content-Type: application/json\r\n");
    if (bearer && bearer[0]) { buf_str(&hdr, "Authorization: Bearer "); buf_str(&hdr, bearer); buf_str(&hdr, "\r\n"); }
    wchar_t *whdr = utf8_to_wide(hdr.data);
    SecureZeroMemory(hdr.data, hdr.len);
    free(hdr.data);
    DWORD blen = json_body ? (DWORD)strlen(json_body) : 0;
    BOOL ok = WinHttpSendRequest(req, whdr, (DWORD)-1L, (LPVOID)json_body, blen, blen, 0) && WinHttpReceiveResponse(req, NULL);
    if (whdr) { SecureZeroMemory(whdr, wcslen(whdr) * sizeof(wchar_t)); free(whdr); }
    if (ok) {
      DWORD status = 0, sz = sizeof(status);
      WinHttpQueryHeaders(req, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER, WINHTTP_HEADER_NAME_BY_INDEX, &status, &sz,
                          WINHTTP_NO_HEADER_INDEX);
      Buf body = {0};
      buf_put(&body, "", 0);
      for (;;) {
        DWORD avail = 0;
        if (!WinHttpQueryDataAvailable(req, &avail) || avail == 0) break;
        char chunk[8192];
        DWORD want = avail > sizeof(chunk) ? (DWORD)sizeof(chunk) : avail, got = 0;
        if (!WinHttpReadData(req, chunk, want, &got) || got == 0) break;
        buf_put(&body, chunk, got);
        if (body.len > (8u << 20)) break;
      }
      resp.status = (int)status;
      resp.body = body.data;
      resp.len = body.len;
    } else {
      oa_log("HTTP %s %s failed: %lu", method, path, GetLastError());
    }
    WinHttpCloseHandle(req);
  }
  if (con) WinHttpCloseHandle(con);
  WinHttpCloseHandle(ses);
  return resp;
}

static BOOL http_ok(const HttpResp *r) { return r->status >= 200 && r->status < 300 && r->body; }

static void resp_error_message(const HttpResp *r, const char *fallback, char *out, size_t cap) {
  if (r->status == 0) { snprintf(out, cap, "%s", OA_NETWORK_ERROR); return; }
  if (r->body) {
    if (json_copy_str(r->body, r->len, "error", out, cap, "") && out[0]) return;
    if (json_copy_str(r->body, r->len, "message", out, cap, "") && out[0]) return;
  }
  snprintf(out, cap, "%s", fallback);
}

static BOOL decode_session_from_json(const char *json, size_t len, const char *origin, const char *fallback_email, BareAuthSession *out) {
  if (!json) return FALSE;
  memset(out, 0, sizeof(*out));
  json_copy_str(json, len, "access_token", out->access_token, sizeof(out->access_token), "");
  json_copy_str(json, len, "account", out->account_id, sizeof(out->account_id), "");
  if (!out->access_token[0] || !out->account_id[0]) { SecureZeroMemory(out, sizeof(*out)); return FALSE; }
  snprintf(out->origin, sizeof(out->origin), "%s", origin);
  json_copy_str(json, len, "refresh_token", out->refresh_token, sizeof(out->refresh_token), "");
  long long expires_in = 3600;
  (void)json_get_int(json, len, "expires_in", &expires_in);
  out->expires_at_ms = now_ms() + expires_in * 1000;
  snprintf(out->email, sizeof(out->email), "%s", fallback_email ? fallback_email : "");
  snprintf(out->label, sizeof(out->label), "%s", out->email);
  char *user = json_get_obj(json, len, "user");
  if (user) {
    size_t ul = strlen(user);
    char em[320];
    json_copy_str(user, ul, "email", em, sizeof(em), out->email);
    snprintf(out->email, sizeof(out->email), "%s", em);
    json_copy_str(user, ul, "label", out->label, sizeof(out->label), out->email);
    json_copy_str(user, ul, "id", out->workos_user_id, sizeof(out->workos_user_id), "");
    free(user);
  }
  if (!out->label[0]) snprintf(out->label, sizeof(out->label), "%s", out->email);
  return TRUE;
}

static BOOL refresh_session_sync(BareAuthSession *s) {
  if (!s || !s->refresh_token[0]) return FALSE;
  Buf body = {0};
  buf_str(&body, "{\"refresh_token\":");
  buf_json_str(&body, s->refresh_token);
  buf_str(&body, "}");
  HttpResp r = http_request(s->origin, "POST", "/api/auth/refresh", body.data, NULL);
  SecureZeroMemory(body.data, body.len);
  free(body.data);
  BOOL ok = FALSE;
  if (http_ok(&r)) {
    char next[4096];
    if (json_copy_str(r.body, r.len, "access_token", next, sizeof(next), "") && next[0]) {
      snprintf(s->access_token, sizeof(s->access_token), "%s", next);
      if (json_copy_str(r.body, r.len, "refresh_token", next, sizeof(next), "") && next[0])
        snprintf(s->refresh_token, sizeof(s->refresh_token), "%s", next);
      char acct[256];
      if (json_copy_str(r.body, r.len, "account", acct, sizeof(acct), "") && acct[0])
        snprintf(s->account_id, sizeof(s->account_id), "%s", acct);
      long long expires_in = 3600;
      (void)json_get_int(r.body, r.len, "expires_in", &expires_in);
      s->expires_at_ms = now_ms() + expires_in * 1000;
      ok = TRUE;
    }
    SecureZeroMemory(next, sizeof(next));
  }
  http_resp_free(&r);
  return ok;
}

// ---------------------------------------------------------------- WorkOS auth: verify the saved session

typedef struct {
  BareAuthSession candidate;
  BOOL has_candidate;
  BOOL verified;
  BareAuthSession result;
} AuthVerifyJob;

static void on_auth_verify_done(void *p) {
  AuthVerifyJob *job = (AuthVerifyJob *)p;
  g.auth_check_in_flight = FALSE;
  if (job->verified) {
    g.auth = job->result;
    g.auth_verified = TRUE;
    memset(&g.sync_grant, 0, sizeof(g.sync_grant));
    save_auth_session(&g.auth);
    oa_log("auth verified for account %s", g.auth.account_id);
    push_auth_state_to_web();
    (void)worker_ensure_started();
  } else {
    clear_auth_session();
    worker_stop_process();
    push_auth_state_to_web();
  }
  focus_web_input();
  SecureZeroMemory(job, sizeof(*job));
  free(job);
}

static DWORD WINAPI auth_verify_thread(LPVOID p) {
  AuthVerifyJob *job = (AuthVerifyJob *)p;
  if (job->has_candidate && job->candidate.access_token[0]) {
    BareAuthSession cur = job->candidate;
    if (cur.expires_at_ms <= now_ms() + 90000) (void)refresh_session_sync(&cur);
    for (int attempt = 0; attempt < 2 && !job->verified; attempt++) {
      HttpResp r = http_request(cur.origin, "GET", "/api/auth/account", NULL, cur.access_token);
      if (http_ok(&r) && json_get_bool(r.body, r.len, "logged_in", FALSE)) {
        char acct[256];
        if (json_copy_str(r.body, r.len, "account", acct, sizeof(acct), "") && acct[0]) {
          snprintf(cur.account_id, sizeof(cur.account_id), "%s", acct);
          char em[320], lb[320], wid[256];
          json_copy_str(r.body, r.len, "email", em, sizeof(em), cur.email);
          json_copy_str(r.body, r.len, "label", lb, sizeof(lb), cur.label[0] ? cur.label : em);
          json_copy_str(r.body, r.len, "workos_user_id", wid, sizeof(wid), cur.workos_user_id);
          snprintf(cur.email, sizeof(cur.email), "%s", em);
          snprintf(cur.label, sizeof(cur.label), "%s", lb[0] ? lb : em);
          snprintf(cur.workos_user_id, sizeof(cur.workos_user_id), "%s", wid);
          job->result = cur;
          job->verified = TRUE;
        }
      }
      http_resp_free(&r);
      if (!job->verified && !(attempt == 0 && refresh_session_sync(&cur))) break;
    }
    SecureZeroMemory(&cur, sizeof(cur));
  }
  post_to_ui(on_auth_verify_done, job);
  return 0;
}

static void verify_auth_state_async(void) {
  if (g.auth_check_in_flight) return;
  AuthVerifyJob *job = (AuthVerifyJob *)calloc(1, sizeof(AuthVerifyJob));
  if (!job) return;
  g.auth_check_in_flight = TRUE;
  if (g.auth.access_token[0]) {
    job->candidate = g.auth;
    job->has_candidate = TRUE;
  } else {
    job->has_candidate = load_auth_session(&job->candidate);
  }
  run_background(auth_verify_thread, job);
}

// ---------------------------------------------------------------- WorkOS auth: Magic Auth email code

typedef struct {
  char rpc_id[128];
  char origin[256];
  char email[320];
  BOOL ok;
  char pending[1024];
  char message[512];
} MagicStartJob;

static void on_magic_start_done(void *p) {
  MagicStartJob *job = (MagicStartJob *)p;
  if (job->ok) {
    snprintf(g.pending_magic_token, sizeof(g.pending_magic_token), "%s", job->pending);
    snprintf(g.pending_magic_email, sizeof(g.pending_magic_email), "%s", job->email);
    push_rpc_reply_to_web(job->rpc_id, "{\"ok\":true}");
  } else {
    push_rpc_fail(job->rpc_id, job->message);
  }
  free(job);
}

static DWORD WINAPI magic_start_thread(LPVOID p) {
  MagicStartJob *job = (MagicStartJob *)p;
  Buf body = {0};
  buf_str(&body, "{\"email\":");
  buf_json_str(&body, job->email);
  buf_str(&body, "}");
  HttpResp r = http_request(job->origin, "POST", "/api/auth/workos/magic/start", body.data, NULL);
  free(body.data);
  if (http_ok(&r) && json_get_bool(r.body, r.len, "ok", FALSE)) {
    job->ok = TRUE;
    json_copy_str(r.body, r.len, "pending", job->pending, sizeof(job->pending), "");
  } else {
    resp_error_message(&r, "Could not send log-in code. Try again.", job->message, sizeof(job->message));
  }
  http_resp_free(&r);
  post_to_ui(on_magic_start_done, job);
  return 0;
}

// ---------------------------------------------------------------- WorkOS auth: finish (magic code or OAuth exchange)

typedef struct {
  char rpc_id[128];
  char origin[256];
  char email[320];
  char code[64];
  char pending[1024];
  char oauth_code[512];
  char oauth_verifier[128];
  char oauth_redirect_uri[384];
  BOOL is_oauth_exchange;
  BOOL ok;
  BareAuthSession session;
  char message[512];
} AuthCompleteJob;

static void on_auth_complete_done(void *p) {
  AuthCompleteJob *job = (AuthCompleteJob *)p;
  if (job->ok) {
    g.auth = job->session;
    g.auth_verified = TRUE;
    memset(&g.sync_grant, 0, sizeof(g.sync_grant));
    g.pending_magic_token[0] = '\0';
    g.pending_magic_email[0] = '\0';
    save_auth_session(&g.auth);
    oa_log("signed in as account %s", g.auth.account_id);
    Buf b = {0};
    buf_str(&b, "{\"ok\":true,\"accountId\":"); buf_json_str(&b, g.auth.account_id);
    buf_str(&b, ",\"email\":"); buf_json_str(&b, g.auth.email);
    buf_str(&b, ",\"label\":"); buf_json_str(&b, g.auth.label);
    buf_str(&b, "}");
    push_auth_state_to_web();
    worker_stop_process();
    (void)worker_ensure_started();
    if (IsIconic(g.hwnd)) ShowWindow(g.hwnd, SW_RESTORE);
    SetForegroundWindow(g.hwnd);
    focus_web_input();
    push_rpc_reply_to_web(job->rpc_id, b.data);
    free(b.data);
  } else {
    push_rpc_fail(job->rpc_id, job->message);
  }
  SecureZeroMemory(job, sizeof(*job));
  free(job);
}

static DWORD WINAPI auth_complete_thread(LPVOID p) {
  AuthCompleteJob *job = (AuthCompleteJob *)p;
  Buf body = {0};
  const char *endpoint;
  if (job->is_oauth_exchange) {
    endpoint = "/api/auth/workos/exchange";
    buf_str(&body, "{\"client\":\"app\",\"code\":"); buf_json_str(&body, job->oauth_code);
    buf_str(&body, ",\"code_verifier\":"); buf_json_str(&body, job->oauth_verifier);
    if (job->oauth_redirect_uri[0]) { buf_str(&body, ",\"redirect_uri\":"); buf_json_str(&body, job->oauth_redirect_uri); }
  } else {
    endpoint = "/api/auth/workos/magic/verify";
    buf_str(&body, "{\"email\":"); buf_json_str(&body, job->email);
    buf_str(&body, ",\"code\":"); buf_json_str(&body, job->code);
    if (job->pending[0]) { buf_str(&body, ",\"pending\":"); buf_json_str(&body, job->pending); }
  }
  buf_str(&body, "}");
  HttpResp r = http_request(job->origin, "POST", endpoint, body.data, NULL);
  SecureZeroMemory(body.data, body.len);
  free(body.data);
  if (http_ok(&r) && decode_session_from_json(r.body, r.len, job->origin, job->email, &job->session)) {
    job->ok = TRUE;
  } else {
    resp_error_message(&r, "Sign-in did not finish. Try again.", job->message, sizeof(job->message));
  }
  http_resp_free(&r);
  post_to_ui(on_auth_complete_done, job);
  return 0;
}

// ---------------------------------------------------------------- WorkOS auth: OAuth PKCE loopback listener (RFC 8252)

static void oauth_cleanup_listener(void) {
  if (g.hwnd) KillTimer(g.hwnd, WM_OA_OAUTH_TIMER);
  if (g.oauth_sock != INVALID_SOCKET && g.oauth_sock != 0) {
    closesocket(g.oauth_sock);
  }
  g.oauth_sock = INVALID_SOCKET;
}

static void oauth_forget(void) {
  g.oauth_rpc_id[0] = '\0';
  SecureZeroMemory(g.oauth_verifier, sizeof(g.oauth_verifier));
  g.oauth_state[0] = '\0';
  g.oauth_redirect_uri[0] = '\0';
}

static void on_oauth_timeout(void) {
  char rpc_id[128];
  snprintf(rpc_id, sizeof(rpc_id), "%s", g.oauth_rpc_id);
  oauth_cleanup_listener();
  oauth_forget();
  if (rpc_id[0]) push_rpc_reply_to_web(rpc_id, "{\"ok\":false,\"cancelled\":true}");
}

static void send_http_response(SOCKET s, const char *status, const char *body) {
  char head[256];
  size_t blen = strlen(body);
  int hn = snprintf(head, sizeof(head),
                    "HTTP/1.1 %s\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: %u\r\n"
                    "Cache-Control: no-store\r\nConnection: close\r\n\r\n",
                    status, (unsigned)blen);
  send(s, head, hn, 0);
  send(s, body, (int)blen, 0);
}

static void on_oauth_socket_ready(void) {
  if (g.oauth_sock == INVALID_SOCKET) return;
  SOCKET c = accept(g.oauth_sock, NULL, NULL);
  if (c == INVALID_SOCKET) return;
  // Accepted sockets inherit the listener's async-select; make this one plain and blocking.
  WSAAsyncSelect(c, g.hwnd, 0, 0);
  u_long blocking = 0;
  ioctlsocket(c, FIONBIO, &blocking);
  DWORD tmo = 2000;
  setsockopt(c, SOL_SOCKET, SO_RCVTIMEO, (const char *)&tmo, sizeof(tmo));
  setsockopt(c, SOL_SOCKET, SO_SNDTIMEO, (const char *)&tmo, sizeof(tmo));

  char req[8192];
  int n = recv(c, req, sizeof(req) - 1, 0);
  if (n <= 0) { closesocket(c); return; }
  req[n] = '\0';
  char *eol = strstr(req, "\r\n");
  if (!eol) eol = strchr(req, '\n');
  if (eol) *eol = '\0';
  char *sp1 = strchr(req, ' ');
  char *sp2 = sp1 ? strchr(sp1 + 1, ' ') : NULL;
  if (!sp1 || !sp2) { send_http_response(c, "400 Bad Request", "Bad request"); closesocket(c); return; }
  *sp2 = '\0';
  const char *target = sp1 + 1;
  // Unrelated browser probes (/favicon.ico) never end the real callback.
  if (!(strcmp(target, "/auth/callback") == 0 || strncmp(target, "/auth/callback?", 15) == 0)) {
    send_http_response(c, "404 Not Found", "Not found");
    closesocket(c);
    return;
  }
  const char *q = strchr(target, '?');
  char *err = q ? extract_query_param(q + 1, "error") : NULL;
  char *err_desc = q ? extract_query_param(q + 1, "error_description") : NULL;
  char *got_state = q ? extract_query_param(q + 1, "state") : NULL;
  char *code = q ? extract_query_param(q + 1, "code") : NULL;
  BOOL state_ok = got_state && constant_time_equal(got_state, g.oauth_state);
  BOOL valid = (!err || !err[0]) && state_ok && code && code[0];

  static const char *html_ok =
      "<!doctype html><html><head><meta charset=\"utf-8\"><title>OpenAgents</title>"
      "<style>body{margin:0;height:100vh;display:flex;align-items:center;justify-content:center;"
      "background:#000;color:#ededed;font:14px/1.5 -apple-system,system-ui,sans-serif;text-align:center}"
      ".sub{color:#818181;margin-top:6px;font-size:13px}</style></head>"
      "<body><div><div>Signed in to OpenAgents</div>"
      "<div class=\"sub\">You can close this tab and return to OpenAgents.</div></div>"
      "<script>try{window.close();}catch(e){}</script></body></html>";
  static const char *html_err =
      "<!doctype html><html><head><meta charset=\"utf-8\"><title>OpenAgents</title>"
      "<style>body{margin:0;height:100vh;display:flex;align-items:center;justify-content:center;"
      "background:#000;color:#ededed;font:14px/1.5 -apple-system,system-ui,sans-serif;text-align:center}"
      ".sub{color:#818181;margin-top:6px;font-size:13px}</style></head>"
      "<body><div><div>Sign-in did not complete</div>"
      "<div class=\"sub\">You can close this tab and try again in OpenAgents.</div></div></body></html>";
  send_http_response(c, "200 OK", valid ? html_ok : html_err);
  closesocket(c);

  char rpc_id[128];
  snprintf(rpc_id, sizeof(rpc_id), "%s", g.oauth_rpc_id);
  if (err && err[0]) {
    push_rpc_fail(rpc_id, (err_desc && err_desc[0]) ? err_desc : "Sign-in was cancelled or denied.");
  } else if (!state_ok) {
    push_rpc_fail(rpc_id, "Sign-in state did not match. Try again.");
  } else if (!code || !code[0]) {
    push_rpc_fail(rpc_id, "Sign-in did not return an authorization code.");
  } else {
    AuthCompleteJob *job = (AuthCompleteJob *)calloc(1, sizeof(AuthCompleteJob));
    if (job) {
      snprintf(job->rpc_id, sizeof(job->rpc_id), "%s", rpc_id);
      snprintf(job->origin, sizeof(job->origin), "%s", g.api_origin);
      snprintf(job->email, sizeof(job->email), "%s", g.oauth_email_hint);
      snprintf(job->oauth_code, sizeof(job->oauth_code), "%s", code);
      snprintf(job->oauth_verifier, sizeof(job->oauth_verifier), "%s", g.oauth_verifier);
      snprintf(job->oauth_redirect_uri, sizeof(job->oauth_redirect_uri), "%s", g.oauth_redirect_uri);
      job->is_oauth_exchange = TRUE;
      run_background(auth_complete_thread, job);
    }
  }
  oauth_cleanup_listener();
  oauth_forget();
  free(err);
  free(err_desc);
  free(got_state);
  free(code);
}

typedef struct {
  char rpc_id[128];
  char origin[256];
  char provider[64];
  char email_hint[320];
  BOOL ok;
  char client_id[256];
  char message[512];
} OAuthStartJob;

static void on_oauth_config_done(void *p) {
  OAuthStartJob *job = (OAuthStartJob *)p;
  if (!job->ok) { push_rpc_fail(job->rpc_id, job->message); free(job); return; }

  uint8_t v_raw[32], s_raw[32], digest[32];
  if (!fill_random_bytes(v_raw, sizeof(v_raw)) || !fill_random_bytes(s_raw, sizeof(s_raw))) {
    push_rpc_fail(job->rpc_id, "Could not generate sign-in randomness.");
    free(job);
    return;
  }
  char *verifier = base64url_encode(v_raw, sizeof(v_raw));
  char *nonce = base64url_encode(s_raw, sizeof(s_raw));
  SecureZeroMemory(v_raw, sizeof(v_raw));
  char *challenge = (verifier && sha256(verifier, strlen(verifier), digest)) ? base64url_encode(digest, sizeof(digest)) : NULL;

  oauth_cleanup_listener();
  if (!g.wsa_started) {
    WSADATA wsa;
    g.wsa_started = WSAStartup(MAKEWORD(2, 2), &wsa) == 0;
  }
  SOCKET s = g.wsa_started ? socket(AF_INET, SOCK_STREAM, IPPROTO_TCP) : INVALID_SOCKET;
  struct sockaddr_in addr;
  memset(&addr, 0, sizeof(addr));
  addr.sin_family = AF_INET;
  addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  addr.sin_port = 0;
  struct sockaddr_in bound;
  int blen = sizeof(bound);
  memset(&bound, 0, sizeof(bound));
  if (!verifier || !nonce || !challenge || s == INVALID_SOCKET || bind(s, (struct sockaddr *)&addr, sizeof(addr)) != 0 ||
      listen(s, 8) != 0 || getsockname(s, (struct sockaddr *)&bound, &blen) != 0 ||
      WSAAsyncSelect(s, g.hwnd, WM_OA_OAUTH_SOCK, FD_ACCEPT) != 0) {
    if (s != INVALID_SOCKET) closesocket(s);
    push_rpc_fail(job->rpc_id, "Could not start local OAuth callback server.");
    free(verifier); free(nonce); free(challenge); free(job);
    return;
  }
  unsigned port = ntohs(bound.sin_port);
  g.oauth_sock = s;
  snprintf(g.oauth_state, sizeof(g.oauth_state), "oa_loopback:%u:%s", port, nonce);
  snprintf(g.oauth_redirect_uri, sizeof(g.oauth_redirect_uri), "%s/api/auth/workos/callback", job->origin);
  snprintf(g.oauth_rpc_id, sizeof(g.oauth_rpc_id), "%s", job->rpc_id);
  snprintf(g.oauth_verifier, sizeof(g.oauth_verifier), "%s", verifier);
  snprintf(g.oauth_email_hint, sizeof(g.oauth_email_hint), "%s", job->email_hint);
  SetTimer(g.hwnd, WM_OA_OAUTH_TIMER, 300000, NULL);

  Buf url = {0};
  buf_str(&url, OA_WORKOS_ORIGIN "/user_management/authorize?client_id=");
  buf_url_escape(&url, job->client_id);
  buf_str(&url, "&redirect_uri="); buf_url_escape(&url, g.oauth_redirect_uri);
  buf_str(&url, "&response_type=code&code_challenge="); buf_str(&url, challenge);
  buf_str(&url, "&code_challenge_method=S256&state="); buf_url_escape(&url, g.oauth_state);
  buf_str(&url, "&provider="); buf_url_escape(&url, job->provider);
  if (job->email_hint[0]) { buf_str(&url, "&login_hint="); buf_url_escape(&url, job->email_hint); }
  wchar_t *wurl = utf8_to_wide(url.data);
  HINSTANCE r = wurl ? ShellExecuteW(NULL, L"open", wurl, NULL, NULL, SW_SHOWNORMAL) : NULL;
  if ((INT_PTR)r <= 32) oa_log("could not open the browser for sign-in (%ld)", (long)(INT_PTR)r);
  oa_log("OAuth sign-in started (%s) on 127.0.0.1:%u", job->provider, port);
  free(wurl);
  free(url.data);
  if (verifier) SecureZeroMemory(verifier, strlen(verifier));
  free(verifier);
  free(nonce);
  free(challenge);
  free(job);
}

static DWORD WINAPI oauth_config_thread(LPVOID p) {
  OAuthStartJob *job = (OAuthStartJob *)p;
  HttpResp r = http_request(job->origin, "GET", "/api/auth/workos/config", NULL, NULL);
  if (http_ok(&r) && json_get_bool(r.body, r.len, "enabled", FALSE)) {
    if (json_copy_str(r.body, r.len, "client_id", job->client_id, sizeof(job->client_id), "") && job->client_id[0]) job->ok = TRUE;
    else snprintf(job->message, sizeof(job->message), "WorkOS client_id is missing.");
  } else {
    resp_error_message(&r, "WorkOS sign-in is not available right now.", job->message, sizeof(job->message));
  }
  http_resp_free(&r);
  post_to_ui(on_oauth_config_done, job);
  return 0;
}

// ---------------------------------------------------------------- Convex sync token RPC + logout

typedef struct {
  char rpc_id[128];
  BareAuthSession session;
  BOOL session_updated;
  BOOL ok;
  BareSyncGrant grant;
} SyncTokenJob;

static void push_sync_grant(const char *rpc_id, const BareSyncGrant *gr) {
  char exp[32];
  snprintf(exp, sizeof(exp), "%lld", gr->expires_at_ms);
  Buf b = {0};
  buf_str(&b, "{\"ok\":true,\"token\":"); buf_json_str(&b, gr->token);
  buf_str(&b, ",\"expiresAtMs\":"); buf_str(&b, exp);
  buf_str(&b, ",\"accountId\":"); buf_json_str(&b, gr->account_id);
  buf_str(&b, ",\"convexUrl\":"); buf_json_str(&b, gr->convex_url);
  buf_str(&b, "}");
  push_rpc_reply_to_web(rpc_id, b.data);
  SecureZeroMemory(b.data, b.len);
  free(b.data);
}

static void on_sync_token_done(void *p) {
  SyncTokenJob *job = (SyncTokenJob *)p;
  if (job->session_updated && g.auth_verified) {
    g.auth = job->session;
    save_auth_session(&g.auth);
  }
  if (job->ok && g.auth_verified) {
    g.sync_grant = job->grant;
    push_sync_grant(job->rpc_id, &job->grant);
  } else {
    push_rpc_fail(job->rpc_id, "Could not mint Convex sync token.");
  }
  SecureZeroMemory(job, sizeof(*job));
  free(job);
}

static DWORD WINAPI sync_token_thread(LPVOID p) {
  SyncTokenJob *job = (SyncTokenJob *)p;
  if (job->session.expires_at_ms <= now_ms() + 90000 && refresh_session_sync(&job->session)) job->session_updated = TRUE;
  for (int attempt = 0; attempt < 2; attempt++) {
    HttpResp r = http_request(job->session.origin, "POST", "/api/auth/sync-token", "{}", job->session.access_token);
    if (http_ok(&r)) {
      long long exp = 0;
      json_copy_str(r.body, r.len, "token", job->grant.token, sizeof(job->grant.token), "");
      json_copy_str(r.body, r.len, "accountId", job->grant.account_id, sizeof(job->grant.account_id), "");
      if (job->grant.token[0] && job->grant.account_id[0] && json_get_int(r.body, r.len, "expiresAtMs", &exp) && exp > 0) {
        job->grant.expires_at_ms = exp;
        json_copy_str(r.body, r.len, "convexUrl", job->grant.convex_url, sizeof(job->grant.convex_url), OA_DEFAULT_CONVEX_URL);
        if (!job->grant.convex_url[0]) snprintf(job->grant.convex_url, sizeof(job->grant.convex_url), "%s", OA_DEFAULT_CONVEX_URL);
        job->ok = TRUE;
        http_resp_free(&r);
        break;
      }
    }
    int st = r.status;
    http_resp_free(&r);
    if (!(attempt == 0 && (st == 401 || st == 403) && refresh_session_sync(&job->session))) break;
    job->session_updated = TRUE;
  }
  post_to_ui(on_sync_token_done, job);
  return 0;
}

typedef struct {
  char origin[256];
  char access_token[4096];
} LogoutJob;

static DWORD WINAPI logout_thread(LPVOID p) {
  LogoutJob *job = (LogoutJob *)p;
  if (job->access_token[0]) {
    HttpResp r = http_request(job->origin, "POST", "/api/auth/logout", "{}", job->access_token);
    http_resp_free(&r);
  }
  SecureZeroMemory(job, sizeof(*job));
  free(job);
  return 0;
}

static void perform_logout(void) {
  LogoutJob *job = (LogoutJob *)calloc(1, sizeof(LogoutJob));
  if (job) {
    snprintf(job->origin, sizeof(job->origin), "%s", g.api_origin);
    snprintf(job->access_token, sizeof(job->access_token), "%s", g.auth.access_token);
  }
  clear_auth_session();
  oauth_cleanup_listener();
  oauth_forget();
  worker_stop_process();
  push_auth_state_to_web();
  focus_web_input();
  if (job) run_background(logout_thread, job);
}

// ---------------------------------------------------------------- oa-worker child process

static void worker_write_raw(const char *line) {
  if (!g.stdin_w || !line) return;
  size_t len = strlen(line), off = 0;
  while (off < len) {
    DWORD wrote = 0;
    if (!WriteFile(g.stdin_w, line + off, (DWORD)(len - off), &wrote, NULL) || wrote == 0) break;
    off += wrote;
  }
}

typedef struct { HANDLE h; LONG gen; } PipeArg;

static DWORD WINAPI stdout_thread(LPVOID p) {
  PipeArg a = *(PipeArg *)p;
  free(p);
  Buf line = {0};
  char buf[8192];
  DWORD got = 0;
  while (ReadFile(a.h, buf, sizeof(buf), &got, NULL) && got > 0) {
    for (DWORD i = 0; i < got; i++) {
      if (buf[i] == '\n') {
        size_t n = line.len;
        if (n > 0 && line.data[n - 1] == '\r') line.data[--n] = '\0';
        if (n > 0) {
          char *copy = (char *)malloc(n + 1);
          if (copy) {
            memcpy(copy, line.data, n + 1);
            if (!PostMessageW(g.hwnd, WM_OA_WORKER_LINE, (WPARAM)a.gen, (LPARAM)copy)) free(copy);
          }
        }
        line.len = 0;
        if (line.data) line.data[0] = '\0';
      } else {
        buf_put(&line, buf + i, 1);
      }
    }
  }
  free(line.data);
  CloseHandle(a.h);
  return 0;
}

static DWORD WINAPI stderr_thread(LPVOID p) {
  PipeArg a = *(PipeArg *)p;
  free(p);
  char buf[4096];
  DWORD got = 0;
  while (ReadFile(a.h, buf, sizeof(buf), &got, NULL) && got > 0) {
    EnterCriticalSection(&g.tail_lock);
    if (a.gen == g.worker_gen) {
      if (got >= OA_STDERR_TAIL_MAX) {
        memcpy(g.stderr_tail, buf + got - OA_STDERR_TAIL_MAX, OA_STDERR_TAIL_MAX);
        g.stderr_len = OA_STDERR_TAIL_MAX;
      } else {
        if (g.stderr_len + got > OA_STDERR_TAIL_MAX) {
          size_t drop = g.stderr_len + got - OA_STDERR_TAIL_MAX;
          memmove(g.stderr_tail, g.stderr_tail + drop, g.stderr_len - drop);
          g.stderr_len -= drop;
        }
        memcpy(g.stderr_tail + g.stderr_len, buf, got);
        g.stderr_len += got;
      }
      g.stderr_tail[g.stderr_len] = '\0';
    }
    LeaveCriticalSection(&g.tail_lock);
    if (g.log) { fwrite(buf, 1, got, g.log); fflush(g.log); }
  }
  CloseHandle(a.h);
  return 0;
}

typedef struct { HANDLE proc; LONG gen; } WaitArg;

static DWORD WINAPI wait_thread(LPVOID p) {
  WaitArg a = *(WaitArg *)p;
  free(p);
  WaitForSingleObject(a.proc, INFINITE);
  DWORD code = 0;
  GetExitCodeProcess(a.proc, &code);
  CloseHandle(a.proc);
  PostMessageW(g.hwnd, WM_OA_WORKER_EXIT, (WPARAM)a.gen, (LPARAM)code);
  return 0;
}

static int env_name_is(const wchar_t *entry, const wchar_t *name) {
  size_t n = wcslen(name);
  return _wcsnicmp(entry, name, n) == 0 && entry[n] == L'=';
}

// This process's environment, less the names set below and OA_DESKTOP_AUTH_FILE, plus the bare
// worker's configuration; PATH gains Git for Windows' cmd and usr\bin (sh and the POSIX tools the
// Bash tool runs).
static wchar_t *worker_env_block(void) {
  static const wchar_t *const sets[][2] = {
      {L"SSH_CONNECTION", L"1"},
      {L"OA_AGENT_MODEL", L"google/gemini-4-neon"},
      {L"OA_AGENT_BARE_MODE", L"1"},
      {L"OA_AGENT_ALLOWED_TOOLS", L"Read,Edit,Write,Bash,Glob,Grep"},
      {L"OA_AGENT_SUBAGENTS", L"0"},
      {L"OA_AGENT_PERMISSION_MODE", L"bypass"},
      {L"OA_AGENT_BYPASS_PERMISSIONS", L"1"},
      {L"OA_AGENT_CONFINE_CWD", L"1"},
      {L"OA_AGENT_SANDBOX_MODE", L"enforced"},
      {L"OA_AGENT_GIT_GUARD", L"0"},
      {L"OA_AGENT_HOOKS_MODE", L"off"},
      {L"OA_AGENT_AUTO_MEMORY", L"0"},
      {L"OA_MCP_ALLOWLIST_EMPTY", L"1"},
      {L"OA_MCP_SERVERS_JSON", L"[]"},
      {NULL, NULL}};

  wchar_t *path = (wchar_t *)calloc(32768 + 4096, sizeof(wchar_t));
  if (!path) return NULL;
  DWORD pn = GetEnvironmentVariableW(L"PATH", path, 32768);
  if (pn >= 32768) path[0] = 0;
  static const wchar_t *const roots[] = {L"ProgramFiles", L"ProgramW6432", L"LOCALAPPDATA"};
  static const wchar_t *const subs[] = {L"\\Git\\cmd", L"\\Git\\usr\\bin", L"\\Programs\\Git\\cmd", L"\\Programs\\Git\\usr\\bin"};
  for (int r = 0; r < 3; r++) {
    wchar_t base[1024];
    DWORD k = GetEnvironmentVariableW(roots[r], base, 1024);
    if (!k || k >= 900) continue;
    for (int s = 0; s < 4; s++) {
      wchar_t dir[1100];
      _snwprintf(dir, 1099, L"%ls%ls", base, subs[s]);
      DWORD at = GetFileAttributesW(dir);
      if (at == INVALID_FILE_ATTRIBUTES || !(at & FILE_ATTRIBUTE_DIRECTORY)) continue;
      wchar_t probe[1200];
      _snwprintf(probe, 1199, L";%ls;", dir);
      wchar_t *hay = (wchar_t *)calloc(wcslen(path) + 3, sizeof(wchar_t));
      if (!hay) continue;
      _snwprintf(hay, wcslen(path) + 3, L";%ls;", path);
      int present = 0;
      for (wchar_t *q = hay; *q && !present; q++) if (_wcsnicmp(q, probe, wcslen(probe)) == 0) present = 1;
      free(hay);
      if (!present && wcslen(path) + wcslen(dir) + 2 < 32768 + 4000) {
        if (path[0]) wcscat(path, L";");
        wcscat(path, dir);
      }
    }
  }

  Buf w = {0};  // UTF-16 block accumulated as bytes
  wchar_t *cur = GetEnvironmentStringsW();
  for (wchar_t *e = cur; e && *e; e += wcslen(e) + 1) {
    if (e[0] == L'=') { buf_put(&w, (const char *)e, (wcslen(e) + 1) * sizeof(wchar_t)); continue; }
    int skip = env_name_is(e, L"PATH") || env_name_is(e, L"OA_DESKTOP_AUTH_FILE") || env_name_is(e, L"OA_AGENT_REQUIRE_AUTH") ||
               env_name_is(e, L"OA_ACCOUNT_ACCESS_TOKEN") || env_name_is(e, L"OA_CLOUD_ORIGIN");
    for (int i = 0; sets[i][0] && !skip; i++) skip = env_name_is(e, sets[i][0]);
    if (!skip) buf_put(&w, (const char *)e, (wcslen(e) + 1) * sizeof(wchar_t));
  }
  if (cur) FreeEnvironmentStringsW(cur);
  for (int i = 0; sets[i][0]; i++) {
    wchar_t kv[256];
    _snwprintf(kv, 255, L"%ls=%ls", sets[i][0], sets[i][1]);
    buf_put(&w, (const char *)kv, (wcslen(kv) + 1) * sizeof(wchar_t));
  }
  // The account gate: the worker refuses inference without a server-verified WorkOS session.
  {
    Buf kv = {0};
    buf_str(&kv, "OA_AGENT_REQUIRE_AUTH=1");
    buf_put(&kv, "", 1);
    buf_str(&kv, "OA_ACCOUNT_ACCESS_TOKEN=");
    buf_str(&kv, g.auth.access_token);
    buf_put(&kv, "", 1);
    buf_str(&kv, "OA_CLOUD_ORIGIN=");
    buf_str(&kv, g.api_origin);
    for (const char *e = kv.data; e && e < kv.data + kv.len + 1;) {
      wchar_t *we = utf8_to_wide(e);
      if (we) {
        buf_put(&w, (const char *)we, (wcslen(we) + 1) * sizeof(wchar_t));
        SecureZeroMemory(we, wcslen(we) * sizeof(wchar_t));
        free(we);
      }
      e += strlen(e) + 1;
    }
    SecureZeroMemory(kv.data, kv.len);
    free(kv.data);
  }
  buf_put(&w, (const char *)L"PATH=", 5 * sizeof(wchar_t));
  buf_put(&w, (const char *)path, (wcslen(path) + 1) * sizeof(wchar_t));
  buf_put(&w, "\0\0", 2);  // block terminator
  free(path);
  return (wchar_t *)w.data;
}

static void worker_stop_process(void);

static BOOL worker_ensure_started(void) {
  // Strict auth gate: never spawn oa-worker before the account session is verified.
  if (!g.auth_verified || !g.auth.access_token[0]) return FALSE;
  if (g.proc) return TRUE;
  if (GetFileAttributesW(g.worker_path) == INVALID_FILE_ATTRIBUTES) {
    oa_log("oa-worker missing at %ls", g.worker_path);
    return FALSE;
  }

  SECURITY_ATTRIBUTES sa = {sizeof(sa), NULL, TRUE};
  HANDLE in_r = NULL, in_w = NULL, out_r = NULL, out_w = NULL, err_r = NULL, err_w = NULL;
  if (!CreatePipe(&in_r, &in_w, &sa, 0) || !CreatePipe(&out_r, &out_w, &sa, 0) || !CreatePipe(&err_r, &err_w, &sa, 0)) {
    oa_log("CreatePipe failed: %lu", GetLastError());
    return FALSE;
  }
  SetHandleInformation(in_w, HANDLE_FLAG_INHERIT, 0);
  SetHandleInformation(out_r, HANDLE_FLAG_INHERIT, 0);
  SetHandleInformation(err_r, HANDLE_FLAG_INHERIT, 0);

  STARTUPINFOW si;
  memset(&si, 0, sizeof(si));
  si.cb = sizeof(si);
  si.dwFlags = STARTF_USESTDHANDLES;
  si.hStdInput = in_r;
  si.hStdOutput = out_w;
  si.hStdError = err_w;

  wchar_t cmdline[OA_PATH_MAX + 8];
  _snwprintf(cmdline, OA_PATH_MAX + 7, L"\"%ls\"", g.worker_path);
  wchar_t *wcwd = utf8_to_wide(g.cwd);
  wchar_t *env = worker_env_block();
  PROCESS_INFORMATION pi;
  memset(&pi, 0, sizeof(pi));
  BOOL ok = CreateProcessW(g.worker_path, cmdline, NULL, NULL, TRUE,
                           CREATE_NO_WINDOW | CREATE_UNICODE_ENVIRONMENT | CREATE_SUSPENDED,
                           env, wcwd, &si, &pi);
  DWORD spawn_err = ok ? 0 : GetLastError();
  free(env);
  free(wcwd);
  CloseHandle(in_r);
  CloseHandle(out_w);
  CloseHandle(err_w);
  if (!ok) {
    oa_log("CreateProcess oa-worker failed: %lu", spawn_err);
    CloseHandle(in_w);
    CloseHandle(out_r);
    CloseHandle(err_r);
    return FALSE;
  }
  if (g.job) AssignProcessToJobObject(g.job, pi.hProcess);
  ResumeThread(pi.hThread);
  CloseHandle(pi.hThread);

  LONG gen = InterlockedIncrement(&g.worker_gen);
  EnterCriticalSection(&g.tail_lock);
  g.stderr_len = 0;
  g.stderr_tail[0] = '\0';
  LeaveCriticalSection(&g.tail_lock);
  g.proc = pi.hProcess;
  g.worker_pid = pi.dwProcessId;
  g.stdin_w = in_w;
  g.worker_ready = FALSE;

  PipeArg *oa = (PipeArg *)malloc(sizeof(PipeArg));
  PipeArg *ea = (PipeArg *)malloc(sizeof(PipeArg));
  WaitArg *wa = (WaitArg *)malloc(sizeof(WaitArg));
  HANDLE dup = NULL;
  DuplicateHandle(GetCurrentProcess(), pi.hProcess, GetCurrentProcess(), &dup, SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION, FALSE, 0);
  oa->h = out_r; oa->gen = gen;
  ea->h = err_r; ea->gen = gen;
  wa->proc = dup; wa->gen = gen;
  HANDLE t1 = CreateThread(NULL, 0, stdout_thread, oa, 0, NULL);
  HANDLE t2 = CreateThread(NULL, 0, stderr_thread, ea, 0, NULL);
  HANDLE t3 = dup ? CreateThread(NULL, 0, wait_thread, wa, 0, NULL) : NULL;
  if (t1) CloseHandle(t1);
  if (t2) CloseHandle(t2);
  if (t3) CloseHandle(t3); else free(wa);
  oa_log("oa-worker started pid=%lu gen=%ld cwd=%s", g.worker_pid, gen, g.cwd);
  return TRUE;
}

static void worker_stop_process(void) {
  if (g.proc) worker_write_raw("{\"stop\":true}\n");
  if (g.stdin_w) { CloseHandle(g.stdin_w); g.stdin_w = NULL; }
  if (g.proc) {
    // A short grace period for a clean stop, then end the worker and its helpers.
    if (WaitForSingleObject(g.proc, 300) != WAIT_OBJECT_0) TerminateProcess(g.proc, 143);
    CloseHandle(g.proc);
    g.proc = NULL;
    g.worker_pid = 0;
  }
  g.worker_ready = FALSE;
  g.turn_active = FALSE;
  list_clear(&g.pending);
}

static void worker_handle_line(const char *line) {
  if (!g.auth_verified) return;
  size_t len = strlen(line);
  char *kind = json_get_str(line, len, "kind");
  if (!kind) return;
  if (strcmp(kind, "ready") == 0) {
    g.worker_ready = TRUE;
    for (int i = 0; i < g.pending.count; i++) worker_write_raw(g.pending.items[i]);
    list_clear(&g.pending);
  } else if (strcmp(kind, "permit") == 0) {
    long long ticket = 0;
    if (json_get_int(line, len, "ticket", &ticket)) {
      char ans[160];
      snprintf(ans, sizeof(ans), "{\"answer\":true,\"ticket\":%lld,\"option\":\"allow_session\"}\n", ticket);
      worker_write_raw(ans);
    }
  } else if (!strcmp(kind, "thought") || !strcmp(kind, "ask") || !strcmp(kind, "command") ||
             !strcmp(kind, "view") || !strcmp(kind, "reply") || !strcmp(kind, "phase")) {
    push_raw_json_event_to_web(line);
  } else if (strcmp(kind, "ended") == 0) {
    g.turn_active = FALSE;
    push_raw_json_event_to_web(line);
    updater_on_turn_ended();
  }
  free(kind);
}

static void worker_on_exit(LONG gen, DWORD code) {
  if (gen != g.worker_gen) return;
  BOOL was_active = g.turn_active;
  char detail[OA_STDERR_TAIL_MAX + 1];
  EnterCriticalSection(&g.tail_lock);
  memcpy(detail, g.stderr_tail, g.stderr_len + 1);
  LeaveCriticalSection(&g.tail_lock);
  oa_log("oa-worker exited code=%lu gen=%ld", code, gen);
  if (g.stdin_w) { CloseHandle(g.stdin_w); g.stdin_w = NULL; }
  if (g.proc) { CloseHandle(g.proc); g.proc = NULL; }
  g.worker_pid = 0;
  g.worker_ready = FALSE;
  g.turn_active = FALSE;
  list_clear(&g.pending);
  if (was_active && !g.shutting_down && g.auth_verified) {
    char *d = detail;
    while (*d == ' ' || *d == '\n' || *d == '\r' || *d == '\t') d++;
    size_t n = strlen(d);
    while (n > 0 && (d[n - 1] == ' ' || d[n - 1] == '\n' || d[n - 1] == '\r' || d[n - 1] == '\t')) d[--n] = '\0';
    char msg[96];
    snprintf(msg, sizeof(msg), "oa-worker exited (status %lu)", code);
    push_ended_error(n ? d : msg);
  }
  updater_on_turn_ended();
}

static void worker_send_prompt(const char *prompt, const char *attachments_json) {
  if (!g.auth_verified || !g.auth.access_token[0]) {
    push_raw_json_event_to_web("{\"kind\":\"ended\",\"ending\":\"auth_required\",\"text\":\"Sign in to OpenAgents to send messages.\"}");
    return;
  }
  if (!worker_ensure_started()) {
    char *wp = wide_to_utf8(g.worker_path);
    char msg[OA_PATH_MAX + 64];
    snprintf(msg, sizeof(msg), "Failed to launch oa-worker at %s", wp ? wp : "");
    free(wp);
    push_ended_error(msg);
    return;
  }
  Buf b = {0};
  buf_str(&b, "{\"task\":");
  buf_json_str(&b, prompt);
  buf_str(&b, ",\"session\":");
  buf_json_str(&b, g.session_id);
  buf_str(&b, ",\"cwd\":");
  buf_json_str(&b, g.cwd);
  buf_str(&b, ",\"model\":\"" OA_MODEL "\"");
  if (attachments_json && attachments_json[0] == '[' && attachments_json[1] != ']') {
    buf_str(&b, ",\"attachments\":");
    buf_str(&b, attachments_json);
  }
  buf_str(&b, "}\n");
  g.turn_active = TRUE;
  if (g.worker_ready) {
    worker_write_raw(b.data);
    free(b.data);
  } else {
    list_push(&g.pending, b.data);
  }
}

static BOOL worker_set_cwd(const char *next) {
  if (g.turn_active) return FALSE;
  if (_stricmp(next, g.cwd) == 0) return TRUE;
  InterlockedIncrement(&g.worker_gen);  // the old worker's exit is not news
  worker_stop_process();
  snprintf(g.cwd, sizeof(g.cwd), "%s", next);
  generate_session_id();
  (void)worker_ensure_started();
  return TRUE;
}

// Switches the worker to a Convex conversation (its id is the worker session), or to a fresh
// session for a new chat when raw_id is empty. Ignored mid-turn, as on Linux and macOS.
static void worker_set_conversation(const char *raw_id) {
  if (g.turn_active) return;
  char next[sizeof(g.session_id)];
  next[0] = '\0';
  if (raw_id) {
    while (*raw_id == ' ' || *raw_id == '\t' || *raw_id == '\r' || *raw_id == '\n') raw_id++;
    snprintf(next, sizeof(next), "%s", raw_id);
    size_t n = strlen(next);
    while (n > 0 && (next[n - 1] == ' ' || next[n - 1] == '\t' || next[n - 1] == '\r' || next[n - 1] == '\n')) next[--n] = '\0';
  }
  if (next[0] && strcmp(next, g.session_id) == 0) return;
  InterlockedIncrement(&g.worker_gen);  // the old worker's exit is not news
  worker_stop_process();
  if (next[0]) snprintf(g.session_id, sizeof(g.session_id), "%s", next);
  else generate_session_id();
  oa_log("conversation -> %s", g.session_id);
  (void)worker_ensure_started();
}

// ---------------------------------------------------------------- Working directory selection

static void apply_working_directory(const char *raw) {
  char *canon = canonical_existing_dir(raw);
  if (!canon || !worker_set_cwd(canon)) {
    free(canon);
    push_cwd_state_to_web();
    return;
  }
  StrList updated = {0};
  list_push(&updated, str_dup(canon));
  for (int i = 0; i < g.recent.count && updated.count < OA_MAX_RECENT_CWDS; i++)
    if (_stricmp(g.recent.items[i], canon) != 0) list_push(&updated, str_dup(g.recent.items[i]));
  list_clear(&g.recent);
  g.recent = updated;
  free(canon);
  save_desktop_state();
  push_cwd_state_to_web();
  focus_web_input();
}

static void on_folder_chosen(void *user, int request, const char *path) {
  (void)user;
  (void)request;
  if (path) apply_working_directory(path);
}

static void pick_working_directory(void) {
  if (!g.portal) g.portal = portal_open();
  if (!g.portal) return;
  // The system dialog is modal: portal_pick returns once it closes, portal_poll hands the folder over.
  if (portal_pick(g.portal, 1, 1, "Choose a working directory for OpenAgents", g.cwd)) {
    portal_poll(g.portal, on_folder_chosen, NULL);
  }
  focus_web_input();
}

// ---------------------------------------------------------------- Unified Auto-Updater (#14189)

static void lowercase_ascii_inplace(char *s) {
  if (!s) return;
  for (; *s; s++) {
    if (*s >= 'A' && *s <= 'Z') *s = (char)(*s - 'A' + 'a');
  }
}

static BOOL is_sha256_hex_str(const char *s) {
  if (!s || strlen(s) != 64) return FALSE;
  for (size_t i = 0; i < 64; i++) {
    char c = s[i];
    if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))) return FALSE;
  }
  return TRUE;
}

static void load_build_info(void) {
  char env_upd[256];
  DWORD un = GetEnvironmentVariableA("OA_UPDATE_ORIGIN", env_upd, sizeof(env_upd));
  if (un > 0 && un < sizeof(env_upd) &&
      (strncmp(env_upd, "https://", 8) == 0 ||
       strncmp(env_upd, "http://127.0.0.1:", 17) == 0 ||
       strncmp(env_upd, "http://localhost:", 17) == 0)) {
    snprintf(g.update_origin, sizeof(g.update_origin), "%s", env_upd);
    size_t ulen = strlen(g.update_origin);
    while (ulen > 0 && g.update_origin[ulen - 1] == '/') g.update_origin[--ulen] = '\0';
  } else {
    snprintf(g.update_origin, sizeof(g.update_origin), "%s", g.api_origin);
  }

  snprintf(g.build_channel, sizeof(g.build_channel), "%s", "dev");
  snprintf(g.build_version, sizeof(g.build_version), "%s", "1.0.0");
  g.build_number = 1;
  g.build_commit[0] = '\0';
  g.build_short_commit[0] = '\0';
#if defined(_M_ARM64) || defined(__aarch64__)
  snprintf(g.build_arch, sizeof(g.build_arch), "%s", "arm64");
#else
  snprintf(g.build_arch, sizeof(g.build_arch), "%s", "x64");
#endif

  wchar_t info_path[OA_PATH_MAX + 64];
  _snwprintf(info_path, OA_PATH_MAX + 63, L"%ls\\resources\\build-info.json", g.exe_dir);
  HANDLE f = CreateFileW(info_path, GENERIC_READ, FILE_SHARE_READ, NULL, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL);
  if (f != INVALID_HANDLE_VALUE) {
    DWORD sz = GetFileSize(f, NULL);
    if (sz > 0 && sz < 65536) {
      char *raw = (char *)calloc((size_t)sz + 1, 1);
      DWORD got = 0;
      if (raw && ReadFile(f, raw, sz, &got, NULL) && got > 0) {
        char ch[32];
        if (json_copy_str(raw, got, "channel", ch, sizeof(ch), "dev")) {
          lowercase_ascii_inplace(ch);
          snprintf(g.build_channel, sizeof(g.build_channel), "%s",
                   strcmp(ch, "production") == 0 ? "production" : "dev");
        }
        char ver[64];
        if (json_copy_str(raw, got, "version", ver, sizeof(ver), "") && ver[0]) {
          snprintf(g.build_version, sizeof(g.build_version), "%s", ver);
        }
        long long bnum = 1;
        if (json_get_int(raw, got, "build", &bnum) && bnum > 0) g.build_number = bnum;
        if (json_copy_str(raw, got, "commit", g.build_commit, sizeof(g.build_commit), "")) {
          lowercase_ascii_inplace(g.build_commit);
        }
        char short_c[32];
        if (json_copy_str(raw, got, "shortCommit", short_c, sizeof(short_c), "") && short_c[0]) {
          lowercase_ascii_inplace(short_c);
          snprintf(g.build_short_commit, sizeof(g.build_short_commit), "%.10s", short_c);
        } else if (g.build_commit[0]) {
          snprintf(g.build_short_commit, sizeof(g.build_short_commit), "%.10s", g.build_commit);
        }
        char arch[16];
        if (json_copy_str(raw, got, "arch", arch, sizeof(arch), "") && arch[0]) {
          snprintf(g.build_arch, sizeof(g.build_arch), "%s", arch);
        }
      }
      free(raw);
    }
    CloseHandle(f);
  }

  snprintf(g.update_status, sizeof(g.update_status), "%s", "idle");
  snprintf(g.update_latest_version, sizeof(g.update_latest_version), "%s", g.build_version);
  g.update_latest_build = g.build_number;
  snprintf(g.update_latest_commit, sizeof(g.update_latest_commit), "%s", g.build_short_commit);
  snprintf(g.update_apply_mode, sizeof(g.update_apply_mode), "%s", "none");
  g.update_poll_sec = (strcmp(g.build_channel, "production") == 0) ? 300u : 60u;
  oa_log("build-info channel=%s version=%s build=%lld commit=%s arch=%s",
         g.build_channel, g.build_version, g.build_number, g.build_short_commit, g.build_arch);
}

static void push_update_state_to_web(void) {
  Buf b = {0};
  char num[64];
  buf_str(&b, "{\"kind\":\"update\",\"status\":");
  buf_json_str(&b, g.update_status[0] ? g.update_status : "idle");
  buf_str(&b, ",\"channel\":");
  buf_json_str(&b, g.build_channel);
  buf_str(&b, ",\"currentVersion\":");
  buf_json_str(&b, g.build_version);
  snprintf(num, sizeof(num), "%lld", g.build_number);
  buf_str(&b, ",\"currentBuild\":");
  buf_str(&b, num);
  buf_str(&b, ",\"currentCommit\":");
  buf_json_str(&b, g.build_short_commit);
  buf_str(&b, ",\"latestVersion\":");
  buf_json_str(&b, g.update_latest_version);
  snprintf(num, sizeof(num), "%lld", g.update_latest_build);
  buf_str(&b, ",\"latestBuild\":");
  buf_str(&b, num);
  buf_str(&b, ",\"latestCommit\":");
  buf_json_str(&b, g.update_latest_commit);
  buf_str(&b, ",\"summary\":");
  buf_json_str(&b, g.update_summary);
  buf_str(&b, ",\"canAutoApply\":");
  buf_str(&b, g.update_can_auto_apply ? "true" : "false");
  buf_str(&b, ",\"autoApplyMode\":");
  buf_json_str(&b, g.update_apply_mode[0] ? g.update_apply_mode : "none");
  buf_str(&b, ",\"detail\":");
  buf_json_str(&b, g.update_detail);
  buf_str(&b, "}");
  push_raw_json_event_to_web(b.data);
  free(b.data);
}

static void updater_compute_apply_capability(void) {
  if (strncmp(g.update_artifact_url, "https://", 8) == 0 &&
      is_sha256_hex_str(g.update_artifact_sha256) &&
      strcmp(g.update_artifact_format, "zip") == 0) {
    g.update_can_auto_apply = TRUE;
    snprintf(g.update_apply_mode, sizeof(g.update_apply_mode), "%s", "download");
    return;
  }
  g.update_can_auto_apply = FALSE;
  snprintf(g.update_apply_mode, sizeof(g.update_apply_mode), "%s", "none");
}

static void updater_reschedule_timer(UINT seconds) {
  if (seconds < 15u) seconds = 15u;
  if (seconds > 3600u) seconds = 3600u;
  g.update_poll_sec = seconds;
  if (g.hwnd) {
    KillTimer(g.hwnd, WM_OA_UPDATE_POLL_TIMER);
    SetTimer(g.hwnd, WM_OA_UPDATE_POLL_TIMER, g.update_poll_sec * 1000u, NULL);
  }
}

typedef struct {
  char origin[256];
  char channel[16];
  char version[64];
  long long build;
  char commit[64];
  char arch[16];
  BOOL ok;
  int64_t decision;
  char latest_version[64];
  long long latest_build;
  char latest_commit[16];
  char summary[256];
  char artifact_url[512];
  char artifact_sha256[80];
  char artifact_format[24];
  UINT poll_sec;
} UpdateCheckJob;

static void on_update_check_done(void *p) {
  UpdateCheckJob *job = (UpdateCheckJob *)p;
  g.update_check_in_flight = FALSE;
  if (!job->ok) {
    if (strcmp(g.update_status, "checking") == 0) {
      snprintf(g.update_status, sizeof(g.update_status), "%s", "idle");
      push_update_state_to_web();
    }
    free(job);
    return;
  }

  if (job->poll_sec >= 15u && job->poll_sec <= 3600u && job->poll_sec != g.update_poll_sec) {
    updater_reschedule_timer(job->poll_sec);
  }
  snprintf(g.update_latest_version, sizeof(g.update_latest_version), "%s", job->latest_version);
  g.update_latest_build = job->latest_build;
  snprintf(g.update_latest_commit, sizeof(g.update_latest_commit), "%s", job->latest_commit);
  snprintf(g.update_summary, sizeof(g.update_summary), "%s", job->summary);
  snprintf(g.update_artifact_url, sizeof(g.update_artifact_url), "%s", job->artifact_url);
  snprintf(g.update_artifact_sha256, sizeof(g.update_artifact_sha256), "%s", job->artifact_sha256);
  snprintf(g.update_artifact_format, sizeof(g.update_artifact_format), "%s", job->artifact_format);

  if (job->decision == 1) {
    updater_compute_apply_capability();
    if (!g.update_apply_in_flight) {
      snprintf(g.update_status, sizeof(g.update_status), "%s",
               g.update_deferred_until_turn_end ? "ready" : "available");
      if (!g.update_deferred_until_turn_end) g.update_detail[0] = '\0';
    }
    oa_log("update available: %s -> %s (%s) mode=%s",
           g.build_short_commit, g.update_latest_commit, g.update_latest_version, g.update_apply_mode);
    push_update_state_to_web();
    char auto_env[16];
    DWORD an = GetEnvironmentVariableA("OA_AUTO_APPLY_UPDATE", auto_env, sizeof(auto_env));
    if (an > 0 && strcmp(auto_env, "1") == 0 &&
        g.update_can_auto_apply && !g.update_apply_in_flight && !g.update_deferred_until_turn_end) {
      updater_apply();
    }
  } else if (job->decision == 0) {
    g.update_can_auto_apply = FALSE;
    snprintf(g.update_apply_mode, sizeof(g.update_apply_mode), "%s", "none");
    g.update_deferred_until_turn_end = FALSE;
    snprintf(g.update_status, sizeof(g.update_status), "%s", "up_to_date");
    g.update_detail[0] = '\0';
    push_update_state_to_web();
  } else {
    g.update_can_auto_apply = FALSE;
    snprintf(g.update_apply_mode, sizeof(g.update_apply_mode), "%s", "none");
    snprintf(g.update_status, sizeof(g.update_status), "%s", "error");
    snprintf(g.update_detail, sizeof(g.update_detail), "%s", "Manifest validation failed");
    push_update_state_to_web();
  }
  free(job);
}

static DWORD WINAPI update_check_thread(LPVOID p) {
  UpdateCheckJob *job = (UpdateCheckJob *)p;
  char path[256];
  snprintf(path, sizeof(path),
           "/api/updates/manifest?app=desktop-bare&channel=%s&platform=windows&arch=%s",
           job->channel, job->arch);

  HttpResp r = http_request(job->origin, "GET", path, NULL, NULL);
  if (http_ok(&r)) {
    char schema[64];
    json_copy_str(r.body, r.len, "schema", schema, sizeof(schema), "");
    coax_string schema_s = {schema, (int64_t)strlen(schema)};
    char *latest = json_get_obj(r.body, r.len, "latest");
    if (oa_bare_is_update_manifest_schema(schema_s) == 1 && latest) {
      size_t llen = strlen(latest);
      char r_ver[64];
      char r_commit[64];
      char r_short[32];
      char r_summary[256];
      long long r_build = 0;
      long long poll_val = (strcmp(job->channel, "production") == 0) ? 300 : 60;
      json_copy_str(latest, llen, "version", r_ver, sizeof(r_ver), job->version);
      (void)json_get_int(latest, llen, "build", &r_build);
      json_copy_str(latest, llen, "commit", r_commit, sizeof(r_commit), "");
      lowercase_ascii_inplace(r_commit);
      json_copy_str(latest, llen, "shortCommit", r_short, sizeof(r_short), "");
      lowercase_ascii_inplace(r_short);
      if (!r_short[0]) snprintf(r_short, sizeof(r_short), "%.10s", r_commit);
      json_copy_str(latest, llen, "summary", r_summary, sizeof(r_summary), "");
      (void)json_get_int(r.body, r.len, "pollIntervalSec", &poll_val);

      char *art = json_get_obj(r.body, r.len, "artifact");
      if (art) {
        size_t alen = strlen(art);
        json_copy_str(art, alen, "url", job->artifact_url, sizeof(job->artifact_url), "");
        json_copy_str(art, alen, "sha256", job->artifact_sha256, sizeof(job->artifact_sha256), "");
        lowercase_ascii_inplace(job->artifact_sha256);
        json_copy_str(art, alen, "format", job->artifact_format, sizeof(job->artifact_format), "none");
        free(art);
      } else {
        snprintf(job->artifact_format, sizeof(job->artifact_format), "%s", "none");
      }

      coax_string ch_s = {job->channel, (int64_t)strlen(job->channel)};
      coax_string cv_s = {job->version, (int64_t)strlen(job->version)};
      coax_string cc_s = {job->commit, (int64_t)strlen(job->commit)};
      coax_string rv_s = {r_ver, (int64_t)strlen(r_ver)};
      coax_string rc_s = {r_commit, (int64_t)strlen(r_commit)};
      job->decision = oa_bare_check_update(ch_s, cv_s, (int64_t)job->build, cc_s, rv_s, (int64_t)r_build, rc_s);
      job->ok = TRUE;
      snprintf(job->latest_version, sizeof(job->latest_version), "%s", r_ver);
      job->latest_build = r_build;
      snprintf(job->latest_commit, sizeof(job->latest_commit), "%.10s", r_short);
      snprintf(job->summary, sizeof(job->summary), "%s", r_summary);
      job->poll_sec = (poll_val >= 15 && poll_val <= 3600) ? (UINT)poll_val : 60u;
    }
    free(latest);
  }
  http_resp_free(&r);
  post_to_ui(on_update_check_done, job);
  return 0;
}

static void updater_check_async(BOOL force) {
  if (g.update_check_in_flight || g.update_apply_in_flight) return;
  long long now = now_ms();
  if (!force && g.update_last_check_ms > 0 && (now - g.update_last_check_ms) < 15000) return;

  UpdateCheckJob *job = (UpdateCheckJob *)calloc(1, sizeof(UpdateCheckJob));
  if (!job) return;
  g.update_check_in_flight = TRUE;
  g.update_last_check_ms = now;
  if (strcmp(g.update_status, "idle") == 0) {
    snprintf(g.update_status, sizeof(g.update_status), "%s", "checking");
    push_update_state_to_web();
  }
  snprintf(job->origin, sizeof(job->origin), "%s", g.update_origin);
  snprintf(job->channel, sizeof(job->channel), "%s", g.build_channel);
  snprintf(job->version, sizeof(job->version), "%s", g.build_version);
  job->build = g.build_number;
  snprintf(job->commit, sizeof(job->commit), "%s", g.build_commit);
  snprintf(job->arch, sizeof(job->arch), "%s", g.build_arch);
  run_background(update_check_thread, job);
}

static void updater_check_if_stale(void) {
  if (g.update_apply_in_flight) return;
  long long now = now_ms();
  if (g.update_last_check_ms > 0 && (now - g.update_last_check_ms) < 30000) return;
  updater_check_async(FALSE);
}

static void updater_start(void) {
  if (!g.hwnd) return;
  UINT delay_ms = 2000u;
  char env_delay[32];
  DWORD dn = GetEnvironmentVariableA("OA_UPDATE_INITIAL_DELAY_MS", env_delay, sizeof(env_delay));
  if (dn > 0 && dn < sizeof(env_delay)) {
    int parsed = atoi(env_delay);
    if (parsed >= 0 && parsed <= 60000) delay_ms = (UINT)parsed;
  }
  SetTimer(g.hwnd, WM_OA_UPDATE_INITIAL_TIMER, delay_ms, NULL);
  updater_reschedule_timer(g.update_poll_sec);
}

typedef struct {
  char url[512];
  char sha256[80];
  wchar_t target_dir[OA_PATH_MAX];
  BOOL ok;
  wchar_t zip_path[OA_PATH_MAX];
  wchar_t script_path[OA_PATH_MAX];
  char error_msg[256];
} UpdateApplyJob;

static BOOL download_and_verify_https_file(const char *url, const char *expected_sha256, const wchar_t *dest_path,
                                           char *err_out, size_t err_cap) {
  if (strncmp(url, "https://", 8) != 0) {
    snprintf(err_out, err_cap, "Refusing non-HTTPS update URL");
    return FALSE;
  }
  wchar_t *wurl = utf8_to_wide(url);
  if (!wurl) {
    snprintf(err_out, err_cap, "Out of memory");
    return FALSE;
  }
  URL_COMPONENTS uc;
  memset(&uc, 0, sizeof(uc));
  uc.dwStructSize = sizeof(uc);
  wchar_t host[256], upath[2048], extra[2048];
  uc.lpszHostName = host;
  uc.dwHostNameLength = 256;
  uc.lpszUrlPath = upath;
  uc.dwUrlPathLength = 2048;
  uc.lpszExtraInfo = extra;
  uc.dwExtraInfoLength = 2048;
  BOOL cracked = WinHttpCrackUrl(wurl, 0, 0, &uc);
  free(wurl);
  if (!cracked || uc.nScheme != INTERNET_SCHEME_HTTPS) {
    snprintf(err_out, err_cap, "Invalid HTTPS update URL");
    return FALSE;
  }
  wchar_t target[4096];
  _snwprintf(target, 4095, L"%ls%ls", upath, extra);

  HINTERNET ses = WinHttpOpen(L"OpenAgents-Updater/1.0 (Windows)", WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY,
                              WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, 0);
  if (!ses) ses = WinHttpOpen(L"OpenAgents-Updater/1.0 (Windows)", WINHTTP_ACCESS_TYPE_DEFAULT_PROXY,
                              WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, 0);
  if (!ses) {
    snprintf(err_out, err_cap, "Could not initialize HTTP client");
    return FALSE;
  }
  WinHttpSetTimeouts(ses, 25000, 25000, 30000, 120000);
  HINTERNET con = WinHttpConnect(ses, host, uc.nPort, 0);
  HINTERNET req = con ? WinHttpOpenRequest(con, L"GET", target, NULL, WINHTTP_NO_REFERER,
                                           WINHTTP_DEFAULT_ACCEPT_TYPES, WINHTTP_FLAG_SECURE)
                      : NULL;
  if (!req) {
    if (con) WinHttpCloseHandle(con);
    WinHttpCloseHandle(ses);
    snprintf(err_out, err_cap, "Could not connect to update host");
    return FALSE;
  }

  BOOL ok = FALSE;
  if (WinHttpSendRequest(req, WINHTTP_NO_ADDITIONAL_HEADERS, 0, WINHTTP_NO_REQUEST_DATA, 0, 0, 0) &&
      WinHttpReceiveResponse(req, NULL)) {
    DWORD status = 0, sz = sizeof(status);
    WinHttpQueryHeaders(req, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER, WINHTTP_HEADER_NAME_BY_INDEX,
                        &status, &sz, WINHTTP_NO_HEADER_INDEX);
    if (status >= 200 && status < 300) {
      BCRYPT_ALG_HANDLE alg = NULL;
      BCRYPT_HASH_HANDLE hash = NULL;
      PUCHAR hash_obj = NULL;
      DWORD obj_len = 0, got_prop = 0;
      if (BCRYPT_SUCCESS(BCryptOpenAlgorithmProvider(&alg, BCRYPT_SHA256_ALGORITHM, NULL, 0)) &&
          BCRYPT_SUCCESS(BCryptGetProperty(alg, BCRYPT_OBJECT_LENGTH, (PUCHAR)&obj_len, sizeof(obj_len), &got_prop, 0)) &&
          obj_len > 0) {
        hash_obj = (PUCHAR)malloc(obj_len);
        if (hash_obj && BCRYPT_SUCCESS(BCryptCreateHash(alg, &hash, hash_obj, obj_len, NULL, 0, 0))) {
          HANDLE f = CreateFileW(dest_path, GENERIC_WRITE, 0, NULL, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
          if (f != INVALID_HANDLE_VALUE) {
            BOOL stream_ok = TRUE;
            unsigned char buf[16384];
            for (;;) {
              DWORD avail = 0;
              if (!WinHttpQueryDataAvailable(req, &avail)) { stream_ok = FALSE; break; }
              if (avail == 0) break;
              while (avail > 0) {
                DWORD want = avail > sizeof(buf) ? (DWORD)sizeof(buf) : avail;
                DWORD got = 0;
                if (!WinHttpReadData(req, buf, want, &got) || got == 0) { stream_ok = FALSE; break; }
                DWORD wrote = 0;
                if (!WriteFile(f, buf, got, &wrote, NULL) || wrote != got) { stream_ok = FALSE; break; }
                if (!BCRYPT_SUCCESS(BCryptHashData(hash, buf, got, 0))) { stream_ok = FALSE; break; }
                avail -= got;
              }
              if (!stream_ok) break;
            }
            CloseHandle(f);
            if (stream_ok) {
              uint8_t digest[32];
              if (BCRYPT_SUCCESS(BCryptFinishHash(hash, digest, sizeof(digest), 0))) {
                char hex[65];
                static const char H[] = "0123456789abcdef";
                for (int i = 0; i < 32; i++) {
                  hex[i * 2] = H[digest[i] >> 4];
                  hex[i * 2 + 1] = H[digest[i] & 15];
                }
                hex[64] = '\0';
                if (constant_time_equal(hex, expected_sha256)) {
                  ok = TRUE;
                } else {
                  snprintf(err_out, err_cap, "Update checksum verification failed");
                }
              } else {
                snprintf(err_out, err_cap, "Failed to finalize update checksum");
              }
            } else {
              snprintf(err_out, err_cap, "Download interrupted");
            }
            if (!ok) DeleteFileW(dest_path);
          } else {
            snprintf(err_out, err_cap, "Could not stage update archive");
          }
        } else {
          snprintf(err_out, err_cap, "Could not initialize SHA-256 verifier");
        }
      } else {
        snprintf(err_out, err_cap, "Could not open SHA-256 provider");
      }
      if (hash) BCryptDestroyHash(hash);
      free(hash_obj);
      if (alg) BCryptCloseAlgorithmProvider(alg, 0);
    } else {
      snprintf(err_out, err_cap, "Download failed (HTTP %lu)", status);
    }
  } else {
    snprintf(err_out, err_cap, "Could not download update archive");
  }

  WinHttpCloseHandle(req);
  WinHttpCloseHandle(con);
  WinHttpCloseHandle(ses);
  return ok;
}

static void on_update_apply_done(void *p);

static DWORD WINAPI update_apply_thread(LPVOID p) {
  UpdateApplyJob *job = (UpdateApplyJob *)p;
  wchar_t lad[OA_PATH_MAX];
  DWORD n = GetEnvironmentVariableW(L"LOCALAPPDATA", lad, OA_PATH_MAX);
  if (n == 0 || n >= OA_PATH_MAX - 128) {
    snprintf(job->error_msg, sizeof(job->error_msg), "LOCALAPPDATA is not set");
    post_to_ui(on_update_apply_done, job);
    return 0;
  }
  wchar_t upd_dir[OA_PATH_MAX];
  _snwprintf(upd_dir, OA_PATH_MAX - 1, L"%ls\\OpenAgents\\updates", lad);
  SHCreateDirectoryExW(NULL, upd_dir, NULL);
  _snwprintf(job->zip_path, OA_PATH_MAX - 1, L"%ls\\OpenAgents-update.zip", upd_dir);
  _snwprintf(job->script_path, OA_PATH_MAX - 1, L"%ls\\apply-update.ps1", upd_dir);

  if (!download_and_verify_https_file(job->url, job->sha256, job->zip_path,
                                      job->error_msg, sizeof(job->error_msg))) {
    post_to_ui(on_update_apply_done, job);
    return 0;
  }

  static const char PS_SCRIPT[] =
      "param(\r\n"
      "  [Parameter(Mandatory=$true)][string]$ZipPath,\r\n"
      "  [Parameter(Mandatory=$true)][string]$TargetDir,\r\n"
      "  [Parameter(Mandatory=$true)][int]$ParentPid\r\n"
      ")\r\n"
      "$ErrorActionPreference = 'Stop'\r\n"
      "$logDir = Join-Path $env:LOCALAPPDATA 'OpenAgents\\logs'\r\n"
      "New-Item -ItemType Directory -Force -Path $logDir | Out-Null\r\n"
      "$logFile = Join-Path $logDir 'updater.log'\r\n"
      "function Log([string]$m) { Add-Content -LiteralPath $logFile -Value \"$(Get-Date -Format o) $m\" }\r\n"
      "try {\r\n"
      "  Log \"Updater starting pid=$ParentPid target=$TargetDir\"\r\n"
      "  Unblock-File -LiteralPath $ZipPath -ErrorAction SilentlyContinue\r\n"
      "  $stage = Join-Path (Split-Path -Parent $ZipPath) ('stage-' + [Guid]::NewGuid().ToString('N'))\r\n"
      "  New-Item -ItemType Directory -Force -Path $stage | Out-Null\r\n"
      "  Expand-Archive -LiteralPath $ZipPath -DestinationPath $stage -Force\r\n"
      "  $src = $stage\r\n"
      "  if (-not (Test-Path -LiteralPath (Join-Path $src 'OpenAgents.exe'))) {\r\n"
      "    $found = Get-ChildItem -LiteralPath $stage -Filter 'OpenAgents.exe' -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1\r\n"
      "    if ($found) { $src = $found.Directory.FullName }\r\n"
      "  }\r\n"
      "  if (-not (Test-Path -LiteralPath (Join-Path $src 'OpenAgents.exe'))) {\r\n"
      "    throw 'Update archive missing OpenAgents.exe'\r\n"
      "  }\r\n"
      "  for ($i = 0; $i -lt 150; $i++) {\r\n"
      "    $p = Get-Process -Id $ParentPid -ErrorAction SilentlyContinue\r\n"
      "    if (-not $p) { break }\r\n"
      "    Start-Sleep -Milliseconds 100\r\n"
      "  }\r\n"
      "  Start-Sleep -Milliseconds 400\r\n"
      "  $backup = $TargetDir + '.old'\r\n"
      "  if (Test-Path -LiteralPath $backup) { Remove-Item -LiteralPath $backup -Recurse -Force -ErrorAction SilentlyContinue }\r\n"
      "  $movedOld = $false\r\n"
      "  if (Test-Path -LiteralPath $TargetDir) {\r\n"
      "    Move-Item -LiteralPath $TargetDir -Destination $backup -Force\r\n"
      "    $movedOld = $true\r\n"
      "  }\r\n"
      "  try {\r\n"
      "    Move-Item -LiteralPath $src -Destination $TargetDir -Force\r\n"
      "  } catch {\r\n"
      "    if ($movedOld -and (Test-Path -LiteralPath $backup)) {\r\n"
      "      Move-Item -LiteralPath $backup -Destination $TargetDir -Force -ErrorAction SilentlyContinue\r\n"
      "    }\r\n"
      "    throw\r\n"
      "  }\r\n"
      "  if (Test-Path -LiteralPath $backup) { Remove-Item -LiteralPath $backup -Recurse -Force -ErrorAction SilentlyContinue }\r\n"
      "  if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue }\r\n"
      "  Remove-Item -LiteralPath $ZipPath -Force -ErrorAction SilentlyContinue\r\n"
      "  Get-ChildItem -LiteralPath $TargetDir -Recurse -ErrorAction SilentlyContinue | Unblock-File -ErrorAction SilentlyContinue\r\n"
      "  $exe = Join-Path $TargetDir 'OpenAgents.exe'\r\n"
      "  Log \"Launching $exe\"\r\n"
      "  Start-Process -FilePath $exe -WorkingDirectory $TargetDir\r\n"
      "} catch {\r\n"
      "  Log \"Updater error: $_\"\r\n"
      "  exit 1\r\n"
      "}\r\n";

  if (!write_file_atomic(job->script_path, PS_SCRIPT, sizeof(PS_SCRIPT) - 1)) {
    snprintf(job->error_msg, sizeof(job->error_msg), "Could not write update helper script");
    post_to_ui(on_update_apply_done, job);
    return 0;
  }

  job->ok = TRUE;
  post_to_ui(on_update_apply_done, job);
  return 0;
}

static void on_update_apply_done(void *p) {
  UpdateApplyJob *job = (UpdateApplyJob *)p;
  if (!job->ok) {
    g.update_apply_in_flight = FALSE;
    snprintf(g.update_status, sizeof(g.update_status), "%s", "error");
    snprintf(g.update_detail, sizeof(g.update_detail), "%s",
             job->error_msg[0] ? job->error_msg : "Update failed");
    oa_log("update apply failed: %s", g.update_detail);
    push_update_state_to_web();
    free(job);
    return;
  }

  wchar_t cmd[OA_PATH_MAX * 3 + 256];
  _snwprintf(cmd, (sizeof(cmd) / sizeof(cmd[0])) - 1,
             L"powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden "
             L"-File \"%ls\" -ZipPath \"%ls\" -TargetDir \"%ls\" -ParentPid %lu",
             job->script_path, job->zip_path, job->target_dir, (unsigned long)GetCurrentProcessId());
  cmd[(sizeof(cmd) / sizeof(cmd[0])) - 1] = 0;

  STARTUPINFOW si;
  memset(&si, 0, sizeof(si));
  si.cb = sizeof(si);
  PROCESS_INFORMATION pi;
  memset(&pi, 0, sizeof(pi));

  DWORD flags = CREATE_BREAKAWAY_FROM_JOB | DETACHED_PROCESS | CREATE_NO_WINDOW;
  BOOL launched = CreateProcessW(NULL, cmd, NULL, NULL, FALSE, flags, NULL, NULL, &si, &pi);
  if (!launched) {
    // Fallback without breakaway in case current process is not in a breakaway-capable job.
    launched = CreateProcessW(NULL, cmd, NULL, NULL, FALSE, DETACHED_PROCESS | CREATE_NO_WINDOW, NULL, NULL, &si, &pi);
  }
  if (!launched) {
    g.update_apply_in_flight = FALSE;
    snprintf(g.update_status, sizeof(g.update_status), "%s", "error");
    snprintf(g.update_detail, sizeof(g.update_detail), "Could not start updater helper (%lu)", GetLastError());
    oa_log("failed to launch updater helper: %lu", GetLastError());
    push_update_state_to_web();
    free(job);
    return;
  }
  CloseHandle(pi.hThread);
  CloseHandle(pi.hProcess);

  snprintf(g.update_status, sizeof(g.update_status), "%s", "ready");
  snprintf(g.update_detail, sizeof(g.update_detail), "%s", "Restarting OpenAgents...");
  push_update_state_to_web();
  free(job);

  if (g.hwnd) DestroyWindow(g.hwnd);
}

static void updater_apply(void) {
  if (g.update_apply_in_flight) return;
  if (strcmp(g.update_status, "available") != 0 &&
      strcmp(g.update_status, "ready") != 0 &&
      strcmp(g.update_status, "error") != 0) {
    return;
  }
  updater_compute_apply_capability();
  if (!g.update_can_auto_apply) {
    snprintf(g.update_status, sizeof(g.update_status), "%s", "error");
    snprintf(g.update_detail, sizeof(g.update_detail), "%s", "Automatic update artifact is not available yet");
    push_update_state_to_web();
    return;
  }
  if (g.turn_active) {
    g.update_deferred_until_turn_end = TRUE;
    snprintf(g.update_status, sizeof(g.update_status), "%s", "ready");
    snprintf(g.update_detail, sizeof(g.update_detail), "%s", "Will update once current turn finishes");
    push_update_state_to_web();
    return;
  }

  UpdateApplyJob *job = (UpdateApplyJob *)calloc(1, sizeof(UpdateApplyJob));
  if (!job) return;
  g.update_deferred_until_turn_end = FALSE;
  g.update_apply_in_flight = TRUE;
  snprintf(g.update_status, sizeof(g.update_status), "%s", "updating");
  snprintf(g.update_detail, sizeof(g.update_detail), "%s", "Downloading and verifying update...");
  push_update_state_to_web();

  snprintf(job->url, sizeof(job->url), "%s", g.update_artifact_url);
  snprintf(job->sha256, sizeof(job->sha256), "%s", g.update_artifact_sha256);
  wcsncpy(job->target_dir, g.exe_dir, OA_PATH_MAX - 1);
  job->target_dir[OA_PATH_MAX - 1] = 0;
  run_background(update_apply_thread, job);
}

static void updater_on_turn_ended(void) {
  if (g.update_deferred_until_turn_end && !g.turn_active && !g.update_apply_in_flight) {
    updater_apply();
  }
}

// ---------------------------------------------------------------- Coax validation + page messages

static char *validate_prompt_with_coax(const char *text) {
  if (!text) return NULL;
  size_t in_len = strlen(text);
  size_t cap = in_len + 1 > 64 ? in_len + 1 : 64;
  uint8_t *out = (uint8_t *)calloc(cap + 1, 1);
  if (!out) return NULL;
  coax_string in = {text, (int64_t)in_len};
  coax_v_u8 dst = {out, (int64_t)cap};
  int64_t n = oa_bare_accept_prompt(in, dst);
  if (n <= 0) { free(out); return NULL; }
  out[n] = '\0';
  return (char *)out;
}

static void handle_page_message(const char *json) {
  size_t len = strlen(json);
  char *method = json_get_str(json, len, "method");
  if (!method) return;
  char id[128];
  json_copy_str(json, len, "id", id, sizeof(id), "");
  BOOL signed_in = g.auth_verified && g.auth.access_token[0];
  if (strcmp(method, "drag") == 0) {
    // The window keeps its native (dark) Windows title bar, which moves it.
  } else if (strcmp(method, "getAuth") == 0) {
    if (g.auth_verified) push_auth_state_to_web();
    else verify_auth_state_async();
  } else if (strcmp(method, "authMagicStart") == 0) {
    MagicStartJob *job = (MagicStartJob *)calloc(1, sizeof(MagicStartJob));
    if (job) {
      char raw[320];
      json_copy_str(json, len, "email", raw, sizeof(raw), "");
      snprintf(job->rpc_id, sizeof(job->rpc_id), "%s", id);
      snprintf(job->origin, sizeof(job->origin), "%s", g.api_origin);
      normalize_email(raw, job->email, sizeof(job->email));
      run_background(magic_start_thread, job);
    }
  } else if (strcmp(method, "authMagicVerify") == 0) {
    AuthCompleteJob *job = (AuthCompleteJob *)calloc(1, sizeof(AuthCompleteJob));
    if (job) {
      char raw[320];
      json_copy_str(json, len, "email", raw, sizeof(raw), "");
      snprintf(job->rpc_id, sizeof(job->rpc_id), "%s", id);
      snprintf(job->origin, sizeof(job->origin), "%s", g.api_origin);
      normalize_email(raw, job->email, sizeof(job->email));
      if (!job->email[0]) snprintf(job->email, sizeof(job->email), "%s", g.pending_magic_email);
      json_copy_str(json, len, "code", job->code, sizeof(job->code), "");
      snprintf(job->pending, sizeof(job->pending), "%s", g.pending_magic_token);
      run_background(auth_complete_thread, job);
    }
  } else if (strcmp(method, "authOAuth") == 0) {
    OAuthStartJob *job = (OAuthStartJob *)calloc(1, sizeof(OAuthStartJob));
    if (job) {
      snprintf(job->rpc_id, sizeof(job->rpc_id), "%s", id);
      snprintf(job->origin, sizeof(job->origin), "%s", g.api_origin);
      json_copy_str(json, len, "provider", job->provider, sizeof(job->provider), "GoogleOAuth");
      json_copy_str(json, len, "emailHint", job->email_hint, sizeof(job->email_hint), "");
      run_background(oauth_config_thread, job);
    }
  } else if (strcmp(method, "authSyncToken") == 0) {
    BOOL force = json_get_bool(json, len, "forceRefresh", FALSE);
    if (!signed_in) {
      push_rpc_fail(id, "Not signed in.");
    } else if (!force && g.sync_grant.token[0] && g.sync_grant.expires_at_ms > now_ms() + 60000) {
      push_sync_grant(id, &g.sync_grant);
    } else {
      SyncTokenJob *job = (SyncTokenJob *)calloc(1, sizeof(SyncTokenJob));
      if (job) {
        snprintf(job->rpc_id, sizeof(job->rpc_id), "%s", id);
        job->session = g.auth;
        run_background(sync_token_thread, job);
      }
    }
  } else if (strcmp(method, "authLogout") == 0) {
    perform_logout();
    if (id[0]) push_rpc_reply_to_web(id, "{\"ok\":true}");
  } else if (strcmp(method, "interrupt") == 0) {
    if (signed_in) worker_write_raw("{\"interrupt\":true}\n");
  } else if (strcmp(method, "getCwd") == 0) {
    push_cwd_state_to_web();
  } else if (strcmp(method, "getUpdateState") == 0) {
    push_update_state_to_web();
  } else if (strcmp(method, "checkForUpdate") == 0) {
    updater_check_async(TRUE);
  } else if (strcmp(method, "applyUpdate") == 0) {
    updater_apply();
  } else if (strcmp(method, "pickCwd") == 0) {
    if (signed_in) pick_working_directory();
  } else if (strcmp(method, "setCwd") == 0) {
    char *path = signed_in ? json_get_str(json, len, "path") : NULL;
    if (path) apply_working_directory(path);
    free(path);
  } else if (strcmp(method, "setConversation") == 0) {
    if (signed_in) {
      char conv[128];
      json_copy_str(json, len, "conversationId", conv, sizeof(conv), "");
      worker_set_conversation(conv);
    }
  } else if (strcmp(method, "submit") == 0) {
    // Strict auth gate: never process inference for signed-out users.
    if (!signed_in) {
      push_auth_state_to_web();
      push_ack_to_web(id, FALSE);
    } else {
      char *text = json_get_str(json, len, "text");
      char *attachments = json_get_array(json, len, "attachments");
      BOOL has_attachments = attachments && attachments[0] == '[' && attachments[1] != ']';
      char *valid = validate_prompt_with_coax(text ? text : "");
      if (!valid && has_attachments) {
        valid = validate_prompt_with_coax("Analyze the attached images.");
      }
      if (valid) worker_send_prompt(valid, has_attachments ? attachments : NULL);
      push_ack_to_web(id, valid != NULL);
      free(valid);
      free(attachments);
      free(text);
    }
  }
  free(method);
}

// ---------------------------------------------------------------- WebView2 COM handlers
// Each handler is a static object with its interface's vtable; WebView2 holds references to
// them for the app's life, so AddRef/Release do not count.

#define OA_IUNKNOWN_IMPL(Type)                                                                  \
  static HRESULT STDMETHODCALLTYPE Type##_qi(Type *This, REFIID riid, void **out) {             \
    (void)riid;                                                                                 \
    *out = This;                                                                                \
    return S_OK;                                                                                \
  }                                                                                             \
  static ULONG STDMETHODCALLTYPE Type##_addref(Type *This) { (void)This; return 2; }            \
  static ULONG STDMETHODCALLTYPE Type##_release(Type *This) { (void)This; return 1; }

static int is_app_uri(const wchar_t *uri) {
  return uri && (_wcsnicmp(uri, L"https://" OA_APP_HOST L"/", wcslen(L"https://" OA_APP_HOST L"/")) == 0 ||
                 _wcsnicmp(uri, L"about:", 6) == 0);
}

static void open_external(const wchar_t *uri) {
  if (uri && (_wcsnicmp(uri, L"http://", 7) == 0 || _wcsnicmp(uri, L"https://", 8) == 0 || _wcsnicmp(uri, L"mailto:", 7) == 0))
    ShellExecuteW(NULL, L"open", uri, NULL, NULL, SW_SHOWNORMAL);
}

// WebMessageReceived
OA_IUNKNOWN_IMPL(ICoreWebView2WebMessageReceivedEventHandler)
static HRESULT STDMETHODCALLTYPE msg_invoke(ICoreWebView2WebMessageReceivedEventHandler *This, ICoreWebView2 *sender,
                                            ICoreWebView2WebMessageReceivedEventArgs *args) {
  (void)This;
  (void)sender;
  LPWSTR json = NULL;
  if (SUCCEEDED(ICoreWebView2WebMessageReceivedEventArgs_get_WebMessageAsJson(args, &json)) && json) {
    char *u = wide_to_utf8(json);
    CoTaskMemFree(json);
    if (u) handle_page_message(u);
    free(u);
  }
  return S_OK;
}
static ICoreWebView2WebMessageReceivedEventHandlerVtbl msg_vtbl = {
    ICoreWebView2WebMessageReceivedEventHandler_qi, ICoreWebView2WebMessageReceivedEventHandler_addref,
    ICoreWebView2WebMessageReceivedEventHandler_release, msg_invoke};
static ICoreWebView2WebMessageReceivedEventHandler msg_handler = {&msg_vtbl};

// NavigationStarting: the app's own pages load; web links open in the default browser.
OA_IUNKNOWN_IMPL(ICoreWebView2NavigationStartingEventHandler)
static HRESULT STDMETHODCALLTYPE nav_start_invoke(ICoreWebView2NavigationStartingEventHandler *This, ICoreWebView2 *sender,
                                                  ICoreWebView2NavigationStartingEventArgs *args) {
  (void)This;
  (void)sender;
  LPWSTR uri = NULL;
  if (SUCCEEDED(ICoreWebView2NavigationStartingEventArgs_get_Uri(args, &uri)) && uri) {
    if (!is_app_uri(uri)) {
      ICoreWebView2NavigationStartingEventArgs_put_Cancel(args, TRUE);
      open_external(uri);
    }
    CoTaskMemFree(uri);
  }
  return S_OK;
}
static ICoreWebView2NavigationStartingEventHandlerVtbl nav_start_vtbl = {
    ICoreWebView2NavigationStartingEventHandler_qi, ICoreWebView2NavigationStartingEventHandler_addref,
    ICoreWebView2NavigationStartingEventHandler_release, nav_start_invoke};
static ICoreWebView2NavigationStartingEventHandler nav_start_handler = {&nav_start_vtbl};

// NavigationCompleted: hand the page its working directory and focus the composer.
OA_IUNKNOWN_IMPL(ICoreWebView2NavigationCompletedEventHandler)
static HRESULT STDMETHODCALLTYPE nav_done_invoke(ICoreWebView2NavigationCompletedEventHandler *This, ICoreWebView2 *sender,
                                                 ICoreWebView2NavigationCompletedEventArgs *args) {
  (void)This;
  (void)sender;
  BOOL ok = FALSE;
  ICoreWebView2NavigationCompletedEventArgs_get_IsSuccess(args, &ok);
  oa_log("navigation completed success=%d", ok);
  push_cwd_state_to_web();
  push_update_state_to_web();
  if (g.auth_verified) push_auth_state_to_web();
  else verify_auth_state_async();
  focus_web_input();
  return S_OK;
}
static ICoreWebView2NavigationCompletedEventHandlerVtbl nav_done_vtbl = {
    ICoreWebView2NavigationCompletedEventHandler_qi, ICoreWebView2NavigationCompletedEventHandler_addref,
    ICoreWebView2NavigationCompletedEventHandler_release, nav_done_invoke};
static ICoreWebView2NavigationCompletedEventHandler nav_done_handler = {&nav_done_vtbl};

// NewWindowRequested: never a second WebView window; links go to the default browser.
OA_IUNKNOWN_IMPL(ICoreWebView2NewWindowRequestedEventHandler)
static HRESULT STDMETHODCALLTYPE new_win_invoke(ICoreWebView2NewWindowRequestedEventHandler *This, ICoreWebView2 *sender,
                                                ICoreWebView2NewWindowRequestedEventArgs *args) {
  (void)This;
  (void)sender;
  LPWSTR uri = NULL;
  ICoreWebView2NewWindowRequestedEventArgs_put_Handled(args, TRUE);
  if (SUCCEEDED(ICoreWebView2NewWindowRequestedEventArgs_get_Uri(args, &uri)) && uri) {
    open_external(uri);
    CoTaskMemFree(uri);
  }
  return S_OK;
}
static ICoreWebView2NewWindowRequestedEventHandlerVtbl new_win_vtbl = {
    ICoreWebView2NewWindowRequestedEventHandler_qi, ICoreWebView2NewWindowRequestedEventHandler_addref,
    ICoreWebView2NewWindowRequestedEventHandler_release, new_win_invoke};
static ICoreWebView2NewWindowRequestedEventHandler new_win_handler = {&new_win_vtbl};

static void resize_webview(void) {
  if (!g.controller) return;
  RECT rc;
  GetClientRect(g.hwnd, &rc);
  ICoreWebView2Controller_put_Bounds(g.controller, rc);
}

// Controller created: wire the page up and load it.
OA_IUNKNOWN_IMPL(ICoreWebView2CreateCoreWebView2ControllerCompletedHandler)
static HRESULT STDMETHODCALLTYPE controller_invoke(ICoreWebView2CreateCoreWebView2ControllerCompletedHandler *This,
                                                   HRESULT err, ICoreWebView2Controller *controller) {
  (void)This;
  if (FAILED(err) || !controller) {
    oa_log("CreateCoreWebView2Controller failed: 0x%08lx", (unsigned long)err);
    MessageBoxW(g.hwnd, L"OpenAgents could not start its WebView2 view.", L"OpenAgents", MB_ICONERROR);
    PostQuitMessage(1);
    return S_OK;
  }
  g.controller = controller;
  ICoreWebView2Controller_AddRef(controller);
  ICoreWebView2Controller_get_CoreWebView2(controller, &g.view);

  ICoreWebView2Controller2 *c2 = NULL;
  if (SUCCEEDED(ICoreWebView2Controller_QueryInterface(controller, &IID_ICoreWebView2Controller2, (void **)&c2)) && c2) {
    COREWEBVIEW2_COLOR bg = {255, 0x09, 0x09, 0x0a};
    ICoreWebView2Controller2_put_DefaultBackgroundColor(c2, bg);
    ICoreWebView2Controller2_Release(c2);
  }

  ICoreWebView2Settings *settings = NULL;
  if (SUCCEEDED(ICoreWebView2_get_Settings(g.view, &settings)) && settings) {
    ICoreWebView2Settings_put_IsWebMessageEnabled(settings, TRUE);
    ICoreWebView2Settings_put_AreDevToolsEnabled(settings, TRUE);
    ICoreWebView2Settings_put_IsStatusBarEnabled(settings, FALSE);
    ICoreWebView2Settings_put_IsZoomControlEnabled(settings, FALSE);
    ICoreWebView2Settings_Release(settings);
  }

  ICoreWebView2_3 *v3 = NULL;
  if (SUCCEEDED(ICoreWebView2_QueryInterface(g.view, &IID_ICoreWebView2_3, (void **)&v3)) && v3) {
    ICoreWebView2_3_SetVirtualHostNameToFolderMapping(v3, OA_APP_HOST, g.web_root, COREWEBVIEW2_HOST_RESOURCE_ACCESS_KIND_ALLOW);
    ICoreWebView2_3_Release(v3);
  } else {
    MessageBoxW(g.hwnd, L"OpenAgents needs a newer Microsoft Edge WebView2 Runtime.", L"OpenAgents", MB_ICONERROR);
    PostQuitMessage(1);
    return S_OK;
  }

  char *cwd_json = build_cwd_state_json();
  Buf init = {0};
  buf_str(&init, "window.__oaBareInitialCwd = ");
  buf_str(&init, cwd_json);
  buf_str(&init,
          ";\nif (document.documentElement) { document.documentElement.setAttribute('data-desktop-os', 'windows'); }\n"
          "document.addEventListener('DOMContentLoaded', function() {\n"
          "  if (document.documentElement) { document.documentElement.setAttribute('data-desktop-os', 'windows'); }\n"
          "});\n");
  free(cwd_json);
  wchar_t *winit = utf8_to_wide(init.data);
  free(init.data);
  ICoreWebView2_AddScriptToExecuteOnDocumentCreated(g.view, winit, NULL);
  free(winit);

  EventRegistrationToken tok;
  ICoreWebView2_add_WebMessageReceived(g.view, &msg_handler, &tok);
  ICoreWebView2_add_NavigationStarting(g.view, &nav_start_handler, &tok);
  ICoreWebView2_add_NavigationCompleted(g.view, &nav_done_handler, &tok);
  ICoreWebView2_add_NewWindowRequested(g.view, &new_win_handler, &tok);

  resize_webview();
  ICoreWebView2Controller_put_IsVisible(controller, TRUE);
  ICoreWebView2_Navigate(g.view, OA_APP_URL);
  // oa-worker starts only once the WorkOS session is verified (on_auth_verify_done / sign-in).
  return S_OK;
}
static ICoreWebView2CreateCoreWebView2ControllerCompletedHandlerVtbl controller_vtbl = {
    ICoreWebView2CreateCoreWebView2ControllerCompletedHandler_qi, ICoreWebView2CreateCoreWebView2ControllerCompletedHandler_addref,
    ICoreWebView2CreateCoreWebView2ControllerCompletedHandler_release, controller_invoke};
static ICoreWebView2CreateCoreWebView2ControllerCompletedHandler controller_handler = {&controller_vtbl};

// Environment created: make the view inside our window.
OA_IUNKNOWN_IMPL(ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler)
static HRESULT STDMETHODCALLTYPE env_invoke(ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler *This, HRESULT err,
                                            ICoreWebView2Environment *env) {
  (void)This;
  if (FAILED(err) || !env) {
    oa_log("CreateCoreWebView2Environment failed: 0x%08lx", (unsigned long)err);
    MessageBoxW(g.hwnd,
                L"OpenAgents needs the Microsoft Edge WebView2 Runtime.\n\n"
                L"Install it from https://developer.microsoft.com/microsoft-edge/webview2/ and open OpenAgents again.",
                L"OpenAgents", MB_ICONERROR);
    PostQuitMessage(1);
    return S_OK;
  }
  g.env = env;
  ICoreWebView2Environment_AddRef(env);
  HRESULT hr = ICoreWebView2Environment_CreateCoreWebView2Controller(env, g.hwnd, &controller_handler);
  if (FAILED(hr)) oa_log("CreateCoreWebView2Controller call failed: 0x%08lx", (unsigned long)hr);
  return S_OK;
}
static ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandlerVtbl env_vtbl = {
    ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler_qi, ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler_addref,
    ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler_release, env_invoke};
static ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler env_handler = {&env_vtbl};

typedef HRESULT(STDAPICALLTYPE *CreateEnvFn)(PCWSTR, PCWSTR, ICoreWebView2EnvironmentOptions *,
                                              ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler *);

static BOOL start_webview(void) {
  wchar_t loader[OA_PATH_MAX + 32];
  _snwprintf(loader, OA_PATH_MAX + 31, L"%ls\\WebView2Loader.dll", g.exe_dir);
  HMODULE mod = LoadLibraryW(loader);
  if (!mod) mod = LoadLibraryW(L"WebView2Loader.dll");
  CreateEnvFn create = mod ? (CreateEnvFn)(void *)GetProcAddress(mod, "CreateCoreWebView2EnvironmentWithOptions") : NULL;
  if (!create) {
    oa_log("WebView2Loader.dll not loadable (%lu)", GetLastError());
    MessageBoxW(g.hwnd, L"WebView2Loader.dll is missing beside OpenAgents.exe.", L"OpenAgents", MB_ICONERROR);
    return FALSE;
  }
  wchar_t data_dir[OA_PATH_MAX];
  wchar_t lad[OA_PATH_MAX];
  DWORD n = GetEnvironmentVariableW(L"LOCALAPPDATA", lad, OA_PATH_MAX);
  if (n == 0 || n >= OA_PATH_MAX - 64) wcscpy(lad, g.exe_dir);
  _snwprintf(data_dir, OA_PATH_MAX - 1, L"%ls\\OpenAgents\\WebView2", lad);
  SHCreateDirectoryExW(NULL, data_dir, NULL);
  HRESULT hr = create(NULL, data_dir, NULL, &env_handler);
  if (FAILED(hr)) {
    env_invoke(&env_handler, hr, NULL);
    return FALSE;
  }
  return TRUE;
}

// ---------------------------------------------------------------- Window

static void initial_window_rect(RECT *out) {
  POINT origin = {0, 0};
  HMONITOR mon = MonitorFromPoint(origin, MONITOR_DEFAULTTOPRIMARY);
  MONITORINFO mi = {sizeof(mi)};
  GetMonitorInfoW(mon, &mi);
  RECT wa = mi.rcWork;
  int aw = wa.right - wa.left, ah = wa.bottom - wa.top;
  UINT dpi = GetDpiForSystem();
  double s = dpi > 0 ? dpi / 96.0 : 1.0;
  int w = (int)(aw * 0.88), h = (int)(ah * 0.90);
  int minw = (int)(1280 * s), maxw = (int)(1680 * s), minh = (int)(860 * s), maxh = (int)(1120 * s);
  if (w < minw) w = minw;
  if (w > maxw) w = maxw;
  if (h < minh) h = minh;
  if (h > maxh) h = maxh;
  if (w > aw) w = aw;
  if (h > ah) h = ah;
  out->left = wa.left + (aw - w) / 2;
  out->top = wa.top + (ah - h) / 2;
  out->right = out->left + w;
  out->bottom = out->top + h;
}

static LRESULT CALLBACK wnd_proc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp) {
  switch (msg) {
    case WM_SIZE:
      resize_webview();
      return 0;
    case WM_MOVE:
    case WM_MOVING:
      if (g.controller) ICoreWebView2Controller_NotifyParentWindowPositionChanged(g.controller);
      break;
    case WM_ACTIVATE:
      if (LOWORD(wp) != WA_INACTIVE && g.view) {
        focus_web_input();
        updater_check_if_stale();
      }
      break;
    case WM_GETMINMAXINFO: {
      MINMAXINFO *mm = (MINMAXINFO *)lp;
      UINT dpi = GetDpiForWindow(hwnd);
      mm->ptMinTrackSize.x = MulDiv(520, dpi ? (int)dpi : 96, 96);
      mm->ptMinTrackSize.y = MulDiv(360, dpi ? (int)dpi : 96, 96);
      return 0;
    }
    case WM_DPICHANGED: {
      RECT *r = (RECT *)lp;
      SetWindowPos(hwnd, NULL, r->left, r->top, r->right - r->left, r->bottom - r->top, SWP_NOZORDER | SWP_NOACTIVATE);
      return 0;
    }
    case WM_OA_WORKER_LINE: {
      char *line = (char *)lp;
      if ((LONG)wp == g.worker_gen) worker_handle_line(line);
      free(line);
      return 0;
    }
    case WM_OA_WORKER_EXIT:
      worker_on_exit((LONG)wp, (DWORD)lp);
      return 0;
    case WM_OA_CALL:
      if (wp) ((void (*)(void *))wp)((void *)lp);
      return 0;
    case WM_OA_OAUTH_SOCK:
      if (WSAGETSELECTEVENT(lp) == FD_ACCEPT && (SOCKET)wp == g.oauth_sock) on_oauth_socket_ready();
      return 0;
    case WM_TIMER:
      if (wp == WM_OA_EXIT_TIMER) {
        KillTimer(hwnd, WM_OA_EXIT_TIMER);
        DestroyWindow(hwnd);
      } else if (wp == WM_OA_OAUTH_TIMER) {
        on_oauth_timeout();
      } else if (wp == WM_OA_UPDATE_INITIAL_TIMER) {
        KillTimer(hwnd, WM_OA_UPDATE_INITIAL_TIMER);
        updater_check_async(TRUE);
      } else if (wp == WM_OA_UPDATE_POLL_TIMER) {
        updater_check_async(FALSE);
      }
      return 0;
    case WM_CLOSE:
      DestroyWindow(hwnd);
      return 0;
    case WM_DESTROY:
      g.shutting_down = TRUE;
      InterlockedIncrement(&g.worker_gen);
      oauth_cleanup_listener();
      worker_stop_process();
      if (g.controller) {
        ICoreWebView2Controller_Close(g.controller);
        ICoreWebView2Controller_Release(g.controller);
        g.controller = NULL;
      }
      PostQuitMessage(0);
      return 0;
  }
  return DefWindowProcW(hwnd, msg, wp, lp);
}

static void open_log(void) {
  wchar_t lad[OA_PATH_MAX];
  DWORD n = GetEnvironmentVariableW(L"LOCALAPPDATA", lad, OA_PATH_MAX);
  if (n == 0 || n >= OA_PATH_MAX - 64) return;
  wchar_t dir[OA_PATH_MAX], path[OA_PATH_MAX];
  _snwprintf(dir, OA_PATH_MAX - 1, L"%ls\\OpenAgents\\logs", lad);
  SHCreateDirectoryExW(NULL, dir, NULL);
  _snwprintf(path, OA_PATH_MAX - 1, L"%ls\\desktop.log", dir);
  g.log = _wfopen(path, L"w");
}

int WINAPI wWinMain(HINSTANCE inst, HINSTANCE prev, PWSTR cmd, int show) {
  (void)prev;
  (void)cmd;
  memset(&g, 0, sizeof(g));
  g.inst = inst;
  g.oauth_sock = INVALID_SOCKET;
  resolve_api_origin();
  InitializeCriticalSection(&g.tail_lock);
  open_log();

  int argc = 0;
  wchar_t **argv = CommandLineToArgvW(GetCommandLineW(), &argc);
  static char cli_cwd_buf[OA_PATH_MAX];
  for (int i = 1; argv && i < argc; i++) {
    if ((!wcscmp(argv[i], L"--cwd") || !wcscmp(argv[i], L"--folder")) && i + 1 < argc) {
      char *u = wide_to_utf8(argv[++i]);
      snprintf(cli_cwd_buf, sizeof(cli_cwd_buf), "%s", u ? u : "");
      free(u);
      g.cli_cwd = cli_cwd_buf;
    } else if (!wcscmp(argv[i], L"--exit-after-ms") && i + 1 < argc) {
      g.exit_after_ms = _wtoi(argv[++i]);
    }
  }
  if (argv) LocalFree(argv);

  wchar_t self[OA_PATH_MAX];
  DWORD sn = GetModuleFileNameW(NULL, self, OA_PATH_MAX);
  if (sn == 0 || sn >= OA_PATH_MAX) return 1;
  wchar_t *slash = wcsrchr(self, L'\\');
  if (slash) *slash = 0;
  wcscpy(g.exe_dir, self);
  load_build_info();
  _snwprintf(g.web_root, OA_PATH_MAX - 1, L"%ls\\resources\\WebUI", g.exe_dir);
  _snwprintf(g.worker_path, OA_PATH_MAX - 1, L"%ls\\resources\\oa-worker.exe", g.exe_dir);

  wchar_t index_path[OA_PATH_MAX + 16];
  _snwprintf(index_path, OA_PATH_MAX + 15, L"%ls\\index.html", g.web_root);
  if (GetFileAttributesW(index_path) == INVALID_FILE_ATTRIBUTES) {
    MessageBoxW(NULL, L"The OpenAgents WebUI is missing (resources\\WebUI). Rebuild with apps/desktop/build.sh.", L"OpenAgents", MB_ICONERROR);
    return 1;
  }

  // One job for the app's children: when OpenAgents goes, so do oa-worker and its commands.
  g.job = CreateJobObjectW(NULL, NULL);
  if (g.job) {
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION li;
    memset(&li, 0, sizeof(li));
    li.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_BREAKAWAY_OK;
    SetInformationJobObject(g.job, JobObjectExtendedLimitInformation, &li, sizeof(li));
  }

  CoInitializeEx(NULL, COINIT_APARTMENTTHREADED);
  load_initial_directories();
  generate_session_id();
  oa_log("OpenAgents bare desktop starting; cwd=%s", g.cwd);

  WNDCLASSEXW wc;
  memset(&wc, 0, sizeof(wc));
  wc.cbSize = sizeof(wc);
  wc.lpfnWndProc = wnd_proc;
  wc.hInstance = inst;
  wc.hCursor = LoadCursorW(NULL, IDC_ARROW);
  wc.hIcon = LoadIconW(inst, MAKEINTRESOURCEW(1));
  wc.hIconSm = wc.hIcon;
  wc.hbrBackground = CreateSolidBrush(RGB(0x09, 0x09, 0x0a));
  wc.lpszClassName = L"OpenAgentsBareDesktop";
  RegisterClassExW(&wc);

  RECT r;
  initial_window_rect(&r);
  g.hwnd = CreateWindowExW(0, wc.lpszClassName, L"OpenAgents", WS_OVERLAPPEDWINDOW, r.left, r.top, r.right - r.left,
                           r.bottom - r.top, NULL, NULL, inst, NULL);
  if (!g.hwnd) return 1;
  BOOL dark = TRUE;
  DwmSetWindowAttribute(g.hwnd, 20 /* DWMWA_USE_IMMERSIVE_DARK_MODE */, &dark, sizeof(dark));
  COLORREF caption = RGB(0x09, 0x09, 0x0a);
  DwmSetWindowAttribute(g.hwnd, 35 /* DWMWA_CAPTION_COLOR, Windows 11 */, &caption, sizeof(caption));
  ShowWindow(g.hwnd, show == SW_HIDE ? SW_SHOWNORMAL : show);
  UpdateWindow(g.hwnd);

  if (!start_webview()) {
    DestroyWindow(g.hwnd);
  } else {
    updater_start();
  }
  if (g.exit_after_ms > 0) SetTimer(g.hwnd, WM_OA_EXIT_TIMER, (UINT)g.exit_after_ms, NULL);

  MSG m;
  while (GetMessageW(&m, NULL, 0, 0) > 0) {
    TranslateMessage(&m);
    DispatchMessageW(&m);
  }
  if (g.portal) portal_close(g.portal);
  if (g.view) ICoreWebView2_Release(g.view);
  if (g.env) ICoreWebView2Environment_Release(g.env);
  if (g.job) CloseHandle(g.job);
  if (g.wsa_started) WSACleanup();
  SecureZeroMemory(&g.auth, sizeof(g.auth));
  CoUninitialize();
  oa_log("OpenAgents bare desktop exiting");
  if (g.log) fclose(g.log);
  return 0;
}
